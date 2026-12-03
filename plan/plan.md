Act as a Senior AI Engineer. Build a clean, modular, production-style RAG (Retrieval-Augmented Generation) MVP in Python using **LangChain** and **FastAPI**. Write transparent, well-structured code that is easy to debug and explain in technical interviews.

### Exact Tech Stack
- **Project Root Name:** `rag`
- **Language:** Python 3.11+
- **API Framework:** FastAPI (exposing `/ingest` and `/query` endpoints)
- **Orchestration Framework:** LangChain (`langchain`, `langchain-community`, `langchain-openai`, `langchain-huggingface`, `langchain-milvus`, `langchain-text-splitters`)
- **Document Parsing:** `pymupdf` for **PDFs only** (word-level extraction so each chunk gets a page `bbox`; `PyMuPDFLoader` has no coordinates), preserving `source` and `page` metadata
- **Embeddings:** Local HuggingFace model `Snowflake/snowflake-arctic-embed-xs` via `HuggingFaceEmbeddings`
- **Vector Store:** **Milvus standalone** (Milvus 2.5+, run via Docker Compose) through `langchain-milvus`. One collection holds both a dense vector field and a sparse vector field.
- **Hybrid Search & Reranking:**
  - Dense retrieval: Arctic embeddings stored in the Milvus dense field
  - Sparse keyword retrieval: **Milvus built-in BM25 function** (`BM25BuiltInFunction`). Milvus generates the sparse vectors from the chunk text at insert time. No `rank_bm25` and no in-memory index.
  - Score fusion: Milvus-native hybrid search with an RRF ranker (Reciprocal Rank Fusion), configured on the `Milvus` vector store with `builtin_function` and `vector_field=["dense", "sparse"]`. This replaces `EnsembleRetriever`.
  - Two-stage reranking: `FlashrankRerank` (`flashrank`) applied explicitly to the hybrid candidates (not hidden inside `ContextualCompressionRetriever`), so both the pre-rerank and post-rerank lists can be traced
- **Tracing / Observability:** **Langfuse, self-hosted via Docker, optional and off by default** (`TRACING_ENABLED=false`) (`langfuse` Python SDK + its LangChain `CallbackHandler`). One trace per `/query` with nested spans per stage.
- **LLM Generation:** OpenAI (`ChatOpenAI`, default `gpt-4o-mini`) with strict grounding and inline citations
- **Scope Constraint:** **Do NOT include** any evaluation scripts, Ragas, or test datasets in this MVP. Focus strictly on ingestion, hybrid retrieval + reranking, grounded generation, and FastAPI endpoints.

### Required Folder Structure
```text
rag/
├── .env.example
├── .gitignore
├── docker-compose.yml      # Milvus standalone (etcd + MinIO + Milvus), data volumes gitignored
├── docker-compose.langfuse.yml  # Self-hosted Langfuse stack (separate file: heavy and optional), volumes gitignored
├── requirements.txt
├── README.md
├── data/                   # Folder where user places PDF files
└── src/
    ├── __init__.py
    ├── config.py           # Pydantic BaseSettings for API keys, model names, Milvus URI/collection, chunk sizes, top-k
    ├── ingestion.py        # Collection schema, PDF loader, splitter, hash-based dedup, append-only Milvus upsert, list/delete documents
    ├── chats.py            # SQLite (stdlib sqlite3) chat history store: chats + messages CRUD
    ├── tracing.py          # Langfuse client/callback setup, span helpers, fail-open wrapper
    ├── retriever.py        # Milvus hybrid retrieval (dense + built-in BM25, RRF) returning candidates, then FlashrankRerank -> top N
    ├── generator.py        # LCEL chain with strict grounding prompt, inline citations, and refusal logic
    └── main.py             # FastAPI app + CORS: /ingest, /query, /health, /documents (+ /{doc_id}, /{doc_id}/file), /chats
```

### Core Technical & Implementation Details
1. **Configuration (`src/config.py`):**
   - Use `pydantic-settings` to load `OPENAI_API_KEY`, `EMBEDDING_MODEL="Snowflake/snowflake-arctic-embed-xs"`, `LLM_MODEL="gpt-4o-mini"`, `MILVUS_URI="http://localhost:19530"`, `MILVUS_COLLECTION="rag_chunks"`, `DATA_DIR="./data"`, `CHUNK_SIZE=512`, `CHUNK_OVERLAP=64`, `INITIAL_TOP_K=15`, `RERANK_TOP_N=4`, `MAX_UPLOAD_MB=25`, `MAX_QUESTION_CHARS`, `CHAT_DB_PATH="./storage/chats.db"` (gitignored), `CORS_ORIGINS=["http://localhost:5173"]` (allowed frontend origins), and tracing settings: `TRACING_ENABLED=false` (**off by default**; set to `true` in `.env` only when debugging), `LANGFUSE_HOST="http://localhost:3000"`, `LANGFUSE_PUBLIC_KEY`, `LANGFUSE_SECRET_KEY`, `TRACE_INCLUDE_CHUNK_TEXT=true`.
2. **Milvus Collection Schema & Chunk Metadata (`src/ingestion.py`):**
   - One collection (`MILVUS_COLLECTION`) with **explicit typed fields** (no dynamic field), so metadata is filterable and the schema is easy to explain:

     | Field | Type | Notes |
     |---|---|---|
     | `id` | VARCHAR(64), primary key | sha256 of `doc_id + chunk_index`; deterministic. Milvus's own primary key, so it is **not** repeated in metadata |
     | `text` | VARCHAR(4096), `enable_analyzer=True` | Chunk text; input to the BM25 function. Milvus's own text field, **not** repeated in metadata |
     | `dense` | FLOAT_VECTOR(dim=384) | Arctic-embed-xs embedding (384 dims) |
     | `sparse` | SPARSE_FLOAT_VECTOR | Output of the Milvus BM25 function over `text`; never written by the app |
     | `doc_id` | VARCHAR(64) | sha256 of the PDF file bytes; identifies a document version |
     | `source` | VARCHAR(255) | Sanitized PDF filename, used in citations |
     | `page` | INT64 | **1-indexed** page number (PyMuPDF is 0-indexed; converted at ingestion) |
     | `chunk_index` | INT64 | Position of the chunk within the document (used for ordering and in `id`) |
     | `chunk_type` | VARCHAR(16) | `text`, `table`, or `image`. Lets the UI render tables differently and lets queries filter by type. `image` is reserved for the vision-captioning hook (see Tables & images) |
     | `bbox` | ARRAY(FLOAT, max_capacity=4) | `[x0, y0, x1, y1]` of the chunk on its page, in PDF points, PyMuPDF coordinates (origin top-left, y grows downward). For UI highlighting and spatial sorting. Empty if the page has no text layer (scanned PDF) |
     | `ingested_at` | INT64 | UTC epoch seconds; kept because Milvus's internal row timestamp is not a queryable user field (verify against the pinned Milvus version; drop this field if it exposes one) |

   - **No duplicated metadata (rule):** anything Milvus already stores or the app can derive is not stored again. `id` and `text` are the collection's own fields, so they are not copied into a metadata dict. `total_pages` was removed because it repeated the same value on every chunk. `GET /documents` computes `chunk_count` with a query/aggregation instead of storing it, and reports the page count as the max stored `page`. Only fields needed for filtering, citation, or highlighting are stored.
   - Functions/indexes: a BM25 `Function` maps `text` -> `sparse`; `dense` uses an HNSW index with COSINE metric; `sparse` uses `SPARSE_INVERTED_INDEX` with BM25 metric. Scalar index on `doc_id` and `source` for the dedup lookups. Collection is created on first ingest if missing, and the schema is defined in one place in code.
   - LangChain `Document.metadata` carries the scalar fields (`doc_id`, `source`, `page`, `chunk_index`, `chunk_type`, `bbox`, `ingested_at`) so the generator and `sources` response can use them.
   - **Spatial extraction (`bbox`):** `PyMuPDFLoader` returns only page-level text with no coordinates, so ingestion uses `pymupdf` directly for extraction. Per page: read `page.get_text("words")` (each word with its box), build the page text from those words in reading order while recording each word's character offsets, split the page text with `RecursiveCharacterTextSplitter(add_start_index=True)`, then set each chunk's `bbox` to the union (min x0/y0, max x1/y1) of the words inside the chunk's character span. Chunks never cross pages, so one `bbox` always belongs to one page. `source` and `page` metadata are preserved as before.
   - **Tables & images (per page, in `src/ingestion.py`):**
     - **Tables:** detect with `page.find_tables()` and convert each to Markdown (`table.to_markdown()`), so the embedder, BM25 and the LLM can all read the cell text. Each table becomes `chunk_type="table"` with the table's own `bbox`. Words inside a table's `bbox` are removed from the normal text stream before text splitting, so content is not indexed twice. Within a page, text and table chunks are ordered by top `y0` for `chunk_index`.
     - **Large tables:** no special handling. Table Markdown goes through the same splitter as text, so an oversized table is split like any text (header row not repeated, may cut mid-row), and every piece keeps the table's `bbox`. This is a documented limitation (see README requirements).
     - **Images (placeholder hook, no indexing yet):** detect images with `page.get_image_info()` and ignore tiny ones (decorative icons, below a minimum size). Ingestion calls an `ImageCaptioner` interface (`caption(image_bytes) -> str | None`). The shipped default is a complete `NoOpCaptioner` that returns `None`, so nothing is indexed, but detected images are counted and reported as `images_detected` in the `/ingest` response. A future vision-LLM captioner (e.g. gpt-4o-mini vision) is a single new class implementing the interface: its caption becomes a `chunk_type="image"` chunk with the image's `bbox`. No schema or endpoint change needed.
3. **PDF Ingestion & Deduplication (`src/ingestion.py`):**
   - Extract PDFs with `pymupdf` (word-level boxes, see Spatial extraction above), split with `RecursiveCharacterTextSplitter` (`chunk_size=512`, `chunk_overlap=64`, `add_start_index=True`).
   - Dense embeddings come from `Snowflake/snowflake-arctic-embed-xs`. The sparse BM25 vectors are generated by Milvus from `text`, so the two indexes always stay in sync and nothing extra is persisted by the app.
   - **Append-only with duplicate rejection (no reset).** All ingested PDFs accumulate in the collection. Before embedding, compute `doc_id` (sha256 of file bytes) and check Milvus (query by `doc_id` and by `source`; the "file map" is derived from the collection, no separate registry):
     - Same `doc_id` already stored (identical content, under any filename) -> **duplicate, rejected**.
     - Same `source` filename already stored with a different `doc_id` (changed content) -> **rejected as a name conflict**; the user must `DELETE /documents/{doc_id}` first, then re-ingest. No silent replacement.
     - Otherwise ingest.
   - Rejection for `/ingest` with an upload returns **HTTP 409** with a clear message. For the folder scan, each file gets a per-file status (`ingested`, `duplicate`, `name_conflict`) and the request still returns 200 with a summary, so one duplicate doesn't block the other files.
   - Deterministic chunk `id` plus upsert remains as a second safety net against partial-failure retries.
   - Input guards: PDF-only, max upload size (`MAX_UPLOAD_MB`), sanitized filenames (no path traversal).
4. **Hybrid Search + Reranking (`src/retriever.py`):**
   - Embed queries with the Arctic query prefix `"Represent this sentence for searching relevant passages: "` (queries only, not documents). Load the embedder and Flashrank reranker once at app startup (FastAPI lifespan warm-up); the README notes first-run model downloads.
   - Build the `Milvus` vector store with the dense embedding function plus `BM25BuiltInFunction`, and an RRF ranker for fusion. Retrieve `k=15` fused candidates in a single Milvus hybrid search call.
   - Rerank in an explicit second step: `FlashrankRerank(top_n=4).compress_documents(candidates, query)` reduces the 15 fused candidates to the top 4. `retriever.py` exposes one function that returns **both lists** (`candidates` and `reranked`) so the caller can trace each stage. `ContextualCompressionRetriever` is not used because it only returns the final list.
   - No manual refresh is needed after `/ingest`: Milvus serves new chunks as soon as they are inserted and flushed. If the collection is empty or missing, `/query` returns the refusal string instead of erroring.
   - On startup, check Milvus connectivity. `/health` reports Milvus status.
5. **Grounded Generation (`src/generator.py`):**
   - Build a clean LangChain Expression Language (LCEL) pipeline.
   - Format retrieved documents with explicit metadata headers: `[Source: filename.pdf, Page: X]`.
   - Use a strict system prompt:
     - Answer **only** using the provided context.
     - Cite every claim inline as `[filename.pdf, p. X]`.
     - If the answer is not in the context, respond strictly with: `"I do not have enough information in the provided documents to answer this question."`
   - Return a structured Pydantic response containing `answer`, `sources` (list of `doc_id` + file + page + chunk_type + bbox + snippet), `latency_ms`, and `trace_id`. `sources` lists all reranked chunks (top 4) passed as context, **except when the answer is the refusal string (or the index is empty): then `sources` is an empty list**, since nothing supports a refusal. `doc_id` lets a client open the exact stored PDF without matching by filename.
6. **FastAPI Endpoints (`src/main.py`):**
   - `GET /health`: Always returns HTTP 200 (so a client can tell "API up, a dependency down" from "API unreachable") with a stable per-service shape: `{"status": "ok" | "degraded" | "down", "checked_at": "<UTC ISO time>", "services": {"milvus": {"status": "ok" | "down", "detail": "<uri or error>"}, "embedder": {"status": "ok", "detail": "<EMBEDDING_MODEL>"}, "reranker": {"status": "ok", "detail": "flashrank"}, "llm": {"status": "ok", "detail": "<LLM_MODEL>"}, "tracing": {"status": "disabled" | "ok" | "down", "detail": "..."}}}`. Top-level `status` is `down` if Milvus or the LLM config is unusable, `degraded` for other failures, else `ok`; `tracing: disabled` never degrades it. The `llm` check only verifies that the key and model are configured (no paid call per health poll). The `embedder` and `reranker` entries report whether they loaded at startup.
   - `GET /documents/{doc_id}/file`: streams the stored PDF (`application/pdf`) for a viewer. Resolves `doc_id` to the file in `DATA_DIR` through its stored `source` (sanitized, no path traversal); 404 if the document is unknown or the file is missing on disk.
   - **CORS:** FastAPI `CORSMiddleware` allows the origins in `CORS_ORIGINS`, and exposes the `X-Trace-Id` header so a browser client can read it.
   - `POST /ingest`: Synchronous. With no file, ingests all PDFs in `./data` (per-file status, see deduplication above); with an optional `UploadFile`, saves it to `./data` and ingests it (409 on duplicate or name conflict). Returns document/chunk counts, plus `images_detected` per document.
   - `GET /documents`: Lists stored documents (`doc_id`, `source`, `page_count`, `chunk_count`, `ingested_at`), all derived from the collection (nothing stored just for this endpoint).
   - `DELETE /documents/{doc_id}`: Deletes all chunks for that `doc_id` (404 if unknown). Needed to replace a changed file.
   - `GET /chats`, `POST /chats`, `GET /chats/{chat_id}`, `PATCH /chats/{chat_id}` (rename), `DELETE /chats/{chat_id}`, `DELETE /chats`: server-side chat history (see section 8).
   - `POST /query`: Accepts `{"question": "...", "chat_id": "..." (optional)}` (max length enforced, no auth), runs the hybrid retriever + reranker + generator, and returns the structured JSON response.

7. **Tracing (`src/tracing.py`, used by `src/main.py`, `retriever.py`, `generator.py`):**
   - **Langfuse self-hosted** via `docker-compose.langfuse.yml` (UI at `http://localhost:3000`). Create a project and API keys in the UI, then put them in `.env`. Pin the Langfuse version and follow its official compose file: the current major version needs several services (Postgres, ClickHouse, Redis, S3-compatible storage), which is heavier than Milvus alone. Verify the compose file and the SDK version against the Langfuse docs when building.
   - **One trace per `/query`**, with the question as input and the final answer as output. The LangChain `CallbackHandler` captures the LCEL chain and the LLM call (prompt, completion, token usage, cost, latency) automatically. Retrieval stages are added as explicit nested spans:
     1. `embed_query`: the query with the Arctic prefix, duration.
     2. `hybrid_search`: **pre-rerank** list of `INITIAL_TOP_K` (15) candidates in order. Each has `id`, `doc_id`, `source`, `page`, `chunk_type`, `bbox`, fused score, rank, and a text snippet (full text if `TRACE_INCLUDE_CHUNK_TEXT`). Dense-vs-sparse rank per candidate is recorded where the Milvus hybrid call exposes it.
     3. `rerank`: **post-rerank** top `RERANK_TOP_N` (4) with Flashrank scores and each chunk's original rank, so rank movement is visible.
     4. `generation`: the exact prompt and raw answer, a flag for whether the refusal string was returned, and token counts.
   - **Trace metadata/tags:** config snapshot (embedding model, LLM, `INITIAL_TOP_K`, `RERANK_TOP_N`, chunk size, fusion type), `index_empty`, `refused`, and error info with the failing stage.
   - `trace_id` is returned in the `/query` response and an `X-Trace-Id` header so a user-reported answer can be looked up directly.
   - **Off by default (`TRACING_ENABLED=false`):** when off, no Langfuse client is created, no callback handler is attached, no spans are built, and no network calls are made. The app runs normally without the Langfuse containers or keys, and `LANGFUSE_*` settings are not required. `trace_id` is `null` in the response and no `X-Trace-Id` header is sent. The switch is read at startup, so changing it needs an app restart (uvicorn `--reload` picks up `.env` changes). `retriever.py` still returns both candidate lists either way, since that costs nothing.
   - **Fail-open:** if tracing is on but Langfuse is down or misconfigured, `/query` still works. Tracing errors are logged and never raised. Spans are flushed at shutdown (lifespan) so none are lost.
   - `/ingest` is also traced as a single trace with per-file status and chunk counts.
   - `/health` reports `tracing: disabled` when off, and Langfuse connectivity when on.
   - **Privacy note:** traces contain user questions and document chunk text. Self-hosting keeps this on the local machine; `TRACE_INCLUDE_CHUNK_TEXT=false` stores only ids, scores and metadata.

8. **Chat History (`src/chats.py`, used by `src/main.py`):**
   - **Independent questions, no conversational memory.** Every `/query` is answered from the question alone. Chat history is **never** fed into retrieval or the prompt, so there is no query-rewriting step and no extra LLM call. Follow-ups like "what about page 3?" are not supported (documented limitation).
   - **Server-side storage in SQLite** (stdlib `sqlite3`, file at `CHAT_DB_PATH`), separate from Milvus (chat rows are relational, not vectors). The parent folder and the tables are created on startup if missing (`CREATE TABLE IF NOT EXISTS`).
   - **Schema** (defined once as a constant in `src/chats.py`):

     ```sql
     CREATE TABLE IF NOT EXISTS chats (
         id          TEXT PRIMARY KEY,                 -- uuid4 string
         title       TEXT    NOT NULL DEFAULT 'New chat',
         created_at  INTEGER NOT NULL,                 -- UTC epoch milliseconds
         updated_at  INTEGER NOT NULL                  -- UTC epoch milliseconds; bumped on every stored query
     );

     CREATE TABLE IF NOT EXISTS messages (
         id          INTEGER PRIMARY KEY AUTOINCREMENT, -- insertion order = display order
         chat_id     TEXT    NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
         role        TEXT    NOT NULL CHECK (role IN ('user', 'assistant')),
         content     TEXT    NOT NULL,                  -- question, or the answer text (including the refusal string)
         sources_json TEXT,                             -- assistant only: JSON array of sources; '[]' for a refusal; NULL for user rows
         latency_ms  INTEGER,                           -- assistant only
         trace_id    TEXT,                              -- assistant only; NULL when tracing is off
         created_at  INTEGER NOT NULL                   -- UTC epoch milliseconds
     );

     CREATE INDEX IF NOT EXISTS idx_chats_updated_at ON chats(updated_at DESC);  -- sidebar list, newest first
     CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id);   -- load one chat in order
     ```

   - **Column notes:**
     - `sources_json` holds the `sources` list exactly as `/query` returned it (each entry: `doc_id`, `source`, `page`, `chunk_type`, `bbox`, `snippet`). It is a snapshot, deliberately not normalized: a chat must keep showing what the answer was based on even after the document is deleted or re-ingested. This is the one intentional copy of chunk data, and it is small (top 4 snippets).
     - Nothing is derived-and-stored: message counts or "last message" previews are computed on read (no extra columns), in line with the no-duplicated-data rule.
     - Timestamps are epoch milliseconds (finer than Milvus's `ingested_at` seconds, so ordering in a busy chat is unambiguous). Message order relies on the autoincrement `id`, not on the timestamp.
   - **Connection settings (applied to every connection):** `PRAGMA foreign_keys = ON` (SQLite ignores `ON DELETE CASCADE` unless this is set per connection), `PRAGMA journal_mode = WAL` (persistent once set), and `PRAGMA busy_timeout = 5000`. `PRAGMA user_version = 1` records the schema version, so a later change can be migrated by checking it; there is no migration framework in the MVP.
   - **Query shapes:** list chats = `SELECT id, title, updated_at FROM chats ORDER BY updated_at DESC`; open a chat = the chat row plus `SELECT ... FROM messages WHERE chat_id = ? ORDER BY id`; the user + assistant insert and the `updated_at` bump run in a single transaction; `DELETE /chats` = `DELETE FROM chats` (cascade removes messages).
   - **Write path:** `POST /query` with a `chat_id` stores the user question and the assistant response **together, only on success**, in one transaction, and bumps `updated_at`. If the query fails at any stage, nothing is saved, so a client can safely retry the same question without creating a duplicate or leaving an unanswered question in the history. A refusal is a successful answer: it is stored like any other assistant message, with empty `sources`. Without `chat_id`, it behaves as before and nothing is stored. An unknown `chat_id` returns 404. `title` is set from the first question (truncated to ~60 chars, no LLM call) and can be renamed.
   - **Endpoints:** `POST /chats` creates an empty chat (`title` defaults to "New chat"); `GET /chats` lists chats newest-first (id, title, updated_at, no messages); `GET /chats/{chat_id}` returns the chat with all messages; `PATCH /chats/{chat_id}` renames; `DELETE /chats/{chat_id}` deletes one chat; `DELETE /chats` clears all. 404 for unknown ids.
   - **Single-user scope:** there is no auth, so all chats are shared by anyone who can reach the API. Stated in the README.
   - **Deleting a document** (`DELETE /documents/{doc_id}`) does not rewrite past chats. Old `sources` keep their `doc_id`; the UI treats a source whose document no longer exists as "document removed".
   - **Tracing link:** when tracing is on, `chat_id` is set as the Langfuse `session_id`, so all queries from one chat group together in the UI.
   - SQLite connection per request (or short-lived), with WAL mode, because FastAPI may call from several threads.

### Output Requirements
1. Provide the **complete, runnable code** for every file in `rag/`—no placeholders, no `pass` statements, and no `TODO`s. (The image captioning hook is not an exception: `NoOpCaptioner` is a fully working implementation that returns `None`.)
2. Add concise docstrings explaining *why* key architectural decisions are made (e.g., why `Snowflake/snowflake-arctic-embed-xs` is used, why Milvus built-in `BM25` + dense vectors solves keyword gaps and keeps indexes in sync, and why `FlashrankRerank` helps: it improves precision by putting the best chunks first and cutting noise, which also mitigates "lost-in-the-middle").
3. `README.md` must include a **Known limitations** section covering:
   - Images are detected and counted but not indexed (vision captioning hook exists, no captioner enabled).
   - Large tables are split like ordinary text (header not repeated, may cut mid-row).
   - Table detection works best on ruled or well-aligned tables; borderless tables may be read as plain text.
   - Scanned PDFs (no text layer) yield no text and an empty `bbox`; OCR is not supported.
   - `bbox` is one rectangle per chunk, so multi-column or wrapped chunks get a coarse box.
   - A changed file with an existing filename is rejected until the old document is deleted.
   - Questions are answered independently with no conversational memory; stored chat history is not used for retrieval or prompting.
   - Chat history is stored in a local SQLite file and is shared by everyone who can reach the API (no auth, no per-user separation).
4. Include exact terminal commands in `README.md` to create a virtual environment, install dependencies, start Milvus with `docker compose up -d`, configure `.env`, and (**optional, only when debugging**) enable tracing: start Langfuse with `docker compose -f docker-compose.langfuse.yml up -d`, create a project and API keys in the UI, put the keys in `.env`, set `TRACING_ENABLED=true`, and restart uvicorn, run `uvicorn`, ingest a PDF, and test `/query` via `curl`.

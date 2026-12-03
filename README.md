# RAG MVP

Hybrid retrieval-augmented generation over your PDFs: **FastAPI** + **LangChain**, **Milvus** (dense + built-in BM25, RRF fusion), **Flashrank** reranking, grounded answers with inline citations. A React UI lives in [`frontend/`](frontend/README.md).

```
PDF -> pymupdf (text, tables, image detection, word boxes) -> chunks (+ bbox)
    -> Arctic embeddings (dense) + Milvus BM25 function (sparse)  -> one Milvus collection
Question -> hybrid search (RRF, top 15) -> Flashrank rerank (top 4) -> gpt-4o-mini -> cited answer
```

Specs: [`plan.md`](plan.md) (backend), [`frontend_plan.md`](frontend_plan.md) (UI).

## Quick start (Windows PowerShell; on macOS/Linux use `source .venv/bin/activate` and `cp`)

```powershell
# 1. Python environment (3.11+)
py -3.13 -m venv .venv
.\.venv\Scripts\Activate.ps1
pip install -r requirements.txt

# 2. Start Milvus (single container, data in ./volumes)
docker compose up -d

# 3. Configure
Copy-Item .env.example .env
#    then edit .env and set OPENAI_API_KEY

# 4. Run the API  (first start downloads the embedding + reranker models)
uvicorn src.main:app --reload
```

Open <http://localhost:8000/docs> for the interactive API.

### Ingest a PDF and ask a question

```bash
# Option A: upload a file (409 if it is a duplicate or its name already exists)
curl -F "file=@./data/my.pdf" http://localhost:8000/ingest

# Option B: drop PDFs into ./data and ingest the whole folder
curl -X POST http://localhost:8000/ingest

# Ask
curl -X POST http://localhost:8000/query -H "Content-Type: application/json" \
     -d '{"question": "What does error code E-4417 mean?"}'

curl http://localhost:8000/health
curl http://localhost:8000/documents
```

Pass `"chat_id"` (from `POST /chats`) to `/query` to store the exchange in chat history.

## Endpoints

| Method | Path | Purpose |
|---|---|---|
| GET | `/health` | Per-service status (always 200 while the API is up) |
| POST | `/ingest` | Upload one PDF, or ingest every PDF in `DATA_DIR` |
| GET | `/documents` | List stored documents |
| DELETE | `/documents/{doc_id}` | Delete a document's chunks and file |
| GET | `/documents/{doc_id}/file` | Stream the stored PDF |
| POST | `/query` | Ask a question (optional `chat_id`) |
| GET/POST/DELETE | `/chats`, `/chats/{id}` (+ PATCH) | Server-side chat history |

## Optional: tracing with Langfuse (off by default)

```powershell
docker compose -f docker-compose.langfuse.yml up -d   # UI at http://localhost:3000
# create a project + API keys in the UI, then in .env:
#   TRACING_ENABLED=true  LANGFUSE_PUBLIC_KEY=...  LANGFUSE_SECRET_KEY=...
# restart uvicorn
```

Each `/query` becomes one trace with spans for `embed_query`, `hybrid_search` (the 15 candidates before reranking, with dense/sparse ranks), `rerank` (top 4 with scores and original ranks) and `generation`. **Edit the `# CHANGEME` secrets in the compose file first.**

> The SDK in `requirements.txt` is Langfuse **v2** (pinned `<3`), while the official compose file is a Langfuse **v4** server. This pairing has not been verified end to end. If traces do not show up, upgrade/downgrade the SDK to match the server.

## Notes on models

- First run downloads `Snowflake/snowflake-arctic-embed-xs` (HuggingFace) and the Flashrank reranker model.
- Queries are embedded with the Arctic query prefix; documents are not.

## Known limitations

- Images are detected and counted (`images_detected`) but not indexed. A captioner hook exists (`ImageCaptioner`), with a no-op default.
- Large tables are split like ordinary text (header row not repeated; may cut mid-row).
- Table detection works best on ruled or well-aligned tables; borderless tables may be read as plain text.
- Scanned PDFs (no text layer) yield no text; OCR is not supported.
- `bbox` is one rectangle per chunk, so multi-column or wrapped chunks get a coarse box.
- A changed file with an existing filename is rejected until the old document is deleted.
- Questions are answered independently with no conversational memory; stored chat history is never used for retrieval or prompting.
- Chat history is a local SQLite file shared by everyone who can reach the API (no auth, no per-user separation).
- CORS allows only the origins in `CORS_ORIGINS`; there is no authentication, so do not expose the API publicly.
- Chunk text is capped at 4096 characters (Milvus field limit). A PDF with a longer chunk is rejected with a clear error (nothing is ingested) rather than silently truncated.

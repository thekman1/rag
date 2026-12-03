"""FastAPI app: ingest, query, documents, chats and health.

Run:  uvicorn src.main:app --reload
"""
from __future__ import annotations

import logging
import time
from contextlib import asynccontextmanager
from datetime import datetime, timezone

from fastapi import FastAPI, File, HTTPException, Request, Response, UploadFile
from fastapi.middleware.cors import CORSMiddleware
from fastapi.responses import FileResponse
from langchain_huggingface import HuggingFaceEmbeddings
from pydantic import BaseModel, Field

from .chats import ChatStore
from .config import REFUSAL_TEXT, get_settings
from .generator import QueryResponse, build_chain, build_llm, generate, to_source
from .ingestion import (
    IngestError,
    Ingestor,
    InvalidPdf,
    get_client,
    sanitize_filename,
)
from .retriever import HybridRetriever
from .tracing import Tracer

log = logging.getLogger("rag")
logging.basicConfig(level=logging.INFO, format="%(asctime)s %(levelname)s %(name)s: %(message)s")

settings = get_settings()


@asynccontextmanager
async def lifespan(app: FastAPI):
    """Load heavy models once at startup so the first request is not slow."""
    app.state.startup_errors = {}
    app.state.client = get_client(settings)
    app.state.embeddings = HuggingFaceEmbeddings(
        model_name=settings.embedding_model, encode_kwargs={"normalize_embeddings": True}
    )
    app.state.ingestor = Ingestor(settings, app.state.client, app.state.embeddings)
    app.state.retriever = HybridRetriever(settings, app.state.client, app.state.embeddings)
    try:
        app.state.retriever.warm_up()
    except Exception as exc:  # noqa: BLE001 - surface through /health, don't crash the app
        log.exception("Model warm-up failed")
        app.state.startup_errors["models"] = str(exc)
    app.state.chain = build_chain(build_llm(settings))
    app.state.chats = ChatStore(settings.chat_db_path)
    app.state.tracer = Tracer(settings)
    settings.data_dir.mkdir(parents=True, exist_ok=True)
    log.info("Startup complete")
    yield
    app.state.tracer.flush()


app = FastAPI(title="RAG MVP", lifespan=lifespan)
app.add_middleware(
    CORSMiddleware,
    allow_origins=settings.cors_origins,
    allow_methods=["*"],
    allow_headers=["*"],
    expose_headers=["X-Trace-Id"],
)


# --------------------------------------------------------------------------------------
# Models
# --------------------------------------------------------------------------------------
class QueryRequest(BaseModel):
    question: str = Field(min_length=1, max_length=settings.max_question_chars)
    chat_id: str | None = None


class RenameRequest(BaseModel):
    title: str = Field(min_length=1, max_length=120)


# --------------------------------------------------------------------------------------
# Health
# --------------------------------------------------------------------------------------
@app.get("/health")
def health(request: Request):
    """Always 200 while the API is up, so a client can tell 'API up, dependency down' from
    'API unreachable'. The LLM check only verifies configuration (no paid call per poll)."""
    st = request.app.state
    services: dict[str, dict] = {}

    try:
        st.client.list_collections()
        services["milvus"] = {"status": "ok", "detail": settings.milvus_uri}
    except Exception as exc:  # noqa: BLE001
        services["milvus"] = {"status": "down", "detail": str(exc)[:200]}

    models_err = st.startup_errors.get("models")
    services["embedder"] = (
        {"status": "down", "detail": models_err} if models_err else {"status": "ok", "detail": settings.embedding_model}
    )
    services["reranker"] = {"status": "down", "detail": models_err} if models_err else {"status": "ok", "detail": "flashrank"}
    services["llm"] = (
        {"status": "ok", "detail": settings.llm_model}
        if settings.openai_api_key
        else {"status": "down", "detail": "OPENAI_API_KEY is not set"}
    )
    t_status, t_detail = st.tracer.check()
    services["tracing"] = {"status": t_status, "detail": t_detail}

    if services["milvus"]["status"] == "down" or services["llm"]["status"] == "down":
        overall = "down"
    elif any(s["status"] == "down" for s in services.values()):
        overall = "degraded"
    else:
        overall = "ok"
    return {"status": overall, "checked_at": datetime.now(timezone.utc).isoformat(), "services": services}


# --------------------------------------------------------------------------------------
# Ingest & documents
# --------------------------------------------------------------------------------------
def _result_dict(r) -> dict:
    return {
        "source": r.source, "status": r.status, "doc_id": r.doc_id, "chunks": r.chunks,
        "pages": r.pages, "images_detected": r.images_detected, "message": r.message,
    }


@app.post("/ingest")
async def ingest(request: Request, file: UploadFile | None = File(default=None)):
    """No file: ingest every PDF in DATA_DIR (per-file status, always 200).
    With a file: save it to DATA_DIR and ingest it (409 on duplicate / name conflict)."""
    st = request.app.state
    tracer: Tracer = st.tracer
    trace = tracer.start("ingest", input={"upload": bool(file)}, session_id=None, metadata={})

    try:
        if file is None:
            summary = st.ingestor.ingest_folder()
            body = {
                "documents": summary.documents, "chunks": summary.chunks,
                "images_detected": summary.images_detected,
                "files": [_result_dict(f) for f in summary.files],
            }
            trace.end(output=body)
            return body

        name = sanitize_filename(file.filename or "")
        data = await file.read(settings.max_upload_mb * 1024 * 1024 + 1)
        if len(data) > settings.max_upload_mb * 1024 * 1024:
            raise HTTPException(413, f"File is larger than {settings.max_upload_mb} MB.")
        if not data.startswith(b"%PDF"):
            raise HTTPException(422, "That file is not a valid PDF.")

        result = st.ingestor.ingest_bytes(name, data)
        if result.status in ("duplicate", "name_conflict"):
            raise HTTPException(409, result.message)
        if result.status == "invalid":
            raise HTTPException(422, result.message)

        # Keep the original on disk so the viewer can serve it (name is already sanitized).
        (settings.data_dir / name).write_bytes(data)
        body = {
            "documents": 1, "chunks": result.chunks, "images_detected": result.images_detected,
            "files": [_result_dict(result)], **_result_dict(result),
        }
        trace.end(output=body)
        return body
    except InvalidPdf as exc:
        raise HTTPException(422, str(exc)) from exc
    except IngestError as exc:
        raise HTTPException(422, str(exc)) from exc
    finally:
        tracer.flush()


@app.get("/documents")
def list_documents(request: Request):
    return request.app.state.ingestor.list_documents()


@app.delete("/documents/{doc_id}", status_code=204)
def delete_document(doc_id: str, request: Request):
    ing: Ingestor = request.app.state.ingestor
    doc = ing.get_document(doc_id)
    if doc is None:
        raise HTTPException(404, "Document not found.")
    ing.delete_document(doc_id)
    # Remove the stored PDF too, so re-ingesting a changed file under the same name works.
    try:
        (settings.data_dir / sanitize_filename(doc["source"])).unlink(missing_ok=True)
    except (InvalidPdf, OSError):
        log.warning("Could not remove file for %s", doc["source"])
    return Response(status_code=204)


@app.get("/documents/{doc_id}/file")
def document_file(doc_id: str, request: Request):
    doc = request.app.state.ingestor.get_document(doc_id)
    if doc is None:
        raise HTTPException(404, "Document not found.")
    try:
        path = settings.data_dir / sanitize_filename(doc["source"])
    except InvalidPdf as exc:
        raise HTTPException(404, "Document file not found.") from exc
    if not path.is_file():
        raise HTTPException(404, "The PDF file is missing on disk.")
    return FileResponse(path, media_type="application/pdf", filename=path.name)


# --------------------------------------------------------------------------------------
# Query
# --------------------------------------------------------------------------------------
@app.post("/query", response_model=QueryResponse)
def query(body: QueryRequest, request: Request, response: Response):
    st = request.app.state
    chats: ChatStore = st.chats
    if body.chat_id and not chats.exists(body.chat_id):
        raise HTTPException(404, "Chat not found.")

    t0 = time.perf_counter()
    trace = st.tracer.start(
        "query",
        input={"question": body.question},
        session_id=body.chat_id,
        metadata={
            "embedding_model": settings.embedding_model, "llm_model": settings.llm_model,
            "initial_top_k": settings.initial_top_k, "rerank_top_n": settings.rerank_top_n,
            "chunk_size": settings.chunk_size, "fusion": "RRF(k=60)",
        },
    )
    try:
        retrieval = st.retriever.retrieve(body.question)

        def snap(doc, **extra):
            m = doc.metadata
            item = {
                "id": m.get("id"), "doc_id": m["doc_id"], "source": m["source"], "page": m["page"],
                "chunk_type": m["chunk_type"], "bbox": m.get("bbox"), **extra,
                "snippet": " ".join(doc.page_content.split())[:200],
            }
            if settings.trace_include_chunk_text:
                item["text"] = doc.page_content
            return item

        trace.span("embed_query", metadata={"ms": retrieval.timings_ms.get("embed_query")})
        trace.span(
            "hybrid_search",
            input={"question": body.question, "k": settings.initial_top_k},
            output=[
                snap(c.document, rank=c.rank, fused_score=c.fused_score, dense_rank=c.dense_rank, sparse_rank=c.sparse_rank)
                for c in retrieval.candidates
            ],
            metadata={"ms": retrieval.timings_ms.get("hybrid_search"), "index_empty": retrieval.index_empty},
        )
        trace.span(
            "rerank",
            output=[snap(r.document, rank=r.rank, score=r.score, original_rank=r.original_rank) for r in retrieval.reranked],
            metadata={"ms": retrieval.timings_ms.get("rerank")},
        )

        if retrieval.index_empty or not retrieval.reranked:
            answer, sources, refused = REFUSAL_TEXT, [], True
        else:
            docs = [r.document for r in retrieval.reranked]
            gen = generate(st.chain, body.question, docs, callbacks=trace.callbacks())
            answer, refused = gen.answer, gen.refused
            # A refusal is supported by nothing, so it returns no sources.
            sources = [] if refused else [to_source(d) for d in docs]
            trace.span(
                "generation", input=gen.prompt_text, output=gen.answer,
                metadata={"refused": refused, "ms": gen.llm_ms},
            )

        latency_ms = int((time.perf_counter() - t0) * 1000)
        trace_id = trace.trace_id
        payload = QueryResponse(answer=answer, sources=sources, latency_ms=latency_ms, trace_id=trace_id)

        # Store question + answer together, only now that everything succeeded.
        if body.chat_id:
            chats.add_exchange(
                body.chat_id, body.question, answer, [s.model_dump() for s in sources], latency_ms, trace_id
            )
        trace.end(output=answer, metadata={"refused": refused, "index_empty": retrieval.index_empty})
        if trace_id:
            response.headers["X-Trace-Id"] = trace_id
        return payload
    except HTTPException:
        raise
    except Exception as exc:  # noqa: BLE001
        log.exception("Query failed")
        trace.end(metadata={"error": str(exc)})
        raise HTTPException(500, "The query failed. Check the server logs.") from exc
    finally:
        st.tracer.flush()


# --------------------------------------------------------------------------------------
# Chats
# --------------------------------------------------------------------------------------
@app.get("/chats")
def list_chats(request: Request):
    return request.app.state.chats.list_chats()


@app.post("/chats", status_code=201)
def create_chat(request: Request):
    return request.app.state.chats.create_chat()


@app.get("/chats/{chat_id}")
def get_chat(chat_id: str, request: Request):
    chat = request.app.state.chats.get_chat(chat_id)
    if chat is None:
        raise HTTPException(404, "Chat not found.")
    return chat


@app.patch("/chats/{chat_id}")
def rename_chat(chat_id: str, body: RenameRequest, request: Request):
    chat = request.app.state.chats.rename_chat(chat_id, body.title.strip())
    if chat is None:
        raise HTTPException(404, "Chat not found.")
    return chat


@app.delete("/chats/{chat_id}", status_code=204)
def delete_chat(chat_id: str, request: Request):
    if not request.app.state.chats.delete_chat(chat_id):
        raise HTTPException(404, "Chat not found.")
    return Response(status_code=204)


@app.delete("/chats", status_code=204)
def clear_chats(request: Request):
    request.app.state.chats.clear_all()
    return Response(status_code=204)

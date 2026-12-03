"""PDF ingestion: extraction (text + tables + image detection), chunking, dedup, Milvus storage.

Key decisions (why):
* Milvus is the single source of truth. Dense vectors are written by the app; the sparse BM25
  vectors are produced by Milvus's built-in BM25 *function* from the `text` field, so the
  dense and sparse indexes can never drift apart and there is no in-memory BM25 to rebuild.
* `pymupdf` is used directly (not PyMuPDFLoader) because the loader returns page text only;
  we need word-level boxes so each chunk gets a `bbox` for UI highlighting.
* Ingestion is append-only. Duplicates are detected by content hash (`doc_id`), and a changed
  file under an existing name is rejected, so a stale version can never silently coexist.
* Embedding model: Snowflake/snowflake-arctic-embed-xs is tiny (384-d, ~23M params), runs on
  CPU, and is strong for its size on retrieval benchmarks, which suits a local MVP.
"""
from __future__ import annotations

import hashlib
import logging
import re
import time
from dataclasses import dataclass, field
from pathlib import Path
from typing import Protocol

import pymupdf
from langchain_core.documents import Document
from langchain_text_splitters import RecursiveCharacterTextSplitter
from pymilvus import (
    DataType,
    Function,
    FunctionType,
    MilvusClient,
)

from .config import Settings

log = logging.getLogger(__name__)

DENSE_FIELD = "dense"
SPARSE_FIELD = "sparse"
TEXT_FIELD = "text"
# Scalar fields returned with every hit (everything except vectors).
OUTPUT_FIELDS = ["id", "text", "doc_id", "source", "page", "chunk_index", "chunk_type", "bbox", "ingested_at"]


# --------------------------------------------------------------------------------------
# Errors
# --------------------------------------------------------------------------------------
class IngestError(Exception):
    """Base class for ingestion problems that map to a client-visible status."""


class DuplicateDocument(IngestError):
    pass


class NameConflict(IngestError):
    pass


class InvalidPdf(IngestError):
    pass


# --------------------------------------------------------------------------------------
# Image captioning hook (placeholder: ships as a working no-op)
# --------------------------------------------------------------------------------------
class ImageCaptioner(Protocol):
    def caption(self, image_bytes: bytes) -> str | None: ...


class NoOpCaptioner:
    """Default captioner: indexes nothing. A vision-LLM captioner can replace it later by
    implementing `caption()`; its text would become a chunk_type="image" chunk."""

    def caption(self, image_bytes: bytes) -> str | None:  # noqa: ARG002
        return None


# --------------------------------------------------------------------------------------
# Results
# --------------------------------------------------------------------------------------
@dataclass
class IngestResult:
    source: str
    status: str  # ingested | duplicate | name_conflict | invalid
    doc_id: str | None = None
    chunks: int = 0
    pages: int = 0
    images_detected: int = 0
    message: str | None = None


@dataclass
class IngestSummary:
    files: list[IngestResult] = field(default_factory=list)

    @property
    def documents(self) -> int:
        return sum(1 for f in self.files if f.status == "ingested")

    @property
    def chunks(self) -> int:
        return sum(f.chunks for f in self.files)

    @property
    def images_detected(self) -> int:
        return sum(f.images_detected for f in self.files)


# --------------------------------------------------------------------------------------
# Filename safety
# --------------------------------------------------------------------------------------
_SAFE_NAME = re.compile(r"[^A-Za-z0-9._ \-()]")


def sanitize_filename(name: str) -> str:
    """Strip any directory part and unsafe characters (blocks path traversal)."""
    base = Path(name.replace("\\", "/")).name
    base = _SAFE_NAME.sub("_", base).strip(" .")
    if not base.lower().endswith(".pdf"):
        raise InvalidPdf("Only .pdf files are accepted.")
    if len(base) > 255:
        stem = base[:-4][:240]
        base = f"{stem}.pdf"
    return base


# --------------------------------------------------------------------------------------
# Milvus: schema + client
# --------------------------------------------------------------------------------------
def get_client(settings: Settings) -> MilvusClient:
    return MilvusClient(uri=settings.milvus_uri)


def ensure_collection(client: MilvusClient, settings: Settings) -> None:
    """Create the collection (explicit typed fields, BM25 function, indexes) if missing.

    The schema lives in this one place. `id` and `text` are Milvus's own primary key and text
    field, so they are not duplicated into a metadata dict.
    """
    name = settings.milvus_collection
    if client.has_collection(name):
        return

    schema = client.create_schema(auto_id=False, enable_dynamic_field=False)
    schema.add_field("id", DataType.VARCHAR, is_primary=True, max_length=64)
    schema.add_field(
        TEXT_FIELD, DataType.VARCHAR, max_length=settings.max_chunk_chars, enable_analyzer=True,
        analyzer_params={"type": "english"},
    )
    schema.add_field(DENSE_FIELD, DataType.FLOAT_VECTOR, dim=settings.embedding_dim)
    schema.add_field(SPARSE_FIELD, DataType.SPARSE_FLOAT_VECTOR)
    schema.add_field("doc_id", DataType.VARCHAR, max_length=64)
    schema.add_field("source", DataType.VARCHAR, max_length=255)
    schema.add_field("page", DataType.INT64)  # 1-indexed
    schema.add_field("chunk_index", DataType.INT64)
    schema.add_field("chunk_type", DataType.VARCHAR, max_length=16)
    schema.add_field("bbox", DataType.ARRAY, element_type=DataType.FLOAT, max_capacity=4)
    schema.add_field("ingested_at", DataType.INT64)  # UTC epoch seconds

    # Milvus computes `sparse` from `text` at insert time (BM25 scoring happens in the DB).
    schema.add_function(
        Function(
            name="text_bm25",
            input_field_names=[TEXT_FIELD],
            output_field_names=[SPARSE_FIELD],
            function_type=FunctionType.BM25,
        )
    )

    index_params = client.prepare_index_params()
    index_params.add_index(DENSE_FIELD, index_type="HNSW", metric_type="COSINE", params={"M": 16, "efConstruction": 200})
    index_params.add_index(
        SPARSE_FIELD, index_type="SPARSE_INVERTED_INDEX", metric_type="BM25",
        params={"inverted_index_algo": "DAAT_MAXSCORE"},
    )
    index_params.add_index("doc_id", index_type="INVERTED")
    index_params.add_index("source", index_type="INVERTED")

    client.create_collection(collection_name=name, schema=schema, index_params=index_params)
    log.info("Created Milvus collection %s", name)


# --------------------------------------------------------------------------------------
# Extraction
# --------------------------------------------------------------------------------------
@dataclass
class _Piece:
    """A chunk-to-be before IDs and embeddings are assigned."""
    text: str
    page: int
    chunk_type: str
    bbox: list[float]
    y0: float


def _union(boxes: list[tuple[float, float, float, float]]) -> list[float]:
    if not boxes:
        return []
    return [
        round(min(b[0] for b in boxes), 2),
        round(min(b[1] for b in boxes), 2),
        round(max(b[2] for b in boxes), 2),
        round(max(b[3] for b in boxes), 2),
    ]


def _inside(word_box: tuple[float, float, float, float], table_box: tuple[float, float, float, float]) -> bool:
    """A word belongs to a table if its centre lies inside the table rectangle."""
    cx = (word_box[0] + word_box[2]) / 2
    cy = (word_box[1] + word_box[3]) / 2
    return table_box[0] <= cx <= table_box[2] and table_box[1] <= cy <= table_box[3]


def _page_text_and_spans(words: list[tuple]) -> tuple[str, list[tuple[int, int, tuple[float, float, float, float]]]]:
    """Build page text from words in reading order, recording each word's character span.

    PyMuPDF word tuple: (x0, y0, x1, y1, word, block_no, line_no, word_no). Sorting by
    (block, line, word) gives reading order and lets us keep line breaks, which helps the
    recursive splitter break on natural boundaries.
    """
    ordered = sorted(words, key=lambda w: (w[5], w[6], w[7]))
    parts: list[str] = []
    spans: list[tuple[int, int, tuple[float, float, float, float]]] = []
    pos = 0
    prev: tuple[int, int] | None = None
    for w in ordered:
        key = (w[5], w[6])
        if prev is not None:
            sep = "\n\n" if key[0] != prev[0] else ("\n" if key[1] != prev[1] else " ")
            parts.append(sep)
            pos += len(sep)
        start = pos
        parts.append(w[4])
        pos += len(w[4])
        spans.append((start, pos, (w[0], w[1], w[2], w[3])))
        prev = key
    return "".join(parts), spans


def extract_pieces(
    pdf: pymupdf.Document, splitter: RecursiveCharacterTextSplitter, captioner: ImageCaptioner, min_image_px: int
) -> tuple[list[_Piece], int]:
    """Return ordered pieces (text + table + image chunks) and the count of detected images."""
    pieces: list[_Piece] = []
    images_detected = 0

    for page_index in range(pdf.page_count):
        page = pdf[page_index]
        page_no = page_index + 1  # 1-indexed for humans and citations
        page_pieces: list[_Piece] = []

        # --- tables: one chunk each, Markdown, with the table's own bbox ---
        table_boxes: list[tuple[float, float, float, float]] = []
        try:
            tables = page.find_tables().tables
        except Exception:  # find_tables can fail on odd pages; fall back to plain text
            log.warning("find_tables failed on page %d", page_no, exc_info=True)
            tables = []
        for table in tables:
            try:
                md = table.to_markdown().strip()
            except Exception:
                continue
            if not md:
                continue
            box = tuple(float(v) for v in table.bbox)
            table_boxes.append(box)  # type: ignore[arg-type]
            for part in splitter.split_text(md):  # oversize tables split like text (documented limitation)
                page_pieces.append(_Piece(part, page_no, "table", [round(v, 2) for v in box], box[1]))

        # --- text: words outside tables, split with start offsets so chunks map back to boxes ---
        words = [w for w in page.get_text("words") if not any(_inside(w[:4], tb) for tb in table_boxes)]
        if words:
            text, spans = _page_text_and_spans(words)
            for doc in splitter.create_documents([text]):
                start = doc.metadata.get("start_index", 0)
                end = start + len(doc.page_content)
                boxes = [b for (s, e, b) in spans if s < end and e > start]
                if not doc.page_content.strip():
                    continue
                page_pieces.append(
                    _Piece(doc.page_content, page_no, "text", _union(boxes), min((b[1] for b in boxes), default=0.0))
                )

        # --- images: detect, count, optionally caption (default captioner returns None) ---
        for info in page.get_image_info(xrefs=True):
            width, height = info.get("width", 0), info.get("height", 0)
            if width < min_image_px or height < min_image_px:
                continue  # decorative icon
            images_detected += 1
            xref = info.get("xref", 0)
            if not xref:
                continue
            try:
                caption = captioner.caption(pdf.extract_image(xref)["image"])
            except Exception:
                log.warning("Image captioning failed on page %d", page_no, exc_info=True)
                caption = None
            if caption:
                bbox = [round(float(v), 2) for v in info["bbox"]]
                page_pieces.append(_Piece(caption, page_no, "image", bbox, bbox[1]))

        # Reading order within the page: top to bottom.
        page_pieces.sort(key=lambda p: p.y0)
        pieces.extend(page_pieces)

    return pieces, images_detected


# --------------------------------------------------------------------------------------
# Public API
# --------------------------------------------------------------------------------------
def file_hash(data: bytes) -> str:
    return hashlib.sha256(data).hexdigest()


def _chunk_id(doc_id: str, chunk_index: int) -> str:
    return hashlib.sha256(f"{doc_id}:{chunk_index}".encode()).hexdigest()


def _esc(value: str) -> str:
    return value.replace("\\", "\\\\").replace('"', '\\"')


class Ingestor:
    def __init__(self, settings: Settings, client: MilvusClient, embeddings, captioner: ImageCaptioner | None = None):
        self.settings = settings
        self.client = client
        self.embeddings = embeddings
        self.captioner: ImageCaptioner = captioner or NoOpCaptioner()
        self.splitter = RecursiveCharacterTextSplitter(
            chunk_size=settings.chunk_size,
            chunk_overlap=settings.chunk_overlap,
            add_start_index=True,
        )

    # -- document lookups (the "file map" is derived from the collection, no registry) --
    def _exists(self, expr: str) -> bool:
        return bool(self.client.query(self.settings.milvus_collection, filter=expr, output_fields=["doc_id"], limit=1))

    def ingest_bytes(self, source: str, data: bytes) -> IngestResult:
        """Ingest one PDF given its bytes. Never raises for expected cases; returns a status."""
        ensure_collection(self.client, self.settings)
        source = sanitize_filename(source)
        doc_id = file_hash(data)

        if self._exists(f'doc_id == "{doc_id}"'):
            return IngestResult(source, "duplicate", doc_id, message="This exact file is already ingested.")
        if self._exists(f'source == "{_esc(source)}"'):
            return IngestResult(
                source, "name_conflict", doc_id,
                message=f'A different file named "{source}" already exists. Delete it first, then re-ingest.',
            )

        try:
            pdf = pymupdf.open(stream=data, filetype="pdf")
        except Exception as exc:
            raise InvalidPdf(f"Could not read this PDF: {exc}") from exc

        with pdf:
            pieces, images = extract_pieces(pdf, self.splitter, self.captioner, self.settings.min_image_px)
            page_count = pdf.page_count

        if not pieces:
            return IngestResult(
                source, "invalid", doc_id, pages=page_count, images_detected=images,
                message="No extractable text found (scanned PDFs are not supported).",
            )

        # Fail loudly rather than silently drop content: Milvus rejects over-long VARCHAR anyway.
        too_long = [p for p in pieces if len(p.text) > self.settings.max_chunk_chars]
        if too_long:
            raise InvalidPdf(
                f"{len(too_long)} chunk(s) exceed {self.settings.max_chunk_chars} characters "
                f"(first on page {too_long[0].page}). Nothing was ingested."
            )
        texts = [p.text for p in pieces]
        vectors = self.embeddings.embed_documents(texts)  # documents get no query prefix
        now = int(time.time())
        rows = [
            {
                "id": _chunk_id(doc_id, i),
                "text": texts[i],
                DENSE_FIELD: vectors[i],
                "doc_id": doc_id,
                "source": source,
                "page": p.page,
                "chunk_index": i,
                "chunk_type": p.chunk_type,
                "bbox": p.bbox,
                "ingested_at": now,
            }
            for i, p in enumerate(pieces)
        ]
        # upsert + deterministic id = safe to retry after a partial failure
        for start in range(0, len(rows), 256):
            self.client.upsert(self.settings.milvus_collection, rows[start : start + 256])
        self.client.flush(self.settings.milvus_collection)

        return IngestResult(source, "ingested", doc_id, chunks=len(rows), pages=page_count, images_detected=images)

    def ingest_folder(self) -> IngestSummary:
        summary = IngestSummary()
        data_dir = self.settings.data_dir
        data_dir.mkdir(parents=True, exist_ok=True)
        for path in sorted(data_dir.glob("*.pdf")):
            try:
                summary.files.append(self.ingest_bytes(path.name, path.read_bytes()))
            except IngestError as exc:
                summary.files.append(IngestResult(path.name, "invalid", message=str(exc)))
        return summary

    # -- document listing / deletion --
    def list_documents(self) -> list[dict]:
        name = self.settings.milvus_collection
        if not self.client.has_collection(name):
            return []
        docs: dict[str, dict] = {}
        iterator = self.client.query_iterator(
            name, batch_size=1000, filter='doc_id != ""', output_fields=["doc_id", "source", "page", "ingested_at"]
        )
        try:
            while True:
                batch = iterator.next()
                if not batch:
                    break
                for row in batch:
                    d = docs.setdefault(
                        row["doc_id"],
                        {"doc_id": row["doc_id"], "source": row["source"], "page_count": 0, "chunk_count": 0,
                         "ingested_at": row["ingested_at"]},
                    )
                    d["chunk_count"] += 1
                    d["page_count"] = max(d["page_count"], row["page"])
        finally:
            iterator.close()
        return sorted(docs.values(), key=lambda d: d["ingested_at"], reverse=True)

    def get_document(self, doc_id: str) -> dict | None:
        return next((d for d in self.list_documents() if d["doc_id"] == doc_id), None)

    def delete_document(self, doc_id: str) -> bool:
        name = self.settings.milvus_collection
        if not self.client.has_collection(name) or not self._exists(f'doc_id == "{_esc(doc_id)}"'):
            return False
        self.client.delete(name, filter=f'doc_id == "{_esc(doc_id)}"')
        self.client.flush(name)
        return True

    def count_chunks(self) -> int:
        name = self.settings.milvus_collection
        if not self.client.has_collection(name):
            return 0
        return int(self.client.get_collection_stats(name).get("row_count", 0))


def to_document(row: dict) -> Document:
    """Milvus row -> LangChain Document. `text` is the content; the rest is metadata."""
    meta = {k: row[k] for k in OUTPUT_FIELDS if k in row and k != "text"}
    return Document(page_content=row["text"], metadata=meta)

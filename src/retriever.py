"""Hybrid retrieval (dense + Milvus built-in BM25, RRF fusion) followed by Flashrank reranking.

Why hybrid: dense embeddings capture meaning but miss exact tokens (ids, error codes, rare
names); BM25 nails exact keywords but misses paraphrases. Running both inside Milvus and
fusing with Reciprocal Rank Fusion gives candidates that either signal found.

Why rerank: first-stage retrieval is tuned for recall over many chunks. A cross-encoder
(Flashrank) reads query + chunk together, so it is more precise at picking the few chunks
that actually answer the question. Putting the best chunks first and cutting noise also
mitigates "lost-in-the-middle" (LLMs under-use context buried mid-prompt).

The two lists (fused candidates, reranked top-N) are returned separately so each stage can be
traced and compared.
"""
from __future__ import annotations

import logging
import time
from dataclasses import dataclass, field

from langchain_community.document_compressors.flashrank_rerank import FlashrankRerank
from langchain_core.documents import Document
from pymilvus import AnnSearchRequest, MilvusClient, RRFRanker

from .config import QUERY_PREFIX, Settings
from .ingestion import DENSE_FIELD, OUTPUT_FIELDS, SPARSE_FIELD, TEXT_FIELD, to_document

log = logging.getLogger(__name__)


@dataclass
class Candidate:
    """One fused candidate with its rank, fused score and (when available) per-signal ranks."""
    document: Document
    rank: int
    fused_score: float
    dense_rank: int | None = None
    sparse_rank: int | None = None


@dataclass
class RerankedItem:
    document: Document
    rank: int
    score: float
    original_rank: int


@dataclass
class RetrievalResult:
    candidates: list[Candidate] = field(default_factory=list)
    reranked: list[RerankedItem] = field(default_factory=list)
    timings_ms: dict[str, float] = field(default_factory=dict)
    index_empty: bool = False


class HybridRetriever:
    def __init__(self, settings: Settings, client: MilvusClient, embeddings):
        self.settings = settings
        self.client = client
        self.embeddings = embeddings
        # Loaded once at startup (lifespan warm-up) so the first query isn't slow.
        self.reranker = FlashrankRerank(top_n=settings.rerank_top_n)

    def warm_up(self) -> None:
        self.embeddings.embed_query(QUERY_PREFIX + "warm up")
        self.reranker.compress_documents([Document(page_content="warm up")], "warm up")

    def _collection_has_rows(self) -> bool:
        name = self.settings.milvus_collection
        if not self.client.has_collection(name):
            return False
        return int(self.client.get_collection_stats(name).get("row_count", 0)) > 0

    def _hybrid_search(self, question: str, qvec: list[float], k: int) -> list[Candidate]:
        name = self.settings.milvus_collection
        # Over-fetch per signal so fusion has material to work with.
        per_signal = max(k * 2, k)
        dense_req = AnnSearchRequest(data=[qvec], anns_field=DENSE_FIELD, param={"metric_type": "COSINE", "params": {"ef": 64}}, limit=per_signal)
        # BM25: the raw query TEXT goes in; Milvus tokenises and scores it with the same analyzer.
        sparse_req = AnnSearchRequest(data=[question], anns_field=SPARSE_FIELD, param={"metric_type": "BM25"}, limit=per_signal)
        hits = self.client.hybrid_search(
            name, reqs=[dense_req, sparse_req], ranker=RRFRanker(60), limit=k, output_fields=OUTPUT_FIELDS
        )[0]

        # Per-signal ranks (best effort): rerun each signal alone to expose where each hit came from.
        dense_rank, sparse_rank = self._signal_ranks(question, qvec, per_signal)
        out: list[Candidate] = []
        for i, hit in enumerate(hits, start=1):
            row = hit["entity"] if "entity" in hit else hit
            row = {**row, "id": hit.get("id", row.get("id"))}
            out.append(
                Candidate(
                    document=to_document(row),
                    rank=i,
                    fused_score=float(hit.get("distance", 0.0)),
                    dense_rank=dense_rank.get(row["id"]),
                    sparse_rank=sparse_rank.get(row["id"]),
                )
            )
        return out

    def _signal_ranks(self, question: str, qvec: list[float], limit: int) -> tuple[dict[str, int], dict[str, int]]:
        name = self.settings.milvus_collection
        try:
            d = self.client.search(name, data=[qvec], anns_field=DENSE_FIELD, limit=limit, search_params={"metric_type": "COSINE"}, output_fields=["id"])[0]
            s = self.client.search(name, data=[question], anns_field=SPARSE_FIELD, limit=limit, search_params={"metric_type": "BM25"}, output_fields=["id"])[0]
        except Exception:
            log.warning("Could not compute per-signal ranks", exc_info=True)
            return {}, {}
        return ({h["id"]: i for i, h in enumerate(d, 1)}, {h["id"]: i for i, h in enumerate(s, 1)})

    def retrieve(self, question: str) -> RetrievalResult:
        result = RetrievalResult()
        if not self._collection_has_rows():
            result.index_empty = True
            return result

        t0 = time.perf_counter()
        qvec = self.embeddings.embed_query(QUERY_PREFIX + question)  # prefix on queries only
        t1 = time.perf_counter()
        result.candidates = self._hybrid_search(question, qvec, self.settings.initial_top_k)
        t2 = time.perf_counter()

        if result.candidates:
            docs = [c.document for c in result.candidates]
            # Map each doc back to its fused rank via its chunk id.
            by_id = {c.document.metadata["id"]: c.rank for c in result.candidates}
            ranked = self.reranker.compress_documents(docs, question)
            for i, doc in enumerate(ranked, start=1):
                score = float(doc.metadata.get("relevance_score", 0.0))
                result.reranked.append(
                    RerankedItem(doc, i, score, by_id.get(doc.metadata.get("id"), 0))
                )
        t3 = time.perf_counter()

        result.timings_ms = {
            "embed_query": round((t1 - t0) * 1000, 1),
            "hybrid_search": round((t2 - t1) * 1000, 1),
            "rerank": round((t3 - t2) * 1000, 1),
        }
        return result

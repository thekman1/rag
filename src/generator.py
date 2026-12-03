"""Grounded generation: an LCEL chain with a strict prompt, inline citations and refusal.

Why a strict prompt: the model must answer only from retrieved context and cite every claim as
[filename.pdf, p. X], so answers are auditable. When the context lacks the answer it must emit
the exact refusal string, which the API also uses to return empty `sources`.
"""
from __future__ import annotations

import time
from dataclasses import dataclass

from langchain_core.documents import Document
from langchain_core.output_parsers import StrOutputParser
from langchain_core.prompts import ChatPromptTemplate
from langchain_core.runnables import RunnableLambda
from langchain_openai import ChatOpenAI
from pydantic import BaseModel

from .config import REFUSAL_TEXT, Settings

SYSTEM_PROMPT = f"""You are a careful assistant that answers questions strictly from the provided context.

Rules:
1. Answer ONLY using the context below. Do not use outside knowledge.
2. Cite every claim inline as [filename.pdf, p. X], using the Source and Page shown in each context header.
3. If the answer is not contained in the context, respond with exactly this sentence and nothing else:
   "{REFUSAL_TEXT}"
4. Tables in the context are Markdown; read them carefully.
"""

HUMAN_PROMPT = "Context:\n{context}\n\nQuestion: {question}"


class SourceOut(BaseModel):
    doc_id: str
    source: str
    page: int
    chunk_type: str
    bbox: list[float]
    snippet: str


class QueryResponse(BaseModel):
    answer: str
    sources: list[SourceOut]
    latency_ms: int
    trace_id: str | None = None


def format_context(docs: list[Document]) -> str:
    """Prefix every chunk with an explicit metadata header the model can cite from."""
    blocks = []
    for d in docs:
        m = d.metadata
        blocks.append(f"[Source: {m['source']}, Page: {m['page']}]\n{d.page_content}")
    return "\n\n---\n\n".join(blocks)


def to_source(doc: Document, snippet_chars: int = 300) -> SourceOut:
    m = doc.metadata
    text = " ".join(doc.page_content.split())
    return SourceOut(
        doc_id=m["doc_id"],
        source=m["source"],
        page=int(m["page"]),
        chunk_type=m["chunk_type"],
        bbox=[float(v) for v in (m.get("bbox") or [])],
        snippet=text if len(text) <= snippet_chars else text[: snippet_chars - 1].rstrip() + "…",
    )


@dataclass
class Generation:
    answer: str
    prompt_text: str
    refused: bool
    llm_ms: float


def build_llm(settings: Settings) -> ChatOpenAI:
    kwargs: dict = {"model": settings.llm_model, "temperature": 0, "api_key": settings.openai_api_key or "missing"}
    if settings.llm_base_url:
        kwargs["base_url"] = settings.llm_base_url
    return ChatOpenAI(**kwargs)


def build_chain(llm: ChatOpenAI):
    """LCEL pipeline: {docs, question} -> context formatting -> prompt -> LLM -> text."""
    prompt = ChatPromptTemplate.from_messages([("system", SYSTEM_PROMPT), ("human", HUMAN_PROMPT)])
    return (
        {
            "context": RunnableLambda(lambda x: format_context(x["docs"])),
            "question": RunnableLambda(lambda x: x["question"]),
        }
        | prompt
        | llm
        | StrOutputParser()
    )


def generate(chain, question: str, docs: list[Document], callbacks: list | None = None) -> Generation:
    t0 = time.perf_counter()
    answer = chain.invoke({"docs": docs, "question": question}, config={"callbacks": callbacks or []})
    llm_ms = (time.perf_counter() - t0) * 1000
    answer = answer.strip()
    refused = answer.strip('"').strip() == REFUSAL_TEXT
    prompt_text = f"{SYSTEM_PROMPT}\n\n" + HUMAN_PROMPT.format(context=format_context(docs), question=question)
    return Generation(answer=answer, prompt_text=prompt_text, refused=refused, llm_ms=round(llm_ms, 1))

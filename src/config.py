"""Central configuration.

Why pydantic-settings: every tunable (models, chunking, top-k, limits, URIs) lives in one
typed object that is validated at startup and overridable through environment variables
or `.env`, so nothing is hard-coded in the pipeline modules.
"""
from __future__ import annotations

from functools import lru_cache
from pathlib import Path

from pydantic import Field
from pydantic_settings import BaseSettings, SettingsConfigDict

# Prefix Snowflake documents for arctic-embed: queries (not documents) need it.
QUERY_PREFIX = "Represent this sentence for searching relevant passages: "

REFUSAL_TEXT = "I do not have enough information in the provided documents to answer this question."


class Settings(BaseSettings):
    model_config = SettingsConfigDict(env_file=".env", env_file_encoding="utf-8", extra="ignore")

    # --- LLM ---
    openai_api_key: str = ""
    llm_model: str = "gpt-4o-mini"
    llm_base_url: str | None = None  # lets a LiteLLM / OpenAI-compatible proxy be dropped in later

    # --- Embeddings ---
    embedding_model: str = "Snowflake/snowflake-arctic-embed-xs"
    embedding_dim: int = 384  # arctic-embed-xs output size

    # --- Milvus ---
    milvus_uri: str = "http://localhost:19530"
    milvus_collection: str = "rag_chunks"

    # --- Data ---
    data_dir: Path = Path("./data")
    chat_db_path: Path = Path("./storage/chats.db")

    # --- Chunking & retrieval ---
    chunk_size: int = 512
    chunk_overlap: int = 64
    initial_top_k: int = 15
    rerank_top_n: int = 4
    min_image_px: int = 80  # ignore tiny decorative images

    # --- Limits / guards ---
    max_upload_mb: int = 25
    max_question_chars: int = 1000
    max_chunk_chars: int = 4096  # must match the Milvus `text` field max_length

    # --- CORS ---
    cors_origins: list[str] = Field(default_factory=lambda: ["http://localhost:5173"])

    # --- Tracing (Langfuse, optional, off by default) ---
    tracing_enabled: bool = False
    langfuse_host: str = "http://localhost:3000"
    langfuse_public_key: str = ""
    langfuse_secret_key: str = ""
    trace_include_chunk_text: bool = True


@lru_cache
def get_settings() -> Settings:
    return Settings()

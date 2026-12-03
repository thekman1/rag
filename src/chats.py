"""Chat history in SQLite (stdlib sqlite3).

Why SQLite and not Milvus: chat rows are relational (chats -> messages), not vectors.
History is display-only and is never fed into retrieval or the prompt.
"""
from __future__ import annotations

import json
import sqlite3
import time
import uuid
from contextlib import contextmanager
from pathlib import Path
from typing import Iterator

SCHEMA_VERSION = 1

SCHEMA = """
CREATE TABLE IF NOT EXISTS chats (
    id          TEXT PRIMARY KEY,
    title       TEXT    NOT NULL DEFAULT 'New chat',
    created_at  INTEGER NOT NULL,
    updated_at  INTEGER NOT NULL
);

CREATE TABLE IF NOT EXISTS messages (
    id           INTEGER PRIMARY KEY AUTOINCREMENT,
    chat_id      TEXT    NOT NULL REFERENCES chats(id) ON DELETE CASCADE,
    role         TEXT    NOT NULL CHECK (role IN ('user', 'assistant')),
    content      TEXT    NOT NULL,
    sources_json TEXT,
    latency_ms   INTEGER,
    trace_id     TEXT,
    created_at   INTEGER NOT NULL
);

CREATE INDEX IF NOT EXISTS idx_chats_updated_at ON chats(updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_messages_chat_id ON messages(chat_id, id);
"""

TITLE_MAX = 60


def _now_ms() -> int:
    return int(time.time() * 1000)


class ChatStore:
    def __init__(self, path: Path):
        self.path = Path(path)
        self.path.parent.mkdir(parents=True, exist_ok=True)
        with self._conn() as c:
            c.executescript(SCHEMA)
            c.execute(f"PRAGMA user_version = {SCHEMA_VERSION}")

    @contextmanager
    def _conn(self) -> Iterator[sqlite3.Connection]:
        """Short-lived connection per call: FastAPI may use several threads.
        foreign_keys must be enabled on every connection or ON DELETE CASCADE is ignored."""
        conn = sqlite3.connect(self.path, timeout=5)
        conn.row_factory = sqlite3.Row
        conn.execute("PRAGMA foreign_keys = ON")
        conn.execute("PRAGMA journal_mode = WAL")
        conn.execute("PRAGMA busy_timeout = 5000")
        try:
            with conn:  # commit on success, rollback on error
                yield conn
        finally:
            conn.close()

    # ---- chats ----
    def create_chat(self, title: str = "New chat") -> dict:
        now = _now_ms()
        chat_id = str(uuid.uuid4())
        with self._conn() as c:
            c.execute("INSERT INTO chats (id, title, created_at, updated_at) VALUES (?, ?, ?, ?)", (chat_id, title, now, now))
        return {"id": chat_id, "title": title, "updated_at": now}

    def list_chats(self) -> list[dict]:
        with self._conn() as c:
            rows = c.execute("SELECT id, title, updated_at FROM chats ORDER BY updated_at DESC").fetchall()
        return [dict(r) for r in rows]

    def get_chat(self, chat_id: str) -> dict | None:
        with self._conn() as c:
            chat = c.execute("SELECT id, title, created_at, updated_at FROM chats WHERE id = ?", (chat_id,)).fetchone()
            if chat is None:
                return None
            msgs = c.execute(
                "SELECT id, role, content, sources_json, latency_ms, trace_id, created_at "
                "FROM messages WHERE chat_id = ? ORDER BY id",
                (chat_id,),
            ).fetchall()
        out = dict(chat)
        out["messages"] = [
            {
                "id": m["id"],
                "role": m["role"],
                "content": m["content"],
                "sources": json.loads(m["sources_json"]) if m["sources_json"] is not None else None,
                "latency_ms": m["latency_ms"],
                "trace_id": m["trace_id"],
                "created_at": m["created_at"],
            }
            for m in msgs
        ]
        return out

    def exists(self, chat_id: str) -> bool:
        with self._conn() as c:
            return c.execute("SELECT 1 FROM chats WHERE id = ?", (chat_id,)).fetchone() is not None

    def rename_chat(self, chat_id: str, title: str) -> dict | None:
        with self._conn() as c:
            cur = c.execute("UPDATE chats SET title = ? WHERE id = ?", (title, chat_id))
            if cur.rowcount == 0:
                return None
            row = c.execute("SELECT id, title, updated_at FROM chats WHERE id = ?", (chat_id,)).fetchone()
        return dict(row)

    def delete_chat(self, chat_id: str) -> bool:
        with self._conn() as c:
            return c.execute("DELETE FROM chats WHERE id = ?", (chat_id,)).rowcount > 0

    def clear_all(self) -> None:
        with self._conn() as c:
            c.execute("DELETE FROM chats")  # cascade removes messages

    # ---- messages ----
    def add_exchange(
        self,
        chat_id: str,
        question: str,
        answer: str,
        sources: list[dict],
        latency_ms: int,
        trace_id: str | None,
    ) -> bool:
        """Store the question and answer together, in ONE transaction, only after success.
        Returns False if the chat does not exist. Sets the title from the first question."""
        now = _now_ms()
        with self._conn() as c:
            chat = c.execute("SELECT title FROM chats WHERE id = ?", (chat_id,)).fetchone()
            if chat is None:
                return False
            first = c.execute("SELECT 1 FROM messages WHERE chat_id = ? LIMIT 1", (chat_id,)).fetchone() is None
            c.execute(
                "INSERT INTO messages (chat_id, role, content, created_at) VALUES (?, 'user', ?, ?)",
                (chat_id, question, now),
            )
            c.execute(
                "INSERT INTO messages (chat_id, role, content, sources_json, latency_ms, trace_id, created_at) "
                "VALUES (?, 'assistant', ?, ?, ?, ?, ?)",
                (chat_id, answer, json.dumps(sources), latency_ms, trace_id, now),
            )
            if first and chat["title"] == "New chat":
                title = " ".join(question.split())
                title = title if len(title) <= TITLE_MAX else title[: TITLE_MAX - 1].rstrip() + "…"
                c.execute("UPDATE chats SET title = ?, updated_at = ? WHERE id = ?", (title, now, chat_id))
            else:
                c.execute("UPDATE chats SET updated_at = ? WHERE id = ?", (now, chat_id))
        return True

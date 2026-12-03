"""Optional Langfuse tracing. OFF by default (TRACING_ENABLED=false).

When off: no Langfuse client is created, no callback is attached, no spans are built and no
network calls are made. When on, every failure is swallowed and logged (fail-open), so
tracing can never break /query.
"""
from __future__ import annotations

import logging
from typing import Any

from .config import Settings

log = logging.getLogger(__name__)


class Tracer:
    def __init__(self, settings: Settings):
        self.settings = settings
        self.enabled = False
        self.client: Any = None
        self.status = "disabled"
        self.detail = "TRACING_ENABLED=false"
        if not settings.tracing_enabled:
            return
        try:
            from langfuse import Langfuse  # imported lazily: not needed when tracing is off

            self.client = Langfuse(
                host=settings.langfuse_host,
                public_key=settings.langfuse_public_key,
                secret_key=settings.langfuse_secret_key,
            )
            self.enabled = True
            self.status, self.detail = "ok", settings.langfuse_host
        except Exception as exc:  # noqa: BLE001 - fail open
            log.warning("Langfuse init failed; tracing disabled: %s", exc)
            self.status, self.detail = "down", str(exc)

    def check(self) -> tuple[str, str]:
        if not self.settings.tracing_enabled:
            return "disabled", "TRACING_ENABLED=false"
        if not self.enabled:
            return "down", self.detail
        try:
            ok = self.client.auth_check()
            return ("ok", self.settings.langfuse_host) if ok else ("down", "Langfuse auth check failed")
        except Exception as exc:  # noqa: BLE001
            return "down", str(exc)

    def start(self, name: str, *, input: Any, session_id: str | None, metadata: dict) -> "TraceHandle":
        if not self.enabled:
            return TraceHandle(None, None)
        try:
            trace = self.client.trace(name=name, input=input, session_id=session_id, metadata=metadata)
            return TraceHandle(trace, trace.id)
        except Exception as exc:  # noqa: BLE001
            log.warning("Could not start trace: %s", exc)
            return TraceHandle(None, None)

    def flush(self) -> None:
        if self.enabled:
            try:
                self.client.flush()
            except Exception as exc:  # noqa: BLE001
                log.warning("Langfuse flush failed: %s", exc)


class TraceHandle:
    """Thin wrapper so callers never branch on whether tracing is on."""

    def __init__(self, trace: Any, trace_id: str | None):
        self._trace = trace
        self.trace_id = trace_id

    def callbacks(self) -> list:
        if self._trace is None:
            return []
        try:
            return [self._trace.get_langchain_handler()]
        except Exception as exc:  # noqa: BLE001
            log.warning("Could not create LangChain callback: %s", exc)
            return []

    def span(self, name: str, *, input: Any = None, output: Any = None, metadata: dict | None = None) -> None:
        if self._trace is None:
            return
        try:
            self._trace.span(name=name, input=input, output=output, metadata=metadata or {})
        except Exception as exc:  # noqa: BLE001
            log.warning("Could not record span %s: %s", name, exc)

    def end(self, *, output: Any = None, metadata: dict | None = None) -> None:
        if self._trace is None:
            return
        try:
            self._trace.update(output=output, metadata=metadata or {})
        except Exception as exc:  # noqa: BLE001
            log.warning("Could not finish trace: %s", exc)

import { ChevronDown, RefreshCw } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { useHealth } from "../api/hooks";
import type { HealthLevel, ServiceLevel } from "../api/types";

type Level = HealthLevel | ServiceLevel | "checking";

const DOT: Record<Level, string> = {
  ok: "bg-status-ok",
  degraded: "bg-status-warn",
  down: "bg-status-down",
  disabled: "bg-status-off",
  checking: "bg-status-off animate-pulse",
};

const LABEL: Record<Level, string> = {
  ok: "Healthy",
  degraded: "Degraded",
  down: "Down",
  disabled: "Disabled",
  checking: "Checking...",
};

// Display names for known services; unknown keys fall back to a capitalised key, so the
// list stays data-driven and new backend services appear without a frontend change.
const SERVICE_NAMES: Record<string, string> = {
  milvus: "Milvus",
  embedder: "Embedding model",
  reranker: "Reranker",
  llm: "LLM",
  tracing: "Tracing",
};

const prettify = (key: string) => SERVICE_NAMES[key] ?? key.charAt(0).toUpperCase() + key.slice(1);

export function HealthStatus() {
  const health = useHealth();
  const [open, setOpen] = useState(false);
  const rootRef = useRef<HTMLDivElement>(null);

  // Close on outside click or Esc.
  useEffect(() => {
    if (!open) return;
    const onClick = (e: MouseEvent) => {
      if (!rootRef.current?.contains(e.target as Node)) setOpen(false);
    };
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    document.addEventListener("mousedown", onClick);
    document.addEventListener("keydown", onKey);
    return () => {
      document.removeEventListener("mousedown", onClick);
      document.removeEventListener("keydown", onKey);
    };
  }, [open]);

  const unreachable = health.isError;
  const level: Level = unreachable ? "down" : health.data ? health.data.status : "checking";
  const checkedAt = health.data?.checked_at ?? (health.dataUpdatedAt ? new Date(health.dataUpdatedAt).toISOString() : null);

  return (
    <div className="relative" ref={rootRef}>
      <button
        type="button"
        className="btn gap-2"
        aria-haspopup="true"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        <span className={`h-2 w-2 rounded-full ${DOT[level]}`} aria-hidden />
        {LABEL[level]}
        <ChevronDown size={14} className="text-muted" />
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Service health"
          className="absolute right-0 top-full z-30 mt-2 w-72 rounded-lg border border-line bg-bg p-3 shadow-sm"
        >
          <ul className="space-y-2">
            <Row name="API" level={unreachable ? "down" : health.data ? "ok" : "checking"} detail={unreachable ? "API unreachable" : undefined} />
            {health.data &&
              Object.entries(health.data.services).map(([key, svc]) => (
                <Row key={key} name={prettify(key)} level={svc.status} detail={svc.detail} />
              ))}
          </ul>

          <div className="mt-3 flex items-center justify-between border-t border-line pt-2 text-xs text-muted">
            <span>{checkedAt ? `Last checked ${new Date(checkedAt).toLocaleTimeString()}` : "Not checked yet"}</span>
            <button className="btn !px-2 !py-1 text-xs" onClick={() => void health.refetch()} disabled={health.isFetching}>
              <RefreshCw size={12} className={health.isFetching ? "animate-spin" : ""} /> Refresh
            </button>
          </div>
        </div>
      )}
    </div>
  );
}

function Row({ name, level, detail }: { name: string; level: Level; detail?: string }) {
  return (
    <li className="flex items-start gap-2">
      <span className={`mt-1.5 h-2 w-2 shrink-0 rounded-full ${DOT[level]}`} aria-hidden />
      <div className="min-w-0 flex-1">
        <div className="flex justify-between gap-2">
          <span>{name}</span>
          <span className="text-xs text-muted">{LABEL[level]}</span>
        </div>
        {detail && <p className="truncate text-xs text-muted" title={detail}>{detail}</p>}
      </div>
    </li>
  );
}

import { ChevronDown, ChevronRight } from "lucide-react";
import { useState } from "react";
import type { Source } from "../api/types";

interface Props {
  sources: Source[];
  /** Ids of documents that still exist; undefined while the list is loading. */
  existingDocIds: Set<string> | undefined;
  onOpen: (source: Source) => void;
}

export function SourcesList({ sources, existingDocIds, onOpen }: Props) {
  const [open, setOpen] = useState(false);
  if (sources.length === 0) return null;

  return (
    <div className="mt-3 border-t border-line pt-2">
      <button
        type="button"
        className="flex items-center gap-1 text-xs text-muted hover:text-text"
        aria-expanded={open}
        onClick={() => setOpen((v) => !v)}
      >
        {open ? <ChevronDown size={14} /> : <ChevronRight size={14} />}
        Sources ({sources.length})
      </button>

      {open && (
        <ul className="mt-2 space-y-2">
          {sources.map((s, i) => {
            const available = existingDocIds ? existingDocIds.has(s.doc_id) : true;
            return (
              <li key={`${s.doc_id}-${s.page}-${i}`}>
                <button
                  type="button"
                  disabled={!available}
                  title={available ? "Open in document viewer" : "Document removed"}
                  onClick={() => onOpen(s)}
                  className="w-full rounded border border-line bg-bg p-2 text-left transition-colors hover:bg-surface disabled:cursor-not-allowed disabled:opacity-60"
                >
                  <div className="flex flex-wrap items-center gap-2 text-xs">
                    <span className="font-mono">{s.source}</span>
                    <span className="text-muted">p. {s.page}</span>
                    <span className="rounded border border-line px-1 text-[10px] uppercase tracking-wide text-muted">
                      {s.chunk_type}
                    </span>
                    {!available && <span className="text-muted">· document removed</span>}
                  </div>
                  <p className="mt-1 line-clamp-3 text-xs text-muted">{s.snippet}</p>
                </button>
              </li>
            );
          })}
        </ul>
      )}
    </div>
  );
}

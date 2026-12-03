import { Check, Copy } from "lucide-react";
import { useMemo, useState } from "react";
import ReactMarkdown, { type Components } from "react-markdown";
import remarkGfm from "remark-gfm";
import { REFUSAL_TEXT, type Source } from "../api/types";
import { linkifyCitations, parseCiteHref } from "../lib/utils";
import { CitationChip } from "./CitationChip";
import { SourcesList } from "./SourcesList";

interface Props {
  role: "user" | "assistant";
  content: string;
  sources?: Source[] | null;
  latencyMs?: number | null;
  traceId?: string | null;
  existingDocIds: Set<string> | undefined;
  onOpenSource: (source: Source) => void;
}

export function MessageBubble({ role, content, sources, latencyMs, traceId, existingDocIds, onOpenSource }: Props) {
  if (role === "user") {
    return (
      <div className="flex justify-end">
        <div className="max-w-[75%] whitespace-pre-wrap rounded-lg bg-ink px-3.5 py-2.5 text-bg">{content}</div>
      </div>
    );
  }

  return (
    <AssistantMessage
      content={content}
      sources={sources ?? []}
      latencyMs={latencyMs}
      traceId={traceId}
      existingDocIds={existingDocIds}
      onOpenSource={onOpenSource}
    />
  );
}

function AssistantMessage({
  content,
  sources,
  latencyMs,
  traceId,
  existingDocIds,
  onOpenSource,
}: Omit<Props, "role" | "sources"> & { sources: Source[] }) {
  const isRefusal = content.trim() === REFUSAL_TEXT;
  const markdown = useMemo(() => linkifyCitations(content), [content]);

  // Citation chips: find the stored source matching file + page. No match -> plain text,
  // never a broken link.
  const components = useMemo<Components>(
    () => ({
      a: ({ href, children }) => {
        const cite = parseCiteHref(href);
        if (!cite) {
          return (
            <a href={href} target="_blank" rel="noreferrer">
              {children}
            </a>
          );
        }
        const match = sources.find((s) => s.source === cite.file && s.page === cite.page);
        const label = `${cite.file}, p. ${cite.page}`;
        if (!match) return <span className="font-mono text-xs text-muted">[{label}]</span>;
        const available = existingDocIds ? existingDocIds.has(match.doc_id) : true;
        return <CitationChip label={label} available={available} onOpen={() => onOpenSource(match)} />;
      },
    }),
    [sources, existingDocIds, onOpenSource],
  );

  return (
    <div className="flex">
      <div className="max-w-[85%] rounded-lg bg-surface px-3.5 py-2.5" aria-live="polite">
        {isRefusal && (
          <span className="mb-1.5 inline-block rounded border border-line bg-bg px-1.5 py-0.5 text-[10px] uppercase tracking-wide text-muted">
            Not found in documents
          </span>
        )}
        <div className="md leading-relaxed">
          <ReactMarkdown remarkPlugins={[remarkGfm]} components={components}>
            {markdown}
          </ReactMarkdown>
        </div>
        <SourcesList sources={sources} existingDocIds={existingDocIds} onOpen={onOpenSource} />
        {(latencyMs != null || traceId) && (
          <div className="mt-2 flex items-center gap-3 text-xs text-muted">
            {latencyMs != null && <span>{(latencyMs / 1000).toFixed(2)}s</span>}
            {traceId && <TraceId id={traceId} />}
          </div>
        )}
      </div>
    </div>
  );
}

function TraceId({ id }: { id: string }) {
  const [copied, setCopied] = useState(false);
  return (
    <button
      type="button"
      className="inline-flex items-center gap-1 font-mono hover:text-text"
      title="Copy trace id"
      onClick={() => {
        void navigator.clipboard.writeText(id).then(() => {
          setCopied(true);
          setTimeout(() => setCopied(false), 1500);
        });
      }}
    >
      trace {id.slice(0, 8)}
      {copied ? <Check size={12} /> : <Copy size={12} />}
    </button>
  );
}

import { ArrowUp } from "lucide-react";
import { useEffect, useRef, useState } from "react";
import { MAX_QUESTION_CHARS } from "../api/client";

interface Props {
  disabled: boolean;
  disabledReason?: string;
  onSend: (question: string) => void;
}

export function Composer({ disabled, disabledReason, onSend }: Props) {
  const [value, setValue] = useState("");
  const ref = useRef<HTMLTextAreaElement>(null);

  // Auto-grow up to ~8 lines.
  useEffect(() => {
    const el = ref.current;
    if (!el) return;
    el.style.height = "auto";
    el.style.height = `${Math.min(el.scrollHeight, 180)}px`;
  }, [value]);

  const trimmed = value.trim();
  const tooLong = value.length > MAX_QUESTION_CHARS;
  const canSend = !disabled && trimmed.length > 0 && !tooLong;

  const submit = () => {
    if (!canSend) return;
    onSend(trimmed);
    setValue("");
  };

  return (
    <div className="border-t border-line bg-bg px-6 py-4">
      <div className="mx-auto max-w-3xl">
        <div className="flex items-end gap-2 rounded-lg border border-line bg-surface p-2 focus-within:border-ink">
          <textarea
            ref={ref}
            rows={1}
            value={value}
            disabled={disabled}
            placeholder={disabledReason ?? "Ask a question about your documents..."}
            aria-label="Question"
            className="max-h-[180px] flex-1 resize-none bg-transparent px-2 py-1.5 outline-none placeholder:text-muted disabled:cursor-not-allowed"
            onChange={(e) => setValue(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === "Enter" && !e.shiftKey && !e.nativeEvent.isComposing) {
                e.preventDefault();
                submit();
              }
            }}
          />
          <button
            type="button"
            className="btn btn-primary h-8 w-8 shrink-0 !p-0"
            disabled={!canSend}
            onClick={submit}
            aria-label="Send question"
          >
            <ArrowUp size={16} />
          </button>
        </div>
        <div className="mt-1.5 flex justify-between px-1 text-xs text-muted">
          <span>Enter to send · Shift+Enter for a new line</span>
          <span className={tooLong ? "text-text font-medium" : ""}>
            {value.length} / {MAX_QUESTION_CHARS}
          </span>
        </div>
      </div>
    </div>
  );
}

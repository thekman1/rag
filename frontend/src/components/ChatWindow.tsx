import { AlertCircle, Loader2, RotateCw } from "lucide-react";
import { useEffect, useMemo, useRef, useState } from "react";
import { ApiError } from "../api/client";
import { useAskQuestion, useChat, useCreateChat, useDocuments } from "../api/hooks";
import type { Source } from "../api/types";
import { useUi } from "../store/uiStore";
import { Composer } from "./Composer";
import { MessageBubble } from "./MessageBubble";

interface Props {
  apiDown: boolean;
}

export function ChatWindow({ apiDown }: Props) {
  const activeChatId = useUi((s) => s.activeChatId);
  const setActiveChat = useUi((s) => s.setActiveChat);
  const openPdf = useUi((s) => s.openPdf);

  const chat = useChat(activeChatId);
  const documents = useDocuments();
  const createChat = useCreateChat();
  const ask = useAskQuestion();

  // Why: the backend saves question + answer together only on success. While a request
  // is in flight (or after it failed) the question exists only here, as local state,
  // so Retry resends it without ever duplicating anything on the server.
  const [pending, setPending] = useState<{ question: string; chatId: string } | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [loadingNewChat, setLoadingNewChat] = useState(false);

  const bottomRef = useRef<HTMLDivElement>(null);

  const existingDocIds = useMemo(
    () => (documents.data ? new Set(documents.data.map((d) => d.doc_id)) : undefined),
    [documents.data],
  );

  // Switching chats discards any unsent question from the previous one.
  useEffect(() => {
    setPending(null);
    setError(null);
  }, [activeChatId]);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: "smooth", block: "end" });
  }, [chat.data?.messages.length, pending, error]);

  const send = async (question: string) => {
    setError(null);
    let chatId = activeChatId;
    try {
      if (!chatId) {
        // First message of a new conversation: create the chat, then send.
        setLoadingNewChat(true);
        chatId = (await createChat.mutateAsync()).id;
        setActiveChat(chatId);
      }
    } catch (e) {
      setLoadingNewChat(false);
      setPending({ question, chatId: "" });
      setError(e instanceof ApiError ? e.message : "Could not start a chat.");
      return;
    }
    setLoadingNewChat(false);
    setPending({ question, chatId });
    try {
      await ask.mutateAsync({ question, chatId });
      setPending(null); // stored answer is now in the refreshed chat
    } catch (e) {
      setError(e instanceof ApiError ? e.message : "Something went wrong. Please try again.");
    }
  };

  const retry = () => {
    if (pending) void send(pending.question);
  };

  const onOpenSource = (s: Source) => openPdf(s);

  const messages = chat.data?.messages ?? [];
  const busy = ask.isPending || loadingNewChat;
  const hasDocs = (documents.data?.length ?? 0) > 0;
  const showEmpty = messages.length === 0 && !pending && !chat.isLoading;

  return (
    <div className="flex min-h-0 flex-1 flex-col">
      {apiDown && (
        <div role="alert" className="border-b border-line bg-surface px-6 py-2 text-center text-xs text-muted">
          The API is unreachable. Sending is disabled until it comes back.
        </div>
      )}

      <div className="min-h-0 flex-1 overflow-y-auto">
        <div className="mx-auto flex max-w-3xl flex-col gap-4 px-6 py-6">
          {chat.isLoading && activeChatId && (
            <div className="flex justify-center py-10 text-muted">
              <Loader2 className="animate-spin" size={18} />
            </div>
          )}

          {chat.isError && (
            <p className="py-10 text-center text-muted">
              Could not load this chat.{" "}
              <button className="underline" onClick={() => setActiveChat(null)}>
                Start a new one
              </button>
            </p>
          )}

          {showEmpty && !chat.isError && (
            <div className="py-16 text-center">
              <h2 className="text-lg font-semibold">Ask your documents</h2>
              <p className="mt-1 text-muted">
                {hasDocs || documents.isLoading
                  ? "Answers are grounded in your PDFs and cite the page they came from."
                  : "No documents yet. Open Documents and upload a PDF to get started."}
              </p>
              <p className="mt-3 text-xs text-muted">Each question is answered independently.</p>
            </div>
          )}

          {messages.map((m) => (
            <MessageBubble
              key={m.id}
              role={m.role}
              content={m.content}
              sources={m.sources}
              latencyMs={m.latency_ms}
              traceId={m.trace_id}
              existingDocIds={existingDocIds}
              onOpenSource={onOpenSource}
            />
          ))}

          {pending && (
            <>
              <MessageBubble
                role="user"
                content={pending.question}
                existingDocIds={existingDocIds}
                onOpenSource={onOpenSource}
              />
              {busy && !error && (
                <div className="flex items-center gap-2 text-muted" aria-live="polite">
                  <Loader2 className="animate-spin" size={16} />
                  Searching documents...
                </div>
              )}
              {error && (
                <div role="alert" className="flex items-center justify-end gap-3 text-xs text-muted">
                  <span className="inline-flex items-center gap-1">
                    <AlertCircle size={14} /> Not sent: {error}
                  </span>
                  <button className="btn" onClick={retry} disabled={busy || apiDown}>
                    <RotateCw size={13} /> Retry
                  </button>
                </div>
              )}
            </>
          )}
          <div ref={bottomRef} />
        </div>
      </div>

      <Composer
        disabled={busy || apiDown}
        disabledReason={apiDown ? "API unreachable" : undefined}
        onSend={(q) => void send(q)}
      />
    </div>
  );
}

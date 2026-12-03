import { Check, Pencil, Trash2, X } from "lucide-react";
import { useState } from "react";
import { useChats, useDeleteChat, useRenameChat } from "../api/hooks";
import type { ChatSummary } from "../api/types";
import { useUi } from "../store/uiStore";

export function ChatHistoryList() {
  const chats = useChats();
  const activeChatId = useUi((s) => s.activeChatId);
  const setActiveChat = useUi((s) => s.setActiveChat);
  const rename = useRenameChat();
  const remove = useDeleteChat();

  const [editingId, setEditingId] = useState<string | null>(null);
  const [draft, setDraft] = useState("");
  const [confirmId, setConfirmId] = useState<string | null>(null);

  if (chats.isLoading) return <p className="px-3 py-2 text-xs text-muted">Loading chats...</p>;
  if (chats.isError) return <p className="px-3 py-2 text-xs text-muted">Could not load chats.</p>;
  if (!chats.data || chats.data.length === 0) return <p className="px-3 py-2 text-xs text-muted">No chats yet.</p>;

  const commitRename = (chat: ChatSummary) => {
    const title = draft.trim();
    setEditingId(null);
    if (title && title !== chat.title) rename.mutate({ id: chat.id, title });
  };

  const confirmDelete = (id: string) => {
    remove.mutate(id);
    setConfirmId(null);
    if (id === activeChatId) setActiveChat(null);
  };

  return (
    <ul className="space-y-0.5 px-2">
      {chats.data.map((chat) => {
        const active = chat.id === activeChatId;
        return (
          <li key={chat.id}>
            <div
              className={`group flex items-center gap-1 rounded px-2 py-1.5 ${
                active ? "bg-line" : "hover:bg-line/60"
              }`}
            >
              {editingId === chat.id ? (
                <>
                  <input
                    autoFocus
                    value={draft}
                    aria-label="Chat title"
                    className="min-w-0 flex-1 rounded border border-line bg-bg px-1.5 py-0.5 text-sm outline-none focus:border-ink"
                    onChange={(e) => setDraft(e.target.value)}
                    onKeyDown={(e) => {
                      if (e.key === "Enter") commitRename(chat);
                      if (e.key === "Escape") setEditingId(null);
                    }}
                  />
                  <button className="icon-btn" aria-label="Save title" onClick={() => commitRename(chat)}>
                    <Check size={14} />
                  </button>
                </>
              ) : confirmId === chat.id ? (
                <>
                  <span className="flex-1 truncate text-xs">Delete this chat?</span>
                  <button className="icon-btn" aria-label="Confirm delete" onClick={() => confirmDelete(chat.id)}>
                    <Check size={14} />
                  </button>
                  <button className="icon-btn" aria-label="Cancel delete" onClick={() => setConfirmId(null)}>
                    <X size={14} />
                  </button>
                </>
              ) : (
                <>
                  <button
                    className="min-w-0 flex-1 truncate text-left text-sm"
                    aria-current={active ? "true" : undefined}
                    onClick={() => setActiveChat(chat.id)}
                    title={chat.title}
                  >
                    {chat.title}
                  </button>
                  <div className="flex opacity-0 transition-opacity focus-within:opacity-100 group-hover:opacity-100">
                    <button
                      className="icon-btn"
                      aria-label="Rename chat"
                      onClick={() => {
                        setDraft(chat.title);
                        setEditingId(chat.id);
                      }}
                    >
                      <Pencil size={13} />
                    </button>
                    <button className="icon-btn" aria-label="Delete chat" onClick={() => setConfirmId(chat.id)}>
                      <Trash2 size={13} />
                    </button>
                  </div>
                </>
              )}
            </div>
          </li>
        );
      })}
    </ul>
  );
}

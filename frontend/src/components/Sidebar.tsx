import { Plus, Trash2 } from "lucide-react";
import { useState } from "react";
import { useChats, useClearChats } from "../api/hooks";
import { useUi } from "../store/uiStore";
import { ChatHistoryList } from "./ChatHistoryList";

export function Sidebar() {
  const setActiveChat = useUi((s) => s.setActiveChat);
  const chats = useChats();
  const clear = useClearChats();
  const [confirming, setConfirming] = useState(false);

  return (
    <aside className="flex h-full w-[280px] shrink-0 flex-col border-r border-line bg-surface">
      <div className="p-3">
        <button className="btn btn-primary w-full" onClick={() => setActiveChat(null)}>
          <Plus size={15} /> New chat
        </button>
      </div>

      <div className="px-4 pb-1 pt-2 text-[11px] font-medium uppercase tracking-wide text-muted">History</div>
      <nav className="min-h-0 flex-1 overflow-y-auto pb-2" aria-label="Chat history">
        <ChatHistoryList />
      </nav>

      {(chats.data?.length ?? 0) > 0 && (
        <div className="border-t border-line p-3">
          {confirming ? (
            <div className="flex items-center justify-between gap-2 text-xs">
              <span>Delete all chats?</span>
              <div className="flex gap-1.5">
                <button
                  className="btn !px-2 !py-1 text-xs"
                  onClick={() => {
                    clear.mutate();
                    setActiveChat(null);
                    setConfirming(false);
                  }}
                >
                  Delete
                </button>
                <button className="btn !px-2 !py-1 text-xs" onClick={() => setConfirming(false)}>
                  Cancel
                </button>
              </div>
            </div>
          ) : (
            <button
              className="flex items-center gap-1.5 text-xs text-muted hover:text-text"
              onClick={() => setConfirming(true)}
            >
              <Trash2 size={13} /> Clear all chats
            </button>
          )}
        </div>
      )}
    </aside>
  );
}

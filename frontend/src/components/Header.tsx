import { FileText } from "lucide-react";
import { useChat } from "../api/hooks";
import { useUi } from "../store/uiStore";
import { HealthStatus } from "./HealthStatus";

export function Header() {
  const activeChatId = useUi((s) => s.activeChatId);
  const openDocuments = useUi((s) => s.openDocuments);
  const chat = useChat(activeChatId);

  return (
    <header className="flex h-14 shrink-0 items-center justify-between border-b border-line bg-bg px-6">
      <h1 className="truncate text-sm font-semibold">{activeChatId ? (chat.data?.title ?? "Chat") : "New chat"}</h1>
      <div className="flex items-center gap-2">
        <button className="btn" onClick={openDocuments}>
          <FileText size={15} /> Documents
        </button>
        <HealthStatus />
      </div>
    </header>
  );
}

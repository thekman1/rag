import { useHealth } from "./api/hooks";
import { ChatWindow } from "./components/ChatWindow";
import { DocumentsPanel } from "./components/DocumentsPanel";
import { Header } from "./components/Header";
import { PdfViewer } from "./components/PdfViewer";
import { Sidebar } from "./components/Sidebar";
import { useUi } from "./store/uiStore";

export default function App() {
  const drawer = useUi((s) => s.drawer);
  const health = useHealth();

  // /health always answers 200 while the API is up, so an error here means the API itself
  // is unreachable. Sending queries is disabled in that case.
  const apiDown = health.isError;

  return (
    <div className="flex h-full">
      <Sidebar />

      <main className="flex min-w-0 flex-1 flex-col">
        <Header />
        <ChatWindow apiDown={apiDown} />
      </main>

      {/* Right drawer overlays the chat so it never squeezes the conversation. */}
      {drawer.kind !== "none" && (
        <aside
          className="fixed inset-y-0 right-0 z-20 w-[480px] max-w-full border-l border-line bg-bg shadow-lg"
          aria-label={drawer.kind === "pdf" ? "Document viewer" : "Documents"}
        >
          {drawer.kind === "documents" && <DocumentsPanel />}
          {drawer.kind === "pdf" && (
            <PdfViewer docId={drawer.docId} source={drawer.source} page={drawer.page} bbox={drawer.bbox} />
          )}
        </aside>
      )}
    </div>
  );
}

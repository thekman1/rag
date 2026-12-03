import { create } from "zustand";
import type { Source } from "../api/types";

/** What the right-hand drawer is showing. */
export type Drawer =
  | { kind: "none" }
  | { kind: "documents" }
  | { kind: "pdf"; docId: string; source: string; page: number; bbox: number[] };

const LAST_CHAT_KEY = "rag:lastChatId";

interface UiState {
  activeChatId: string | null;
  drawer: Drawer;
  setActiveChat: (id: string | null) => void;
  openDocuments: () => void;
  openPdf: (s: Pick<Source, "doc_id" | "source" | "page" | "bbox">) => void;
  closeDrawer: () => void;
}

// Chat data lives on the server. The only thing kept in the browser is the id of the
// last open chat, so a reload returns the user to where they were.
export const useUi = create<UiState>((set) => ({
  activeChatId: localStorage.getItem(LAST_CHAT_KEY),
  drawer: { kind: "none" },
  setActiveChat: (id) => {
    if (id) localStorage.setItem(LAST_CHAT_KEY, id);
    else localStorage.removeItem(LAST_CHAT_KEY);
    set({ activeChatId: id });
  },
  openDocuments: () => set({ drawer: { kind: "documents" } }),
  openPdf: (s) =>
    set({ drawer: { kind: "pdf", docId: s.doc_id, source: s.source, page: s.page, bbox: s.bbox } }),
  closeDrawer: () => set({ drawer: { kind: "none" } }),
}));

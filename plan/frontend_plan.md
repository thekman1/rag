Act as a Senior Frontend Engineer. Build a clean, minimal, professional React chat UI for the RAG backend described in `plan.md`. Keep the code simple, typed and easy to explain in technical interviews.

### Tech Stack
- **Project folder:** `rag/frontend/`
- **Framework:** React 18 + **TypeScript**, built with **Vite**
- **Styling:** Tailwind CSS, with design tokens for the palette below (no component library, so the look stays fully controlled)
- **Server state:** TanStack Query (`/health` polling, `/documents`, upload/delete mutations)
- **Chat/history state:** **server-side** via the backend `/chats` endpoints (TanStack Query). A tiny Zustand store holds only UI state (active chat id, drawer open/closed), nothing persisted in the browser except the last active chat id
- **PDF viewing:** `react-pdf` (pdf.js) for page rendering and `bbox` highlight overlays
- **Markdown in answers:** `react-markdown` (tables returned by the LLM render as tables)
- **Icons:** `lucide-react`
- **Scope Constraint:** No auth, no tests/e2e suite, no i18n, no mobile-first redesign in this MVP. Desktop browser layout, usable down to a tablet width.

### Visual Design
- **Palette: white, black and grey only.** No accent colour.

  | Token | Value | Use |
  |---|---|---|
  | `bg` | `#FFFFFF` | Main chat area, cards |
  | `surface` | `#F5F5F5` | Sidebar, assistant bubbles, inputs |
  | `border` | `#E5E5E5` | Dividers, outlines |
  | `muted` | `#737373` | Secondary text, timestamps |
  | `text` | `#171717` | Primary text |
  | `ink` | `#000000` | Primary buttons, user bubbles, active states |

- **Status colours are the one exception**, kept tiny and only for the health dots in the top-right health pill and its dropdown: green (ok), amber (degraded), red (down). Everything else stays monochrome.
- **Typography:** system UI font stack (or Inter), 14px base, monospace only for citations/ids.
- **Style:** flat, thin 1px borders, small radius (6-8px), no heavy shadows, generous whitespace.
- **Dark mode:** out of scope for the MVP. Tokens are defined as CSS variables so it can be added later.

### Layout
```text
┌──────────────┬───────────────────────────────────────────────┐
│ Sidebar      │ Title             [Documents]  ● Healthy  ▾   │
│ (grey)       ├───────────────────────────────────────────────┤
│              │                                               │
│ [+ New chat] │   Conversation (messages, citations)          │
│              │                                               │
│ Chat history │                                               │
│  • Chat 1    │                                               │
│  • Chat 2    ├───────────────────────────────────────────────┤
│              │ [ Ask a question about your documents...  ] ➤ │
└──────────────┴───────────────────────────────────────────────┘
```
- **Left sidebar (~280px):** New chat button and the chat history list (newest first, rename/delete on hover). Nothing else, so it stays clean.
- **Header (top of main area):** title on the left, then the **Documents** button, and the **health status at the top right**.
- **Main area:** conversation with a fixed composer at the bottom.
- **Right drawer (opens on demand, ~480px):** Documents panel or the PDF viewer. It does not shift the chat on narrow screens; it overlays.

### Features
1. **Chat interface**
   - Composer: multiline textarea, Enter to send, Shift+Enter for newline, character counter against `VITE_MAX_QUESTION_CHARS`, disabled while a request is in flight.
   - Calls `POST /query` with `{"question": "...", "chat_id": "..."}`. If no chat is active, the UI first creates one via `POST /chats` (so the first message always lands in a stored chat). The backend saves both the question and the answer, so the UI refetches/updates the chat from the response instead of writing history itself. Backend returns `answer`, `sources`, `latency_ms`, `trace_id` (null when tracing is off).
   - Assistant message shows: the answer (markdown), inline citations `[file.pdf, p. X]` rendered as clickable chips, a collapsible **Sources** list (file, page, `chunk_type`, snippet), and a small muted footer with latency (and a copy-able `trace_id` when present).
   - The refusal string ("I do not have enough information...") renders as a normal assistant message with a muted "not found in documents" label. Its `sources` are empty, so no Sources list or citation chips are shown.
   - **Failed queries and Retry:** the backend saves the question and answer together only on success. While a request is in flight, the UI shows the user's question optimistically (local state only). If the request fails, that question stays visible with an inline error and a **Retry** button, flagged as unsent. Retry resends the same question, so nothing is duplicated. If the user leaves the chat or reloads, the unsent question is gone, matching the server's history.
   - Loading state (skeleton/typing indicator), empty state with a short hint when no documents exist ("Upload a PDF to get started").
   - `/query` is not streaming in the backend plan, so the UI waits for the full response. Streaming is a later extension.
2. **Chat history (left)**
   - **Stored on the server** (SQLite behind the backend `/chats` endpoints), so history survives browser changes and cleared storage. Sidebar list from `GET /chats` (newest first); opening a chat loads `GET /chats/{chat_id}` including each assistant message's stored `sources`, latency and `trace_id`.
   - Actions: new chat (`POST /chats`), switch, rename (`PATCH`), delete one (`DELETE /chats/{id}`, confirm dialog), clear all (`DELETE /chats`, confirm dialog). Titles are auto-generated by the backend from the first question, no extra LLM call.
   - Every question is answered **independently**: stored history is for display only and is never used for retrieval or prompting. The UI makes this clear with a one-line note in the empty state: "Each question is answered independently."
   - **Removed documents:** a stored source whose document was deleted still shows its snippet and citation, but its chip is disabled with a "document removed" tooltip, since the PDF can no longer be opened.
   - The history is shared by everyone who can reach the API (no auth), so there is no login or per-user separation in the UI.
3. **Documents panel** (button in header)
   - Lists documents from `GET /documents`: filename, page count, chunk count, ingested date.
   - **Upload** (drag-and-drop or file picker, PDF only, client-side size check against `VITE_MAX_UPLOAD_MB`) via `POST /ingest` as multipart. Shows progress/spinner (ingest is synchronous and can take minutes). Handles responses: success counts, `409` duplicate/name-conflict (shows the backend message), and per-file statuses.
   - **"Ingest data folder"** button: `POST /ingest` with no file, showing the per-file status table (`ingested`, `duplicate`, `name_conflict`) and `images_detected`.
   - **Delete** a document (confirm dialog) via `DELETE /documents/{doc_id}`.
   - **View** a document: opens the PDF viewer (below).
4. **PDF viewer (view uploaded file)**
   - Renders the selected PDF with `react-pdf`: page navigation, zoom, page number input.
   - **Citation click-through:** clicking a citation chip or a source opens that PDF at the cited `page` and draws a **highlight rectangle from `bbox`**. `bbox` is `[x0, y0, x1, y1]` in PDF points with a **top-left origin and y growing downward** (PyMuPDF space), so the overlay is `left = x0 * scale`, `top = y0 * scale`, `width = (x1-x0) * scale`, `height = (y1-y0) * scale`, where `scale = renderedWidth / pageWidthInPoints`. No y-flip is needed. Empty `bbox` (scanned page, or no coordinates) means the page opens with no highlight.
   - Highlight is a translucent grey/black outline (stays within the monochrome palette).
5. **Service health (top right of the header)**
   - **Collapsed:** a compact pill in the top-right corner of the header: a status dot plus a short label (`Healthy`, `Degraded`, `Down`, or `Checking...`) and a chevron.
   - **Expanded:** clicking the pill opens a small dropdown popover anchored under it (closes on outside click or Esc), with one row per service: status dot, label and detail. Services come from the backend `services` map: **Milvus**, **Embedding model** (`embedder`), **Reranker**, **LLM** (model name), **Tracing** (`disabled` shown as a grey dot, Langfuse connectivity when enabled), plus an **API** row the frontend adds itself from whether `/health` responded. It also shows "Last checked" time and a manual **Refresh** button.
   - **Overall status** comes from the backend's top-level `status` (`ok` = `Healthy`, `degraded` = `Degraded`, `down` = `Down`). If `/health` is unreachable, the UI shows `Down`. Tracing `disabled` never counts as a problem.
   - Polls `GET /health` every 15s (TanStack Query `refetchInterval`, paused when the tab is hidden).
   - If `/health` itself is unreachable, the pill shows `Down` / "API unreachable", the composer shows a banner, and sending a query is disabled.
   - Rows come from whatever services the backend returns, so the popover renders a list rather than hardcoding services.

### Backend contract (all defined in `plan.md`)
The frontend uses these endpoints, now all specified in `plan.md`:
- `GET /health` returns `{"status": "ok" | "degraded" | "down", "checked_at", "services": {"milvus", "embedder", "reranker", "llm", "tracing"}}`, each service as `{"status", "detail"}`. It always returns 200 when the API is up, so an unreachable `/health` means the API itself is down. `tracing.status` is `disabled` when off.
- `POST /ingest` (multipart upload, or no body for the data-folder scan; 409 on duplicate or name conflict for uploads, per-file statuses for the scan, `images_detected` per document).
- `GET /documents` (`doc_id`, `source`, `page_count`, `chunk_count`, `ingested_at`), `DELETE /documents/{doc_id}`, and `GET /documents/{doc_id}/file` (the PDF for the viewer).
- `POST /query` with `{"question", "chat_id"?}` returns `answer`, `sources[]` (`doc_id`, file, page, `chunk_type`, `bbox`, snippet), `latency_ms`, `trace_id` (null when tracing is off), plus an `X-Trace-Id` header. **On a refusal, `sources` is empty.**
- Chats: `GET /chats`, `POST /chats`, `GET /chats/{chat_id}`, `PATCH /chats/{chat_id}`, `DELETE /chats/{chat_id}`, `DELETE /chats`.
- CORS is enabled on the backend for the origins in `CORS_ORIGINS` (`http://localhost:5173` by default), so the frontend calls the API directly with no dev proxy.
- **Limits are not exposed by the backend.** The frontend reads `VITE_MAX_UPLOAD_MB` (default 25) and `VITE_MAX_QUESTION_CHARS` from its own `.env` for early, friendly checks. The backend's `413` and `422` responses are the source of truth and are always shown if the values drift.
- All of this is typed in `api/types.ts` and called through `api/client.ts`, so any later backend change touches only those files.

### Folder Structure
```text
frontend/
├── index.html
├── package.json
├── vite.config.ts
├── tailwind.config.ts      # palette tokens
├── tsconfig.json
├── .env.example            # VITE_API_BASE_URL, VITE_MAX_UPLOAD_MB, VITE_MAX_QUESTION_CHARS
└── src/
    ├── main.tsx
    ├── App.tsx             # layout: sidebar + chat + drawer
    ├── api/
    │   ├── client.ts       # fetch wrapper, error normalisation, base URL
    │   ├── types.ts        # QueryResponse, Source, Document, Health types (mirror backend Pydantic models)
    │   └── hooks.ts        # useHealth, useDocuments, useUpload, useDelete, useChats, useChat, useAskQuestion wrappers
    ├── store/
    │   └── uiStore.ts      # Zustand: active chat id, drawer state (no chat data; that lives on the server)
    ├── components/
    │   ├── Sidebar.tsx
    │   ├── ChatHistoryList.tsx
    │   ├── Header.tsx          # title, Documents button, HealthStatus (top right)
    │   ├── HealthStatus.tsx    # pill + dropdown popover
    │   ├── ChatWindow.tsx
    │   ├── MessageBubble.tsx
    │   ├── CitationChip.tsx
    │   ├── SourcesList.tsx
    │   ├── Composer.tsx
    │   ├── DocumentsPanel.tsx
    │   ├── UploadDropzone.tsx
    │   └── PdfViewer.tsx   # react-pdf + bbox overlay
    └── styles/
        └── index.css       # Tailwind layers + CSS variables
```

### Implementation Details
- **API base URL:** `VITE_API_BASE_URL` (default `http://localhost:8000`). The browser calls the backend directly; the backend's CORS setting (`CORS_ORIGINS`, default `http://localhost:5173`) must include the frontend origin. No Vite dev proxy.
- **Trace id:** read from the response body `trace_id` (the `X-Trace-Id` header is also exposed through CORS but not needed).
- **Types:** hand-written in `api/types.ts` to mirror the backend Pydantic models. No codegen in the MVP.
- **Citation parsing:** answers contain `[filename.pdf, p. X]`. A small parser matches that pattern, finds the matching entry in `sources` by file + page, and renders a `CitationChip`. If no match is found, it renders as plain text rather than a broken link.
- **Errors:** a single error-normalising function maps `409`, `413`, `422`, `5xx` and network failures to readable messages shown inline or as a toast (monochrome).
- **Accessibility:** keyboard-operable composer/sidebar/drawer, visible focus rings, `aria-live` on new assistant messages, sufficient contrast with the palette.
- **No secrets in the frontend:** the OpenAI and Langfuse keys stay in the backend `.env`.

### Output Requirements
1. Provide the **complete, runnable code** for every file in `frontend/`, with no placeholders and no `TODO`s.
2. Short comments explaining *why* for non-obvious decisions (bbox coordinate mapping, why history is server-side but never used for retrieval, why health rows are data-driven).
3. `frontend/README.md` (or a section in the main `README.md`) with exact terminal commands: `cd frontend`, `npm install`, copy `.env.example`, `npm run dev`, and `npm run build`.
4. A **Known limitations** list: questions are answered independently with no conversational memory (follow-ups like "what about page 3?" don't work); chat history is stored on the server and shared by everyone who can reach the API (no auth, no per-user separation); deleting a document leaves old chat citations pointing at a removed file; no streaming; one `bbox` rectangle per chunk (coarse for multi-column text); scanned PDFs have no highlights; images in PDFs are not searchable (per backend plan).

### Decisions
- **Independent questions** (no conversational memory, no query rewriting) for the MVP.
- **Chat history stored server-side** (SQLite, `/chats` endpoints in `plan.md`, section 8).

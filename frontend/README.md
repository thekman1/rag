# RAG Frontend

React + TypeScript + Vite chat UI for the RAG backend (see `../plan.md` and `../frontend_plan.md`).

## Run

```bash
cd frontend
npm install
cp .env.example .env      # Windows PowerShell: Copy-Item .env.example .env
npm run dev               # http://localhost:5173
npm run build             # type-check + production build into dist/
```

The backend must be running at `VITE_API_BASE_URL` (default `http://localhost:8000`), and its
`CORS_ORIGINS` must include `http://localhost:5173`. There is no dev proxy.

## Configuration (`.env`)

| Variable | Default | Purpose |
|---|---|---|
| `VITE_API_BASE_URL` | `http://localhost:8000` | Backend base URL |
| `VITE_MAX_UPLOAD_MB` | `25` | Early client-side upload size check |
| `VITE_MAX_QUESTION_CHARS` | `1000` | Composer character counter |

The backend's `413` / `422` responses are the source of truth and are always shown if these drift.

## Layout

- **Left:** New chat and chat history (server-side). Hover a chat to rename or delete it.
- **Top right:** health pill. Click it for per-service status; it polls `/health` every 15 s.
- **Header:** Documents button opens the right drawer (upload, ingest folder, view, delete).
- **Citations:** click a `[file.pdf, p. X]` chip or a source to open the PDF at that page with the `bbox` highlighted.

## Known limitations

- Questions are answered independently with no conversational memory (follow-ups like "what about page 3?" don't work).
- Chat history is stored on the server and shared by everyone who can reach the API (no auth, no per-user separation).
- Deleting a document leaves old chat citations pointing at a removed file (shown disabled).
- No streaming: the UI waits for the full answer.
- One `bbox` rectangle per chunk, so multi-column or wrapped text gets a coarse highlight.
- Scanned PDFs have no highlights; images in PDFs are not searchable (per backend plan).
- A question that fails to send is not saved; it is lost if you reload before retrying.

import type {
  ChatDetail,
  ChatSummary,
  DocumentInfo,
  HealthResponse,
  IngestResponse,
  QueryResponse,
} from "./types";

export const API_BASE = (import.meta.env.VITE_API_BASE_URL ?? "http://localhost:8000").replace(/\/$/, "");
export const MAX_UPLOAD_MB = Number(import.meta.env.VITE_MAX_UPLOAD_MB ?? 25);
export const MAX_QUESTION_CHARS = Number(import.meta.env.VITE_MAX_QUESTION_CHARS ?? 1000);

/** Error with a readable message plus the HTTP status (0 = network failure). */
export class ApiError extends Error {
  status: number;
  constructor(message: string, status: number) {
    super(message);
    this.status = status;
  }
}

// Why: the backend returns FastAPI errors as {"detail": "..."} or, for 422, a list of
// validation objects. We normalise everything into one readable string for the UI.
function friendlyMessage(status: number, detail: unknown): string {
  if (typeof detail === "string" && detail) return detail;
  if (Array.isArray(detail) && detail.length > 0) {
    const first = detail[0] as { msg?: string };
    if (first?.msg) return first.msg;
  }
  switch (status) {
    case 404:
      return "Not found.";
    case 409:
      return "That file is a duplicate or conflicts with an existing document.";
    case 413:
      return "The file is too large.";
    case 422:
      return "The request was not valid.";
    default:
      return status >= 500 ? "The server hit an error. Please try again." : `Request failed (${status}).`;
  }
}

async function request<T>(path: string, init?: RequestInit): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`${API_BASE}${path}`, init);
  } catch {
    throw new ApiError("Cannot reach the API. Is the backend running?", 0);
  }
  if (!res.ok) {
    let detail: unknown;
    try {
      detail = (await res.json())?.detail;
    } catch {
      /* body was not JSON */
    }
    throw new ApiError(friendlyMessage(res.status, detail), res.status);
  }
  if (res.status === 204) return undefined as T;
  return (await res.json()) as T;
}

const json = (method: string, body?: unknown): RequestInit => ({
  method,
  headers: { "Content-Type": "application/json" },
  body: body === undefined ? undefined : JSON.stringify(body),
});

export const api = {
  health: () => request<HealthResponse>("/health"),

  listDocuments: () => request<DocumentInfo[]>("/documents"),
  deleteDocument: (docId: string) => request<void>(`/documents/${encodeURIComponent(docId)}`, { method: "DELETE" }),
  documentFileUrl: (docId: string) => `${API_BASE}/documents/${encodeURIComponent(docId)}/file`,

  ingestFolder: () => request<IngestResponse>("/ingest", { method: "POST" }),
  ingestUpload: (file: File) => {
    const form = new FormData();
    form.append("file", file);
    return request<IngestResponse>("/ingest", { method: "POST", body: form });
  },

  listChats: () => request<ChatSummary[]>("/chats"),
  createChat: () => request<ChatSummary>("/chats", json("POST")),
  getChat: (id: string) => request<ChatDetail>(`/chats/${encodeURIComponent(id)}`),
  renameChat: (id: string, title: string) =>
    request<ChatSummary>(`/chats/${encodeURIComponent(id)}`, json("PATCH", { title })),
  deleteChat: (id: string) => request<void>(`/chats/${encodeURIComponent(id)}`, { method: "DELETE" }),
  clearChats: () => request<void>("/chats", { method: "DELETE" }),

  query: (question: string, chatId?: string) =>
    request<QueryResponse>("/query", json("POST", { question, chat_id: chatId })),
};

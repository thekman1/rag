// Hand-written mirror of the backend Pydantic models (plan.md). No codegen in the MVP.

export type HealthLevel = "ok" | "degraded" | "down";
export type ServiceLevel = "ok" | "down" | "disabled";

export interface ServiceHealth {
  status: ServiceLevel;
  detail?: string;
}

export interface HealthResponse {
  status: HealthLevel;
  checked_at: string;
  services: Record<string, ServiceHealth>;
}

export type ChunkType = "text" | "table" | "image";

export interface Source {
  doc_id: string;
  source: string; // PDF filename
  page: number; // 1-indexed
  chunk_type: ChunkType;
  /** [x0, y0, x1, y1] in PDF points, top-left origin, y grows downward. Empty if unknown. */
  bbox: number[];
  snippet: string;
}

export interface QueryResponse {
  answer: string;
  sources: Source[];
  latency_ms: number;
  trace_id: string | null;
}

export interface DocumentInfo {
  doc_id: string;
  source: string;
  page_count: number;
  chunk_count: number;
  ingested_at: number; // UTC epoch seconds
}

export type IngestStatus = "ingested" | "duplicate" | "name_conflict";

export interface IngestFileResult {
  source: string;
  status: IngestStatus;
  doc_id?: string;
  chunks?: number;
  images_detected?: number;
  message?: string;
}

export interface IngestResponse {
  documents?: number;
  chunks?: number;
  images_detected?: number;
  files?: IngestFileResult[];
  // Upload path may return a single result inline.
  doc_id?: string;
  source?: string;
  status?: IngestStatus;
}

export interface ChatSummary {
  id: string;
  title: string;
  updated_at: number; // epoch ms
}

export interface ChatMessage {
  id: number;
  role: "user" | "assistant";
  content: string;
  sources: Source[] | null;
  latency_ms: number | null;
  trace_id: string | null;
  created_at: number; // epoch ms
}

export interface ChatDetail {
  id: string;
  title: string;
  created_at: number;
  updated_at: number;
  messages: ChatMessage[];
}

export const REFUSAL_TEXT =
  "I do not have enough information in the provided documents to answer this question.";

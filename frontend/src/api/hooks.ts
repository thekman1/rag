import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { api, ApiError } from "./client";
import type { HealthResponse } from "./types";

export const keys = {
  health: ["health"] as const,
  documents: ["documents"] as const,
  chats: ["chats"] as const,
  chat: (id: string) => ["chat", id] as const,
};

/**
 * Polls /health every 15s. refetchIntervalInBackground is false, so polling pauses
 * while the tab is hidden. A network failure becomes `error` = "API unreachable".
 */
export function useHealth() {
  return useQuery<HealthResponse, ApiError>({
    queryKey: keys.health,
    queryFn: api.health,
    refetchInterval: 15_000,
    refetchIntervalInBackground: false,
    retry: false,
  });
}

export function useDocuments() {
  return useQuery({ queryKey: keys.documents, queryFn: api.listDocuments });
}

export function useUpload() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (file: File) => api.ingestUpload(file),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.documents }),
  });
}

export function useIngestFolder() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.ingestFolder(),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.documents }),
  });
}

export function useDeleteDocument() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (docId: string) => api.deleteDocument(docId),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.documents }),
  });
}

export function useChats() {
  return useQuery({ queryKey: keys.chats, queryFn: api.listChats });
}

export function useChat(id: string | null) {
  return useQuery({
    queryKey: keys.chat(id ?? ""),
    queryFn: () => api.getChat(id as string),
    enabled: id !== null,
  });
}

export function useRenameChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ id, title }: { id: string; title: string }) => api.renameChat(id, title),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.chats }),
  });
}

export function useDeleteChat() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: (id: string) => api.deleteChat(id),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.chats }),
  });
}

export function useClearChats() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: () => api.clearChats(),
    onSettled: () => qc.invalidateQueries({ queryKey: keys.chats }),
  });
}

export function useCreateChat() {
  return useMutation({ mutationFn: () => api.createChat() });
}

/**
 * Sends one question to an existing chat. The backend stores the question and answer
 * together, only on success, so a failed call leaves nothing server-side and Retry
 * never duplicates it. The returned promise is awaited by react-query, so the caller's
 * success handler runs only after the refreshed chat is in the cache (no flicker).
 */
export function useAskQuestion() {
  const qc = useQueryClient();
  return useMutation({
    mutationFn: ({ question, chatId }: { question: string; chatId: string }) => api.query(question, chatId),
    onSuccess: (_data, { chatId }) =>
      Promise.all([
        qc.invalidateQueries({ queryKey: keys.chats }),
        qc.invalidateQueries({ queryKey: keys.chat(chatId) }),
      ]),
  });
}

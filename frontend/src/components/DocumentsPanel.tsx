import { Eye, FolderInput, Loader2, Trash2, X } from "lucide-react";
import { useState } from "react";
import { ApiError } from "../api/client";
import { useDeleteDocument, useDocuments, useIngestFolder, useUpload } from "../api/hooks";
import type { IngestFileResult, IngestResponse } from "../api/types";
import { formatEpochSeconds } from "../lib/utils";
import { useUi } from "../store/uiStore";
import { UploadDropzone } from "./UploadDropzone";

const STATUS_LABEL: Record<string, string> = {
  ingested: "Ingested",
  duplicate: "Duplicate (skipped)",
  name_conflict: "Name conflict (delete the old file first)",
};

/** Normalises both response shapes (folder scan list, or a single upload result). */
function toResults(r: IngestResponse): IngestFileResult[] {
  if (r.files && r.files.length > 0) return r.files;
  if (r.source && r.status) {
    return [{ source: r.source, status: r.status, doc_id: r.doc_id, chunks: r.chunks, images_detected: r.images_detected }];
  }
  return [];
}

export function DocumentsPanel() {
  const closeDrawer = useUi((s) => s.closeDrawer);
  const openPdf = useUi((s) => s.openPdf);
  const docs = useDocuments();
  const upload = useUpload();
  const folder = useIngestFolder();
  const remove = useDeleteDocument();

  const [results, setResults] = useState<IngestFileResult[] | null>(null);
  const [notice, setNotice] = useState<string | null>(null);
  const [confirmId, setConfirmId] = useState<string | null>(null);

  const busy = upload.isPending || folder.isPending;

  const run = async (action: () => Promise<IngestResponse>) => {
    setNotice(null);
    setResults(null);
    try {
      const res = await action();
      const list = toResults(res);
      setResults(list);
      if (list.length === 0) setNotice("Done. No new PDFs were found.");
    } catch (e) {
      // 409 on upload = duplicate or name conflict; the backend message says which.
      setNotice(e instanceof ApiError ? e.message : "Ingest failed.");
    }
  };

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between border-b border-line px-4">
        <h2 className="text-sm font-semibold">Documents</h2>
        <button className="icon-btn" aria-label="Close documents" onClick={closeDrawer}>
          <X size={16} />
        </button>
      </div>

      <div className="min-h-0 flex-1 space-y-4 overflow-y-auto p-4">
        <UploadDropzone busy={busy} onFile={(f) => void run(() => upload.mutateAsync(f))} onReject={setNotice} />

        <button className="btn w-full" disabled={busy} onClick={() => void run(() => folder.mutateAsync())}>
          {folder.isPending ? <Loader2 size={14} className="animate-spin" /> : <FolderInput size={14} />}
          Ingest data folder
        </button>

        {notice && (
          <p role="alert" className="rounded border border-line bg-surface px-3 py-2 text-xs">
            {notice}
          </p>
        )}

        {results && results.length > 0 && (
          <div className="overflow-hidden rounded border border-line">
            <table className="w-full text-xs">
              <thead className="bg-surface text-left text-muted">
                <tr>
                  <th className="px-2 py-1.5 font-medium">File</th>
                  <th className="px-2 py-1.5 font-medium">Result</th>
                  <th className="px-2 py-1.5 text-right font-medium">Images</th>
                </tr>
              </thead>
              <tbody>
                {results.map((r, i) => (
                  <tr key={`${r.source}-${i}`} className="border-t border-line align-top">
                    <td className="break-all px-2 py-1.5 font-mono">{r.source}</td>
                    <td className="px-2 py-1.5">
                      {STATUS_LABEL[r.status] ?? r.status}
                      {r.chunks != null && <span className="text-muted"> · {r.chunks} chunks</span>}
                    </td>
                    <td className="px-2 py-1.5 text-right text-muted">{r.images_detected ?? "-"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
            <p className="border-t border-line bg-surface px-2 py-1.5 text-[11px] text-muted">
              Images are detected but not indexed yet.
            </p>
          </div>
        )}

        <section aria-label="Stored documents">
          <h3 className="mb-2 text-[11px] font-medium uppercase tracking-wide text-muted">
            Stored documents {docs.data ? `(${docs.data.length})` : ""}
          </h3>
          {docs.isLoading && <p className="text-xs text-muted">Loading...</p>}
          {docs.isError && <p className="text-xs text-muted">Could not load documents.</p>}
          {docs.data?.length === 0 && <p className="text-xs text-muted">No documents yet. Upload a PDF above.</p>}
          <ul className="space-y-2">
            {docs.data?.map((d) => (
              <li key={d.doc_id} className="rounded border border-line p-2.5">
                <div className="flex items-start justify-between gap-2">
                  <div className="min-w-0">
                    <p className="truncate font-mono text-xs" title={d.source}>
                      {d.source}
                    </p>
                    <p className="mt-0.5 text-xs text-muted">
                      {d.page_count} pages · {d.chunk_count} chunks · {formatEpochSeconds(d.ingested_at)}
                    </p>
                  </div>
                  <div className="flex shrink-0">
                    {confirmId === d.doc_id ? (
                      <>
                        <button
                          className="btn !px-2 !py-1 text-xs"
                          disabled={remove.isPending}
                          onClick={() => {
                            remove.mutate(d.doc_id);
                            setConfirmId(null);
                          }}
                        >
                          Delete
                        </button>
                        <button className="btn ml-1 !px-2 !py-1 text-xs" onClick={() => setConfirmId(null)}>
                          Cancel
                        </button>
                      </>
                    ) : (
                      <>
                        <button
                          className="icon-btn"
                          aria-label={`View ${d.source}`}
                          onClick={() => openPdf({ doc_id: d.doc_id, source: d.source, page: 1, bbox: [] })}
                        >
                          <Eye size={14} />
                        </button>
                        <button className="icon-btn" aria-label={`Delete ${d.source}`} onClick={() => setConfirmId(d.doc_id)}>
                          <Trash2 size={14} />
                        </button>
                      </>
                    )}
                  </div>
                </div>
              </li>
            ))}
          </ul>
          {remove.isError && (
            <p role="alert" className="mt-2 text-xs text-muted">
              {remove.error instanceof ApiError ? remove.error.message : "Delete failed."}
            </p>
          )}
        </section>
      </div>
    </div>
  );
}

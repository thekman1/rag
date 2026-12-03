import { ArrowLeft, ChevronLeft, ChevronRight, Loader2, Minus, Plus, X } from "lucide-react";
import { useEffect, useMemo, useState } from "react";
import { Document, Page, pdfjs } from "react-pdf";
import "react-pdf/dist/Page/AnnotationLayer.css";
import "react-pdf/dist/Page/TextLayer.css";
import { api } from "../api/client";
import { useUi } from "../store/uiStore";

// Why: pdf.js needs its worker as a separate file. Vite resolves this URL at build time.
pdfjs.GlobalWorkerOptions.workerSrc = new URL("pdfjs-dist/build/pdf.worker.min.mjs", import.meta.url).toString();

const BASE_WIDTH = 440; // rendered page width in CSS px at zoom 1
const ZOOM_STEPS = [0.6, 0.8, 1, 1.25, 1.5, 2];

interface Props {
  docId: string;
  source: string;
  page: number;
  bbox: number[];
}

export function PdfViewer({ docId, source, page: initialPage, bbox }: Props) {
  const openDocuments = useUi((s) => s.openDocuments);
  const closeDrawer = useUi((s) => s.closeDrawer);

  const [numPages, setNumPages] = useState(0);
  const [page, setPage] = useState(initialPage);
  const [pageInput, setPageInput] = useState(String(initialPage));
  const [zoomIdx, setZoomIdx] = useState(2);
  const [pageWidthPts, setPageWidthPts] = useState<number | null>(null);
  const [error, setError] = useState<string | null>(null);

  // Opening a different citation re-targets the same viewer.
  useEffect(() => {
    setPage(initialPage);
    setPageInput(String(initialPage));
    setNumPages(0);
    setPageWidthPts(null);
    setError(null);
  }, [docId, initialPage]);

  const goto = (n: number) => {
    const clamped = Math.min(Math.max(1, n), numPages || n);
    setPage(clamped);
    setPageInput(String(clamped));
  };

  const renderedWidth = BASE_WIDTH * ZOOM_STEPS[zoomIdx];
  // Why: bbox is in PDF points (PyMuPDF space: origin top-left, y grows DOWN), the same
  // orientation as the DOM, so no y-flip is needed. Only scale points -> rendered pixels.
  const scale = pageWidthPts ? renderedWidth / pageWidthPts : null;

  // The highlight belongs to the cited page only.
  const highlight = useMemo(() => {
    if (!scale || bbox.length !== 4 || page !== initialPage) return null;
    const [x0, y0, x1, y1] = bbox;
    return { left: x0 * scale, top: y0 * scale, width: (x1 - x0) * scale, height: (y1 - y0) * scale };
  }, [scale, bbox, page, initialPage]);

  const file = useMemo(() => ({ url: api.documentFileUrl(docId) }), [docId]);

  return (
    <div className="flex h-full flex-col">
      <div className="flex h-14 shrink-0 items-center justify-between gap-2 border-b border-line px-3">
        <div className="flex min-w-0 items-center gap-1">
          <button className="icon-btn" aria-label="Back to documents" onClick={openDocuments}>
            <ArrowLeft size={16} />
          </button>
          <h2 className="truncate font-mono text-xs" title={source}>
            {source}
          </h2>
        </div>
        <button className="icon-btn" aria-label="Close viewer" onClick={closeDrawer}>
          <X size={16} />
        </button>
      </div>

      <div className="flex shrink-0 items-center justify-between border-b border-line bg-surface px-3 py-1.5 text-xs">
        <div className="flex items-center gap-1">
          <button className="icon-btn" aria-label="Previous page" disabled={page <= 1} onClick={() => goto(page - 1)}>
            <ChevronLeft size={15} />
          </button>
          <input
            aria-label="Page number"
            inputMode="numeric"
            className="w-10 rounded border border-line bg-bg px-1 py-0.5 text-center outline-none focus:border-ink"
            value={pageInput}
            onChange={(e) => setPageInput(e.target.value.replace(/\D/g, ""))}
            onKeyDown={(e) => e.key === "Enter" && Number(pageInput) > 0 && goto(Number(pageInput))}
            onBlur={() => setPageInput(String(page))}
          />
          <span className="text-muted">/ {numPages || "-"}</span>
          <button
            className="icon-btn"
            aria-label="Next page"
            disabled={numPages === 0 || page >= numPages}
            onClick={() => goto(page + 1)}
          >
            <ChevronRight size={15} />
          </button>
        </div>
        <div className="flex items-center gap-1">
          <button className="icon-btn" aria-label="Zoom out" disabled={zoomIdx === 0} onClick={() => setZoomIdx((z) => z - 1)}>
            <Minus size={14} />
          </button>
          <span className="w-10 text-center text-muted">{Math.round(ZOOM_STEPS[zoomIdx] * 100)}%</span>
          <button
            className="icon-btn"
            aria-label="Zoom in"
            disabled={zoomIdx === ZOOM_STEPS.length - 1}
            onClick={() => setZoomIdx((z) => z + 1)}
          >
            <Plus size={14} />
          </button>
        </div>
      </div>

      <div className="min-h-0 flex-1 overflow-auto bg-surface p-4">
        {error ? (
          <p role="alert" className="py-10 text-center text-sm text-muted">
            {error}
          </p>
        ) : (
          <Document
            file={file}
            loading={<Loading />}
            error={<p className="py-10 text-center text-sm text-muted">Could not load this PDF.</p>}
            onLoadSuccess={(pdf) => {
              setNumPages(pdf.numPages);
              if (initialPage > pdf.numPages) goto(pdf.numPages);
            }}
            onLoadError={() => setError("Could not load this PDF. It may have been removed.")}
          >
            <div className="relative mx-auto w-fit bg-bg shadow-sm">
              <Page
                pageNumber={page}
                width={renderedWidth}
                loading={<Loading />}
                onLoadSuccess={(p) => setPageWidthPts(p.originalWidth)}
              />
              {highlight && (
                <div
                  aria-label="Cited passage"
                  className="pointer-events-none absolute border-2 border-ink bg-ink/10"
                  style={highlight}
                />
              )}
            </div>
          </Document>
        )}
      </div>
    </div>
  );
}

function Loading() {
  return (
    <div className="flex justify-center py-10 text-muted">
      <Loader2 className="animate-spin" size={18} />
    </div>
  );
}

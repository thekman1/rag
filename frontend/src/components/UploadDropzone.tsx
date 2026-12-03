import { Loader2, Upload } from "lucide-react";
import { useRef, useState } from "react";
import { MAX_UPLOAD_MB } from "../api/client";

interface Props {
  busy: boolean;
  onFile: (file: File) => void;
  onReject: (message: string) => void;
}

export function UploadDropzone({ busy, onFile, onReject }: Props) {
  const inputRef = useRef<HTMLInputElement>(null);
  const [dragging, setDragging] = useState(false);

  // Early client-side check only. The backend's 413/415/422 stay the source of truth.
  const handle = (file: File | undefined) => {
    if (!file) return;
    if (!file.name.toLowerCase().endsWith(".pdf")) return onReject("Only PDF files are supported.");
    if (file.size > MAX_UPLOAD_MB * 1024 * 1024) return onReject(`File is larger than ${MAX_UPLOAD_MB} MB.`);
    onFile(file);
  };

  return (
    <div
      role="button"
      tabIndex={0}
      aria-label="Upload a PDF"
      aria-busy={busy}
      className={`flex cursor-pointer flex-col items-center justify-center gap-1 rounded-lg border border-dashed px-4 py-6 text-center transition-colors ${
        dragging ? "border-ink bg-surface" : "border-line hover:bg-surface"
      } ${busy ? "pointer-events-none opacity-60" : ""}`}
      onClick={() => inputRef.current?.click()}
      onKeyDown={(e) => (e.key === "Enter" || e.key === " ") && inputRef.current?.click()}
      onDragOver={(e) => {
        e.preventDefault();
        setDragging(true);
      }}
      onDragLeave={() => setDragging(false)}
      onDrop={(e) => {
        e.preventDefault();
        setDragging(false);
        handle(e.dataTransfer.files[0]);
      }}
    >
      {busy ? <Loader2 className="animate-spin text-muted" size={20} /> : <Upload className="text-muted" size={20} />}
      <p className="text-sm">{busy ? "Ingesting... this can take a few minutes" : "Drop a PDF here or click to browse"}</p>
      <p className="text-xs text-muted">PDF only, up to {MAX_UPLOAD_MB} MB</p>
      <input
        ref={inputRef}
        type="file"
        accept="application/pdf,.pdf"
        className="hidden"
        onChange={(e) => {
          handle(e.target.files?.[0]);
          e.target.value = ""; // allow re-selecting the same file
        }}
      />
    </div>
  );
}

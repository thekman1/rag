import { FileText } from "lucide-react";

interface Props {
  label: string;
  /** False when the cited document no longer exists on the server. */
  available: boolean;
  onOpen: () => void;
}

export function CitationChip({ label, available, onOpen }: Props) {
  return (
    <button
      type="button"
      className="chip mx-0.5 align-baseline hover:bg-surface disabled:cursor-not-allowed disabled:text-muted disabled:line-through"
      disabled={!available}
      title={available ? "Open in document viewer" : "Document removed"}
      onClick={onOpen}
    >
      <FileText size={11} className="mr-1 shrink-0" aria-hidden />
      {label}
    </button>
  );
}

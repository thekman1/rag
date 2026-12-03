export function formatDateTime(ms: number): string {
  return new Date(ms).toLocaleString(undefined, { dateStyle: "medium", timeStyle: "short" });
}

export function formatEpochSeconds(seconds: number): string {
  return formatDateTime(seconds * 1000);
}

// Matches the citation format the backend prompt enforces: [filename.pdf, p. 3]
const CITATION_RE = /\[([^[\]]+?),\s*p\.\s*(\d+)\]/g;
const CITE_PREFIX = "#cite=";

// Why: splitting the answer into text/citation segments would break markdown blocks
// (tables, lists) in half. Instead we rewrite each citation into a markdown link with a
// private "#cite=" href, and render those links as chips via react-markdown's `a` override.
export function linkifyCitations(text: string): string {
  return text.replace(CITATION_RE, (_match, file: string, page: string) => {
    const encoded = encodeURIComponent(file.trim()).replace(/\(/g, "%28").replace(/\)/g, "%29");
    return `[${file.trim()}, p. ${page}](${CITE_PREFIX}${encoded}|${page})`;
  });
}

export function parseCiteHref(href: string | undefined): { file: string; page: number } | null {
  if (!href || !href.startsWith(CITE_PREFIX)) return null;
  const [encodedFile, page] = href.slice(CITE_PREFIX.length).split("|");
  const pageNumber = Number(page);
  if (!encodedFile || Number.isNaN(pageNumber)) return null;
  return { file: decodeURIComponent(encodedFile), page: pageNumber };
}

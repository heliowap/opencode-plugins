// Reads what `impeccable context` prints. Only the quoted documents are kept: the directives around
// them tell an agent what to do, and this material must not. Pure, and it fails on a format it does
// not recognize.
import { record } from "./record.ts";

const separator = "\n\n---\n\n";
const resolvedMarker = `${separator}RESOLVED_CONTEXT:\n`;
const heading = /^# (?:PRODUCT\.md|DESIGN\.md|SURFACE BRIEF )/;
const directive = /^[A-Z]+(?:_[A-Z]+)+:/;

export function contextPaths(output: string) {
  const at = output.lastIndexOf(resolvedMarker);
  if (at < 0) throw new Error("Unknown Impeccable context format");
  const [json = ""] = output.slice(at + resolvedMarker.length).split(separator);
  const resolved: unknown = JSON.parse(json);
  if (
    !record(resolved) ||
    !(resolved.productPath === null || typeof resolved.productPath === "string") ||
    !(resolved.designPath === null || typeof resolved.designPath === "string") ||
    !(resolved.surfaceBriefPath == null || typeof resolved.surfaceBriefPath === "string")
  )
    throw new Error("Unknown Impeccable context fields");
  return {
    productPath: resolved.productPath,
    designPath: resolved.designPath,
    surfaceBriefPath: resolved.surfaceBriefPath ?? null,
  };
}

export function quotedDocuments(output: string, sources: ReadonlyMap<string, string>) {
  const resolved = contextPaths(output);
  const at = output.lastIndexOf(resolvedMarker);
  // The renderer does not escape separators or directive-shaped text inside a full document.
  const spans = [...sources.values()].flatMap((source) => {
    const text = source.trim();
    if (!text) return [];
    const start = output.indexOf(`\n\n${text}`);
    return start < 0 ? [] : [{ start: start + 2, end: start + 2 + text.length }];
  });
  const parts = output.slice(0, at).split(separator);
  const openers = parts.map((part, index) => {
    const offset = index ? parts.slice(0, index).join(separator).length + separator.length : 0;
    return !spans.some(({ start, end }) => offset >= start && offset < end) &&
      (heading.test(part) || directive.test(part));
  });
  // A document may hold the separator itself, so a part belongs to the last opener before it.
  const documents = parts.filter((_, index) => {
    const opener = parts
      .slice(0, index + 1)
      .findLast((_, openerIndex) => openers[openerIndex]);
    return opener !== undefined && heading.test(opener);
  });
  const missing = (path: string | null, title: string) =>
    path !== null && sources.get(path)?.trim() !== "" &&
    !documents.some((part) => part.startsWith(title));
  if (missing(resolved.productPath, "# PRODUCT.md") || missing(resolved.designPath, "# DESIGN.md"))
    throw new Error("Unknown Impeccable context headings");
  if (!documents.length) return undefined;
  return documents
    .join(separator)
    .replace(/^DOCUMENT_NOT_INLINED: (\S+).*$/gm, "($1 is too large to quote. Read the file.)");
}

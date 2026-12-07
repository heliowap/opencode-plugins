// Reads what `impeccable context` prints. Only the quoted documents are kept: the directives around
// them tell an agent what to do, and this material must not. Pure, and it fails on a format it does
// not recognize.
import { record } from "./record.ts";

const separator = "\n\n---\n\n";
const resolvedMarker = `${separator}RESOLVED_CONTEXT:\n`;
const heading = /^# (?:PRODUCT\.md|DESIGN\.md|SURFACE BRIEF )/;
const directive = /^[A-Z]+(?:_[A-Z]+)+:/;

export function quotedDocuments(output: string) {
  const at = output.lastIndexOf(resolvedMarker);
  if (at < 0) throw new Error("Unknown Impeccable context format");
  const [json = ""] = output.slice(at + resolvedMarker.length).split(separator);
  const resolved: unknown = JSON.parse(json);
  if (!record(resolved) || !("productPath" in resolved) || !("designPath" in resolved))
    throw new Error("Unknown Impeccable context fields");
  const parts = output.slice(0, at).split(separator);
  // A document may hold the separator itself, so a part belongs to the last opener before it.
  const documents = parts.filter((_, index) => {
    const opener = parts
      .slice(0, index + 1)
      .findLast((part) => heading.test(part) || directive.test(part));
    return opener !== undefined && heading.test(opener);
  });
  const missing = (path: unknown, title: string) =>
    path !== null && !documents.some((part) => part.startsWith(title));
  if (missing(resolved.productPath, "# PRODUCT.md") || missing(resolved.designPath, "# DESIGN.md"))
    throw new Error("Unknown Impeccable context headings");
  if (!documents.length) return undefined;
  return documents
    .join(separator)
    .replace(/^DOCUMENT_NOT_INLINED: (\S+).*$/gm, "($1 is too large to quote. Read the file.)");
}

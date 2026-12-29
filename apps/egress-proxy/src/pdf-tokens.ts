import { nameOf, PdfFile, type ReadingBudget, type Value } from "./pdf-file.ts";

/**
 * A page is billed as an image of it, at most 1,568 visual tokens on every
 * Claude model, and the text extracted from it
 * (https://platform.claude.com/docs/en/build-with-claude/pdf-support, read
 * 2026-12-29). Billed that day were a few tokens more: 1,601 for a scan of
 * one page and 11,044 for one of seven, by Haiku 5.5 and Sonnet 5.6 alike.
 * Hence a page is held at more than its image, and so is each file.
 */
const PAGE_TOKENS = 1_600;
const FILE_TOKENS = 200;

/** The pages under a node; the most, as only the index says which is used. */
function pagesUnder(file: PdfFile, node: Value | undefined): number {
  let most = 0;
  for (const dict of file.resolve(node)) {
    if (!(dict instanceof Map)) throw new Error("not a page");
    const kids = file.one(dict.get("Kids")) ?? [];
    if (!Array.isArray(kids)) throw new Error("not a list of pages");
    let pages = kids.length === 0 || dict.has("Contents") ? 1 : 0;
    for (const kid of kids) pages += pagesUnder(file, kid);
    most = Math.max(most, pages);
  }
  if (most === 0) throw new Error("no page");
  return most;
}

const JPEG = Buffer.from([0xff, 0xd8, 0xff]);

/** The bytes of the photos: streams that are a JPEG and say so. */
function photoBytes(file: PdfFile): number {
  let bytes = 0;
  for (const stream of file.streams) {
    // Every stream is asked for: one that cannot be read leaves the file so.
    const data = file.dataOf(stream);
    const filter = nameOf(file.one(stream.dict.get("Filter")));
    if (filter === "DCTDecode" && data.subarray(0, 3).equals(JPEG)) {
      bytes += data.length;
    }
  }
  return bytes;
}

/** What so many pages are held at, and the bytes that are not photos. */
export const heldAt = (pages: number, rest: number): number =>
  FILE_TOKENS + pages * PAGE_TOKENS + Math.max(0, Math.ceil(rest / 3) * 4);

/**
 * What a PDF is held at: its pages' images, and a token for each byte of its
 * base64 but the photos', as the whole file is counted when it cannot be
 * read. What its text says is not read. Null for a file that is encrypted,
 * broken or written in a way not read here.
 */
export function pdfTokenBound(
  bytes: Buffer,
  budget: ReadingBudget,
): number | null {
  try {
    const file = new PdfFile(bytes, budget);
    if (file.dicts.some((dict) => dict.has("Encrypt"))) return null;
    let pages = 0;
    for (const dict of file.dicts) {
      if (!dict.has("Pages")) continue;
      pages = Math.max(pages, pagesUnder(file, dict.get("Pages")));
    }
    if (pages === 0) return null;
    return heldAt(pages, bytes.length - photoBytes(file));
  } catch {
    return null;
  }
}

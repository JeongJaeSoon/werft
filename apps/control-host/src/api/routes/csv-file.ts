import type { Context } from "hono";
import type { ApiEnvironment } from "../app.ts";
import { attachmentDisposition } from "./sessions/outputs.ts";

type Cell = string | number | null;

/** Spreadsheets skip the spaces before a sign, and some take a wide one. */
const FORMULA = /^(?:[\t\r\n]|\s*[=+\-@＝＋－＠])/;

/**
 * A text a spreadsheet would run as a formula gets a quote before it: a
 * session's title and an agent's name are whatever a person wrote.
 */
function cell(value: Cell): string {
  if (value === null) return "";
  if (typeof value === "number") return String(value);
  const text = FORMULA.test(value) ? `'${value}` : value;
  return /[",\r\n]/.test(text) ? `"${text.replaceAll('"', '""')}"` : text;
}

export const csvLine = (cells: readonly Cell[]) =>
  `${cells.map(cell).join(",")}\r\n`;

/** The file's first bytes: a spreadsheet takes it for UTF-8 by the mark. */
export const csvHeading = (headings: readonly string[]) =>
  `\u{feff}${csvLine(headings)}`;

/** Answers with a CSV file, written as its chunks are read. */
export async function csvDownload<T>(
  context: Context<ApiEnvironment>,
  file: {
    /** The file's name before its date. */
    name: string;
    heading: string;
    chunks: AsyncGenerator<T>;
    linesOf: (chunk: T) => string;
  },
) {
  const reauthenticate = context.get("reauthenticate");
  // Read before the answer begins, so what refuses it is told as ever.
  let next = await file.chunks.next();
  let heading = file.heading;
  const utf8 = new TextEncoder();
  const body = new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (next.done) return controller.close();
      controller.enqueue(utf8.encode(heading + file.linesOf(next.value)));
      heading = "";
      // Whoever signed out meanwhile is told no more: the file breaks off.
      if (!(await reauthenticate())) throw new Error("signed out");
      next = await file.chunks.next();
    },
  });
  const day = new Date().toISOString().slice(0, 10);
  return context.body(body, 200, {
    "Cache-Control": "private, no-store",
    "Content-Disposition": attachmentDisposition(`${file.name}-${day}.csv`),
    "Content-Type": "text/csv; charset=utf-8",
    "X-Content-Type-Options": "nosniff",
  });
}

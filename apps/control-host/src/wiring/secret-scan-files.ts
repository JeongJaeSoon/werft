/**
 * The reading half of `secret-scan.ts`: runs on the thread that serves
 * requests for a small input and on `secret-scan-thread.ts` for any other.
 */
import { open } from "node:fs/promises";
import type {
  PushScanFile,
  PushScanFinding,
  PushScanResult,
} from "@werft-ai/platform";
import {
  byStart,
  type Found,
  findSecrets,
  prepareAllRules,
  rulePathOf,
  SecretFilterError,
} from "@werft-ai/system";

/**
 * How much of a file is searched at once. Pieces overlap by more than a
 * private key takes, so none is lost across the end of one.
 */
export const SCAN_PIECE_BYTES = 4 * 1024 * 1024;
export const SCAN_OVERLAP_BYTES = 64 * 1024;

type Failed = Extract<PushScanResult, { kind: "failed" }>;

export const failed = (reason: Failed["reason"], detail?: string): Failed =>
  detail === undefined
    ? { kind: "failed", reason }
    : { kind: "failed", reason, detail };

/** Reads every file to its end, whatever it holds. Never throws. */
export async function scanFiles(
  files: readonly PushScanFile[],
  timeLimitMs: number,
): Promise<PushScanResult> {
  const findings = new Map<string, PushScanFinding>();
  try {
    prepareAllRules();
    const end = performance.now() + timeLimitMs;
    for (const [at, file] of files.entries()) {
      for await (const { text, above } of piecesOf(file)) {
        const left = end - performance.now();
        if (left <= 0) return failed("timeout", `over ${timeLimitMs}ms`);
        for (const { rule, line, lastLine } of findingsIn(
          text,
          file.path,
          left,
        )) {
          // Two pieces, or a piece and its UTF-16 reading, can tell of one
          // place.
          const place = `${at} ${above + line} ${rule}`;
          const known = findings.get(place)?.lastLine ?? 0;
          findings.set(place, {
            at,
            rule,
            line: above + line,
            lastLine: Math.max(above + lastLine, known),
          });
        }
      }
    }
  } catch (error) {
    return failureOf(error);
  }
  return { kind: "scanned", findings: [...findings.values()] };
}

/** No answer is not "nothing found": the caller refuses what it asked about. */
function failureOf(error: unknown): Failed {
  if (error instanceof SecretFilterError) {
    if (error.code === "TIME_LIMIT") return failed("timeout", error.code);
    if (error.code === "TOO_MANY_FINDINGS") {
      return failed("output_limit", error.code);
    }
    return failed("tool_failed", error.code);
  }
  // A file that cannot be read. The path is the server's own.
  const { code } = (error ?? {}) as { code?: unknown };
  return failed("tool_failed", typeof code === "string" ? code : "error");
}

/**
 * How well a rule's name serves whoever reads it, and an ignore file that
 * names one: gitleaks' own first, as those files hold its names.
 */
const rankOf = (found: Found): number =>
  found.origin === "gitleaks"
    ? found.rule === "generic-api-key"
      ? 1
      : 0
    : found.origin === "secret-filter"
      ? 2
      : 3;

/** Each place in `text` once, by the best of the names its rules give it. */
function findingsIn(
  text: string,
  path: string,
  timeLimitMs: number,
): { rule: string; line: number; lastLine: number }[] {
  const found = findSecrets(text, "code", { ...rulePathOf(path), timeLimitMs });
  const kept: Found[] = [];
  for (const rank of [0, 1, 2, 3]) {
    const better = byStart(kept);
    let next = 0;
    // How far the better ones reach that start before the end of `item`. The
    // items go by their ends, so none is passed that starts behind a later one.
    let reach = 0;
    for (const item of found
      .filter((one) => rankOf(one) === rank)
      .sort((a, b) => a.end - b.end)) {
      for (; (better[next]?.start ?? Infinity) < item.end; next++) {
        reach = Math.max(reach, better[next]?.end ?? 0);
      }
      if (reach <= item.start) kept.push(item);
    }
  }
  return kept.map(({ rule, line, start, end }) => ({
    rule,
    line,
    lastLine: line + newlines(text.slice(start, end)),
  }));
}

/** The texts of a file, each with the number of lines above it. */
async function* piecesOf(
  file: PushScanFile,
): AsyncGenerator<{ text: string; above: number }> {
  const { pieceAt, close } = await readerOf(file);
  // Bytes that are not text read as U+FFFD and part no shape from the next.
  const decoder = new TextDecoder("utf-8", { ignoreBOM: true });
  try {
    let utf16 = false;
    let above = 0;
    for (
      let start = 0, read = SCAN_PIECE_BYTES;
      read === SCAN_PIECE_BYTES;
      start += SCAN_PIECE_BYTES - SCAN_OVERLAP_BYTES
    ) {
      const piece = await pieceAt(start);
      read = piece.byteLength;
      if (start === 0) utf16 = isUtf16(piece);
      yield { text: decoder.decode(piece), above };
      // Without the empty halves, what is ASCII in UTF-16 is there to be
      // matched, on the same lines.
      if (utf16) {
        yield {
          text: decoder.decode(piece.filter((byte) => byte !== 0)),
          above,
        };
      }
      for (const byte of piece.subarray(
        0,
        SCAN_PIECE_BYTES - SCAN_OVERLAP_BYTES,
      )) {
        if (byte === 0x0a) above += 1;
      }
    }
  } finally {
    await close();
  }
}

/** Reads a file by pieces, each good until the next is asked for. */
async function readerOf(source: PushScanFile): Promise<{
  pieceAt(start: number): Promise<Uint8Array>;
  close(): Promise<void>;
}> {
  if ("bytes" in source) {
    return {
      pieceAt: async (start) =>
        source.bytes.subarray(start, start + SCAN_PIECE_BYTES),
      close: async () => {},
    };
  }
  const file = await open(source.from);
  const { size } = await file.stat();
  const buffer = Buffer.alloc(Math.min(SCAN_PIECE_BYTES, size + 1));
  return {
    async pieceAt(start) {
      let read = 0;
      while (read < buffer.byteLength) {
        const { bytesRead } = await file.read(
          buffer,
          read,
          buffer.byteLength - read,
          start + read,
        );
        if (bytesRead === 0) break;
        read += bytesRead;
      }
      return buffer.subarray(0, read);
    },
    close: () => file.close(),
  };
}

/** By its mark, or by a first character that is half empty. */
function isUtf16([first, second]: Uint8Array): boolean {
  return (
    (first === 0xff && second === 0xfe) ||
    (first === 0xfe && second === 0xff) ||
    (second !== undefined && (first === 0) !== (second === 0))
  );
}

function newlines(text: string): number {
  let count = 0;
  for (let at = text.indexOf("\n"); at >= 0; at = text.indexOf("\n", at + 1)) {
    count += 1;
  }
  return count;
}

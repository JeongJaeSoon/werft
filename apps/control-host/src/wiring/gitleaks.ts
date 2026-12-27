import {
  mkdir,
  mkdtemp,
  open,
  realpath,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  PushScanFile,
  PushScanFinding,
  PushScanner,
  SecretScanFailure,
  SecretScanFile,
  SecretScanner,
  SecretScanResult,
} from "@werft-ai/platform";
import {
  boundedTurns,
  runBounded,
  STDERR_KEPT_BYTES,
} from "./bounded-process.ts";

/** Where apps/control-host/Dockerfile installs it. */
export const GITLEAKS_EXECUTABLE = "/usr/local/bin/gitleaks";
/** Twice the 1.6 s a 255-file, 7 MiB tree took at most (see SKILL_GATE_TIMEOUT_MS). */
export const GITLEAKS_TIMEOUT_MS = 4_000;
export const GITLEAKS_MAX_CONCURRENT = 2;
/** The JSON report on stdout. */
export const GITLEAKS_REPORT_LIMIT_BYTES = 1024 * 1024;

/**
 * Ours, always passed with --config: gitleaks would otherwise read a
 * `.gitleaks.toml` from the scanned tree (or GITLEAKS_CONFIG), which lets the
 * skill under review allowlist its own files.
 */
export const GITLEAKS_CONFIG = "[extend]\nuseDefault = true\n";

/**
 * gitleaks skips a file whose first bytes h2non/filetype (v1.1.3 in 8.30.1)
 * types as application/*, and text can start that way: "%PDF-", "PK" + 3 + 4
 * and "MZ" are valid UTF-8. Every copy starts with a line of spaces past the
 * deepest byte filetype reads (32773, the ISO 9660 mark), so every file is
 * read, text or not; report lines are shifted back. One line, not many:
 * gitleaks counts each, and as many empty ones took ten times as long.
 */
export const GITLEAKS_TEXT_PREFIX = Buffer.from(`${" ".repeat(32_773)}\n`);
export const GITLEAKS_TEXT_PREFIX_LINES = 1;

/** The one line a scan with findings writes at --log-level warn. */
const LEAKS_FOUND = /^\S+ WRN leaks found: \d+$/;

/**
 * The default config's global allowlist skips files by name (`go.sum`,
 * `package-lock.json`, `*.svg`, any path with `gitleaks.toml` in it, ...),
 * so a skill could hide a value by naming its file. Each file is copied
 * under a name of ours instead, keeping only the endings that the five
 * path-scoped default rules look for. A file gitleaks types by content as an
 * application is skipped whatever its name (see GITLEAKS_TEXT_PREFIX).
 */
const RULE_ENDINGS = /(?:\.php|\.tf|\.hcl|\.ya?ml|\.p12|\.pfx|nuget\.config)$/i;

export type GitleaksScannerOptions = {
  readonly executable?: string;
  readonly timeoutMs?: number;
  readonly maxConcurrent?: number;
  readonly reportLimitBytes?: number;
  /** Each scan makes and removes a 0700 directory of its own under this. */
  readonly scratchRoot?: string;
};

type Settings = Required<Omit<GitleaksScannerOptions, "maxConcurrent">>;

const settingsOf = (options: GitleaksScannerOptions): Settings => ({
  executable: options.executable ?? GITLEAKS_EXECUTABLE,
  timeoutMs: options.timeoutMs ?? GITLEAKS_TIMEOUT_MS,
  reportLimitBytes: options.reportLimitBytes ?? GITLEAKS_REPORT_LIMIT_BYTES,
  scratchRoot: options.scratchRoot ?? tmpdir(),
});

type Found = PushScanFinding & { readonly path: string };
type Failed = Extract<SecretScanResult, { kind: "failed" }>;
type Scan = { kind: "scanned"; found: Found[] } | Failed;

/** A copy's source, how its lines stand to the source's, and the last of them. */
type Copied = {
  readonly at: number;
  readonly path: string;
  readonly shift: number;
  readonly lines: number;
};
type Copy = Copied & { readonly bytes: Uint8Array };

export function gitleaksScanner(
  options: GitleaksScannerOptions = {},
): SecretScanner {
  const settings = settingsOf(options);
  const inTurn = boundedTurns(options.maxConcurrent ?? GITLEAKS_MAX_CONCURRENT);
  return {
    scan(files, scheduled) {
      return inTurn(
        scheduled,
        () => failed("timeout", "the deadline passed while the scan waited"),
        async (limitMs) => {
          try {
            return await scanOnce(files, settings, limitMs);
          } catch (error) {
            return failed("tool_failed", firstLine(String(error)));
          }
        },
      );
    },
  };
}

/** A run over 62 MiB of text, near the most one is handed, took 2 s; a busy server has time to spare. */
const PUSH_SCAN_TIMEOUT_MS = 60_000;
/** Some 25,000 findings: a push that adds many is refused for them, not for the report. */
const PUSH_REPORT_LIMIT_BYTES = 16 * 1024 * 1024;

/**
 * The same scan over what a push adds, whose files are on disk and may be
 * large. The pushes themselves are few at a time.
 */
export function gitleaksPushScanner(
  options: Omit<GitleaksScannerOptions, "maxConcurrent"> = {},
): PushScanner {
  const settings = settingsOf({
    timeoutMs: PUSH_SCAN_TIMEOUT_MS,
    reportLimitBytes: PUSH_REPORT_LIMIT_BYTES,
    ...options,
  });
  return {
    scan: (files, scratchRoot = settings.scratchRoot) =>
      scanFiles(files, { ...settings, scratchRoot }),
  };
}

/** The same scan over a text for GitHub, which a tool call waits for. */
export function gitleaksTextScanner(
  options: GitleaksScannerOptions = {},
): PushScanner {
  const settings = settingsOf(options);
  const inTurn = boundedTurns(options.maxConcurrent ?? GITLEAKS_MAX_CONCURRENT);
  return {
    scan: (files) =>
      inTurn(
        undefined,
        () => failed("timeout", "the deadline passed while the scan waited"),
        (limitMs) => scanFiles(files, settings, limitMs),
      ),
  };
}

/** Runs the scan over files of any type and size, each read to its end. */
async function scanFiles(
  files: readonly PushScanFile[],
  settings: Settings,
  limitMs = settings.timeoutMs,
): Promise<{ kind: "scanned"; findings: PushScanFinding[] } | Failed> {
  const scan = await inScratch(settings, (scratch) =>
    scanIn(scratch, piecesOf(files), settings, limitMs),
  );
  if (scan.kind === "failed") return scan;
  // Two pieces, or a piece and its UTF-16 reading, can tell of one place.
  const findings = new Map<string, PushScanFinding>();
  for (const { at, rule, line, lastLine } of scan.found) {
    const place = `${at} ${line} ${rule}`;
    const known = findings.get(place)?.lastLine ?? 0;
    findings.set(place, {
      at,
      rule,
      line,
      lastLine: Math.max(lastLine, known),
    });
  }
  return { kind: "scanned", findings: [...findings.values()] };
}

/**
 * gitleaks reads a file 100,000 bytes at a time and misses what lies across
 * the end of a read. A piece and the prefix are less than one read, and pieces
 * overlap by more than a private key takes.
 */
const PIECE_BYTES = 64 * 1024;
const PIECE_OVERLAP_BYTES = 8 * 1024;

/** The files behind the prefix, whatever they hold, in pieces one read takes. */
async function* piecesOf(files: readonly PushScanFile[]): AsyncGenerator<Copy> {
  for (const [at, source] of files.entries()) {
    const { path } = source;
    const { pieceAt, close } = await readerOf(source);
    try {
      let utf16 = false;
      let above = 0;
      for (
        let start = 0, read = PIECE_BYTES;
        read === PIECE_BYTES;
        start += PIECE_BYTES - PIECE_OVERLAP_BYTES
      ) {
        const piece = await pieceAt(start);
        read = piece.byteLength;
        if (start === 0) utf16 = isUtf16(piece);
        const copy = (bytes: Uint8Array) => ({
          at,
          path,
          bytes: Buffer.concat([GITLEAKS_TEXT_PREFIX, bytes]),
          shift: GITLEAKS_TEXT_PREFIX_LINES - above,
          lines: above + 1 + newlines(piece),
        });
        yield copy(piece);
        // gitleaks reads single bytes: without the empty halves, what is
        // ASCII in UTF-16 is there to be matched, on the same lines.
        if (utf16) yield copy(piece.filter((byte) => byte !== 0));
        above += newlines(piece.subarray(0, PIECE_BYTES - PIECE_OVERLAP_BYTES));
      }
    } finally {
      await close();
    }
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
        source.bytes.subarray(start, start + PIECE_BYTES),
      close: async () => {},
    };
  }
  const file = await open(source.from);
  const buffer = Buffer.alloc(PIECE_BYTES);
  return {
    async pieceAt(start) {
      let read = 0;
      while (read < PIECE_BYTES) {
        const { bytesRead } = await file.read(
          buffer,
          read,
          PIECE_BYTES - read,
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

/** Our name for file `index`, relative to the tree. */
function copyName(index: number, path: string): string {
  const ending = path.match(RULE_ENDINGS)?.[0] ?? "";
  return `${index}/f${ending.startsWith(".") ? ending : ending ? `.${ending}` : ""}`;
}

async function scanOnce(
  files: readonly SecretScanFile[],
  settings: Settings,
  limitMs: number,
): Promise<SecretScanResult> {
  const rejected = rejectedPath(files);
  if (rejected !== null) return failed("input_rejected", rejected);
  const scan = await scanFiles(files, settings, limitMs);
  if (scan.kind === "failed") return scan;
  const findings = scan.findings.map(({ at, rule, line }) => ({
    rule,
    path: files[at]?.path ?? "",
    line,
  }));
  findings.sort(
    (a, b) =>
      byCodeUnit(a.path, b.path) ||
      a.line - b.line ||
      byCodeUnit(a.rule, b.rule),
  );
  return { kind: "scanned", findings };
}

/** Runs `scan` in a directory of its own, gone once it has answered. */
async function inScratch(
  settings: Settings,
  scan: (scratch: string) => Promise<Scan>,
): Promise<Scan> {
  const made = await mkdtemp(join(settings.scratchRoot, "werft-gitleaks-"));
  let result: Scan;
  try {
    // Resolved, so the paths in the report start with the tree as passed.
    result = await scan(await realpath(made));
  } catch (error) {
    result = failed("tool_failed", firstLine(String(error)));
  }
  try {
    await rm(made, { recursive: true, force: true });
  } catch (error) {
    // A copy left behind is not a verdict either.
    return failed("tool_failed", firstLine(`cleanup: ${String(error)}`));
  }
  return result;
}

async function scanIn(
  scratch: string,
  copies: AsyncIterable<Copy>,
  settings: Settings,
  limitMs: number,
): Promise<Scan> {
  const tree = join(scratch, "tree");
  await mkdir(tree, { mode: 0o700 });
  const byCopy = new Map<string, Copied>();
  for await (const { bytes, ...copied } of copies) {
    const name = copyName(byCopy.size, copied.path);
    await mkdir(join(tree, String(byCopy.size)), { mode: 0o700 });
    await writeFile(join(tree, name), bytes, { mode: 0o600, flag: "wx" });
    byCopy.set(name, copied);
  }
  const config = join(scratch, "config.toml");
  await writeFile(config, GITLEAKS_CONFIG, { mode: 0o600, flag: "wx" });
  const run = await runBounded(
    settings.executable,
    [
      "dir",
      "--config",
      config,
      // Explicit, so no .gitleaksignore but the (absent) one here applies.
      "--gitleaks-ignore-path",
      scratch,
      "--ignore-gitleaks-allow",
      "--redact",
      "--no-banner",
      "--no-color",
      // gitleaks reports a file it could not read as a warning and goes on;
      // at this level a clean scan writes nothing to stderr.
      "--log-level",
      "warn",
      // Findings exit 0 too, so any other status is the tool failing.
      "--exit-code",
      "0",
      "--report-format",
      "json",
      "--report-path",
      "-",
      tree,
    ],
    scratch,
    {
      name: "gitleaks",
      timeoutMs: Math.min(settings.timeoutMs, limitMs),
      reportLimitBytes: settings.reportLimitBytes,
    },
  );
  if (run.kind === "failed") return failed(run.reason, run.detail);
  if (run.code !== 0) {
    const status =
      run.code === null ? `signal ${run.signal}` : `exit ${run.code}`;
    return failed("tool_failed", `${status}: ${firstLine(run.stderr)}`);
  }
  if (run.stderrCut) {
    return failed("tool_failed", `stderr over ${STDERR_KEPT_BYTES} bytes`);
  }
  const warnings = run.stderr
    .split("\n")
    .filter((line) => line.trim() !== "" && !LEAKS_FOUND.test(line));
  if (warnings.length > 0) {
    return failed("tool_failed", `warning: ${firstLine(warnings.join("\n"))}`);
  }
  const found = parseReport(run.stdout, tree, byCopy);
  return found === null
    ? failed("unreadable_report")
    : { kind: "scanned", found };
}

function rejectedPath(files: readonly SecretScanFile[]): string | null {
  const seen = new Set<string>();
  for (const { path } of files) {
    const segments = path.split("/");
    if (
      path.includes("\0") ||
      segments.some((s) => s === "" || s === "." || s === "..")
    ) {
      return `path ${JSON.stringify(path)}`;
    }
    if (seen.has(path)) return `duplicate path ${JSON.stringify(path)}`;
    seen.add(path);
  }
  return null;
}

/** The report's findings under the files we were given, or null. */
function parseReport(
  stdout: Buffer,
  tree: string,
  byCopy: ReadonlyMap<string, Copied>,
): Found[] | null {
  let report: unknown;
  try {
    report = JSON.parse(stdout.toString("utf8"));
  } catch {
    return null;
  }
  if (!Array.isArray(report)) return null;
  const prefix = `${tree}/`;
  const found: Found[] = [];
  for (const entry of report) {
    const { RuleID, File, StartLine, EndLine } = (entry ?? {}) as Record<
      string,
      unknown
    >;
    const copied =
      typeof File === "string" && File.startsWith(prefix)
        ? byCopy.get(File.slice(prefix.length))
        : undefined;
    const line =
      copied !== undefined && Number.isSafeInteger(StartLine)
        ? (StartLine as number) - copied.shift
        : 0;
    if (
      typeof RuleID !== "string" ||
      copied === undefined ||
      line < 1 ||
      line > copied.lines
    ) {
      return null;
    }
    const { at, path } = copied;
    // An end not told is the file's: whatever changed below counts too.
    const lastLine = Number.isSafeInteger(EndLine)
      ? Math.max(line, (EndLine as number) - copied.shift)
      : copied.lines;
    found.push({ at, path, rule: RuleID, line, lastLine });
  }
  return found;
}

// gitleaks counts a file's lines as one more than these.
function newlines(bytes: Uint8Array): number {
  let count = 0;
  for (const byte of bytes) if (byte === 0x0a) count++;
  return count;
}

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

function failed(reason: SecretScanFailure, detail?: string): Failed {
  return detail === undefined
    ? { kind: "failed", reason }
    : { kind: "failed", reason, detail };
}

function firstLine(text: string): string {
  return (text.split("\n").find((line) => line.trim() !== "") ?? text).slice(
    0,
    300,
  );
}

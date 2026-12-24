import { createReadStream } from "node:fs";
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
 * and "MZ" are valid UTF-8. A text copy starts with a line of spaces past the
 * deepest byte filetype reads (32773, the ISO 9660 mark), so every text file
 * is read; report lines are shifted back. One line, not many: gitleaks counts
 * each, and as many empty ones took ten times as long. This moves where
 * gitleaks' first 100 kB read ends that many bytes earlier (its cut is the next
 * blank line, at most 25 kB on); against an unprefixed run of the real binary,
 * findings at byte 0 and around the cuts were the same.
 */
export const GITLEAKS_TEXT_PREFIX = Buffer.from(`${" ".repeat(32_773)}\n`);
export const GITLEAKS_TEXT_PREFIX_LINES = 1;
const strictUtf8 = new TextDecoder("utf-8", { fatal: true });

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

type Found = PushScanFinding & { readonly path: string };
type Failed = Extract<SecretScanResult, { kind: "failed" }>;
type Scan = { kind: "scanned"; found: Found[] } | Failed;

/** A copy's source, the lines put before its bytes, and its own lines. */
type Copied = {
  readonly at: number;
  readonly path: string;
  readonly shift: number;
  readonly lines: number;
};

export function gitleaksScanner(
  options: GitleaksScannerOptions = {},
): SecretScanner {
  const settings: Settings = {
    executable: options.executable ?? GITLEAKS_EXECUTABLE,
    timeoutMs: options.timeoutMs ?? GITLEAKS_TIMEOUT_MS,
    reportLimitBytes: options.reportLimitBytes ?? GITLEAKS_REPORT_LIMIT_BYTES,
    scratchRoot: options.scratchRoot ?? tmpdir(),
  };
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
 * large. Every file is read past its first bytes, text or not: a binary one
 * goes to GitHub too. The pushes themselves are few at a time.
 */
export function gitleaksPushScanner(
  options: Omit<GitleaksScannerOptions, "maxConcurrent"> = {},
): PushScanner {
  const settings: Settings = {
    executable: options.executable ?? GITLEAKS_EXECUTABLE,
    timeoutMs: options.timeoutMs ?? PUSH_SCAN_TIMEOUT_MS,
    reportLimitBytes: options.reportLimitBytes ?? PUSH_REPORT_LIMIT_BYTES,
    scratchRoot: options.scratchRoot ?? tmpdir(),
  };
  return {
    async scan(files, deadline) {
      const limitMs = deadline - Date.now();
      if (limitMs <= 0) return failed("timeout", "the push's deadline passed");
      const scan = await inScratch(settings, (scratch) =>
        scanIn(
          scratch,
          files.map(({ from, path }) => ({
            path,
            write: (to) => copyShifted(from, to),
          })),
          settings,
          limitMs,
        ),
      );
      return scan.kind === "failed"
        ? scan
        : {
            kind: "scanned",
            findings: scan.found.map(({ at, rule, line, lastLine }) => ({
              at,
              rule,
              line,
              lastLine,
            })),
          };
    },
  };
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
  const scan = await inScratch(settings, (scratch) =>
    scanIn(
      scratch,
      files.map(({ path, bytes }) => ({
        path,
        write: async (to) => {
          const text = isText(bytes);
          await writeFile(
            to,
            text ? Buffer.concat([GITLEAKS_TEXT_PREFIX, bytes]) : bytes,
            { mode: 0o600, flag: "wx" },
          );
          return {
            shift: text ? GITLEAKS_TEXT_PREFIX_LINES : 0,
            lines: 1 + newlines(bytes),
          };
        },
      })),
      settings,
      limitMs,
    ),
  );
  if (scan.kind === "failed") return scan;
  const findings = scan.found.map(({ rule, path, line }) => ({
    rule,
    path,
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
  files: ReadonlyArray<{
    path: string;
    /** Writes our copy and says how its lines stand to the file's own. */
    write(to: string): Promise<{ shift: number; lines: number }>;
  }>,
  settings: Settings,
  limitMs: number,
): Promise<Scan> {
  const tree = join(scratch, "tree");
  await mkdir(tree, { mode: 0o700 });
  const byCopy = new Map<string, Copied>();
  for (const [at, { path, write }] of files.entries()) {
    const name = copyName(at, path);
    await mkdir(join(tree, String(at)), { mode: 0o700 });
    byCopy.set(name, { at, path, ...(await write(join(tree, name))) });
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

/** Copies a file behind the prefix, whatever it holds. */
async function copyShifted(from: string, to: string) {
  const copy = await open(to, "wx", 0o600);
  let lines = 1;
  try {
    await copy.writeFile(GITLEAKS_TEXT_PREFIX);
    for await (const chunk of createReadStream(from)) {
      lines += newlines(chunk);
      await copy.writeFile(chunk);
    }
  } finally {
    await copy.close();
  }
  return { shift: GITLEAKS_TEXT_PREFIX_LINES, lines };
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

/** Rule 3's text: strict UTF-8 with no NUL. */
function isText(bytes: Uint8Array): boolean {
  if (bytes.includes(0)) return false;
  try {
    strictUtf8.decode(bytes);
    return true;
  } catch {
    return false;
  }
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

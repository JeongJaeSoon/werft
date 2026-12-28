import {
  createGate,
  type PushScanFile,
  type PushScanResult,
  type ScheduledCheck,
  type SecretScanFile,
  type SecretScanResult,
} from "@werft-ai/platform";
import { asideThread, breathe, INLINE_LIMIT_MS } from "@werft-ai/system";
import { boundedTurns } from "./bounded-process.ts";
import { failed, scanFiles } from "./secret-scan-files.ts";
import type { ScanRequest } from "./secret-scan-thread.ts";

/** For a skill and a text, which a request waits for. */
export const SECRET_SCAN_TIMEOUT_MS = 4_000;
/** For all a push adds, which may be tens of megabytes. */
const PUSH_SCAN_TIMEOUT_MS = 60_000;
/**
 * The most that is tried on the thread that serves requests. Anything larger
 * goes to a thread of its own at once.
 */
export const INLINE_SCAN_BYTES = 256 * 1024;

export type SecretScanOptions = {
  readonly timeoutMs?: number;
  readonly thread?: ScanThread;
};

export type ScanThread = {
  /** One at a time: the caller holds the others back. */
  run(
    files: readonly PushScanFile[],
    timeLimitMs: number,
  ): Promise<PushScanResult>;
};

/** A thread that scans, started now. A run it does not end is a failed scan. */
export function scanThread(
  entry: URL = new URL("./secret-scan-thread.ts", import.meta.url),
): ScanThread {
  const thread = asideThread<ScanRequest, PushScanResult>(entry);
  return {
    async run(files, timeLimitMs) {
      // Copies of their own, handed over rather than copied once more.
      const sent = files.map((file) =>
        "bytes" in file ? { ...file, bytes: new Uint8Array(file.bytes) } : file,
      );
      const said = await thread.run(
        { files: sent, timeLimitMs },
        timeLimitMs,
        sent.flatMap((file) => ("bytes" in file ? [file.bytes.buffer] : [])),
      );
      if ("answer" in said) return said.answer;
      return said.unanswered === "timeout"
        ? failed("timeout", `over ${timeLimitMs}ms`)
        : failed("tool_failed", "thread error");
    },
  };
}

// One for what requests wait on and one for pushes, so a large push holds up
// no skill. Each starts when the server is wired, ahead of its first scan.
let requests: ScanThread | undefined;
let pushes: ScanThread | undefined;
const requestThread = (): ScanThread => {
  requests ??= scanThread();
  return requests;
};
const pushThread = (): ScanThread => {
  pushes ??= scanThread();
  return pushes;
};

const isSmall = (files: readonly PushScanFile[]): boolean => {
  let bytes = 0;
  for (const file of files) {
    if (!("bytes" in file)) return false;
    bytes += file.bytes.byteLength;
  }
  return bytes <= INLINE_SCAN_BYTES;
};

// The scans beside requests, one after the other: those that arrive together
// let the requests in between.
let beside: Promise<unknown> = Promise.resolve();

/**
 * Scans a small input at once. One that takes longer than a request may hold
 * its thread, and any other, goes to `thread` in its turn.
 */
function requestScan({
  timeoutMs = SECRET_SCAN_TIMEOUT_MS,
  thread = requestThread(),
}: SecretScanOptions) {
  const inTurn = boundedTurns(1);
  return async (
    files: readonly PushScanFile[],
    scheduled?: Parameters<typeof inTurn>[0],
  ): Promise<PushScanResult> => {
    if (isSmall(files)) {
      const direct = beside
        .then(breathe)
        .then(() => scanFiles(files, INLINE_LIMIT_MS));
      beside = direct.catch(() => undefined);
      const result = await direct;
      if (result.kind === "scanned" || result.reason !== "timeout") {
        return result;
      }
    }
    return inTurn<PushScanResult>(
      scheduled,
      () => failed("timeout", "the deadline passed while the scan waited"),
      (limitMs) => thread.run(files, Math.min(timeoutMs, limitMs)),
    );
  };
}

/** A scan by Werft's rules only; `secret-scan-company.ts` adds a workspace's. */
export type WerftScanner = {
  scan(files: readonly PushScanFile[]): Promise<PushScanResult>;
};

export function skillSecretScanner(options: SecretScanOptions = {}): {
  scan(
    files: readonly SecretScanFile[],
    scheduled?: ScheduledCheck,
  ): Promise<SecretScanResult>;
} {
  const scan = requestScan(options);
  return {
    async scan(files, scheduled): Promise<SecretScanResult> {
      const rejected = rejectedPath(files);
      if (rejected !== null) return failed("input_rejected", rejected);
      const result = await scan(files, scheduled);
      if (result.kind === "failed") return result;
      const findings = result.findings.map(({ at, rule, line }) => ({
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
    },
  };
}

/** For a text for GitHub, which a tool call waits for. */
export function textSecretScanner(
  options: SecretScanOptions = {},
): WerftScanner {
  const scan = requestScan(options);
  return { scan: (files) => scan(files) };
}

/** For what a push adds, whose files are on disk and may be large. */
export function pushSecretScanner({
  timeoutMs = PUSH_SCAN_TIMEOUT_MS,
  thread = pushThread(),
}: SecretScanOptions = {}): WerftScanner {
  const inTurn = createGate(1);
  return { scan: (files) => inTurn(() => thread.run(files, timeoutMs)) };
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

function byCodeUnit(a: string, b: string): number {
  return a < b ? -1 : a > b ? 1 : 0;
}

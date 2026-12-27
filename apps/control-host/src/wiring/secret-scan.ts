import { Worker } from "node:worker_threads";
import {
  createGate,
  type PushScanFile,
  type PushScanner,
  type PushScanResult,
  type SecretScanFile,
  type SecretScanner,
  type SecretScanResult,
} from "@werft-ai/platform";
import { boundedTurns } from "./bounded-process.ts";
import { failed, scanFiles } from "./secret-scan-files.ts";
import type { ScanRequest } from "./secret-scan-thread.ts";

/** For a skill and a text, which a request waits for. */
export const SECRET_SCAN_TIMEOUT_MS = 4_000;
/** For all a push adds, which may be tens of megabytes. */
const PUSH_SCAN_TIMEOUT_MS = 60_000;
/**
 * The most that is searched on the thread that serves requests, some 30 ms of
 * it. Anything larger goes to a thread of its own.
 */
export const INLINE_SCAN_BYTES = 256 * 1024;
/** How long past its limit a scan may take to say so before its thread goes. */
const STOP_GRACE_MS = 500;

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

/**
 * A thread that scans, started now. One that runs past its limit or breaks is
 * dropped, the scan failed, and another started.
 */
export function scanThread(
  entry: URL = new URL("./secret-scan-thread.ts", import.meta.url),
): ScanThread {
  // None of this process's environment: what is read there is not trusted.
  const start = () => {
    const worker = new Worker(entry, { env: {} });
    worker.unref();
    // An idle thread that breaks fails no scan; the next one finds it gone.
    const gone = () => {
      if (idle === worker) idle = undefined;
    };
    worker.on("error", gone);
    worker.on("exit", gone);
    return worker;
  };
  let idle: Worker | undefined = start();
  return {
    run(files, timeLimitMs) {
      return new Promise((resolve) => {
        const worker = idle ?? start();
        idle = undefined;
        worker.ref();
        const end = (result: PushScanResult, next: () => Worker) => {
          clearTimeout(timer);
          worker.off("error", broke);
          worker.off("exit", broke);
          worker.off("message", answered);
          idle = next();
          resolve(result);
        };
        const stop = (result: PushScanResult) => {
          void worker.terminate().catch(() => undefined);
          end(result, start);
        };
        const broke = () => stop(failed("tool_failed", "thread error"));
        const answered = (result: PushScanResult) => {
          worker.unref();
          end(result, () => worker);
        };
        const timer = setTimeout(
          () => stop(failed("timeout", `over ${timeLimitMs}ms`)),
          timeLimitMs + STOP_GRACE_MS,
        );
        worker.on("error", broke);
        worker.on("exit", broke);
        worker.on("message", answered);
        // Copies of their own, handed over rather than copied once more.
        const sent = files.map((file) =>
          "bytes" in file
            ? { ...file, bytes: new Uint8Array(file.bytes) }
            : file,
        );
        worker.postMessage(
          { files: sent, timeLimitMs } satisfies ScanRequest,
          sent.flatMap((file) => ("bytes" in file ? [file.bytes.buffer] : [])),
        );
      });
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

/** Scans a small input at once, any other on `thread` in its turn. */
function requestScan({
  timeoutMs = SECRET_SCAN_TIMEOUT_MS,
  thread = requestThread(),
}: SecretScanOptions) {
  const inTurn = boundedTurns(1);
  return (
    files: readonly PushScanFile[],
    scheduled?: Parameters<typeof inTurn>[0],
  ): Promise<PushScanResult> =>
    isSmall(files)
      ? scanFiles(files, timeoutMs)
      : inTurn<PushScanResult>(
          scheduled,
          () => failed("timeout", "the deadline passed while the scan waited"),
          (limitMs) => thread.run(files, Math.min(timeoutMs, limitMs)),
        );
}

/** The scan of a skill's files. */
export function skillSecretScanner(
  options: SecretScanOptions = {},
): SecretScanner {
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

/** The same scan over a text for GitHub, which a tool call waits for. */
export function textSecretScanner(
  options: SecretScanOptions = {},
): PushScanner {
  const scan = requestScan(options);
  return { scan: (files) => scan(files) };
}

/** The same over what a push adds, whose files are on disk and may be large. */
export function pushSecretScanner({
  timeoutMs = PUSH_SCAN_TIMEOUT_MS,
  thread = pushThread(),
}: SecretScanOptions = {}): PushScanner {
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

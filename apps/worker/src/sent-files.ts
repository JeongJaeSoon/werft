import { createHash } from "node:crypto";
import { basename } from "node:path";
import type { SentFileFound, WorkerScope } from "@werft-ai/contracts";
import {
  type CheckpointObjectStore,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { SecretScrubber } from "@werft-ai/system";
import { type PdfText, scanFile } from "./file-scan.ts";

/** What checking one turn's files may take in all; the rest are unchecked. */
const CHECK_MS = 120_000;
const PDF_TEXT_MAX_BYTES = 32 * 1024 * 1024;
const TRIES = 3;

/** The platform's tool that picks files, as the engine names it. */
const SEND_FILES_TOOL = "mcp__werft__send_files";

/**
 * Why a call that picks files is refused before the server hears of it, or
 * null. A picked path is shown on the session's page, so one with a secret
 * value in it is kept nowhere.
 */
export function pathRefusal(
  tool: string,
  input: Record<string, unknown>,
  scrubber: Pick<SecretScrubber, "refuses"> | undefined,
): string | null {
  if (tool !== SEND_FILES_TOOL || scrubber === undefined) return null;
  const paths = Array.isArray(input.paths) ? input.paths : [];
  const held = (path: unknown) => {
    if (typeof path !== "string") return false;
    try {
      return scrubber.refuses(path);
    } catch {
      // Not checked is not clean.
      return true;
    }
  };
  return paths.some(held)
    ? "Refused: the path of one of these files has what looks like a secret in it, and such a file is not posted. None of them was taken. Say in your answer that a file stays in the session, without its name."
    : null;
}

/**
 * Runs one of poppler's tools on a PDF someone else may have made: with none
 * of this process's environment, under a limit of memory and time, and
 * nothing of it on disk. Null unless it ended well within them.
 */
async function poppler(
  command: readonly string[],
  bytes: Uint8Array,
  bounds: { maxBytes: number; deadline: number },
): Promise<string | null> {
  const timeout = Math.floor(
    Math.min(bounds.deadline - performance.now(), 30_000),
  );
  if (timeout <= 0) return null;
  const limited =
    process.platform === "linux"
      ? ["/usr/bin/prlimit", `--as=${1024 ** 3}`, "--core=0", "--", ...command]
      : [...command];
  try {
    const child = Bun.spawn(limited, {
      env: { PATH: "/usr/local/bin:/usr/bin:/bin", LC_ALL: "C" },
      stdin: bytes,
      stdout: "pipe",
      stderr: "ignore",
      timeout,
      killSignal: "SIGKILL",
      maxBuffer: Math.min(bounds.maxBytes, PDF_TEXT_MAX_BYTES),
    });
    const [out, code] = await Promise.all([
      new Response(child.stdout).text(),
      child.exited,
    ]);
    return code === 0 && child.signalCode === null ? out : null;
  } catch {
    return null;
  }
}

/** A PDF's text. One that carries other files has more than is read here. */
export const pdfText: PdfText = async (bytes, bounds) => {
  const files = await poppler(["pdfdetach", "-list", "fd://0"], bytes, bounds);
  return files?.startsWith("0 ")
    ? poppler(["pdftotext", "-enc", "UTF-8", "-", "-"], bytes, bounds)
    : null;
};

/**
 * Checks the files a turn's agent picked to send, once the turn is finalized,
 * and tells the server what it made of each. What is checked is the object the
 * server will send, not the workspace, which a tool may still write to. The
 * server is told of no value, only that one was found.
 */
export function sentFileCheck(options: {
  gateway: Pick<WorkerGatewayClient, "sentFiles">;
  objects: Pick<CheckpointObjectStore, "get">;
  warn: (message: string, fields: Record<string, unknown>) => void;
  pdfText?: PdfText;
  checkMs?: number;
}) {
  // A server from before the route has no such file, now or later.
  let known = options.gateway.sentFiles !== undefined;
  const ask = async (
    request: WorkerScope & { found?: { id: string; found: SentFileFound }[] },
  ) => {
    for (let left = TRIES - 1; ; left -= 1) {
      try {
        return (await options.gateway.sentFiles?.(request))?.files ?? [];
      } catch (error) {
        if (error instanceof WorkerGatewayRequestError && !error.retryable) {
          if (error.status === 404) known = false;
          throw error;
        }
        if (left <= 0) throw error;
      }
    }
  };
  return async (
    scope: WorkerScope,
    scrubber: Pick<SecretScrubber, "refuses">,
    cancelled: () => boolean,
  ): Promise<void> => {
    if (!known) return;
    try {
      const deadline = performance.now() + (options.checkMs ?? CHECK_MS);
      const found: { id: string; found: SentFileFound }[] = [];
      for (const { id, path, key, sha256 } of await ask(scope)) {
        const bytes = await options.objects.get(key).catch(() => undefined);
        found.push({
          id,
          found:
            bytes === undefined ||
            createHash("sha256").update(bytes).digest("hex") !== sha256
              ? "unchecked"
              : await scanFile(
                  { name: basename(path), bytes },
                  {
                    finds: (text, name) => scrubber.refuses(text, name),
                    pdfText: options.pdfText ?? pdfText,
                    deadline,
                    cancelled,
                  },
                ),
        });
      }
      if (found.length > 0) await ask({ ...scope, found });
    } catch (error) {
      options.warn("worker.sent_files.not_checked", {
        error_name: error instanceof Error ? error.name : "UnknownError",
      });
    }
  };
}

import { createHash } from "node:crypto";
import { basename } from "node:path";
import type {
  SentFilesRequest,
  SentFilesResponse,
  WorkerScope,
} from "@werft-ai/contracts";
import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";
import {
  type CheckpointObjectStore,
  type WorkerGatewayClient,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import type { SecretScrubber } from "@werft-ai/system";
import { type PdfText, scanFile, uncheckedWhy } from "./file-scan.ts";
import type { indexOutputs, OutputIndex } from "./workspace-outputs.ts";

/** What checking one turn's files may take in all; the rest are unchecked. */
const CHECK_MS = 120_000;
/** The same for the look at a pick, which the agent's turn waits for. */
const LOOK_MS = 10_000;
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
    ? agentErrorJson(agentError("FILE_NAME_SECRET"))
    : null;
}

const sha256Of = (bytes: Uint8Array) =>
  createHash("sha256").update(bytes).digest("hex");

/** Reads the session's `out/` by the rules a checkpoint reads it by. */
export type ReadOutputs = (
  input: Required<Pick<Parameters<typeof indexOutputs>[0], "only" | "store">>,
) => Promise<OutputIndex>;

const HELD_NOW = {
  secret:
    "its name or contents have what looks like a secret value; write one that is only an example like <your-token>",
  unchecked: "it could not be fully checked for secret values",
  locked: "it has a password, so it could not be checked for secret values",
  too_large_to_check:
    "it is too large to be fully checked for secret values; a smaller one may go",
  form: "it is broken or of a form that cannot be checked for secret values",
  too_large:
    "it is past the size the session keeps, so nobody can get it from the session either: make it smaller or split it",
  missing: "there is no such file, or it was still being written",
};

/**
 * A look at the files a call just picked, so that the agent hears before it
 * answers which of them will not be posted. Nothing is decided here: the check
 * after the turn is, and a look that came to nothing says nothing.
 */
export async function lookAtPicked(
  tool: string,
  input: Record<string, unknown>,
  by: {
    outputs: ReadOutputs;
    scrubber: Pick<SecretScrubber, "refuses"> | undefined;
    pdfText?: PdfText;
    lookMs?: number;
  },
): Promise<string | undefined> {
  const { scrubber } = by;
  if (tool !== SEND_FILES_TOOL || scrubber === undefined) return undefined;
  const only = new Set((input.paths as string[] | undefined) ?? []);
  const deadline = performance.now() + (by.lookMs ?? LOOK_MS);
  const held = new Map<string, keyof typeof HELD_NOW>();
  const { outputs, refused } = await by.outputs({
    only,
    store: async ({ bytes, path }) => {
      let undecided = false;
      let why: ReturnType<typeof uncheckedWhy> = null;
      const found = await scanFile(
        { name: basename(path), bytes },
        {
          finds: (text, name) => scrubber.refuses(text, name),
          pdfText: by.pdfText ?? pdfText,
          deadline,
          uncheckedFor: (code) => {
            undecided = performance.now() > deadline;
            why = uncheckedWhy(code);
          },
        },
      );
      if (found !== "clear" && !undecided) {
        held.set(
          path,
          why === "too_large" ? "too_large_to_check" : (why ?? found),
        );
      }
      return { path, bytes: bytes.byteLength, key: path, sha256: "" };
    },
  });
  if (refused !== undefined) return undefined;
  const there = new Map(outputs.map((output) => [output.path, output]));
  for (const path of only) {
    const output = there.get(path);
    if (output === undefined) held.set(path, "missing");
    else if ("omitted" in output) held.set(path, "too_large");
  }
  if (held.size === 0) return undefined;
  const kept = [...held.values()].some(
    (why) => why !== "too_large" && why !== "missing",
  );
  return [
    "Werft looked at the files now. As they are, these do not go with your answer:",
    ...[...held].map(
      ([path, why]) => `- ${JSON.stringify(path)}: ${HELD_NOW[why]}`,
    ),
    "Werft looks again when the turn ends, so one you mend under the same path by then can still go. Name each that stays as it is in your answer, say that it is not attached and why, and give no path in the workspace as the place to get it: no person can open that.",
    ...(kept
      ? [
          "One held back for a secret value or because it could not be checked can still be downloaded from the session's page in the Werft console.",
        ]
      : []),
  ].join("\n");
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
 * server will send, not the workspace, which a tool may still write to; those
 * no checkpoint holds are read from there once, and stored first. The server is
 * told of no value, only that one was found.
 */
export function sentFileCheck(options: {
  gateway: Pick<WorkerGatewayClient, "sentFiles">;
  objects: Pick<CheckpointObjectStore, "get" | "putImmutable">;
  outputs: ReadOutputs;
  warn: (message: string, fields: Record<string, unknown>) => void;
  pdfText?: PdfText;
  checkMs?: number;
}) {
  // A server from before the route has no such file, now or later.
  let known = options.gateway.sentFiles !== undefined;
  const ask = async (request: SentFilesRequest): Promise<SentFilesResponse> => {
    for (let left = TRIES - 1; ; left -= 1) {
      try {
        return (await options.gateway.sentFiles?.(request)) ?? { files: [] };
      } catch (error) {
        if (error instanceof WorkerGatewayRequestError && !error.retryable) {
          if (error.status === 404) known = false;
          throw error;
        }
        if (left <= 0) throw error;
      }
    }
  };
  const save = async (
    unsaved: NonNullable<SentFilesResponse["unsaved"]>,
  ): Promise<NonNullable<SentFilesRequest["saved"]>> => {
    const keys = new Map(unsaved.map(({ path, key }) => [path, key]));
    const { outputs, refused } = await options.outputs({
      only: new Set(keys.keys()),
      store: async ({ bytes, path }) => {
        const key = keys.get(path) as string;
        const put = await options.objects.putImmutable(key, bytes);
        if (put.outcome === "conflict") throw new Error("Stored before");
        return {
          path,
          key,
          bytes: bytes.byteLength,
          sha256: sha256Of(bytes),
        };
      },
    });
    if (refused !== undefined) throw new Error(refused);
    const there = new Map(outputs.map((output) => [output.path, output]));
    return unsaved.map(({ id, path }) => {
      const output = there.get(path);
      if (output === undefined) return { id, left_out: "missing" };
      return "omitted" in output
        ? { id, left_out: "too_large" }
        : { id, sha256: output.sha256 };
    });
  };
  return async (
    scope: WorkerScope,
    scrubber: Pick<SecretScrubber, "refuses">,
    cancelled: () => boolean,
  ): Promise<void> => {
    if (!known) return;
    try {
      const deadline = performance.now() + (options.checkMs ?? CHECK_MS);
      const found: NonNullable<SentFilesRequest["found"]> = [];
      let { files, unsaved = [], takes_why } = await ask(scope);
      if (unsaved.length > 0) {
        ({ files } = await ask({ ...scope, saved: await save(unsaved) }));
      }
      for (const { id, path, key, sha256 } of files) {
        const from = performance.now();
        const bytes = await options.objects.get(key).catch(() => undefined);
        // No name and nothing of the contents: what it is called is the
        // session's own.
        let told: ReturnType<typeof uncheckedWhy> = null;
        const uncheckedFor = (why: string) => {
          told = uncheckedWhy(why);
          options.warn("worker.sent_files.unchecked", {
            file_id: id,
            why,
            bytes: bytes?.byteLength,
            took_ms: Math.round(performance.now() - from),
          });
        };
        if (bytes === undefined || sha256Of(bytes) !== sha256) {
          uncheckedFor("not_as_stored");
          found.push({ id, found: "unchecked" });
          continue;
        }
        const one = await scanFile(
          { name: basename(path), bytes },
          {
            finds: (text, name) => scrubber.refuses(text, name),
            pdfText: options.pdfText ?? pdfText,
            deadline,
            cancelled,
            uncheckedFor,
          },
        );
        found.push({
          id,
          found: one,
          ...(takes_why && told !== null && { why: told }),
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

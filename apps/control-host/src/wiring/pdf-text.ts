import { fileURLToPath } from "node:url";
import { createGate } from "@werft-ai/platform";
import type { PdfText } from "@werft-ai/system";
import { runBounded } from "./bounded-process.ts";

/** Far past what a long report takes. */
const READ_MS = 20_000;
/** A PDF's text is a small part of it; one with more is not read whole. */
const TEXT_MAX_BYTES = 32 * 1024 * 1024;
/**
 * Of the reader's own data. Its address space is no measure: the runtime
 * reserves far more of it than it uses.
 */
const MEMORY_BYTES = 512 * 1024 * 1024;

const reader = [
  process.execPath,
  "--no-env-file",
  fileURLToPath(new URL("./pdf-text-main.ts", import.meta.url)),
];
const command =
  process.platform === "linux"
    ? [
        "/usr/bin/prlimit",
        `--data=${MEMORY_BYTES}`,
        "--core=0",
        "--",
        ...reader,
      ]
    : reader;

const oneAtATime = createGate(1);

/**
 * A PDF's text, read in a process that has none of this one's environment and
 * is ended past its time or memory. Null for one it could not read whole.
 */
export const pdfText: PdfText = (bytes, { maxBytes, deadline }) =>
  oneAtATime(async () => {
    const timeoutMs = Math.min(deadline - performance.now(), READ_MS);
    if (timeoutMs <= 0) return null;
    const [executable = "", ...args] = command;
    const run = await runBounded(executable, args, "/", {
      name: "PDF reader",
      timeoutMs,
      reportLimitBytes: Math.min(maxBytes, TEXT_MAX_BYTES),
      stdin: bytes,
    });
    return run.kind === "exited" && run.code === 0
      ? run.stdout.toString("utf8")
      : null;
  });

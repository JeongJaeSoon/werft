import {
  type AsideThread,
  AsideThreadError,
  asideThread,
} from "./aside-thread.ts";
import { maskSecretShapes } from "./redaction.ts";
import { inOneLimit, SecretFilterError } from "./secret-filter.ts";
import type { MaskAnswer, MaskRequest } from "./secret-mask-thread.ts";

/** The most characters that are tried on the thread that serves requests. */
const INLINE_LENGTH = 256 * 1024;
const LIMIT_MS = 4_000;

let thread: AsideThread<MaskRequest, MaskAnswer> | undefined;
let turn: Promise<unknown> = Promise.resolve();

/**
 * `texts` through `maskSecretShapes`, for texts that may be large. What takes
 * longer than a request may hold its thread goes to a thread of its own, so a
 * file is not refused for being slow to read.
 *
 * Throws `SecretFilterError` when one of them could not be checked.
 */
export async function maskSecretShapesAside(
  texts: readonly string[],
): Promise<string[]> {
  if (texts.reduce((sum, { length }) => sum + length, 0) <= INLINE_LENGTH) {
    try {
      return inOneLimit(() => texts.map(maskSecretShapes));
    } catch (error) {
      const slow =
        error instanceof SecretFilterError && error.code === "TIME_LIMIT";
      if (!slow) throw error;
    }
  }
  const answer = turn.then(() => {
    thread ??= asideThread(new URL("./secret-mask-thread.ts", import.meta.url));
    return thread.run({ texts, limitMs: LIMIT_MS }, LIMIT_MS);
  });
  turn = answer.catch(() => undefined);
  const said = await answer.catch((error) => {
    if (!(error instanceof AsideThreadError)) throw error;
    return {
      failed: error.reason === "timeout" ? "TIME_LIMIT" : "CRASH",
    } as const;
  });
  if ("masked" in said) return said.masked;
  throw new SecretFilterError(said.failed, "the thread could not check a text");
}

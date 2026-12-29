import { MEDIA_START_BYTES } from "@werft-ai/system";
import { SessionServiceError } from "../access-control/index.ts";
import type { CompanyFileCheck, CompanyFileFound } from "../secrets/index.ts";

const ASK_AGAIN =
  "Ask the agent to split it, or to make it again as text, such as CSV";

function heldBack(file: Exclude<CompanyFileFound, { found: "clear" }>) {
  const said = {
    secret: () =>
      `This file has a value that a masking rule of the workspace keeps from going out: ${"rules" in file ? file.rules.join(", ") : ""}`,
    too_large: () =>
      `This file is too large to be checked by the workspace's masking rules. ${ASK_AGAIN}`,
    unchecked: () =>
      `This file is of a form that the workspace's masking rules cannot check. ${ASK_AGAIN}`,
  }[file.found]();
  return new SessionServiceError("FORBIDDEN", said, undefined, {
    reason_code: `file_${file.found}`,
    ...("rules" in file && { rules: [...file.rules] }),
  });
}

/**
 * The bytes of a session's file, once its workspace's rules let it out: those
 * that were checked, and the rest of a file that is told by its start.
 */
export async function checkedBody(
  check: CompanyFileCheck | undefined,
  file: {
    sessionId: string;
    path: string;
    bytes: number;
    body: AsyncIterable<Uint8Array>;
  },
): Promise<AsyncIterable<Uint8Array>> {
  if (check === undefined) return file.body;
  const chunks = file.body[Symbol.asyncIterator]();
  const read: Uint8Array[] = [];
  let length = 0;
  let ended = false;
  const readTo = async (enough: number) => {
    while (!ended && length < enough) {
      const next = await chunks.next();
      if (next.done) ended = true;
      else {
        // The store's chunks hold only until the next.
        read.push(next.value.slice());
        length += next.value.byteLength;
      }
    }
    const whole = Buffer.concat(read);
    read.splice(0, read.length, whole);
    return whole;
  };
  try {
    const found = await check({
      sessionId: file.sessionId,
      path: file.path,
      size: file.bytes,
      start: () => readTo(MEDIA_START_BYTES),
      bytes: () => readTo(Number.POSITIVE_INFINITY),
    });
    if (found.found !== "clear") throw heldBack(found);
  } catch (error) {
    await chunks.return?.();
    throw error;
  }
  return (async function* () {
    try {
      yield* read;
      while (!ended) {
        const next = await chunks.next();
        if (next.done) return;
        yield next.value;
      }
    } finally {
      await chunks.return?.();
    }
  })();
}

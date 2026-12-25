import type { PushCommand } from "../ports/session-pushes.ts";

/**
 * The server half of git's receive-pack over smart HTTP, as far as a push
 * that is checked before it goes on needs it: what a client is shown, the
 * commands and pack it sends, and what became of each ref.
 */

const NO_COMMIT = "0".repeat(40);
const FLUSH = "0000";
// `atomic` and `push-options` are left out: neither would be kept. Without a
// side band the report is the whole answer, and a thin pack could not be read
// before the remote's objects are fetched. git itself refuses a command whose
// object format is not the one named.
const CAPABILITIES =
  "report-status delete-refs ofs-delta no-thin object-format=sha1";
/** A reason is one line of a client's output; the longest names twenty files. */
const MAX_REASON_CHARS = 10_000;
/** Held in memory: some eighty thousand refs. The pack behind them is not. */
const MAX_COMMANDS_BYTES = 8 * 1024 * 1024;

const COMMAND = /^([0-9a-f]{40}) ([0-9a-f]{40}) ([^\0\n]+)/;

function line(text: string): string {
  const length = Buffer.byteLength(text) + 4;
  return `${length.toString(16).padStart(4, "0")}${text}`;
}

/** The answer to `GET info/refs?service=git-receive-pack`. */
export function pushAdvertisement(
  refs: ReadonlyArray<readonly [string, string]>,
): string {
  const shown: ReadonlyArray<readonly [string, string]> =
    refs.length === 0 ? [["capabilities^{}", NO_COMMIT]] : refs;
  const lines = shown.map(([ref, commit], at) =>
    line(`${commit} ${ref}${at === 0 ? `\0${CAPABILITIES}` : ""}\n`),
  );
  return `${line("# service=git-receive-pack\n")}${FLUSH}${lines.join("")}${FLUSH}`;
}

/** In place of the refs, what git prints as `fatal: remote error: <reason>`. */
export function pushRefusedAtOnce(reason: string): string {
  return line(`ERR ${oneLine(reason)}\n`);
}

/**
 * What a client asks for, held to its end, and the pack behind it, still to be
 * read. `commands` is null for a body that is no push, and empty for the
 * request git sends ahead of a large one.
 */
export async function readPush(body: AsyncIterable<Uint8Array>): Promise<{
  commands: PushCommand[] | null;
  pack: AsyncIterable<Uint8Array>;
}> {
  const chunks = body[Symbol.asyncIterator]();
  let held: Buffer = Buffer.alloc(0);
  let budget = MAX_COMMANDS_BYTES;

  /** The next `count` bytes, null when the body ends ahead of them. */
  async function take(count: number): Promise<Buffer | null> {
    const parts = [held];
    let size = held.byteLength;
    while (size < count) {
      const { done, value } = await chunks.next();
      if (done) break;
      parts.push(Buffer.from(value.buffer, value.byteOffset, value.byteLength));
      size += value.byteLength;
    }
    if (parts.length > 1) held = Buffer.concat(parts);
    if (size < count) return null;
    const taken = held.subarray(0, count);
    held = held.subarray(count);
    budget -= count;
    return taken;
  }

  async function readCommands(): Promise<PushCommand[] | null> {
    const commands: PushCommand[] = [];
    while (budget > 0) {
      const head = (await take(4))?.toString("latin1") ?? "";
      if (head === FLUSH) return commands;
      const length = /^[0-9a-f]{4}$/.test(head) ? Number.parseInt(head, 16) : 0;
      if (length <= 4) return null;
      const text = (await take(length - 4))?.toString("utf8") ?? "";
      // A shallow clone's edge. What is missing past it is asked of the remote.
      if (text.startsWith("shallow ")) continue;
      const [, from, to, ref] = COMMAND.exec(text) ?? [];
      if (from === undefined || to === undefined || ref === undefined) {
        return null;
      }
      commands.push({ ref, previous: objectOf(from), commit: objectOf(to) });
    }
    return null;
  }

  async function* rest() {
    yield held;
    for (;;) {
      const { done, value } = await chunks.next();
      if (done) return;
      yield value;
    }
  }

  return { commands: await readCommands(), pack: rest() };
}

const objectOf = (id: string) => (id === NO_COMMIT ? null : id);

/** Each ref's end: `reason` null is pushed. */
export function pushReport(
  refs: ReadonlyArray<{ ref: string; reason: string | null }>,
): string {
  return [
    line("unpack ok\n"),
    ...refs.map(({ ref, reason }) =>
      line(reason === null ? `ok ${ref}\n` : `ng ${ref} ${oneLine(reason)}\n`),
    ),
    FLUSH,
  ].join("");
}

function oneLine(reason: string): string {
  return reason.replace(/\s+/g, " ").slice(0, MAX_REASON_CHARS);
}

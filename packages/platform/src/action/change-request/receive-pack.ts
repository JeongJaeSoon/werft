/**
 * The server half of git's receive-pack over smart HTTP, as far as a push
 * that is checked before it goes on needs it: what a client is shown, the
 * commands and pack it sends, and what became of each ref.
 */

const NO_COMMIT = "0".repeat(40);
const FLUSH = "0000";
// `atomic` and `push-options` are left out: neither would be kept. Without a
// side band the report is the whole answer, and a thin pack could not be read
// before the remote's objects are fetched.
const CAPABILITIES =
  "report-status delete-refs ofs-delta no-thin object-format=sha1";
/** A reason is one line of a client's output; the longest names twenty files. */
const MAX_REASON_CHARS = 10_000;

const COMMAND = /^([0-9a-f]{40}) ([0-9a-f]{40}) ([^\0\n]+)/;

export type PushCommand = {
  ref: string;
  /** Null when the client asks for the ref to be deleted. */
  commit: string | null;
};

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
 * What a client asked for and the pack behind it, null for a body that is
 * neither. No command at all is the empty request git sends ahead of a large
 * push. The reading stops at the first command past `most`.
 */
export function readPush(
  body: Uint8Array,
  most: number,
): { commands: PushCommand[]; pack: Uint8Array } | "too_many" | null {
  const bytes = Buffer.from(body.buffer, body.byteOffset, body.byteLength);
  const commands: PushCommand[] = [];
  for (let at = 0; ; ) {
    const head = bytes.toString("latin1", at, at + 4);
    if (head === FLUSH) return { commands, pack: body.subarray(at + 4) };
    const length = /^[0-9a-f]{4}$/.test(head) ? Number.parseInt(head, 16) : 0;
    if (length <= 4 || at + length > bytes.length) return null;
    const text = bytes.toString("utf8", at + 4, at + length);
    at += length;
    // A shallow clone's edge. What is missing past it is asked of the remote.
    if (text.startsWith("shallow ")) continue;
    const [, , to, ref] = COMMAND.exec(text) ?? [];
    if (to === undefined || ref === undefined) return null;
    if (commands.length === most) return "too_many";
    commands.push({ ref, commit: to === NO_COMMIT ? null : to });
  }
}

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

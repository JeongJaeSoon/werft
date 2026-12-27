import {
  CONVERSATION_READ_TOOL_RESULT_MAX_BYTES,
  type ConversationTurnRequesterKind,
  type SlackChannelSharing,
} from "@werft-ai/contracts";
import type { ConversationRepositoryReadRefusal } from "@werft-ai/contracts/repository-reads";
import {
  inOneLimit,
  PRIVATE_KEY_BEGIN,
  PRIVATE_KEY_END,
} from "@werft-ai/system";
import { MASKED, maskSecrets } from "../text-checks.ts";
import { READ_TOOL_DATA_NOTE } from "./conversation-read-tools.ts";

// The pure rules of an agent's repository reads: where a turn may read at
// all, which paths are never read, and how a file or a log is cut into
// results the size of every other read tool's.

/** What a channel shows of a private repository read on the agent's own. */
export type PrivateRepositoryInChannel = "read" | "refused";

/**
 * Whether an agent's own turn in a channel of this organization reads a
 * private repository. It does: the agent holds the access, as it would for
 * work a person asked of it, and the channel is one it is bound to.
 */
export const PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL: PrivateRepositoryInChannel =
  "read";

export type RepositoryVisibility = "public" | "private";

export type RepositoryReadAudience =
  | { outcome: "read" }
  | { outcome: "refused"; reason: ConversationRepositoryReadRefusal };

/**
 * Whether a turn may read a repository where it is. The agent's own turns in
 * a channel only, as no one asked them: a person's turn, a routine's or a
 * DM's never. A channel another organization shares, or one Slack would not
 * say of, is never read for. A repository known to be private is read as the
 * cell says; one whose visibility is not known is never read.
 */
export function repositoryReadAudience(input: {
  requesterKind: ConversationTurnRequesterKind;
  place: "channel" | "dm";
  sharing: SlackChannelSharing | null;
  visibility: RepositoryVisibility | null;
  privateInInternalChannel?: PrivateRepositoryInChannel | undefined;
}): RepositoryReadAudience {
  const refused = (reason: ConversationRepositoryReadRefusal) =>
    ({ outcome: "refused", reason }) as const;
  if (input.requesterKind !== "agent") return refused("tool_not_allowed");
  if (input.place !== "channel") return refused("tool_not_allowed");
  if (input.sharing === "external") return refused("external_shared_channel");
  if (input.sharing === null) return refused("audience_unconfirmed");
  if (input.visibility === "public") return { outcome: "read" };
  const cell =
    input.privateInInternalChannel ?? PRIVATE_REPOSITORY_IN_INTERNAL_CHANNEL;
  if (input.visibility === "private" && cell === "read") {
    return { outcome: "read" };
  }
  return refused("private_repository");
}

/**
 * Paths never read, whatever the repository or turn: env files, keys,
 * certificates and the stores tools keep credentials in. Matched on the
 * lowercased file name, or on folders anywhere in the path. A name is still
 * listed in a tree or a pull request's files; only its content is not read.
 */
export const REPOSITORY_READ_BLOCKED_PATHS = {
  names: [
    ".env",
    ".netrc",
    ".npmrc",
    ".pypirc",
    ".pgpass",
    ".yarnrc.yml",
    ".git-credentials",
    ".htpasswd",
    ".dockercfg",
    ".terraformrc",
    "terraform.rc",
    ".boto",
    ".s3cfg",
    "credentials",
    "credentials.json",
    "kubeconfig",
    "id_rsa",
    "id_dsa",
    "id_ecdsa",
    "id_ed25519",
    ".envrc",
    ".dev.vars",
    "secrets.yml",
    "secrets.yaml",
    "secrets.json",
    "secrets.toml",
    ".vault-token",
    "credentials.toml",
    "credentials.tfrc.json",
    "auth.json",
    ".my.cnf",
    ".mylogin.cnf",
    "_netrc",
    "id_ecdsa_sk",
    "id_ed25519_sk",
    "identity",
    "application_default_credentials.json",
    "kubeconfig.yaml",
  ],
  // Example env files too: they often hold real values.
  namePrefixes: [".env."],
  // A name that starts with the one and ends with the other.
  namePrefixSuffixes: [["gha-creds-", ".json"]],
  nameSuffixes: [
    ".env",
    ".ppk",
    ".kubeconfig",
    ".pem",
    ".key",
    ".p8",
    ".p12",
    ".pfx",
    ".jks",
    ".keystore",
    ".keytab",
    ".crt",
    ".cer",
    ".der",
    ".ovpn",
    ".kdbx",
    ".tfvars",
    ".tfstate",
    ".tfstate.backup",
  ],
  // Folder runs, matched as consecutive folders of the path.
  folders: [
    [".ssh"],
    [".gnupg"],
    [".aws"],
    [".azure"],
    [".kube"],
    [".docker"],
    [".config", "gcloud"],
    [".config", "gh"],
    [".config", "hub"],
    [".config", "rclone"],
  ],
} as const satisfies {
  names: readonly string[];
  namePrefixes: readonly string[];
  namePrefixSuffixes: readonly (readonly [string, string])[];
  nameSuffixes: readonly string[];
  folders: readonly (readonly string[])[];
};

export function repositoryPathBlocked(path: string): boolean {
  const segments = path.toLowerCase().split("/");
  const name = segments.at(-1) ?? "";
  const blocked = REPOSITORY_READ_BLOCKED_PATHS;
  if ((blocked.names as readonly string[]).includes(name)) return true;
  if (blocked.namePrefixes.some((prefix) => name.startsWith(prefix))) {
    return true;
  }
  if (
    blocked.namePrefixSuffixes.some(
      ([prefix, suffix]) => name.startsWith(prefix) && name.endsWith(suffix),
    )
  ) {
    return true;
  }
  if (blocked.nameSuffixes.some((suffix) => name.endsWith(suffix))) {
    return true;
  }
  const folders = segments.slice(0, -1);
  return blocked.folders.some((run) =>
    folders.some((_, at) =>
      run.every((folder, offset) => folders[at + offset] === folder),
    ),
  );
}

/**
 * A file larger than this is not fetched: GitHub gives a blob whole, so a
 * read answers with its size and kind instead.
 */
export const REPOSITORY_FILE_WHOLE_READ_BYTES = 1_048_576;
/** How far into a file a NUL marks it as not text, as git judges. */
const TEXT_SNIFF_BYTES = 8_000;

export function repositoryFileReadWhole(size: number): boolean {
  return size <= REPOSITORY_FILE_WHOLE_READ_BYTES;
}

export function repositoryFileIsText(bytes: Uint8Array): boolean {
  return !bytes.subarray(0, TEXT_SNIFF_BYTES).includes(0);
}

const utf8 = new TextEncoder();
const bytesOf = (text: string) => utf8.encode(text).length;
// What a string adds inside a JSON string, quotes not counted.
const escapedBytes = (text: string) => bytesOf(JSON.stringify(text)) - 2;
const CUT_FIELD_BYTES = bytesOf(',"cut":true');

/** A file's lines; a final line break does not start another. */
export function linesOf(text: string): string[] {
  if (text === "") return [];
  const lines = text.split(/\r?\n/);
  if (lines.at(-1) === "") lines.pop();
  return lines;
}

/**
 * How many of `lines`, in the order given, fit once joined with line
 * breaks, `room(count)` being the bytes left for the text of that many.
 * When not even the first fits, that line is cut short and its kept start
 * returned.
 */
function taken(
  lines: readonly string[],
  room: (count: number) => number,
): { count: number; cut: string | null } {
  let used = 0;
  let count = 0;
  for (const line of lines) {
    const cost = escapedBytes(line) + (count === 0 ? 0 : 2);
    if (used + cost > room(count + 1)) break;
    used += cost;
    count += 1;
  }
  const first = lines[0];
  if (count > 0 || first === undefined) return { count, cut: null };
  const space = room(1) - CUT_FIELD_BYTES;
  let kept = "";
  let size = 0;
  for (const char of first) {
    const cost = escapedBytes(char);
    if (size + cost > space) break;
    kept += char;
    size += cost;
  }
  return { count: 1, cut: kept };
}

type Numbers = Record<string, number | null>;

/**
 * The result: as many lines as fit with everything else in the read tools'
 * size, the numbers worked out from how many that is.
 */
function fittedLines(input: {
  head: Record<string, unknown>;
  /** In the order they are taken: a log's from its end back. */
  lines: readonly string[];
  numbers: (count: number) => Numbers;
  /** The lines taken, back in reading order. */
  join: (kept: string[]) => string;
}): string {
  const render = (count: number, text: string, cut: boolean) =>
    JSON.stringify({
      note: READ_TOOL_DATA_NOTE,
      ...input.head,
      ...input.numbers(count),
      text,
      ...(cut ? { cut: true } : {}),
    });
  // Measured on the result as it renders with that many lines: the numbers
  // change width with the count, and a null at either end is wider than a
  // small number.
  const room = (count: number) =>
    CONVERSATION_READ_TOOL_RESULT_MAX_BYTES - bytesOf(render(count, "", false));
  const { count, cut } = taken(input.lines, room);
  const lines = cut === null ? input.lines.slice(0, count) : [cut];
  const text = render(count, input.join([...lines]), cut !== null);
  if (bytesOf(text) > CONVERSATION_READ_TOOL_RESULT_MAX_BYTES) {
    throw new Error("A repository read does not fit a read tool's result");
  }
  return text;
}

/**
 * One window of a file's lines from `fromLine` (from 1), as JSON for the
 * model: the lines that fit, the file's line count, and the line the next
 * window starts at (null at the end). A line too long to fit alone is cut,
 * said by `cut`, and the next window starts after it. `text` is the file's
 * own, masked by the caller before it is cut.
 */
export function repositoryLineWindow(input: {
  text: string;
  fromLine?: number;
  head: Record<string, unknown>;
}): string {
  const all = linesOf(input.text);
  const from = input.fromLine ?? 1;
  const total = all.length;
  return fittedLines({
    head: input.head,
    lines: all.slice(from - 1),
    numbers: (count) => ({
      from_line: from,
      to_line: from + count - 1,
      total_lines: total,
      next_from_line: from + count - 1 < total ? from + count : null,
    }),
    join: (kept) => kept.join("\n"),
  });
}

/**
 * The characters of a log line held: no more than one result takes. A line
 * cut here loses its last word too, so no part of a secret it was cut through
 * is left to be shown unmasked.
 */
const LOG_LINE_CHARS = CONVERSATION_READ_TOOL_RESULT_MAX_BYTES;

function cutLogLine(line: string): string {
  return line.length <= LOG_LINE_CHARS
    ? line
    : line.slice(0, LOG_LINE_CHARS).replace(/\S+$/, "");
}

/**
 * A log's lines as they arrive, the line break dropped. A line never ends is
 * held no longer than LOG_LINE_CHARS; past that its characters are dropped
 * as they come.
 */
export async function* logLines(
  stream: AsyncIterable<Uint8Array>,
): AsyncGenerator<string> {
  const decoder = new TextDecoder();
  let partial = "";
  let long = false;
  const take = (text: string) => {
    if (long) return;
    partial += text;
    if (partial.length > LOG_LINE_CHARS + 1) {
      partial = partial.slice(0, LOG_LINE_CHARS + 1);
      long = true;
    }
  };
  const done = () => {
    const line = cutLogLine(partial.replace(/\r$/, ""));
    partial = "";
    long = false;
    return line;
  };
  for await (const chunk of stream) {
    const parts = decoder.decode(chunk, { stream: true }).split("\n");
    for (const [index, part] of parts.entries()) {
      if (index > 0) yield done();
      take(part);
    }
  }
  take(decoder.decode());
  if (partial !== "") yield done();
}

// GitHub's time at the start of each line, and a terminal's color codes.
const LOG_TIME = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z ?/;
// biome-ignore lint/suspicious/noControlCharactersInRegex: the escape is what it removes
const TERMINAL_CODES = /\u001b\[[0-?]*[ -/]*[@-~]/g;

/** A log line as the model reads it: no time stamp, no color codes. */
export function tidyLogLine(line: string): string {
  return line.replace(LOG_TIME, "").replace(TERMINAL_CODES, "");
}

/**
 * Whether each line, in the log's order, lies inside a private key's block:
 * after its BEGIN line, to its END line. The secret masking finds such a
 * block in a text whole; a log is read a line at a time, so the lines of a
 * block are masked whole by this.
 */
export function privateKeyLines(): (line: string) => boolean {
  let inside = false;
  return (line) => {
    if (inside) {
      if (PRIVATE_KEY_END.test(line)) inside = false;
      return true;
    }
    const begin = PRIVATE_KEY_BEGIN.exec(line);
    if (begin !== null && !PRIVATE_KEY_END.test(line.slice(begin.index))) {
      inside = true;
    }
    return false;
  };
}

/**
 * The end of a log, held as it streams: the lines before `beforeLine` (from
 * 1; none, the log's end) that one page can show, and no more. A page takes
 * no more characters than a result's bytes, so lines past that many back are
 * let go; what is held stays under two results' worth, however long the log.
 */
export class LogTail {
  private readonly held: { line: string; masked: boolean }[] = [];
  private start = 0;
  private chars = 0;
  private count = 0;
  // The number of the last line held.
  private last = 0;
  private readonly inKey = privateKeyLines();

  constructor(private readonly beforeLine?: number) {}

  push(raw: string): void {
    this.count += 1;
    const line = tidyLogLine(raw);
    const masked = this.inKey(line);
    if (this.beforeLine !== undefined && this.count >= this.beforeLine) return;
    this.held.push({ line, masked });
    this.last = this.count;
    this.chars += line.length;
    const room = CONVERSATION_READ_TOOL_RESULT_MAX_BYTES;
    while (this.chars - (this.held[this.start]?.line.length ?? 0) >= room) {
      this.chars -= this.held[this.start]?.line.length ?? 0;
      this.start += 1;
    }
    if (this.start > 1_024) {
      this.held.splice(0, this.start);
      this.start = 0;
    }
  }

  /** The characters held now. */
  get heldChars(): number {
    return this.chars;
  }

  /** One page from the end of what was held, as repositoryLogPage gives it. */
  page(head: Record<string, unknown>): string {
    const lines = inOneLimit(() =>
      this.held
        .slice(this.start)
        .map(({ line, masked }) => (masked ? MASKED : maskSecrets(line))),
    );
    return repositoryLogPage({
      lines,
      lastLine: this.last,
      totalLines: this.count,
      head,
    });
  }
}

/**
 * One page of a log read from its end back, as JSON for the model: the lines
 * up to `lastLine` that fit, and the line to read before next (null at the
 * log's start). `lines` end at `lastLine`, the caller holding no more of a
 * large log than that end.
 */
export function repositoryLogPage(input: {
  lines: readonly string[];
  lastLine: number;
  totalLines: number;
  head: Record<string, unknown>;
}): string {
  const { lastLine } = input;
  return fittedLines({
    head: input.head,
    lines: [...input.lines].reverse(),
    numbers: (count) => ({
      from_line: lastLine - count + 1,
      to_line: lastLine,
      total_lines: input.totalLines,
      earlier_before_line:
        lastLine - count + 1 > 1 ? lastLine - count + 1 : null,
    }),
    join: (kept) => kept.reverse().join("\n"),
  });
}

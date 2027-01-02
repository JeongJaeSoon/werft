import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";
import {
  type ArchivedObject,
  type CheckpointObjectStore,
  type ObjectRef,
  parseTranscriptArchiveList,
  sha256Hex,
  type TranscriptArchiveList,
  type TranscriptEntry,
  transcriptArchiveListKey,
  transcriptArchiveListNumber,
} from "@werft-ai/runtime-core";
import { backToBack, parseEntries } from "./transcript-entries.ts";

/**
 * The engine rewrites its own transcript without what came before a summary
 * only when that takes at least a tenth off it. Above this share of what was
 * received, its file is the whole conversation.
 */
const TRIMMED_BELOW = 0.9;

export type ShorteningSource = {
  readonly bytes: number;
  readonly body: () => Promise<Uint8Array>;
  /** The sha256 of the parts a merge made this one of; empty for any other. */
  readonly mergedFrom: readonly string[];
  readonly ref: () => Promise<ObjectRef>;
};

export type ShorteningLane = {
  /** Lines arrived since the last capture. */
  readonly grown: boolean;
  readonly sources: readonly ShorteningSource[];
};

export type ShortenedTranscripts = {
  /** Subagent transcripts a checkpoint no longer carries. */
  readonly dropped: readonly string[];
  /** What the root transcript is pinned by from now on, when it changed. */
  readonly root: readonly ObjectRef[] | undefined;
};

/**
 * Works out what a long conversation can be resumed from, once the engine has
 * summarized its beginning and dropped that from its own file, and archives
 * the rest. null when this capture has to pin the conversation as it is.
 *
 * What to keep is the engine's answer, not this code's: the lines still in
 * its file that were also received. A line only the engine has (its request
 * records) is left out, and a line with an id that was never received, or
 * differs, stops the shortening: a resume could need it.
 *
 * Nothing the store pins changes here. The archive is written first, then
 * the new parts, then the list that says both landed, and only an answer lets
 * the caller switch: a failure anywhere before leaves objects named by their
 * digest, which the next try writes again under the same names.
 */
export async function shortenTranscripts(input: {
  /** `<session prefix>transcript-archive/`. */
  readonly archive: string;
  readonly engineFile: string;
  readonly lanes: ReadonlyMap<string, ShorteningLane>;
  readonly objects: CheckpointObjectStore;
  readonly partBytes: number;
  /** Writes one part of the root transcript. */
  readonly writePart: (bodies: readonly Uint8Array[]) => Promise<ObjectRef>;
}): Promise<ShortenedTranscripts | null> {
  const { archive, lanes, objects, partBytes } = input;
  const root = lanes.get("")?.sources ?? [];
  const size = await stat(input.engineFile).then(
    (file) => file.size,
    () => undefined,
  );
  if (size === undefined) return null;
  const received = root.reduce((total, { bytes }) => total + bytes, 0);
  const trimmed = size < received * TRIMMED_BELOW;
  const idle = [...lanes].filter(([lane, { grown }]) => lane !== "" && !grown);
  if (!trimmed && idle.length === 0) return null;
  const { archived, next } = await readArchive(objects, archive);
  // A conversation the engine never shortened keeps its subagents too.
  if (!trimmed && next === 0) return null;

  let keep: Kept | undefined;
  if (trimmed) {
    keep = await keptLines(input.engineFile, size, root);
    if (keep === undefined) return null;
  }
  const dropped: string[] = [];
  for (const [lane, { sources }] of idle) {
    if (await finished(sources)) dropped.push(lane);
  }
  if (keep === undefined && dropped.length === 0) return null;

  const transcripts: Record<string, ArchivedObject[]> = {};
  for (const lane of [...(keep === undefined ? [] : [""]), ...dropped]) {
    transcripts[lane] = await archiveLane(
      objects,
      archive,
      lanes.get(lane)?.sources ?? [],
      archived,
      partBytes,
    );
  }
  const parts =
    keep === undefined
      ? undefined
      : await writeKept(
          input.engineFile,
          size,
          keep,
          partBytes,
          input.writePart,
        );
  if (parts === null) return null;
  await writeList(objects, archive, next, {
    replacements: (parts ?? []).map(({ sha256 }) => sha256),
    transcripts,
    version: 1,
  });
  return { dropped, root: parts };
}

/**
 * All the archive holds of one transcript, to be pinned whole again; undefined
 * when it holds nothing of it. `pin` writes each object in order through
 * `write` and names them in the archive before it answers: left out a second
 * time, they are not archived a second time.
 */
export async function archivedTranscript(
  objects: CheckpointObjectStore,
  archive: string,
  lane: string,
): Promise<
  | {
      readonly bytes: number;
      readonly pin: (
        write: (object: ArchivedObject) => Promise<ObjectRef>,
      ) => Promise<ObjectRef[]>;
    }
  | undefined
> {
  const { archived, lists, next } = await readArchive(objects, archive);
  const held = lists.flatMap(({ transcripts }) =>
    Object.hasOwn(transcripts, lane) ? (transcripts[lane] ?? []) : [],
  );
  if (held.length === 0) return undefined;
  return {
    bytes: held.reduce((total, { bytes }) => total + bytes, 0),
    pin: async (write) => {
      const refs: ObjectRef[] = [];
      for (const object of held) refs.push(await write(object));
      const replacements = refs
        .map(({ sha256 }) => sha256)
        .filter((sha256) => !archived.has(sha256));
      if (replacements.length > 0) {
        await writeList(objects, archive, next, {
          replacements,
          transcripts: {},
          version: 1,
        });
      }
      return refs;
    },
  };
}

/** The sha256 of every part the archive names: none is archived again. */
export async function archivedParts(
  objects: CheckpointObjectStore,
  archive: string,
): Promise<ReadonlySet<string>> {
  return (await readArchive(objects, archive)).archived;
}

async function readArchive(
  objects: CheckpointObjectStore,
  archive: string,
): Promise<{
  archived: Set<string>;
  /** In the order they were written. */
  lists: TranscriptArchiveList[];
  next: number;
}> {
  const archived = new Set<string>();
  const lists: TranscriptArchiveList[] = [];
  let next = 0;
  for (const key of [...(await objects.list(archive))].sort()) {
    const number = transcriptArchiveListNumber(key);
    if (number === undefined) continue;
    const bytes = await objects.get(key);
    if (bytes === undefined) throw new Error(`Missing archive list: ${key}`);
    const list = parseTranscriptArchiveList(bytes);
    lists.push(list);
    for (const part of list.replacements) archived.add(part);
    for (const { parts } of Object.values(list.transcripts).flat()) {
      for (const part of parts) archived.add(part);
    }
    next = Math.max(next, number + 1);
  }
  return { archived, lists, next };
}

async function archiveLane(
  objects: CheckpointObjectStore,
  archive: string,
  sources: readonly ShorteningSource[],
  archived: ReadonlySet<string>,
  partBytes: number,
): Promise<ArchivedObject[]> {
  const written: ArchivedObject[] = [];
  let bodies: Uint8Array[] = [];
  let parts: string[] = [];
  let held = 0;
  const flush = async () => {
    if (parts.length === 0) return;
    const bytes = backToBack(bodies);
    const sha256 = sha256Hex(bytes);
    const key = `${archive}part-${sha256}.jsonl`;
    await putNamed(objects, key, bytes);
    written.push({ bytes: bytes.byteLength, key, parts, sha256 });
    bodies = [];
    parts = [];
    held = 0;
  };
  for (const source of sources) {
    const { sha256 } = await source.ref();
    if (archived.has(sha256)) continue;
    if (held + source.bytes > partBytes) await flush();
    bodies.push(await source.body());
    parts.push(...source.mergedFrom, sha256);
    held += source.bytes;
  }
  await flush();
  return written;
}

async function writeList(
  objects: CheckpointObjectStore,
  archive: string,
  number: number,
  list: TranscriptArchiveList,
): Promise<void> {
  const bytes = new TextEncoder().encode(JSON.stringify(list));
  const key = transcriptArchiveListKey(archive, number, sha256Hex(bytes));
  await putNamed(objects, key, bytes);
}

/** A key that names its bytes' digest: written once, however often tried. */
async function putNamed(
  objects: CheckpointObjectStore,
  key: string,
  bytes: Uint8Array,
): Promise<void> {
  const { outcome } = await objects.putImmutable(key, bytes, {
    contentAddressed: true,
  });
  if (outcome === "conflict") {
    throw new Error(`Transcript archive object ${key} holds other bytes`);
  }
}

type Kept = {
  /** The digests of the engine's lines that were also received. */
  readonly lines: ReadonlySet<string>;
  /** The digest of the engine's file as it was compared. */
  readonly file: string;
};

/**
 * The engine's lines to go on from, or undefined when its file does not stand
 * for what was received: the two end differently, or a line received since
 * the last summary is not in it.
 */
async function keptLines(
  engineFile: string,
  size: number,
  root: readonly ShorteningSource[],
): Promise<Kept | undefined> {
  const inFile = new Set<string>();
  const identified = new Set<string>();
  let fileEnds: string | undefined;
  const whole = createHash("sha256");
  for await (const entry of linesOf(engineFile, size, whole)) {
    if (entry === undefined) return undefined;
    const digest = digestOf(entry);
    inFile.add(digest);
    if (typeof entry.uuid === "string") {
      identified.add(digest);
      fileEnds = digest;
    }
  }
  const lines = new Set<string>();
  let receivedEnds: string | undefined;
  let missing = false;
  for (const source of root) {
    for (const entry of parseEntries(await source.body())) {
      const digest = digestOf(entry);
      if (entry.type === "system" && entry.subtype === "compact_boundary") {
        missing = false;
      }
      if (inFile.has(digest)) lines.add(digest);
      else missing = true;
      if (typeof entry.uuid === "string") receivedEnds = digest;
    }
  }
  if (missing || fileEnds === undefined || fileEnds !== receivedEnds) {
    return undefined;
  }
  for (const digest of identified) if (!lines.has(digest)) return undefined;
  return { file: whole.digest("hex"), lines };
}

/** null when the engine's file changed since its lines were compared. */
async function writeKept(
  engineFile: string,
  size: number,
  keep: Kept,
  partBytes: number,
  write: (bodies: readonly Uint8Array[]) => Promise<ObjectRef>,
): Promise<ObjectRef[] | null> {
  const parts: ObjectRef[] = [];
  let run: Uint8Array[] = [];
  let held = 0;
  const encoder = new TextEncoder();
  const whole = createHash("sha256");
  for await (const entry of linesOf(engineFile, size, whole)) {
    if (entry === undefined) return null;
    const text = JSON.stringify(entry);
    if (!keep.lines.has(sha256Hex(text))) continue;
    const line = encoder.encode(`${text}\n`);
    if (run.length > 0 && held + line.byteLength > partBytes) {
      parts.push(await write(run));
      run = [];
      held = 0;
    }
    run.push(line);
    held += line.byteLength;
  }
  if (run.length > 0) parts.push(await write(run));
  return whole.digest("hex") === keep.file ? parts : null;
}

/**
 * Whether a subagent's transcript ends with its answer. One that waits, was
 * cut, or is still working ends with a call or what a call returned, and may
 * yet be told to go on.
 */
async function finished(
  sources: readonly ShorteningSource[],
): Promise<boolean> {
  for (const source of [...sources].reverse()) {
    const last = parseEntries(await source.body())
      .filter(({ type }) => type === "assistant" || type === "user")
      .at(-1);
    if (last === undefined) continue;
    const content = (last.message as { content?: unknown } | undefined)
      ?.content;
    const ends = Array.isArray(content) ? content.at(-1) : undefined;
    return (
      last.type === "assistant" &&
      (ends as { type?: unknown } | undefined)?.type === "text"
    );
  }
  return false;
}

/** The first `size` bytes of a file, line by line; undefined for a line that is not an entry. */
async function* linesOf(
  path: string,
  size: number,
  whole: ReturnType<typeof createHash>,
): AsyncGenerator<TranscriptEntry | undefined> {
  if (size === 0) return;
  let rest: Buffer[] = [];
  for await (const chunk of createReadStream(path, { end: size - 1 })) {
    const bytes = chunk as Buffer;
    whole.update(bytes);
    let from = 0;
    for (;;) {
      const at = bytes.indexOf(0x0a, from);
      if (at === -1) break;
      const line = Buffer.concat([...rest, bytes.subarray(from, at)]);
      rest = [];
      from = at + 1;
      if (line.byteLength > 0) yield entryOf(line);
    }
    if (from < bytes.byteLength) rest.push(Buffer.from(bytes.subarray(from)));
  }
  // A line the engine was still writing.
  if (rest.length > 0) yield undefined;
}

function entryOf(line: Buffer): TranscriptEntry | undefined {
  try {
    const entry: unknown = JSON.parse(line.toString("utf8"));
    return typeof entry === "object" && entry !== null
      ? (entry as TranscriptEntry)
      : undefined;
  } catch {
    return undefined;
  }
}

function digestOf(entry: TranscriptEntry): string {
  return sha256Hex(JSON.stringify(entry));
}

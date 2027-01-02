import {
  type FileHandle,
  mkdir,
  mkdtemp,
  open,
  readdir,
  rename,
  rm,
  stat,
} from "node:fs/promises";
import { dirname, join } from "node:path";
import type {
  ObjectRef,
  SavedCost,
  TranscriptEntry,
  TranscriptKey,
} from "@werft-ai/runtime-core";
import { savedCostOfEntry } from "./resumed-history.ts";
import { deduplicator, parseEntries } from "./transcript-entries.ts";

/**
 * One transcript file from its pinned parts, deduplicated as `load` would
 * return it and serialized as the SDK writes what `load` returns. For a
 * subagent the `agent_metadata` entries stay out of the file, and the last
 * one is returned for its `.meta.json`; a subagent holding nothing else gets
 * no file, as the SDK leaves it.
 */
export async function writeTranscript(
  path: string,
  parts: readonly ObjectRef[],
  body: (part: ObjectRef) => Promise<Uint8Array>,
  subagent: boolean,
  signal: AbortSignal | undefined,
  sessionId: string,
): Promise<{
  cost?: SavedCost;
  uuids: Set<string>;
  metadata?: TranscriptEntry;
}> {
  const check = deduplicator();
  const uuids = new Set<string>();
  let cost: SavedCost | undefined;
  let metadata: TranscriptEntry | undefined;
  let file: FileHandle | undefined;
  let position = 0;
  try {
    for (const part of parts) {
      signal?.throwIfAborted();
      let lines = "";
      for (const entry of check(parseEntries(await body(part)))) {
        if (subagent && entry.type === "agent_metadata") {
          metadata = entry;
          continue;
        }
        if (typeof entry.uuid === "string") uuids.add(entry.uuid);
        cost = savedCostOfEntry(entry, sessionId) ?? cost;
        lines += `${JSON.stringify(entry)}\n`;
      }
      if (lines === "") continue;
      if (file === undefined) {
        await mkdir(dirname(path), { recursive: true, mode: 0o700 });
        file = await open(path, "wx", 0o600);
      }
      position = await writeAt(file, Buffer.from(lines), position);
    }
    if (file === undefined && !subagent) {
      await writeSynced(path, "");
    }
    await file?.sync();
  } finally {
    await file?.close();
  }
  return {
    ...(cost === undefined ? {} : { cost }),
    ...(metadata === undefined ? {} : { metadata }),
    uuids,
  };
}

/** What the engine keeps of a subagent beside its transcript. */
export async function writeSubagentMetadata(
  path: string,
  { type: _type, ...metadata }: TranscriptEntry,
): Promise<void> {
  await writeSynced(path, JSON.stringify(metadata));
}

async function writeSynced(path: string, contents: string): Promise<void> {
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const file = await open(path, "wx", 0o600);
  try {
    await writeAt(file, Buffer.from(contents), 0);
    await file.sync();
  } finally {
    await file.close();
  }
}

/**
 * All of `bytes` at `position`, and the position after them. Positioned
 * rather than appended: Bun 1.3.14 on Linux writes a large `writeFile` to a
 * handle opened for appending twice.
 */
async function writeAt(
  file: FileHandle,
  bytes: Uint8Array,
  position: number,
): Promise<number> {
  let offset = 0;
  while (offset < bytes.byteLength) {
    const { bytesWritten } = await file.write(
      bytes,
      offset,
      bytes.byteLength - offset,
      position + offset,
    );
    offset += bytesWritten;
  }
  return position + offset;
}

/**
 * One subagent's transcript where a running engine reads it once the subagent
 * is woken, laid out as `materialize` does. An engine that ran the subagent
 * itself has its own file there, which stays.
 */
export async function restoreSubagent(
  projects: string,
  key: Required<TranscriptKey>,
  parts: readonly ObjectRef[],
  body: (part: ObjectRef) => Promise<Uint8Array>,
): Promise<void> {
  const path = join(projects, key.projectKey, key.sessionId, key.subpath);
  const there = await stat(`${path}.jsonl`).then(
    () => true,
    (error: NodeJS.ErrnoException) => {
      if (error.code === "ENOENT") return false;
      throw error;
    },
  );
  if (there) return;
  await mkdir(dirname(path), { recursive: true, mode: 0o700 });
  const staging = await mkdtemp(join(projects, ".restoring-"));
  try {
    const at = join(staging, "subagent");
    const { metadata } = await writeTranscript(
      `${at}.jsonl`,
      parts,
      body,
      true,
      undefined,
      key.sessionId,
    );
    if (metadata !== undefined) {
      await writeSubagentMetadata(`${at}.meta.json`, metadata);
      await rename(`${at}.meta.json`, `${path}.meta.json`);
    }
    // Last: with it there the subagent can be woken.
    await rename(`${at}.jsonl`, `${path}.jsonl`);
    await syncDirectory(dirname(path));
  } finally {
    await rm(staging, { force: true, recursive: true });
  }
}

/** A failed publish that could not put back what it replaced. */
export class PublishRollbackFailed extends Error {
  constructor(
    readonly kept: string,
    cause: unknown,
  ) {
    super(
      `Publishing a restored transcript failed and so did putting back the one it replaced, kept in ${kept}`,
      { cause },
    );
    this.name = "PublishRollbackFailed";
  }
}

/**
 * `session` moved to `target` in one rename when nothing is there yet. A
 * key that already holds transcripts, from an earlier attempt or an engine
 * run in this config dir, has only this session's entries replaced, so
 * other sessions under the key stay; what they replace waits in `aside` and
 * goes back when a rename fails, or stays there when that fails too.
 */
export async function publishRestoredSession(
  session: string,
  target: string,
  sessionId: string,
  aside: string,
  move: (from: string, to: string) => Promise<void> = rename,
): Promise<void> {
  try {
    await move(session, target);
    return;
  } catch (error) {
    const { code } = error as NodeJS.ErrnoException;
    if (code !== "ENOTEMPTY" && code !== "EEXIST") throw error;
  }
  await mkdir(aside, { mode: 0o700 });
  // `<sid>` (the subagents) lands before `<sid>.jsonl`, the file that makes
  // the session resumable. An old `<sid>` goes even when the checkpoint
  // brings none, so no stale subagent outlives it.
  const names = [sessionId, `${sessionId}.jsonl`];
  const brought = new Set(await readdir(session));
  const replaced: string[] = [];
  const published: string[] = [];
  try {
    for (const name of names) {
      try {
        await move(join(target, name), join(aside, name));
        replaced.push(name);
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      }
    }
    for (const name of names.filter((name) => brought.has(name))) {
      await move(join(session, name), join(target, name));
      published.push(name);
    }
  } catch (error) {
    try {
      for (const name of published) {
        await rm(join(target, name), { force: true, recursive: true });
      }
      for (const name of replaced) {
        await move(join(aside, name), join(target, name));
      }
    } catch (rollback) {
      throw new PublishRollbackFailed(
        aside,
        new AggregateError([error, rollback]),
      );
    }
    throw error;
  }
  await syncDirectory(target);
}

/** A rename is durable once the directory holding it is synced. */
export async function syncDirectory(path: string): Promise<void> {
  const directory = await open(path, "r");
  try {
    await directory.sync();
  } finally {
    await directory.close();
  }
}

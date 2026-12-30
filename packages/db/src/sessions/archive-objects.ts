import { createHash, randomBytes } from "node:crypto";
import { gunzipSync, gzipSync } from "node:zlib";

/**
 * Rows moved out of the database: one gzip JSON Lines object a part, in the
 * checkpoint bucket. A row may be deleted only after `storeArchiveLines` came
 * back, in the transaction that records the part. Nothing deletes an object.
 */

/** What archiving needs of the checkpoint object store. */
export type ArchiveObjectStore = {
  putImmutable(
    key: string,
    body: Uint8Array,
  ): Promise<{
    outcome: "created" | "duplicate" | "conflict";
    version?: string;
  }>;
  hold(key: string, version: string): Promise<void>;
  get(key: string, version?: string): Promise<Uint8Array | undefined>;
};

/** What reading an archived part needs. */
export type ArchivedObjectSource = Pick<ArchiveObjectStore, "get">;

export type ArchivedObject = {
  objectKey: string;
  versionId: string;
  /** Of the gzip object as stored. */
  sha256: string;
  count: number;
};

export function encodeArchiveChunk(lines: readonly string[]): Uint8Array {
  return gzipSync(Buffer.from(`${lines.join("\n")}\n`, "utf8"));
}

export function decodeArchiveChunk(body: Uint8Array): string[] {
  return gunzipSync(body)
    .toString("utf8")
    .split("\n")
    .filter((line) => line !== "");
}

const sha256 = (body: Uint8Array) =>
  createHash("sha256").update(body).digest("hex");

/**
 * In place of the version of an object the bucket lost: written once the
 * operator went on without it (scripts/test-ops.sh upgrade
 * --approve-lost-files). Its row stays, so that what is gone is told of.
 */
export const LOST_VERSION = "lost";

/** Reads an archived object at its version; throws unless it is as recorded. */
export async function readArchiveLines(
  source: ArchivedObjectSource,
  object: ArchivedObject,
): Promise<string[]> {
  const body = await source.get(object.objectKey, object.versionId);
  const named = `Archive object ${object.objectKey} (version ${object.versionId})`;
  if (body === undefined) {
    throw new Error(`${named} is missing from the bucket`);
  }
  if (sha256(body) !== object.sha256) {
    throw new Error(`${named} does not match its recorded sha256`);
  }
  const lines = decodeArchiveChunk(body);
  if (lines.length !== object.count) {
    throw new Error(
      `${named} holds ${lines.length} rows, ${object.count} recorded`,
    );
  }
  return lines;
}

/**
 * Keeps what `read` made of the archived objects read last, up to `maxBytes`:
 * an object never changes, and one page after another reads the same.
 */
export function createArchiveCache<Of extends ArchivedObject, Kept>(
  read: (object: Of) => Promise<{ kept: Kept; bytes: number }>,
  maxBytes = 32 * 1024 * 1024,
) {
  const cached = new Map<string, { bytes: number; kept: Kept }>();
  let total = 0;
  return async (object: Of): Promise<Kept> => {
    const key = `${object.objectKey}\n${object.versionId}`;
    const hit = cached.get(key);
    if (hit !== undefined) {
      cached.delete(key);
      cached.set(key, hit);
      return hit.kept;
    }
    const entry = await read(object);
    // Concurrent misses of one object each land here; count it once.
    total += entry.bytes - (cached.get(key)?.bytes ?? 0);
    cached.delete(key);
    cached.set(key, entry);
    for (const [oldest, { bytes }] of cached) {
      if (total <= maxBytes || oldest === key) break;
      cached.delete(oldest);
      total -= bytes;
    }
    return entry.kept;
  };
}

/**
 * Creates `<name>-<nonce>.jsonl.gz`, holds it and reads it back at its
 * version; throws unless it holds exactly `lines`.
 */
export async function storeArchiveLines(
  store: ArchiveObjectStore,
  name: string,
  lines: readonly string[],
): Promise<ArchivedObject & { bytes: number }> {
  const body = encodeArchiveChunk(lines);
  // The nonce keeps a database restored to before an archive from meeting
  // its own earlier key when it archives the same rows again.
  const key = `${name}-${randomBytes(8).toString("hex")}.jsonl.gz`;
  const put = await store.putImmutable(key, body);
  if (put.outcome !== "created" || put.version === undefined) {
    throw new Error(
      `Archive object ${key} was not created as a new version (${put.outcome})`,
    );
  }
  const object = {
    objectKey: key,
    versionId: put.version,
    sha256: sha256(body),
    count: lines.length,
  };
  await store.hold(key, put.version);
  const back = await readArchiveLines(store, object);
  if (back.some((line, index) => line !== lines[index])) {
    throw new Error(`Archive object ${key} does not read back as written`);
  }
  return { ...object, bytes: body.byteLength };
}

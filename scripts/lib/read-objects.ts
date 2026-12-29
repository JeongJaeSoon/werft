/**
 * Which pinned objects a check has read whole and found held, kept in a file
 * so that the next check of the same bucket reads only what is new or no
 * longer the same. A stored version never changes, so what the store lists of
 * it (its ETag, size and write time) says whether it is still the one read.
 *
 * The file is a hint, never a verdict: an object it does not hold, or one the
 * store lists otherwise or not at all, is read again.
 */

import { createHash } from "node:crypto";
import { readFile, rename, writeFile } from "node:fs/promises";
import { availableParallelism } from "node:os";
import { ListObjectVersionsCommand } from "@aws-sdk/client-s3";
import {
  type CheckpointObjectStore,
  messageOf,
  type ObjectRef,
} from "@werft-ai/runtime-core";
import type { S3ClientLike } from "@werft-ai/storage";

/** What the store lists of each version, by `idOf`. */
export type Listing = ReadonlyMap<string, string>;

const idOf = (key: string, version: string) => JSON.stringify([key, version]);

export async function listVersions(
  client: S3ClientLike,
  bucket: string,
): Promise<Listing> {
  const listing = new Map<string, string>();
  let keyMarker: string | undefined;
  let versionMarker: string | undefined;
  do {
    const page = (await client.send(
      new ListObjectVersionsCommand({
        Bucket: bucket,
        KeyMarker: keyMarker,
        VersionIdMarker: versionMarker,
      }),
    )) as {
      IsTruncated?: boolean;
      NextKeyMarker?: string;
      NextVersionIdMarker?: string;
      Versions?: Array<{
        ETag?: string;
        Key?: string;
        LastModified?: Date;
        Size?: number;
        VersionId?: string;
      }>;
    };
    for (const { ETag, Key, LastModified, Size, VersionId } of page.Versions ??
      []) {
      if (!ETag || Key === undefined || !VersionId) continue;
      listing.set(
        idOf(Key, VersionId),
        JSON.stringify([ETag, Size, LastModified?.getTime()]),
      );
    }
    keyMarker = page.IsTruncated ? page.NextKeyMarker : undefined;
    versionMarker = page.IsTruncated ? page.NextVersionIdMarker : undefined;
  } while (keyMarker !== undefined);
  return listing;
}

/**
 * One version read through once and never held in memory, since it may be a
 * workspace bundle. Undefined when the store has no such version.
 */
export async function digestVersion(
  objects: CheckpointObjectStore,
  key: string,
  version: string,
  sink?: (chunk: Uint8Array) => Promise<unknown>,
): Promise<{ bytes: number; sha256: string } | undefined> {
  const chunks = await objects.stream(key, version);
  if (chunks === undefined) return undefined;
  const hash = createHash("sha256");
  let bytes = 0;
  for await (const chunk of chunks) {
    hash.update(chunk);
    bytes += chunk.byteLength;
    await sink?.(chunk);
  }
  return { bytes, sha256: hash.digest("hex") };
}

const PROGRESS_MS = 5_000;

/**
 * Answers in the order of `items`, a few under way at a time. Stderr hears
 * how many are done, at most every five seconds and once at the end.
 */
export async function severalAtOnce<T, R>(
  what: string,
  items: readonly T[],
  run: (item: T) => Promise<R>,
): Promise<R[]> {
  const answers = new Array<R>(items.length);
  let next = 0;
  let done = 0;
  let told = Date.now();
  const lane = async () => {
    for (let at = next++; at < items.length; at = next++) {
      answers[at] = await run(items[at] as T);
      done += 1;
      if (done < items.length && Date.now() - told < PROGRESS_MS) continue;
      told = Date.now();
      console.error(`verify: ${done} of ${items.length} ${what}`);
    }
  };
  // The installation may be serving on the same cores meanwhile.
  const lanes = Math.max(2, Math.min(8, availableParallelism()));
  await Promise.all(Array.from({ length: lanes }, lane));
  return answers;
}

type Kept = {
  /** By object, what it was read as and what the store listed of it. */
  objects: Record<string, { listed: string; read: string }>;
  /** By question, the objects it passed on. */
  passed: Record<string, string[]>;
};

export class ReadObjects {
  private constructor(
    private readonly listing: Listing,
    private readonly kept: Kept,
  ) {}

  /** For a run that keeps nothing. */
  static none(): ReadObjects {
    return new ReadObjects(new Map(), { objects: {}, passed: {} });
  }

  /**
   * `list` is asked before anything is read, so an object replaced meanwhile
   * is listed otherwise by the next check. A bucket that cannot be listed
   * leaves every object to be read.
   */
  static async open(
    file: string,
    list: () => Promise<Listing>,
  ): Promise<ReadObjects> {
    const text = await readFile(file, "utf8");
    const kept: Kept =
      text === "" ? { objects: {}, passed: {} } : JSON.parse(text);
    try {
      return new ReadObjects(await list(), kept);
    } catch (error) {
      console.error(
        `verify: the bucket's versions could not be listed (${messageOf(error)}); reading every object`,
      );
      return new ReadObjects(new Map(), kept);
    }
  }

  private unchanged(id: string): boolean {
    const listed = this.listing.get(id);
    return listed !== undefined && this.kept.objects[id]?.listed === listed;
  }

  has(ref: ObjectRef & { version: string }): boolean {
    const id = idOf(ref.key, ref.version);
    return (
      this.unchanged(id) &&
      this.kept.objects[id]?.read === `${ref.sha256} ${ref.bytes}`
    );
  }

  add(ref: ObjectRef & { version: string }): void {
    const id = idOf(ref.key, ref.version);
    const listed = this.listing.get(id);
    if (listed === undefined) return;
    this.kept.objects[id] = { listed, read: `${ref.sha256} ${ref.bytes}` };
  }

  /**
   * How many objects `question` passed on before, all of them unchanged; else
   * undefined. A question spells out all its answer depends on beside them.
   */
  passed(question: string): number | undefined {
    const ids = this.kept.passed[question];
    return ids?.every((id) => this.unchanged(id)) ? ids.length : undefined;
  }

  addPassed(
    question: string,
    refs: readonly { key: string; version?: string | undefined }[],
  ): void {
    this.kept.passed[question] = refs.map(({ key, version = "" }) =>
      idOf(key, version),
    );
  }

  /** In one step, so a run cut off leaves the file it found. */
  async save(file: string): Promise<void> {
    await writeFile(`${file}.new`, JSON.stringify(this.kept), { mode: 0o600 });
    await rename(`${file}.new`, file);
  }
}

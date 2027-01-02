/**
 * Where a session keeps the beginning of a conversation its checkpoints no
 * longer carry, under its own object prefix, so what deletes the session
 * deletes this with it:
 *
 * - `part-<sha256>.jsonl`: lines as the engine handed them over, several
 *   transcript parts back to back.
 * - `list-<n>-<sha256>.json`: what one shortening put there, in order. The
 *   lists together, by `n`, are the whole archive.
 *
 * Checkpoint collection looks at neither.
 */
export const TRANSCRIPT_ARCHIVE_DIRECTORY = "transcript-archive";

export type ArchivedObject = {
  readonly bytes: number;
  readonly key: string;
  /**
   * The sha256 of every transcript part whose lines it holds: the parts it
   * was made from, and the ones those had been merged from.
   */
  readonly parts: readonly string[];
  readonly sha256: string;
};

export type TranscriptArchiveList = {
  /** By transcript (`""` for the root), each in conversation order. */
  readonly transcripts: Readonly<Record<string, readonly ArchivedObject[]>>;
  /**
   * The sha256 of each part written in place of archived ones. Every line in
   * them is in the archive, so a later shortening does not put them there
   * again.
   */
  readonly replacements: readonly string[];
  readonly version: 1;
};

const LIST = /\/list-(\d{10})-[0-9a-f]{64}\.json$/;

export function transcriptArchiveListKey(
  directory: string,
  number: number,
  sha256: string,
): string {
  return `${directory}list-${String(number).padStart(10, "0")}-${sha256}.json`;
}

/** The number of an archive list by its key; undefined for anything else. */
export function transcriptArchiveListNumber(key: string): number | undefined {
  const match = LIST.exec(key);
  return match?.[1] === undefined ? undefined : Number(match[1]);
}

/** Throws on anything that is not a list in this shape. */
export function parseTranscriptArchiveList(
  bytes: Uint8Array,
): TranscriptArchiveList {
  const value: unknown = JSON.parse(new TextDecoder().decode(bytes));
  if (!isList(value)) {
    throw new Error("The transcript archive's list is not in a known shape");
  }
  return value;
}

function isList(value: unknown): value is TranscriptArchiveList {
  return (
    isRecord(value) &&
    value.version === 1 &&
    isStrings(value.replacements) &&
    isRecord(value.transcripts) &&
    Object.values(value.transcripts).every(
      (objects) =>
        Array.isArray(objects) &&
        objects.every(
          (object) =>
            isRecord(object) &&
            typeof object.key === "string" &&
            typeof object.sha256 === "string" &&
            Number.isSafeInteger(object.bytes) &&
            isStrings(object.parts),
        ),
    )
  );
}

function isStrings(value: unknown): value is string[] {
  return (
    Array.isArray(value) && value.every((each) => typeof each === "string")
  );
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

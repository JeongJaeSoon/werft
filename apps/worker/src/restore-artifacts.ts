import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { rm } from "node:fs/promises";
import { join } from "node:path";
import { Readable, Writable } from "node:stream";
import { pipeline } from "node:stream/promises";
import {
  type CheckpointObjectStore,
  type ObjectRef,
  type UntrackedFile,
  untrackedFiles,
  type WorkspaceArtifact,
  writeWorkspaceFile,
} from "@werft-ai/runtime-core";
import { unavailableAs } from "./restore-plan-parts.ts";

/** Objects a restore downloads at once, each streamed and verified to disk. */
const DOWNLOAD_CONCURRENCY = 8;

/**
 * Streams `ref` into a new file at `path`, or with null to nowhere, held to
 * the manifest's size and digest as it arrives: a body longer than pinned
 * stops at the first byte past it.
 */
async function download(
  objects: CheckpointObjectStore,
  ref: ObjectRef,
  path: string | null,
  signal: AbortSignal,
  refused: (reason: string) => Error,
): Promise<void> {
  const damaged = () =>
    refused(`${ref.key} is missing or not the bytes the manifest pinned`);
  const body = await objects.stream(ref.key, ref.version);
  if (body === undefined) throw damaged();
  const hash = createHash("sha256");
  let bytes = 0;
  await pipeline(
    Readable.from(
      (async function* () {
        for await (const chunk of body) {
          bytes += chunk.byteLength;
          if (bytes > ref.bytes) throw damaged();
          hash.update(chunk);
          // Copied: the store may refill the chunk before the file takes it.
          yield Buffer.from(chunk);
        }
      })(),
    ),
    path === null
      ? new Writable({ write: (_chunk, _encoding, done) => done() })
      : createWriteStream(path, { flags: "wx", mode: 0o600 }),
    { signal },
  );
  if (bytes !== ref.bytes || hash.digest("hex") !== ref.sha256) {
    throw damaged();
  }
}

/**
 * Every artifact into `spool`, or with null only read through and checked,
 * `DOWNLOAD_CONCURRENCY` at a time. The first
 * failure stops the rest and they are waited out before it is thrown, so a
 * restore redone after it never shares the volume with this one's streams.
 */
export async function downloadAll(
  objects: CheckpointObjectStore,
  artifacts: readonly { name: string; ref: ObjectRef }[],
  spool: string | null,
  signal: AbortSignal,
  refused: (reason: string) => Error,
): Promise<void> {
  const round = new AbortController();
  const stop = () => round.abort(signal.reason);
  signal.addEventListener("abort", stop, { once: true });
  let failure: { error: unknown } | undefined;
  try {
    for (
      let start = 0;
      start < artifacts.length;
      start += DOWNLOAD_CONCURRENCY
    ) {
      await Promise.allSettled(
        artifacts
          .slice(start, start + DOWNLOAD_CONCURRENCY)
          .map(({ name, ref }) =>
            download(
              objects,
              ref,
              spool === null ? null : join(spool, name),
              round.signal,
              refused,
            ).catch((error: unknown) => {
              failure ??= { error };
              round.abort(error);
            }),
          ),
      );
      if (failure !== undefined) throw failure.error;
    }
  } finally {
    signal.removeEventListener("abort", stop);
  }
}

/** `untracked` as files; `#refuseManifest` has already refused any other. */
export function restoredFiles(
  untracked: readonly WorkspaceArtifact[],
  refused: (reason: string) => Error,
): readonly UntrackedFile[] {
  const files = untrackedFiles(untracked);
  if ("problem" in files) throw refused(files.problem);
  return files.files;
}

export async function* spooledParts(
  spool: string,
  spooled: ReadonlyMap<string, string>,
  parts: readonly ObjectRef[],
): AsyncGenerator<Uint8Array> {
  for (const part of parts) {
    yield* createReadStream(join(spool, spooled.get(part.key) as string));
  }
}

/**
 * Writes `files` into the workspace, each part streamed from its spool file.
 * That goes once the last file that names it is written, so a restore holds at
 * most one more copy of the untracked bytes than the workspace does.
 */
export async function writeSpooledFiles(
  files: readonly UntrackedFile[],
  spool: string,
  spooled: ReadonlyMap<string, string>,
  workspaceRoot: string,
  signal: AbortSignal,
): Promise<void> {
  const uses = new Map<string, number>();
  for (const file of files) {
    for (const part of file.parts) {
      uses.set(part.key, (uses.get(part.key) ?? 0) + 1);
    }
  }
  for (const file of files) {
    signal.throwIfAborted();
    const refusal = await writeWorkspaceFile({
      bytes: spooledParts(spool, spooled, file.parts),
      executable: file.executable,
      path: file.path,
      workspaceRoot,
    });
    if (refusal !== undefined) throw unavailableAs(refusal);
    for (const part of file.parts) {
      const left = (uses.get(part.key) ?? 1) - 1;
      uses.set(part.key, left);
      if (left === 0) {
        await rm(join(spool, spooled.get(part.key) as string), { force: true });
      }
    }
  }
}

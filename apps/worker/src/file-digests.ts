import { createHash } from "node:crypto";
import { type FileHandle, open } from "node:fs/promises";
import type { UntrackedCapture } from "./workspace-capture.ts";

export async function digestFile(
  path: string | Buffer,
): Promise<{ bytes: number; sha256: string }> {
  const hash = createHash("sha256");
  let bytes = 0;
  // Opened first: Bun's own createReadStream takes no path as bytes.
  const file = await open(path);
  for await (const chunk of file.createReadStream() as AsyncIterable<Buffer>) {
    hash.update(chunk);
    bytes += chunk.byteLength;
  }
  return { bytes, sha256: hash.digest("hex") };
}

/** What the captured untracked files store, one part's digest counted once. */
export function distinctUntrackedBytes(
  files: readonly UntrackedCapture[],
): number {
  const parts = new Map<string, number>();
  for (const file of files) {
    for (const part of file.parts) parts.set(part.sha256, part.bytes);
  }
  let total = 0;
  for (const bytes of parts.values()) total += bytes;
  return total;
}

const HASH_CHUNK_BYTES = 1024 * 1024;

/**
 * The sha256 of each `partBytes` slice of a file `size` bytes long, or
 * undefined when it did not end at `size`. An empty file is one empty part.
 */
export async function hashParts(
  file: FileHandle,
  size: number,
  partBytes: number,
): Promise<UntrackedCapture["parts"] | undefined> {
  const parts: UntrackedCapture["parts"] = [];
  const buffer = new Uint8Array(Math.min(HASH_CHUNK_BYTES, partBytes) + 1);
  let position = 0;
  do {
    const bytes = Math.min(partBytes, size - position);
    const hash = createHash("sha256");
    let filled = 0;
    while (filled < bytes) {
      const want = Math.min(buffer.byteLength - 1, bytes - filled);
      const { bytesRead } = await file.read(buffer, 0, want, position + filled);
      if (bytesRead === 0) return undefined;
      hash.update(buffer.subarray(0, bytesRead));
      filled += bytesRead;
    }
    parts.push({ bytes, offset: position, sha256: hash.digest("hex") });
    position += bytes;
  } while (position < size);
  // One byte past what fstat said, so a file that grew is not cut short.
  const { bytesRead } = await file.read(buffer, 0, 1, size);
  return bytesRead === 0 ? parts : undefined;
}

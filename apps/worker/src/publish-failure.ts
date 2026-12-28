import { openWorkspaceFile } from "@werft-ai/runtime-core";
import {
  loggedAs,
  loggedOf,
  type Quoting,
  quoting,
  textOf,
  withoutPath,
} from "./message-of.ts";
import type { UntrackedCapture } from "./workspace-capture.ts";

/** One read of an untracked part on its way to the store. */
const PART_READ_BYTES = 1024 * 1024;

/**
 * A publish that stopped short. Never thrown past the port: it is logged and
 * reported as the advisory `publish_failed`, so the session shows that its
 * last turn went without a checkpoint.
 */
export class PublishFailure extends Error {
  constructor(
    readonly stage: string,
    reason: string | Quoting,
  ) {
    super(textOf(reason));
    loggedAs(this, loggedOf(reason));
  }
}

/**
 * `bytes` of the untracked file at `offset`, read again through the
 * capture's confined open on every call, so a store can retry the upload.
 * The store checks the digest the capture took; a file whose size moved
 * since is refused here first.
 */
export async function* untrackedPart(
  workspaceRoot: string,
  file: UntrackedCapture,
  offset: number,
  bytes: number,
): AsyncGenerator<Uint8Array> {
  const opened = await openWorkspaceFile({ path: file.path, workspaceRoot });
  if (opened.status === "refused") {
    const reason = withoutPath(opened.reason, file.path);
    throw new PublishFailure("workspace", reason);
  }
  const changed = () =>
    new PublishFailure(
      "workspace",
      quoting(
        (quote) =>
          `untracked file ${quote(JSON.stringify(file.path))} changed before it was uploaded`,
      ),
    );
  try {
    if (opened.size !== file.bytes) throw changed();
    let position = offset;
    const end = offset + bytes;
    while (position < end) {
      const chunk = new Uint8Array(Math.min(PART_READ_BYTES, end - position));
      const { bytesRead } = await opened.file.read(
        chunk,
        0,
        chunk.byteLength,
        position,
      );
      if (bytesRead === 0) throw changed();
      position += bytesRead;
      yield chunk.subarray(0, bytesRead);
    }
  } finally {
    await opened.file.close().catch(() => undefined);
  }
}

import {
  openWorkspaceFile,
  type TranscriptSizeProblem,
} from "@werft-ai/runtime-core";
import { type Refusal, unreadable } from "./capture-refusal.ts";
import {
  loggedAs,
  loggedOf,
  type Quoting,
  quoting,
  textOf,
} from "./message-of.ts";
import { RemoteBaseUnreachable } from "./remote-base.ts";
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
    readonly why?: Refusal["cause"],
  ) {
    super(textOf(reason));
    loggedAs(this, loggedOf(reason));
  }
}

/**
 * The transcript is missing entries nobody can name. Unlike the other
 * failures this outlives the publish and is blocking: the session must not
 * report a turn complete without a checkpoint, so the gateway is told before
 * the port answers.
 */
export class MirrorLost extends PublishFailure {
  constructor(reason: string | Quoting) {
    super("transcript", reason);
  }
}

/**
 * The workspace is over what one checkpoint may pin. Reported under its own
 * reason, which the session's thread hears once, rather than as
 * `publish_failed`; the worker keeps the session until a capture fits.
 */
export class WorkspaceLimitReached extends PublishFailure {
  constructor(reason: string | Quoting) {
    super("workspace", reason);
  }
}

/**
 * The transcript is past `TRANSCRIPT_LIMITS`. It only grows, so this too
 * outlives the publish: it is reported under its own reason, which keeps the
 * session from taking new turns, rather than as `publish_failed`.
 */
export class TranscriptLimitReached extends PublishFailure {
  readonly reason: TranscriptSizeProblem["reason"];
  constructor(problem: TranscriptSizeProblem) {
    super("transcript", problem.detail);
    this.reason = problem.reason;
  }
}

/**
 * What people are told of a failed publish; undefined for a cause unknown.
 * `notStored` holds what an upload to the store failed with.
 */
export function causeOfFailure(
  error: unknown,
  notStored: WeakSet<Error>,
  mayName: (path: string) => boolean = () => true,
): Refusal["cause"] {
  if (error instanceof RemoteBaseUnreachable) {
    return { kind: "repository_unreachable" };
  }
  if (!(error instanceof PublishFailure)) {
    return error instanceof Error && notStored.has(error)
      ? { kind: "storage" }
      : undefined;
  }
  const { why } = error;
  return why?.path === undefined || mayName(why.path)
    ? why
    : { kind: why.kind };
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
    const {
      cause,
      reason: text,
      logged = text,
    } = unreadable(file.path, opened);
    throw new PublishFailure("workspace", { text, logged }, cause);
  }
  const changed = () =>
    new PublishFailure(
      "workspace",
      quoting(
        (quote) =>
          `untracked file ${quote(JSON.stringify(file.path))} changed before it was uploaded`,
      ),
      { kind: "changing" },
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

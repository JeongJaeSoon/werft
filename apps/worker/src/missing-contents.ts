import { required } from "./capture-checks.ts";
import { because, type Refusal } from "./capture-refusal.ts";
import { quotingOf } from "./message-of.ts";
import {
  fetchObjects,
  RemoteBaseRefused,
  type RepositoryAccess,
} from "./remote-base.ts";
import { type GitResult, LOCAL_DEADLINE_MS } from "./workspace.ts";

/**
 * How long a judgement of a save waits for contents. The save after a stopped
 * turn gets 30s in all (`INTERRUPT_CAPTURE_MS`) and downloads them again, so
 * what takes longer than half of that is no promise that it can.
 */
const JUDGING_DEADLINE_MS = 15_000;

const ids = (listed: string, line: RegExp): string[] =>
  listed.split("\n").flatMap((one) => line.exec(one)?.[1] ?? []);

/**
 * The contents a capture needs and the workspace was cloned without.
 *
 * They are asked for from the repository the claim gave the session and from
 * no other: which remotes the workspace names now, and where they point, is
 * the session's to change and has no part in it. They go into the capture's
 * own repository, so the workspace stays as it is.
 */
export class MissingContents {
  constructor(
    /** The way to the claim's repository; undefined for a session without. */
    private readonly access: RepositoryAccess | undefined,
    /** The capture's repository, which reads the workspace's objects. */
    private readonly into: string,
    /** Git in `into`. */
    private readonly git: (
      args: string[],
      input?: string,
    ) => Promise<GitResult>,
    private readonly signal: AbortSignal,
    private readonly bounds: { maxBytes: number; judging: boolean },
  ) {}

  /** Those of everything `names` reach and `negatives` do not. */
  async inHistory(
    names: readonly string[],
    negatives: readonly string[],
  ): Promise<string[]> {
    const listed = await required(
      this.git([
        ...["rev-list", "--objects", "--missing=print", ...names],
        ...(negatives.length === 0 ? [] : ["--not", ...negatives]),
      ]),
      "rev-list",
    );
    return ids(listed, /^\?([0-9a-f]+)$/);
  }

  async among(objects: readonly string[]): Promise<string[]> {
    const found = await required(
      this.git(["cat-file", "--batch-check"], `${objects.join("\n")}\n`),
      "cat-file",
    );
    return ids(found, /^([0-9a-f]+) missing$/);
  }

  /** Throws unless all of `missing` arrive. */
  async download(missing: readonly string[]): Promise<void> {
    if (missing.length === 0) return;
    if (this.access === undefined) {
      const none = `the session was given none to ask for ${missing.length} missing contents`;
      throw new RemoteBaseRefused(none, undefined, true);
    }
    const { judging, maxBytes } = this.bounds;
    await fetchObjects(this.access, this.into, missing, this.signal, {
      deadlineMs: judging ? JUDGING_DEADLINE_MS : LOCAL_DEADLINE_MS,
      maxBytes,
    });
  }
}

/** Why a capture is refused that could not have the contents it needs. */
export const contentsRefusal = (error: RemoteBaseRefused): Refusal =>
  because(
    error.gone ? "contents_missing" : "repository_unreachable",
    quotingOf(error),
  );

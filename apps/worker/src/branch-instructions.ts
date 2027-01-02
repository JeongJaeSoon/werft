import { join } from "node:path";
import type { WorkspaceDescriptor } from "@werft-ai/contracts";
import type { CommittedInstructions } from "@werft-ai/runtime-core";
import {
  type StagedCheckpoint,
  stagedInstructions,
} from "./checkpoint-restore.ts";
import type { WorkerLogger } from "./console-logger.ts";
import { repositoryAccess } from "./light-checkpoint.ts";
import { messageOf } from "./message-of.ts";
import { mayLackContents, withoutContents } from "./promisor-remotes.ts";
import { fetchTreeContents, repositoryGit } from "./remote-base.ts";
import {
  check,
  committedInstructionsOf,
  type PinnedInstructions,
  pinInstructions,
} from "./workspace.ts";
import type { InstructionsPin } from "./workspace-capture.ts";

// Where `fetchBranchInstructions` leaves the session branch's tip.
const BRANCH_TIP_REF = "refs/werft/branch-tip";

export type RefreshInstructions = (input: {
  descriptor: WorkspaceDescriptor;
  into: string;
  signal: AbortSignal;
}) => Promise<PinnedInstructions | null>;

/**
 * The instruction file as committed now at the tip of the session's branch,
 * that commit fetched into `into`: a bare repository the restore made moments
 * ago and no engine has run in yet, so the network is reached from a
 * repository this worker just created, as `GitWorkspace.prepare` does. It
 * already holds the commit the checkpoint pinned, so only what the branch
 * gained since is downloaded; the checkout is not touched. Null for a session
 * without a repository. Throws when the fetch fails.
 */
export async function fetchBranchInstructions(
  input: Parameters<RefreshInstructions>[0] & {
    instructionFiles: readonly string[];
    repositoryTransport: ((token: string) => string) | null;
    egressTraceId?: string | undefined;
  },
): Promise<PinnedInstructions | null> {
  const { repository } = input.descriptor;
  if (repository === null) return null;
  const { into, signal } = input;
  const access = repositoryAccess(
    { ...input, egressTraceId: () => input.egressTraceId },
    repository,
  );
  const lacking = await mayLackContents(into);
  const { git, url } = repositoryGit(access, into, signal);
  await check(
    git(
      [
        "fetch",
        "--quiet",
        "--no-tags",
        "--no-write-fetch-head",
        "--",
        url,
        `+refs/heads/${repository.branch}:${BRANCH_TIP_REF}`,
      ],
      // A server told of commits whose contents are missing here may send the
      // new ones as changes to them, which git could not put together.
      { network: true, ...(lacking && { config: withoutContents(url) }) },
    ),
    "fetch",
  );
  if (lacking) await fetchTreeContents(access, into, [BRANCH_TIP_REF], signal);
  return pinInstructions(
    git,
    into,
    BRANCH_TIP_REF,
    input.instructionFiles,
    signal,
  );
}

/**
 * The instructions commit a run's captures pin (`CHECKPOINT_INSTRUCTIONS_REF`),
 * which the next restore compares the session branch's with. Once a restore
 * found them changed, it stays the checkpoint's until an input has gone to the
 * engine: the notice of the change goes with that input, so a turn that ended
 * before it leaves the next restore to find the change, and tell it, again.
 */
export class InstructionsPins {
  #pin: InstructionsPin | undefined;
  #afterInput: InstructionsPin | undefined;

  constructor(pin: InstructionsPin | undefined, afterInput?: InstructionsPin) {
    this.#pin = pin;
    this.#afterInput = afterInput;
  }

  /** A run's own, which no input moves: the preparer's commit, if any. */
  static of(commit: string | null | undefined): InstructionsPins {
    return new InstructionsPins(commit == null ? undefined : { commit });
  }

  get pin(): InstructionsPin | undefined {
    return this.#pin;
  }

  /** The branch's commit as last fetched, told to the engine or not yet. */
  get fetched(): InstructionsPin | undefined {
    return this.#afterInput ?? this.#pin;
  }

  inputSent(): void {
    if (this.#afterInput === undefined) return;
    this.#pin = this.#afterInput;
    this.#afterInput = undefined;
  }
}

/**
 * The instruction file a restored run starts with, and the pins its captures
 * carry: the session branch's now, or the checkpoint's when that cannot be
 * had (a failed fetch, a file the worker would not hand over), so the resume
 * is never lost over it. `staged` is the restored tree's, whose repository
 * holds the checkpoint's instructions commit.
 */
export async function currentInstructions(
  options: {
    refreshInstructions?: RefreshInstructions;
    logger: WorkerLogger;
    instructionFiles: readonly string[];
  },
  staged: Pick<StagedCheckpoint, "repository" | "instructions">,
  descriptor: WorkspaceDescriptor,
  signal: AbortSignal,
): Promise<{
  file: CommittedInstructions;
  pins: InstructionsPins;
  changed: boolean;
}> {
  const current = await refreshed(
    options,
    {
      file: await stagedInstructions(staged, options.instructionFiles, signal),
      commit: staged.instructions,
    },
    { descriptor, into: staged.repository, signal },
  );
  const objects = join(staged.repository, "objects");
  const pinOf = (commit: string | null) =>
    commit === null ? undefined : { commit, objects };
  const now = pinOf(current.commit);
  return {
    file: current.file,
    changed: current.changed,
    pins:
      current.changed && now !== undefined
        ? new InstructionsPins(pinOf(staged.instructions), now)
        : new InstructionsPins(now),
  };
}

/** What the plan of a restored run says of its instructions. */
export const instructionsPlan = ({
  file,
  pins,
}: {
  file: CommittedInstructions;
  pins: InstructionsPins;
}) => ({
  committedInstructions: () => committedInstructionsOf(file),
  ...(pins.fetched && { instructionsPin: pins.fetched }),
});

/** Logs commits and a length, never the text. */
async function refreshed(
  options: { refreshInstructions?: RefreshInstructions; logger: WorkerLogger },
  pinned: PinnedInstructions,
  input: Parameters<RefreshInstructions>[0],
): Promise<PinnedInstructions & { changed: boolean }> {
  const { refreshInstructions: refresh, logger } = options;
  const { signal } = input;
  const kept = { ...pinned, changed: false };
  if (refresh === undefined) return kept;
  const unrefreshed = (reason: string) => {
    logger.warn("worker.checkpoint.instructions_unrefreshed", {
      pinned_commit: pinned.commit,
      reason,
    });
    return kept;
  };
  let fresh: PinnedInstructions | null;
  try {
    fresh = await refresh(input);
  } catch (error) {
    if (signal.aborted) throw error;
    return unrefreshed(messageOf(error));
  }
  if (fresh === null) return kept;
  if (fresh.file.kind === "refused") return unrefreshed(fresh.file.reason);
  const changed = !sameInstructions(pinned.file, fresh.file);
  logger.info("worker.checkpoint.instructions_refreshed", {
    pinned_commit: pinned.commit,
    commit: fresh.commit,
    changed,
    bytes: fresh.file.kind === "text" ? Buffer.byteLength(fresh.file.text) : 0,
  });
  return { ...fresh, changed };
}

/** Whether the engine would be handed the same file by both. */
function sameInstructions(
  a: CommittedInstructions,
  b: CommittedInstructions,
): boolean {
  if (a.kind === "text" && b.kind === "text") return a.text === b.text;
  return a.kind === "absent" && b.kind === "absent";
}

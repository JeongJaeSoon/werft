import { z } from "zod";
import { UNRESTORED_PATH_PATTERN } from "../api/neutral-event.ts";

/**
 * What keeps a session's work from being saved, as people and the agent are
 * told of it. One kind per thing that is done about it; every surface has a
 * text for each. `unknown` says that nobody knows, and is never a guess.
 */
export const SAVE_BLOCK_KINDS = [
  "submodule_changed",
  "submodule_unpushed",
  "submodule_remote_silent",
  // The server's own word for the one above, never a worker's: a worker told
  // to stop may not ask the remote.
  "submodule_remote_barred",
  "submodule_moved",
  "submodule_folder",
  "nested_repository",
  "merge_conflict",
  "git_setup",
  "file_rewritten",
  "file_name",
  "file_type",
  "changing",
  "program_running",
  "too_large",
  "git_limit",
  // Contents the workspace was cloned without and a save needs: the
  // session's repository does not have them, or could not be asked.
  "contents_missing",
  "repository_unreachable",
  "storage",
  "unknown",
] as const;
export type SaveBlockKind = (typeof SAVE_BLOCK_KINDS)[number];

/** `path` is the submodule or file it is about, where its name may be shown. */
export type SaveBlock = { kind: SaveBlockKind; path: string | null };

const MAY_END_BY_ITSELF: readonly SaveBlockKind[] = [
  "submodule_remote_silent",
  "changing",
  "program_running",
  "git_limit",
  "repository_unreachable",
  "storage",
  "unknown",
];

/**
 * Whether the work may still be saved with nobody doing anything about it.
 * The rest stays as it is in the workspace, so whoever waits is told that
 * waiting does not help. Null is a cause nobody named.
 */
export const waitingMaySave = (block: SaveBlock | null): boolean =>
  block === null || MAY_END_BY_ITSELF.includes(block.kind);

/** Whether the worker tries the save again by itself, before another turn. */
export const saveTriedAgain = (block: SaveBlock | null): boolean =>
  block?.kind !== "too_large";

/**
 * The cause a worker names with `publish_failed`. The kind is not held to the
 * list: a worker newer than its server is told of as `unknown`, not refused.
 */
export const saveCauseSchema = z
  .object({
    kind: z.string().regex(/^[a-z][a-z_]{0,63}$/),
    path: z.string().regex(UNRESTORED_PATH_PATTERN).optional(),
  })
  .strict();
export type SaveCause = z.infer<typeof saveCauseSchema>;

const UNKNOWN: SaveBlock = { kind: "unknown", path: null };

/**
 * What a session's pending reason, and the cause recorded with it, come to.
 * Null for a reason that is no failure to save, or that has words of its own
 * (a lost or full transcript).
 */
export function saveBlockOf(
  pendingReason: string | null,
  cause: unknown,
): SaveBlock | null {
  switch (pendingReason) {
    case "workspace_too_large":
      return { kind: "too_large", path: null };
    case "background_writer":
      return { kind: "program_running", path: null };
    case "publish_failed": {
      if (typeof cause !== "object" || cause === null) return UNKNOWN;
      const { kind, path } = cause as { kind?: unknown; path?: unknown };
      const known = SAVE_BLOCK_KINDS.find((one) => one === kind);
      if (known === undefined) return UNKNOWN;
      const shown =
        typeof path === "string" && UNRESTORED_PATH_PATTERN.test(path);
      return { kind: known, path: shown ? path : null };
    }
    default:
      return null;
  }
}

/**
 * What the agent does about a cause; null for one it can do nothing about.
 * `it` is the submodule or file, in quotes, or words for one with no name.
 */
const AGENT_FIX: Record<SaveBlockKind, ((it: string) => string) | null> = {
  submodule_changed: (it) =>
    `the submodule ${it} has uncommitted changes in it. Commit them there, push that commit to the submodule's remote and add the new submodule commit in this repository, or undo them`,
  submodule_unpushed: (it) =>
    `the submodule ${it} has commits or stashes that its remote does not have. Push them to the submodule's remote, or remove them if they are not needed`,
  submodule_remote_silent: null,
  submodule_remote_barred: null,
  submodule_moved: (it) =>
    `the submodule ${it} is checked out at another commit than the one this repository has added. Add the submodule at its new commit once its remote has that commit, or check out the added one`,
  submodule_folder: (it) =>
    `the folder of the submodule ${it} was replaced, has files in it that are not the submodule's, or cannot be read by git. Move what you need out of it and put the folder back as it was`,
  nested_repository: (it) =>
    `the workspace has another repository in it (${it}): a clone, a git worktree or a newly added submodule. Push what is worth keeping to its remote, then remove that folder`,
  merge_conflict: (it) =>
    `${it} has unresolved merge conflicts. Resolve them, or abort the merge`,
  git_setup: () =>
    "the repository is in a state a save cannot hold: a shallow or partial clone, sparse checkout, a split index, files marked skip-worktree or assume-unchanged, no commit or index yet, or an unusual HEAD. Find which it is and undo it",
  file_rewritten: (it) =>
    `${it} would come back different after a save: its line endings on disk, or an expanded ident keyword, do not match what its .gitattributes writes. Write the file the way .gitattributes says, or change that rule`,
  file_name: () =>
    "a file's name is not valid UTF-8. Find it and rename or remove it",
  file_type: (it) =>
    `the untracked ${it} is not a regular file: a link, a pipe or a socket, or it is under one. Remove it, or commit it if it is a link that is needed`,
  changing: () =>
    "files kept changing while they were read. Stop the program that keeps writing in the workspace if it is not needed",
  program_running: () =>
    "a program you started is still running and may be writing files. Stop it if it is not needed any more",
  too_large: () =>
    "the workspace is larger than what a save may hold. Delete large files that are not needed or move them out of the workspace; a commit that added one has to be undone too",
  git_limit: () =>
    "git ran past the memory, time or size it may use for a save. Remove very large files or changes that are not needed",
  contents_missing: () =>
    "a save needs contents of old files that are not on disk and that this session's repository does not have. `git rev-list --objects --missing=print --all` lists them. Fetch them with `git fetch --refetch --no-filter` from a remote that has them, or drop the commits that need them",
  repository_unreachable: null,
  storage: null,
  unknown: null,
};

/** What a turn's input says of work that cannot be saved; null for nothing. */
export function saveBlockLine({ kind, path }: SaveBlock): string | null {
  const fix = AGENT_FIX[kind];
  if (fix === null) return null;
  const it = path === null ? "whose name is not shown" : JSON.stringify(path);
  return `The last work in this session could not be saved, because ${fix(it)}. Until it is saved, it is lost if this machine goes away. Do this along with the request below, but ask first before you remove or undo anything a person may still need.`;
}

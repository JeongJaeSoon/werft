import type { LostBranches, StashLeftOut } from "@werft-ai/contracts";
import { repositoryWord } from "@werft-ai/system/repository-word";
import type { ReplacedWorkspace } from "./replaced-workspace.ts";

/**
 * The notice a restored session's first input goes with: the engine finds
 * these paths gone and nothing else tells it why. Its names are those the
 * restore read back, which only take a shape that may be shown.
 */
export function unrestoredInputLine(unrestored: LeftOutPaths): string {
  return `This session's workspace was restored from its last checkpoint, which does not keep the paths .gitignore leaves out or symbolic links git does not track. These are not on disk now and may need to be made again (for example by installing dependencies or building again): ${named(unrestored, "file")}.`;
}

/** The same, for submodules it had checked out. */
export function emptySubmodulesInputLine(empty: LeftOutPaths): string {
  return `This session's workspace was restored from its last checkpoint, which keeps the commit of each submodule and not its files. These folders are empty now; check them out again with \`git submodule update --init\` if you need them: ${named(empty, "submodule")}.`;
}

/**
 * For commits kept only in repositories of submodules it had. Told again to
 * every run that opens on the workspace, one kept on its volume too, since the
 * conversation told before may be gone.
 */
export function lostSubmodulesInputLine(lost: LeftOutPaths): string {
  return `This session's workspace is saved and restored by checkpoint, which does not keep the git repository of a submodule the workspace no longer had. When these were last there, they held commits that no remote was seen to have, so work done only there may be gone. Unless you have already, say so if that work is still needed: ${named(lost, "submodule")}.`;
}

type LeftOutPaths = { count: number; paths: readonly string[] };

function named({ count, paths }: LeftOutPaths, kind: string): string {
  const more = count - paths.length;
  return paths.length === 0
    ? `${count === 1 ? `1 ${kind}` : `${count} ${kind}s`} with a name that cannot be shown`
    : `${paths.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/** The line of a session that starts on a new workspace, its last one gone. */
export const STARTED_OVER_INPUT_LINE =
  "This session's last workspace is gone and there is no checkpoint to bring it back from, so it starts on a new one. Files that were only in the old workspace are not on disk now.";

/** The same, where a checkpoint is kept and its workspace is damaged. */
export const STARTED_OVER_DAMAGED_INPUT_LINE =
  "This session's last workspace is gone and its last checkpoint is damaged and could not be brought back, so it starts on a new one. Files that were only in the old workspace are not on disk now.";

/**
 * Downloads what is missing of HEAD's history in one request. Git itself asks
 * for one version at a time as `git blame` goes back, which takes minutes.
 *
 * `--refetch` keeps git from telling origin about commits it has, which could
 * make origin leave out their contents. It is not `git -c`, which the
 * session's permission rules refuse.
 */
export const DOWNLOAD_OLD_CONTENTS =
  "git rev-list --objects --missing=print HEAD | sed -n 's/^?//p' | git fetch --refetch --no-auto-maintenance --quiet --no-tags --no-write-fetch-head --stdin origin";

/** The line of a session whose repository was cloned without old contents. */
export const CONTENTS_ON_DEMAND_INPUT_LINE = [
  "This repository is large, so the contents of old versions of its files are not on disk yet. Git downloads them as a command reads them.",
  `Before a command that reads many old versions, such as git blame, git log -p or git log -S, download them all at once with: ${DOWNLOAD_OLD_CONTENTS}`,
  'If a command fails with "could not fetch ... from promisor remote", its output is incomplete: do not answer from it. Say that the old contents could not be downloaded, and give the reason git printed.',
].join(" ");

/**
 * The line that tells the engine its workspace is a fresh clone with its
 * changes merged in, and what of them it has to look at.
 */
export function replacedBaseInputLine(replaced: ReplacedWorkspace): string {
  // A first input has no size limit of its own, and these names come from the
  // session's repository.
  const listed = (label: string, values: readonly string[]) => {
    const named = values
      .slice(0, 20)
      .map((value) => repositoryWord(value, 200));
    const more = values.length - named.length;
    return values.length === 0
      ? []
      : [
          `${label}: ${named.join(", ")}${more > 0 ? ` and ${more} more` : ""}.`,
        ];
  };
  return [
    "A commit this session started from is gone from the repository, so your work was moved onto what the repository has now. Commits, local branches and stash entries that moved are there under new ids, and your uncommitted changes are uncommitted still. Anything that did not move is named below.",
    ...(replaced.conflicts === 0
      ? []
      : [
          `${replaced.conflicts} conflicts are marked in the files (<<<<<<< current / >>>>>>> checkpoint); resolve them.`,
        ]),
    ...listed(
      "Kept as the branch has them, with your version beside each as .recovered where you had one",
      replaced.kept,
    ),
    ...listed(
      "Staged content that differed from the file, which is beside each as .staged",
      replaced.staged,
    ),
    ...listed(
      "Commits of yours that could not be moved, whose changes are uncommitted now",
      replaced.commits,
    ),
    ...listed(
      "Local branches with commits that could not be moved and are not here",
      replaced.branches,
    ),
    ...listed(
      "Stash entries that could not be moved and are not here",
      replaced.stashes,
    ),
    ...(replaced.lost === undefined
      ? []
      : [
          `Remote branches you had merged, pushed to or built on whose commits are gone from the repository, so what they held is not here: ${namesOf(replaced.lost)}.`,
        ]),
    ...(replaced.elsewhere === undefined
      ? []
      : [
          `Remote branches you had merged or built on that the repository still has but this branch does not, so what they brought is not all here; merge them again if you need it: ${namesOf(replaced.elsewhere)}.`,
        ]),
  ].join("\n");
}

function namesOf({ branches, count }: LostBranches): string {
  const more = count - branches.length;
  return branches.length === 0
    ? `${count} with a name that cannot be shown`
    : `${branches.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
}

/**
 * The line that tells the engine its `git stash list` is shorter than it
 * was, and why: some entries could not be carried, or git would not put
 * them back.
 */
export function stashInputLine(left: StashLeftOut): string {
  const why = [
    [left.ignored, "hold files .gitignore leaves out"],
    [
      left.overLimit,
      "were left out to keep the checkpoint under its size limit",
    ],
    [left.skipped, "were refused by git when put back"],
  ]
    .filter(([count]) => count !== 0)
    .map(([count, reason]) => `${count} ${reason}`);
  return `This session's workspace was restored from its last checkpoint, which could not bring back every git stash entry: ${why.join(", ")}. They are not in \`git stash list\` now and may need to be made again.`;
}

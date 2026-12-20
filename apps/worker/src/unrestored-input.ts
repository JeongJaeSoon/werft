import type { StashLeftOut } from "@werft-ai/contracts";

/**
 * The line a restored session's first input starts with: the engine finds
 * these paths gone and nothing else tells it why. Its names are those the
 * restore read back, which only take a shape that may be shown.
 */
export function unrestoredInputLine(unrestored: {
  count: number;
  paths: readonly string[];
}): string {
  const more = unrestored.count - unrestored.paths.length;
  const named =
    unrestored.paths.length === 0
      ? `${unrestored.count === 1 ? "1 file" : `${unrestored.count} files`} with a name that cannot be shown`
      : `${unrestored.paths.join(", ")}${more > 0 ? ` and ${more} more` : ""}`;
  return `This session's workspace was restored from its last checkpoint, which does not keep the paths .gitignore leaves out. These are not on disk now and may need to be made again (for example by installing dependencies or building again): ${named}.`;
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

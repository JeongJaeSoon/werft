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

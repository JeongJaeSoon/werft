/**
 * The remotes git would ask for objects the repository was cloned without.
 * None for a repository that holds everything its history names.
 */
export async function promisorRemotes(
  git: (args: string[]) => Promise<{ code: number; stdout: string }>,
): Promise<string[]> {
  const listed = await git([
    "config",
    "--get-regexp",
    "^(extensions\\.partialclone|remote\\..*\\.promisor)$",
  ]);
  if (listed.code !== 0) return [];
  return listed.stdout
    .split("\n")
    .filter((line) => line !== "")
    .map(
      (line) =>
        /^remote\.(.*)\.promisor(?: |$)/.exec(line)?.[1] ??
        line.slice("extensions.partialclone ".length),
    );
}

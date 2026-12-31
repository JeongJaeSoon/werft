import { CHECKPOINT_STASH_PREFIX } from "@werft-ai/runtime-core";

/** Runs git in the scratch repository and answers its stdout; throws on failure. */
type LightGit = (args: string[]) => Promise<string>;

type LightObjects = {
  /**
   * The remote's commits the history of the chain stops at, `needed` first,
   * named by the manifest: a chain is opened whole.
   */
  needs: string[];
  /** Every object the pack holds. */
  objects: string[];
  /** What the header lists: its own needs, and tips of the bundles this one builds on. */
  prerequisites: string[];
  /** `carried` and what this bundle added to it: the extras a later link leaves out. */
  carried: string[];
};

const lines = (text: string) => text.split("\n").filter((line) => line !== "");
const GIT_METADATA = /(^|\/)\.git(attributes|modules)$/;

/**
 * The objects of a bundle that leaves out what `remote` has. Besides the new
 * commits, folders and files (everything `names` reach that neither `remote`
 * nor `chain` do) it carries, so that a server with no remote can read it:
 * each needed commit and all its folders, the `.gitattributes` and
 * `.gitmodules` files git's fsck reads, and the needed side of every file
 * that differs in a `snapshot` that builds on it. The needed files each new
 * commit changed are there too, so the commit can be moved once the remote has
 * lost its base. What `carried` already holds is left out. `needed` are the
 * commits the chain already needs.
 *
 * `covered` are the commits a ref names that `remote` or `chain` already
 * has, which the bundle carries a tag over. Undefined when a prerequisite is
 * neither a tip of `chain` nor in the remote's history, which no server could
 * check the bundle against.
 *
 * An object the repository lacks is listed like any other. A workspace cloned
 * without old contents has some of those, which are to be downloaded before
 * the pack is written, and writing one fails while any is missing.
 */
export async function lightObjects(
  git: LightGit,
  input: {
    carried: ReadonlySet<string>;
    chain: readonly string[];
    covered: readonly string[];
    names: readonly string[];
    needed: readonly string[];
    remote: readonly string[];
    snapshot: string;
  },
): Promise<LightObjects | undefined> {
  const { chain, remote } = input;
  const negatives = ["--not", ...remote, ...chain];
  const objects = new Set(
    lines(
      await git([
        ...["rev-list", "--objects", "--missing=print"],
        ...[...input.names, ...negatives],
      ]),
      // Git marks one it lacks with a leading `?`.
    ).map((line) => line.replace(/^\?/, "").slice(0, 40)),
  );
  const boundary = lines(
    await git(["rev-list", "--boundary", ...input.names, ...negatives]),
  )
    .filter((line) => line.startsWith("-"))
    .map((line) => line.slice(1, 41));
  const prerequisites = [...new Set([...boundary, ...input.covered])];
  const needs = [...input.needed];
  for (const oid of prerequisites) {
    if (chain.includes(oid)) continue;
    const outside = await git(["rev-list", "-n", "1", oid, "--not", ...remote]);
    if (outside.trim() !== "") return undefined;
    if (!needs.includes(oid)) needs.push(oid);
  }
  const extras = new Set<string>();
  const files = new Set<string>();
  for (const need of needs) {
    extras.add(need);
    extras.add((await git(["rev-parse", `${need}^{tree}`])).trim());
    const listed = await git(["ls-tree", "-r", "-t", "-z", need]);
    for (const entry of listed.split("\0")) {
      const [info = "", path = ""] = entry.split("\t");
      const [, type, oid] = info.split(" ");
      if (oid === undefined) continue;
      if (type === "tree" || (type === "blob" && GIT_METADATA.test(path))) {
        extras.add(oid);
      } else if (type === "blob") files.add(oid);
    }
    // Every file would differ from another repository's, or an old branch's.
    const past = ["rev-list", "-n", "1", need, "--not", input.snapshot];
    if ((await git(past)).trim() !== "") continue;
    const changed = await git([
      "diff-tree",
      "-r",
      "--no-renames",
      "--no-abbrev",
      need,
      input.snapshot,
    ]);
    for (const line of lines(changed)) {
      const [mode = "", , oid = ""] = (line.split("\t")[0] ?? "").split(" ");
      // A submodule's commit is an object of another repository.
      if (mode !== ":000000" && mode !== ":160000") extras.add(oid);
    }
  }
  const raw = ["-r", "--raw", "--no-renames", "--no-abbrev"];
  // Not of merges, which would bring every file of the side they merged. A
  // stash entry is one as well, and is asked about apart.
  const steps = [
    ["log", "--format=", ...raw, "--no-merges", ...input.names, ...negatives],
    ...input.names
      .filter((name) => name.startsWith(CHECKPOINT_STASH_PREFIX))
      .map((stash) => ["diff-tree", ...raw, `${stash}^1`, `${stash}^0`]),
  ];
  for (const step of steps) {
    for (const line of lines(await git(step))) {
      const [, , before = "", after = ""] = line.split(/[ \t]/);
      // Every other file is among `objects`, or is a submodule's commit.
      if (files.has(before)) extras.add(before);
      if (files.has(after)) extras.add(after);
    }
  }
  const added = [...extras].filter((oid) => !input.carried.has(oid));
  return {
    carried: [...input.carried, ...added],
    needs,
    objects: [...new Set([...objects, ...added])],
    prerequisites,
  };
}

/** The bundle's v2 header, which git writes itself for `git bundle create`. */
export function bundleHeader(
  prerequisites: readonly string[],
  refs: ReadonlyArray<readonly [name: string, oid: string]>,
): string {
  return [
    "# v2 git bundle",
    ...prerequisites.map((oid) => `-${oid}`),
    ...refs.map(([name, oid]) => `${oid} ${name}`),
    "",
    "",
  ].join("\n");
}

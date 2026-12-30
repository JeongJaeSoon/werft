import { join } from "node:path";
import { required } from "./capture-checks.ts";
import { localGit } from "./checkpoint-restore.ts";
import { check } from "./workspace.ts";

type SessionCommit = {
  oid: string;
  parents: string[];
  tree: string;
  /** Name, email and date of the author, then of the committer. */
  people: string[];
  message: string;
};

export type MovedCommits = {
  /** The session's commits, by id. */
  commits: ReadonlyMap<string, SessionCommit>;
  /** Whether the remote still has a commit, asked before anything was moved. */
  onRemote: (commit: string) => boolean;
  /** Where a commit is now; undefined where it could not be moved. */
  movedTo: (commit: string) => string | undefined;
  /** The newest commit of a branch that could be moved, and where it is now. */
  landing: (tip: string) => { from: string; to: string };
};

const FIELDS = "%H %P %T %an %ae %ad %cn %ce %cd %B".replaceAll(" ", "%x00");
const FIELD_COUNT = 10;

/**
 * Makes the session's commits again on what the remote has now, where it lost
 * the commits they stood on, and puts them in the repository at `root`. Each
 * keeps its author, dates and message. One is moved only where its change
 * applies cleanly, so nothing is moved past a conflict.
 *
 * `repository` holds the checkpoint's commits, down to its `needs`. Those the
 * remote still has stay as they are. `foreign` are others' commits: one on top
 * of any that is gone moves onto what was below it, without what they changed.
 */
export async function moveCommits(input: {
  root: string;
  repository: string;
  tips: readonly string[];
  stashes: readonly string[];
  needs: readonly string[];
  /** The commit the remote has now in place of a need that is gone. */
  onto: (need: string) => string;
  foreign: ReadonlySet<string>;
  signal: AbortSignal;
}): Promise<MovedCommits> {
  const { root, repository, foreign, signal } = input;
  const cloned = join(root, ".git");
  const environment = {
    GIT_DIR: repository,
    GIT_ALTERNATE_OBJECT_DIRECTORIES: join(cloned, "objects"),
  };
  const git = localGit(root, signal, environment);
  const listed = await required(
    git([
      "log",
      "--topo-order",
      "--reverse",
      "--date=raw",
      `--format=${FIELDS}%x00`,
      ...new Set([...input.tips, ...input.stashes]),
    ]),
    "log",
  );
  const commits = new Map<string, SessionCommit>();
  const fields = listed.split("\0");
  for (let at = 0; at + FIELD_COUNT < fields.length; at += FIELD_COUNT) {
    const [oid = "", parents = "", tree = "", ...rest] = fields.slice(
      at,
      at + FIELD_COUNT,
    );
    const commit = {
      // git ends each record with a line break of its own.
      oid: oid.trim(),
      parents: parents.split(" ").filter((parent) => parent !== ""),
      tree,
      people: rest.slice(0, 6),
      message: rest[6] ?? "",
    };
    commits.set(commit.oid, commit);
  }
  const found = await required(
    localGit(root, signal, { GIT_DIR: cloned })(
      ["cat-file", "--batch-check=%(objecttype)"],
      { input: `${[...commits.keys()].join("\n")}\n` },
    ),
    "cat-file",
  );
  const kinds = found.split("\n");
  const present = new Set(
    [...commits.keys()].filter((_, at) => kinds[at] === "commit"),
  );
  const gone = (need: string) =>
    input.needs.includes(need) && !present.has(need);

  const stashed = new Set(
    input.stashes.flatMap((oid) => [oid, ...(commits.get(oid)?.parents ?? [])]),
  );
  const treeOf = async (commit: string) =>
    (
      await required(git(["rev-parse", `${commit}^{tree}`]), "rev-parse")
    ).trim();
  const moved = new Map<string, string>();
  const made = new Set<string>();

  const move = async (commit: SessionCommit): Promise<string | undefined> => {
    const { oid, message, people, tree } = commit;
    if (present.has(oid)) return oid;
    if (gone(oid)) return input.onto(oid);
    const [first, ...others] = commit.parents;
    if (first === undefined) return oid;
    if (foreign.has(oid)) return moved.get(first);
    // What a merge brought from there would come back as the session's own.
    if (
      others.some(
        (parent) =>
          !present.has(parent) && (gone(parent) || foreign.has(parent)),
      )
    ) {
      return undefined;
    }
    const parents: string[] = [];
    for (const parent of commit.parents) {
      const now = moved.get(parent);
      if (now === undefined) return undefined;
      if (!parents.includes(now)) parents.push(now);
    }
    if (parents.join() === commit.parents.join()) return oid;
    // Read with a byte lost, it could not be written as it was.
    if ([...people, message].some((text) => text.includes("\uFFFD"))) {
      return undefined;
    }
    const onto = parents[0] as string;
    const merged = await git([
      "merge-tree",
      "--write-tree",
      "--no-messages",
      `--merge-base=${first}`,
      "-X",
      "no-renames",
      onto,
      oid,
    ]);
    if (merged.code !== 0) return undefined;
    const newTree = merged.stdout.trim();
    // The remote has this change by now.
    if (
      others.length === 0 &&
      !stashed.has(oid) &&
      newTree === (await treeOf(onto)) &&
      tree !== (await treeOf(first))
    ) {
      return onto;
    }
    const [name = "", email = "", date = "", ...committer] = people;
    const written = await localGit(root, signal, {
      ...environment,
      GIT_AUTHOR_NAME: name,
      GIT_AUTHOR_EMAIL: email,
      GIT_AUTHOR_DATE: `@${date}`,
      GIT_COMMITTER_NAME: committer[0] ?? "",
      GIT_COMMITTER_EMAIL: committer[1] ?? "",
      GIT_COMMITTER_DATE: `@${committer[2]}`,
    })(["commit-tree", newTree, ...parents.flatMap((one) => ["-p", one])], {
      input: message,
    });
    if (written.code !== 0) return undefined;
    const now = written.stdout.trim();
    // A file neither the checkpoint nor the remote has any more.
    const whole = await git([
      ...["rev-list", "--objects", "--quiet", now, "--not", ...parents],
    ]);
    return whole.code === 0 ? now : undefined;
  };

  for (const commit of commits.values()) {
    signal.throwIfAborted();
    const now = await move(commit);
    if (now === undefined) continue;
    moved.set(commit.oid, now);
    if (!present.has(now) && !gone(commit.oid)) made.add(now);
  }

  if (made.size > 0) {
    const kept = [...commits.keys()].flatMap((oid) =>
      present.has(oid) ? [oid] : gone(oid) ? [input.onto(oid)] : [],
    );
    await check(
      git(
        [
          "pack-objects",
          "--quiet",
          "--revs",
          join(cloned, "objects", "pack", "pack"),
        ],
        {
          input: `${[...made, ...kept.map((oid) => `^${oid}`)].join("\n")}\n`,
        },
      ),
      "pack-objects",
    );
  }

  return {
    commits,
    onRemote: (commit) => present.has(commit),
    movedTo: (commit) => moved.get(commit),
    landing: (tip) => {
      // The oldest commit always has a place: it has no parent, or is a need.
      let from = tip;
      while (!moved.has(from)) from = commits.get(from)?.parents[0] as string;
      return { from, to: moved.get(from) as string };
    },
  };
}

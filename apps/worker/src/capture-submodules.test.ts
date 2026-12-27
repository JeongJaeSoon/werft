import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  restoreCheckpointTree,
  stageCheckpointBundle,
} from "./checkpoint-restore.ts";
import {
  captureWorkspace,
  type WorkspaceCapture,
  workspaceRefusal,
} from "./workspace-capture.ts";

let scratch: string;
let root: string;
let lib: string;
/** The commit the repository names for `vendor/lib`. */
let named: string;
/** The branch's commit the worker cloned. */
let pin: string;
const git = isolatedGit(() => scratch);

const commit = async (at: string, message: string, ...paths: string[]) => {
  await git(at, "add", "--", ...paths);
  await git(at, "commit", "--quiet", "-m", message);
  return (await git(at, "rev-parse", "HEAD")).trim();
};

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "werft-submodules-"));
  root = join(scratch, "workspace");
  lib = join(root, "vendor/lib");
  const source = join(scratch, "lib");
  await git(scratch, "init", "--quiet", "--initial-branch=main", source);
  await writeFile(join(source, "lib.txt"), "lib\n");
  await writeFile(join(source, ".gitignore"), "build\n");
  named = await commit(source, "lib", ".");
  await writeFile(join(source, "lib.txt"), "newer\n");
  await commit(source, "newer", ".");

  const origin = join(scratch, "origin");
  await git(scratch, "init", "--quiet", "--initial-branch=main", origin);
  await writeFile(
    join(origin, ".gitmodules"),
    `[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ${source}\n`,
  );
  await writeFile(join(origin, "a.txt"), "a\n");
  await git(
    origin,
    ...["update-index", "--add", "--cacheinfo", `160000,${named},vendor/lib`],
  );
  pin = await commit(origin, "app", ".gitmodules", "a.txt");
  await git(scratch, "clone", "--quiet", origin, root);
});

afterEach(async () => {
  await rm(scratch, { force: true, recursive: true });
});

const update = () =>
  git(
    root,
    ...["-c", "protocol.file.allow=always", "submodule", "--quiet"],
    ...["update", "--init"],
  );

const capture = (instructions: { commit: string } | undefined = undefined) =>
  captureWorkspace({
    root,
    bundlePath: join(scratch, "workspace.bundle"),
    signal: new AbortController().signal,
    keepBranches: true,
    writeIndex: true,
    writeStash: true,
    ...(instructions && { instructions }),
  });

async function captured(pinned?: { commit: string }) {
  const result = await capture(pinned);
  if (result.status !== "captured") throw new Error(result.reason);
  return result.capture;
}

async function reason() {
  const result = await capture();
  const early = await workspaceRefusal({
    root,
    signal: new AbortController().signal,
  });
  if (result.status === "captured") return undefined;
  expect(early).toBe(result.reason);
  return result.reason;
}

/** What the capture's snapshot names for `vendor/lib`. */
async function snapshot({ gitCommit }: WorkspaceCapture) {
  const into = await mkdtemp(join(scratch, "opened-"));
  await git(into, "init", "--quiet", "--bare");
  await git(
    into,
    ...["fetch", "--quiet", join(scratch, "workspace.bundle")],
    "refs/checkpoint/*:refs/checkpoint/*",
  );
  return (await git(into, "ls-tree", gitCommit, "vendor/lib"))
    .trim()
    .split(/\s+/)[2];
}

const LIB = "vendor/lib is a submodule";
const ADDED =
  "is a submodule (a git worktree or clone inside the workspace, once added, is one; a branch made with git switch -c in the workspace itself is not)";

describe("a submodule the repository came with", () => {
  test("is kept as its commit when it was never checked out", async () => {
    await writeFile(join(root, "a.txt"), "edited\n");
    const taken = await captured();
    expect(taken.submodules).toBeUndefined();
    expect(await snapshot(taken)).toBe(named);
  });

  test("is kept as its commit when it is checked out as it was given, and is said to come back empty", async () => {
    await update();
    await writeFile(join(lib, "build"), "ignored\n");
    await writeFile(join(root, "a.txt"), "edited\n");
    const taken = await captured();
    expect(taken.submodules).toEqual(["vendor/lib"]);
    expect(await snapshot(taken)).toBe(named);
  });

  test("moved on to another commit its remote has is kept at that one", async () => {
    await update();
    await git(lib, "checkout", "--quiet", "origin/main");
    const newer = (await git(lib, "rev-parse", "HEAD")).trim();
    expect(await reason()).toBe(
      `${LIB} checked out at another commit than the one the workspace has added, which a checkpoint cannot carry`,
    );
    await git(root, "add", "vendor/lib");
    expect(await snapshot(await captured())).toBe(newer);
    await commit(root, "bump", "vendor/lib");
    expect(await snapshot(await captured())).toBe(newer);
  });

  test("moved on and added comes back so from a checkpoint without the index", async () => {
    await update();
    await git(lib, "checkout", "--quiet", "origin/main");
    const newer = (await git(lib, "rev-parse", "HEAD")).trim();
    await git(root, "add", "vendor/lib");
    const { signal } = new AbortController();
    const taken = await captureWorkspace({
      root,
      bundlePath: join(scratch, "workspace.bundle"),
      signal,
      keepBranches: true,
    });
    if (taken.status !== "captured") throw new Error(taken.reason);
    const restored = join(scratch, "restored");
    await mkdir(restored);
    await restoreCheckpointTree({
      origin: null,
      root: restored,
      signal,
      staged: await stageCheckpointBundle({
        bundle: join(scratch, "workspace.bundle"),
        gitCommit: taken.capture.gitCommit,
        repository: join(scratch, "staged.git"),
        signal,
      }),
    });
    expect(await git(restored, "ls-files", "--stage", "vendor/lib")).toContain(
      newer,
    );
  });

  test("whose folder was deleted comes back deleted", async () => {
    await rm(lib, { recursive: true });
    expect(await snapshot(await captured())).toBeUndefined();
  });

  test("still counts as given on a clone with no branch of its remote, by the pinned commit", async () => {
    await git(root, "remote", "remove", "origin");
    await writeFile(join(root, "a.txt"), "edited\n");
    await commit(root, "own", "a.txt");
    expect(await reason()).toBe(`vendor/lib ${ADDED}`);
    expect(await snapshot(await captured({ commit: pin }))).toBe(named);
  });

  test("still counts as given once its remote starts over, by the checkpoint the session went on from", async () => {
    const restored = (await git(root, "rev-parse", "HEAD")).trim();
    await git(root, "remote", "remove", "origin");
    const empty = await git(
      root,
      ...["hash-object", "-w", "-t", "tree", "/dev/null"],
    );
    const unrelated = (
      await git(root, "commit-tree", "-m", "anew", empty.trim())
    ).trim();
    const refusal = (began: string[]) =>
      workspaceRefusal({
        root,
        signal: new AbortController().signal,
        instructions: { commit: unrelated },
        began,
      });
    expect(await refusal([])).toBe(`vendor/lib ${ADDED}`);
    expect(await refusal([restored])).toBeUndefined();
  });

  test("is refused with anything in it that would not come back", async () => {
    const changes: Array<[string, () => Promise<unknown>]> = [
      ["with changes in it", () => writeFile(join(lib, "lib.txt"), "edited\n")],
      ["with changes in it", () => writeFile(join(lib, "new.txt"), "new\n")],
      [
        "with changes in it",
        async () => {
          await git(lib, "update-index", "--assume-unchanged", "lib.txt");
          await writeFile(join(lib, "lib.txt"), "hidden\n");
        },
      ],
      [
        "with commits or stashes in it that its remote does not have",
        async () => {
          await writeFile(join(lib, "lib.txt"), "stashed\n");
          await git(lib, "stash", "push", "--quiet");
        },
      ],
      [
        "with commits or stashes in it that its remote does not have",
        async () => {
          await git(lib, "switch", "--quiet", "--create", "own");
          await writeFile(join(lib, "lib.txt"), "own\n");
          await commit(lib, "own", "lib.txt");
          await git(lib, "checkout", "--quiet", named);
        },
      ],
      [
        "with commits or stashes in it that its remote does not have",
        async () => {
          await writeFile(join(lib, "lib.txt"), "own\n");
          await commit(lib, "own", "lib.txt");
          await git(root, "add", "vendor/lib");
        },
      ],
      [
        "that git cannot read",
        async () => {
          await rm(join(lib, ".git"));
          await writeFile(join(lib, ".git"), "gitdir: nowhere\n");
        },
      ],
    ];
    for (const [why, change] of changes) {
      await git(root, "reset", "--quiet", "--hard");
      await rm(join(root, ".git/modules"), { force: true, recursive: true });
      await rm(lib, { force: true, recursive: true });
      await update();
      expect(await reason()).toBeUndefined();
      await change();
      expect(await reason()).toBe(
        `${LIB} ${why}, which a checkpoint cannot carry`,
      );
    }
  }, 60_000);

  test("is refused with files in the folder of one that is not checked out", async () => {
    await writeFile(join(lib, "note.txt"), "mine\n");
    expect(await reason()).toBe(
      `${LIB} that is not checked out, and there are files in its folder, which a checkpoint cannot carry`,
    );
  });

  test("is refused where its folder is a link", async () => {
    await rm(lib, { recursive: true });
    await symlink(scratch, lib);
    expect(await reason()).toBe(`${LIB} whose folder was replaced`);
  });

  test("is refused for what is in a submodule of its own", async () => {
    await update();
    const inner = join(lib, "inner");
    await git(scratch, "clone", "--quiet", join(scratch, "lib"), inner);
    await git(lib, "add", "inner");
    await git(lib, "commit", "--quiet", "-m", "inner");
    // As if its remote had it.
    await git(lib, "update-ref", "refs/remotes/origin/inner", "HEAD");
    await git(root, "add", "vendor/lib");
    expect((await captured()).submodules).toEqual(["vendor/lib"]);
    await writeFile(join(inner, "lib.txt"), "edited\n");
    expect(await reason()).toBe(
      `${LIB} with a submodule in it: inner is a submodule with changes in it, which a checkpoint cannot carry, which a checkpoint cannot carry`,
    );
  });

  test("runs nothing its config names, and asks no address", async () => {
    await update();
    const ran = join(scratch, "ran");
    const script = join(scratch, "script");
    await writeFile(script, `#!/bin/sh\necho "$0 $@" >> ${ran}\ncat\n`, {
      mode: 0o755,
    });
    await mkdir(join(scratch, "hooks"));
    for (const hook of ["post-index-change", "reference-transaction"]) {
      await symlink(script, join(scratch, "hooks", hook));
    }
    // Each its own filter: git hands what the capture turns off for the
    // workspace on to a git it starts in a submodule.
    for (const [at, filter, attributes] of [
      [root, "outer", join(root, ".git/info")],
      [lib, "inner", join(root, ".git/modules/vendor/lib/info")],
    ] as const) {
      await mkdir(attributes, { recursive: true });
      await writeFile(join(attributes, "attributes"), `* filter=${filter}\n`);
      for (const [key, value] of [
        ["core.fsmonitor", script],
        ["core.hooksPath", join(scratch, "hooks")],
        ["core.sshCommand", script],
        ["credential.helper", script],
        [`filter.${filter}.clean`, script],
        ["remote.origin.url", `ext::${script}`],
        ["submodule.vendor/lib.ignore", "none"],
        ["submodule.vendor/lib.url", `ext::${script}`],
        ["submodule.vendor/lib.update", `!${script}`],
      ] as const) {
        await git(at, "config", key, value);
      }
    }
    // Its stat data no longer says it is unchanged, so git reads it again.
    await writeFile(join(lib, "lib.txt"), "lib\n");
    await rm(ran, { force: true });

    expect((await captured()).submodules).toEqual(["vendor/lib"]);
    expect(existsSync(ran) ? await readFile(ran, "utf8") : "").toBe("");
  });
});

describe("a commit only a submodule has is refused", () => {
  const OWN = `with commits or stashes in it that its remote does not have, which a checkpoint cannot carry`;
  /** A commit in the submodule, and the workspace's own that names it, pushed. */
  const bumped = async () => {
    await update();
    await git(root, "switch", "--quiet", "--create", "feat");
    await writeFile(join(lib, "lib.txt"), "only here\n");
    const own = await commit(lib, "own", "lib.txt");
    await commit(root, "bump", "vendor/lib");
    await git(root, "push", "--quiet", "origin", "feat");
    return own;
  };

  test("once the workspace's own commit is on the remote", async () => {
    await bumped();
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    await git(lib, "push", "--quiet", "origin", "HEAD:refs/heads/own");
    expect(await reason()).toBeUndefined();
  });

  test("when the worker has fetched that commit from the remote since", async () => {
    await bumped();
    const fetched = (await git(root, "rev-parse", "HEAD")).trim();
    expect(await capture({ commit: fetched })).toMatchObject({
      status: "refused",
      reason: `${LIB} ${OWN}`,
    });
  });

  test("held by a tag alone", async () => {
    await update();
    await writeFile(join(lib, "lib.txt"), "tagged\n");
    await commit(lib, "tagged", "lib.txt");
    await git(lib, "tag", "keep");
    await git(lib, "checkout", "--quiet", named);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });

  test("held by nothing in it but another branch of the workspace", async () => {
    await bumped();
    await git(root, "switch", "--quiet", "main");
    await git(lib, "checkout", "--quiet", named);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });

  test("once its folder is emptied, or the workspace has no submodule", async () => {
    await bumped();
    await git(root, "submodule", "--quiet", "deinit", "--force", "--all");
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    await git(root, "rm", "--quiet", "vendor/lib");
    await commit(root, "without it");
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });

  test("in a repository the session made and added", async () => {
    const mine = join(root, "tools");
    await git(scratch, "init", "--quiet", "--initial-branch=main", mine);
    await writeFile(join(mine, "tool.txt"), "only here\n");
    await commit(mine, "tool", "tool.txt");
    await git(root, "switch", "--quiet", "--create", "feat");
    await commit(root, "add tools", "tools");
    await git(root, "push", "--quiet", "origin", "feat");
    expect(await reason()).toBe(`tools is a submodule ${OWN}`);
  });

  test("in a submodule of the submodule, checked out or not", async () => {
    await update();
    const inner = join(lib, "inner");
    await git(
      lib,
      ...["-c", "protocol.file.allow=always", "submodule", "--quiet", "add"],
      ...[join(scratch, "lib"), "inner"],
    );
    const bump = async (message: string) => {
      await commit(lib, message, "inner");
      await git(lib, "push", "--quiet", "origin", "HEAD:refs/heads/inner");
      await commit(root, message, "vendor/lib");
    };
    await bump("inner");
    expect(await reason()).toBeUndefined();
    await writeFile(join(inner, "lib.txt"), "deep\n");
    await commit(inner, "deep", "lib.txt");
    await bump("deep");
    expect(await reason()).toBe(
      `${LIB} with a submodule in it: inner is a submodule ${OWN}, which a checkpoint cannot carry`,
    );
    await git(lib, "submodule", "--quiet", "deinit", "--force", "--all");
    expect(await reason()).toBe(`vendor/lib/inner is a submodule ${OWN}`);
  });

  test("in one emptied out of a submodule that keeps its own repository", async () => {
    await rm(lib, { recursive: true });
    await git(scratch, "clone", "--quiet", join(scratch, "lib"), lib);
    await git(
      lib,
      ...["-c", "protocol.file.allow=always", "submodule", "--quiet", "add"],
      ...[join(scratch, "lib"), "inner"],
    );
    await commit(lib, "inner", "inner");
    await writeFile(join(lib, "inner/lib.txt"), "deep\n");
    await commit(join(lib, "inner"), "deep", "lib.txt");
    await git(lib, "submodule", "--quiet", "deinit", "--force", "--all");
    await git(lib, "push", "--quiet", "origin", "HEAD:refs/heads/inner");
    await git(root, "add", "vendor/lib");
    expect(await reason()).toBe(
      `${LIB} with a submodule in it: inner is a submodule ${OWN}, which a checkpoint cannot carry`,
    );
  });

  test("but not one the repository named before the session began", async () => {
    await update();
    // As if no branch of its remote had it any more.
    await git(lib, "symbolic-ref", "--delete", "refs/remotes/origin/HEAD");
    await git(lib, "update-ref", "-d", "refs/remotes/origin/main");
    await git(lib, "branch", "--quiet", "-D", "main");
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    expect(
      await workspaceRefusal({
        root,
        signal: new AbortController().signal,
        began: [undefined, null, pin],
      }),
    ).toBeUndefined();
  });
});

test("a submodule cloned in part is refused as it is, not completed first", async () => {
  await update();
  for (const [key, value] of [
    ["core.repositoryFormatVersion", "1"],
    ["extensions.partialClone", "origin"],
    ["remote.origin.promisor", "true"],
  ] as const) {
    await git(lib, "config", key, value);
  }
  const tree = (await git(lib, "rev-parse", "HEAD^{tree}")).trim();
  await rm(
    join(
      root,
      ".git/modules/vendor/lib/objects",
      tree.slice(0, 2),
      tree.slice(2),
    ),
  );
  expect(await reason()).toBe(
    `${LIB} that git cannot read, which a checkpoint cannot carry`,
  );
});

test("a submodule the session added is refused, committed or not", async () => {
  await git(
    root,
    ...["-c", "protocol.file.allow=always", "submodule", "--quiet", "add"],
    ...[join(scratch, "lib"), "own"],
  );
  expect(await reason()).toBe(`own ${ADDED}`);
  await git(root, "commit", "--quiet", "-m", "own");
  expect(await reason()).toBe(`own ${ADDED}`);
});

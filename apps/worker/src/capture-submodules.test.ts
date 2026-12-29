import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  type GitHttpServer,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import {
  RemoteAnswers,
  RemoteWaits,
  type SubmoduleRemotes,
} from "./capture-submodule-remotes.ts";
import {
  restoreCheckpointTree,
  stageCheckpointBundle,
} from "./checkpoint-restore.ts";
import {
  captureWorkspace,
  type WorkspaceCapture,
  workspaceRefusal,
} from "./workspace-capture.ts";

// Each runs git some hundred times over.
setDefaultTimeout(60_000);

let scratch: string;
let root: string;
let lib: string;
/** The commit the repository names for `vendor/lib`. */
let named: string;
/** The branch's commit the worker cloned. */
let pin: string;
/** Serves the submodule's repository, and takes pushes to it. */
let server: GitHttpServer;
/** Whether the submodule's remote answers at all; a function answers itself. */
let answers: boolean | ((url: URL) => Response | undefined);
/** What the claim gave the session, for the capture to reach remotes by. */
let submodules: SubmoduleRemotes;
/** The address of the submodule's repository. */
let address: string;
const git = isolatedGit(() => scratch);

const commit = async (at: string, message: string, ...paths: string[]) => {
  await git(at, "add", "--", ...paths);
  await git(at, "commit", "--quiet", "-m", message);
  return (await git(at, "rev-parse", "HEAD")).trim();
};

const unauthorized = () =>
  new Response("", {
    status: 401,
    headers: { "www-authenticate": 'Basic realm="git"' },
  });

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
  answers = true;
  submodules = undefined;
  server = await startGitHttpServer({
    push: true,
    intercept: ({ url }) => {
      if (typeof answers === "function") return answers(new URL(url));
      return answers ? undefined : unauthorized();
    },
  });
  address = `${server.origin}/lib.git`;
  await git(
    scratch,
    ...["clone", "--quiet", "--bare", source, join(server.root, "lib.git")],
  );

  const origin = join(scratch, "origin");
  await git(scratch, "init", "--quiet", "--initial-branch=main", origin);
  await writeFile(
    join(origin, ".gitmodules"),
    `[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ${address}\n`,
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
  await server.stop();
  await rm(scratch, { force: true, recursive: true });
});

const update = () => git(root, "submodule", "--quiet", "update", "--init");

const capture = (
  instructions: { commit: string } | undefined = undefined,
  began: string[] = [],
) =>
  captureWorkspace({
    began,
    root,
    bundlePath: join(scratch, "workspace.bundle"),
    signal: new AbortController().signal,
    keepBranches: true,
    writeIndex: true,
    writeStash: true,
    submodules,
    ...(instructions && { instructions }),
  });

async function captured(pinned?: { commit: string }) {
  const result = await capture(pinned);
  if (result.status !== "captured") throw new Error(result.reason);
  return result.capture;
}

/** What people are told of the last refusal `reason` read. */
let cause: unknown;

async function reason() {
  const result = await capture();
  cause = result.status === "captured" ? undefined : result.cause;
  const early = await workspaceRefusal({
    root,
    signal: new AbortController().signal,
    submodules,
  });
  if (result.status === "captured") {
    expect(early).toBeUndefined();
    return undefined;
  }
  // The early one is for the log, which names no path.
  expect(early).toBe(result.logged ?? result.reason);
  expect(early).not.toMatch(/vendor|inner|own is/);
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
const OWN =
  "with commits or stashes in it that its remote does not have, which a checkpoint cannot carry";
const UNASKED =
  "with commits in it that its remote, which did not answer, may not have, which a checkpoint cannot carry";
const ADDED =
  "is a submodule (a git worktree or clone inside the workspace, once added, is one; a branch made with git switch -c in the workspace itself is not)";

describe("a submodule the repository came with", () => {
  test("is kept as its commit when it was never checked out", async () => {
    await writeFile(join(root, "a.txt"), "edited\n");
    const taken = await captured();
    expect(taken.submodules?.filled).toEqual([]);
    expect(await snapshot(taken)).toBe(named);
  });

  test("is kept as its commit when it is checked out as it was given, and is said to come back empty", async () => {
    await update();
    await writeFile(join(lib, "build"), "ignored\n");
    await writeFile(join(root, "a.txt"), "edited\n");
    const taken = await captured();
    expect(taken.submodules?.filled).toEqual(["vendor/lib"]);
    expect(await snapshot(taken)).toBe(named);
  });

  test("moved on to another commit its remote has is kept at that one", async () => {
    await update();
    await git(lib, "checkout", "--quiet", "origin/main");
    const newer = (await git(lib, "rev-parse", "HEAD")).trim();
    expect(await reason()).toBe(
      `${LIB} checked out at another commit than the one the workspace has added, which a checkpoint cannot carry`,
    );
    expect(cause).toEqual({ kind: "submodule_moved", path: "vendor/lib" });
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
    const refusal = (went: { restored?: string } = {}) =>
      workspaceRefusal({
        root,
        signal: new AbortController().signal,
        instructions: { commit: unrelated },
        ...went,
      });
    expect(await refusal()).toBe(`… ${ADDED}`);
    expect(await refusal({ restored })).toBeUndefined();
    // That it named a commit is no word that the submodule's remote has it.
    await update();
    await writeFile(join(lib, "lib.txt"), "only here\n");
    await commit(lib, "own", "lib.txt");
    const own = await commit(root, "bump", "vendor/lib");
    expect(await refusal({ restored: own })).toBe(`… is a submodule ${OWN}`);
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
    const kinds: Record<string, string> = {
      "with changes in it": "submodule_changed",
      "with commits or stashes in it that its remote does not have":
        "submodule_unpushed",
      "that git cannot read": "submodule_folder",
    };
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
      expect(cause).toEqual({ kind: kinds[why], path: "vendor/lib" });
    }
  });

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
    await git(scratch, "clone", "--quiet", address, inner);
    await git(lib, "add", "inner");
    await git(lib, "commit", "--quiet", "-m", "inner");
    await git(lib, "push", "--quiet", "origin", "HEAD:refs/heads/inner");
    await git(root, "add", "vendor/lib");
    expect((await captured()).submodules?.filled).toEqual(["vendor/lib"]);
    await writeFile(join(inner, "lib.txt"), "edited\n");
    expect(await reason()).toBe(
      `${LIB} with a submodule in it: inner is a submodule with changes in it, which a checkpoint cannot carry, which a checkpoint cannot carry`,
    );
    expect(cause).toEqual({
      kind: "submodule_changed",
      path: "vendor/lib/inner",
    });
  });

  test("runs nothing its config names, and no ssh, to ask its remote", async () => {
    await update();
    await git(lib, "tag", "keep");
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
        ["remote.origin.uploadpack", script],
        ["submodule.vendor/lib.ignore", "none"],
        ["submodule.vendor/lib.url", `ext::${script}`],
        ["submodule.vendor/lib.update", `!${script}`],
      ] as const) {
        await git(at, "config", key, value);
      }
    }
    // Its stat data no longer says it is unchanged, so git reads it again.
    await writeFile(join(lib, "lib.txt"), "lib\n");
    const runsNothing = async <T>(work: () => Promise<T>) => {
      await rm(ran, { force: true });
      const result = await work();
      expect(existsSync(ran) ? await readFile(ran, "utf8") : "").toBe("");
      return result;
    };

    expect((await runsNothing(captured)).submodules?.filled).toEqual([
      "vendor/lib",
    ]);
    // Its remote wants a password, which only the config could give.
    answers = false;
    expect(await runsNothing(reason)).toBe(`${LIB} ${UNASKED}`);
    expect(cause).toEqual({
      kind: "submodule_remote_silent",
      path: "vendor/lib",
    });
    await git(lib, "config", "remote.origin.url", `ext::${script}`);
    expect(await runsNothing(reason)).toBe(`${LIB} ${OWN}`);
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await symlink(script, join(bin, "ssh"));
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path}`;
    try {
      for (const url of ["git@git.test:lib.git", "ssh://git@git.test/lib"]) {
        await git(lib, "config", "remote.origin.url", url);
        expect(await runsNothing(reason)).toBe(`${LIB} ${UNASKED}`);
      }
    } finally {
      process.env.PATH = path;
    }
    // With only what the repository names left in it, there is nothing to ask.
    await git(lib, "update-ref", "-d", "refs/heads/main");
    server.requests.length = 0;
    expect(await runsNothing(() => capture(undefined, [pin]))).toMatchObject({
      status: "captured",
    });
    expect(server.requests).toEqual([]);
  });

  test("is asked of a repository of the session's by the route the claim gives it", async () => {
    const access = { kind: "egress_token" as const, token: randomUUID() };
    await mkdir(join(server.root, "repository/lib"), { recursive: true });
    await symlink(
      join(server.root, "lib.git"),
      join(server.root, "repository/lib/.git"),
    );
    await released();
    await update();
    answers = ({ pathname }) =>
      pathname.startsWith("/repository/lib/.git/") ? undefined : unauthorized();
    expect(await reason()).toBe(`${LIB} ${UNASKED}`);
    const attached = (url: string) => ({
      workspace: {
        repository: null,
        additional_repositories: [{ id: "lib", url, branch: "main", access }],
      },
      repositoryTransport: () => server.origin,
    });
    // Another repository of the same host, whose route would answer for it.
    submodules = attached(`${server.origin}/fork.git`);
    expect(await reason()).toBe(`${LIB} ${UNASKED}`);
    submodules = attached(address);
    expect(await reason()).toBeUndefined();
    await git(lib, "remote", "set-url", "origin", address.slice(0, -4));
    expect(await reason()).toBeUndefined();
    // What the session's own git is told of the route has no part in it.
    submodules.workspace = { repository: null };
    await git(
      lib,
      ...["config", `url.${server.origin}/repository/lib/.git.insteadOf`],
      `${server.origin}/none`,
    );
    expect(await reason()).toBe(`${LIB} ${UNASKED}`);
  });

  test("is asked over https where its remote has moved there, and over nothing else", async () => {
    await update();
    let reached = 0;
    const moved = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          reached += 1;
          socket.end();
        },
        data() {},
      },
    });
    try {
      for (const [scheme, times] of [
        ["ftp", 0],
        ["https", 1],
      ] as const) {
        answers = ({ pathname, search }) =>
          Response.redirect(
            `${scheme}://127.0.0.1:${moved.port}${pathname}${search}`,
            301,
          );
        reached = 0;
        expect(await capture()).toMatchObject({
          status: "refused",
          reason: `${LIB} ${UNASKED}`,
        });
        expect(Math.min(reached, 1)).toBe(times);
      }
    } finally {
      moved.stop(true);
    }
  });

  test("is kept once a branch of its remote has moved on, but not once it has started over", async () => {
    const source = join(scratch, "lib");
    await git(source, "checkout", "--quiet", "-b", "gone");
    await writeFile(join(source, "gone.txt"), "gone\n");
    await commit(source, "gone", "gone.txt");
    await git(source, "push", "--quiet", address, "gone");
    await update();
    await git(source, "push", "--quiet", "--delete", address, "gone");
    await git(source, "checkout", "--quiet", "main");
    await writeFile(join(source, "lib.txt"), "newest\n");
    await commit(source, "newest", "lib.txt");
    await git(source, "push", "--quiet", address, "main");
    // What a save has asked goes for the commits it asked it for, and no other.
    const { signal } = new AbortController();
    submodules = new RemoteAnswers(undefined, signal);
    expect(await capture()).toMatchObject({ status: "captured" });
    const asked = server.requests.length;
    expect(await capture()).toMatchObject({ status: "captured" });
    expect(server.requests).toHaveLength(asked);
    await git(lib, "branch", "--quiet", "again", "origin/gone");
    expect(await capture()).toMatchObject({ status: "refused" });
    await git(lib, "branch", "--quiet", "-D", "again");
    submodules = undefined;
    const temporary = process.env.TMPDIR;
    const into = await mkdtemp(join(scratch, "tmp-"));
    process.env.TMPDIR = into;
    try {
      expect(await reason()).toBeUndefined();
      expect(await readdir(into)).toEqual([]);
    } finally {
      if (temporary === undefined) delete process.env.TMPDIR;
      else process.env.TMPDIR = temporary;
    }
    // The same with no more history fetched than its remote's last commit,
    // and a branch merged since that began before it.
    await rm(join(root, ".git/modules"), { force: true, recursive: true });
    await rm(lib, { force: true, recursive: true });
    await git(
      root,
      ...["submodule", "--quiet", "update", "--init", "--depth", "1"],
    );
    await git(source, "checkout", "--quiet", "-b", "side", "main~1");
    await writeFile(join(source, "side.txt"), "side\n");
    await commit(source, "side", "side.txt");
    await git(source, "checkout", "--quiet", "main");
    await git(source, "merge", "--quiet", "--no-ff", "--no-edit", "side");
    await git(source, "push", "--quiet", address, "main");
    expect(await capture(undefined, [pin])).toMatchObject({
      status: "captured",
    });
    await git(source, "checkout", "--quiet", "--orphan", "anew");
    await commit(source, "anew", "lib.txt");
    await git(source, "push", "--quiet", "--force", address, "anew:main");
    expect(await capture(undefined, [pin])).toMatchObject({
      status: "refused",
      reason: `${LIB} ${OWN}`,
    });
  });

  /** A commit the submodule's remote has on no branch, only as the tag `v1`. */
  const released = async () => {
    const source = join(scratch, "lib");
    await git(source, "checkout", "--quiet", "--detach", named);
    await writeFile(join(source, "lib.txt"), "released\n");
    const oid = await commit(source, "released", "lib.txt");
    await git(source, "tag", "--annotate", "--message=v1", "v1");
    await git(source, "push", "--quiet", address, "v1");
    return oid;
  };

  test("is kept at a tag of its remote's when only that commit was fetched", async () => {
    await git(
      root,
      ...["update-index", "--cacheinfo"],
      `160000,${await released()},vendor/lib`,
    );
    await git(
      root,
      ...["submodule", "--quiet", "update", "--init", "--depth", "1"],
    );
    expect(await git(lib, "tag")).toBe("");
    expect(await reason()).toBeUndefined();
  });

  test("is kept with tags its remote has on no branch, for as long as it has them", async () => {
    await git(
      scratch,
      ...["clone", "--quiet", "--bare", address],
      join(server.root, "fork.git"),
    );
    await released();
    await update();
    expect(await git(lib, "tag")).toBe("v1\n");
    expect(await reason()).toBeUndefined();
    const fork = `${server.origin}/fork.git`;
    await git(lib, "remote", "set-url", "origin", fork);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    // Either of its remotes will do.
    await git(lib, "remote", "add", "upstream", address);
    expect(await reason()).toBeUndefined();
    await git(lib, "remote", "remove", "upstream");
    await git(lib, "remote", "set-url", "origin", address);

    await writeFile(join(lib, "lib.txt"), "tagged\n");
    await commit(lib, "tagged", "lib.txt");
    await git(lib, "tag", "v2");
    await git(lib, "checkout", "--quiet", named);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    answers = false;
    expect(await reason()).toBe(`${LIB} ${UNASKED}`);
    answers = true;
    await git(lib, "push", "--quiet", "origin", "v2");
    expect(await reason()).toBeUndefined();
    await git(lib, "push", "--quiet", "origin", ":refs/tags/v2");
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    await git(lib, "push", "--quiet", "origin", "v2");
    // Of the same name, but another commit.
    await writeFile(join(lib, "lib.txt"), "moved\n");
    await commit(lib, "moved", "lib.txt");
    await git(lib, "tag", "--force", "v2");
    await git(lib, "checkout", "--quiet", named);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });
});

describe("a commit only a submodule has is refused", () => {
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
    const own = await bumped();
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    // Nor by a file that says a commit of the remote's builds on it.
    const grafts = join(root, ".git/modules/vendor/lib/info/grafts");
    const theirs = (await git(lib, "rev-parse", "origin/main")).trim();
    await writeFile(grafts, `${theirs} ${own}\n`);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    await rm(grafts);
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

  test("when the remote that has it is a folder here", async () => {
    await bumped();
    await git(lib, "push", "--quiet", "origin", "HEAD:refs/heads/own");
    await git(lib, "tag", "keep");
    const bare = join(server.root, "lib.git");
    for (const url of [bare, `file://${bare}`, "../lib.git", "lib.git"]) {
      await git(lib, "remote", "set-url", "origin", url);
      expect(await reason()).toBe(`${LIB} ${OWN}`);
    }
    await git(lib, "remote", "set-url", "origin", address);
    expect(await reason()).toBeUndefined();
    // Fetched from the folder, and then only the address says otherwise.
    const folder = join(scratch, "folder.git");
    await git(scratch, "clone", "--quiet", "--bare", bare, folder);
    await git(bare, "update-ref", "-d", "refs/heads/own");
    await git(lib, "remote", "set-url", "origin", folder);
    await git(lib, "fetch", "--quiet", "origin");
    await git(lib, "remote", "set-url", "origin", address);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });

  test("held by nothing in it but a stash of the workspace, whichever it is", async () => {
    await update();
    await writeFile(join(lib, "lib.txt"), "only here\n");
    await commit(lib, "own", "lib.txt");
    const putAside = async (contents: string) => {
      // A submodule alone is no change to `git stash`.
      await writeFile(join(root, "a.txt"), contents);
      await git(root, "stash", "push", "--quiet");
    };
    const own = (await git(lib, "rev-parse", "HEAD")).trim();
    await git(root, "add", "vendor/lib");
    await putAside("first\n");
    await git(lib, "checkout", "--quiet", named);
    await putAside("later\n");
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    await git(root, "stash", "clear");
    expect(await reason()).toBeUndefined();
    // Only what was staged names it.
    await git(
      root,
      ...["update-index", "--cacheinfo", `160000,${own},vendor/lib`],
    );
    await rm(lib, { recursive: true });
    await writeFile(lib, "a file instead\n");
    await putAside("first\n");
    await putAside("later\n");
    expect(await git(root, "ls-tree", "stash@{1}", "vendor/lib")).toContain(
      "blob",
    );
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });

  test("held by nothing in it but another branch of the workspace", async () => {
    await bumped();
    await git(root, "switch", "--quiet", "main");
    await git(lib, "checkout", "--quiet", named);
    expect(await reason()).toBe(`${LIB} ${OWN}`);
  });

  test("once its folder is emptied, and is named once the workspace has no submodule", async () => {
    const own = await bumped();
    await git(root, "submodule", "--quiet", "deinit", "--force", "--all");
    expect(await reason()).toBe(`${LIB} ${OWN}`);
    // Its own files are saved then, and it is said what may be lost.
    await git(root, "rm", "--quiet", "vendor/lib");
    await commit(root, "without it");
    const left = async () => (await captured()).submodules;
    for (const said of [true, false]) {
      answers = said;
      expect(await reason()).toBeUndefined();
      expect(await left()).toEqual({ filled: [], lost: ["vendor/lib"] });
    }
    answers = true;
    const kept = join(root, ".git/modules/vendor/lib");
    await git(
      root,
      ...[`--git-dir=${kept}`, `--work-tree=${kept}`, "push", "--quiet"],
      ...[address, `${own}:refs/heads/own`],
    );
    expect(await left()).toEqual({ filled: [], lost: [] });
    await rm(join(kept, "refs"), { recursive: true });
    expect(await left()).toEqual({ filled: [], lost: ["vendor/lib"] });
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
    await git(lib, "submodule", "--quiet", "add", address, "inner");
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
    await git(scratch, "clone", "--quiet", address, lib);
    await git(lib, "submodule", "--quiet", "add", address, "inner");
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
    // No branch of its remote has it any more.
    await git(lib, "branch", "--quiet", "-D", "main");
    await git(join(server.root, "lib.git"), "update-ref", "-d", "HEAD");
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

test("remotes that stay silent are waited for together, in one save and over all of them", async () => {
  let asked = 0;
  const silent = await startGitHttpServer({
    intercept: () => {
      asked += 1;
      return new Promise<Response>(() => {});
    },
  });
  try {
    const { signal } = new AbortController();
    const waits = new RemoteWaits({
      saveMs: 1500,
      allMs: 2200,
      withinMs: 5000,
    });
    const save = async () => {
      const remotes = new RemoteAnswers(undefined, signal, waits);
      const began = performance.now();
      asked = 0;
      for (const names of [["one", "two"], ["three"]]) {
        const said = await Promise.all(
          names.map((name) => remotes.tips(`${silent.origin}/${name}`)),
        );
        expect(said.every((tips) => tips === undefined)).toBe(true);
      }
      return { asked, ms: performance.now() - began };
    };
    // The third is not asked, nor any once the saves have waited their share.
    expect(await save()).toMatchObject({ asked: 2 });
    expect((await save()).ms).toBeLessThan(1500);
    expect(await save()).toMatchObject({ asked: 0 });
    await Bun.sleep(5000);
    expect(await save()).toMatchObject({ asked: 2 });
  } finally {
    await silent.stop();
  }
});

test("a submodule cloned in part is refused as it is, not completed first", async () => {
  // From a folder it comes with each object in a file of its own.
  await git(root, "submodule", "--quiet", "init");
  await git(root, "config", "submodule.vendor/lib.url", join(scratch, "lib"));
  await git(
    root,
    ...["-c", "protocol.file.allow=always", "submodule", "--quiet", "update"],
  );
  await git(lib, "remote", "set-url", "origin", address);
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
  await git(root, "submodule", "--quiet", "add", address, "own");
  expect(await reason()).toBe(`own ${ADDED}`);
  await git(root, "commit", "--quiet", "-m", "own");
  expect(await reason()).toBe(`own ${ADDED}`);
});

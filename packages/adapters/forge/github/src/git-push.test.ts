import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, readdir, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { GitPushInput } from "@werft-ai/platform";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
import {
  type GitHttpServer,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import {
  createGitPusher,
  parseLsRemote,
  workflowsPermissionRefused,
} from "./git-push.ts";

describe("parseLsRemote", () => {
  test("reads HEAD's symref and each ref's commit", () => {
    const sha = "c".repeat(40);
    expect(
      parseLsRemote(
        `ref: refs/heads/main\tHEAD\n${sha}\tHEAD\n${sha}\trefs/heads/agent/x\n`,
      ),
    ).toEqual({
      head: "refs/heads/main",
      refs: new Map([
        ["HEAD", sha],
        ["refs/heads/agent/x", sha],
      ]),
    });
  });
});

describe("workflowsPermissionRefused", () => {
  const ref = "refs/heads/agent/x";
  test("reads GitHub's refusal of a workflow change without the workflows permission", () => {
    expect(
      workflowsPermissionRefused(
        `To https://github.com/acme/app.git\n!\t${"c".repeat(40)}:${ref}\t[remote rejected] (refusing to allow a GitHub App to create or update workflow \`.github/workflows/x.yml\` without \`workflows\` permission)\nDone\n`,
      ),
    ).toBe(true);
  });

  test("an ordinary rejection is not one", () => {
    for (const stdout of [
      `!\t${"c".repeat(40)}:${ref}\t[rejected] (non-fast-forward)\n`,
      `!\t${"c".repeat(40)}:${ref}\t[remote rejected] (pre-receive hook declined)\n`,
      // The phrase alone, outside a refused ref's line, is not GitHub's.
      `=\t${ref}\t[up to date]\nwithout \`workflows\` permission\n`,
      "",
    ]) {
      expect(workflowsPermissionRefused(stdout)).toBe(false);
    }
  });
});

describe("a push of a light checkpoint", () => {
  let root: string;
  let server: GitHttpServer;
  let work: string;
  /** The remote's history, the session's base on it, and the session's commit. */
  let older: string;
  let base: string;
  let head: string;
  /** The light bundle's objects: the session's, and the base's commit and folder. */
  let carried: string[];
  /** What the session cloned from, and its commit on top, in a repository of their own. */
  let otherTip: string;
  let otherBundle: string[];
  let remotes = 0;

  async function git(cwd: string, ...args: string[]): Promise<string> {
    const handle = Bun.spawn(["git", ...args], {
      cwd,
      env: {
        ...process.env,
        GIT_AUTHOR_EMAIL: "test@example.invalid",
        GIT_AUTHOR_NAME: "Test",
        GIT_COMMITTER_EMAIL: "test@example.invalid",
        GIT_COMMITTER_NAME: "Test",
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
      },
      stderr: "pipe",
      stdout: "pipe",
    });
    const [exitCode, stderr, stdout] = await Promise.all([
      handle.exited,
      new Response(handle.stderr).text(),
      new Response(handle.stdout).text(),
    ]);
    if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return stdout.trim();
  }
  const objectsOf = async (...revisions: string[]) =>
    (await git(work, "rev-list", "--objects", ...revisions))
      .split("\n")
      .map((line) => line.slice(0, 40));

  /** A git bundle's bytes as a light capture writes them: a pack under a header by hand. */
  async function lightBundle(
    objects: readonly string[],
    ref: [name: string, oid: string],
  ): Promise<Buffer> {
    const handle = Bun.spawn(
      ["git", "pack-objects", "--stdout", "--delta-base-offset"],
      {
        cwd: work,
        stderr: "ignore",
        stdin: new Blob([`${objects.join("\n")}\n`]),
        stdout: "pipe",
      },
    );
    const pack = Buffer.from(await new Response(handle.stdout).arrayBuffer());
    const header = `# v2 git bundle\n-${base}\n${ref[1]} ${ref[0]}\n\n`;
    return Buffer.concat([Buffer.from(header), pack]);
  }

  /** A served repository holding `commit`, with its own history. */
  async function serve(commit: string): Promise<string> {
    remotes += 1;
    const name = `remote-${remotes}`;
    const bare = join(server.root, `${name}.git`);
    await git(root, "init", "--quiet", "--bare", "--initial-branch=main", bare);
    await git(work, "push", "--quiet", bare, `${commit}:refs/heads/main`);
    return name;
  }

  async function inputFor(
    name: string,
    bundle: Buffer,
    commit: string,
    remoteBase: GitPushInput["remoteBase"],
  ): Promise<GitPushInput> {
    const directory = await mkdtemp(join(root, "push-"));
    const path = join(directory, "push-0.bundle");
    await writeFile(path, bundle);
    return {
      directory,
      bundles: [path],
      commit,
      deadline: Date.now() + 60_000,
      stillAllowed: async () => true,
      headers: [],
      ref: `refs/heads/agent/${name}`,
      remoteUrl: `${server.origin}/${name}.git`,
      ...(remoteBase === undefined ? {} : { remoteBase }),
    };
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "git-push-light-"));
    server = await startGitHttpServer({ push: true });
    work = join(root, "work");
    await mkdir(work);
    await git(work, "init", "--quiet", "--initial-branch=main");
    await writeFile(join(work, "untouched.txt"), "only the remote has this\n");
    await git(work, "add", "-A");
    await git(work, "commit", "--quiet", "-m", "the remote's history");
    older = await git(work, "rev-parse", "HEAD");
    await writeFile(join(work, "c.txt"), "three\n");
    await git(work, "add", "-A");
    await git(work, "commit", "--quiet", "-m", "where the session started");
    base = await git(work, "rev-parse", "HEAD");
    await writeFile(join(work, "n.txt"), "new\n");
    await git(work, "add", "-A");
    await git(work, "commit", "--quiet", "-m", "local");
    head = await git(work, "rev-parse", "HEAD");
    const baseBlob = await git(work, "rev-parse", `${base}:c.txt`);
    // Without what the remote has: its history, and the files it holds.
    carried = (await objectsOf(head, "--not", older)).filter(
      (oid) => oid !== baseBlob,
    );

    // Another repository, whose own history the session also fetched.
    const other = join(root, "other");
    await mkdir(other);
    await git(other, "init", "--quiet", "--initial-branch=main");
    await writeFile(join(other, "o.txt"), "the other repository\n");
    await git(other, "add", "-A");
    await git(other, "commit", "--quiet", "-m", "other");
    await git(work, "fetch", "--quiet", other, "main:refs/heads/other");
    await git(work, "switch", "--quiet", "other");
    await writeFile(join(work, "o.txt"), "the other repository\nchanged\n");
    await git(work, "commit", "--quiet", "-am", "the session's change");
    otherTip = await git(work, "rev-parse", "HEAD");
    otherBundle = [
      ...(await objectsOf(otherTip)),
      base,
      await git(work, "rev-parse", `${base}^{tree}`),
    ];
  });
  afterAll(async () => {
    await server.stop();
    await rm(root, { force: true, recursive: true });
  });

  test("pushes a light checkpoint's commits and nothing the remote already has", async () => {
    expect(carried).not.toContain(older);
    const name = await serve(base);
    const input = await inputFor(
      name,
      await lightBundle(carried, ["refs/heads/main", head]),
      head,
      { commits: [base], fetch: true, needs: [base] },
    );
    const remote = join(server.root, `${name}.git`);
    // Keeps what the push sends as a pack of its own, to be listed below.
    await git(remote, "config", "receive.unpackLimit", "1");
    expect(
      await createGitPusher({ scanner: inProcessPushScanner() }).push(input),
    ).toEqual({
      status: "pushed",
      previousCommit: null,
    });
    expect(await git(remote, "rev-parse", input.ref)).toBe(head);
    const packs = join(remote, "objects", "pack");
    const sent: string[] = [];
    for (const file of await readdir(packs)) {
      if (!file.endsWith(".idx")) continue;
      const listed = await git(remote, "verify-pack", "-v", join(packs, file));
      sent.push(...(listed.match(/^[0-9a-f]{40}(?= )/gm) ?? []));
    }
    expect(sent.sort()).toEqual((await objectsOf(head, "--not", base)).sort());
    // The remote's own history stands under the new commit, whole.
    await git(remote, "rev-list", "--objects", head);
    await git(remote, "cat-file", "-e", older);
  }, 30_000);

  test("pushes a branch of an additional repository without the session's base", async () => {
    // The other repository's history is in the bundle, the session's base is not.
    const name = await serve(await git(work, "rev-parse", "other~1"));
    const input = await inputFor(
      name,
      await lightBundle(otherBundle, ["refs/heads/other", otherTip]),
      otherTip,
      { commits: [base], fetch: false, needs: [base] },
    );
    expect(
      await createGitPusher({ scanner: inProcessPushScanner() }).push(input),
    ).toEqual({
      status: "pushed",
      previousCommit: null,
    });
    const remote = join(server.root, `${name}.git`);
    expect(await git(remote, "rev-parse", input.ref)).toBe(otherTip);
    await expect(git(remote, "cat-file", "-e", base)).rejects.toThrow();
  }, 30_000);

  test("refuses with push_failed when the remote no longer has the base", async () => {
    // `head` is a commit the remote never held, first or after one it has.
    for (const commits of [[head], [base, head]]) {
      const name = await serve(base);
      const result = await createGitPusher({
        scanner: inProcessPushScanner(),
      }).push(
        await inputFor(
          name,
          await lightBundle(carried, ["refs/heads/main", head]),
          head,
          { commits, fetch: true, needs: [base] },
        ),
      );
      expect(result).toMatchObject({
        status: "refused",
        refusal: "push_failed",
      });
      const remote = join(server.root, `${name}.git`);
      await expect(
        git(remote, "rev-parse", `refs/heads/agent/${name}`),
      ).rejects.toThrow();
    }
  }, 30_000);

  test("fetches a base only by its commit id", async () => {
    const name = await serve(base);
    const result = await createGitPusher({
      scanner: inProcessPushScanner(),
    }).push(
      await inputFor(
        name,
        await lightBundle(carried, ["refs/heads/main", head]),
        head,
        // A name the remote would answer to.
        { commits: ["refs/heads/main"], fetch: true, needs: [base] },
      ),
    );
    expect(result).toEqual({
      status: "refused",
      refusal: "push_failed",
      detail: "base commit 0 is not a commit id",
    });
  }, 30_000);

  test("refuses with push_failed a bundle that lacks an object of its own", async () => {
    const name = await serve(await git(work, "rev-parse", "other~1"));
    const changed = await git(work, "rev-parse", `${otherTip}:o.txt`);
    const result = await createGitPusher({
      scanner: inProcessPushScanner(),
    }).push(
      await inputFor(
        name,
        await lightBundle(
          otherBundle.filter((oid) => oid !== changed),
          ["refs/heads/other", otherTip],
        ),
        otherTip,
        { commits: [base], fetch: false, needs: [base] },
      ),
    );
    expect(result).toEqual({
      status: "refused",
      refusal: "push_failed",
      detail: "the bundles could not be opened",
    });
  }, 30_000);
});

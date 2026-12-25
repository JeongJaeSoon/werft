import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { chmod, mkdtemp, rm, truncate, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
import { runTestGit, writePushedPack } from "@werft-ai/testkit/git-http";
import {
  createGitPusher,
  parseLsRemote,
  remoteSaid,
  workflowsPermissionRefused,
} from "./git-push.ts";
import { startPushedRepositories } from "./test-support/pushed-repository.ts";

const MAIN = "refs/heads/main";
const ROUTED = "http://127.0.0.1:1/packages/npm/a\n";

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

describe("remoteSaid", () => {
  const stdout = `To https://github.com/acme/app.git\n!\t${"c".repeat(40)}:${MAIN}\t[remote rejected] (push declined due to repository rule violations)\nDone\n`;

  test("is the ref's reason and the rules the remote names, and nothing else it printed", () => {
    const stderr = [
      "Writing objects: 100% (3/3)\rWriting objects: 100% (3/3), done.",
      "remote: error: GH013: Repository rule violations found for refs/heads/main.        ",
      "remote: Review all repository rules at https://github.com/acme/app/rules",
      "remote: - Changes must be made through a pull request.\u001b[31m",
      "remote: ",
      "error: failed to push some refs to 'https://github.com/acme/app.git'",
    ].join("\n");
    expect(remoteSaid({ stdout, stderr })).toBe(
      "push declined due to repository rule violations error: GH013: Repository rule violations found for refs/heads/main. - Changes must be made through a pull request.[31m",
    );
  });

  test("is null when the remote turned nothing down", () => {
    expect(
      remoteSaid({ stdout: "", stderr: "remote: error: something" }),
    ).toBeNull();
  });

  test("stays short, whatever the remote prints", () => {
    const stderr = Array.from(
      { length: 200 },
      (_, at) => `remote: - ${at} ${"x".repeat(1_000)}`,
    ).join("\n");
    expect(remoteSaid({ stdout, stderr })?.length).toBeLessThan(6_100);
  });
});

let served: Awaited<ReturnType<typeof startPushedRepositories>>;
beforeAll(async () => {
  served = await startPushedRepositories(inProcessPushScanner);
});
afterAll(async () => {
  await served.stop();
});
const repository = (start?: Record<string, string>) => served.repository(start);

/** HEAD on a new line of history that shares nothing with the rest. */
async function orphan(
  own: Awaited<ReturnType<typeof repository>>,
  files: Record<string, string> = { "other.ts": "other\n" },
) {
  await own.git("switch", "--quiet", "--orphan", "lone");
  return await own.commit(files);
}

describe("the pack a client sent", () => {
  async function opened(
    own: Awaited<ReturnType<typeof repository>>,
    pack: string,
    objects: string[],
  ) {
    return await createGitPusher({ scanner: inProcessPushScanner() }).open({
      directory: join(pack, ".."),
      pack,
      objects,
      headers: [],
      remoteUrl: `${served.server.origin}/${own.bare.split("/").at(-1)}`,
    });
  }
  const packIn = async () =>
    join(await mkdtemp(join(served.root, "pack-")), "pack");

  test("is not taken cut short, or without what it builds on", async () => {
    const own = await repository();
    const first = await own.commit({ "a.ts": "a\n" });
    const second = await own.commit({ "a.ts": "b\n" });

    const work = await own.git("rev-parse", "--show-toplevel");
    const cut = await packIn();
    await writePushedPack(work, cut, [second]);
    await truncate(cut, 100);
    expect(await opened(own, cut, [second])).toBe(false);

    // The remote has neither commit, and the pack holds only the last.
    const lacking = await packIn();
    await writePushedPack(work, lacking, [second], [first]);
    expect(await opened(own, lacking, [second])).toBe(false);

    const complete = await packIn();
    await writePushedPack(work, complete, [second]);
    expect(await opened(own, complete, [second])).toBe(true);
  }, 30_000);

  test("is not asked for by a push that only deletes", async () => {
    const own = await repository();
    const none = await packIn();
    await writeFile(none, "");
    expect(await opened(own, none, [])).toBe(true);
  });
});

describe("a push builds on the repository it goes to", () => {
  test("another repository's history is refused, also for a branch written anew and the default one", async () => {
    const own = await repository();
    await own.commit({ "a.ts": "a\n" });
    await own.seed("work");
    await orphan(own);
    for (const ref of [
      "refs/heads/agent/new",
      "refs/heads/work",
      MAIN,
      "refs/tags/v1",
    ]) {
      expect((await own.push({ ref })).result).toMatchObject({
        status: "refused",
        refusal: "unrelated_history",
      });
    }
  }, 30_000);

  test("a branch that never shared the default one's history goes on", async () => {
    const own = await repository();
    await orphan(own);
    await own.seed("pages");
    await own.commit({ "more.ts": "more\n" });
    expect((await own.push({ ref: "refs/heads/pages" })).result).toEqual({
      status: "pushed",
    });
  }, 30_000);

  test("an empty repository takes its first push", async () => {
    const own = await repository();
    await runTestGit(["update-ref", "-d", MAIN], own.bare);
    expect((await own.push({ ref: MAIN })).result).toEqual({
      status: "pushed",
    });
  }, 30_000);
});

describe("a branch is written only as the client saw it", () => {
  test("a rebased branch goes, and not over a commit that came meanwhile", async () => {
    const own = await repository();
    await own.commit({ "a.ts": "a\n" });
    const ref = "refs/heads/work";
    await own.seed("work");
    const seen = await own.git("rev-parse", "HEAD");
    await own.git("reset", "--quiet", "--hard", "HEAD~1");
    await own.commit({ "a.ts": "rebased\n" });
    const rebased = await own.git("rev-parse", "HEAD");
    expect((await own.push({ ref })).result).toEqual({ status: "pushed" });

    // Someone else's commit lands after the client had read the branch.
    await own.git("switch", "--quiet", "--detach", seen);
    const theirs = await own.commit({ "b.ts": "b\n" });
    await own.seed("work");
    await own.git("switch", "--quiet", "--detach", rebased);
    await own.commit({ "a.ts": "again\n" });
    expect((await own.push({ ref, expected: rebased })).result).toMatchObject({
      refusal: "non_fast_forward",
    });
    expect(await own.remote(ref)).toBe(theirs);
  }, 30_000);

  test("a commit that comes while the push is checked is kept", async () => {
    const own = await repository();
    const ref = "refs/heads/work";
    await own.seed("work");
    const start = await own.git("rev-parse", "HEAD");
    const theirs = await own.commit({ "b.ts": "b\n" });
    await own.git("push", "--quiet", own.bare, "HEAD:refs/heads/theirs");
    await own.git("reset", "--quiet", "--hard", start);
    await own.commit({ "a.ts": "a\n" });
    const { result } = await own.push({
      ref,
      beforeSend: () => runTestGit(["update-ref", ref, theirs], own.bare),
    });
    expect(result).toMatchObject({ refusal: "non_fast_forward" });
    expect(await own.remote(ref)).toBe(theirs);
  }, 30_000);

  test("a branch the remote's own rule holds back is refused in the remote's words", async () => {
    const own = await repository();
    const hook = join(own.bare, "hooks", "update");
    await writeFile(
      hook,
      '#!/bin/sh\necho "error: GH013: Rule violations found for $1." >&2\necho "- Changes must be made through a pull request." >&2\necho "Review the rules" >&2\nexit 1\n',
    );
    await chmod(hook, 0o755);
    await own.commit({ "a.ts": "a\n" });
    expect((await own.push({ ref: MAIN })).result).toEqual({
      status: "refused",
      refusal: "remote_rejected",
      detail: "the remote turned the push down",
      said: `hook declined error: GH013: Rule violations found for ${MAIN}. - Changes must be made through a pull request. error: hook declined to update ${MAIN}`,
    });
  }, 30_000);
});

describe("a tag", () => {
  const AS = ["-c", "user.name=t", "-c", "user.email=t@example.test"];

  test("goes when it leads to a commit, and not when it leads to a file", async () => {
    const own = await repository({ "a.ts": "a\n" });
    await own.commit({ "a.ts": "b\n" });
    await own.git(...AS, "tag", "-a", "v1", "-m", "one");
    await own.git(...AS, "tag", "-a", "v1-signed", "-m", "two", "v1");
    await own.git("tag", "file", "HEAD:a.ts");
    await own.git(...AS, "tag", "-a", "note", "-m", "three", "HEAD:a.ts");
    for (const name of ["v1", "v1-signed"]) {
      const ref = `refs/tags/${name}`;
      expect((await own.push({ ref, object: ref })).result).toEqual({
        status: "pushed",
      });
    }
    for (const [ref, object] of [
      ["refs/tags/file", "refs/tags/file"],
      ["refs/tags/note", "refs/tags/note"],
      // A branch holds commits only.
      ["refs/heads/agent/tag", "refs/tags/v1"],
    ] as const) {
      expect((await own.push({ ref, object })).result).toMatchObject({
        refusal: "not_a_commit",
      });
    }
  }, 30_000);

  test("is read for secrets, its own message and the commits it brings", async () => {
    const own = await repository();
    await own.git(...AS, "tag", "-a", "v1", "-m", `one\n\nwith ${own.planted}`);
    const ref = "refs/tags/v1";
    expect((await own.push({ ref, object: ref })).result).toMatchObject({
      refusal: "secret_found",
      files: ["tag message line 3 (test-secret)"],
    });
    await own.commit({ "a.ts": "SECRET\n" });
    expect((await own.push({ ref: "refs/tags/v2" })).result).toMatchObject({
      refusal: "secret_found",
      files: [`a.ts:1 (test-secret, commit ${await own.short("HEAD")})`],
    });
  }, 30_000);

  test("does not go when its message is too long to be read whole", async () => {
    const own = await repository();
    const message = join(
      await mkdtemp(join(tmpdir(), "tag-message-")),
      "message",
    );
    await writeFile(message, `${"x".repeat(99)}\n`.repeat(350_000));
    await own.git(...AS, "tag", "-a", "long", "-F", message);
    await rm(dirname(message), { recursive: true });
    const ref = "refs/tags/long";
    expect((await own.push({ ref, object: ref })).result).toMatchObject({
      status: "refused",
    });
  }, 30_000);
});

describe("a push that adds an address inside the installation", () => {
  const held = (...files: string[]) => ({
    status: "refused" as const,
    refusal: "internal_registry_address" as const,
    detail: `${files.length} files add an internal registry address`,
    files,
  });

  test("is refused, naming the file and not its lines", async () => {
    const own = await repository();
    await own.commit({ "bun.lock": ROUTED });
    expect((await own.push()).result).toEqual(held("bun.lock"));
    await own.commit({
      "bun.lock": null,
      ".npmrc": "registry=http://127.0.0.1:1/packages/npm/\n",
    });
    expect((await own.push()).result).toEqual(held(".npmrc"));
  }, 30_000);

  test("is told from the same path on another host, when the installation's own is known", async () => {
    const own = await repository();
    const input = async (contents: string) => {
      const directory = await mkdtemp(join(served.root, "route-"));
      const commit = await own.commit({ "notes.md": contents });
      const pack = join(directory, "pack");
      await writePushedPack(
        await own.git("rev-parse", "--show-toplevel"),
        pack,
        [commit],
      );
      return {
        directory,
        pack,
        objects: [commit],
        object: commit,
        ref: `refs/heads/${commit}`,
        expected: null,
        defaultBranch: "main",
        headers: [],
        remoteUrl: `${served.server.origin}/${own.bare.split("/").at(-1)}`,
        stillAllowed: async () => true,
      };
    };
    const pusher = createGitPusher({
      internalOrigins: ["http://egress-proxy:3129"],
      scanner: inProcessPushScanner(),
    });
    for (const [contents, status] of [
      ["See https://registry.example.com/packages/npm/left-pad/\n", "pushed"],
      ["http://egress-proxy:3129/packages/npm/left-pad\n", "refused"],
    ] as const) {
      const push = await input(contents);
      expect(await pusher.open(push)).toBe(true);
      expect(await pusher.push(push)).toMatchObject({ status });
    }
  }, 30_000);

  test("answers for what it adds to a branch, and for all of one it writes anew", async () => {
    const own = await repository();
    await own.commit({ "bun.lock": ROUTED });
    await own.seed("work");
    const ref = "refs/heads/work";
    await own.commit({ "a.ts": "a\n" });
    expect((await own.push({ ref })).result).toEqual({ status: "pushed" });
    await own.git("reset", "--quiet", "--hard", "HEAD~1");
    await own.commit({ "a.ts": "rebased\n" });
    expect((await own.push({ ref })).result).toEqual(held("bun.lock"));
  }, 30_000);

  test("answers on the default branch for what another branch had already", async () => {
    const own = await repository();
    await own.commit({ "bun.lock": ROUTED });
    await own.seed("work");
    expect((await own.push({ ref: MAIN })).result).toEqual(held("bun.lock"));
  }, 30_000);
});

describe("the files a secret check goes by change on the default branch only by a person's merge", () => {
  const held = (...files: string[]) => ({
    status: "refused" as const,
    refusal: "scan_settings_changed" as const,
    detail: `${files.length} files set what the secret check looks for`,
    files,
  });
  const start = { ".gitleaksignore": "# none\n", "gitleaks.toml": "x = 1\n" };

  test.each<[string, Record<string, string | null>, string[]]>([
    ["added in a folder", { "app/.gitleaks.toml": "" }, ["app/.gitleaks.toml"]],
    [
      "added in other letters",
      { "app/.GitLeaksIgnore": "" },
      ["app/.GitLeaksIgnore"],
    ],
    ["changed", { ".gitleaksignore": "# more\n" }, [".gitleaksignore"]],
    ["deleted", { "gitleaks.toml": null }, ["gitleaks.toml"]],
    [
      "renamed",
      { ".gitleaksignore": null, "old/ignore": "# none\n" },
      [".gitleaksignore"],
    ],
  ])(
    "%s",
    async (_, files, names) => {
      const own = await repository(start);
      await own.commit({ "a.ts": "a\n" });
      await own.commit(files);
      expect((await own.push({ ref: MAIN })).result).toEqual(held(...names));
      // On any other branch they are files like the rest.
      expect((await own.push()).result).toEqual({ status: "pushed" });
      // Now on the remote, and new to the default branch all the same.
      expect((await own.push({ ref: MAIN })).result).toEqual(held(...names));
    },
    30_000,
  );

  test("in a default branch written anew", async () => {
    const own = await repository();
    const base = await own.git("rev-parse", "HEAD");
    await own.commit({ ".gitleaksignore": "# person\n" });
    await own.seed("main");
    await own.git("reset", "--quiet", "--hard", base);
    await own.commit({ "a.ts": "a\n" });
    expect((await own.push({ ref: MAIN })).result).toEqual(
      held(".gitleaksignore"),
    );
  }, 30_000);

  test("by the remote's word of which branch is the default one, too", async () => {
    const own = await repository();
    await own.git("branch", "trunk");
    await own.seed("trunk");
    await runTestGit(["symbolic-ref", "HEAD", "refs/heads/trunk"], own.bare);
    await own.commit({ ".gitleaksignore": "# x\n" });
    expect((await own.push({ ref: "refs/heads/trunk" })).result).toEqual(
      held(".gitleaksignore"),
    );
    // And the one the caller knew it by.
    expect((await own.push({ ref: MAIN })).result).toEqual(
      held(".gitleaksignore"),
    );
  }, 30_000);

  test("back and forth within one push is no change", async () => {
    const own = await repository(start);
    await own.commit({ ".gitleaksignore": "# more\n" });
    await own.commit({ ".gitleaksignore": "# none\n" });
    expect((await own.push({ ref: MAIN })).result).toEqual({
      status: "pushed",
    });
  }, 30_000);
});

describe("secrets are looked for wherever a push goes", () => {
  test("on the default branch, letting by only what it let by before", async () => {
    const own = await repository({ ".gitleaksignore": "a.ts:test-secret:1\n" });
    await own.commit({ "a.ts": "SECRET\n" });
    expect((await own.push({ ref: MAIN })).result).toEqual({
      status: "pushed",
    });
    await own.commit({ "b.ts": "SECRET\n" });
    expect((await own.push({ ref: MAIN })).result).toMatchObject({
      refusal: "secret_found",
      files: [`b.ts:1 (test-secret, commit ${await own.short("HEAD")})`],
    });
  }, 30_000);

  test("on a branch written anew", async () => {
    const own = await repository();
    await own.commit({ "a.ts": "a\n" });
    await own.seed("work");
    await own.git("reset", "--quiet", "--hard", "HEAD~1");
    await own.commit({ "a.ts": "SECRET\n" });
    await own.commit({ "a.ts": "clean\n" });
    expect((await own.push({ ref: "refs/heads/work" })).result).toMatchObject({
      refusal: "secret_found",
      files: [`a.ts:1 (test-secret, commit ${await own.short("HEAD~1")})`],
    });
  }, 30_000);
});

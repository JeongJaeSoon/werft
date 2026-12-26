import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PushScanResult } from "@werft-ai/platform";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
import { defaultGitRunner, type GitCommandResult } from "@werft-ai/system";
import {
  commitAll,
  type GitHttpServer,
  runTestGit,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { createGitPusher } from "./git-push.ts";
import { parseChanges, parseCommits, parseIgnored } from "./push-secrets.ts";

let root: string;
let server: GitHttpServer;
beforeAll(async () => {
  root = await mkdtemp(join(tmpdir(), "push-secrets-"));
  server = await startGitHttpServer({ push: true });
});
afterAll(async () => {
  await server.stop();
  await rm(root, { force: true, recursive: true });
});

let made = 0;
let pushes = 0;

/** A served repository with `start` on its default branch, and a copy to work in. */
async function repository(start: Record<string, string> = {}) {
  made += 1;
  const name = `app-${made}`;
  const work = join(root, name);
  const bare = join(server.root, `${name}.git`);
  const secret = `value-${randomBytes(12).toString("hex")}`;
  await mkdir(work);
  const git = async (...args: string[]) =>
    (await runTestGit(args, work)).trim();
  const commit = async (
    files: Record<string, string | null>,
    message = "change",
  ) => {
    for (const [path, content] of Object.entries(files)) {
      const at = join(work, path);
      await mkdir(dirname(at), { recursive: true });
      if (content === null) await rm(at);
      else await writeFile(at, content.replaceAll("SECRET", secret));
    }
    await commitAll(work, message.replaceAll("SECRET", secret));
    return await git("rev-parse", "HEAD");
  };
  await git("init", "--quiet", "--bare", "--initial-branch", "main", bare);
  await git("init", "--quiet", "--initial-branch", "main");
  await commit({ "README.md": "hello\n", ...start });
  const seed = async (branch: string) => {
    await git("push", "--quiet", bare, `HEAD:refs/heads/${branch}`);
  };
  await seed("main");
  return {
    git,
    commit,
    seed,
    secret,
    short: async (revision: string) =>
      (await git("rev-parse", revision)).slice(0, 12),
    /** Pushes HEAD to a new branch, and says what the remote has of it after. */
    async push(
      options: {
        /** What the scan answers instead, by the names of its files. */
        answer?: (names: readonly string[]) => PushScanResult | undefined;
        /** Further secrets, which may be several lines. */
        secrets?: string[];
        /** A git command that fails, or ends as `ending` says. */
        failing?: string;
        ending?: (result: GitCommandResult) => GitCommandResult;
      } = {},
    ) {
      const directory = await mkdtemp(join(root, "push-"));
      pushes += 1;
      const ref = `refs/heads/agent/${pushes}`;
      const bundle = join(directory, "push-0.bundle");
      await git("bundle", "create", "--quiet", bundle, "HEAD");
      const scanned: string[] = [];
      const result = await createGitPusher({
        scanner: inProcessPushScanner({
          secrets: [secret, ...(options.secrets ?? [])],
          scanned,
          ...(options.answer === undefined ? {} : { answer: options.answer }),
        }),
        gitRunner: async (args, settings) => {
          const { failing, ending } = options;
          if (failing === undefined || !args.includes(failing)) {
            return defaultGitRunner(args, settings);
          }
          return ending === undefined
            ? { exitCode: 1, stdout: "", stderr: "" }
            : ending(await defaultGitRunner(args, settings));
        },
      }).push({
        directory,
        bundles: [bundle],
        commit: await git("rev-parse", "HEAD"),
        remoteUrl: `${server.origin}/${name}.git`,
        ref,
        headers: [],
        deadline: Date.now() + 60_000,
        stillAllowed: async () => true,
      });
      // Nowhere in the answer, whatever it is.
      expect(JSON.stringify(result)).not.toContain(secret);
      const refs = await git("ls-remote", bare, ref);
      expect(refs !== "").toBe(result.status === "pushed");
      return { result, scanned };
    },
  };
}

const found = (...files: string[]) => ({
  status: "refused" as const,
  refusal: "secret_found" as const,
  detail: `the new commits hold ${files.length} secrets or secret files`,
  files,
});

describe("a push is not sent when a commit in it holds a secret", () => {
  test("in the latest files, and in a commit between that a later one cleaned", async () => {
    const own = await repository();
    await own.commit({ "src/a.ts": "one\ntwo SECRET\n" });
    const at = await own.short("HEAD");
    expect((await own.push()).result).toEqual(
      found(`src/a.ts:2 (test-secret, commit ${at})`),
    );
    await own.commit({ "src/a.ts": "one\ntwo\n" });
    expect((await own.push()).result).toEqual(
      found(`src/a.ts:2 (test-secret, commit ${at})`),
    );
  }, 30_000);

  test("in a sample settings file, which holds none otherwise", async () => {
    const own = await repository();
    await own.commit({ "app/.env.example": "KEY=\nTOKEN=\n" });
    expect((await own.push()).result.status).toBe("pushed");
    await own.commit({ "app/.env.example": "KEY=\nTOKEN=SECRET\n" });
    const at = await own.short("HEAD");
    expect((await own.push()).result).toEqual(
      found(`app/.env.example:2 (test-secret, commit ${at})`),
    );
  }, 30_000);

  test("in a line of a file the repository has, beside one it had already", async () => {
    const lines = "line\n".repeat(20);
    const own = await repository({ "a.ts": `SECRET\n${lines}end\n` });
    await own.commit({ "a.ts": `SECRET\n${lines}SECRET\n` });
    expect((await own.push()).result).toEqual(
      found(`a.ts:22 (test-secret, commit ${await own.short("HEAD")})`),
    );
  }, 30_000);

  test("in a file past the most one scan is handed", async () => {
    const own = await repository();
    await own.commit(
      Object.fromEntries(
        Array.from({ length: 1_002 }, (_, at) => [
          `${10_000 + at}.ts`,
          at === 1_001 ? "SECRET\n" : `${at}\n`,
        ]),
      ),
    );
    expect((await own.push()).result).toEqual(
      found(`11001.ts:1 (test-secret, commit ${await own.short("HEAD")})`),
    );
  }, 60_000);

  test("in a commit's message", async () => {
    const own = await repository();
    await own.commit({ "a.ts": "a\n" }, "change\n\nwith SECRET in it");
    expect((await own.push()).result).toEqual(
      found(
        `commit message line 3 (test-secret, commit ${await own.short("HEAD")})`,
      ),
    );
  }, 30_000);

  test("in a message as it is stored, whatever encoding the commit names, and in who made it", async () => {
    const own = await repository();
    const by = async (name: string, message: string) => {
      await own.git(
        "-c",
        `user.name=${name}`,
        "-c",
        "user.email=testkit@example.test",
        "-c",
        "i18n.commitEncoding=UTF-16LE",
        "commit",
        "--quiet",
        "--allow-empty",
        "-m",
        message,
      );
      return await own.short("HEAD");
    };
    const first = await by("testkit", `change\n\nwith ${own.secret} in it`);
    const second = await by(own.secret, "change");
    expect((await own.push()).result).toMatchObject({
      refusal: "secret_found",
      files: expect.arrayContaining([
        `commit message line 3 (test-secret, commit ${first})`,
        `commit author or header (test-secret, commit ${second})`,
      ]),
    });
  }, 30_000);

  test("in the name of a new file, and the name is told nowhere", async () => {
    const own = await repository();
    const path = `notes/${own.secret}.txt`;
    await own.commit({ [path]: "SECRET\n", "notes/a.txt": "a\n" });
    const at = await own.short("HEAD");
    expect((await own.push()).result).toEqual(
      found(
        `the name of a file (test-secret, commit ${at})`,
        `[a file whose name is withheld]:1 (test-secret, commit ${at})`,
      ),
    );
    // One the repository has already is only withheld.
    const other = await repository();
    const known = `${other.secret}/a.txt`;
    await other.commit({ [known]: "a\n" });
    await other.seed("main");
    await other.commit({ [known]: "a\nb\n" });
    expect((await other.push()).result).toMatchObject({ status: "pushed" });
    await other.commit({ [known]: "a\nb\nSECRET\n" });
    expect((await other.push()).result).toEqual(
      found(
        `[a file whose name is withheld]:3 (test-secret, commit ${await other.short("HEAD")})`,
      ),
    );
  }, 30_000);

  test("in several lines, of which the push changed one", async () => {
    const own = await repository({ "key.txt": "first\nold\n" });
    await own.commit({ "key.txt": "first\nnew\n" });
    expect((await own.push({ secrets: ["first\nnew"] })).result).toEqual(
      found(`key.txt:1 (test-secret, commit ${await own.short("HEAD")})`),
    );
  }, 30_000);

  test("in a changed file whose old lines cannot be told from the new", async () => {
    const own = await repository({ "a.ts": "a\n" });
    await own.commit({ "a.ts": "a\nSECRET\n" });
    const at = await own.short("HEAD");
    for (const ending of [
      undefined,
      (result: GitCommandResult) => ({
        ...result,
        stdout: "",
        truncated: true as const,
      }),
    ]) {
      const { result } = await own.push({
        failing: "--text",
        ...(ending === undefined ? {} : { ending }),
      });
      expect(result).toEqual(found(`a.ts:2 (test-secret, commit ${at})`));
    }
  }, 30_000);

  test("in a file no session may read, whatever it holds and though it is gone again", async () => {
    const own = await repository();
    await own.commit({ "app/.env": "PORT=3000\n", "server.pem": "x\n" });
    const at = await own.short("HEAD");
    await own.commit({ "app/.env": null, "server.pem": null });
    expect((await own.push()).result).toEqual(
      found(
        `app/.env (secret file name, commit ${at})`,
        `server.pem (secret file name, commit ${at})`,
      ),
    );
  }, 30_000);

  test("in files no session may read, of which only the one whose name holds a secret is not named", async () => {
    const own = await repository();
    await own.commit({
      [`${own.secret}/.env.prod`]: "PORT=1\n",
      "app/.env.prod": "PORT=2\n",
      "server.pem": "x\n",
    });
    const at = await own.short("HEAD");
    const { result } = await own.push();
    if (result.status !== "refused") throw new Error("sent");
    expect([...(result.files ?? [])].sort()).toEqual([
      `[a file whose name is withheld] (secret file name, commit ${at})`,
      `app/.env.prod (secret file name, commit ${at})`,
      `server.pem (secret file name, commit ${at})`,
      `the name of a file (test-secret, commit ${at})`,
    ]);
    expect(JSON.stringify(result).includes(own.secret)).toBe(false);
  }, 30_000);

  test("in a file of any name kept from sessions, new, changed or renamed to one, and in no other", async () => {
    const names = [
      ".env.prod",
      ".env.stage",
      ".env.dev",
      ".env.testing",
      ".env.live",
      ".env.bak",
      ".env.backup",
      ".env.old",
      ".env.acme.local",
      ".env.example.local",
    ];
    const fresh = await repository({ "plain.txt": "PORT=1\nHOST=\n" });
    const others = [".env.example", ".env.sample", ".env.qa", ".env.preview"];
    await fresh.commit(
      Object.fromEntries(
        [...names, ...others].map((n) => [`app/${n}`, "A=\n"]),
      ),
    );
    const at = await fresh.short("HEAD");
    const { result } = await fresh.push();
    if (result.status !== "refused") throw new Error("sent");
    expect([...(result.files ?? [])].sort()).toEqual(
      names
        .map((name) => `app/${name} (secret file name, commit ${at})`)
        .sort(),
    );

    const changed = await repository({ ".env.prod": "PORT=1\n" });
    await changed.commit({ ".env.prod": "PORT=2\n" });
    expect((await changed.push()).result).toEqual(
      found(
        `.env.prod (secret file name, commit ${await changed.short("HEAD")})`,
      ),
    );

    const renamed = await repository({ "plain.txt": "PORT=1\nHOST=\n" });
    await renamed.git("mv", "plain.txt", ".env.prod");
    await renamed.commit({});
    expect((await renamed.push()).result).toEqual(
      found(
        `.env.prod (secret file name, commit ${await renamed.short("HEAD")})`,
      ),
    );
  }, 60_000);

  test("in a file of such a name the repository has already, moved with its folder or given another mode", async () => {
    const moved = await repository({ "app/.env.prod": "PORT=1\nHOST=\n" });
    await moved.git("mv", "app", "apps");
    await moved.commit({});
    expect((await moved.push()).result).toEqual(
      found(
        `apps/.env.prod (secret file name, commit ${await moved.short("HEAD")})`,
      ),
    );

    const mode = await repository({ ".env.prod": "PORT=1\n" });
    await mode.git("update-index", "--chmod=+x", ".env.prod");
    // Not `commit`, whose `add` would take the mode back from the disk.
    await mode.git(
      "-c",
      "user.name=testkit",
      "-c",
      "user.email=testkit@example.test",
      "commit",
      "--quiet",
      "-m",
      "mode",
    );
    expect((await mode.push()).result).toEqual(
      found(`.env.prod (secret file name, commit ${await mode.short("HEAD")})`),
    );
  }, 60_000);

  test("copied from a file the repository has into one it has not", async () => {
    const own = await repository({ "old.ts": "SECRET\n" });
    await own.commit({ "new.ts": "// more\n// lines\nSECRET\n" });
    expect((await own.push()).result).toEqual(
      found(`new.ts:3 (test-secret, commit ${await own.short("HEAD")})`),
    );
  }, 30_000);

  test("and says where for the first twenty, in one line each", async () => {
    const own = await repository();
    await own.commit({
      "a\nb.ts": "SECRET\n",
      ...Object.fromEntries(
        Array.from({ length: 24 }, (_, at) => [`f${10 + at}.ts`, "SECRET\n"]),
      ),
    });
    const { result } = await own.push();
    if (result.status !== "refused") throw new Error("sent");
    expect(result.files).toHaveLength(20);
    expect(result.detail).toContain("hold 25 secrets");
    expect(result.files?.[0]).toStartWith("a?b.ts:1 (");
  }, 30_000);
});

describe("what the repository has already is not the push's", () => {
  test("another line of the file changed, or the file moved", async () => {
    const own = await repository({
      "a.ts": `SECRET\n${"line\n".repeat(20)}`,
      ".env": "A=1\n",
    });
    await own.commit({ "a.ts": `SECRET\n${"line\n".repeat(20)}more\n` });
    await own.git("mv", "a.ts", "b.ts");
    await own.commit({});
    expect((await own.push()).result).toMatchObject({ status: "pushed" });
  }, 30_000);

  test("a file of a name kept from sessions, left alone, renamed to another, deleted or merged in from its branches", async () => {
    const start = { ".env.prod": "PORT=1\nHOST=\n", "app/.env.old": "A=1\n" };
    const own = await repository(start);
    await own.commit({ "mine.ts": "mine\n" });
    expect((await own.push()).result).toMatchObject({ status: "pushed" });
    await own.git("mv", ".env.prod", ".env.example");
    await own.commit({ "app/.env.old": null });
    expect((await own.push()).result).toMatchObject({ status: "pushed" });

    const other = await repository(start);
    await other.git("switch", "--quiet", "--create", "work");
    await other.commit({ "mine.ts": "mine\n" });
    await other.git("switch", "--quiet", "main");
    await other.commit({ ".env.prod": "PORT=2\nHOST=\n", ".env.dev": "A=1\n" });
    await other.seed("main");
    await other.git("switch", "--quiet", "work");
    await other.git(
      "-c",
      "user.name=testkit",
      "-c",
      "user.email=testkit@example.test",
      "merge",
      "--quiet",
      "--no-edit",
      "main",
    );
    expect((await other.push()).result).toMatchObject({ status: "pushed" });
  }, 60_000);

  test("work on top of another branch of it, and a merge of the default branch", async () => {
    const own = await repository();
    await own.git("switch", "--quiet", "--create", "theirs");
    await own.commit({ "theirs.ts": "SECRET\n", ".env": "A=1\n" });
    await own.seed("theirs");
    await own.commit({ "mine.ts": "mine\n" });
    expect((await own.push()).result).toMatchObject({ status: "pushed" });

    const other = await repository();
    await other.git("switch", "--quiet", "--create", "work");
    await other.commit({ "mine.ts": "mine\n" });
    await other.git("switch", "--quiet", "main");
    await other.commit({ "theirs.ts": "SECRET\n" });
    await other.seed("main");
    await other.git("switch", "--quiet", "work");
    await other.git(
      "-c",
      "user.name=testkit",
      "-c",
      "user.email=testkit@example.test",
      "merge",
      "--quiet",
      "--no-edit",
      "main",
    );
    const { result, scanned } = await other.push();
    expect(result).toMatchObject({ status: "pushed" });
    expect(scanned).not.toContain("theirs.ts");
  }, 30_000);
});

describe("only the default branch lets one by", () => {
  const LINE = "a.ts:test-secret:1\n";

  test("with its own ignore file, by file, rule and line", async () => {
    const own = await repository({
      // Far into a long file, too.
      ".gitleaksignore": `# a sample\n\n${"# more\n".repeat(20_000)}${LINE}`,
    });
    await own.commit({ "a.ts": "SECRET\n" });
    expect((await own.push()).result).toMatchObject({ status: "pushed" });
    await own.commit({ "b.ts": "SECRET\n" });
    expect((await own.push()).result).toEqual(
      found(`b.ts:1 (test-secret, commit ${await own.short("HEAD")})`),
    );
  }, 30_000);

  test("not with one, a settings file or a comment the push brings", async () => {
    const own = await repository();
    await own.commit({
      ".gitleaksignore": LINE,
      ".gitleaks.toml": '[allowlist]\npaths = [".*"]\n',
      "a.ts": "SECRET // gitleaks:allow\n",
    });
    expect((await own.push()).result).toEqual(
      found(`a.ts:1 (test-secret, commit ${await own.short("HEAD")})`),
    );
  }, 30_000);
});

describe("a check that does not end leaves the push unsent", () => {
  test.each([
    ["the files' names", "names"],
    ["the commits", "commit"],
    ["the files", "a.ts"],
  ])(
    "the scan of %s alone gives no answer",
    async (_, scanned) => {
      const own = await repository();
      await own.commit({ "a.ts": "a\n" });
      const { result } = await own.push({
        answer: (names) =>
          names.includes(scanned)
            ? { kind: "failed", reason: "timeout" }
            : undefined,
      });
      expect(result).toEqual({
        status: "refused",
        refusal: "secret_check_unfinished",
        detail: "the secret scan gave no answer: timeout",
      });
    },
    30_000,
  );

  test.each(["--raw", "--encoding=none", "ls-files"])(
    "git with %s is cut off",
    async (failing) => {
      const own = await repository();
      await own.commit({ "a.ts": "a\n" });
      const { result } = await own.push({
        failing,
        ending: (whole) => ({ ...whole, truncated: true }),
      });
      expect(result).toMatchObject({ refusal: "secret_check_unfinished" });
    },
    30_000,
  );

  test("a file is missing from the list of what to read", async () => {
    const own = await repository();
    await own.commit({ "a.ts": "a\n", "b.ts": "SECRET\n" });
    const { result } = await own.push({
      failing: "ls-files",
      ending: (whole) => ({
        ...whole,
        stdout: whole.stdout.slice(0, whole.stdout.indexOf("\0") + 1),
      }),
    });
    expect(result).toMatchObject({ refusal: "secret_check_unfinished" });
  }, 30_000);

  test("the default branch's ignore file is too long to be read whole", async () => {
    const line = "a.ts:test-secret:1";
    const own = await repository({
      // Cut after 8 MiB, its last line would let line 1 by.
      ".gitleaksignore": `${"#".repeat(8 * 1024 * 1024 - line.length - 1)}\n${line}2\n`,
    });
    await own.commit({ "a.ts": "SECRET\n" });
    expect((await own.push()).result).toMatchObject({
      refusal: "secret_check_unfinished",
    });
  }, 30_000);

  test.each([
    "--raw",
    "--encoding=none",
    "read-tree",
    "update-index",
    "ls-files",
    "checkout-index",
  ])(
    "git with %s fails",
    async (failing) => {
      const own = await repository();
      await own.commit({ "a.ts": "a\n" });
      expect((await own.push({ failing })).result).toMatchObject({
        refusal: "secret_check_unfinished",
      });
    },
    30_000,
  );

  test("a listing of another shape is not read as nothing new", () => {
    const commit = "a".repeat(40);
    const record = `:000000 100644 ${"0".repeat(40)} ${"b".repeat(40)} A`;
    expect(parseChanges(`${commit}\0${record}\0a.ts\0`)).toHaveLength(1);
    for (const other of [
      `${commit}\0:100644 A\0a.ts\0`,
      `${commit}\0a b c\0a.ts\0`,
      `${commit}\0${record}\0`,
      `${record}\0a.ts\0`,
      "warning: x\0",
    ]) {
      expect(parseChanges(other)).toBeNull();
    }
    expect(parseChanges("")).toEqual([]);
  });
});

test("a file with an internal address is not named when its name holds a secret", async () => {
  const own = await repository();
  await own.commit({
    [`${own.secret}/bun.lock`]: "http://127.0.0.1:1/packages/npm/a\n",
    "b/bun.lock": "http://127.0.0.1:1/packages/npm/a\n",
  });
  const { result } = await own.push();
  if (result.status !== "refused") throw new Error("sent");
  expect(result.refusal).toBe("internal_registry_address");
  expect([...(result.files ?? [])].sort()).toEqual([
    "[a file whose name is withheld]",
    "b/bun.lock",
  ]);
  const unread = await own.push({
    answer: () => ({ kind: "failed", reason: "timeout" }),
  });
  expect(unread.result).toMatchObject({ refusal: "secret_check_unfinished" });
}, 30_000);

test("commits listed in another shape are not read as nothing said", () => {
  const commit = `commit ${"a".repeat(40)}\ntree ${"b".repeat(40)}\nauthor a`;
  expect(parseCommits(`${commit}\n\n    one\n    two\0`)).toEqual([
    {
      commit: "a".repeat(40),
      text: `tree ${"b".repeat(40)}\nauthor a\n\none\ntwo`,
      above: 3,
    },
  ]);
  expect(parseCommits(`${commit}\n`)).toHaveLength(1);
  expect(parseCommits("tree x\n\n    one\0")).toBeNull();
  expect(parseCommits("")).toEqual([]);
});

test("an ignore file's comments and blank lines name nothing", () => {
  expect(parseIgnored("# why\n\n  a.ts:r:1  \r\n")).toEqual(
    new Set(["a.ts:r:1"]),
  );
});

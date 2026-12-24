import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import type { PushScanResult } from "@werft-ai/platform";
import { inProcessPushScanner } from "@werft-ai/platform/testing/push-scan";
import { defaultGitRunner } from "@werft-ai/system";
import {
  commitAll,
  type GitHttpServer,
  runTestGit,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { createGitPusher } from "./git-push.ts";
import { parseChanges, parseIgnored } from "./push-secrets.ts";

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
        answer?: PushScanResult;
        /** A git command that fails. */
        failing?: string;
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
          secrets: [secret],
          scanned,
          ...(options.answer === undefined ? {} : { answer: options.answer }),
        }),
        gitRunner: async (args, settings) =>
          options.failing !== undefined && args.includes(options.failing)
            ? { exitCode: 1, stdout: "", stderr: "" }
            : defaultGitRunner(args, settings),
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
    await other.git("merge", "--quiet", "--no-edit", "main");
    const { result, scanned } = await other.push();
    expect(result).toMatchObject({ status: "pushed" });
    expect(scanned).not.toContain("theirs.ts");
  }, 30_000);
});

describe("only the default branch lets one by", () => {
  const LINE = "a.ts:test-secret:1\n";

  test("with its own ignore file, by file, rule and line", async () => {
    const own = await repository({
      ".gitleaksignore": `# a sample\n\n${LINE}`,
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
  test("the scan gives no answer", async () => {
    const own = await repository();
    await own.commit({ "a.ts": "a\n" });
    const { result } = await own.push({
      answer: { kind: "failed", reason: "timeout" },
    });
    expect(result).toEqual({
      status: "refused",
      refusal: "secret_check_unfinished",
      detail: "the secret scan gave no answer: timeout",
    });
  }, 30_000);

  test.each([
    "--raw",
    "--format=%H%n%B",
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

test("an ignore file's comments and blank lines name nothing", () => {
  expect(parseIgnored("# why\n\n  a.ts:r:1  \r\n")).toEqual(
    new Set(["a.ts:r:1"]),
  );
});

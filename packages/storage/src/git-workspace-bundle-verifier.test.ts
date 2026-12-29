import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import {
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  rm,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CHECKPOINT_HEAD_REF,
  CHECKPOINT_SOURCE_PREFIX,
  CHECKPOINT_STASH_PREFIX,
  CHECKPOINT_UPSTREAM_PREFIX,
  CHECKPOINT_WORKTREE_REF,
} from "@werft-ai/runtime-core";
import {
  defaultGitRunner,
  GIT_TIMEOUT_EXIT_CODE,
  type GitCommandOptions,
  type GitCommandRunner,
} from "@werft-ai/system";
import {
  createGitBundle,
  createGitBundleChain,
  type GitBundleFixture,
  verifyBundleBytes,
} from "@werft-ai/testkit/git-bundle";
import {
  createGitWorkspaceBundleVerifier,
  DEFAULT_GIT_VERIFY_TIMEOUT_MS,
  DEFAULT_MAX_GIT_MEMORY_BYTES,
  GIT_BUNDLE_VERIFIER_RULES,
  gitVerifyTimeoutMs,
} from "./index.ts";

let tempRoot: string;
let bundle: GitBundleFixture;

beforeAll(async () => {
  tempRoot = await mkdtemp(join(tmpdir(), "verifier-test-"));
  bundle = await createGitBundle();
});

afterAll(async () => {
  await rm(tempRoot, { force: true, recursive: true });
});

/**
 * Same pack, different tip: the header claims a commit the pack never
 * delivered, which is exactly what the structural verifier cannot see.
 */
function withSwappedTip(fixture: GitBundleFixture): {
  bytes: Uint8Array;
  commit: string;
} {
  const text = new TextDecoder("latin1").decode(fixture.bytes);
  const headerEnd = text.indexOf("\n\n");
  const header = text.slice(0, headerEnd);
  const commit = "1".repeat(40);
  const swapped = header.replace(fixture.commit, commit);
  expect(swapped).not.toBe(header);
  const bytes = new Uint8Array(fixture.bytes);
  bytes.set(new TextEncoder().encode(swapped), 0);
  return { bytes, commit };
}

describe("git workspace bundle verifier", () => {
  test("its policy names every limit, so the service's retry cooldown ends when one changes", () => {
    const policy = (
      options: Parameters<typeof createGitWorkspaceBundleVerifier>[0],
    ) => createGitWorkspaceBundleVerifier({ tempRoot, ...options }).policy;
    const base = policy({});
    expect(base).toBe(policy({ timeoutMs: DEFAULT_GIT_VERIFY_TIMEOUT_MS }));
    expect(policy({ timeoutMs: 1 })).not.toBe(base);
    expect(policy({ maxGitMemoryBytes: 1 })).not.toBe(base);
    expect(policy({ maxPackObjects: 1 })).not.toBe(base);
  });

  test("its version names the rules, every limit and the git that runs, and asks git once", async () => {
    const asked: string[][] = [];
    const answering =
      (stdout: string): GitCommandRunner =>
      async (args) => {
        asked.push([...args]);
        return { exitCode: 0, stderr: "", stdout };
      };
    const versionOf = (
      git: string,
      options: Parameters<typeof createGitWorkspaceBundleVerifier>[0] = {},
    ) =>
      createGitWorkspaceBundleVerifier({
        gitRunner: answering(git),
        tempRoot,
        ...options,
      }).version?.();
    const verifier = createGitWorkspaceBundleVerifier({
      gitRunner: answering("git version 2.47.1\n"),
      tempRoot,
    });
    const base = await verifier.version?.();
    expect(await verifier.version?.()).toBe(base);
    expect(asked).toEqual([["--version"]]);
    expect(JSON.parse(base ?? "null")).toEqual([
      GIT_BUNDLE_VERIFIER_RULES,
      verifier.policy,
      "git version 2.47.1",
    ]);
    expect(await versionOf("git version 2.47.1\n")).toBe(base);
    expect(await versionOf("git version 2.48.0\n")).not.toBe(base);
    expect(
      await versionOf("git version 2.47.1\n", { maxPackObjects: 1 }),
    ).not.toBe(base);
  });

  test("a git that would not say its version leaves no version, and is asked again", async () => {
    let failures = 1;
    const gitRunner: GitCommandRunner = async () =>
      failures-- > 0
        ? { exitCode: 127, stderr: "git: not found", stdout: "" }
        : { exitCode: 0, stderr: "", stdout: "git version 2.47.1\n" };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    await expect(verifier.version?.()).rejects.toThrow("git: not found");
    expect(await verifier.version?.()).toContain("git version 2.47.1");
  });

  test("the git on this host says its version", async () => {
    const version = await createGitWorkspaceBundleVerifier({
      tempRoot,
    }).version?.();
    expect(JSON.parse(version ?? "null")[2]).toMatch(/^git version \d/);
  });

  test("a bundle git wrote is restorable", async () => {
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    const verdict = await verifyBundleBytes(verifier, {
      bytes: bundle.bytes,
      commit: bundle.commit,
      key: "k",
    });
    expect(verdict).toEqual({ status: "restorable" });
  });

  test("every git a verification runs reads no user or system config and takes the untrusted settings over the repository's", async () => {
    const calls: Array<{ args: string[]; env: GitCommandOptions["env"] }> = [];
    const verifier = createGitWorkspaceBundleVerifier({
      gitRunner: async (args, options) => {
        calls.push({ args: [...args], env: options.env });
        return defaultGitRunner(args, options);
      },
      tempRoot,
    });
    const verdict = await verifyBundleBytes(verifier, {
      bytes: bundle.bytes,
      commit: bundle.commit,
      key: "k",
    });
    expect(verdict).toEqual({ status: "restorable" });
    expect(
      calls.map((call) =>
        call.args.find((arg) => !arg.startsWith("-") && !arg.includes("=")),
      ),
    ).toEqual(expect.arrayContaining(["init", "fetch"]));
    for (const call of calls) {
      expect(call.env).toMatchObject({
        GIT_CONFIG_GLOBAL: "/dev/null",
        GIT_CONFIG_NOSYSTEM: "1",
        GIT_TERMINAL_PROMPT: "0",
        GIT_CONFIG_COUNT: "5",
        GIT_CONFIG_KEY_0: "core.hooksPath",
        GIT_CONFIG_VALUE_0: "/dev/null",
        GIT_CONFIG_KEY_1: "core.fsmonitor",
        GIT_CONFIG_VALUE_1: "false",
        GIT_CONFIG_KEY_2: "submodule.recurse",
        GIT_CONFIG_VALUE_2: "false",
        GIT_CONFIG_KEY_3: "gc.auto",
        GIT_CONFIG_VALUE_3: "0",
        GIT_CONFIG_KEY_4: "maintenance.auto",
        GIT_CONFIG_VALUE_4: "false",
      });
    }
  });

  test("a chain is restorable fetched in order, and its incremental bundle alone is not", async () => {
    const chain = await createGitBundleChain();
    const directory = await mkdtemp(join(tempRoot, "chain-"));
    const base = {
      bytes: chain.base.bytes.byteLength,
      key: "base",
      path: join(directory, "base.bundle"),
    };
    const tip = {
      bytes: chain.tip.bytes.byteLength,
      key: "tip",
      path: join(directory, "tip.bundle"),
    };
    await writeFile(base.path, chain.base.bytes);
    await writeFile(tip.path, chain.tip.bytes);
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });

    expect(
      await verifier.verify({
        ...tip,
        bases: [base],
        commit: chain.tip.commit,
      }),
    ).toEqual({ status: "restorable" });
    expect(
      await verifier.verify({ ...tip, commit: chain.tip.commit }),
    ).toMatchObject({ status: "unusable" });
    // The base's commit, which the chain has but the last link does not
    // check out: a restore of the last link would land somewhere else.
    expect(
      await verifier.verify({
        ...tip,
        bases: [base],
        commit: chain.base.commit,
      }),
    ).toMatchObject({
      status: "unusable",
      reason: `tip: Checkpoint bundle pins worktree ${chain.tip.commit}, not the manifest's ${chain.base.commit}`,
    });
    // The base must come first: the tip does not stand in for it.
    expect(
      await verifier.verify({
        ...base,
        bases: [tip],
        commit: chain.base.commit,
      }),
    ).toMatchObject({
      status: "unusable",
      reason: expect.stringContaining("tip: "),
    });
    await rm(directory, { force: true, recursive: true });
  });

  // The rule a restore applies (stageCheckpointBundle), so a checkpoint
  // finalize commits is one a restore checks out.
  test.each([
    [
      "without refs/checkpoint/worktree",
      ["refs/checkpoint/head", "refs/heads/main"],
      "Checkpoint bundle is missing refs/checkpoint/head or refs/checkpoint/worktree",
    ],
    [
      "with two branches",
      [
        "refs/checkpoint/head",
        "refs/checkpoint/worktree",
        "refs/heads/a",
        "refs/heads/b",
      ],
      "Checkpoint bundle carries refs a capture does not write: refs/heads/b",
    ],
    [
      "with a ref no capture writes",
      ["refs/checkpoint/head", "refs/checkpoint/worktree", "refs/tags/v1"],
      "Checkpoint bundle carries refs a capture does not write: refs/tags/v1",
    ],
  ])("a bundle %s is unusable", async (_, refs, reason) => {
    const odd = await createGitBundle({ refs });
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });

    expect(
      await verifyBundleBytes(verifier, {
        bytes: odd.bytes,
        commit: odd.commit,
        key: "k",
      }),
    ).toEqual({ status: "unusable", reason });
  });

  test("a rewritten header over a whole pack is unusable", async () => {
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    const swapped = withSwappedTip(bundle);
    const verdict = await verifyBundleBytes(verifier, { ...swapped, key: "k" });
    expect(verdict.status).toBe("unusable");
    if (verdict.status === "unusable") {
      expect(verdict.reason).toContain("git fetch failed");
    }
  });

  test("bytes that fail the structural gate never start git", async () => {
    const calls: string[][] = [];
    const gitRunner: GitCommandRunner = async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stderr: "", stdout: "" };
    };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    const verdict = await verifyBundleBytes(verifier, {
      bytes: bundle.bytes,
      commit: "0".repeat(40),
      key: "k",
    });
    expect(verdict).toEqual({
      status: "unusable",
      reason: `git bundle does not offer ${"0".repeat(40)} as a ref tip`,
    });
    expect(calls).toEqual([]);
  });

  test("leaves no temp file or repository behind, on success or failure", async () => {
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    const before = await readdir(tempRoot);
    await verifyBundleBytes(verifier, {
      bytes: bundle.bytes,
      commit: bundle.commit,
      key: "k",
    });
    await verifyBundleBytes(verifier, { ...withSwappedTip(bundle), key: "k" });
    expect(await readdir(tempRoot)).toEqual(before);
  });

  test("git refusing the pack yields unusable, not a throw", async () => {
    const gitRunner: GitCommandRunner = async (args) =>
      args[0] === "init"
        ? { exitCode: 0, stderr: "", stdout: "" }
        : { exitCode: 128, stderr: "fatal: pack is corrupt\n", stdout: "" };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    const verdict = await verifyBundleBytes(verifier, {
      bytes: bundle.bytes,
      commit: bundle.commit,
      key: "k",
    });
    expect(verdict).toEqual({
      status: "unusable",
      reason: "git fetch failed with exit code 128: fatal: pack is corrupt",
    });
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("an object size wider than git's size_t is a limit of that git, not a verdict", async () => {
    // What CI's git printed for a raised object count. A 32-bit
    // git says the same of a valid object over 4 GiB, so it is retried.
    const stderr =
      "fatal: object size too large for this platform\nerror: index-pack died\n";
    const gitRunner: GitCommandRunner = async (args) =>
      args[0] === "init"
        ? { exitCode: 0, stderr: "", stdout: "" }
        : { exitCode: 1, stderr, stdout: "" };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    const error = await verifyBundleBytes(verifier, {
      bytes: bundle.bytes,
      commit: bundle.commit,
      key: "k",
    }).then(
      () => undefined,
      (thrown: Error) => thrown,
    );
    // Named as a host fault, not as wording this code does not know.
    expect(error?.message).toBe(
      `git fetch failed with exit code 1: ${stderr.trim()}`,
    );
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("a runner that cannot start git throws, and still cleans up", async () => {
    const gitRunner: GitCommandRunner = async () => {
      throw new Error("spawn git ENOENT");
    };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    await expect(
      verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow("spawn git ENOENT");
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("a repository that will not initialise is a fault, not a verdict", async () => {
    const gitRunner: GitCommandRunner = async () => ({
      exitCode: 128,
      stderr: "fatal: cannot mkdir: No space left on device\n",
      stdout: "",
    });
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    await expect(
      verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow("git init failed with exit code 128");
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("a temp root that cannot be written throws instead of rejecting the bundle", async () => {
    const verifier = createGitWorkspaceBundleVerifier({
      tempRoot: join(tempRoot, "missing"),
    });
    await expect(
      verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow("ENOENT");
  });

  test("git dying on the host rather than on the pack throws", async () => {
    for (const stderr of [
      "fatal: unable to write pack: No space left on device\n",
      "fatal: write error: Disk quota exceeded\n",
      "fatal: cannot fork() for git index-pack: Resource temporarily unavailable\n",
      "error: unable to open object pack directory: repo.git/objects/pack: Permission denied\nfatal: index-pack failed\n",
      "error: something this code has never seen\n",
    ]) {
      const gitRunner: GitCommandRunner = async (args) =>
        args[0] === "init"
          ? { exitCode: 0, stderr: "", stdout: "" }
          : { exitCode: 128, stderr, stdout: "" };
      const verifier = createGitWorkspaceBundleVerifier({
        gitRunner,
        tempRoot,
      });
      await expect(
        verifyBundleBytes(verifier, {
          bytes: bundle.bytes,
          commit: bundle.commit,
          key: "k",
        }),
      ).rejects.toThrow(stderr.trim().split("\n")[0] as string);
      expect(await readdir(tempRoot)).toEqual([]);
    }
  });

  test("a git killed by someone else's signal throws", async () => {
    const gitRunner: GitCommandRunner = async (args) =>
      args[0] === "init"
        ? { exitCode: 0, stderr: "", stdout: "" }
        : { exitCode: 128, signal: "SIGKILL", stderr: "", stdout: "" };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    await expect(
      verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow("git fetch was killed by SIGKILL");
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("an inherited alternate object store cannot vouch for a commit the pack lacks", async () => {
    // A second repository holds a commit the bundle never carried; with the
    // host's GIT_ALTERNATE_OBJECT_DIRECTORIES pointing at it, git would find
    // the commit there and the connectivity check would pass.
    const other = await createGitBundle({ message: "elsewhere" });
    const alternate = await mkdtemp(join(tempRoot, "alternate-"));
    await defaultGitRunner(["init", "--quiet", "--bare", "."], {
      cwd: alternate,
      env: {},
    });
    await writeFile(join(alternate, "other.bundle"), other.bytes);
    const unbundle = await defaultGitRunner(
      [
        "-c",
        "maintenance.auto=false",
        "fetch",
        "--quiet",
        "--no-tags",
        "other.bundle",
        `${other.ref}:refs/other`,
      ],
      { cwd: alternate, env: {} },
    );
    expect(unbundle.exitCode).toBe(0);
    const text = new TextDecoder("latin1").decode(bundle.bytes);
    const header = text.slice(0, text.indexOf("\n\n"));
    const bytes = new Uint8Array(bundle.bytes);
    bytes.set(
      new TextEncoder().encode(header.replace(bundle.commit, other.commit)),
      0,
    );
    const previous = process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
    process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = join(alternate, "objects");
    try {
      const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
      const verdict = await verifyBundleBytes(verifier, {
        bytes,
        commit: other.commit,
        key: "k",
      });
      expect(verdict.status).toBe("unusable");
    } finally {
      if (previous === undefined) {
        delete process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES;
      } else {
        process.env.GIT_ALTERNATE_OBJECT_DIRECTORIES = previous;
      }
      await rm(alternate, { force: true, recursive: true });
    }
  });

  test("a ref name git would refuse never reaches a refspec or stderr", async () => {
    for (const ref of [
      "refs/heads/permission denied",
      "refs/heads/main.",
      "refs/heads/main.lock",
      "refs/heads/.hidden",
      "refs/heads/a..b",
      "refs/heads/a@{b",
      "refs/heads/a~b",
      "refs/heads/a^b",
      "refs/heads/a:b",
      "refs/heads/a?b",
      "refs/heads/a*b",
      "refs/heads/a[b",
      "refs/heads/a\\b",
      "refs/heads/a\u0007b",
      "refs/heads//b",
      "refs/heads/",
      "main",
    ]) {
      const text = new TextDecoder("latin1").decode(bundle.bytes);
      const headerEnd = text.indexOf("\n\n");
      const header = text.slice(0, headerEnd).replace(bundle.ref, ref);
      const bytes = new Uint8Array(
        Buffer.concat([
          Buffer.from(header, "utf8"),
          bundle.bytes.subarray(headerEnd),
        ]),
      );
      const calls: string[][] = [];
      const gitRunner: GitCommandRunner = async (args) => {
        calls.push([...args]);
        return { exitCode: 0, stderr: "", stdout: "" };
      };
      const verifier = createGitWorkspaceBundleVerifier({
        gitRunner,
        tempRoot,
      });
      const verdict = await verifyBundleBytes(verifier, {
        bytes,
        commit: bundle.commit,
        key: "k",
      });
      expect(verdict).toEqual({
        status: "unusable",
        reason: `git bundle ref name is not one git would accept: ${JSON.stringify(ref)}`,
      });
      expect(calls).toEqual([]);
    }
  });

  test("ref names git bundles actually write pass the gate", async () => {
    for (const ref of [
      "refs/heads/main",
      "refs/heads/feature/x-1.2_y",
      "refs/heads/feature+foo",
      "refs/heads/기능/한글",
      "refs/heads/a@b#c=d,e;f",
      "refs/tags/v1.0.0",
      "HEAD",
    ]) {
      const text = new TextDecoder("latin1").decode(bundle.bytes);
      const headerEnd = text.indexOf("\n\n");
      const header = text.slice(0, headerEnd).replace(bundle.ref, ref);
      const bytes = new Uint8Array(
        Buffer.concat([
          Buffer.from(header, "utf8"),
          bundle.bytes.subarray(headerEnd),
        ]),
      );
      const calls: string[][] = [];
      const gitRunner: GitCommandRunner = async (args) => {
        calls.push([...args]);
        return { exitCode: 0, stderr: "", stdout: "" };
      };
      const verifier = createGitWorkspaceBundleVerifier({
        gitRunner,
        tempRoot,
      });
      await verifyBundleBytes(verifier, {
        bytes,
        commit: bundle.commit,
        key: "k",
      });
      expect(calls.map((args) => args[0])).toEqual([
        "init",
        "-c",
        "for-each-ref",
      ]);
    }
  });

  test("a filtered bundle is refused before git and by git alike", async () => {
    const source = await mkdtemp(join(tempRoot, "filtered-"));
    const env = {
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_AUTHOR_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
    };
    const run = async (...args: string[]) => {
      const result = await defaultGitRunner(args, { cwd: source, env });
      expect(result.exitCode).toBe(0);
      return result.stdout.trim();
    };
    await run("init", "--quiet", "--initial-branch=main", ".");
    await writeFile(join(source, "file.txt"), "x\n");
    await run("add", "file.txt");
    await run("commit", "--quiet", "-m", "c");
    const commit = await run("rev-parse", "HEAD");
    const path = join(source, "filtered.bundle");
    await run(
      "bundle",
      "create",
      "--version=3",
      path,
      "--filter=blob:none",
      "main",
    );
    const bytes = new Uint8Array(await readFile(path));
    await rm(source, { force: true, recursive: true });

    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    expect(
      await verifyBundleBytes(verifier, { bytes, commit, key: "k" }),
    ).toEqual({
      status: "unusable",
      reason:
        "git bundle is filtered (filter=blob:none) and omits objects a restore needs",
    });
    // The gate exists for older or differently configured gits; this one
    // refuses the same pack on its own, which is what the gate stands in for.
    const repository = await mkdtemp(join(tempRoot, "repo-"));
    await defaultGitRunner(["init", "--quiet", "--bare", "."], {
      cwd: repository,
      env: {},
    });
    await writeFile(join(repository, "f.bundle"), bytes);
    const fetch = await defaultGitRunner(
      [
        "-c",
        "maintenance.auto=false",
        "fetch",
        "--quiet",
        "--no-tags",
        "f.bundle",
        "refs/heads/main:refs/verify/tip",
      ],
      { cwd: repository, env: {} },
    );
    await rm(repository, { force: true, recursive: true });
    expect(fetch.exitCode).not.toBe(0);
    expect(fetch.stderr).toContain("did not send all necessary objects");
  });

  test("a bundle recorded against HEAD, as `git bundle create … HEAD` writes it, is not a checkpoint a restore checks out", async () => {
    const source = await mkdtemp(join(tempRoot, "head-"));
    const env = {
      GIT_AUTHOR_EMAIL: "t@example.invalid",
      GIT_AUTHOR_NAME: "t",
      GIT_COMMITTER_EMAIL: "t@example.invalid",
      GIT_COMMITTER_NAME: "t",
    };
    const run = async (...args: string[]) => {
      const result = await defaultGitRunner(args, { cwd: source, env });
      expect(result.exitCode).toBe(0);
      return result.stdout.trim();
    };
    await run("init", "--quiet", "--initial-branch=main", ".");
    await writeFile(join(source, "file.txt"), "x\n");
    await run("add", "file.txt");
    await run("commit", "--quiet", "-m", "c");
    const commit = await run("rev-parse", "HEAD");
    const path = join(source, "head.bundle");
    await run("bundle", "create", path, "HEAD");
    const bytes = new Uint8Array(await readFile(path));
    await rm(source, { force: true, recursive: true });
    expect(new TextDecoder("latin1").decode(bytes.subarray(0, 80))).toContain(
      `${commit} HEAD`,
    );

    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    expect(
      await verifyBundleBytes(verifier, { bytes, commit, key: "k" }),
    ).toEqual({
      status: "unusable",
      reason: "Checkpoint bundle carries refs a capture does not write: HEAD",
    });
  });

  test("a pack padded after its objects, with the trailer recomputed, is refused by git and reported as unusable", async () => {
    // Passes every byte-level check: the header is intact and the trailing
    // sha1 covers the padded body. Only index-pack notices.
    const text = new TextDecoder("latin1").decode(bundle.bytes);
    const packOffset = text.indexOf("\n\n") + 2;
    const body = Buffer.concat([
      bundle.bytes.subarray(packOffset, bundle.bytes.byteLength - 20),
      Buffer.from("JUNKJUNK"),
    ]);
    const bytes = new Uint8Array(
      Buffer.concat([
        bundle.bytes.subarray(0, packOffset),
        body,
        createHash("sha1").update(body).digest(),
      ]),
    );
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    const verdict = await verifyBundleBytes(verifier, {
      bytes,
      commit: bundle.commit,
      key: "k",
    });
    expect(verdict.status).toBe("unusable");
    if (verdict.status === "unusable") {
      expect(verdict.reason).toContain("git fetch failed");
    }
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("a pack whose object count was raised, with the trailer recomputed, is never restorable", async () => {
    const text = new TextDecoder("latin1").decode(bundle.bytes);
    const packOffset = text.indexOf("\n\n") + 2;
    const body = Buffer.from(
      bundle.bytes.subarray(packOffset, bundle.bytes.byteLength - 20),
    );
    body.writeUInt32BE(body.readUInt32BE(8) + 1, 8);
    const bytes = new Uint8Array(
      Buffer.concat([
        bundle.bytes.subarray(0, packOffset),
        body,
        createHash("sha1").update(body).digest(),
      ]),
    );
    // index-pack reads the recomputed trailer as the missing object, so what
    // it says depends on those twenty bytes, which differ with every fixture:
    // usually a premature end of the pack (unusable), but git 2.47 on Linux
    // sometimes aborts on `BUG: git-zlib.c:58: total_in mismatch` instead
    // ("index-pack died of signal 6"), where the bytes declare a huge object
    // the memory cap refuses the allocation ("Out of memory"), and where
    // the size header runs past size_t index-pack stops there ("object size
    // too large for this platform", ). All three are retryable throws.
    const verifier = createGitWorkspaceBundleVerifier({ tempRoot });
    const outcome = await verifyBundleBytes(verifier, {
      bytes,
      commit: bundle.commit,
      key: "k",
    }).then(
      (verdict) => verdict.status,
      (error: Error) => error.message,
    );
    expect(outcome).not.toBe("restorable");
    if (outcome !== "unusable") {
      expect(outcome).toMatch(
        /died of signal|Out of memory|too large for this platform/,
      );
    }
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("a pack declaring more objects than the ceiling is refused before git", async () => {
    const text = new TextDecoder("latin1").decode(bundle.bytes);
    const packOffset = text.indexOf("\n\n") + 2;
    const body = Buffer.from(
      bundle.bytes.subarray(packOffset, bundle.bytes.byteLength - 20),
    );
    body.writeUInt32BE(5_000_000, 8);
    const bytes = new Uint8Array(
      Buffer.concat([
        bundle.bytes.subarray(0, packOffset),
        body,
        createHash("sha1").update(body).digest(),
      ]),
    );
    const calls: string[][] = [];
    const gitRunner: GitCommandRunner = async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stderr: "", stdout: "" };
    };
    const verifier = createGitWorkspaceBundleVerifier({ gitRunner, tempRoot });
    expect(
      await verifyBundleBytes(verifier, {
        bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).toEqual({
      status: "unusable",
      reason:
        "git bundle declares 5000000 objects, over the 1000000 the control plane will index",
    });
    expect(calls).toEqual([]);
  });

  test("a git that outlives the timeout is killed and reported as a fault, not a verdict", async () => {
    // A stand-in git on PATH that never returns is the one way to make the
    // real runner wait; the init call still runs the real binary.
    const bin = join(tempRoot, "bin");
    await mkdir(bin);
    await writeFile(join(bin, "git"), "#!/bin/sh\n/bin/sleep 30\n", {
      mode: 0o755,
    });
    const verifier = createGitWorkspaceBundleVerifier({
      gitRunner: async (args, options) =>
        args[0] === "init"
          ? defaultGitRunner(args, options)
          : defaultGitRunner(args, {
              ...options,
              env: { ...options.env, PATH: bin },
              timeoutMs: 200,
            }),
      tempRoot,
    });
    const started = Date.now();
    await expect(
      verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow(
      `git fetch failed with exit code ${GIT_TIMEOUT_EXIT_CODE}: git exceeded 200ms`,
    );
    expect(Date.now() - started).toBeLessThan(5_000);
    await rm(bin, { force: true, recursive: true });
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("every git call runs under the limits, sized from the bundle", async () => {
    const calls: { args: readonly string[]; options: GitCommandOptions }[] = [];
    const verifier = createGitWorkspaceBundleVerifier({
      gitRunner: async (args, options) => {
        calls.push({ args, options });
        return defaultGitRunner(args, options);
      },
      tempRoot,
    });
    expect(
      await verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).toEqual({ status: "restorable" });
    expect(calls.map((call) => call.args[0])).toEqual([
      "init",
      "-c",
      "for-each-ref",
      "rev-list",
    ]);
    for (const { options } of calls) {
      expect(options.limits).toEqual({
        cpuSeconds: DEFAULT_GIT_VERIFY_TIMEOUT_MS / 1000,
        // Three objects: the index outweighs a bundle this small.
        fileSizeBytes: 1024 + 3 * 40 + 1024 * 1024,
        memoryBytes: DEFAULT_MAX_GIT_MEMORY_BYTES,
      });
      const { TMPDIR } = options.env;
      expect(TMPDIR?.startsWith(join(tempRoot, "bundle-verify-"))).toBe(true);
    }
    expect(calls[1]?.args.join(" ")).toContain("-c pack.threads=1");
  });

  test("the timeout and CPU limit grow with the bundle above the reference size", async () => {
    const MiB = 1024 * 1024;
    expect(gitVerifyTimeoutMs(0)).toBe(DEFAULT_GIT_VERIFY_TIMEOUT_MS);
    expect(gitVerifyTimeoutMs(256 * MiB)).toBe(60_000);
    expect(gitVerifyTimeoutMs(512 * MiB)).toBe(120_000);
    expect(gitVerifyTimeoutMs(1024 * MiB)).toBe(240_000);
    // The floor is the configured timeout, however small the bundle.
    expect(gitVerifyTimeoutMs(1, 90_000)).toBe(90_000);

    // What the verifier hands git for a bundle the service says is 512 MiB.
    const seen: GitCommandOptions[] = [];
    const verifier = createGitWorkspaceBundleVerifier({
      gitRunner: async (args, options) => {
        seen.push(options);
        return defaultGitRunner(args, options);
      },
      tempRoot,
    });
    // Outside `tempRoot`, which other tests expect the verifier to leave empty.
    const directory = await mkdtemp(join(tmpdir(), "verifier-budget-"));
    try {
      const path = join(directory, "workspace.bundle");
      await writeFile(path, bundle.bytes);
      await verifier.verify({
        bytes: 512 * MiB,
        commit: bundle.commit,
        key: "k",
        path,
      });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
    expect(seen.length).toBeGreaterThan(0);
    for (const options of seen) {
      expect(options.timeoutMs).toBe(120_000);
      expect(options.limits?.cpuSeconds).toBe(120);
    }
  });

  test("a git or helper stopped by a resource limit throws, never unusable", async () => {
    // What git 2.47 on Linux prints when prlimit's caps bite: RLIMIT_AS as
    // index-pack's malloc failure, RLIMIT_FSIZE and RLIMIT_CPU as its death
    // by SIGXFSZ (25) or SIGKILL (9) reported by fetch.
    for (const stderr of [
      "fatal: Out of memory, malloc failed (tried to allocate 503316546 bytes)\nerror: index-pack died\n",
      "error: index-pack died of signal 25\nerror: index-pack died\n",
      "error: index-pack died of signal 9\nerror: index-pack died\n",
    ]) {
      const gitRunner: GitCommandRunner = async (args) =>
        args[0] === "init"
          ? { exitCode: 0, stderr: "", stdout: "" }
          : { exitCode: 1, stderr, stdout: "" };
      const verifier = createGitWorkspaceBundleVerifier({
        gitRunner,
        tempRoot,
      });
      await expect(
        verifyBundleBytes(verifier, {
          bytes: bundle.bytes,
          commit: bundle.commit,
          key: "k",
        }),
      ).rejects.toThrow(stderr.trim().split("\n")[0] as string);
      expect(await readdir(tempRoot)).toEqual([]);
    }
    // A helper killed after it had already complained is still a kill: the
    // complaint is not the reason git stopped.
    const complainedThenKilled = createGitWorkspaceBundleVerifier({
      gitRunner: async (args) =>
        args[0] === "init"
          ? { exitCode: 0, stderr: "", stdout: "" }
          : {
              exitCode: 1,
              stderr:
                "error: object 1234: badDate: invalid author/committer line - bad date\nerror: index-pack died of signal 25\nerror: index-pack died\n",
              stdout: "",
            },
      tempRoot,
    });
    await expect(
      verifyBundleBytes(complainedThenKilled, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow("died of signal 25");
    // The limit hitting git itself rather than a helper.
    for (const signal of ["SIGXFSZ", "SIGXCPU", "SIGKILL"]) {
      const verifier = createGitWorkspaceBundleVerifier({
        gitRunner: async (args) =>
          args[0] === "init"
            ? { exitCode: 0, stderr: "", stdout: "" }
            : { exitCode: 128, signal, stderr: "", stdout: "" },
        tempRoot,
      });
      await expect(
        verifyBundleBytes(verifier, {
          bytes: bundle.bytes,
          commit: bundle.commit,
          key: "k",
        }),
      ).rejects.toThrow(`git fetch was killed by ${signal}`);
    }
  });

  test("a bundle cannot pass its refusal off as a killed helper by echoing the words", async () => {
    // fsck quotes a rejected `.gitmodules` URL, and a config value can carry
    // an escaped newline, so the words can even start a line of their own.
    for (const echoed of [
      "error: object 1234: gitmodulesUrl: disallowed submodule url: -died of signal\n",
      "error: object 1234: gitmodulesUrl: disallowed submodule url: -x\nerror: index-pack died of signal 9\n",
    ]) {
      const verifier = createGitWorkspaceBundleVerifier({
        gitRunner: async (args) =>
          args[0] === "init"
            ? { exitCode: 0, stderr: "", stdout: "" }
            : {
                exitCode: 1,
                stderr: `${echoed}fatal: fsck error in packed object\nerror: index-pack died\n`,
                stdout: "",
              },
        tempRoot,
      });
      const verdict = await verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      });
      expect(verdict.status).toBe("unusable");
    }
  });

  test("output cut short is not classified, even when what survived reads as a refusal", async () => {
    const verifier = createGitWorkspaceBundleVerifier({
      gitRunner: async (args) =>
        args[0] === "init"
          ? { exitCode: 0, stderr: "", stdout: "" }
          : {
              exitCode: 128,
              stderr: "error: object 1234: fsck error in packed object\n",
              stdout: "",
              truncated: true,
            },
      tempRoot,
    });
    await expect(
      verifyBundleBytes(verifier, {
        bytes: bundle.bytes,
        commit: bundle.commit,
        key: "k",
      }),
    ).rejects.toThrow("output cut short");
  });

  test.skipIf(process.platform !== "linux")(
    "on Linux an object bigger than the memory cap kills index-pack and throws",
    async () => {
      // Incompressible, so the bundle stays as big as the object and
      // index-pack has to hold all of it at once.
      const big = await createGitBundle({
        contents: new Uint8Array(randomBytes(16 * 1024 * 1024)),
      });
      const capped = createGitWorkspaceBundleVerifier({
        maxGitMemoryBytes: 16 * 1024 * 1024,
        tempRoot,
      });
      await expect(
        verifyBundleBytes(capped, {
          bytes: big.bytes,
          commit: big.commit,
          key: "k",
        }),
      ).rejects.toThrow("Out of memory");
      expect(await readdir(tempRoot)).toEqual([]);
      // Same bundle, default cap: the limit, not the bundle, was the cause.
      const roomy = createGitWorkspaceBundleVerifier({ tempRoot });
      expect(
        await verifyBundleBytes(roomy, {
          bytes: big.bytes,
          commit: big.commit,
          key: "k",
        }),
      ).toEqual({ status: "restorable" });
    },
    60_000,
  );
});

describe("git workspace bundle verifier, light chains", () => {
  const upstream = `${CHECKPOINT_UPSTREAM_PREFIX}heads/main`;
  let root: string;
  let repo: string;
  /** The remote's commit the session started from, and the one before it. */
  let base: string;
  let older: string;
  /** The first capture: HEAD after two local commits, and its snapshot. */
  let head: string;
  let worktree: string;
  /** Every object the first capture has and `base` does not reach. */
  let fresh: string[];
  /** What the first bundle packs: `fresh` and what stands in for the remote. */
  let carried: string[];
  /** The base's `.gitattributes`, which git's fsck reads for every folder. */
  let attributes: string[];
  let changed: { additions: number; deletions: number; filesChanged: number };
  /** The second capture, packing only what the first does not carry. */
  let later: { head: string; packed: string[]; worktree: string };

  async function git(
    args: string[],
    stdin?: string,
    inside = repo,
  ): Promise<Buffer> {
    const handle = Bun.spawn(["git", ...args], {
      cwd: inside,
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
      stdin: stdin === undefined ? "ignore" : new Blob([stdin]),
      stdout: "pipe",
    });
    const [exitCode, stderr, stdout] = await Promise.all([
      handle.exited,
      new Response(handle.stderr).text(),
      new Response(handle.stdout).arrayBuffer(),
    ]);
    if (exitCode !== 0) throw new Error(`git ${args.join(" ")}: ${stderr}`);
    return Buffer.from(stdout);
  }
  const lines = async (...args: string[]) =>
    (await git(args)).toString().split("\n").filter(Boolean);
  const one = async (...args: string[]) => (await lines(...args))[0] as string;
  const reached = async (...revisions: string[]) =>
    (await lines("rev-list", "--objects", ...revisions)).map((line) =>
      line.slice(0, 40),
    );
  const commit = async (message: string) => {
    await git(["add", "-A"]);
    await git(["commit", "--quiet", "-m", message]);
    return one("rev-parse", "HEAD");
  };
  /** The commit a capture makes of the workspace as it stands, on `on`. */
  const snapshot = async (on: string) => {
    await git(["add", "-A"]);
    const tree = await one("write-tree");
    return one("commit-tree", "-p", on, "-m", "snapshot", tree);
  };
  const captured = (
    at: string,
    snapshotted: string,
  ): Array<[name: string, oid: string]> => [
    [CHECKPOINT_HEAD_REF, at],
    [CHECKPOINT_WORKTREE_REF, snapshotted],
    ["refs/heads/main", at],
    [upstream, base],
  ];

  /**
   * A bundle as a light capture writes it: git's pack of exactly `objects`,
   * whole and not thin, under a header written by hand.
   */
  async function lightBundle(
    objects: readonly string[],
    prerequisites: readonly string[],
    refs: ReadonlyArray<readonly [name: string, oid: string]>,
    inside = repo,
  ): Promise<Uint8Array> {
    const pack = await git(
      ["pack-objects", "--stdout", "--delta-base-offset"],
      `${objects.join("\n")}\n`,
      inside,
    );
    const header = [
      "# v2 git bundle",
      ...prerequisites.map((oid) => `-${oid}`),
      ...refs.map(([name, oid]) => `${oid} ${name}`),
      "",
      "",
    ].join("\n");
    return new Uint8Array(Buffer.concat([Buffer.from(header), pack]));
  }

  /** Asks about `chain`, oldest first, each link in a file of its own. */
  async function judge(
    chain: readonly Uint8Array[],
    asked: {
      commit: string;
      diffFrom?: { upstream: true };
      needs?: readonly string[];
    },
    gitRunner?: GitCommandRunner,
  ) {
    const directory = await mkdtemp(join(root, "spool-"));
    try {
      const files = await Promise.all(
        chain.map(async (bytes, at) => {
          const path = join(directory, `${at}.bundle`);
          await writeFile(path, bytes);
          return { bytes: bytes.byteLength, key: `link-${at}`, path };
        }),
      );
      const tip = files[files.length - 1] as (typeof files)[number];
      return await createGitWorkspaceBundleVerifier({
        tempRoot,
        ...(gitRunner === undefined ? {} : { gitRunner }),
      }).verify({
        ...tip,
        ...(files.length > 1 ? { bases: files.slice(0, -1) } : {}),
        ...asked,
      });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
  }

  beforeAll(async () => {
    root = await mkdtemp(join(tmpdir(), "verifier-light-test-"));
    repo = join(root, "repo");
    await mkdir(join(repo, "dir"), { recursive: true });
    await git(["init", "--quiet", "--initial-branch=main", "."]);
    await writeFile(join(repo, ".gitattributes"), "* text=auto\n");
    await writeFile(join(repo, "a.txt"), "one\n");
    await writeFile(join(repo, "dir", "b.txt"), "kept\n");
    // Never touched by the session, so no bundle carries what they hold.
    await writeFile(join(repo, "untouched.txt"), "only the remote has this\n");
    await writeFile(join(repo, "dir", "untouched.txt"), "nor this\n");
    older = await commit("the remote's history");
    await writeFile(join(repo, "dir", "c.txt"), "three\n");
    base = await commit("where the session started");

    await writeFile(join(repo, "a.txt"), "one\nlocal\n");
    await writeFile(join(repo, "n.txt"), "new\n");
    await commit("local");
    await rm(join(repo, "dir", "c.txt"));
    head = await commit("local again");
    await writeFile(join(repo, "dir", "b.txt"), "kept\ndirty\n");
    worktree = await snapshot(head);
    fresh = await reached(head, worktree, "--not", base);
    // In place of the remote: the base's commit and every folder of it, the
    // attributes git's fsck reads, and the old side of each changed file.
    const listed = (await lines("ls-tree", "-r", "-t", base)).map((line) => {
      const [entry = "", path = ""] = line.split("\t");
      const [, type = "", oid = ""] = entry.split(" ");
      return { oid, path, type };
    });
    const oldSides = (
      await lines("diff-tree", "-r", "--raw", "--no-abbrev", base, worktree)
    ).map((line) => line.split(" ")[2] as string);
    attributes = listed
      .filter(({ path }) => /(^|\/)\.git(attributes|modules)$/.test(path))
      .map(({ oid }) => oid);
    carried = [
      ...fresh,
      base,
      await one("rev-parse", `${base}^{tree}`),
      ...listed.filter(({ type }) => type === "tree").map(({ oid }) => oid),
      ...attributes,
      ...oldSides.filter((oid) => !/^0+$/.test(oid)),
    ];
    const totals = await one("diff", "--shortstat", "-M", base, worktree);
    const count = (word: RegExp) => Number(word.exec(totals)?.[1] ?? "0");
    changed = {
      additions: count(/(\d+) insertions?\(\+\)/),
      deletions: count(/(\d+) deletions?\(-\)/),
      filesChanged: count(/(\d+) files? changed/),
    };

    const laterHead = await commit("local, a third time");
    await writeFile(join(repo, "n.txt"), "new\nmore\n");
    const laterWorktree = await snapshot(laterHead);
    later = {
      head: laterHead,
      packed: await reached(
        laterHead,
        laterWorktree,
        "--not",
        base,
        head,
        worktree,
      ),
      worktree: laterWorktree,
    };
  });

  afterAll(async () => {
    await rm(root, { force: true, recursive: true });
  });

  test("a light bundle is restorable without its remote", async () => {
    const bytes = await lightBundle(carried, [base], captured(head, worktree));
    // What the bundle leaves to the remote: the history below the base, and
    // the files of the base the session did not change.
    for (const left of [
      older,
      await one("rev-parse", `${base}:untouched.txt`),
      await one("rev-parse", `${base}:dir/untouched.txt`),
    ]) {
      expect(carried).not.toContain(left);
    }

    expect(await judge([bytes], { commit: worktree, needs: [base] })).toEqual({
      status: "restorable",
    });
    // Counted against the commit the branch tracks, which only the remote
    // has the history of.
    expect(changed).toEqual({ additions: 3, deletions: 1, filesChanged: 4 });
    expect(
      await judge([bytes], {
        commit: worktree,
        diffFrom: { upstream: true },
        needs: [base],
      }),
    ).toMatchObject({ diff: changed, status: "restorable" });
    // The history really is left out: to a workspace with no remote the same
    // bytes are a bundle that cannot be fetched.
    expect(await judge([bytes], { commit: worktree })).toEqual({
      status: "unusable",
      reason:
        "git bundle needs 1 prerequisite commit(s) a fresh workspace does not have",
    });
    expect(await readdir(tempRoot)).toEqual([]);
  });

  test("a light bundle missing any one new object is unusable", async () => {
    // Three commits, their folders and the files they wrote.
    expect(fresh.length).toBeGreaterThanOrEqual(10);
    for (const gone of fresh) {
      const bytes = await lightBundle(
        carried.filter((oid) => oid !== gone),
        [base],
        captured(head, worktree),
      );
      const verdict = await judge([bytes], { commit: worktree, needs: [base] });
      // Whichever of git's wordings it is, it comes back as a verdict.
      expect({ gone, ...verdict }).toMatchObject({ gone, status: "unusable" });
    }
    expect(await readdir(tempRoot)).toEqual([]);
  }, 120_000);

  test("a light bundle that needs a commit its manifest does not name is unusable", async () => {
    const bytes = await lightBundle(carried, [base], captured(head, worktree));

    expect(await judge([bytes], { commit: worktree, needs: [older] })).toEqual({
      status: "unusable",
      reason:
        "git bundle needs 1 prerequisite commit(s) no earlier bundle offers as a ref tip",
    });
  });

  /** A stash-like commit on `on` that holds one file nothing else has. */
  const stashOn = async (on: string) => {
    const blob = (
      await git(["hash-object", "-w", "--stdin"], `stashed on ${on}\n`)
    )
      .toString()
      .trim();
    const tree = (await git(["mktree"], `100644 blob ${blob}\tstash.txt\n`))
      .toString()
      .trim();
    return one("commit-tree", tree, "-p", on, "-m", "WIP on main");
  };
  const stashRefs = (stash: string, count: number) =>
    Array.from({ length: count }, (_, at): [string, string] => [
      `${CHECKPOINT_STASH_PREFIX}${at}`,
      stash,
    ]);

  test("a bundle with stash entries is restorable, and one missing a stash object is unusable", async () => {
    const stash = await stashOn(head);
    const own = await reached(stash, "--not", base, head, worktree);
    expect(own).toHaveLength(3);
    const refs = [...captured(head, worktree), ...stashRefs(stash, 20)];

    // Twenty entries, more than the refs a capture writes besides them.
    expect(
      await judge([await lightBundle([...carried, ...own], [base], refs)], {
        commit: worktree,
        needs: [base],
      }),
    ).toEqual({ status: "restorable" });
    for (const gone of own) {
      const bytes = await lightBundle(
        [...carried, ...own].filter((oid) => oid !== gone),
        [base],
        refs,
      );
      expect(
        await judge([bytes], { commit: worktree, needs: [base] }),
      ).toMatchObject({ status: "unusable" });
    }
  });

  test("a light bundle whose stash builds on a commit the manifest does not name is unusable", async () => {
    const stash = await stashOn(older);
    const own = await reached(stash, "--not", older);
    const listed = (await lines("ls-tree", "-r", "-t", older)).map((line) => {
      const [entry = "", path = ""] = line.split("\t");
      const [, type = "", oid = ""] = entry.split(" ");
      return { oid, path, type };
    });
    const olderSide = [
      older,
      await one("rev-parse", `${older}^{tree}`),
      ...listed
        .filter(
          ({ path, type }) =>
            type === "tree" || /(^|\/)\.git(attributes|modules)$/.test(path),
        )
        .map(({ oid }) => oid),
    ];
    const refs = [...captured(head, worktree), ...stashRefs(stash, 1)];
    const whole = [...carried, ...own, ...olderSide];

    expect(
      await judge([await lightBundle(whole, [base, older], refs)], {
        commit: worktree,
        needs: [base, older],
      }),
    ).toEqual({ status: "restorable" });
    expect(
      await judge([await lightBundle([...carried, ...own], [base], refs)], {
        commit: worktree,
        needs: [base],
      }),
    ).toMatchObject({ status: "unusable" });
  });

  test("a light chain is judged in order", async () => {
    const first = await lightBundle(carried, [base], captured(head, worktree));
    const tips = captured(later.head, later.worktree);
    const second = await lightBundle(later.packed, [head], tips);

    expect(
      await judge([first, second], { commit: later.worktree, needs: [base] }),
    ).toEqual({ status: "restorable" });
    // Alone, it asks for a commit neither the remote nor a link before it has.
    expect(
      await judge([second], { commit: later.worktree, needs: [base] }),
    ).toEqual({
      status: "unusable",
      reason:
        "git bundle needs 1 prerequisite commit(s) no earlier bundle offers as a ref tip",
    });
    // The same commits under a header asking only for what the remote has,
    // with the attributes fsck reads: fine in its place, and ahead of the
    // link it stands on it is the walk that refuses, since the commits it
    // builds on have not arrived.
    const relabelled = await lightBundle(
      [...later.packed, ...attributes],
      [base],
      tips,
    );
    expect(
      await judge([first, relabelled], {
        commit: later.worktree,
        needs: [base],
      }),
    ).toEqual({ status: "restorable" });
    expect(
      await judge([relabelled, first], { commit: worktree, needs: [base] }),
    ).toMatchObject({
      status: "unusable",
      reason: expect.stringContaining("git rev-list failed"),
    });
  });

  test("a light chain may come to need more of the remote, carried by the link that builds on it", async () => {
    const first = await lightBundle(carried, [base], captured(head, worktree));
    const tree = await one("rev-parse", `${worktree}^{tree}`);
    const side = await one("commit-tree", "-p", older, "-m", "side", tree);
    const tips = captured(side, side);
    const stand = [
      older,
      ...(await lines("rev-list", "--objects", "--no-walk", older))
        .map((line) => line.slice(0, 40))
        .filter((oid) => !carried.includes(oid)),
    ];
    const second = await lightBundle([side, ...stand], [older], tips);
    const needs = [base, older];

    expect(await judge([first, second], { commit: side, needs })).toEqual({
      status: "restorable",
    });
    // Named by the manifest and held by no link: nothing shows what it is.
    const without = await lightBundle([side], [older], tips);
    expect(
      await judge([first, without], { commit: side, needs }),
    ).toMatchObject({
      status: "unusable",
      reason: expect.stringContaining(`Could not read ${older}`),
    });
    // A link is opened before the ones after it, so it cannot count on them.
    expect(
      await judge([without, first, second], { commit: side, needs }),
    ).toMatchObject({
      status: "unusable",
      reason: expect.stringContaining("git rev-list failed"),
    });
  });

  test("a light pack is checked object by object, as a fetch checks one", async () => {
    // Every folder names the attributes file, and git's fsck reads it: left
    // out, the walk still passes, since the remote has it, and fsck does not.
    const bytes = await lightBundle(
      carried.filter((oid) => !attributes.includes(oid)),
      [base],
      captured(head, worktree),
    );

    expect(
      await judge([bytes], { commit: worktree, needs: [base] }),
    ).toMatchObject({
      status: "unusable",
      reason: expect.stringContaining("fsck error"),
    });
  });

  test("a light pack built on objects it does not carry is unusable, one delta or many", async () => {
    const bytes = await lightBundle(carried, [base], captured(head, worktree));
    for (const stderr of [
      "fatal: pack has 1 unresolved delta\n",
      "fatal: pack has 2 unresolved deltas\n",
    ]) {
      const gitRunner: GitCommandRunner = async (args, options) =>
        args.includes("index-pack")
          ? { exitCode: 128, stderr, stdout: "" }
          : defaultGitRunner(args, options);
      expect(
        await judge([bytes], { commit: worktree, needs: [base] }, gitRunner),
      ).toEqual({
        status: "unusable",
        reason: `git index-pack failed with exit code 128: ${stderr.trim()}`,
      });
    }
  });

  test("a light bundle gives git nothing but object ids to read", async () => {
    const calls: string[][] = [];
    const gitRunner: GitCommandRunner = async (args) => {
      calls.push([...args]);
      return { exitCode: 0, stderr: "", stdout: "" };
    };
    const refs = captured(head, worktree);
    const cases: Array<[Uint8Array, string[], string]> = [
      [
        await lightBundle(carried, [base], refs),
        ["--all"],
        "the manifest's remote base names what is not a commit id",
      ],
      [
        await lightBundle(
          carried,
          [base],
          [...refs, ["refs/checkpoint/instructions", "HEAD"]],
        ),
        [base],
        "git bundle lists a ref at what is not an object id",
      ],
      // A value git would resolve as a revision, and one only partly an id:
      // git itself reads neither as a header line.
      ...(await Promise.all(
        [`${head}^{commit}`, `^${head}`].map(
          async (odd): Promise<[Uint8Array, string[], string]> => [
            await lightBundle(
              carried,
              [base],
              [...refs, ["refs/checkpoint/instructions", odd]],
            ),
            [base],
            "git bundle lists a ref at what is not an object id",
          ],
        ),
      )),
      [
        await lightBundle(
          carried,
          [base],
          [
            ...refs,
            ...Array.from({ length: 19 }, (_, at): [string, string] => [
              `${CHECKPOINT_SOURCE_PREFIX}s${at}`,
              head,
            ]),
          ],
        ),
        [base],
        "Checkpoint bundle carries 23 refs, over the 22 a capture writes",
      ],
    ];
    for (const [bytes, needs, reason] of cases) {
      expect(
        await judge([bytes], { commit: worktree, needs }, gitRunner),
      ).toEqual({ status: "unusable", reason });
    }
    expect(calls).toEqual([]);
  });

  test("a light bundle with every ref a capture writes, twenty-two, is restorable", async () => {
    const index = await one(
      "commit-tree",
      "-p",
      head,
      "-m",
      "index",
      await one("rev-parse", `${head}^{tree}`),
    );
    const refs: Array<[string, string]> = [
      ...captured(head, worktree),
      ["refs/checkpoint/instructions", base],
      ["refs/checkpoint/index", index],
      ...Array.from({ length: 16 }, (_, at): [string, string] => [
        `${CHECKPOINT_SOURCE_PREFIX}s${at}`,
        head,
      ]),
    ];
    expect(refs).toHaveLength(22);
    const bytes = await lightBundle([...carried, index], [base], refs);

    expect(await judge([bytes], { commit: worktree, needs: [base] })).toEqual({
      status: "restorable",
    });
  });

  test("a manifest's remote base is read as lowercase ids, each one of them", async () => {
    const bytes = await lightBundle(carried, [base], captured(head, worktree));

    expect(
      await judge([bytes], { commit: worktree, needs: [base.toUpperCase()] }),
    ).toEqual({ status: "restorable" });
    // One bad id among good ones is enough.
    expect(
      await judge([bytes], { commit: worktree, needs: [base, "--all"] }),
    ).toEqual({
      status: "unusable",
      reason: "the manifest's remote base names what is not a commit id",
    });
  });

  test("a bundle with no remote base is not held to what a light bundle is", async () => {
    const whole = await reached(head, worktree);
    const crowded = await lightBundle(
      whole,
      [],
      [
        ...captured(head, worktree),
        ...Array.from({ length: 19 }, (_, at): [string, string] => [
          `${CHECKPOINT_SOURCE_PREFIX}s${at}`,
          head,
        ]),
      ],
    );
    const odd = await lightBundle(
      whole,
      [],
      [...captured(head, worktree), ["refs/checkpoint/instructions", "HEAD"]],
    );

    expect(await judge([crowded], { commit: worktree })).toEqual({
      status: "unusable",
      reason:
        "Checkpoint bundle carries 19 source branches, over the 16 a capture writes",
    });
    // A fetch reads this header, as it always did: git's own failure, which
    // is no verdict on the bundle.
    await expect(judge([odd], { commit: worktree })).rejects.toThrow(
      "git fetch failed with exit code 128",
    );
  });

  test("a light chain's git calls get no room for a thin pack's bases", async () => {
    const first = await lightBundle(carried, [base], captured(head, worktree));
    const second = await lightBundle(
      later.packed,
      [head],
      captured(later.head, later.worktree),
    );
    const directory = await mkdtemp(join(root, "spool-"));
    const seen: GitCommandOptions[] = [];
    try {
      const [bases, tip] = await Promise.all(
        [first, second].map(async (bytes, at) => {
          const path = join(directory, `${at}.bundle`);
          await writeFile(path, bytes);
          return { bytes: 1, key: `link-${at}`, path };
        }),
      );
      expect(
        await createGitWorkspaceBundleVerifier({
          gitRunner: async (args, options) => {
            seen.push(options);
            return defaultGitRunner(args, options);
          },
          tempRoot,
        }).verify({
          ...(tip as NonNullable<typeof tip>),
          bases: [bases as NonNullable<typeof bases>],
          commit: later.worktree,
          diffFrom: { upstream: true },
          needs: [base],
        }),
      ).toMatchObject({ status: "restorable" });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
    expect(seen.length).toBeGreaterThan(0);
    // 1 MiB of slack and the index of the 25 objects the two packs declare,
    // which outweighs two one-byte bundles; a thin pack's room would add
    // 1.5 GiB.
    for (const { limits } of seen) {
      expect(limits?.fileSizeBytes).toBe(1_050_600);
    }
  });

  test("each link of a light chain is indexed on one thread and timed by its own size", async () => {
    const first = await lightBundle(carried, [base], captured(head, worktree));
    const second = await lightBundle(
      later.packed,
      [head],
      captured(later.head, later.worktree),
    );
    const directory = await mkdtemp(join(root, "spool-"));
    const seen: Array<{
      args: readonly string[];
      timeoutMs: number | undefined;
    }> = [];
    try {
      const [bases, tip] = await Promise.all(
        [first, second].map(async (bytes, at) => {
          const path = join(directory, `${at}.bundle`);
          await writeFile(path, bytes);
          // The first link is declared at 512 MiB, the second at its size.
          return {
            bytes: at === 0 ? 512 * 1024 * 1024 : bytes.byteLength,
            key: `link-${at}`,
            path,
          };
        }),
      );
      expect(
        await createGitWorkspaceBundleVerifier({
          gitRunner: async (args, options) => {
            seen.push({ args, timeoutMs: options.timeoutMs });
            return defaultGitRunner(args, options);
          },
          tempRoot,
        }).verify({
          ...(tip as NonNullable<typeof tip>),
          bases: [bases as NonNullable<typeof bases>],
          commit: later.worktree,
          needs: [base],
        }),
      ).toEqual({ status: "restorable" });
    } finally {
      await rm(directory, { force: true, recursive: true });
    }
    const indexed = seen.filter(({ args }) => args.includes("index-pack"));
    // Each link's own walk; the walk of the whole chain names commits by
    // revision, and gets the time of the whole.
    const walked = seen.filter(
      ({ args }) =>
        args.includes("--objects") &&
        !args.some((arg) => arg.endsWith("^{commit}")),
    );
    for (const { args } of indexed) {
      expect(args.join(" ")).toContain("-c pack.threads=1");
    }
    expect(indexed.map(({ timeoutMs }) => timeoutMs)).toEqual([
      120_000, 60_000,
    ]);
    expect(walked.map(({ timeoutMs }) => timeoutMs)).toEqual([120_000, 60_000]);
  });

  test("a big light bundle missing a blob is unusable, however much git lists first", async () => {
    // Enough new objects that git's list of them, were it printed, overruns
    // what the runner keeps of an output and the refusal could not be read.
    const big = join(root, "big");
    await mkdir(join(big, "many"), { recursive: true });
    const inBig = (args: string[], stdin?: string) => git(args, stdin, big);
    const oneInBig = async (...args: string[]) =>
      (await inBig(args)).toString().split("\n").filter(Boolean)[0] as string;
    await inBig(["init", "--quiet", "--initial-branch=main", "."]);
    await writeFile(join(big, "seed.txt"), "seed\n");
    await inBig(["add", "-A"]);
    await inBig(["commit", "--quiet", "-m", "base"]);
    const bigBase = await oneInBig("rev-parse", "HEAD");
    await Promise.all(
      Array.from({ length: 3000 }, (_, at) =>
        writeFile(join(big, "many", `f${at}.txt`), `content ${at}\n`),
      ),
    );
    await inBig(["add", "-A"]);
    await inBig(["commit", "--quiet", "-m", "many"]);
    const bigHead = await oneInBig("rev-parse", "HEAD");
    const bigWorktree = await oneInBig(
      "commit-tree",
      "-p",
      bigHead,
      "-m",
      "snapshot",
      await oneInBig("rev-parse", `${bigHead}^{tree}`),
    );
    const everything = (
      await inBig([
        "rev-list",
        "--objects",
        bigHead,
        bigWorktree,
        "--not",
        bigBase,
      ])
    )
      .toString()
      .split("\n")
      .filter(Boolean)
      .map((line) => line.slice(0, 40));
    const carriedBig = [
      ...everything,
      bigBase,
      await oneInBig("rev-parse", `${bigBase}^{tree}`),
    ];
    const lastBlob = await oneInBig("rev-parse", `${bigHead}:many/f2999.txt`);
    const refs: Array<[string, string]> = [
      [CHECKPOINT_HEAD_REF, bigHead],
      [CHECKPOINT_WORKTREE_REF, bigWorktree],
      ["refs/heads/main", bigHead],
      [upstream, bigBase],
    ];
    const whole = await lightBundle(carriedBig, [bigBase], refs, big);
    const short = await lightBundle(
      carriedBig.filter((oid) => oid !== lastBlob),
      [bigBase],
      refs,
      big,
    );

    expect(
      await judge([whole], { commit: bigWorktree, needs: [bigBase] }),
    ).toEqual({ status: "restorable" });
    expect(
      await judge([short], { commit: bigWorktree, needs: [bigBase] }),
    ).toMatchObject({ status: "unusable" });
    expect(await readdir(tempRoot)).toEqual([]);
  }, 120_000);

  test("a light bundle whose ref cannot be named is a fault, not a verdict", async () => {
    const bytes = await lightBundle(carried, [base], captured(head, worktree));
    const gitRunner: GitCommandRunner = async (args, options) =>
      args.includes("update-ref")
        ? { exitCode: 128, stderr: "fatal: cannot lock ref\n", stdout: "" }
        : defaultGitRunner(args, options);

    await expect(
      judge([bytes], { commit: worktree, needs: [base] }, gitRunner),
    ).rejects.toThrow("git update-ref failed with exit code 128");
    expect(await readdir(tempRoot)).toEqual([]);
  });
});

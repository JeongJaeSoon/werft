import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { mkdir, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BootstrapClaimResponse,
  CheckpointRef,
  CheckpointRequest,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import type {
  CheckpointManifest,
  CheckpointPreparation,
  ImageRuntime,
  TranscriptMirror,
} from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import { createGitWorkspaceBundleVerifier } from "@werft-ai/storage";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { isolatedGit } from "@werft-ai/testkit/git";
import {
  type GitHttpServer,
  startGitHttpServer,
} from "@werft-ai/testkit/git-http";
import { fetchBranchInstructions } from "./branch-instructions.ts";
import { SessionCheckpoints } from "./session-checkpoints.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { DOWNLOAD_OLD_CONTENTS } from "./unrestored-input.ts";
import { GitWorkspace } from "./workspace.ts";
import { DEFAULT_WORKSPACE_CAPTURE_LIMITS } from "./workspace-capture.ts";
import { openSealedDisk, stampPath } from "./workspace-reuse.ts";

// Each test starts dozens of git processes, slow on a busy machine.
setDefaultTimeout(60_000);

const claude = realRuntimeFor("claude_agent_sdk");
const {
  profileDigestScheme: _scheme,
  restorableSchemes: _restorable,
  ...engine
}: ImageRuntime = JSON.parse(claude.imageFingerprint());
const resume = "engine-session-1";
const ready: CheckpointPreparation = {
  status: "ready",
  checkpoint: {
    engine: engine.engine,
    resume,
    sdkVersion: engine.sdkVersion,
  },
};
const signal = () => new AbortController().signal;

let scratch: string;
let workspace: string;
let server: GitHttpServer;
/** The served repository, and a clone someone else pushes from. */
let origin: string;
let other: string;
/** How the served repository answers, when not as it should. */
let status: number | undefined;
const git = isolatedGit(() => scratch);
const inWorkspace = (...args: string[]) => git(workspace, ...args);

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "contents-on-demand-"));
  workspace = join(scratch, "workspace");
  await mkdir(workspace);
  status = undefined;
  server = await startGitHttpServer({
    intercept: () =>
      status === undefined ? undefined : new Response("no", { status }),
  });
  origin = join(server.root, "origin.git");
  other = join(scratch, "other");
  const init = ["init", "--quiet", "--initial-branch=main"];
  await git(scratch, ...init, "--bare", origin);
  await git(origin, "config", "uploadpack.allowFilter", "true");
  await git(origin, "config", "uploadpack.allowAnySHA1InWant", "true");
  await git(scratch, ...init, other);
  for (const version of ["first", "second", "third"]) {
    await commit(other, {
      "changed.txt": `${version} version\n`,
      "edited.txt": `${version} start\n`,
    });
  }
  await git(other, "push", "--quiet", origin, "main");
});

afterEach(async () => {
  await server.stop();
  await rm(scratch, { force: true, recursive: true });
});

async function commit(at: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await writeFile(join(at, path), text);
  }
  await git(at, "add", "--all");
  await git(at, "commit", "--quiet", "-m", `write ${Object.values(files)}`);
}

/** What the engine's git printed on stderr as it failed. */
async function failureOf(...args: string[]): Promise<string> {
  const run = Bun.spawn(["git", ...args], {
    cwd: workspace,
    env: { ...process.env, GIT_TERMINAL_PROMPT: "0", LC_ALL: "C" },
    stderr: "pipe",
    stdout: "ignore",
  });
  const said = await new Response(run.stderr).text();
  expect(await run.exited).not.toBe(0);
  return said;
}

/** The objects of the workspace's history that are not in it. */
const missing = async () =>
  (await inWorkspace("rev-list", "--objects", "--all", "--missing=print"))
    .split("\n")
    .filter((line) => line.startsWith("?"));

const descriptor = (contentsOnDemand = true): WorkspaceDescriptor => ({
  repository: {
    id: "sample-app",
    url: `${server.origin}/origin.git`,
    branch: "main",
    ...(contentsOnDemand && { contents_on_demand: true }),
  },
});

type Saved = {
  manifest: CheckpointManifest;
  ref: CheckpointRef;
  objects: MemoryCheckpointObjectStore;
};

/** A worker of the session's: its first, or one that goes on from `from`. */
class Worker {
  readonly #port: SessionCheckpoints;
  readonly #preparer = new GitWorkspace(workspace, []);
  readonly #gateway: FakeWorkerGateway;
  readonly #objects: MemoryCheckpointObjectStore;
  #claim!: BootstrapClaimResponse;
  #logged = "";

  constructor(
    private readonly from?: Saved,
    maxBundleBytes = DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
  ) {
    this.#objects = from?.objects ?? createMemoryCheckpointObjectStore();
    this.#gateway = new (class extends FakeWorkerGateway {
      override async requestCheckpoint(request: CheckpointRequest) {
        const response = await super.requestCheckpoint(request);
        return response.status === "ready"
          ? { ...response, leave_out_remote: true as const }
          : response;
      }

      override async restorePlan(
        request: Parameters<FakeWorkerGateway["restorePlan"]>[0],
      ) {
        if (from === undefined) return super.restorePlan(request);
        const { manifest, ref } = from;
        return {
          status: "ready" as const,
          plan: {
            revision: ref.revision,
            manifest_ref: ref.manifest_ref,
            manifest_sha256: ref.manifest_sha256,
            engine: manifest.engine,
            resume: manifest.resume,
            cwd: manifest.cwd,
            git_commit: manifest.workspace.gitCommit,
            artifacts: [],
            object_keys: [],
          },
        };
      }
    })({
      // The server does not ask for it once there is something to restore.
      workspace: descriptor(from === undefined),
      ...(from === undefined ? {} : { restore: from.ref }),
    });
    if (from) this.#gateway.checkpointRevision = from.ref.revision;
    const log = (_event: string, fields?: object) => {
      this.#logged += JSON.stringify(fields);
    };
    this.#port = new SessionCheckpoints({
      fingerprint: () => ({ ...engine, profileSha256: "a".repeat(64) }),
      gateway: this.#gateway,
      logger: { info: () => {}, warn: log, error: log },
      objectPrefix: () => "sessions/11111111-1111-4111-8111-111111111111/",
      objects: this.#objects,
      workspaceRoot: workspace,
      instructionFiles: [],
      limits: { ...DEFAULT_WORKSPACE_CAPTURE_LIMITS, maxBundleBytes },
      instructionsCommit: () => this.#preparer.instructionsCommit(),
      clonedCommit: () => this.#preparer.clonedCommit(),
      refreshInstructions: (input) =>
        fetchBranchInstructions({
          ...input,
          instructionFiles: [],
          repositoryTransport: null,
        }),
      remoteBase: {
        repositoryTransport: null,
        clone: (given, stop) =>
          this.#preparer.replace({ descriptor: given, signal: stop }),
        attach: (repository, stop) =>
          this.#preparer.attachRepository(repository, stop),
      },
      runtime: {
        checkpointCodec: claude.checkpointCodec,
        openTranscriptStore: claude.openTranscriptStore,
        transcriptsDirectory: claude.transcriptsDirectory,
      },
    });
  }

  async start() {
    const generation = this.from === undefined ? 1 : 2;
    this.#claim = await this.#gateway.bootstrapClaim({
      execution_id: `execution-${generation}`,
      execution_generation: generation,
      credential: { kind: "launch_nonce", nonce: "nonce" },
    });
    if (this.from === undefined) await prepare(true, this.#preparer);
    const plan = await this.#port.restorePlan(this.#claim, signal());
    if (this.from === undefined) {
      await (plan.sessionStore as TranscriptMirror).append(
        { projectKey: "-workspace", sessionId: resume },
        [{ type: "user", uuid: "u1", message: "hi" }],
      );
    }
    return this;
  }

  refusal = () => this.#port.workspaceRefused();

  async save(): Promise<Saved> {
    const claim = this.#claim;
    const ref = await this.#port.capture(ready, {
      scope: {
        session_id: claim.session_id,
        turn_id: "turn-1",
        attempt_id: claim.attempt_id,
        lease_epoch: claim.lease_epoch,
        execution_generation: claim.execution_generation,
        auth_revision: claim.auth_revision,
      },
      recheck: async () => ready,
    });
    if (ref === null) throw new Error(`nothing published: ${this.#logged}`);
    this.#gateway.checkpointRevision = ref.revision;
    const bytes = await this.#objects.get(
      ref.manifest_ref,
      ref.manifest_version,
    );
    const manifest = claude.checkpointCodec.decode(bytes as Uint8Array);
    await acceptedByServer(manifest, this.#objects);
    return { manifest, ref, objects: this.#objects };
  }
}

/** Reads the bundles as finalize does, with no way to the repository. */
async function acceptedByServer(
  { workspace: saved }: CheckpointManifest,
  objects: MemoryCheckpointObjectStore,
) {
  const at = await mkdtemp(join(scratch, "verify-"));
  const links = await Promise.all(
    [...(saved.baseBundles ?? []), saved.bundle].map(
      async ({ bytes, key, version }, index) => {
        const path = join(at, `${index}.bundle`);
        await writeFile(path, (await objects.get(key, version)) as Uint8Array);
        return { bytes, key, path };
      },
    ),
  );
  const tip = links.pop() as (typeof links)[number];
  const verdict = await createGitWorkspaceBundleVerifier().verify({
    ...tip,
    ...(links.length > 0 && { bases: links }),
    commit: saved.gitCommit,
    ...(saved.remoteBase && { needs: saved.remoteBase.needs }),
    ...(saved.sources && { sources: saved.sources }),
  });
  expect(verdict).toMatchObject({ status: "restorable" });
}

const prepare = (
  contentsOnDemand: boolean,
  preparer = new GitWorkspace(workspace, []),
) =>
  preparer.prepare({
    descriptor: descriptor(contentsOnDemand),
    restore: null,
    signal: signal(),
  });

/** A new worker on an empty volume that goes on from `saved`. */
async function next(saved: Saved) {
  await rm(workspace, { force: true, recursive: true });
  await mkdir(workspace);
  return new Worker(saved).start();
}

const state = async () => ({
  head: await inWorkspace("rev-parse", "HEAD"),
  staged: await inWorkspace("diff", "--cached"),
  diff: await inWorkspace("diff", "HEAD"),
  status: await inWorkspace("status", "--porcelain"),
  stash: await inWorkspace("stash", "list", "--format=%H %gs"),
  history: await inWorkspace("log", "-p", "--all", "--format=%H %s"),
});

/** Someone else pushes two versions of a file, and the session merges them. */
async function pullTwoVersions() {
  for (const version of ["fourth", "fifth"]) {
    await commit(other, { "changed.txt": `${version} version\n` });
  }
  await git(other, "push", "--quiet", origin, "main");
  await inWorkspace("fetch", "--quiet", "origin");
  await inWorkspace("merge", "--quiet", "--no-edit", "origin/main");
}

/** The remote's history starts over, without what it had. */
async function startRemoteOver() {
  await git(other, "checkout", "--quiet", "--orphan", "rewritten");
  await commit(other, { "newer.txt": "started over\n" });
  await git(other, "push", "--quiet", "--force", origin, "HEAD:main");
  await git(origin, "gc", "--quiet", "--prune=now");
}

describe("a repository cloned without old contents", () => {
  test("lacks only the old contents, which a command downloads as it reads them", async () => {
    await prepare(true);

    expect(await readFile(join(workspace, "changed.txt"), "utf8")).toBe(
      "third version\n",
    );
    expect(await missing()).toHaveLength(4);
    expect(await inWorkspace("log", "-p", "--", "changed.txt")).toContain(
      "+first version",
    );
    expect(await missing()).toHaveLength(2);
  });

  test("gets all of them at once with the command the agent is told", async () => {
    // The session's rules refuse `git -c`.
    expect(DOWNLOAD_OLD_CONTENTS).not.toContain("git -");
    await prepare(true);
    const download = () =>
      Bun.spawn(["sh", "-c", DOWNLOAD_OLD_CONTENTS], { cwd: workspace }).exited;
    status = 503;
    expect(await download()).not.toBe(0);

    status = undefined;
    const before = server.requests.length;
    expect(await download()).toBe(0);
    expect(await missing()).toEqual([]);
    expect(
      server.requests.slice(before).filter(({ method }) => method === "POST"),
    ).toHaveLength(1);
  });

  test("is a whole clone unless the claim asks", async () => {
    await prepare(false);

    expect(await missing()).toEqual([]);
    status = 503;
    expect(await inWorkspace("log", "-p")).toContain("+first version");
  });

  test.each([
    ["the connection is lost", 503],
    ["the session's access is taken away", 403],
  ])(
    "fails a command that needs old contents while %s, and says why",
    async (_name, answer) => {
      await prepare(true);
      status = answer;

      for (const command of [
        ["log", "-p"],
        ["blame", "changed.txt"],
        ["show", "HEAD~2:changed.txt"],
        ["grep", "version", "HEAD~2"],
        ["checkout", "HEAD~2", "--", "changed.txt"],
      ]) {
        const said = await failureOf(...command);
        expect(said).toContain(`returned error: ${answer}`);
        expect(said).toContain("from promisor remote");
      }
      // What the session has is still there to work on.
      expect(await inWorkspace("log", "--format=%s")).toContain("write first");
    },
  );
});

describe("a session in a repository cloned without old contents", () => {
  test("is saved with every kind of change and goes on in a new worker", async () => {
    const first = await new Worker().start();
    await writeFile(join(workspace, "edited.txt"), "put aside\n");
    await inWorkspace("stash", "push", "--quiet");
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    await writeFile(join(workspace, "edited.txt"), "staged\n");
    await inWorkspace("add", "edited.txt");
    await writeFile(join(workspace, "changed.txt"), "not staged\n");

    expect(await first.refusal()).toBeUndefined();
    const saved = await first.save();
    expect(saved.manifest.version).toBe(3);
    const before = await state();

    await next(saved);
    expect(await state()).toEqual(before);
    expect(await missing()).toEqual([]);
  });

  test("is saved with contents it never read, and the next save builds on that", async () => {
    const first = await new Worker().start();
    await pullTwoVersions();
    // The fourth version is new to the checkpoint and was never read here.
    expect(await missing()).toHaveLength(5);

    await first.save();
    // Saving takes them from the repository and leaves the workspace alone.
    expect(await missing()).toHaveLength(5);
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    const saved = await first.save();
    expect(saved.manifest.workspace.baseBundles).toHaveLength(1);
    const before = await state();

    await next(saved);
    expect(await state()).toEqual(before);
  });

  test("is saved with an index that names contents it never read", async () => {
    const first = await new Worker().start();
    await inWorkspace("read-tree", "HEAD~2");
    await writeFile(join(workspace, "local.txt"), "staged\n");
    await inWorkspace("add", "local.txt");
    expect(await missing()).toHaveLength(4);

    const saved = await first.save();
    const before = await state();

    await next(saved);
    expect(await state()).toEqual(before);
  });

  test.each([
    ["does not answer", 503, "error"],
    ["turns the session away", 403, "refused"],
  ])(
    "keeps its last checkpoint while the repository %s",
    async (_name, answer, category) => {
      const first = await new Worker().start();
      await commit(workspace, { "local.txt": "saved\n" });
      const saved = await first.save();
      const before = await state();
      await pullTwoVersions();
      status = answer;

      const failed = expect(first.save()).rejects;
      await failed.toThrow(
        new RegExp(`"category":"${category}".*returned error: ${answer}`),
      );

      status = undefined;
      await next(saved);
      // What was pushed since is on the remote's branch, not in the session.
      expect(await inWorkspace("rev-parse", "HEAD")).toBe(before.head);
      expect(await readFile(join(workspace, "local.txt"), "utf8")).toBe(
        "saved\n",
      );
    },
  );

  test("is refused a save that needs contents the remote has lost", async () => {
    const first = await new Worker().start();
    await pullTwoVersions();
    await startRemoteOver();

    await expect(first.save()).rejects.toThrow(
      /"category":"refused".*not our ref/,
    );
  });

  test("goes on where the remote lost the commit it was cloned at", async () => {
    const first = await new Worker().start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    await writeFile(join(workspace, "changed.txt"), "not staged\n");
    const saved = await first.save();

    await startRemoteOver();

    await next(saved);
    for (const [path, text] of [
      ["local.txt", "committed, not pushed\n"],
      ["changed.txt", "not staged\n"],
      ["newer.txt", "started over\n"],
    ] as const) {
      expect(await readFile(join(workspace, path), "utf8")).toBe(text);
    }
  });

  test("is told it is too large to save, as any other session is", async () => {
    const first = await new Worker(undefined, 100).start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });

    await expect(first.save()).rejects.toThrow("over the 100 bytes");
  });

  test("is not saved when it lacks contents of another remote", async () => {
    const first = await new Worker().start();
    await inWorkspace("config", "remote.elsewhere.promisor", "true");

    expect(await first.refusal()).toBe("the workspace is a partial clone");
    await expect(first.save()).rejects.toThrow("partial clone");
  });

  test("is not saved when contents are missing that no remote is said to have", async () => {
    const first = await new Worker().start();
    await pullTwoVersions();
    await inWorkspace("config", "--unset", "remote.origin.promisor");

    await expect(first.save()).rejects.toThrow("pack-objects failed");
  });
});

test("a kept checkout is brought up to date and lacks nothing after", async () => {
  await prepare(true);
  await commit(other, { "changed.txt": "fourth version\n" });
  await git(other, "push", "--quiet", origin, "main");

  expect(await prepare(true)).toBe("reuse");
  expect(await missing()).toEqual([]);
  expect(await inWorkspace("show", "origin/main:changed.txt")).toBe(
    "fourth version\n",
  );
});

test("a sealed volume still knows where its old contents are", async () => {
  await prepare(true);
  const nonce = "ab".repeat(32);
  await writeFile(stampPath(workspace), nonce);
  const { repository } = descriptor();

  expect(
    await openSealedDisk({
      root: workspace,
      nonce,
      repository,
      signal: signal(),
    }),
  ).toBeUndefined();

  expect(await missing()).toHaveLength(4);
  expect(await inWorkspace("log", "-p")).toContain("+first version");
});

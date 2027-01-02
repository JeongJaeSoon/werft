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
import {
  type BootstrapClaimResponse,
  type CheckpointRef,
  type CheckpointRequest,
  saveBlockLine,
  type WorkspaceDescriptor,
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
import type { RuntimeResumePlan } from "./checkpoint.ts";
import { RESTORED_CHECKPOINT_DIRECTORY } from "./checkpoint-restore.ts";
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
/** An object it gives to no one. */
let refused: string | undefined;
const git = isolatedGit(() => scratch);
const inWorkspace = (...args: string[]) => git(workspace, ...args);

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "contents-on-demand-"));
  workspace = join(scratch, "workspace");
  await mkdir(workspace);
  status = undefined;
  refused = undefined;
  server = await startGitHttpServer({
    intercept: async (request) => {
      if (status !== undefined) return new Response("no", { status });
      if (refused === undefined || request.method !== "POST") return undefined;
      const wanted = await request.clone().text();
      return wanted.includes(`want ${refused}`)
        ? new Response("no", { status: 403 })
        : undefined;
    },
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
  plan!: RuntimeResumePlan;

  constructor(
    private readonly from?: Saved,
    {
      maxBundleBytes = DEFAULT_WORKSPACE_CAPTURE_LIMITS.maxBundleBytes,
      contentsOnDemand = true,
    }: { maxBundleBytes?: number | undefined; contentsOnDemand?: boolean } = {},
  ) {
    this.#objects = from?.objects ?? createMemoryCheckpointObjectStore();
    this.#gateway = new (class extends FakeWorkerGateway {
      override async requestCheckpoint(request: CheckpointRequest) {
        const response = await super.requestCheckpoint(request);
        return response.status === "ready"
          ? {
              ...response,
              leave_out_remote: true as const,
              takes_cause: true as const,
            }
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
      workspace: descriptor(contentsOnDemand),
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
      instructionFiles: ["CLAUDE.md"],
      limits: { ...DEFAULT_WORKSPACE_CAPTURE_LIMITS, maxBundleBytes },
      instructionsCommit: () => this.#preparer.instructionsCommit(),
      clonedCommit: () => this.#preparer.clonedCommit(),
      refreshInstructions: (input) =>
        fetchBranchInstructions({
          ...input,
          instructionFiles: ["CLAUDE.md"],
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
    this.plan = await this.#port.restorePlan(this.#claim, signal());
    if (this.from === undefined) {
      await (this.plan.sessionStore as TranscriptMirror).append(
        { projectKey: "-workspace", sessionId: resume },
        [{ type: "user", uuid: "u1", message: "hi" }],
      );
    }
    return this;
  }

  refusal = () => this.#port.workspaceRefused();

  /** The kind of cause the server was last told a save failed for. */
  told() {
    const last = this.#gateway.checkpointRequests.at(-1)?.preparation;
    return last?.status === "rejected" ? last.cause?.kind : undefined;
  }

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
async function next(saved: Saved, contentsOnDemand = true) {
  await rm(workspace, { force: true, recursive: true });
  await mkdir(workspace);
  return new Worker(saved, { contentsOnDemand }).start();
}

const state = async () => ({
  head: await inWorkspace("rev-parse", "HEAD"),
  staged: await inWorkspace("diff", "--cached"),
  diff: await inWorkspace("diff", "HEAD"),
  status: await inWorkspace("status", "--porcelain"),
  stash: await inWorkspace("stash", "list", "--format=%H %gs"),
  files: await inWorkspace("ls-files", "--stage"),
  branches: await inWorkspace("branch", "--format=%(objectname) %(refname)"),
  history: await inWorkspace("log", "-p", "--all", "--format=%H %s"),
});

/** Someone else pushes two versions of a file to `branch` of `to`. */
async function pushTwoVersions(to = origin, branch = "main") {
  for (const version of ["fourth", "fifth"]) {
    await commit(other, { "changed.txt": `${version} version\n` });
  }
  await git(other, "push", "--quiet", to, `main:${branch}`);
}

/** Someone else pushes a submodule that is at `commit`. */
async function pushSubmodule(at: string) {
  const entry = `160000,${at},library`;
  await git(other, "update-index", "--add", "--cacheinfo", entry);
  await git(other, "commit", "--quiet", "-m", "add a submodule");
  await git(other, "push", "--quiet", origin, "main");
}

/** The session merges them, and asks not to download what it does not read. */
async function pullTwoVersions(branch = "main") {
  await pushTwoVersions(origin, branch);
  await inWorkspace("fetch", "--quiet", "--filter=blob:none", "origin");
  await inWorkspace("merge", "--quiet", "--no-edit", `origin/${branch}`);
}

/** A copy of the repository at another address, which the session may name. */
async function fork() {
  const path = join(server.root, "fork.git");
  await git(scratch, "clone", "--quiet", "--bare", origin, path);
  await git(path, "config", "uploadpack.allowFilter", "true");
  await git(path, "config", "uploadpack.allowAnySHA1InWant", "true");
  return { path, url: `${server.origin}/fork.git` };
}

const downloadAll = () =>
  Bun.spawn(["sh", "-c", DOWNLOAD_OLD_CONTENTS], {
    cwd: workspace,
    stderr: "ignore",
  }).exited;

/** `first` says beforehand that it can be saved, and what it saves opens. */
async function savedAndOpened(first: Worker) {
  expect(await first.refusal()).toBeUndefined();
  const saved = await first.save();
  await downloadAll();
  const kept = async () => ({
    head: await inWorkspace("rev-parse", "HEAD"),
    diff: await inWorkspace("diff", "HEAD"),
    files: await inWorkspace("ls-files", "--stage"),
    commits: await inWorkspace("log", "--format=%H %s", "HEAD"),
  });
  const before = await kept();
  await next(saved);
  status = 503;
  expect(await kept()).toEqual(before);
  status = undefined;
  await inWorkspace("fsck", "--full");
  // Whatever it lacks, the repository of the claim has.
  await inWorkspace("log", "-p", "--all");
  return saved;
}

/** `first` is refused with `reason`, as it says beforehand. */
async function refusedAsSaid(first: Worker, reason: RegExp, kind: string) {
  expect(await first.refusal()).toMatch(reason);
  await expect(first.save()).rejects.toThrow(reason);
  expect(first.told() as string).toBe(kind);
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
    status = 503;
    expect(await downloadAll()).not.toBe(0);

    status = undefined;
    const before = server.requests.length;
    expect(await downloadAll()).toBe(0);
    expect(await missing()).toEqual([]);
    expect(
      server.requests.slice(before).filter(({ method }) => method === "POST"),
    ).toHaveLength(1);
  });

  test("lacks nothing of what it fetches later, also once it downloaded an old version", async () => {
    await prepare(true);
    await inWorkspace("show", "HEAD~2:changed.txt");
    expect(await missing()).toHaveLength(3);

    await pushTwoVersions();
    await inWorkspace("pull", "--quiet");

    expect(await missing()).toHaveLength(3);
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
  test("is saved with every kind of change and goes on in a new worker, without old contents again", async () => {
    await pushSubmodule("1".repeat(40));
    const first = await new Worker().start();
    await inWorkspace("branch", "aside", "HEAD~1");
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

    const second = await next(saved);
    expect(second.plan.contentsOnDemand).toBe(true);
    expect(await missing()).toHaveLength(4);
    expect(await state()).toEqual(before);
    expect(before.files).toContain(`160000 ${"1".repeat(40)} 0\tlibrary`);
    expect(before.branches).toContain("aside");
  });

  test("is saved again once it goes on, and goes on from that", async () => {
    const first = await new Worker().start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    const second = await next(await first.save());
    await pullTwoVersions();
    await commit(workspace, { "local.txt": "committed again\n" });
    await writeFile(join(workspace, "edited.txt"), "not staged\n");
    // The four old ones, and the version between that it merged.
    expect(await missing()).toHaveLength(5);

    const third = await next(await savedAndOpened(second));
    await commit(workspace, { "local.txt": "and once more\n" });
    await savedAndOpened(third);
  });

  test("is brought back whole where the claim does not ask", async () => {
    const first = await new Worker().start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    const saved = await first.save();

    const second = await next(saved, false);
    expect(second.plan.contentsOnDemand).toBeUndefined();
    expect(await missing()).toEqual([]);
  });

  test("is told the branch's instructions where they are an old version again", async () => {
    for (const text of ["old rules\n", "new rules\n"]) {
      await commit(other, { "CLAUDE.md": text });
    }
    await git(other, "push", "--quiet", origin, "main");
    const saved = await (await new Worker().start()).save();
    await commit(other, { "CLAUDE.md": "old rules\n" });
    await git(other, "push", "--quiet", origin, "main");

    const { plan } = await next(saved);
    expect(plan.committedInstructions?.()).toBe("old rules\n");
    expect(plan).toMatchObject({ instructionsChanged: true });
    // The address it was fetched from is the worker's own way there.
    const kept = join(workspace, ".git", RESTORED_CHECKPOINT_DIRECTORY);
    expect(
      await readFile(join(kept, "checkpoint.git", "config"), "utf8"),
    ).not.toContain(server.origin);
  });

  test("is told the branch's instructions where a merged branch changed a version it lacks", async () => {
    // Long enough that the repository sends the change and not the file.
    const rules = Array.from({ length: 200 }, () => crypto.randomUUID());
    const textOf = (...added: string[]) => [...rules, ...added, ""].join("\n");
    await commit(other, { "CLAUDE.md": textOf() });
    await git(other, "branch", "side");
    await commit(other, { "CLAUDE.md": textOf("one more") });
    await git(other, "push", "--quiet", origin, "main");
    const saved = await (await new Worker().start()).save();
    await git(other, "checkout", "--quiet", "side");
    await commit(other, { "CLAUDE.md": textOf("another") });
    await git(other, "checkout", "--quiet", "main");
    const merge = ["merge", "--quiet", "--no-edit", "-X", "theirs", "side"];
    await git(other, ...merge);
    await git(other, "push", "--quiet", origin, "main");

    const { plan } = await next(saved);
    expect(plan.committedInstructions?.()).toBe(textOf("another"));
  });

  test("leaves what is on the volume where the repository refuses the contents", async () => {
    const first = await new Worker().start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    const saved = await first.save();
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    await writeFile(join(workspace, "left.txt"), "here before\n");
    refused = (await git(other, "rev-parse", "main:changed.txt")).trim();

    const restored = new Worker(saved).start();
    await expect(restored).rejects.toThrow("returned error: 403");
    expect(await readFile(join(workspace, "left.txt"), "utf8")).toBe(
      "here before\n",
    );
  });

  test.each([
    ["the connection is lost", 503],
    ["the session's access is taken away", 403],
  ])(
    "fails a command that needs old contents while %s after it went on, and says why",
    async (_name, answer) => {
      const first = await new Worker().start();
      await commit(workspace, { "local.txt": "committed, not pushed\n" });
      await next(await first.save());
      status = answer;

      const said = await failureOf("show", "HEAD~3:changed.txt");
      expect(said).toContain(`returned error: ${answer}`);
      expect(said).toContain("from promisor remote");
      expect(await readFile(join(workspace, "changed.txt"), "utf8")).toBe(
        "third version\n",
      );
    },
  );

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

  test("goes on from an older commit, with the files as they were at it", async () => {
    const first = await new Worker().start();
    await inWorkspace("checkout", "--quiet", "-b", "older", "HEAD~2");
    await commit(workspace, { "local.txt": "committed, not pushed\n" });

    await savedAndOpened(first);
    expect(await readFile(join(workspace, "changed.txt"), "utf8")).toBe(
      "first version\n",
    );
  });

  test("is saved with its branch moved back to a commit whose files it never read", async () => {
    const first = await new Worker().start();
    await inWorkspace("reset", "--quiet", "--soft", "HEAD~2");
    expect(await missing()).toHaveLength(4);

    // The server reads the changes against those files.
    await savedAndOpened(first);
  });

  test.each<[string, () => Promise<unknown>]>([
    ["is renamed", () => inWorkspace("remote", "rename", "origin", "up")],
    [
      "is renamed and a fork takes its name",
      async () => {
        await inWorkspace("remote", "rename", "origin", "up");
        await inWorkspace("remote", "add", "origin", (await fork()).url);
        await inWorkspace("fetch", "--quiet", "origin");
      },
    ],
    [
      "is renamed once all contents were downloaded",
      async () => {
        await downloadAll();
        await inWorkspace("remote", "rename", "origin", "up");
      },
    ],
    [
      "is removed after a pull",
      async () => {
        await pullTwoVersions();
        await inWorkspace("remote", "remove", "origin");
      },
    ],
    [
      "is removed after a pull and added again",
      async () => {
        await pullTwoVersions();
        await inWorkspace("remote", "remove", "origin");
        const url = `${server.origin}/origin.git`;
        await inWorkspace("remote", "add", "origin", url);
        await inWorkspace("fetch", "--quiet", "origin");
      },
    ],
    [
      "is pointed at a fork whose commits are pulled",
      async () => {
        const { path, url } = await fork();
        await inWorkspace("show", "HEAD~2:changed.txt");
        await pushTwoVersions(path);
        await inWorkspace("remote", "set-url", "origin", url);
        await inWorkspace("pull", "--quiet");
      },
    ],
    [
      "is one of several said to have contents",
      () => inWorkspace("config", "remote.elsewhere.promisor", "true"),
    ],
    [
      "was fetched from without its folders",
      async () => {
        await pushTwoVersions();
        await inWorkspace("fetch", "--quiet", "--filter=tree:0", "origin");
        await inWorkspace("branch", "later", "origin/main");
      },
    ],
  ])("is saved where its remote %s", async (_name, change) => {
    const first = await new Worker().start();
    await change();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });

    await savedAndOpened(first);
  });

  test("asks the repository it was given, wherever its remotes point", async () => {
    const first = await new Worker().start();
    await pullTwoVersions();
    const { url } = await fork();
    await inWorkspace("remote", "set-url", "origin", url);
    const before = server.requests.length;

    expect(await first.refusal()).toBeUndefined();
    await first.save();

    const asked = server.requests.slice(before).map(({ path }) => path);
    expect(asked.length).toBeGreaterThan(0);
    expect(asked.filter((path) => !path.startsWith("/origin.git/"))).toEqual(
      [],
    );
  });

  test("is refused, with the reason, where only another remote has what it lacks", async () => {
    const first = await new Worker().start();
    const { path, url } = await fork();
    await pushTwoVersions(path);
    await inWorkspace("remote", "add", "fork", url);
    await inWorkspace("fetch", "--quiet", "--filter=blob:none", "fork");
    await inWorkspace("merge", "--quiet", "fork/main");

    await refusedAsSaid(first, /not our ref/, "contents_missing");

    // What the agent is told to do about it.
    expect(saveBlockLine({ kind: "contents_missing", path: null })).toContain(
      "`git fetch --refetch --no-filter`",
    );
    await inWorkspace("fetch", "--quiet", "--refetch", "--no-filter", "fork");
    await savedAndOpened(first);
  });

  test("needs nothing again that its last save already holds", async () => {
    const first = await new Worker().start();
    await pullTwoVersions();
    await first.save();
    await startRemoteOver();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });

    expect(await first.refusal()).toBeUndefined();
    await first.save();
  });

  describe("whose first worker died before a save", () => {
    /** Another worker on the volume it left, the branch gone with `gone`. */
    async function another(gone: boolean, maxBundleBytes?: number) {
      await new Worker().start();
      await commit(workspace, { "local.txt": "committed, not pushed\n" });
      if (gone) {
        await git(other, "push", "--quiet", origin, "main:release");
        await git(origin, "symbolic-ref", "HEAD", "refs/heads/release");
        await git(origin, "branch", "-D", "main");
      }
      return await new Worker(undefined, { maxBundleBytes }).start();
    }

    test("is saved whole once the branch is gone, with what it lacks", async () => {
      const second = await another(true);
      await pullTwoVersions("release");
      expect(await missing()).toHaveLength(1);

      const saved = await savedAndOpened(second);
      expect(saved.manifest.workspace.remoteBase).toBeUndefined();
    });

    test("is told of the repository and not of its size while that does not answer", async () => {
      const second = await another(true);
      await pullTwoVersions("release");

      status = 503;
      await refusedAsSaid(
        second,
        /returned error: 503/,
        "repository_unreachable",
      );
    });

    test("is told it is too large only where it is", async () => {
      const second = await another(true, 100);
      await expect(second.save()).rejects.toThrow("over the 100 bytes");
    });

    test("keeps a stash that alone needs contents it never read, once it goes on from a whole checkpoint", async () => {
      const whole = await (await another(true)).save();
      expect(whole.manifest.workspace.remoteBase).toBeUndefined();
      await git(other, "push", "--quiet", origin, "main");
      const third = await next(whole);
      await pushTwoVersions(origin, "feature");
      await inWorkspace("fetch", "--quiet", "--filter=blob:none", "origin");
      await inWorkspace("checkout", "--quiet", "--detach", "origin/feature");
      await writeFile(join(workspace, "changed.txt"), "put aside\n");
      await inWorkspace("stash", "push", "--quiet");
      await inWorkspace("checkout", "--quiet", "main");
      expect(await missing()).toHaveLength(1);
      const stash = () => inWorkspace("stash", "list", "-p", "--format=%H %gs");
      const before = await stash();
      expect(before).toContain("+put aside");

      const saved = await savedAndOpened(third);
      expect(await stash()).toBe(before);
      expect(saved.manifest.workspace.remoteBase).toBeDefined();
    });

    test("leaves the old contents to the repository while the branch is there", async () => {
      const second = await another(false);
      await pullTwoVersions();

      const saved = await savedAndOpened(second);
      expect(saved.manifest.workspace.remoteBase).toBeDefined();
    });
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
      expect(first.told() as string).toBe("repository_unreachable");
      expect(await first.refusal()).toContain(`returned error: ${answer}`);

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

    await refusedAsSaid(first, /not our ref/, "contents_missing");
  });

  test("goes on where the remote lost the commit it was cloned at", async () => {
    const first = await new Worker().start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    await writeFile(join(workspace, "changed.txt"), "not staged\n");
    const saved = await first.save();

    await startRemoteOver();

    const { plan } = await next(saved);
    // Its work is merged onto a clone, which is whole.
    expect(plan.contentsOnDemand).toBe(false);
    expect(await missing()).toEqual([]);
    for (const [path, text] of [
      ["local.txt", "committed, not pushed\n"],
      ["changed.txt", "not staged\n"],
      ["newer.txt", "started over\n"],
    ] as const) {
      expect(await readFile(join(workspace, path), "utf8")).toBe(text);
    }
  });

  test("is told it is too large to save, as any other session is", async () => {
    const first = await new Worker(undefined, { maxBundleBytes: 100 }).start();
    await commit(workspace, { "local.txt": "committed, not pushed\n" });
    const before = server.requests.length;

    await expect(first.save()).rejects.toThrow("over the 100 bytes");
    // Nor are the old contents of a large repository downloaded to say so.
    expect(server.requests).toHaveLength(before);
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

test("a sealed volume still knows where its old contents are, whatever its remote was called", async () => {
  await prepare(true);
  await inWorkspace("remote", "rename", "origin", "up");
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

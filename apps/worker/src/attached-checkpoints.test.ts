import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  spyOn,
  test,
} from "bun:test";
import {
  mkdir,
  mkdtemp,
  readFile,
  readlink,
  rm,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  BootstrapClaimResponse,
  CheckpointRef,
  CheckpointRequest,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  type CheckpointManifest,
  type CheckpointPreparation,
  type ImageRuntime,
  ignoredPathsKey,
  type TranscriptMirror,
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
import * as captureChecks from "./capture-checks.ts";
import * as newFiles from "./new-files.ts";
import { SessionCheckpoints } from "./session-checkpoints.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { releaseReason } from "./worker-host-types.ts";
import { AttachLimitError, GitWorkspace, runGit } from "./workspace.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
} from "./workspace-capture.ts";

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
const noise = (length: number) =>
  crypto.getRandomValues(Buffer.alloc(length)).toString("hex");
/** Bytes of history in each repository, that no light checkpoint holds. */
const HISTORY = 40_000;

let scratch: string;
let workspace: string;
let server: GitHttpServer;
/** The repository the server turns away. */
let refused: string | undefined;
/** What the server waits for before it answers. */
let holding: (() => Promise<void>) | undefined;
const git = isolatedGit(() => scratch);
const inWorkspace = (...args: string[]) => git(workspace, ...args);

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "94s-4158-attached-"));
  workspace = join(scratch, "workspace");
  refused = undefined;
  holding = undefined;
  server = await startGitHttpServer({
    async intercept(request) {
      await holding?.();
      return refused !== undefined && request.url.includes(`/${refused}.git/`)
        ? new Response("no", { status: 403 })
        : undefined;
    },
  });
  for (const id of ["app", "docs", "own"]) await createRepository(id);
});

afterEach(async () => {
  await server.stop();
  await rm(scratch, { force: true, recursive: true });
});

async function commit(at: string, files: Record<string, string>) {
  for (const [path, text] of Object.entries(files)) {
    await mkdir(join(at, path, ".."), { recursive: true });
    await writeFile(join(at, path), text);
  }
  await git(at, "add", "--all");
  await git(at, "commit", "--quiet", "-m", `write ${Object.keys(files)}`);
  return (await git(at, "rev-parse", "HEAD")).trim();
}

const originOf = (id: string) => join(server.root, `${id}.git`);

/** A served repository with one large file and one small one. */
async function createRepository(id: string) {
  const other = join(scratch, id);
  await rm(other, { force: true, recursive: true });
  await rm(originOf(id), { force: true, recursive: true });
  const init = ["init", "--quiet", "--initial-branch=main"];
  await git(scratch, ...init, "--bare", originOf(id));
  await git(scratch, ...init, other);
  await commit(other, { [`${id}/large.txt`]: noise(HISTORY / 2) });
  const tip = await commit(other, { [`${id}/small.txt`]: "the start\n" });
  await git(other, "push", "--quiet", originOf(id), "main");
  return tip;
}

/** The repository's history starts over, without what it had. */
async function rewriteRepository(id: string) {
  const other = join(scratch, id);
  await git(other, "checkout", "--quiet", "--orphan", "rewritten");
  const tip = await commit(other, { [`${id}/newer.txt`]: "rewritten\n" });
  await git(other, "push", "--quiet", "--force", originOf(id), "HEAD:main");
  await git(originOf(id), "gc", "--quiet", "--prune=now");
  return tip;
}

const repositoryOf = (id: string) => ({
  id,
  url: `${server.origin}/${id}.git`,
  branch: "main",
});

type Saved = {
  manifest: CheckpointManifest;
  ref: CheckpointRef;
  objects: MemoryCheckpointObjectStore;
  /** What the server would name in the next claim. */
  workspace: WorkspaceDescriptor;
};

type Settings = {
  /** Whether the server asks for light checkpoints. */
  light?: boolean;
  /** Saves as the release before did, its marks in the workspace's index. */
  marking?: boolean;
  maxBundleBytes?: number;
};

/** A worker of the session's: its first, or one that goes on from `from`. */
class Worker {
  readonly #port: SessionCheckpoints;
  readonly #preparer = new GitWorkspace(workspace, []);
  readonly #gateway: FakeWorkerGateway;
  readonly #objects: MemoryCheckpointObjectStore;
  readonly #pins = new Map<string, string>();
  #claim!: BootstrapClaimResponse;

  constructor(
    descriptor: WorkspaceDescriptor,
    { light = true, marking = false, maxBundleBytes }: Settings,
    private readonly from?: Saved,
  ) {
    this.#objects = from?.objects ?? createMemoryCheckpointObjectStore();
    for (const { id, commit } of descriptor.additional_repositories ?? []) {
      if (commit !== undefined) this.#pins.set(id, commit);
    }
    this.#gateway = new (class extends FakeWorkerGateway {
      override async requestCheckpoint(request: CheckpointRequest) {
        const response = await super.requestCheckpoint(request);
        return response.status === "ready" && light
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
      workspace: descriptor,
      ...(from === undefined ? {} : { restore: from.ref }),
    });
    if (from) this.#gateway.checkpointRevision = from.ref.revision;
    this.#port = new SessionCheckpoints({
      fingerprint: () => ({ ...engine, profileSha256: "a".repeat(64) }),
      gateway: this.#gateway,
      logger: { info: () => {}, warn: console.log, error: () => {} },
      objectPrefix: () => "sessions/11111111-1111-4111-8111-111111111111/",
      objects: this.#objects,
      workspaceRoot: workspace,
      instructionFiles: [],
      ...(marking && {
        captureWorkspace: async (input) => {
          const listed = await inWorkspace(
            ...["status", "--porcelain", "-z", "--untracked-files=all"],
          );
          const added = listed
            .split("\0")
            .flatMap((line) => (line.startsWith("?? ") ? line.slice(3) : []));
          if (added.length > 0) {
            await inWorkspace("add", "--intent-to-add", "--", ...added);
          }
          return captureWorkspace(input);
        },
      }),
      ...(maxBundleBytes !== undefined && {
        limits: { ...DEFAULT_WORKSPACE_CAPTURE_LIMITS, maxBundleBytes },
      }),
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
    if (this.from === undefined) {
      await this.#preparer.prepare({
        descriptor: this.#claim.workspace,
        restore: null,
        signal: signal(),
      });
    }
    const plan = await this.#port.restorePlan(this.#claim, signal());
    if (this.from === undefined) {
      await (plan.sessionStore as TranscriptMirror).append(
        { projectKey: "-workspace", sessionId: resume },
        [{ type: "user", uuid: "u1", message: "hi" }],
      );
    }
    // As the worker does once the restore is done: it pins what came, and
    // the session loses what did not.
    const { workspace: descriptor } = this.#claim;
    const { commits, failed } = await this.#preparer.attachRepositories({
      descriptor,
      placed: plan.placedRepositories,
      signal: signal(),
    });
    for (const id of failed) this.detach(id);
    for (const repository of descriptor.additional_repositories ?? []) {
      repository.commit ??= commits.get(repository.id) as string;
      this.#pin(repository.id, repository.commit);
    }
    return plan;
  }

  /** As an order to attach a repository while the session runs. */
  async attach(...ids: string[]) {
    for (const id of ids) await this.attachUntil(signal(), id);
  }

  /** As an order that is called off once `stop` aborts. */
  async attachUntil(stop: AbortSignal, id: string) {
    const repository = repositoryOf(id);
    const pin = await this.#preparer.attachRepository(repository, stop);
    const { workspace: descriptor } = this.#claim;
    descriptor.additional_repositories = [
      ...(descriptor.additional_repositories ?? []),
      { ...repository, commit: pin },
    ];
    // An order for one it lost takes the place of the pin it had.
    this.#pins.set(id, pin);
  }

  /** The server keeps the first commit it was told of. */
  #pin(id: string, commit: string) {
    if (!this.#pins.has(id)) this.#pins.set(id, commit);
  }

  /** As a repository whose pinned commit could not be fetched any more. */
  detach(id: string) {
    const { workspace: descriptor } = this.#claim;
    descriptor.additional_repositories =
      descriptor.additional_repositories?.filter((one) => one.id !== id);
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
    if (ref === null) throw new Error("nothing published");
    this.#gateway.checkpointRevision = ref.revision;
    const bytes = await this.#objects.get(
      ref.manifest_ref,
      ref.manifest_version,
    );
    const manifest = claude.checkpointCodec.decode(bytes as Uint8Array);
    await acceptedByServer(manifest, this.#objects);
    const served = structuredClone(claim.workspace);
    for (const repository of served.additional_repositories ?? []) {
      repository.commit = this.#pins.get(repository.id) as string;
    }
    return { manifest, ref, objects: this.#objects, workspace: served };
  }
}

/** Reads the bundles as finalize does, with no way to any repository. */
async function acceptedByServer(
  { workspace: saved }: CheckpointManifest,
  objects: MemoryCheckpointObjectStore,
  count = {},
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
    ...count,
  });
  expect(verdict).toMatchObject({ status: "restorable" });
  return verdict;
}

async function session(
  work: (worker: Worker) => Promise<unknown>,
  settings: Settings = {},
  descriptor: WorkspaceDescriptor = { repository: null },
) {
  await rm(workspace, { force: true, recursive: true });
  await mkdir(workspace);
  const worker = new Worker(descriptor, settings);
  await worker.start();
  await work(worker);
  return worker.save();
}

/** A new worker on an empty volume that goes on from `saved`. */
async function next(saved: Saved, settings: Settings = {}) {
  await rm(workspace, { force: true, recursive: true });
  await mkdir(workspace);
  await writeFile(join(workspace, "left-behind.txt"), "stale\n");
  const worker = new Worker(structuredClone(saved.workspace), settings, saved);
  return { worker, plan: await worker.start() };
}

const read = (path: string) => readFile(join(workspace, path), "utf8");
const subjects = async (of = "HEAD") =>
  (await inWorkspace("log", "--format=%s", of)).trim().split("\n");
const all = async () => ({
  head: await inWorkspace("symbolic-ref", "HEAD"),
  branches: await inWorkspace(
    ...["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
  ),
  staged: await inWorkspace("diff", "--cached"),
  diff: await inWorkspace("diff", "HEAD"),
  status: await inWorkspace("status", "--porcelain"),
  stash: await inWorkspace("stash", "list", "--format=%H %gs"),
});

/** Work of every kind on a branch of the attached repository `id`. */
async function workOn(id: string) {
  const small = `${id}/small.txt`;
  await inWorkspace(
    "switch",
    "--quiet",
    "--create",
    `${id}-side`,
    `${id}/main`,
  );
  await commit(workspace, { [`${id}/side.txt`]: "on another branch\n" });
  await inWorkspace(
    "switch",
    "--quiet",
    "--create",
    `${id}-work`,
    `${id}/main`,
  );
  await commit(workspace, { [small]: "committed\n" });
  await writeFile(join(workspace, small), "put aside\n");
  await inWorkspace("stash", "push", "--quiet", "-m", `of ${id}`);
}

async function changesNotCommitted(id: string) {
  await writeFile(join(workspace, id, "small.txt"), "staged\n");
  await inWorkspace("add", `${id}/small.txt`);
  await writeFile(join(workspace, id, "small.txt"), "edited since\n");
  await writeFile(join(workspace, "new.txt"), "never added\n");
}

describe("a session that attached repositories while it ran", () => {
  /** Work on a branch of `app`, pushed over the branch it came from. */
  const pushed = async (worker: Worker) => {
    await worker.attach("app");
    await workOn("app");
    await inWorkspace("push", "--quiet", originOf("app"), "HEAD:main");
  };
  const tipOf = async (id: string) =>
    (await git(originOf(id), "rev-parse", "main")).trim();
  /** A fork's claim names the repositories and no commit of them. */
  const forkOf = (saved: Saved): Saved => {
    const fork = { ...saved, workspace: structuredClone(saved.workspace) };
    for (const repository of fork.workspace.additional_repositories ?? []) {
      delete repository.commit;
    }
    return fork;
  };
  /** As an earlier release leaves it: nothing says what the session was given. */
  const asEarlier = async (saved: Saved) => {
    await saved.objects.overwrite(
      ignoredPathsKey(saved.ref.manifest_ref),
      new TextEncoder().encode("{}"),
    );
    return saved;
  };
  const more = async (worker: Worker, at: string) => {
    await commit(workspace, { [`${at}.txt`]: `${at}\n` });
    return worker.save();
  };
  /** `run` with the store failing at `method` for all but the checkpoint. */
  const failingAt = async <T>(
    objects: MemoryCheckpointObjectStore,
    method: "head" | "putImmutable",
    run: () => Promise<T>,
  ) => {
    const real = objects[method] as (...args: unknown[]) => Promise<unknown>;
    let failed = 0;
    const failing = async (...args: unknown[]) => {
      if (!String(args[0]).endsWith("/ignored.json")) {
        return real.apply(objects, args);
      }
      failed += 1;
      throw new Error("a passing 503");
    };
    Object.assign(objects, { [method]: failing });
    try {
      return await run();
    } finally {
      Object.assign(objects, { [method]: real });
      expect(failed).toBeGreaterThan(0);
    }
  };

  test("saves its own changes alone, and all of them come back", async () => {
    const work = async (worker: Worker) => {
      await worker.attach("app");
      await workOn("app");
      await changesNotCommitted("app");
    };
    const whole = await session(work, { light: false });
    const saved = await session(work);
    const before = await all();
    const pin = saved.workspace.additional_repositories?.[0]?.commit as string;

    expect(whole.manifest.workspace.bundle.bytes).toBeGreaterThan(HISTORY / 2);
    expect(saved.manifest.workspace.bundle.bytes).toBeLessThan(5_000);
    expect(saved.manifest.workspace.remoteBase).toEqual({
      commits: [pin],
      needs: [pin],
      attached: [{ repositoryId: "app", commits: [pin] }],
    });

    const { worker, plan } = await next(saved);
    expect(plan.replacedBase).toBeUndefined();
    expect(await all()).toEqual(before);
    expect(await read("app/small.txt")).toBe("edited since\n");
    expect(await read("new.txt")).toBe("never added\n");

    await commit(workspace, { "more.txt": "after the restore\n" });
    const again = await worker.save();
    await commit(workspace, { "more.txt": "and once more\n" });
    const chained = await worker.save();
    for (const { manifest } of [again, chained]) {
      expect(manifest.workspace.bundle.bytes).toBeLessThan(5_000);
      expect(manifest.workspace.remoteBase?.attached).toHaveLength(1);
    }
    expect(chained.manifest.workspace.baseBundles).toHaveLength(1);
  });

  test("saves a history too large to be saved whole, and goes on from it", async () => {
    const settings = { maxBundleBytes: HISTORY / 4 };
    const saved = await session(async (worker) => {
      await worker.attach("app");
      await workOn("app");
    }, settings);
    const before = await all();

    await next(saved, settings);

    expect(await all()).toEqual(before);
  });

  test("goes on from a whole checkpoint, and saves only its changes from then on", async () => {
    const whole = await session(
      async (worker) => {
        await worker.attach("app");
        await workOn("app");
      },
      { light: false },
    );
    expect(whole.manifest.version).toBe(2);

    const { worker } = await next(whole);
    await commit(workspace, { "more.txt": "after the restore\n" });
    const saved = await worker.save();

    expect(saved.manifest.workspace.bundle.bytes).toBeLessThan(5_000);
    expect(saved.manifest.workspace.baseBundles).toBeUndefined();
    const before = await all();
    await next(saved);
    expect(await all()).toEqual(before);
  });

  // What an earlier release can go on from.
  test("names no repository it did not build on", async () => {
    const saved = await session(async (worker) => {
      await worker.attach("app");
      await commit(workspace, { "notes.txt": "of its own\n" });
    });

    expect(saved.manifest.version).toBe(2);
    expect(saved.manifest.workspace.remoteBase).toBeUndefined();
  });

  test("keeps the history whole where the branch's tip may hold what it pushed, and names the tip once that is too large", async () => {
    const whole = await asEarlier(await session(pushed, { light: false }));
    const fork = forkOf(whole);

    const { worker } = await next(fork);
    await commit(workspace, { "more.txt": "after the fork\n" });
    const kept = await worker.save();
    expect(kept.manifest.workspace.remoteBase).toBeUndefined();
    // The claim names the tip by now.
    const { worker: second } = await next(kept);
    await commit(workspace, { "more.txt": "by the second worker\n" });
    const still = await second.save();
    expect(still.manifest.workspace.remoteBase).toBeUndefined();

    const settings = { maxBundleBytes: HISTORY / 4 };
    const { worker: limited } = await next(fork, settings);
    await commit(workspace, { "more.txt": "after the fork\n" });
    const tip = (await inWorkspace("rev-parse", "app/main")).trim();
    await limited.save();
    await commit(workspace, { "more.txt": "and once more\n" });
    const left = await limited.save();
    expect(left.manifest.workspace.remoteBase?.needs).toContain(tip);
    expect(left.manifest.workspace.remoteBase?.merged).toContainEqual({
      commit: tip,
      branch: "app/main",
    });
    expect(left.manifest.workspace.baseBundles).toHaveLength(1);
    await rewriteRepository("app");
    const { plan } = await next(left, settings);
    expect(plan.replacedBase?.lost?.branches).toEqual(["app/main"]);
  });

  test.each<[string, (worker: Worker) => Promise<void>, string | null]>([
    ["a repository it attached", pushed, null],
    [
      "its own repository",
      async () => {
        await commit(workspace, { "own/small.txt": "committed\n" });
      },
      "own",
    ],
  ])(
    "goes on from the history of %s an earlier release saved, and stores it once",
    async (_, work, own) => {
      const saved = await asEarlier(
        await session(
          work,
          { light: false },
          { repository: own === null ? null : repositoryOf(own) },
        ),
      );
      const { worker } = await next(saved);
      await worker.attach("docs");
      await workOn("docs");
      let last = await worker.save();
      for (const at of ["second", "third"]) {
        last = await more((await next(last)).worker, at);
        expect(last.manifest.workspace.remoteBase).toBeUndefined();
        expect(last.manifest.workspace.bundle.bytes).toBeLessThan(5_000);
      }
      const before = await all();
      await next(last);
      expect(await all()).toEqual(before);
    },
  );

  test("opens where the remote has neither the branch it attached nor its commits", async () => {
    const saved = await session(async (worker) => {
      await worker.attach("app", "docs");
      await workOn("docs");
      await workOn("app");
    });
    await rewriteRepository("app");
    await git(originOf("app"), "branch", "-m", "main", "trunk");

    const { plan } = await next(saved);

    expect(plan.placedRepositories).toEqual(["docs"]);
    expect((await subjects("docs-work"))[0]).toBe("write docs/small.txt");
  });

  test("stores what it was given once the remote no longer has it", async () => {
    const whole = await session(
      async (worker) => {
        await worker.attach("app");
        await workOn("app");
      },
      { light: false },
    );
    const before = await subjects("app-work");
    await rewriteRepository("app");
    const { worker } = await next(forkOf(whole));

    const { plan } = await next(await worker.save());

    expect(plan.replacedBase).toBeUndefined();
    expect(await subjects("app-work")).toEqual(before);
  });

  test.each<[string, () => Promise<Saved>]>([
    [
      "in a fork of a light checkpoint",
      async () => {
        const { worker } = await next(forkOf(await session(pushed)));
        return worker.save();
      },
    ],
    [
      "by the second worker of a fork of a whole checkpoint",
      async () => {
        const whole = await session(pushed, { light: false });
        const { worker } = await next(forkOf(whole));
        const { worker: second } = await next(await worker.save());
        return second.save();
      },
    ],
    [
      "in a fork whose first worker was gone before it saved",
      async () => {
        const whole = await session(pushed, { light: false });
        const fork = forkOf(whole);
        await next(fork);
        const [app] = fork.workspace.additional_repositories ?? [];
        if (app) app.commit = (await tipOf("app")) as string;
        const { worker } = await next(fork);
        return worker.save();
      },
    ],
    [
      "in a fork with HEAD on another repository",
      async () => {
        const whole = await session(
          async (worker) => {
            await pushed(worker);
            await worker.attach("docs");
            await workOn("docs");
          },
          { light: false },
        );
        const { worker } = await next(forkOf(whole));
        return worker.save();
      },
    ],
    [
      "once it was lost and attached again",
      async () => {
        const { worker } = await next(await session(pushed));
        worker.detach("app");
        await worker.attach("app");
        return worker.save();
      },
    ],
    [
      "once it was lost, saved without and attached again",
      async () => {
        const { worker } = await next(await session(pushed));
        worker.detach("app");
        const { worker: later } = await next(await worker.save());
        await later.attach("app");
        return later.save();
      },
    ],
    [
      "in a fork an earlier release worked on",
      async () => {
        const whole = await asEarlier(await session(pushed, { light: false }));
        const { worker } = await next(forkOf(whole), { light: false });
        const saved = await asEarlier(await more(worker, "earlier"));
        return more((await next(saved)).worker, "now");
      },
    ],
    [
      "once an earlier release attached it again",
      async () => {
        const whole = await asEarlier(await session(pushed, { light: false }));
        const { worker } = await next(whole, { light: false });
        worker.detach("app");
        await worker.attach("app");
        const saved = await asEarlier(await more(worker, "earlier"));
        return more((await next(saved)).worker, "now");
      },
    ],
    [
      "in a fork, past a write that failed",
      async () => {
        const { worker } = await next(forkOf(await session(pushed)));
        const { objects } = await worker.save();
        const saved = await failingAt(objects, "putImmutable", () =>
          more(worker, "first"),
        );
        return more((await next(saved)).worker, "second");
      },
    ],
    [
      "in a fork, past a read that failed",
      async () => {
        const { worker } = await next(forkOf(await session(pushed)));
        const saved = await more(worker, "first");
        const { worker: second } = await failingAt(saved.objects, "head", () =>
          next(saved),
        );
        return more(second, "second");
      },
    ],
  ])(
    "stores the commits the session pushed to it, %s",
    async (_, savedLater) => {
      const saved = await savedLater();
      expect(saved.manifest.workspace.bundle.bytes).toBeLessThan(5_000);
      await rewriteRepository("app");

      const { plan } = await next(saved);

      // Nothing is replaced where the history is stored whole.
      const { commits, branches } = plan.replacedBase ?? {};
      expect([commits ?? [], branches ?? []]).toEqual([[], []]);
      expect(await subjects("app-work")).toContain("write app/small.txt");
    },
  );

  test.each([
    [
      "the remote fails",
      async () => {
        throw new Error("a passing 502");
      },
    ],
    [
      "the disk has no room to fetch it twice",
      async () => {
        throw new AttachLimitError("fetch_too_large");
      },
    ],
  ])(
    "keeps a repository the restore has fetched where %s right after",
    async (_, fail) => {
      const saved = await session(async (worker) => {
        await worker.attach("app", "docs");
        await workOn("docs");
        await workOn("app");
      });
      const before = await all();
      const attach = GitWorkspace.prototype.attachRepository;
      GitWorkspace.prototype.attachRepository = fail;
      try {
        const { worker } = await next(saved);
        expect(await all()).toEqual(before);
        for (const { id, commit: pin } of saved.workspace
          .additional_repositories ?? []) {
          expect((await inWorkspace("rev-parse", `${id}/main`)).trim()).toBe(
            pin as string,
          );
          expect((await inWorkspace("remote", "get-url", id)).trim()).toBe(
            repositoryOf(id).url,
          );
        }
        const again = await worker.save();
        expect(again.manifest.workspace.remoteBase?.attached).toHaveLength(2);
        await next(again);
        expect(await all()).toEqual(before);
      } finally {
        GitWorkspace.prototype.attachRepository = attach;
      }
    },
  );

  test("merges a side branch's edit with what the rewritten remote changed in the same file", async () => {
    const lines = (first: string, last: string) =>
      `${[first, ...Array.from({ length: 20 }, (_, at) => `line ${at}`), last].join("\n")}\n`;
    const other = join(scratch, "app");
    await commit(other, { "app/long.txt": lines("top", "end") });
    await git(other, "push", "--quiet", originOf("app"), "main");
    const saved = await session(async (worker) => {
      await worker.attach("app");
      await inWorkspace("switch", "--quiet", "--create", "edits", "app/main");
      await commit(workspace, { "app/long.txt": lines("top", "session's") });
      await inWorkspace("switch", "--quiet", "--create", "work", "app/main");
      await commit(workspace, { "app/work.txt": "work\n" });
    });
    await git(other, "checkout", "--quiet", "--orphan", "again");
    await commit(other, { "app/long.txt": lines("remote's", "end") });
    await git(
      other,
      ...["push", "--quiet", "--force", originOf("app"), "HEAD:main"],
    );
    await git(originOf("app"), "gc", "--quiet", "--prune=now");

    const { plan } = await next(saved);

    expect(plan.replacedBase?.branches).toEqual([]);
    expect(await inWorkspace("show", "edits:app/long.txt")).toBe(
      lines("remote's", "session's"),
    );
  });

  test("leaves each repository its own history, the session's own too", async () => {
    const saved = await session(
      async (worker) => {
        await commit(workspace, { "own/small.txt": "committed\n" });
        await worker.attach("app", "docs");
        await workOn("app");
        await workOn("docs");
        await changesNotCommitted("docs");
        await inWorkspace("add", "new.txt");
      },
      {},
      { repository: repositoryOf("own") },
    );
    const before = await all();
    const { bundle, remoteBase } = saved.manifest.workspace;

    expect(bundle.bytes).toBeLessThan(10_000);
    expect(remoteBase?.commits).toHaveLength(3);
    expect(remoteBase?.attached).toEqual(
      saved.workspace.additional_repositories?.map(({ id, commit }) => ({
        repositoryId: id,
        commits: [commit as string],
      })) ?? [],
    );
    await next(saved);
    expect(await all()).toEqual(before);
  });

  test.each(["the remote turns away", "the session has no more"])(
    "names the repository %s, and leaves the workspace and the checkpoint",
    async (how) => {
      const saved = await session(async (worker) => {
        await worker.attach("app", "docs");
        await workOn("app");
        await workOn("docs");
      });
      const without = { ...saved, workspace: structuredClone(saved.workspace) };
      if (how === "the remote turns away") refused = "docs";
      else without.workspace.additional_repositories?.pop();

      const failed = await next(without).catch((error) => error);

      expect(releaseReason(failed)).toBe("remote_base_refused:docs");
      expect(await read("left-behind.txt")).toBe("stale\n");
      refused = undefined;
      await next(saved);
      expect((await subjects("app-work"))[0]).toBe("write app/small.txt");
      expect((await subjects("docs-work"))[0]).toBe("write docs/small.txt");
    },
  );

  test("stores what it left to a repository again once the session has it no more", async () => {
    const saved = await session(async (worker) => {
      await worker.attach("app", "docs");
      await workOn("docs");
      await workOn("app");
    });
    const { worker } = await next(saved);
    await worker.save();
    worker.detach("docs");
    await commit(workspace, { "more.txt": "after that\n" });

    const again = await worker.save();

    expect(again.manifest.workspace.remoteBase?.attached).toEqual([
      expect.objectContaining({ repositoryId: "app" }),
    ]);
    const before = await all();
    await next(again);
    expect(await all()).toEqual(before);
  });

  test.each([
    ["rewrote its history", rewriteRepository],
    ["was made again", createRepository],
  ])(
    "moves the commits, branches and stash of a repository that %s",
    async (_, start) => {
      const saved = await session(async (worker) => {
        await worker.attach("docs", "app");
        await workOn("docs");
        await workOn("app");
        await changesNotCommitted("app");
      });
      const docs = await inWorkspace("rev-parse", "docs-work", "docs-side");
      await start("app");
      const tip = await commit(join(scratch, "app"), { "app/last.txt": "1\n" });
      await git(
        join(scratch, "app"),
        ...["push", "--quiet", "--force", originOf("app"), "HEAD:main"],
      );

      const { worker, plan } = await next(saved);

      expect(plan.replacedBase).toMatchObject({
        conflicts: 0,
        commits: [],
        branches: [],
        stashes: [],
      });
      for (const branch of ["app-work", "app-side"]) {
        expect((await inWorkspace("rev-parse", `${branch}~1`)).trim()).toBe(
          tip,
        );
      }
      expect(await inWorkspace("symbolic-ref", "--short", "HEAD")).toBe(
        "app-work\n",
      );
      expect(await inWorkspace("rev-parse", "docs-work", "docs-side")).toBe(
        docs,
      );
      expect(await inWorkspace("stash", "list", "--format=%gs")).toBe(
        "On app-work: of app\nOn docs-work: of docs\n",
      );
      expect(await read("app/small.txt")).toBe("edited since\n");
      expect(await read("app/last.txt")).toBe("1\n");
      expect(await read("new.txt")).toBe("never added\n");
      await inWorkspace("fsck", "--connectivity-only");

      const again = await worker.save();
      expect(again.manifest.workspace.remoteBase?.commits).toContain(tip);
      expect(again.manifest.workspace.bundle.bytes).toBeLessThan(10_000);
      const before = await all();
      // The claim still names the commit the remote lost.
      const { worker: later } = await next(again);
      expect(await all()).toEqual(before);
      expect((await inWorkspace("rev-parse", "app/main")).trim()).toBe(tip);
      await commit(workspace, { "more.txt": "after that\n" });
      expect((await later.save()).manifest.workspace.remoteBase).toBeDefined();
    },
  );
});

describe("the new files of a session that attached a repository", () => {
  const status = () =>
    inWorkspace("status", "--porcelain", "--untracked-files=all");
  const NEW = {
    "before.txt": "made before the repository came\n",
    "empty.txt": "",
    "deep/er/new.txt": "in a folder of its own\n",
    "app/beside.txt": "beside the repository's files\n",
    "이름 둘.txt": "a name with a space\n",
  };
  const contents = async () =>
    Object.fromEntries(
      await Promise.all(
        Object.keys(NEW).map(async (path) => [path, await read(path)]),
      ),
    );
  /** New files of every kind, one saved before `app` was attached. */
  const unfinished = async (worker: Worker) => {
    await writeFile(join(workspace, "before.txt"), NEW["before.txt"]);
    await worker.save();
    await worker.attach("app");
    await inWorkspace("switch", "--quiet", "--create", "work", "app/main");
    for (const [path, text] of Object.entries(NEW)) {
      await mkdir(join(workspace, path, ".."), { recursive: true });
      await writeFile(join(workspace, path), text);
    }
    await symlink("before.txt", join(workspace, "link"));
    await writeFile(join(workspace, "added.txt"), "added\n");
    await inWorkspace("add", "added.txt");
    await writeFile(join(workspace, "app/small.txt"), "staged\n");
    await inWorkspace("add", "app/small.txt");
    await writeFile(join(workspace, "app/small.txt"), "edited since\n");
    await rm(join(workspace, "app/large.txt"));
  };
  const UNFINISHED = [
    " D app/large.txt",
    "MM app/small.txt",
    "A  added.txt",
    "?? app/beside.txt",
    "?? before.txt",
    "?? deep/er/new.txt",
    "?? empty.txt",
    "?? link",
    '?? "\\354\\235\\264\\353\\246\\204 \\353\\221\\230.txt"',
  ];
  const expectUnfinished = async () => {
    const lines = (await status()).split("\n").filter((line) => line !== "");
    expect(lines.sort()).toEqual([...UNFINISHED].sort());
    expect(await contents()).toEqual(NEW);
    expect(await readlink(join(workspace, "link"))).toBe("before.txt");
    expect(await read("app/small.txt")).toBe("edited since\n");
    expect(await inWorkspace("show", ":app/small.txt")).toBe("staged\n");
  };

  test("are as they were after each save and each restore", async () => {
    let saved = await session(async (worker) => {
      await unfinished(worker);
      await expectUnfinished();
    });
    await expectUnfinished();
    const before = await all();
    for (let round = 0; round < 2; round += 1) {
      const { worker } = await next(saved);
      await expectUnfinished();
      saved = await worker.save();
      await expectUnfinished();
      expect(await all()).toEqual(before);
    }
  });

  test("are counted with the other changes, and the repository's own files are not", async () => {
    const { manifest, objects } = await session(unfinished);
    const verdict = await acceptedByServer(manifest, objects, {
      diffFrom: { upstream: true },
    });
    expect(verdict).toMatchObject({
      diff: { filesChanged: UNFINISHED.length },
    });
  });

  test.each([
    ["this release", false],
    ["the release before", true],
  ])(
    "are put aside, taken back and left out of a commit after %s saved them",
    async (_, marking) => {
      const saved = await session(unfinished, { marking });
      const { worker } = await next(saved);
      await expectUnfinished();

      await inWorkspace("stash", "push", "--quiet", "--include-untracked");
      expect(await status()).toBe("");
      await next(await worker.save());
      await inWorkspace("stash", "pop", "--quiet", "--index");
      await expectUnfinished();

      await inWorkspace("commit", "--quiet", "--all", "-m", "all of it");
      const committed = await inWorkspace(
        ...["show", "--format=", "--name-only", "HEAD"],
      );
      expect(committed.trim().split("\n").sort()).toEqual([
        "added.txt",
        "app/large.txt",
        "app/small.txt",
      ]);
      expect(await contents()).toEqual(NEW);
    },
  );

  test("keep the mark the session gave them while its worker lives", async () => {
    await session(async (worker) => {
      await worker.attach("app");
      await writeFile(join(workspace, "meant.txt"), "mine\n");
      await inWorkspace("add", "--intent-to-add", "meant.txt");
      await worker.attach("docs");
      expect(await status()).toBe(" A meant.txt\n");
      await worker.save();
      expect(await status()).toBe(" A meant.txt\n");
    });
  });

  test("do not come back once an ignore rule made after the attach leaves them out", async () => {
    const saved = await session(async (worker) => {
      await writeFile(join(workspace, "run.log"), "ignored later\n");
      await writeFile(join(workspace, "kept.txt"), "wanted\n");
      await worker.save();
      await worker.attach("app");
      await writeFile(join(workspace, ".gitignore"), "*.log\n");
    });
    expect(await read("run.log")).toBe("ignored later\n");
    await next(saved);
    expect(await status()).toBe("?? .gitignore\n?? kept.txt\n");
    expect(await read("kept.txt")).toBe("wanted\n");
    await expect(read("run.log")).rejects.toThrow("ENOENT");
  });

  test("come back where an ignore rule or a repository inside would leave them out", async () => {
    const saved = await session(async (worker) => {
      await writeFile(join(workspace, "run.log"), "wanted\n");
      await worker.save();
      await writeFile(join(workspace, ".gitignore"), "*.log\n");
      await worker.attach("app");
      await writeFile(join(workspace, "other.log"), "left out\n");
    });
    await next(saved);
    expect(await read("run.log")).toBe("wanted\n");
    expect(await status()).toBe(" A run.log\n?? .gitignore\n");

    await session(async (worker) => {
      const inside = join(workspace, "inside");
      await mkdir(inside);
      await git(inside, "init", "--quiet");
      await commit(inside, { "a.txt": "a\n" });
      await inWorkspace("add", "--intent-to-add", "inside");
      await worker.attach("app");
      expect(await status()).toBe(" A inside\n");
      await rm(inside, { force: true, recursive: true });
      await inWorkspace("rm", "--quiet", "--cached", "inside");
    });
  });

  /** Attaches `app`, and answers once that has ended or waits for its turn. */
  const attachAsFarAsItGets = async (worker: Worker) => {
    const waits = Promise.withResolvers<void>();
    const { takingTurns } = newFiles;
    const spy = spyOn(newFiles, "takingTurns");
    spy.mockImplementation(async (root, work) => {
      let began = false;
      const turn = takingTurns(root, () => {
        began = true;
        return work();
      });
      // By then a turn that had nothing to wait for has begun.
      await new Promise((resolve) => setImmediate(resolve));
      if (!began) waits.resolve();
      return turn;
    });
    const attached = worker.attach("app");
    await Promise.race([waits.promise, attached]);
    spy.mockRestore();
    return { attached };
  };
  const linked = async () => {
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    const worker = new Worker({ repository: null }, {});
    await worker.start();
    await symlink("nowhere", join(workspace, "link"));
    await symlink("/etc/hosts", join(workspace, "other"));
    return worker;
  };
  const expectLinks = async (worker: Worker, saved: Saved) => {
    expect(await status()).toBe("?? link\n?? other\n");
    await worker.save();
    expect(await status()).toBe("?? link\n?? other\n");
    await next(saved);
    expect(await readlink(join(workspace, "link"))).toBe("nowhere");
    expect(await readlink(join(workspace, "other"))).toBe("/etc/hosts");
  };

  test.each([
    "before it begins",
    "once they are marked",
    "once the index is copied",
    "once it has ended",
  ] as const)(
    "are all in a save, links too, where the first attach comes to its end %s",
    async (moment) => {
      const worker = await linked();
      let attach: Promise<{ attached: Promise<void> }> | undefined;
      const begin = async () => {
        attach ??= attachAsFarAsItGets(worker);
        await attach;
      };
      const { markNewFiles } = newFiles;
      const { copyIndex } = captureChecks;
      const marking = spyOn(newFiles, "markNewFiles");
      marking.mockImplementation(async (...args) => {
        const answer = await markNewFiles(...args);
        if (moment === "once they are marked") await begin();
        return answer;
      });
      let copies = 0;
      const copying = spyOn(captureChecks, "copyIndex");
      copying.mockImplementation(async (...args) => {
        const answer = await copyIndex(...args);
        copies += 1;
        // The first copy is only looked at, to tell later what has changed.
        if (moment === "once the index is copied" && copies === 2) {
          await begin();
        }
        return answer;
      });
      try {
        if (moment === "before it begins") await begin();
        const saved = await worker.save();
        if (moment === "once it has ended") await begin();
        expect(attach).toBeDefined();
        await (await attach)?.attached;
        await expectLinks(worker, saved);
      } finally {
        marking.mockRestore();
        copying.mockRestore();
      }
    },
  );

  test("are all in a save asked for while the first attach comes to its end", async () => {
    const worker = await linked();
    const ending = Promise.withResolvers<void>();
    const asked = Promise.withResolvers<void>();
    const { takingTurns, unmarkNewFiles } = newFiles;
    const unmarking = spyOn(newFiles, "unmarkNewFiles");
    unmarking.mockImplementation(async (...args) => {
      ending.resolve();
      await asked.promise;
      return unmarkNewFiles(...args);
    });
    const taking = spyOn(newFiles, "takingTurns");
    try {
      const attached = worker.attach("app");
      await ending.promise;
      taking.mockImplementation((root, work) => {
        const turn = takingTurns(root, work);
        asked.resolve();
        return turn;
      });
      const saving = worker.save();
      await Promise.race([asked.promise, saving]);
      asked.resolve();
      const saved = await saving;
      await attached;
      await expectLinks(worker, saved);
    } finally {
      unmarking.mockRestore();
      taking.mockRestore();
    }
  });

  test("are saved without waiting for a repository that is still coming", async () => {
    const worker = await linked();
    const asked = Promise.withResolvers<void>();
    const coming = Promise.withResolvers<void>();
    holding = () => {
      asked.resolve();
      return coming.promise;
    };
    const attached = worker.attach("app");
    await asked.promise;
    const saved = await worker.save();
    coming.resolve();
    await attached;
    await expectLinks(worker, saved);
  });

  const withNote = async () => {
    const worker = await linked();
    await writeFile(join(workspace, "note.txt"), "first\n");
    await worker.save();
    await writeFile(join(workspace, "note.txt"), "since then\n");
    return worker;
  };
  /** Saves, and looks at what the next worker has of it. */
  const expectAllSaved = async (worker: Worker) => {
    await next(await worker.save());
    expect(await read("note.txt")).toBe("since then\n");
    expect(await readlink(join(workspace, "link"))).toBe("nowhere");
    expect(await readlink(join(workspace, "other"))).toBe("/etc/hosts");
  };

  test("are all in the save after an attach that was called off as it came to its end", async () => {
    const worker = await withNote();
    const order = new AbortController();
    const { unmarkNewFiles } = newFiles;
    const unmarking = spyOn(newFiles, "unmarkNewFiles");
    unmarking.mockImplementation((...args) => {
      order.abort(new Error("called off"));
      return unmarkNewFiles(...args);
    });
    try {
      await expect(worker.attachUntil(order.signal, "app")).rejects.toThrow();
      expect(unmarking).toHaveBeenCalledTimes(1);
    } finally {
      unmarking.mockRestore();
    }
    await expectAllSaved(worker);
  });

  test("are all in the save after an attach that failed as it came to its end", async () => {
    const worker = await withNote();
    const held = join(workspace, ".git", "config.lock");
    await writeFile(held, "");
    await expect(worker.attach("app")).rejects.toThrow("remote set-url");
    await rm(held);
    await expectAllSaved(worker);
  });

  test.each(["save", "attach"] as const)(
    "are all saved where a save broke off and the next thing is %s",
    async (then) => {
      const worker = await withNote();
      const marking = spyOn(newFiles, "markNewFiles");
      marking.mockRejectedValue(new Error("broke off"));
      try {
        await expect(worker.save()).rejects.toThrow();
        expect(marking).toHaveBeenCalledTimes(1);
      } finally {
        marking.mockRestore();
      }
      if (then === "attach") {
        await worker.attach("app");
        expect(await status()).toBe("?? link\n?? note.txt\n?? other\n");
      }
      await expectAllSaved(worker);
      if (then === "attach") {
        expect(await inWorkspace("show", "app/main:app/small.txt")).toBe(
          "the start\n",
        );
      }
    },
  );

  test("stop the save where they cannot be marked in its copy of the index", async () => {
    const worker = await linked();
    await worker.attach("app");
    const marking = spyOn(newFiles, "markNewFiles");
    marking.mockResolvedValue("no marks today");
    try {
      await expect(worker.save()).rejects.toThrow("nothing published");
      expect(marking).toHaveBeenCalled();
    } finally {
      marking.mockRestore();
    }
  });

  test("keep their marks where git cannot list the ignored ones", async () => {
    await linked();
    await inWorkspace("add", "--intent-to-add", "link");
    const unmark = (broken: boolean) =>
      newFiles.unmarkNewFiles(workspace, (args, input) =>
        broken && args.includes("--ignored")
          ? Promise.resolve({ code: 128, stdout: "", stderr: "no" })
          : runGit(args, {
              cwd: workspace,
              input,
              network: null,
              overrides: [],
              redact: (text) => text,
              signal: signal(),
            }),
      );
    await unmark(true);
    expect(await status()).toBe(" A link\n?? other\n");
    await unmark(false);
    expect(await status()).toBe("?? link\n?? other\n");
  });

  test("a repository is attached while the index is held, and the next attach unmarks them", async () => {
    await session(async (worker) => {
      await writeFile(join(workspace, "before.txt"), "one\n");
      await worker.save();
      const held = join(workspace, ".git", "index.lock");
      await writeFile(held, "");
      await worker.attach("app");
      await rm(held);
      expect(await status()).toBe(" A before.txt\n");
      await worker.attach("docs");
      expect(await status()).toBe("?? before.txt\n");
      expect(await read("before.txt")).toBe("one\n");
    });
  });
});

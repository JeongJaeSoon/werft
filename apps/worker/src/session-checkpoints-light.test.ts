import {
  afterEach,
  beforeEach,
  describe,
  expect,
  setDefaultTimeout,
  test,
} from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  readlink,
  rm,
  stat,
  symlink,
  writeFile,
} from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type {
  CheckpointRef,
  CheckpointRequest,
  CheckpointRequestResponse,
  HistoryFetchRequest,
  RestorePlanResponse,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  type CheckpointAttachedBase,
  type CheckpointManifest,
  type CheckpointMergedCommit,
  type CheckpointPreparation,
  type ImageRuntime,
  MAX_WORKSPACE_BUNDLE_CHAIN,
  type RuntimeFingerprint,
  type TranscriptMirror,
} from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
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
import { RemoteWaits } from "./capture-submodule-remotes.ts";
import { IMAGE_GIT_AUTHOR } from "./git-trailers.ts";
import { captureOntoChain, storedChain } from "./light-checkpoint.ts";
import { SessionCheckpoints } from "./session-checkpoints.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { releaseReason } from "./worker-host-types.ts";
import { GitWorkspace } from "./workspace.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCapture,
  type WorkspaceCaptureResult,
} from "./workspace-capture.ts";

// Each test starts dozens of git processes, slow on a busy machine.
setDefaultTimeout(30_000);

const claude = realRuntimeFor("claude_agent_sdk");
const {
  profileDigestScheme: _scheme,
  restorableSchemes: _restorable,
  ...engineBuild
}: ImageRuntime = JSON.parse(claude.imageFingerprint());
const runtime: RuntimeFingerprint = {
  ...engineBuild,
  profileSha256: "a".repeat(64),
};
const resume = "engine-session-1";
const ready: CheckpointPreparation = {
  status: "ready",
  checkpoint: {
    engine: engineBuild.engine,
    resume,
    sdkVersion: engineBuild.sdkVersion,
  },
};
const signal = () => new AbortController().signal;

let scratch: string;
let workspace: string;
/** The remote's bare repository, and a clone someone else pushes from. */
let origin: string;
let other: string;
/** How the served remote answers. */
let status: number | undefined;
let server: GitHttpServer;
const git = isolatedGit(() => scratch);

/** Which request for the refs, counted from now, is answered 503. */
let failingAsk = 0;
/** How many more requests for the refs are answered before access is gone. */
let granted = Number.POSITIVE_INFINITY;
/** Which request for the refs, counted from now, meets a full volume. */
let fullOnAsk = 0;
/** How many requests in a row meet it. */
let fullAsks = 1;
/** Which request for the refs, counted from now, is turned away as too many. */
let limitedOnAsk = 0;
/** The repository the claim names, when not the served one as it is. */
let claimed: WorkspaceDescriptor | undefined;
/** The most a chain of bundles may come to, when not the default. */
let bundleLimit: number | undefined;
/** What a checkpoint may keep of the workspace, as the server answers it. */
let workspaceLimit: number | undefined;
/** Set while no light bundle fits, though a whole one does. */
let lightOverLimit = false;
/** How long remotes of submodules are waited for, when not the default. */
let remoteWaits: RemoteWaits | undefined;
/** Set while the remote takes requests and answers none. */
let silent = false;
/** How long the remote takes to answer each request. */
let slowedMs = 0;
/** How long history is fetched before the server is told, when not the default. */
let toldMs: number | undefined;

/** git's smart HTTP without protocol v2, so no commit is fetched unadvertised. */
const served = () =>
  startGitHttpServer({
    async intercept(request) {
      request.headers.delete("git-protocol");
      if (silent) return new Promise<Response>(() => {});
      if (slowedMs > 0) await Bun.sleep(slowedMs);
      if (request.url.includes("/info/refs")) {
        if (--failingAsk === 0) return new Response("no", { status: 503 });
        if (--granted < 0) return new Response("no", { status: 403 });
        if (--limitedOnAsk === 0) {
          return new Response("You have exceeded a secondary rate limit", {
            status: 403,
            headers: { "content-type": "text/plain" },
          });
        }
        // git repeats a plain-text error body, as it would its own ENOSPC.
        if (--fullOnAsk <= 0 && fullOnAsk > -fullAsks) {
          return new Response("No space left on device", {
            status: 500,
            headers: { "content-type": "text/plain" },
          });
        }
      }
      return status === undefined ? undefined : new Response("no", { status });
    },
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

const lines = (...words: string[]) => `${words.join("\n")}\n`;

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "94s-3596-light-"));
  workspace = join(scratch, "workspace");
  server = await served();
  origin = join(server.root, "origin.git");
  other = join(scratch, "other");
  status = undefined;
  failingAsk = 0;
  granted = Number.POSITIVE_INFINITY;
  fullOnAsk = 0;
  fullAsks = 1;
  limitedOnAsk = 0;
  claimed = undefined;
  bundleLimit = undefined;
  workspaceLimit = undefined;
  lightOverLimit = false;
  remoteWaits = undefined;
  silent = false;
  slowedMs = 0;
  toldMs = undefined;
  await git(
    scratch,
    "init",
    "--quiet",
    "--bare",
    "--initial-branch=main",
    origin,
  );
  await git(scratch, "init", "--quiet", "--initial-branch=main", other);
  await commit(other, {
    "both.txt": lines("one", "two", "three", "four", "five"),
    "clash.txt": "the start\n",
    "edited.txt": "the start\n",
    "gone.txt": "to be deleted\n",
    "image.bin": "\0start",
    "untouched.txt": "only the remote's\n",
  });
  await git(other, "push", "--quiet", origin, "main");
});

afterEach(async () => {
  await server.stop();
  await rm(scratch, { force: true, recursive: true });
});

const descriptor = (): WorkspaceDescriptor => ({
  repository: {
    id: "sample-app",
    url: `http://127.0.0.1:${server.port}/origin.git`,
    branch: "main",
  },
});

class Gateway extends FakeWorkerGateway {
  readonly historyFetches: HistoryFetchRequest[] = [];

  historyFetch = async (request: HistoryFetchRequest) => {
    this.historyFetches.push(request);
    return {};
  };

  constructor(
    private readonly light: boolean,
    private readonly planned?: () => RestorePlanResponse,
    restore?: CheckpointRef,
  ) {
    super({
      workspace: claimed ?? descriptor(),
      ...(restore === undefined ? {} : { restore }),
    });
    // The next one is numbered after it, as the server does.
    if (restore !== undefined) this.checkpointRevision = restore.revision;
  }

  override async requestCheckpoint(
    request: CheckpointRequest,
  ): Promise<CheckpointRequestResponse> {
    const response = await super.requestCheckpoint(request);
    if (response.status !== "ready") return response;
    return {
      ...response,
      ...(this.light && { leave_out_remote: true }),
      ...(workspaceLimit !== undefined && {
        checkpoint_workspace_limit_bytes: workspaceLimit,
      }),
    };
  }

  override async restorePlan(
    request: Parameters<FakeWorkerGateway["restorePlan"]>[0],
  ) {
    return this.planned?.() ?? super.restorePlan(request);
  }
}

function worker(
  gateway: FakeWorkerGateway,
  objects: MemoryCheckpointObjectStore,
  sleep?: () => Promise<void>,
  repositoryTransport: ((token: string) => string) | null = null,
  /** Write the index and stash whatever the gateway asks. */
  forced = true,
  info: (event: string, fields?: object) => void = () => {},
) {
  const preparer = new GitWorkspace(workspace, ["CLAUDE.md"]);
  const port = new SessionCheckpoints({
    fingerprint: () => runtime,
    gateway,
    logger: {
      info,
      warn: (event, fields) => console.log(event, fields),
      error: (event, fields) => console.log(event, fields),
    },
    objectPrefix: () => "sessions/11111111-1111-4111-8111-111111111111/",
    objects,
    workspaceRoot: workspace,
    instructionFiles: ["CLAUDE.md"],
    captureWorkspace: async (input) =>
      lightOverLimit && input.remoteBase !== undefined
        ? { status: "refused", reason: "too large", overLimit: true }
        : captureWorkspace({
            ...input,
            ...(forced && { writeIndex: true, writeStash: true }),
          }),
    ...(bundleLimit !== undefined && {
      limits: {
        ...DEFAULT_WORKSPACE_CAPTURE_LIMITS,
        maxBundleBytes: bundleLimit,
      },
    }),
    ...(remoteWaits && { remoteWaits }),
    ...(toldMs !== undefined && { historyFetchToldMs: toldMs }),
    instructionsCommit: () => preparer.instructionsCommit(),
    clonedCommit: () => preparer.clonedCommit(),
    // As the worker has it: a restore reads the branch as it is now.
    refreshInstructions: (input) =>
      fetchBranchInstructions({
        ...input,
        instructionFiles: ["CLAUDE.md"],
        repositoryTransport,
      }),
    remoteBase: {
      repositoryTransport,
      clone: (given, stop) =>
        preparer.replace({ descriptor: given, signal: stop }),
      attach: (repository, stop) => preparer.attachRepository(repository, stop),
    },
    runtime: {
      checkpointCodec: claude.checkpointCodec,
      openTranscriptStore: claude.openTranscriptStore,
      transcriptsDirectory: claude.transcriptsDirectory,
    },
    ...(sleep === undefined ? {} : { sleep }),
  });
  return { port, preparer };
}

const claimOf = (gateway: FakeWorkerGateway, generation = 1) =>
  gateway.bootstrapClaim({
    execution_id: `execution-${generation}`,
    execution_generation: generation,
    credential: { kind: "launch_nonce", nonce: "nonce" },
  });

type Published = { manifest: CheckpointManifest; ref: CheckpointRef };

async function publish(
  port: SessionCheckpoints,
  gateway: FakeWorkerGateway,
  objects: MemoryCheckpointObjectStore,
  generation = 1,
): Promise<Published> {
  const claim = await claimOf(gateway, generation);
  const ref = await port.capture(ready, {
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
  gateway.checkpointRevision = ref.revision;
  const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
  return {
    manifest: claude.checkpointCodec.decode(bytes as Uint8Array),
    ref,
  };
}

/** Pushes what someone else did and merges it into the session's branch. */
async function mergeSomeoneElses(
  files: Record<string, string>,
  deleted: string[] = [],
  branch = "main",
) {
  await git(other, "switch", "--quiet", "--force-create", branch);
  for (const path of deleted) await rm(join(other, path));
  await git(other, "add", "--all");
  await commit(other, files);
  await git(other, "push", "--quiet", origin, branch);
  await git(workspace, "fetch", "--quiet", "origin");
  await git(
    workspace,
    "merge",
    "--quiet",
    "--no-ff",
    "--no-edit",
    `origin/${branch}`,
  );
}

/** A session that cloned the remote, worked, and was checkpointed once. */
async function session(
  work: () => Promise<unknown>,
  { light = true, forced = true } = {},
): Promise<Published & { objects: MemoryCheckpointObjectStore }> {
  const objects = createMemoryCheckpointObjectStore();
  const gateway = new Gateway(light);
  const { port, preparer } = worker(gateway, objects, undefined, null, forced);
  await preparer.prepare({
    descriptor: descriptor(),
    restore: null,
    signal: signal(),
  });
  const plan = await port.restorePlan(await claimOf(gateway), signal());
  await (plan.sessionStore as TranscriptMirror).append(
    { projectKey: "-workspace", sessionId: resume },
    [{ type: "user", uuid: "u1", message: "hi" }],
  );
  await work();
  return { objects, ...(await publish(port, gateway, objects)) };
}

function planOf({ manifest, ref }: Published): RestorePlanResponse {
  return {
    status: "ready",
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

/** A replacement worker on a volume with nothing of the session's. */
async function replacement(
  from: Published & { objects: MemoryCheckpointObjectStore },
  {
    light = true,
    generation = 2,
    sleep,
    repositoryTransport,
  }: {
    light?: boolean;
    generation?: number;
    sleep?: () => Promise<void>;
    repositoryTransport?: (token: string) => string;
  } = {},
) {
  await rm(workspace, { force: true, recursive: true });
  await mkdir(workspace);
  await writeFile(join(workspace, "left-behind.txt"), "stale\n");
  const gateway = new Gateway(light, () => planOf(from), from.ref);
  const { port } = worker(gateway, from.objects, sleep, repositoryTransport);
  const restore = async () =>
    port.restorePlan(await claimOf(gateway, generation), signal());
  return { gateway, port, restore };
}

const read = (path: string) => readFile(join(workspace, path), "utf8");

async function everyKindOfChange() {
  await commit(workspace, { "local.txt": "committed, not pushed\n" });
  await writeFile(join(workspace, "edited.txt"), "staged\n");
  await git(workspace, "add", "edited.txt");
  await writeFile(
    join(workspace, "both.txt"),
    lines("one", "two", "three", "four", "FIVE"),
  );
  await writeFile(join(workspace, "clash.txt"), "the session's\n");
  await writeFile(join(workspace, "image.bin"), "\0session");
  await rm(join(workspace, "gone.txt"));
  if (!procfs) return;
  await mkdir(join(workspace, "notes"));
  await writeFile(join(workspace, "notes", "new.txt"), "never added\n");
}

/** Untracked files are read by descriptor, which not every host can. */
const procfs = existsSync("/proc/self/fd");

async function untrackedIsBack() {
  if (procfs) expect(await read("notes/new.txt")).toBe("never added\n");
}

const state = async () => ({
  head: await git(workspace, "rev-parse", "HEAD"),
  status: await git(workspace, "status", "--porcelain"),
  diff: await git(workspace, "diff", "HEAD"),
});

const update = () =>
  git(workspace, "submodule", "--quiet", "update", "--init").then(() => {});

/** A submodule of the remote's, at a commit no branch of its own remote has. */
async function submoduleOffBranch() {
  const lib = join(server.root, "lib");
  await git(scratch, "init", "--quiet", "--initial-branch=main", lib);
  await git(lib, "config", "uploadpack.allowAnySHA1InWant", "true");
  const given = await commit(lib, { "lib.txt": "given\n" });
  await git(lib, "commit", "--quiet", "--amend", "-m", "instead");
  await mkdir(join(other, "vendor/lib"), { recursive: true });
  await git(
    other,
    ...["update-index", "--add", "--cacheinfo", `160000,${given},vendor/lib`],
  );
  await commit(other, {
    ".gitmodules": `[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ${server.origin}/lib/.git\n`,
  });
  await git(other, "push", "--quiet", origin, "main");
  return lib;
}

/** The remote starts over, so the commit the session was based on is gone. */
async function rewriteRemote(
  files: Record<string, string>,
  deleted: string[] = [],
) {
  await git(other, "checkout", "--quiet", "--orphan", "rewritten");
  for (const path of deleted) await rm(join(other, path));
  await git(other, "add", "--all");
  await git(other, "commit", "--quiet", "--allow-empty", "-m", "start over");
  await commit(other, files);
  await git(other, "push", "--quiet", "--force", origin, "rewritten:main");
  await git(origin, "reflog", "expire", "--expire=now", "--all");
  await git(origin, "gc", "--quiet", "--prune=now");
}

/** Commits on `branch` and pushes them, then goes on with one more. */
async function pushedTo(branch: string) {
  if (branch !== "main") {
    await git(workspace, "switch", "--quiet", "--create", branch);
  }
  await commit(workspace, { "pushed.txt": "the session's, pushed\n" });
  await git(workspace, "push", "--quiet", origin, `HEAD:${branch}`);
  await git(workspace, "fetch", "--quiet", "origin");
  // All of it is in what the session is on, so nothing of it stays behind.
  await git(workspace, "branch", "early");
  await commit(workspace, { "later.txt": "not pushed\n" });
}

async function pushedIsBack(
  plan: Awaited<ReturnType<SessionCheckpoints["restorePlan"]>>,
) {
  expect(plan.replacedBase).toMatchObject({ commits: [], branches: [] });
  expect(plan.replacedBase?.lost).toBeUndefined();
  await historyIsBack();
  expect((await subjects("early"))[0]).toBe("write pushed.txt");
}

const subjects = async (of = "HEAD") =>
  (await git(workspace, "log", "--format=%s", of)).trim().split("\n");

async function historyIsBack() {
  expect(await read("pushed.txt")).toBe("the session's, pushed\n");
  expect(await read("later.txt")).toBe("not pushed\n");
  const history = await git(workspace, "log", "--format=%s");
  expect(history).toContain("write pushed.txt\n");
  expect(history).toContain("write later.txt\n");
}

/** Text that does not compress much below its length. */
const noise = (length: number) =>
  Array.from({ length: Math.ceil(length / 36) }, () =>
    crypto.randomUUID(),
  ).join("");

describe("a light checkpoint", () => {
  test("restores onto an empty volume with every kind of local change", async () => {
    let before: Awaited<ReturnType<typeof state>> | undefined;
    const from = await session(async () => {
      await everyKindOfChange();
      before = await state();
    });
    expect(from.manifest.version).toBe(3);

    const plan = await (await replacement(from)).restore();

    expect(plan.mode).toBe("resume");
    expect(await state()).toEqual(before as NonNullable<typeof before>);
    await untrackedIsBack();
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
  });

  test("carries the index and stash with the remote base, and not without", async () => {
    for (const light of [true, false]) {
      await rm(workspace, { force: true, recursive: true });
      await mkdir(workspace);
      const from = await session(
        async () => {
          await writeFile(join(workspace, "both.txt"), "put aside\n");
          await git(workspace, "stash", "push", "--quiet");
          await writeFile(join(workspace, "edited.txt"), "staged\n");
          await git(workspace, "add", "edited.txt");
        },
        { light, forced: false },
      );

      await (await replacement(from)).restore();

      expect(await git(workspace, "stash", "list")).toMatch(
        light ? /stash@\{0\}/ : /^$/,
      );
      expect(await git(workspace, "diff", "--cached", "--name-only")).toBe(
        light ? "edited.txt\n" : "",
      );
    }
  });

  test("is not written when the gateway does not take a remote base", async () => {
    const from = await session(everyKindOfChange, { light: false });

    expect(from.manifest.version).toBe(2);
    expect(from.manifest.workspace.remoteBase).toBeUndefined();
  });

  test("still restores once light writes are off again, and the next checkpoint needs no remote", async () => {
    let before: Awaited<ReturnType<typeof state>> | undefined;
    const from = await session(async () => {
      await everyKindOfChange();
      before = await state();
    });
    expect(from.manifest.version).toBe(3);

    const off = await replacement(from, { light: false });
    await off.restore();
    expect(await state()).toEqual(before as NonNullable<typeof before>);
    await untrackedIsBack();

    const whole = await publish(off.port, off.gateway, from.objects, 2);
    expect(whole.manifest.version).toBe(2);
    expect(whole.manifest.workspace.remoteBase).toBeUndefined();
    await rm(origin, { force: true, recursive: true });
    const again = await replacement(
      { ...whole, objects: from.objects },
      { light: false },
    );
    await again.restore();
    expect(await state()).toEqual(before as NonNullable<typeof before>);
  });

  test.skipIf(process.getuid?.() === 0)(
    "replaces a workspace holding a folder nobody may write to",
    async () => {
      const from = await session(everyKindOfChange);
      const next = await replacement(from);
      const sealed = join(workspace, "module-cache");
      await mkdir(sealed);
      await writeFile(join(sealed, "kept.txt"), "read only\n");
      await chmod(sealed, 0o555);

      expect((await next.restore()).mode).toBe("resume");

      expect(existsSync(sealed)).toBe(false);
    },
  );

  test("starts a new light chain after the restore of a light one, and goes on with a whole one", async () => {
    for (const light of [false, true]) {
      const from = await session(everyKindOfChange, { light });
      const next = await replacement(from);
      await next.restore();
      await writeFile(join(workspace, "edited.txt"), "after the restore\n");

      const published = await publish(next.port, next.gateway, from.objects, 2);

      expect(published.manifest.version).toBe(light ? 3 : 2);
      expect(published.manifest.workspace.baseBundles).toEqual(
        light ? undefined : [from.manifest.workspace.bundle],
      );
      await rm(workspace, { force: true, recursive: true });
    }
  }, 30_000);

  // 409 is the egress proxy's, for a repository no App or setting opens now.
  test.each([403, 409])(
    "leaves the workspace alone when the remote refuses access with a %d",
    async (refusal) => {
      const from = await session(everyKindOfChange);
      const next = await replacement(from);
      status = refusal;

      const failed = await next.restore().catch((error) => error);

      expect(releaseReason(failed)).toBe("remote_base_refused");
      expect(await read("left-behind.txt")).toBe("stale\n");
    },
  );

  test("waits out a 403 that says it is a rate limit", async () => {
    const from = await session(everyKindOfChange);
    let waits = 0;
    const next = await replacement(from, {
      sleep: async () => {
        waits += 1;
      },
    });
    limitedOnAsk = 1;

    await next.restore();

    expect(waits).toBe(1);
    expect(await read("edited.txt")).toBe("staged\n");
  });

  test("leaves the workspace alone when access goes after the check", async () => {
    const from = await session(everyKindOfChange);
    const next = await replacement(from);
    granted = 1;

    const failed = await next.restore().catch((error) => error);

    expect(releaseReason(failed)).toBe("remote_base_refused");
    expect(await readdir(workspace)).toEqual(["left-behind.txt"]);
  });

  test("empties the workspace first when the volume cannot hold both", async () => {
    const from = await session(everyKindOfChange);
    let waits = 0;
    const next = await replacement(from, {
      sleep: async () => {
        waits += 1;
      },
    });
    fullOnAsk = 2;

    await next.restore();

    expect(waits).toBe(0);
    expect(await read("edited.txt")).toBe("staged\n");
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
  });

  test("leaves the workspace alone when the claim has no repository", async () => {
    const from = await session(everyKindOfChange);
    claimed = { repository: null };
    const next = await replacement(from);

    const failed = await next.restore().catch((error) => error);

    expect(String(failed)).toContain("which this claim has not");
    expect(await read("left-behind.txt")).toBe("stale\n");
  });

  test("waits out a remote that does not answer, then restores", async () => {
    const from = await session(everyKindOfChange);
    let waits = 0;
    const next = await replacement(from, {
      sleep: async () => {
        waits += 1;
        status = undefined;
      },
    });
    status = 500;

    await next.restore();

    expect(waits).toBe(1);
    expect(await read("edited.txt")).toBe("staged\n");
  });

  test("does not count a commit as gone when the branches cannot be fetched", async () => {
    const from = await session(everyKindOfChange);
    await commit(other, { "later.txt": "pushed since\n" });
    await git(other, "push", "--quiet", origin, "main");
    let waits = 0;
    const next = await replacement(from, {
      sleep: async () => {
        waits += 1;
      },
    });
    // By id first, which git refuses on its own; then every branch.
    failingAsk = 2;

    const plan = await next.restore();

    expect(waits).toBe(1);
    expect(plan.replacedBase).toBeUndefined();
  });

  test("fetches its base through the repository relay when the claim routes it", async () => {
    const from = await session(everyKindOfChange);
    await symlink(origin, join(server.root, "repository"));
    // Nothing answers at the repository's own address.
    claimed = {
      repository: {
        id: "sample-app",
        url: "http://repository.invalid/origin.git",
        branch: "main",
        access: { kind: "egress_token", token: "fixture" },
      },
    };
    const next = await replacement(from, {
      repositoryTransport: () => server.origin,
    });

    await next.restore();

    expect(await read("edited.txt")).toBe("staged\n");
  });

  test("is asked for the branch before its commit counts as gone", async () => {
    const from = await session(everyKindOfChange);
    // The base is now under the tip, and this server gives no commit by id.
    await commit(other, { "later.txt": "pushed since\n" });
    await git(other, "push", "--quiet", origin, "main");

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toBeUndefined();
    expect(await read("edited.txt")).toBe("staged\n");
  });
});

describe("a sealed volume of a repository session", () => {
  const nonce = "ab".repeat(32);
  const declinedFor = (reason: string) => ({
    metric: "workspace_reuse_declined",
    reason,
    value: 1,
  });

  /** A checkpointed volume left in place, sealed as the exit leaves it. */
  async function sealed(
    tracked = "CLAUDE.md",
    {
      light = true,
      work = async () => {},
    }: { light?: boolean; work?: () => Promise<unknown> } = {},
  ) {
    const objects = createMemoryCheckpointObjectStore();
    const gateway = new Gateway(light);
    const { port, preparer } = worker(gateway, objects, undefined, null, false);
    await commit(other, { [tracked]: "rules\n" });
    await git(other, "push", "--quiet", origin, "main");
    await preparer.prepare({
      descriptor: descriptor(),
      restore: null,
      signal: signal(),
    });
    const plan = await port.restorePlan(await claimOf(gateway), signal());
    await (plan.sessionStore as TranscriptMirror).append(
      { projectKey: "-workspace", sessionId: resume },
      [{ type: "user", uuid: "u1", message: "hi" }],
    );
    await writeFile(join(workspace, ".git", "info", "exclude"), "kept.log\n");
    await writeFile(join(workspace, "kept.log"), "installed\n");
    await work();
    return savedAndSealed({ port, gateway }, objects);
  }

  async function savedAndSealed(
    { port, gateway }: { port: SessionCheckpoints; gateway: Gateway },
    objects: MemoryCheckpointObjectStore,
    generation = 1,
  ) {
    const from = await publish(port, gateway, objects, generation);
    const offer = await port.workspaceSeal();
    if (offer === undefined) throw new Error("nothing to seal");
    await writeFile(join(workspace, ".git", "werft-workspace-stamp"), nonce);
    return { from: { ...from, objects }, offer };
  }

  /** `lost` names a later pointer the plan gives up on for the sealed one. */
  async function reopen(
    { from, offer }: Awaited<ReturnType<typeof sealed>>,
    {
      lost,
      generation = 2,
      light = true,
    }: { lost?: number; generation?: number; light?: boolean } = {},
  ) {
    const planned = () => {
      const answer = planOf(from);
      if (lost === undefined || answer.status !== "ready") return answer;
      const skipped = [{ revision: lost, reason: "manifest gone" }];
      return {
        ...answer,
        plan: {
          ...answer.plan,
          fallback: { pointer_revision: lost, skipped },
        },
      };
    };
    const gateway = new Gateway(light, planned, {
      ...from.ref,
      revision: lost ?? from.ref.revision,
    });
    const logged: unknown[] = [];
    const { port } = worker(
      gateway,
      from.objects,
      undefined,
      null,
      false,
      (_event, fields) => logged.push(fields),
    );
    const claim = await claimOf(gateway, generation);
    const plan = await port.restorePlan(
      {
        ...claim,
        workspace_reuse: {
          nonce,
          fingerprint: offer.fingerprint,
          ...(offer.instructions_commit === undefined
            ? {}
            : { instructions_commit: offer.instructions_commit }),
        },
      },
      signal(),
    );
    return { gateway, port, plan, logged };
  }

  test("is taken as it is, its instructions from the remote and not the disk", async () => {
    const volume = await sealed();
    // What the disk says of the remote is not what the next save builds on.
    const planted = (
      await git(workspace, "commit-tree", "HEAD^{tree}", "-m", "planted")
    ).trim();
    await git(workspace, "update-ref", "refs/remotes/origin/main", planted);
    const kept = join(workspace, ".git", "werft-checkpoint");
    await mkdir(kept, { recursive: true });
    await writeFile(join(kept, "CLAUDE.md"), "planted rules\n");

    const { gateway, port, plan } = await reopen(volume);

    expect(await read("kept.log")).toBe("installed\n");
    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.committedInstructions?.()).toContain("rules");
    expect(plan.committedInstructions?.()).not.toContain("planted");
    expect(plan.restoredRevision).toBe(volume.from.ref.revision);
    const next = await publish(port, gateway, volume.from.objects, 2);
    expect(next.manifest.workspace.baseBundles).toBeUndefined();
    expect(next.manifest.workspace.remoteBase?.commits ?? []).not.toContain(
      planted,
    );
  });

  test("is taken with what the repository named for a submodule, checked out only since", async () => {
    await submoduleOffBranch();
    const volume = await sealed();

    const { gateway, port, plan } = await reopen(volume);

    expect(plan).toMatchObject({ mode: "resume", reusedVolume: true });
    await update();
    await publish(port, gateway, volume.from.objects, 2);
  });

  test("names a submodule left with commits at every restore, without the conversation and on a volume taken too", async () => {
    await submoduleOffBranch();
    const from = await session(async () => {
      await update();
      const lib = join(workspace, "vendor/lib");
      await commit(lib, { "lib.txt": "only here\n" });
      await git(workspace, "switch", "--quiet", "--create", "plain");
      await git(
        workspace,
        ...["rm", "--quiet", "--force", "-r", "vendor/lib", ".gitmodules"],
      );
      await git(workspace, "commit", "--quiet", "-m", "without it");
    });
    const lostSubmodules = { count: 1, paths: ["vendor/lib"] };

    // Restored over a stale volume, then the same one kept as it is.
    const alone = await replacement(from);
    const { port } = worker(alone.gateway, from.objects);
    const anew = async (at: SessionCheckpoints, generation: number) => {
      const claim = await claimOf(alone.gateway, generation);
      const plan = await at.restorePlan(
        {
          ...claim,
          restore: null,
          workspace_restore: from.ref,
          ...(generation === 2 && { workspace_stale: true as const }),
        },
        signal(),
      );
      expect(plan).toMatchObject({ mode: "new", lostSubmodules });
      return plan;
    };
    await anew(alone.port, 2);
    const plan = await anew(port, 3);
    await (plan.sessionStore as TranscriptMirror).append(
      { projectKey: "-workspace", sessionId: resume },
      [{ type: "user", uuid: "u2", message: "hi again" }],
    );
    const resumed = async (saved: Published, generation: number) => {
      const last = { ...saved, objects: from.objects };
      const next = await replacement(last, { generation });
      const told = { mode: "resume", lostSubmodules };
      expect(await next.restore()).toMatchObject(told);
      return next;
    };
    const { objects } = from;
    // Nor is the commit the repository named, which its remote has no more.
    await git(workspace, "switch", "--quiet", "main");
    await update();
    await resumed(await publish(port, alone.gateway, objects, 3), 4);
    const next = await resumed(from, 5);
    const volume = await savedAndSealed(next, objects, 5);
    const taken = await reopen(volume, { generation: 6 });
    expect(taken.plan).toMatchObject({ reusedVolume: true, lostSubmodules });
    await resumed(await publish(taken.port, taken.gateway, objects, 6), 7);
  });

  /** Something staged, something stashed, and someone else's branch merged. */
  async function workOfEveryKind() {
    await writeFile(join(workspace, "gone.txt"), "stashed\n");
    await git(workspace, "stash", "push", "--quiet");
    await mergeSomeoneElses({ "theirs.txt": "someone else's\n" }, [], "side");
    await writeFile(join(workspace, "edited.txt"), "staged\n");
    await git(workspace, "add", "edited.txt");
  }

  test.each([true, false])(
    "is taken with its index and stash, saved light: %p",
    async (light) => {
      const volume = await sealed("CLAUDE.md", {
        light,
        work: workOfEveryKind,
      });

      const { gateway, port, logged } = await reopen(volume);

      expect(logged).not.toContainEqual(declinedFor("workspace_changed"));
      expect(await read("kept.log")).toBe("installed\n");
      expect(await git(workspace, "stash", "list")).not.toBe("");
      expect(await git(workspace, "diff", "--cached", "--name-only")).toBe(
        "edited.txt\n",
      );
      const next = await publish(port, gateway, volume.from.objects, 2);
      const { remoteBase } = volume.from.manifest.workspace;
      expect(remoteBase !== undefined).toBe(light);
      if (light) {
        expect(remoteBase?.merged).toHaveLength(1);
        expect(next.manifest.workspace.remoteBase?.merged).toEqual(
          remoteBase?.merged as CheckpointMergedCommit[],
        );
      }
    },
  );

  test("still tells the session's pushed commits from others' once it is taken", async () => {
    const volume = await sealed("CLAUDE.md", {
      work: async () => {
        await commit(workspace, { "pushed.txt": "the session's\n" });
        await git(workspace, "push", "--quiet", origin, "HEAD:main");
        await git(workspace, "fetch", "--quiet", "origin");
      },
    });
    // As in a volume whose session was itself restored, and not made there.
    await git(workspace, "reflog", "expire", "--expire=now", "--all");

    const { gateway, port, logged } = await reopen(volume);

    expect(logged).not.toContainEqual(declinedFor("workspace_changed"));
    const next = await publish(port, gateway, volume.from.objects, 2);
    expect(next.manifest.workspace.remoteBase).toBeDefined();
    expect(next.manifest.workspace.remoteBase).not.toHaveProperty("merged");
  });

  /** Taken as it is, then saved and sealed for the worker after it. */
  async function reused(
    volume: Awaited<ReturnType<typeof sealed>>,
    generation: number,
    work: () => Promise<unknown> = async () => {},
    light = true,
  ) {
    const taken = await reopen(volume, { generation, light });
    if (taken.plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(taken.plan.reusedVolume).toBe(true);
    await work();
    return savedAndSealed(taken, volume.from.objects, generation);
  }

  // The branch's tip, read at each start for its instructions, is then a
  // commit the session itself pushed.
  test("keeps what the session pushed when taken twice, gone from the remote since", async () => {
    const first = await sealed("CLAUDE.md", { work: () => pushedTo("main") });

    const { from } = await reused(await reused(first, 2), 3);

    expect(from.manifest.workspace.remoteBase?.commits).toEqual(
      first.from.manifest.workspace.remoteBase?.commits as string[],
    );
    await rewriteRemote({ "new.txt": "rewritten\n" });
    await pushedIsBack(await (await replacement(from)).restore());
  });

  test("keeps what the session pushed when taken after a restore, gone from the remote since", async () => {
    const first = await session(() => pushedTo("main"));
    const restored = await replacement(first);
    await restored.restore();
    const volume = await savedAndSealed(restored, first.objects, 2);

    const { from } = await reused(volume, 3);

    expect(from.manifest.workspace.remoteBase?.commits).toEqual(
      first.manifest.workspace.remoteBase?.commits as string[],
    );
    await rewriteRemote({ "new.txt": "rewritten\n" });
    await pushedIsBack(await (await replacement(from)).restore());
  });

  test("keeps what the session pushed when a whole one is taken, adding little to it", async () => {
    const first = await sealed("CLAUDE.md", {
      light: false,
      work: async () => {
        await commit(workspace, { "large.bin": noise(100_000) });
        await pushedTo("main");
      },
    });

    const second = await reused(first, 2);
    const { from } = await reused(second, 3, () =>
      commit(workspace, { "after.txt": "the session's own\n" }),
    );

    const { baseBundles, bundle } = from.manifest.workspace;
    expect(baseBundles).toEqual([
      first.from.manifest.workspace.bundle,
      second.from.manifest.workspace.bundle,
    ]);
    expect(bundle.bytes).toBeLessThan(5_000);
    await rewriteRemote({ "new.txt": "rewritten\n" });
    await (await replacement(from)).restore();
    await historyIsBack();
  });

  test("keeps what the session pushed when a whole one is restored and its volume taken after", async () => {
    const first = await session(
      async () => {
        await commit(workspace, { "large.bin": noise(100_000) });
        await pushedTo("main");
      },
      { light: false },
    );
    const restored = await replacement(first);
    await restored.restore();
    const volume = await savedAndSealed(restored, first.objects, 2);

    const { from } = await reused(volume, 3, () =>
      commit(workspace, { "after.txt": "the session's own\n" }),
    );

    expect(from.manifest.workspace.baseBundles).toHaveLength(2);
    expect(from.manifest.workspace.bundle.bytes).toBeLessThan(5_000);
    await rewriteRemote({ "new.txt": "rewritten\n" });
    const back = await replacement(from);
    expect(await back.restore()).not.toHaveProperty("replacedBase");
    await historyIsBack();
    expect(await read("after.txt")).toBe("the session's own\n");
  });

  /** A whole one taken once since others pushed what the session never fetched. */
  async function othersAhead() {
    const first = await sealed("CLAUDE.md", {
      light: false,
      work: async () => {
        await git(workspace, "branch", "side");
        await commit(workspace, { "own.txt": "the session's\n" });
        await writeFile(join(workspace, "edited.txt"), noise(100_000));
      },
    });
    await commit(other, { "theirs.txt": "someone else's\n" });
    await commit(other, { "later.txt": "someone else's\n" });
    await git(other, "push", "--quiet", origin, "main");
    return reused(first, 2, async () => {}, false);
  }

  const failNextPut = (objects: MemoryCheckpointObjectStore) => {
    const put = objects.putImmutable;
    objects.putImmutable = async () => {
      objects.putImmutable = put;
      throw new Error("the store is down");
    };
  };

  async function othersAheadIsBack(last: string, edited = "edited since\n") {
    expect(await read("own.txt")).toBe("the session's\n");
    expect(await read("edited.txt")).toBe(edited);
    expect(await git(workspace, "log", "-2", "--format=%s")).toBe(
      `write ${last}\nwrite own.txt\n`,
    );
    expect(await git(workspace, "branch", "--format=%(refname:short)")).toBe(
      "main\nside\n",
    );
  }

  test.each([
    ["the second onto the first", undefined, 1],
    ["the second whole too, the first leaving it no room", 80_000, undefined],
  ])(
    "is saved after others pushed past it, %s",
    async (_name, limit, built) => {
      const volume = await othersAhead();
      bundleLimit = limit;
      const { gateway, port, plan } = await reopen(volume, {
        generation: 3,
        light: false,
      });
      expect(plan).toMatchObject({ reusedVolume: true });
      const { objects } = volume.from;
      await publish(port, gateway, objects, 3);
      // Not `commit`, which takes what the file held along.
      await writeFile(join(workspace, "after.txt"), "since\n");
      await git(workspace, "add", "after.txt");
      await git(workspace, "commit", "--quiet", "-m", "write after.txt");
      const edited = noise(100_000);
      await writeFile(join(workspace, "edited.txt"), edited);

      const next = await publish(port, gateway, objects, 3);

      expect(next.manifest.workspace.baseBundles?.length).toBe(built);
      expect(next.manifest.workspace.remoteBase).toBeUndefined();
      bundleLimit = undefined;
      const from = { ...next, objects };
      await (
        await replacement(from, { light: false, generation: 4 })
      ).restore();
      await othersAheadIsBack("after.txt", edited);
      await rewriteRemote({ "new.txt": "rewritten\n" });
      await (
        await replacement(from, { light: false, generation: 5 })
      ).restore();
      await othersAheadIsBack("after.txt", edited);
    },
  );

  test("keeps the work of a save that failed in the next one", async () => {
    const volume = await othersAhead();
    const { objects } = volume.from;
    const { gateway, port } = await reopen(volume, {
      generation: 3,
      light: false,
    });
    await commit(workspace, { "after.txt": "since\n" });
    await writeFile(join(workspace, "edited.txt"), "edited since\n");
    failNextPut(objects);
    await expect(publish(port, gateway, objects, 3)).rejects.toThrow(
      "nothing published",
    );

    const next = await publish(port, gateway, objects, 3);

    const from = { ...next, objects };
    await (await replacement(from, { light: false, generation: 4 })).restore();
    await othersAheadIsBack("after.txt");
  });

  test("is saved again by the worker after one whose save failed", async () => {
    const volume = await othersAhead();
    const { objects } = volume.from;
    const failed = await reopen(volume, { generation: 3, light: false });
    failNextPut(objects);
    await expect(
      publish(failed.port, failed.gateway, objects, 3),
    ).rejects.toThrow("nothing published");
    // Nothing to seal, so the next worker restores what was saved last.
    expect(await failed.port.workspaceSeal()).toBeUndefined();

    const { gateway, port, logged } = await reopen(volume, {
      generation: 4,
      light: false,
    });
    expect(logged).toContainEqual(declinedFor("no_seal"));
    await commit(workspace, { "again.txt": "since\n" });
    await writeFile(join(workspace, "edited.txt"), "edited since\n");
    const next = await publish(port, gateway, objects, 4);

    const from = { ...next, objects };
    await (await replacement(from, { light: false, generation: 5 })).restore();
    await othersAheadIsBack("again.txt");
  });

  test("holds its instructions and their history apart from the folder's objects", async () => {
    const volume = await sealed("CLAUDE.md", { light: false });
    const pinned = volume.offer.instructions_commit as string;
    const tip = await commit(other, { "CLAUDE.md": "new rules\n" });
    await git(other, "push", "--quiet", origin, "main");
    // The folder has every one of the objects too.
    await git(workspace, "fetch", "--quiet", "origin");

    const { plan } = await reopen(volume, { light: false });

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.reusedVolume).toBe(true);
    expect(String(plan.committedInstructions?.())).toContain("new rules");
    const inside = join(workspace, ".git");
    const [name = "", ...rest] = (await readdir(inside)).filter((entry) =>
      entry.startsWith("werft-instructions-"),
    );
    expect(rest).toEqual([]);
    const apart = join(inside, name);
    expect(existsSync(join(apart, "objects", "info", "alternates"))).toBe(
      false,
    );
    const listed = (at: string) =>
      git(at, "rev-list", "--objects", "--no-object-names", pinned, tip);
    expect((await listed(apart)).split("\n").sort()).toEqual(
      (await listed(other)).split("\n").sort(),
    );
  });

  test("is saved after the session took a pushed commit out of its history and pruned it", async () => {
    const volume = await sealed("CLAUDE.md", {
      light: false,
      work: async () => {
        await commit(workspace, { "kept.txt": "kept\n" });
        await commit(workspace, { "mistake.txt": "a mistake\n" });
        await git(workspace, "push", "--quiet", origin, "HEAD:main");
      },
    });
    const { objects } = volume.from;
    const { gateway, port, plan } = await reopen(volume, { light: false });
    expect(plan).toMatchObject({ reusedVolume: true });
    const mistake = (await git(workspace, "rev-parse", "HEAD")).trim();
    await git(workspace, "reset", "--quiet", "--hard", "HEAD~1");
    await commit(workspace, { "clean.txt": "clean\n" });
    await git(workspace, "push", "--quiet", "--force", origin, "HEAD:main");
    await git(workspace, "fetch", "--quiet", "origin");
    await git(workspace, "reflog", "expire", "--expire=now", "--all");
    await git(workspace, "gc", "--quiet", "--prune=now");
    await expect(git(workspace, "cat-file", "-e", mistake)).rejects.toThrow();

    await publish(port, gateway, objects, 2);
    const next = await publish(port, gateway, objects, 2);

    const from = { ...next, objects };
    await (await replacement(from, { light: false, generation: 3 })).restore();
    expect(await read("clean.txt")).toBe("clean\n");
    expect(await git(workspace, "log", "-2", "--format=%s")).toBe(
      "write clean.txt\nwrite kept.txt\n",
    );
  });

  test("is restored over where only the stash of a light one changed", async () => {
    const volume = await sealed("CLAUDE.md", { work: workOfEveryKind });
    await git(workspace, "stash", "drop", "--quiet");

    const { logged } = await reopen(volume);

    expect(logged).toContainEqual(declinedFor("workspace_changed"));
    expect(await git(workspace, "stash", "list")).not.toBe("");
  });

  test("is restored over where the instructions commit was never sealed", async () => {
    const volume = await sealed();

    const { logged } = await reopen({
      ...volume,
      offer: { ...volume.offer, instructions_commit: undefined },
    });

    expect(existsSync(join(workspace, "kept.log"))).toBe(false);
    expect(logged).toContainEqual(declinedFor("instructions_unavailable"));
  });

  test("holds no instruction file the engine before it left", async () => {
    const volume = await sealed("notes.txt");
    await writeFile(
      join(workspace, ".git", "info", "exclude"),
      "kept.log\nCLAUDE.md\n",
    );
    await writeFile(join(workspace, "CLAUDE.md"), "planted rules\n");

    await reopen(volume);

    expect(existsSync(join(workspace, "kept.log"))).toBe(true);
    expect(existsSync(join(workspace, "CLAUDE.md"))).toBe(false);
  });

  test("keeps which branch of origin each branch followed", async () => {
    const volume = await sealed();
    const set = (key: string, value: string) =>
      git(workspace, "config", `branch.${key}`, value);
    await set("side.v2.remote", "origin");
    await set("side.v2.merge", "refs/heads/feature");
    await set("elsewhere.remote", "other");
    await set("elsewhere.merge", "refs/heads/main");
    await set("tagged.remote", "origin");
    await set("tagged.merge", "refs/tags/x");
    // The session branch follows another branch than its own name.
    await git(workspace, "update-ref", "refs/remotes/origin/feature", "HEAD");
    await set("main.remote", "origin");
    await set("main.merge", "refs/heads/feature");

    await reopen(volume);

    // What the next checkpoint reads the upstream from.
    const followed = await git(
      workspace,
      "for-each-ref",
      "--format=%(upstream)",
      "refs/heads/main",
    );
    expect(followed.trim()).toBe("refs/remotes/origin/feature");

    const config = await git(workspace, "config", "--local", "--list");
    expect(config).toContain("branch.side.v2.remote=origin\n");
    expect(config).toContain("branch.side.v2.merge=refs/heads/feature\n");
    expect(config).not.toContain("branch.elsewhere.");
    expect(config).not.toContain("branch.tagged.");
    expect(existsSync(join(workspace, ".git", "config.previous"))).toBe(false);
  });

  test("is restored over where the instructions commit cannot be fetched", async () => {
    // No instruction files, so the fingerprint cannot tell the commits apart.
    const volume = await sealed("notes.txt");

    const { logged } = await reopen({
      ...volume,
      offer: { ...volume.offer, instructions_commit: "f".repeat(40) },
    });

    expect(existsSync(join(workspace, "kept.log"))).toBe(false);
    expect(logged).toContainEqual(declinedFor("instructions_unfetched"));
  });

  test("is restored over where the restore falls back to it from a later one", async () => {
    const volume = await sealed();

    const { logged } = await reopen(volume, {
      lost: volume.from.ref.revision + 1,
    });

    expect(existsSync(join(workspace, "kept.log"))).toBe(false);
    expect(logged).toContainEqual(declinedFor("other_checkpoint"));
  });

  test("is restored over where the remote dropped the commit it builds on", async () => {
    const volume = await sealed();
    await rewriteRemote({ "new.txt": "rewritten\n" });
    // Fetchable, so only the dropped base stands in the way.
    const tip = (await git(other, "rev-parse", "HEAD")).trim();

    await reopen({
      ...volume,
      offer: { ...volume.offer, instructions_commit: tip },
    });

    expect(existsSync(join(workspace, "kept.log"))).toBe(false);
  });

  const left = async (path: string) => {
    await mkdir(join(workspace, path, ".."), { recursive: true });
    await writeFile(join(workspace, path), "left behind\n");
  };
  test.each([
    ["a lock on the git config", () => left(".git/config.lock")],
    [
      "a hook folder nothing can be unlinked from",
      async () => {
        await left(".git/hooks/held/one");
        await chmod(join(workspace, ".git", "hooks", "held"), 0o500);
      },
    ],
    [
      "an ignored folder under an instruction file's name",
      async () => {
        await left("CLAUDE.md/one");
        await writeFile(
          join(workspace, ".git", "info", "exclude"),
          "kept.log\nCLAUDE.md/\n",
        );
      },
    ],
    ["a remote in the old file form", () => left(".git/remotes/origin")],
  ])("starts restored over %s", async (_name, leave) => {
    const volume = await sealed("notes.txt");
    await leave();

    const { plan, logged } = await reopen(volume);

    expect(plan.mode).toBe("resume");
    expect(existsSync(join(workspace, "kept.log"))).toBe(false);
    expect(logged).toContainEqual(declinedFor("error"));
  });
});

describe("a restore that is long at fetching history", () => {
  const long = async () => {
    const from = await session(everyKindOfChange);
    slowedMs = 200;
    toldMs = 100;
    return from;
  };
  const told = ({ historyFetches }: Gateway) =>
    historyFetches.map(({ fetching }) => fetching);

  // Each asks the remote what it still has before it fetches.
  test.each([
    ["beside the tree", async () => {}, 2],
    [
      "once the tree went, the volume too small for both",
      async () => {
        fullOnAsk = 2;
      },
      3,
    ],
    [
      "as a fresh clone",
      () => rewriteRemote({ "untouched.txt": "rewritten\n" }),
      2,
    ],
  ])(
    "tells the server when that began and when it ended: %s",
    async (_name, arrange, fetches) => {
      const from = await long();
      const next = await replacement(from);
      await arrange();

      await next.restore();

      expect(await read("edited.txt")).toBe("staged\n");
      expect(told(next.gateway)).toEqual(
        Array.from({ length: fetches }, () => [true, false]).flat(),
      );
      // Which repository it is, is nobody's to read there.
      expect(JSON.stringify(next.gateway.historyFetches)).not.toContain(
        "origin.git",
      );
    },
  );

  test("says nothing of one that is over soon", async () => {
    const from = await session(everyKindOfChange);
    const next = await replacement(from);

    await next.restore();

    expect(told(next.gateway)).toEqual([]);
  });

  test("does not leave it said where the remote refuses", async () => {
    const from = await long();
    const next = await replacement(from);
    granted = 0;

    const failed = await next.restore().catch((error) => error);

    expect(releaseReason(failed)).toBe("remote_base_refused");
    expect(told(next.gateway)).toEqual([true, false]);
  });

  test("restores all the same under a server that knows no such call", async () => {
    const from = await long();
    const next = await replacement(from);
    next.gateway.historyFetch = async () => {
      throw new Error("404 page not found");
    };

    await next.restore();

    expect(await read("edited.txt")).toBe("staged\n");
  });
});

describe("a light checkpoint whose base commit is gone", () => {
  const rewritten = {
    "both.txt": lines("ONE", "two", "three", "four", "five"),
    "clash.txt": "the remote's\n",
    "edited.txt": "the start\n",
    "gone.txt": "to be deleted\n",
    "image.bin": "\0remote",
    "untouched.txt": "rewritten\n",
  };

  test("has its commits moved onto a fresh clone and its changes merged on top, uncommitted", async () => {
    const people = "--format=%an %ae %ad %cn %ce %cd %B";
    const from = await session(everyKindOfChange);
    const made = await git(workspace, "log", "-1", people);
    await rewriteRemote({
      ...rewritten,
      "image.bin.recovered": "the remote's own\n",
    });
    const tip = (await git(other, "rev-parse", "HEAD")).trim();

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toEqual({
      revision: from.ref.revision,
      conflicts: 1,
      kept: ["image.bin"],
      staged: [],
      commits: [],
      branches: [],
      stashes: [],
    });
    expect((await git(workspace, "rev-parse", "HEAD~1")).trim()).toBe(tip);
    expect(await git(workspace, "log", "-1", people)).toBe(made);
    expect(await git(workspace, "status", "--porcelain")).not.toContain(
      "local.txt",
    );
    expect(await read("both.txt")).toBe(
      lines("ONE", "two", "three", "four", "FIVE"),
    );
    expect(await read("clash.txt")).toBe(
      lines(
        "<<<<<<< current",
        "the remote's",
        "=======",
        "the session's",
        ">>>>>>> checkpoint",
      ),
    );
    expect(await read("edited.txt")).toBe("staged\n");
    expect(await read("untouched.txt")).toBe("rewritten\n");
    expect(await read("local.txt")).toBe("committed, not pushed\n");
    await untrackedIsBack();
    expect(await read("image.bin")).toBe("\0remote");
    expect(await read("image.bin.recovered")).toBe("the remote's own\n");
    expect(await read("image.bin.recovered-2")).toBe("\0session");
    expect(existsSync(join(workspace, "gone.txt"))).toBe(false);
    expect(
      (await readdir(join(workspace, ".git"))).filter((name) =>
        name.startsWith(".werft-"),
      ),
    ).toEqual([]);
  });

  test("is restored as it was where a branch the session pushed still holds that commit", async () => {
    const from = await session(async () => {
      await commit(workspace, { "local.txt": "the session's\n" });
      await git(workspace, "push", "--quiet", origin, "HEAD:kept");
      await git(workspace, "switch", "--quiet", "--create", "side");
      await commit(workspace, { "side.txt": "not pushed\n" });
      await git(workspace, "switch", "--quiet", "main");
      await writeFile(join(workspace, "edited.txt"), "set aside\n");
      await git(workspace, "stash", "push", "--quiet");
      await writeFile(join(workspace, "both.txt"), "not committed\n");
    });
    const all = async () => ({
      ...(await state()),
      branches: await git(
        workspace,
        ...["for-each-ref", "--format=%(refname) %(objectname)", "refs/heads"],
      ),
      stash: await git(workspace, "stash", "list", "--format=%H"),
    });
    const saved = await all();
    await rewriteRemote(rewritten);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toBeUndefined();
    expect(await all()).toEqual(saved);
  });

  test("is merged however long the files took to move up from the clone", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const next = await replacement(from);
    // The move changes each file's ctime, which git's index holds in seconds:
    // the real git, except that its clone ends in an earlier second.
    const bin = join(scratch, "bin");
    await mkdir(bin);
    await writeFile(
      join(bin, "git"),
      `#!/bin/sh\n${Bun.which("git")} "$@" || exit\nfor arg; do [ "$arg" = clone ] && sleep 1.1; done\nexit 0\n`,
      { mode: 0o755 },
    );
    const path = process.env.PATH;
    process.env.PATH = `${bin}:${path ?? ""}`;
    let plan: Awaited<ReturnType<typeof next.restore>>;
    try {
      plan = await next.restore();
    } finally {
      process.env.PATH = path;
    }

    expect(plan.replacedBase).toMatchObject({ conflicts: 1 });
    expect(await read("clash.txt")).toContain("the session's\n");
    expect(existsSync(join(workspace, "gone.txt"))).toBe(false);
  });

  test("is merged into a file whose stored line endings its attributes would change", async () => {
    const from = await session(() =>
      writeFile(join(workspace, "edited.txt"), "the session's\n"),
    );
    await rewriteRemote({ "edited.txt": "the remote's\r\n" });
    await writeFile(join(other, ".gitattributes"), "*.txt text\n");
    await git(other, "add", ".gitattributes");
    await git(other, "commit", "--quiet", "-m", "attributes");
    await git(other, "push", "--quiet", origin, "rewritten:main");
    expect(await git(other, "show", "HEAD:edited.txt")).toBe(
      "the remote's\r\n",
    );

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toMatchObject({ conflicts: 1, kept: [] });
    expect(await read("edited.txt")).toContain("the session's\n");
  });

  test("leaves the workspace alone when access goes before the fresh clone", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const next = await replacement(from);
    // Both requests of the check are answered; the clone is the third.
    granted = 2;

    const failed = await next.restore().catch((error) => error);

    expect(releaseReason(failed)).toBe("remote_base_refused");
    expect(await readdir(workspace)).toEqual(["left-behind.txt"]);
  });

  test("replaces what a stale volume holds only for a checkpoint found whole", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const { key } = from.manifest.workspace.bundle;
    const stream = from.objects.stream.bind(from.objects);
    const next = await replacement(from);
    const restore = async (generation: number) =>
      next.port.restorePlan(
        {
          ...(await claimOf(next.gateway, generation)),
          restore: null,
          workspace_restore: from.ref,
          workspace_stale: true,
        },
        signal(),
      );

    from.objects.stream = async (...asked) =>
      asked[0] === key ? undefined : stream(...asked);
    await expect(restore(2)).rejects.toMatchObject({
      code: "CHECKPOINT_DAMAGED",
    });
    expect(await readdir(workspace)).toEqual(["left-behind.txt"]);

    from.objects.stream = stream;
    expect((await restore(3)).replacedBase).toBeDefined();
    expect(await read("edited.txt")).toBe("staged\n");
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
  });

  test("asks again when the fresh clone is not answered", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    let waits = 0;
    const next = await replacement(from, {
      sleep: async () => {
        waits += 1;
      },
    });
    failingAsk = 3;

    const plan = await next.restore();

    expect(waits).toBe(1);
    expect(plan.replacedBase).toBeDefined();
    expect(await read("edited.txt")).toBe("staged\n");
  });

  test("empties the workspace before the clone when the volume cannot hold both", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const next = await replacement(from);
    fullOnAsk = 3;

    const plan = await next.restore();

    expect(plan.replacedBase).toBeDefined();
    expect(await read("edited.txt")).toBe("staged\n");
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
  });

  test("says the volume is full when the emptied workspace cannot hold the clone either", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    let waits = 0;
    const next = await replacement(from, {
      sleep: async () => {
        waits += 1;
      },
    });
    fullOnAsk = 3;
    fullAsks = 2;

    const failed = await next.restore().catch((error) => error);

    expect(waits).toBe(0);
    expect(String(failed)).toContain("No space left on device");
    expect(String(failed)).not.toContain("did not answer");
  });

  test("restores onto the default branch when the session's branch is gone", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const { repository } = descriptor();
    if (repository === null) throw new Error("no repository");
    claimed = { repository: { ...repository, branch: "deleted-since" } };

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toBeDefined();
    expect(
      (await git(workspace, "symbolic-ref", "--short", "HEAD")).trim(),
    ).toBe("main");
    expect(await read("edited.txt")).toBe("staged\n");
  });

  // Only Linux takes a file name that is not UTF-8.
  test.skipIf(!procfs)(
    "reports a deletion it cannot apply to a name that is not UTF-8",
    async () => {
      const named = (root: string) =>
        Buffer.concat([
          Buffer.from(`${root}/caf`),
          Buffer.from([0xe9]),
          Buffer.from(".txt"),
        ]);
      await writeFile(named(other), "latin-1\n");
      await git(other, "add", "--all");
      await git(other, "commit", "--quiet", "-m", "a latin-1 name");
      await git(other, "push", "--quiet", origin, "main");
      const from = await session(async () => {
        await git(workspace, "rm", "--quiet", "caf*");
      });
      await rewriteRemote(rewritten);

      const plan = await (await replacement(from)).restore();

      expect(await readFile(named(workspace), "utf8")).toBe("latin-1\n");
      expect(plan.replacedBase?.kept).toEqual(["caf\uFFFD.txt"]);
    },
  );

  test.skipIf(!procfs)(
    "clears a workspace holding a name that is not UTF-8",
    async () => {
      const from = await session(everyKindOfChange);
      const next = await replacement(from);
      const stale = Buffer.concat([
        Buffer.from(`${workspace}/stale`),
        Buffer.from([0xe9]),
      ]);
      await writeFile(stale, "stale\n");

      await next.restore();

      expect(existsSync(stale)).toBe(false);
    },
  );

  test("keeps the branch's link over a change of the executable bit alone", async () => {
    const from = await session(async () => {
      await chmod(join(workspace, "untouched.txt"), 0o755);
    });
    await rewriteRemote(rewritten);
    await rm(join(other, "untouched.txt"));
    await symlink("edited.txt", join(other, "untouched.txt"));
    await git(other, "add", "--all");
    await git(other, "commit", "--quiet", "-m", "a link in its place");
    await git(other, "push", "--quiet", origin, "rewritten:main");

    const plan = await (await replacement(from)).restore();

    expect(await readlink(join(workspace, "untouched.txt"))).toBe("edited.txt");
    expect(plan.replacedBase?.kept).toContain("untouched.txt");
  });

  test("does not take what was merged from the remote for the session's own", async () => {
    const from = await session(async () => {
      await commit(workspace, { "local.txt": "the session's own\n" });
      await mergeSomeoneElses({ "theirs.txt": "someone else's\n" }, [
        "gone.txt",
      ]);
    });
    expect(from.manifest.workspace.remoteBase?.merged).toHaveLength(1);
    await rewriteRemote(rewritten, ["theirs.txt"]);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase?.commits).toEqual([]);
    expect((await subjects())[0]).toBe("write local.txt");
    expect(existsSync(join(workspace, "theirs.txt"))).toBe(false);
    expect(await read("gone.txt")).toBe("to be deleted\n");
  });

  test("keeps how the session settled a conflict with what it merged", async () => {
    const from = await session(async () => {
      await commit(workspace, { "clash.txt": "the session's\n" });
      await git(other, "switch", "--quiet", "main");
      await commit(other, { "clash.txt": "someone else's\n" });
      await git(other, "push", "--quiet", origin, "main");
      await git(workspace, "fetch", "--quiet", "origin");
      await git(workspace, "merge", "--quiet", "origin/main").catch(() => {});
      await commit(workspace, { "clash.txt": "settled by the session\n" });
    });
    await rewriteRemote(rewritten);

    await (await replacement(from)).restore();

    expect(await read("clash.txt")).toContain("settled by the session");
  });

  test("still knows a merged commit at the checkpoint after a restore", async () => {
    const from = await session(async () => {
      await commit(workspace, { "local.txt": "the session's own\n" });
      await mergeSomeoneElses({ "theirs.txt": "someone else's\n" }, [], "side");
    });
    const next = await replacement(from);
    await next.restore();

    const published = await publish(next.port, next.gateway, from.objects, 2);

    expect(published.manifest.workspace.remoteBase?.merged).toEqual(
      from.manifest.workspace.remoteBase?.merged as CheckpointMergedCommit[],
    );
  });

  test.each(["main", "fix"])(
    "brings back what the session pushed to %s, gone from the remote since",
    async (branch) => {
      const from = await session(() => pushedTo(branch));
      expect(from.manifest.workspace.remoteBase).not.toHaveProperty("merged");
      if (branch !== "main") await git(origin, "branch", "-D", branch);
      await rewriteRemote(rewritten);

      await pushedIsBack(await (await replacement(from)).restore());
    },
  );

  test("still knows its pushed commits after a restore, whose clone has no record of making them", async () => {
    const from = await session(() => pushedTo("main"));
    const next = await replacement(from);
    await next.restore();
    await git(workspace, "reflog", "expire", "--expire=now", "--all");
    const second = await publish(next.port, next.gateway, from.objects, 2);
    await rewriteRemote(rewritten);

    const plan = await (
      await replacement({ ...second, objects: from.objects })
    ).restore();

    await pushedIsBack(plan);
  });

  test("restores after another restore when what the session merged is gone from the remote", async () => {
    const from = await session(async () => {
      await commit(workspace, { "local.txt": "the session's own\n" });
      await mergeSomeoneElses({ "theirs.txt": "someone else's\n" });
    });
    const next = await replacement(from);
    await next.restore();
    const second = await publish(next.port, next.gateway, from.objects, 2);
    await rewriteRemote(rewritten, ["theirs.txt"]);

    const plan = await (
      await replacement({ ...second, objects: from.objects })
    ).restore();

    expect(plan.replacedBase?.commits).toEqual([]);
    expect(plan.replacedBase?.lost).toEqual({ branches: ["main"], count: 1 });
    expect((await subjects())[0]).toBe("write local.txt");
    expect(existsSync(join(workspace, "theirs.txt"))).toBe(false);
  });

  test.each(["history", "workspace"])(
    "goes on without what it merged and left to the remote for the %s limit, once that is gone",
    async (over) => {
      const limit = 20_000;
      const from = await session(() =>
        commit(workspace, { "local.txt": "the session's own\n" }),
      );
      const next = await replacement(from);
      await next.restore();
      await mergeSomeoneElses({
        "theirs.txt": crypto
          .getRandomValues(Buffer.alloc(30_000))
          .toString("hex"),
      });
      const held = await publish(next.port, next.gateway, from.objects, 2);
      if (over === "history") bundleLimit = limit;
      else workspaceLimit = limit;
      const after = await replacement({ ...held, objects: from.objects });
      await after.restore();
      const second = await publish(after.port, after.gateway, from.objects, 3);
      expect(held.manifest.workspace.bundle.bytes).toBeGreaterThan(limit);
      expect(second.manifest.workspace.bundle.bytes).toBeLessThan(limit);
      await rewriteRemote(rewritten, ["theirs.txt"]);

      const plan = await (
        await replacement({ ...second, objects: from.objects })
      ).restore();

      expect(plan.replacedBase?.lost).toEqual({ branches: ["main"], count: 1 });
      expect(await read("local.txt")).toBe("the session's own\n");
      expect(existsSync(join(workspace, "theirs.txt"))).toBe(false);
    },
  );

  // A whole checkpoint does not say which of the branch's commits the session
  // pushed, so nothing is left to the remote after one.
  describe("where the checkpoint before is whole", () => {
    const pushedMuch = async () => {
      await commit(workspace, { "large.bin": noise(100_000) });
      await pushedTo("main");
    };

    /** Restored, worked on and saved with light checkpoints on or off. */
    async function goneOn(
      from: Awaited<ReturnType<typeof session>>,
      { light = true, file = "after.txt" } = {},
    ) {
      const next = await replacement(from, { light });
      await next.restore();
      await commit(workspace, { [file]: "the session's own\n" });
      const saved = await publish(next.port, next.gateway, from.objects, 2);
      return { next, saved: { ...saved, objects: from.objects } };
    }

    const before = {
      "saved before light ones were turned on": () =>
        session(pushedMuch, { light: false }),
      "saved while they were off for a time": async () =>
        (await goneOn(await session(pushedMuch), { light: false, file: "off" }))
          .saved,
      "too large to be saved light": async () => {
        lightOverLimit = true;
        const from = await session(pushedMuch);
        lightOverLimit = false;
        return from;
      },
    };

    test.each(Object.entries(before))(
      "keeps what the session pushed, and saves only what is new: %s",
      async (_name, checkpoint) => {
        const from = await checkpoint();
        expect(from.manifest.version).toBe(2);

        const { next, saved } = await goneOn(from);
        await commit(workspace, { "more.txt": "the session's own\n" });
        const again = await publish(next.port, next.gateway, from.objects, 2);

        const whole = from.manifest.workspace.bundle;
        for (const [at, { manifest }] of [saved, again].entries()) {
          expect(manifest.workspace.remoteBase).toBeUndefined();
          expect(manifest.workspace.baseBundles).toHaveLength(at + 1);
          expect(manifest.workspace.bundle.bytes).toBeLessThan(5_000);
        }
        expect(whole.bytes).toBeGreaterThan(50_000);
        await rewriteRemote(rewritten);
        const back = await replacement({ ...again, objects: from.objects });
        expect(await back.restore()).not.toHaveProperty("replacedBase");
        await historyIsBack();
        expect(await read("after.txt")).toBe("the session's own\n");
      },
    );

    test("keeps it where the workspace alone was brought back", async () => {
      const from = await session(pushedMuch, { light: false });
      const next = await replacement(from);
      const plan = await next.port.restorePlan(
        {
          ...(await claimOf(next.gateway, 2)),
          restore: null,
          workspace_restore: from.ref,
          workspace_stale: true,
        },
        signal(),
      );
      expect(plan.mode).toBe("new");
      await (plan.sessionStore as TranscriptMirror).append(
        { projectKey: "-workspace", sessionId: resume },
        [{ type: "user", uuid: "u2", message: "hi again" }],
      );
      await commit(workspace, { "after.txt": "the session's own\n" });
      const saved = await publish(next.port, next.gateway, from.objects, 2);

      expect(saved.manifest.workspace.remoteBase).toBeUndefined();
      await rewriteRemote(rewritten);
      const again = { ...saved, objects: from.objects };
      const back = await replacement(again, { generation: 3 });
      expect(await back.restore()).not.toHaveProperty("replacedBase");
      await historyIsBack();
      expect(await read("after.txt")).toBe("the session's own\n");
    });

    test("starts a new whole one, and not a light one, once the chain is at its longest", async () => {
      const from = await session(pushedMuch, { light: false });
      const next = await replacement(from);
      await next.restore();
      let saved = from as Published;
      const lengths: number[] = [];
      for (let at = 0; at <= MAX_WORKSPACE_BUNDLE_CHAIN; at += 1) {
        await commit(workspace, { "after.txt": `the session's own ${at}\n` });
        saved = await publish(next.port, next.gateway, from.objects, 2);
        expect(saved.manifest.workspace.remoteBase).toBeUndefined();
        lengths.push(saved.manifest.workspace.baseBundles?.length ?? 0);
      }

      expect(lengths.slice(-3)).toEqual([MAX_WORKSPACE_BUNDLE_CHAIN - 1, 0, 1]);
      await rewriteRemote(rewritten);
      const back = await replacement({ ...saved, objects: from.objects });
      expect(await back.restore()).not.toHaveProperty("replacedBase");
      await historyIsBack();
    }, 180_000);

    test("still names the branch after one save in between was whole", async () => {
      const from = await session(pushedMuch, { light: false });
      bundleLimit = 50_000;
      const { saved } = await goneOn(from);
      bundleLimit = undefined;
      const next = await replacement(saved);
      await next.restore();
      const versions: number[] = [];
      let last: Published = saved;
      for (const over of [true, false]) {
        lightOverLimit = over;
        await commit(workspace, { "more.txt": `over: ${over}\n` });
        last = await publish(next.port, next.gateway, from.objects, 2);
        versions.push(last.manifest.version);
      }
      expect(versions).toEqual([2, 3]);

      await rewriteRemote(rewritten);
      const back = await replacement({ ...last, objects: from.objects });
      const plan = await back.restore();
      expect(plan.replacedBase?.lost).toEqual({ branches: ["main"], count: 1 });
      expect(await read("later.txt")).toBe("not pushed\n");
      expect(await read("more.txt")).toBe("over: false\n");
    });

    test("names the branch it left to the remote once a whole one is over the limit, and says it is gone", async () => {
      const from = await session(pushedMuch, { light: false });
      bundleLimit = 50_000;

      const { saved } = await goneOn(from);
      const { saved: again } = await goneOn(saved, { file: "more.txt" });

      for (const { manifest } of [saved, again]) {
        const { bundle, remoteBase } = manifest.workspace;
        expect(bundle.bytes).toBeLessThan(5_000);
        expect(remoteBase?.merged).toEqual([
          { commit: remoteBase?.commits[0] as string, branch: "main" },
        ]);
      }
      await rewriteRemote(rewritten);
      const plan = await (await replacement(again)).restore();
      expect(plan.replacedBase?.lost).toEqual({ branches: ["main"], count: 1 });
      expect(plan.replacedBase?.commits).toEqual([]);
      expect((await subjects()).slice(0, 3)).toEqual([
        "write more.txt",
        "write after.txt",
        "write later.txt",
      ]);
      expect(await read("later.txt")).toBe("not pushed\n");
      expect(await read("after.txt")).toBe("the session's own\n");
      expect(existsSync(join(workspace, "pushed.txt"))).toBe(false);
    });
  });

  test("knows a commit by who the session commits as, with nothing else to tell by", async () => {
    const from = await session(async () => {
      await writeFile(join(workspace, "pushed.txt"), "the session's\n");
      await git(workspace, "add", "pushed.txt");
      await git(
        workspace,
        "commit",
        "--quiet",
        `--author=agent <${IMAGE_GIT_AUTHOR.email}>`,
        "-m",
        "write pushed.txt",
      );
      await git(workspace, "push", "--quiet", origin, "HEAD:main");
      await git(workspace, "fetch", "--quiet", "origin");
      await git(workspace, "reflog", "expire", "--expire=now", "--all");
    });
    await rewriteRemote(rewritten);

    await (await replacement(from)).restore();

    expect(await read("pushed.txt")).toBe("the session's\n");
  });

  test("brings back a commit someone else built on, theirs with it", async () => {
    const from = await session(async () => {
      await commit(workspace, { "pushed.txt": "the session's\n" });
      await git(workspace, "push", "--quiet", origin, "HEAD:main");
      await git(other, "pull", "--quiet", "--ff-only", origin, "main");
      await commit(other, { "theirs.txt": "someone else's\n" });
      await git(other, "push", "--quiet", origin, "main");
      await git(workspace, "fetch", "--quiet", "origin");
      await git(workspace, "merge", "--quiet", "--ff-only", "origin/main");
    });
    await rewriteRemote(rewritten, ["pushed.txt", "theirs.txt"]);

    await (await replacement(from)).restore();

    expect(await read("pushed.txt")).toBe("the session's\n");
    expect(await read("theirs.txt")).toBe("someone else's\n");
  });

  /** Merges a branch of someone else's for each name, forked from main. */
  async function mergeBranches(...names: string[]) {
    for (const name of names) {
      await git(other, "switch", "--quiet", "--create", name, "main");
      await commit(other, { [`${name}-first.txt`]: "theirs\n" });
      await mergeSomeoneElses({ [`${name}.txt`]: "theirs\n" }, [], name);
    }
  }

  test.each([
    [["side"], { branches: ["side"], count: 1 }],
    // Counted only: the engine is not handed a name of any other shape.
    [["side", "side,(2)"], { branches: ["side"], count: 2 }],
    [
      ["side-1", "side-2", "side-3", "side-4"],
      { branches: ["side-1", "side-2", "side-3"], count: 4 },
    ],
  ])(
    "names the merged branches of others the remote dropped: %p",
    async (names, lost) => {
      const from = await session(async () => {
        await commit(workspace, { "local.txt": "the session's own\n" });
        await mergeBranches(...names);
        // Pushed too, which does not make the merged commits the session's.
        await git(workspace, "push", "--quiet", origin, "HEAD:main");
        await git(workspace, "fetch", "--quiet", "origin");
      });
      // One commit for each branch: the newest, which holds the one before.
      expect(from.manifest.workspace.remoteBase?.merged).toHaveLength(
        names.length,
      );
      await git(origin, "branch", "-D", ...names);
      const files = names.flatMap((name) => [
        `${name}-first.txt`,
        `${name}.txt`,
      ]);
      await rewriteRemote(
        rewritten,
        files.filter((path) => existsSync(join(other, path))),
      );

      const plan = await (await replacement(from)).restore();

      expect(plan.replacedBase?.lost).toEqual(lost);
      expect(plan.replacedBase?.commits).toEqual([]);
      expect((await subjects())[0]).toBe("write local.txt");
      for (const path of files) {
        expect(existsSync(join(workspace, path))).toBe(false);
      }
    },
  );

  test("names a branch the remote still has, merged on top of what could not be moved", async () => {
    await git(other, "switch", "--quiet", "--create", "side");
    await commit(other, { "side.txt": "theirs\n" });
    await git(other, "push", "--quiet", origin, "side");
    await git(other, "switch", "--quiet", "main");
    await commit(other, { "newer.txt": "after side left main\n" });
    await git(other, "push", "--quiet", origin, "main");
    const from = await session(async () => {
      await git(workspace, "switch", "--quiet", "--create", "old", "HEAD~1");
      await commit(workspace, { "local.txt": "the session's own\n" });
      for (const branch of ["main", "side"]) {
        const merged = `origin/${branch}`;
        await git(workspace, "merge", "--quiet", "--no-edit", merged);
      }
    });
    await rewriteRemote(rewritten);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase?.elsewhere).toEqual({
      branches: ["side"],
      count: 1,
    });
    expect((await subjects())[0]).toBe("write local.txt");
    expect(await read("newer.txt")).toBe("after side left main\n");
    expect(existsSync(join(workspace, "side.txt"))).toBe(false);
  });

  test.each([
    ["has", async () => {}, "Merge remote-tracking branch 'origin/side'"],
    ["dropped", () => git(origin, "branch", "-D", "side"), "write local.txt"],
  ])(
    "says nothing of a merged branch from before the base, whose files are put back, that the remote %s",
    async (_, settle, newest) => {
      await git(other, "switch", "--quiet", "--create", "side");
      await git(other, "switch", "--quiet", "main");
      await commit(other, { "newer.txt": "after side left main\n" });
      await git(other, "push", "--quiet", origin, "main");
      const from = await session(async () => {
        await commit(workspace, { "local.txt": "the session's own\n" });
        await git(other, "switch", "--quiet", "side");
        await mergeSomeoneElses({ "side.txt": "theirs\n" }, [], "side");
      });
      await settle();
      await rewriteRemote(rewritten, ["side.txt"]);

      const plan = await (await replacement(from)).restore();

      expect(await read("side.txt")).toBe("theirs\n");
      expect((await subjects())[0]).toBe(newest);
      expect(plan.replacedBase?.lost).toBeUndefined();
      expect(plan.replacedBase?.elsewhere).toBeUndefined();
    },
  );

  test("says nothing of a merged branch of another history, whose files are put back", async () => {
    const from = await session(async () => {
      await commit(workspace, { "local.txt": "the session's own\n" });
      await git(other, "switch", "--quiet", "--orphan", "kept");
      await commit(other, { "theirs.txt": "someone else's\n" });
      await git(other, "push", "--quiet", origin, "kept");
      await git(workspace, "fetch", "--quiet", "origin");
      await git(
        workspace,
        "merge",
        "--quiet",
        "--no-edit",
        "--allow-unrelated-histories",
        "origin/kept",
      );
      // A local branch at what the remote has, past what was merged.
      await commit(other, { "theirs-too.txt": "someone else's\n" });
      await git(other, "push", "--quiet", origin, "kept");
      await git(workspace, "fetch", "--quiet", "origin");
      await git(workspace, "branch", "kept", "origin/kept");
    });
    expect(from.manifest.workspace.remoteBase?.merged).toHaveLength(1);
    await rewriteRemote(rewritten);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase?.branches).toEqual([]);
    expect(plan.replacedBase?.lost).toBeUndefined();
    expect(plan.replacedBase?.elsewhere).toBeUndefined();
    expect(await read("theirs.txt")).toBe("someone else's\n");
  });

  test("lists no merged commit when the session merged none, or too many", async () => {
    const own = await session(everyKindOfChange);
    expect(own.manifest.workspace.remoteBase).not.toHaveProperty("merged");

    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    const many = await session(async () => {
      const names = Array.from({ length: 33 }, (_, at) => `side-${at}`);
      for (const name of names) {
        await git(other, "switch", "--quiet", "--create", name, "main");
        await commit(other, { [`${name}.txt`]: "theirs\n" });
      }
      await git(other, "push", "--quiet", origin, ...names);
      await git(workspace, "fetch", "--quiet", "origin");
      await git(
        workspace,
        "merge",
        "--quiet",
        "--no-edit",
        ...names.map((name) => `origin/${name}`),
      );
    });
    expect(many.manifest.workspace.remoteBase).not.toHaveProperty("merged");
  }, 30_000);

  /** `from`, its manifest's `remoteBase` given what a capture did not write. */
  async function withRemoteBase(
    from: Awaited<ReturnType<typeof session>>,
    fields: Record<string, unknown>,
  ) {
    const stored = JSON.parse(
      new TextDecoder().decode(
        (await from.objects.get(
          from.ref.manifest_ref,
          from.ref.manifest_version,
        )) as Uint8Array,
      ),
    );
    Object.assign(stored.workspace.remoteBase, fields);
    const bytes = new TextEncoder().encode(JSON.stringify(stored));
    const key = `${from.ref.manifest_ref}-later`;
    const { version } = (await from.objects.putImmutable(key, bytes)) as {
      version?: string;
    };
    return {
      ...from,
      ref: {
        ...from.ref,
        manifest_ref: key,
        manifest_sha256: new Bun.CryptoHasher("sha256")
          .update(bytes)
          .digest("hex"),
        ...(version === undefined ? {} : { manifest_version: version }),
      },
    };
  }

  // What a build from before a field does with a manifest that has it.
  test("stops on a manifest field it does not know, leaving the workspace", async () => {
    const from = await session(everyKindOfChange);
    const next = await replacement(await withRemoteBase(from, { later: true }));

    await expect(next.restore()).rejects.toThrow("later");

    expect(await read("left-behind.txt")).toBe("stale\n");
  });

  test("restores past a listed merged commit that is not in the history", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const next = await replacement(
      await withRemoteBase(from, { merged: [{ commit: "0".repeat(40) }] }),
    );

    await next.restore();

    expect((await subjects())[0]).toBe("write local.txt");
  });

  test("refuses a listed merged commit that is not a commit id", async () => {
    const from = await session(everyKindOfChange);
    const next = await replacement(
      await withRemoteBase(from, { merged: [{ commit: "--all" }] }),
    );

    await expect(next.restore()).rejects.toThrow("merged");
  });

  test("moves up to the first commit that conflicts, and names what it could not move", async () => {
    const from = await session(async () => {
      await git(workspace, "switch", "--quiet", "--create", "side");
      await commit(workspace, { "clash.txt": "on another branch\n" });
      await git(workspace, "switch", "--quiet", "--create", "partly", "main");
      await commit(workspace, { "partly.txt": "moves\n" });
      await commit(workspace, { "clash.txt": "does not\n" });
      await git(workspace, "switch", "--quiet", "--create", "feature", "main");
      await commit(workspace, { "feature.txt": "one\n" });
      await commit(workspace, { "clash.txt": "the session's\n" });
      await commit(workspace, { "feature.txt": "one\ntwo\n" });
      for (const path of ["clash.txt", "edited.txt"]) {
        await writeFile(join(workspace, path), "put aside\n");
        await git(workspace, "stash", "push", "--quiet", "-m", `of ${path}`);
      }
    });
    await rewriteRemote(rewritten);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toMatchObject({
      conflicts: 1,
      commits: ["write feature.txt", "write clash.txt"],
      stashes: ["On feature: of edited.txt", "On feature: of clash.txt"],
    });
    expect(plan.replacedBase?.branches.sort()).toEqual(["partly", "side"]);
    expect(
      (await git(workspace, "symbolic-ref", "--short", "HEAD")).trim(),
    ).toBe("feature");
    expect(await subjects()).toHaveLength(3);
    expect(await read("feature.txt")).toBe("one\ntwo\n");
    expect(await read("clash.txt")).toContain("the session's\n");
    expect((await subjects("partly"))[0]).toBe("write partly.txt");
    await expect(git(workspace, "rev-parse", "side")).rejects.toThrow();
  });

  test("keeps the commit the session moved a submodule on to", async () => {
    const lib = join(server.root, "lib");
    await git(scratch, "init", "--quiet", "--initial-branch=main", lib);
    const given = await commit(lib, { "lib.txt": "given\n" });
    const newer = await commit(lib, { "lib.txt": "newer\n" });
    const link = `160000,${given},vendor/lib`;
    // With its folder there, `git add --all` leaves the submodule be.
    await mkdir(join(other, "vendor/lib"), { recursive: true });
    await git(other, "update-index", "--add", "--cacheinfo", link);
    await commit(other, {
      ".gitmodules": `[submodule "vendor/lib"]\n\tpath = vendor/lib\n\turl = ${server.origin}/lib/.git\n`,
    });
    await git(other, "push", "--quiet", origin, "main");
    const from = await session(async () => {
      await git(workspace, "submodule", "--quiet", "update", "--init");
      const at = join(workspace, "vendor/lib");
      await git(at, "checkout", "--quiet", newer);
      await git(workspace, "add", "vendor/lib");
    });
    await rewriteRemote(rewritten);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase).toBeDefined();
    expect(await git(workspace, "ls-files", "--stage", "vendor/lib")).toContain(
      newer,
    );
  });

  test("saves a submodule at the commit the repository named, though no branch of its remote has it, and one the session made only while one has", async () => {
    const lib = await submoduleOffBranch();
    const first = await session(update);
    expect(first.manifest.workspace.remoteBase).toBeDefined();
    const resumed = async (
      from: Awaited<ReturnType<typeof session>>,
      generation: number,
    ) => {
      const next = await replacement(from, { generation });
      await next.restore();
      await update();
      return async () => ({
        objects: from.objects,
        ...(await publish(next.port, next.gateway, from.objects, generation)),
      });
    };
    const second = await (await resumed(first, 2))();
    const save = await resumed(second, 3);
    await save();
    const at = join(workspace, "vendor/lib");
    await commit(at, { "lib.txt": "the session's\n" });
    await git(at, "push", "--quiet", lib, "HEAD:refs/heads/own");
    await git(workspace, "add", "vendor/lib");
    await git(workspace, "commit", "--quiet", "-m", "bump");
    const again = await resumed(await save(), 4);
    await again();
    await git(lib, "branch", "--quiet", "-D", "own");
    await expect(again()).rejects.toThrow("nothing published");
  });

  test("waits for the silent remote of a submodule only so long over all it judges and saves", async () => {
    await submoduleOffBranch();
    const from = await session(update);
    remoteWaits = new RemoteWaits({
      saveMs: 3000,
      allMs: 3000,
      withinMs: 60_000,
    });
    const next = await replacement(from);
    await next.restore();
    await update();
    silent = true;
    server.requests.length = 0;
    // As a drain has it: the tool before the stop, then the save, then its
    // second try, which there is no time left for.
    expect(await next.port.workspaceRefused()).toContain("did not answer");
    expect(server.requests).toHaveLength(1);
    for (let tried = 0; tried < 2; tried += 1) {
      const saved = publish(next.port, next.gateway, from.objects, 2);
      await expect(saved).rejects.toThrow("nothing published");
      expect(server.requests).toHaveLength(2);
    }
  });

  test("lets a turn be stopped only where both tries to save it may hear a slow remote out", async () => {
    const lib = await submoduleOffBranch();
    const from = await session(update);
    const limits = { saveMs: 1e6, allMs: 1e6, withinMs: 1e6 };
    const waits = new RemoteWaits(limits);
    const left = () => waits.leftMs(performance.now());
    remoteWaits = waits;
    const next = await replacement(from);
    await next.restore();
    await update();
    // At a commit the remote's branch has since moved on from, so its history
    // is asked for too.
    const at = join(workspace, "vendor/lib");
    await git(at, "checkout", "--quiet", "origin/main");
    await git(workspace, "commit", "--quiet", "--all", "-m", "bump");
    await commit(lib, { "lib.txt": "newer\n" });
    slowedMs = 200;
    const asked = async (work: () => Promise<unknown>) => {
      server.requests.length = 0;
      await work();
      return server.requests.filter(({ path }) => path.startsWith("/lib/"))
        .length;
    };
    const judge = () => next.port.workspaceRefused();
    const save = () => publish(next.port, next.gateway, from.objects, 2);
    const before = left();
    const asks = await asked(async () => expect(await judge()).toBeUndefined());
    const took = before - left();

    // Time for the judgement and one save, or in a save for one alone, and
    // not for as much again.
    limits.allMs += took * 1.5 - left();
    expect(await judge()).toContain("did not answer");
    limits.allMs = 1e6;
    limits.saveMs = took * 1.5;
    expect(await judge()).toContain("did not answer");
    limits.saveMs = 1e6;
    limits.allMs += took * 4.5 - left();
    expect(await judge()).toBeUndefined();
    expect([await asked(save), await asked(save)]).toEqual([asks, asks]);
  });

  test("keeps what the branch deleted or added under the session's files", async () => {
    const from = await session(async () => {
      await git(workspace, "switch", "--quiet", "--create", "side");
      await commit(workspace, { "side.txt": "on another branch\n" });
      await git(workspace, "switch", "--quiet", "main");
      await writeFile(join(workspace, "both.txt"), "put aside\n");
      await git(workspace, "stash", "push", "--quiet");
      await writeFile(join(workspace, "edited.txt"), "the session's\n");
      await rm(join(workspace, "gone.txt"));
      await writeFile(join(workspace, "new.txt"), "the session's\n");
      if (!procfs) await git(workspace, "add", "new.txt");
      await chmod(join(workspace, "untouched.txt"), 0o755);
    });
    await rewriteRemote(
      { "gone.txt": "changed instead\n", "new.txt": "the remote's\n" },
      ["edited.txt"],
    );

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase?.kept.sort()).toEqual(["edited.txt", "gone.txt"]);
    expect(plan.replacedBase?.conflicts).toBe(1);
    expect(plan.replacedBase).toMatchObject({ branches: [], stashes: [] });
    expect((await subjects("side"))[0]).toBe("write side.txt");
    expect(await git(workspace, "show", "stash@{0}:both.txt")).toBe(
      "put aside\n",
    );
    expect(await read("edited.txt")).toBe("the session's\n");
    expect(await read("gone.txt")).toBe("changed instead\n");
    expect(await read("new.txt")).toContain("<<<<<<< current");
    expect(
      (await stat(join(workspace, "untouched.txt"))).mode & 0o111,
    ).not.toBe(0);
  });

  test("does not let a file and a folder of one name take each other's place", async () => {
    const from = await session(async () => {
      await mkdir(join(workspace, "logs"));
      await writeFile(join(workspace, "logs", "today.txt"), "logged\n");
      await writeFile(join(workspace, "report"), "reported\n");
      await writeFile(join(workspace, "image.bin"), "\0session");
      await git(workspace, "add", "logs", "report");
    });
    await rewriteRemote({
      logs: "the remote's file\n",
      "report/summary.txt": "the remote's folder\n",
      "image.bin": "\0remote",
      "image.bin.recovered/own.txt": "the remote's own\n",
    });

    const plan = await (await replacement(from)).restore();

    expect(await read("logs")).toBe("the remote's file\n");
    expect(await read("logs.recovered/today.txt")).toBe("logged\n");
    expect(await read("report/summary.txt")).toBe("the remote's folder\n");
    expect(await read("report.recovered")).toBe("reported\n");
    expect(await read("image.bin.recovered/own.txt")).toBe(
      "the remote's own\n",
    );
    expect(await read("image.bin.recovered-2")).toBe("\0session");
    expect(plan.replacedBase?.kept.sort()).toEqual([
      "image.bin",
      "logs/today.txt",
      "report",
    ]);
  });

  test.skipIf(!procfs)(
    "keeps an untracked file beside a link the branch now has on its path",
    async () => {
      const from = await session(everyKindOfChange);
      await rewriteRemote(rewritten);
      await symlink(scratch, join(other, "notes"));
      await git(other, "add", "--all");
      await git(other, "commit", "--quiet", "-m", "a link");
      await git(other, "push", "--quiet", origin, "rewritten:main");

      const plan = await (await replacement(from)).restore();

      expect(await read("notes.recovered/new.txt")).toBe("never added\n");
      expect(plan.replacedBase?.kept).toContain("notes/new.txt");
      expect(existsSync(join(scratch, "new.txt"))).toBe(false);
    },
  );

  test.skipIf(!procfs)(
    "keeps an untracked file beside a folder the branch now has at its name",
    async () => {
      const from = await session(everyKindOfChange);
      await rewriteRemote({
        ...rewritten,
        "notes/new.txt/inner.txt": "the remote's\n",
      });

      const plan = await (await replacement(from)).restore();

      expect(await read("notes/new.txt.recovered")).toBe("never added\n");
      expect(await read("notes/new.txt/inner.txt")).toBe("the remote's\n");
      expect(plan.replacedBase?.kept).toContain("notes/new.txt");
    },
  );

  test("puts what was only staged beside the file it was edited in", async () => {
    const from = await session(async () => {
      const staged = async (path: string, content: string) => {
        await writeFile(join(workspace, path), content);
        await git(workspace, "add", path);
      };
      await staged("edited.txt", "only staged\n");
      await writeFile(join(workspace, "edited.txt"), "edited since\n");
      await staged("added.txt", "added, then removed\n");
      await rm(join(workspace, "added.txt"));
      // The branch already has this one, and the next was never staged.
      await staged("clash.txt", "the remote's\n");
      await writeFile(join(workspace, "clash.txt"), "edited since\n");
      await writeFile(join(workspace, "gone.txt"), "not staged\n");
      await staged("untouched.txt", "staged and left so\n");
    });
    await rewriteRemote(rewritten);

    const plan = await (await replacement(from)).restore();

    expect(plan.replacedBase?.staged).toEqual(["added.txt", "edited.txt"]);
    expect(await read("edited.txt.staged")).toBe("only staged\n");
    expect(await read("added.txt.staged")).toBe("added, then removed\n");
    for (const path of ["clash.txt", "gone.txt", "untouched.txt"]) {
      expect(existsSync(join(workspace, `${path}.staged`))).toBe(false);
    }
  });

  test("starts a new light chain on the branch as it is now", async () => {
    const from = await session(everyKindOfChange);
    await rewriteRemote(rewritten);
    const tip = (await git(other, "rev-parse", "HEAD")).trim();
    const next = await replacement(from);
    await next.restore();

    const published = await publish(next.port, next.gateway, from.objects, 2);

    expect(published.manifest.workspace.remoteBase?.commits).toEqual([tip]);
    expect(published.manifest.workspace.baseBundles).toBeUndefined();
  });
});

describe("captureOntoChain", () => {
  const chain = { links: [{ bytes: 10 }], tips: ["t"] };
  const captured = (light: boolean, incremental: boolean) =>
    ({
      status: "captured",
      capture: {
        bundle: { incremental },
        ...(light ? { remoteBase: {} } : {}),
      },
    }) as unknown as WorkspaceCaptureResult;

  async function asked(
    previous:
      | (typeof chain & { carried?: string[]; needs?: string[] })
      | undefined,
    answers: WorkspaceCaptureResult[],
    options: {
      unsure?: string;
      attached?: CheckpointAttachedBase[];
      /** What the save is to come to. */
      result?: WorkspaceCaptureResult;
      fits?: (capture: WorkspaceCapture) => boolean;
    } = {},
  ) {
    const inputs: unknown[] = [];
    const { unsure, fits, attached, result } = options;
    const kept = await captureOntoChain(
      async (input) => {
        inputs.push(input);
        return answers.shift() as WorkspaceCaptureResult;
      },
      {
        remote: { commits: ["c"], ...(unsure !== undefined && { unsure }) },
        previous,
        maxBundleBytes: 100,
        ...(fits !== undefined && { fits }),
        ...(attached !== undefined && { attached }),
      },
    );
    if (result !== undefined) expect(kept).toBe(result);
    return inputs;
  }

  const base = { maxBytes: 90, tips: ["t"] };
  const tooLarge: WorkspaceCaptureResult = {
    status: "refused",
    reason: "big",
    overLimit: true,
  };
  const told = {
    commits: ["c"],
    history: { merged: [{ commit: "c", branch: "main" }] },
  };

  test("falls back to the whole chain when a light bundle is over the limit", async () => {
    expect(await asked(chain, [tooLarge, captured(false, true)])).toEqual([
      { remoteBase: { commits: ["c"] } },
      { base },
    ]);
  });

  // For a workspace cloned without old contents, which a light one can do
  // without where a whole one can not.
  const withoutDownload = true;

  const lacking: WorkspaceCaptureResult = {
    status: "refused",
    reason: "the workspace lacks 1 contents the bundle needs",
    lacking: true,
  };

  test("downloads no old contents for a whole bundle that stands alone where the light one itself was too large", async () => {
    const measured = { ...tooLarge, measured: true as const };
    const light = { remoteBase: { commits: ["c"] } };
    expect(
      await asked(undefined, [measured, lacking], { result: measured }),
    ).toEqual([light, { withoutDownload }]);
    // One onto a whole chain holds less, so it may fit with them.
    const onto = captured(false, true);
    expect(await asked(chain, [measured, onto], { result: onto })).toEqual([
      light,
      { base },
    ]);
  });

  test("downloads for the light bundle what a whole one lacks", async () => {
    const light = captured(true, false);
    const options = { unsure: "main", result: light };
    expect(await asked(chain, [lacking, light], options)).toEqual([
      { base, withoutDownload },
      { remoteBase: told },
    ]);
    const attached = [{ repositoryId: "library", commits: ["a"] }];
    expect(
      await asked(chain, [lacking, light], { ...options, attached }),
    ).toEqual([
      { remoteBase: { commits: [], attached }, withoutDownload },
      { remoteBase: { ...told, attached } },
    ]);
  });

  test("goes on with the whole chain while the session may have pushed the commits", async () => {
    expect(
      await asked(chain, [captured(false, true)], { unsure: "main" }),
    ).toEqual([{ base, withoutDownload }]);
  });

  test("leaves them to the remote, named, only where a whole bundle is too large", async () => {
    const light = [{ base, withoutDownload }, { remoteBase: told }];
    expect(
      await asked(chain, [tooLarge, captured(true, false)], { unsure: "main" }),
    ).toEqual(light);
    // Over what one may keep of a workspace: one that stands alone is next.
    const bundles = [true, false].map((chained) => captured(false, chained));
    expect(
      await asked(chain, [...bundles, captured(true, false)], {
        unsure: "main",
        fits: () => false,
      }),
    ).toEqual([
      { base, withoutDownload },
      { withoutDownload },
      { remoteBase: told },
    ]);
    expect(
      await asked(chain, [...bundles], {
        unsure: "main",
        fits: ({ bundle }) => !bundle.incremental,
      }),
    ).toEqual([{ base, withoutDownload }, { withoutDownload }]);
    const refused: WorkspaceCaptureResult = {
      status: "refused",
      reason: "a submodule",
    };
    expect(await asked(chain, [refused], { unsure: "main" })).toEqual([
      { base, withoutDownload },
    ]);
  });

  test("does not try a whole bundle again on a light chain", async () => {
    const light = { carried: ["x"], needs: ["c"] };
    expect(
      await asked({ ...chain, ...light }, [captured(true, true)], {
        unsure: "main",
      }),
    ).toEqual([{ base, remoteBase: { ...told, ...light } }]);
  });

  test("keeps a light bundle built on a light chain", async () => {
    expect(
      await asked({ ...chain, carried: ["x"] }, [captured(true, true)]),
    ).toEqual([{ base, remoteBase: { commits: ["c"], carried: ["x"] } }]);
  });

  test("does not leave a whole bundle on a light chain", async () => {
    expect(
      await asked({ ...chain, carried: ["x"] }, [
        captured(false, true),
        captured(false, false),
      ]),
    ).toEqual([{ base, remoteBase: { commits: ["c"], carried: ["x"] } }, {}]);
  });
});

describe("storedChain", () => {
  const link = (key: string) => ({ key, bytes: 1, sha256: "a".repeat(64) });
  const oid = "b".repeat(40);
  const bundle = `# v2 git bundle\n${oid} refs/heads/main\n\nPACK`;
  const chained = (read: (key: string) => string | undefined) =>
    storedChain(
      {
        stream: async (key) => {
          const text = read(key);
          return text === undefined
            ? undefined
            : (async function* () {
                yield new TextEncoder().encode(text);
              })();
        },
      },
      {
        baseBundles: [link("first")],
        bundle: link("last"),
        gitCommit: oid,
        untracked: [],
      },
    );

  test("reads what each bundle offers, oldest first", async () => {
    expect(await chained(() => bundle)).toEqual({
      links: [link("first"), link("last")],
      tips: [oid, oid],
    });
  });

  test("is no chain to build on where one is gone, unreadable or not answered", async () => {
    const answers = [
      () => undefined,
      () => "not a bundle",
      () => {
        throw new Error("the store does not answer");
      },
    ];
    for (const answer of answers) {
      expect(
        await chained((key) => (key === "last" ? answer() : bundle)),
      ).toBeUndefined();
    }
  });
});

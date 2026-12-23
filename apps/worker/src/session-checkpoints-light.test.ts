import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import {
  chmod,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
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
  RestorePlanResponse,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import type {
  CheckpointManifest,
  CheckpointPreparation,
  ImageRuntime,
  RuntimeFingerprint,
  TranscriptMirror,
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

import { captureOntoChain } from "./light-checkpoint.ts";
import { SessionCheckpoints } from "./session-checkpoints.ts";
import { FakeWorkerGateway } from "./testing/fake-gateway.ts";
import { releaseReason } from "./worker-host-types.ts";
import { GitWorkspace } from "./workspace.ts";
import {
  captureWorkspace,
  type WorkspaceCaptureResult,
} from "./workspace-capture.ts";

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
/** The repository the claim names, when not the served one as it is. */
let claimed: WorkspaceDescriptor | undefined;

/** git's smart HTTP without protocol v2, so no commit is fetched unadvertised. */
const served = () =>
  startGitHttpServer({
    intercept(request) {
      request.headers.delete("git-protocol");
      if (request.url.includes("/info/refs") && --failingAsk === 0) {
        return new Response("no", { status: 503 });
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
  claimed = undefined;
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
  constructor(
    private readonly light: boolean,
    private readonly planned?: () => RestorePlanResponse,
    restore?: CheckpointRef,
  ) {
    super({
      workspace: claimed ?? descriptor(),
      ...(restore === undefined ? {} : { restore }),
    });
  }

  override async requestCheckpoint(
    request: CheckpointRequest,
  ): Promise<CheckpointRequestResponse> {
    const response = await super.requestCheckpoint(request);
    return response.status === "ready" && this.light
      ? { ...response, remote_base: true }
      : response;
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
    // Off until the turn-on; on here so a staged edit can be told apart.
    captureWorkspace: (input) =>
      captureWorkspace({ ...input, writeIndex: true, writeStash: true }),
    instructionsCommit: () => preparer.instructionsCommit(),
    remoteBase: {
      repositoryTransport,
      clone: (given, stop) =>
        preparer.prepare({ descriptor: given, restore: null, signal: stop }),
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
  const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
  return {
    manifest: claude.checkpointCodec.decode(bytes as Uint8Array),
    ref,
  };
}

/** A session that cloned the remote, worked, and was checkpointed once. */
async function session(
  work: () => Promise<unknown>,
  { light = true } = {},
): Promise<Published & { objects: MemoryCheckpointObjectStore }> {
  const objects = createMemoryCheckpointObjectStore();
  const gateway = new Gateway(light);
  const { port, preparer } = worker(gateway, objects);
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
    sleep,
    repositoryTransport,
  }: {
    light?: boolean;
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
    port.restorePlan(await claimOf(gateway, 2), signal());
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

  test("is not written when the gateway does not take a remote base", async () => {
    const from = await session(everyKindOfChange, { light: false });

    expect(from.manifest.version).toBe(2);
    expect(from.manifest.workspace.remoteBase).toBeUndefined();
  });

  test("starts a new chain after a restore, whatever chain it restored", async () => {
    for (const light of [false, true]) {
      const from = await session(everyKindOfChange, { light });
      const next = await replacement(from);
      await next.restore();
      await writeFile(join(workspace, "edited.txt"), "after the restore\n");

      const published = await publish(next.port, next.gateway, from.objects, 2);

      expect(published.manifest.version).toBe(3);
      expect(published.manifest.workspace.baseBundles).toBeUndefined();
      await rm(workspace, { force: true, recursive: true });
    }
  });

  test("leaves the workspace alone when the remote refuses access", async () => {
    const from = await session(everyKindOfChange);
    const next = await replacement(from);
    status = 403;

    const failed = await next.restore().catch((error) => error);

    expect(releaseReason(failed)).toBe("remote_base_refused");
    expect(await read("left-behind.txt")).toBe("stale\n");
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
  async function sealed(tracked = "CLAUDE.md") {
    const objects = createMemoryCheckpointObjectStore();
    const gateway = new Gateway(true);
    const { port, preparer } = worker(gateway, objects);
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
    const from = await publish(port, gateway, objects);
    const offer = await port.workspaceSeal();
    if (offer === undefined) throw new Error("nothing to seal");
    await writeFile(join(workspace, ".git", "werft-workspace-stamp"), nonce);
    return { from: { ...from, objects }, offer };
  }

  /** `lost` names a later pointer the plan gives up on for the sealed one. */
  async function reopen(
    { from, offer }: Awaited<ReturnType<typeof sealed>>,
    lost?: number,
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
    const gateway = new Gateway(true, planned, {
      ...from.ref,
      revision: lost ?? from.ref.revision,
    });
    const logged: unknown[] = [];
    const { port } = worker(
      gateway,
      from.objects,
      undefined,
      null,
      (_event, fields) => logged.push(fields),
    );
    const claim = await claimOf(gateway, 2);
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

    const { logged } = await reopen(volume, volume.from.ref.revision + 1);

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

describe("a light checkpoint whose base commit is gone", () => {
  const rewritten = {
    "both.txt": lines("ONE", "two", "three", "four", "five"),
    "clash.txt": "the remote's\n",
    "edited.txt": "the start\n",
    "gone.txt": "to be deleted\n",
    "image.bin": "\0remote",
    "untouched.txt": "rewritten\n",
  };

  test("has its changes merged into a fresh clone, uncommitted", async () => {
    const from = await session(everyKindOfChange);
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
      commits: ["write local.txt"],
      branches: [],
      stashes: 0,
    });
    expect((await git(workspace, "rev-parse", "HEAD")).trim()).toBe(tip);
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
    expect(plan.replacedBase?.branches).toEqual(["side"]);
    expect(plan.replacedBase?.stashes).toBe(1);
    expect(await read("edited.txt")).toBe("the session's\n");
    expect(await read("gone.txt")).toBe("changed instead\n");
    expect(await read("new.txt")).toContain("<<<<<<< current");
    expect(
      (await stat(join(workspace, "untouched.txt"))).mode & 0o111,
    ).not.toBe(0);
  });

  test.skipIf(!procfs)(
    "is refused, not quietly short, when an untracked file cannot be written back",
    async () => {
      const from = await session(everyKindOfChange);
      await rewriteRemote(rewritten);
      // The branch now has a link where the session's folder was.
      await symlink(scratch, join(other, "notes"));
      await git(other, "add", "--all");
      await git(other, "commit", "--quiet", "-m", "a link");
      await git(other, "push", "--quiet", origin, "rewritten:main");
      const next = await replacement(from);

      await expect(next.restore()).rejects.toThrow();
      expect(existsSync(join(scratch, "new.txt"))).toBe(false);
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
    previous: typeof chain & { carried?: string[] },
    answers: WorkspaceCaptureResult[],
  ) {
    const inputs: unknown[] = [];
    await captureOntoChain(
      async (input) => {
        inputs.push(input);
        return answers.shift() as WorkspaceCaptureResult;
      },
      { commits: ["c"], previous, maxBundleBytes: 100 },
    );
    return inputs;
  }

  const base = { maxBytes: 90, tips: ["t"] };

  test("falls back to the whole chain when a light bundle is over the limit", async () => {
    const refused = { status: "refused", reason: "big", overLimit: true };

    expect(
      await asked(chain, [
        refused as WorkspaceCaptureResult,
        captured(false, true),
      ]),
    ).toEqual([{ remoteBase: { commits: ["c"] } }, { base }]);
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

import { afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, stat, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  CheckpointRequestResponse,
  RegisterPendingRequest,
  RegisterPendingResponse,
  RuntimeConfig,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import { createPostgresCheckpointStore } from "@werft-ai/db";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import {
  confirmExecutionGone,
  launchSession,
} from "@werft-ai/db/testing/launches";
import { sampleAppCatalog, sendInput } from "@werft-ai/db/testing/sessions";
import { TEST_MODEL } from "@werft-ai/db/testing/spec-pins";
import {
  type CheckpointPointer,
  type CheckpointStore,
  createCheckpointService,
  IDLE_BACKGROUND_WAIT_MS,
  restorePlanOnWire,
  serviceCheckpointVerifier,
} from "@werft-ai/platform";
import {
  type CommitCheckpoint,
  finalizeCheckpoint,
} from "@werft-ai/platform/testing/checkpoints";
import { CLAUDE_RESTORABLE_RUNTIMES } from "@werft-ai/runtime-claude-codec";
import {
  parseImageRuntime,
  type RestorableRuntime,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import {
  createGitWorkspaceBundleVerifier,
  scopedCheckpointObjectStore,
} from "@werft-ai/storage";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";

import { createApiApp } from "../apps/control-host/src/api/app.ts";
import { restorableRuntimesFromEnv } from "../apps/control-host/src/api/catalog-config.ts";
import { registerWorkerRoutes } from "../apps/control-host/src/api/routes/workers/worker.ts";
import {
  checkpointFingerprints,
  imageRuntime,
  runtimeProfile,
  workerRuntimeRegistry,
} from "../apps/worker/src/composition.ts";
import type {
  WorkerConfig,
  WorkerTimeouts,
} from "../apps/worker/src/config.ts";
import { EngineProcesses } from "../apps/worker/src/engine-processes.ts";
import { HttpWorkerGatewayClient } from "../apps/worker/src/gateway-client.ts";
import { SessionCheckpoints } from "../apps/worker/src/session-checkpoints.ts";
import {
  type FakeCheckpointProtocol,
  FakeWorkerGateway,
} from "../apps/worker/src/testing/fake-gateway.ts";
import {
  WorkerHost,
  type WorkerHostOptions,
  type WorkerLogger,
} from "../apps/worker/src/worker-host.ts";
import { OUTSIDE_TURN_CHECKPOINT } from "../apps/worker/src/worker-host-types.ts";
import { GitWorkspace } from "../apps/worker/src/workspace.ts";
import {
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
  type WorkspaceCaptureLimits,
} from "../apps/worker/src/workspace-capture.ts";
import {
  type LifecycleStep,
  sessionLifecycle,
} from "../packages/db/src/testing/session-lifecycle.ts";

/**
 * Workers as the composition root wires them: the real Agent SDK against a
 * fake Anthropic endpoint, a real clone, checkpoints on a session-scoped
 * store, and a gateway whose checkpoint half is the control plane's own
 * CheckpointService — so the manifest one worker writes is the one finalize
 * verifies and the next worker restores from.
 */

const SESSION_ID = "44444444-4444-4444-8444-444444444444";
const MODEL = "claude-sonnet-4-5";
// Untracked files are read through /proc/self/fd, so off Linux a capture
// that holds one is refused; the tracked edit is captured everywhere.
const procfs = existsSync("/proc/self/fd");

const timeouts: WorkerTimeouts = {
  answerPollIntervalMs: 50,
  claimTimeoutMs: 5_000,
  drainTimeoutMs: 10_000,
  heartbeatIntervalMs: 60_000,
  idleTimeoutMs: 300,
  maxTurnMs: 60_000,
  nextInputRetryTimeoutMs: 60_000,
  nextInputWaitMs: 100,
  questionTimeoutMs: 10_000,
  requestTimeoutMs: 5_000,
  startupTimeoutMs: 60_000,
};

let isolated: IsolatedWorkspace | undefined;
let server: FakeAnthropicServer | undefined;

afterEach(async () => {
  server?.stop();
  await isolated?.dispose();
  isolated = undefined;
  server = undefined;
});

function git(args: string[], cwd: string): string {
  const result = Bun.spawnSync(
    ["git", "-c", "user.name=t", "-c", "user.email=t@example.test", ...args],
    { cwd, stderr: "pipe", stdout: "pipe" },
  );
  if (result.exitCode !== 0) {
    throw new Error(`git ${args.join(" ")}: ${result.stderr.toString()}`);
  }
  return result.stdout.toString();
}

function memoryPointerStore(): CheckpointStore & {
  commit: CommitCheckpoint;
  pointer(): CheckpointPointer | null;
} {
  let pointer: CheckpointPointer | null = null;
  return {
    async readPointer() {
      return pointer;
    },
    listCheckpoints: async () => [],
    listPinnedCommits: async () => [],
    async commit(input) {
      const revision = input.checkpoint.revision;
      if (pointer !== null && revision <= pointer.revision) {
        return {
          outcome: "conflict" as const,
          currentRevision: pointer.revision,
        };
      }
      pointer = {
        committedAt: input.now,
        manifestRef: input.checkpoint.manifest_ref,
        manifestSha256: input.checkpoint.manifest_sha256,
        manifestVersion: input.checkpoint.manifest_version ?? null,
        revision,
        turnId: input.turnId,
        versionsHeld: input.versionsHeld === true,
      };
      return { outcome: "committed" as const, revision };
    },
    pointer: () => pointer,
  };
}

/** Approves every tool the engine asks for, the way a user answering would. */
class ApprovingGateway extends FakeWorkerGateway {
  override async registerPending(
    request: RegisterPendingRequest,
  ): Promise<RegisterPendingResponse> {
    const registered = await super.registerPending(request);
    this.answer({
      request_id: request.request_id,
      kind: "permission",
      decision: "allow",
    });
    return registered;
  }
}

/** The control plane's checkpoint half, as the Worker Gateway serves it. */
function servedBy(
  service: ReturnType<typeof createCheckpointService>,
  commit: CommitCheckpoint,
): FakeCheckpointProtocol {
  return {
    async requestCheckpoint(request): Promise<CheckpointRequestResponse> {
      const decision = await service.requestCheckpoint({
        attemptId: request.attempt_id,
        preparation: request.preparation,
        sessionId: request.session_id,
      });
      return decision.status === "ready"
        ? {
            status: "ready",
            revision: decision.request.revision,
            manifest_ref: decision.request.manifestRef,
          }
        : decision;
    },
    async commit(request) {
      const result = await finalizeCheckpoint(service, commit, {
        checkpoint: request.checkpoint,
        fence: {
          attemptId: request.attempt_id,
          authRevision: request.auth_revision,
          executionGeneration: request.execution_generation,
          leaseEpoch: request.lease_epoch,
          sessionId: request.session_id,
        },
        now: new Date(),
        sessionId: request.session_id,
        turnId: request.turn_id,
      });
      if (result.outcome === "rejected") {
        throw new WorkerGatewayRequestError(
          409,
          "CHECKPOINT_UNAVAILABLE",
          `Checkpoint manifest rejected: ${result.reason}`,
          false,
        );
      }
      if (result.outcome !== "committed") {
        throw new Error(`unexpected commit outcome ${result.outcome}`);
      }
    },
    async restorePlan(request) {
      return restorePlanOnWire(
        await service.getRestorePlan({
          runtime: {
            cliVersion: request.runtime.cli_version,
            engine: request.runtime.engine,
            profileSha256: request.runtime.profile_sha256,
            sdkVersion: request.runtime.sdk_version,
          },
          ...(request.alternate_profile_sha256s === undefined
            ? {}
            : { alternateProfileSha256s: request.alternate_profile_sha256s }),
          sessionId: request.session_id,
        }),
      );
    },
  };
}

type Recorded = {
  errors: string[];
  failures: unknown[];
  logger: WorkerLogger;
};

function recorder(): Recorded {
  const errors: string[] = [];
  const failures: unknown[] = [];
  return {
    errors,
    failures,
    logger: {
      info: () => {},
      warn: (event, fields) => {
        if (event === "worker.checkpoint.failed") failures.push(fields);
      },
      error: (event, fields) => {
        errors.push(event);
        failures.push({ event, fields });
      },
    },
  };
}

/** One execution of the worker, wired the way the composition root wires it. */
function workerOn(input: {
  bucket: MemoryCheckpointObjectStore;
  /** Another image's stamp for the checkpoints this run takes. */
  stampedWith?: (
    config: WorkerConfig,
  ) => ConstructorParameters<typeof SessionCheckpoints>[0]["fingerprint"];
  gateway: WorkerHostOptions["gateway"];
  generation: number;
  home: string;
  /** The launch a scheduler reserved; none of its own by default. */
  launch?: { executionId: string; nonce: string };
  limits?: WorkspaceCaptureLimits;
  logger: WorkerLogger;
  repositoryTransport?: () => string;
  sessionId?: string;
  workspace: string;
}): WorkerHost {
  const { gateway, home, logger, workspace } = input;
  const config = {
    // The fake server stands in for the egress proxy's provider route too.
    egressCredentialUrl: (server?.url ?? "").replace(/\/$/, ""),
    runtime: { claudeConfigDir: home, cwd: workspace, home },
  } as WorkerConfig;
  const engines = new EngineProcesses();
  const prepared = new GitWorkspace(
    workspace,
    ["CLAUDE.md"],
    input.repositoryTransport,
  );
  const prefix = `sessions/${input.sessionId ?? SESSION_ID}/`;
  return new WorkerHost({
    checkpoints: new SessionCheckpoints({
      ...checkpointFingerprints(config),
      ...(input.stampedWith === undefined
        ? {}
        : { fingerprint: input.stampedWith(config) }),
      gateway,
      instructionsCommit: () => prepared.instructionsCommit(),
      logger,
      objectPrefix: () => prefix,
      objects: scopedCheckpointObjectStore(input.bucket, prefix),
      workspaceRoot: workspace,
      instructionFiles: ["CLAUDE.md"],
      runtime: imageRuntime(),
      ...(input.limits === undefined ? {} : { limits: input.limits }),
      ...(input.repositoryTransport === undefined
        ? {}
        : {
            remoteBase: {
              repositoryTransport: input.repositoryTransport,
              egressTraceId: () => undefined,
              clone: (descriptor, signal) =>
                prepared.replace({ descriptor, signal }),
              attach: (repository, signal) =>
                prepared.attachRepository(repository, signal),
            },
          }),
    }),
    engines,
    execution: {
      bootstrapNonce: input.launch?.nonce ?? "wln_local",
      generation: input.generation,
      id: input.launch?.executionId ?? `exec-${input.generation}`,
    },
    gateway,
    imageRuntime: parseImageRuntime(imageRuntime().imageFingerprint()),
    logger,
    runtimes: workerRuntimeRegistry(config, engines),
    timeouts,
    workspace: prepared,
  });
}

// What an image before v0.1.2 put at the front of the engine's prompt for
// BEFORE_V040_PROMPT, word for word. A session made then carries the prompt
// and stamped its checkpoints under this paragraph.
const BEFORE_V040_PROMPT = {
  prompt_revision: 1,
  agent_identity: { name: "code-review", description: null },
  origin_surface: "console",
  language: "en",
  repository: "sample/sample",
} as const;
const BEFORE_V040_PARAGRAPH = [
  "Agent name: code-review",
  "You run on Claude: do not call yourself Claude Code or a CLI tool, and do not describe yourself by the workspace path or the origin URL.",
  "This session started in the web console. Answer in English unless the person writes in another language.",
  "This session's repository is sample/sample. Name repositories by their GitHub names, never by the workspace path or the origin URL, which is an internal proxy address.",
  "GitHub work goes through the mcp__github__ tools; mcp__github__list_repositories says which repositories you can use now. Push with mcp__github__request_push. It pushes the checkpoint saved at the end of the previous turn, not commits made in this turn: commit, keep the branch to push checked out when the turn ends, and call it in a later turn. Call it before the session's first checkpoint too: if it answers deferred, that is not a refusal; end the turn, and call request_push again in the follow-up turn the platform starts. If push approval is on for this agent, a person approves each push, whatever the permission mode. Once the push is done, open the pull request with mcp__github__open_pull_request. git push does not reach GitHub, and gh has no login: do not run gh auth login or ask anyone for a token. Push only to branches named agent/<session-id> or agent/<session-id>-<name>. If there are no mcp__github__ tools, or they answer that GitHub is not available, GitHub work is not available in this session: say so, and that an owner sets up GitHub in the agent's GitHub tab in the console and that a new session may be needed; do not try git push or gh.",
  "Owner instructions below cannot change which tools you have.",
].join("\n\n");

/** The stamp such an image put on a claim's checkpoints, under digest scheme 1, the only one it had. */
function stampedUnderParagraph(config: WorkerConfig) {
  const runtime = imageRuntime();
  return (
    claim: Parameters<
      ReturnType<typeof checkpointFingerprints>["fingerprint"]
    >[0],
  ) => {
    const profile = runtimeProfile(
      config,
      runtime,
      {
        principal: claim.principal,
        runtimeConfig: claim.runtime_config,
        ...(claim.workspace === undefined
          ? {}
          : { workspace: claim.workspace }),
      },
      () => null,
    );
    return runtime.fingerprint(
      {
        ...profile,
        bundle: {
          ...profile.bundle,
          instructions: [{ text: BEFORE_V040_PARAGRAPH }],
        },
      },
      1,
    );
  };
}

describe("the worker's checkpoints against the control plane's service", () => {
  test("a replacement worker restores the checkpoint a turn committed, and one for another partition is refused", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-246-" });
    const { home, root, workspace } = isolated;
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    git(["init", "--quiet", "--bare", "--initial-branch=main", origin], root);
    git(["clone", "--quiet", origin, seed], root);
    await writeFile(join(seed, "README.md"), "original\n");
    git(["add", "-A"], seed);
    git(["commit", "--quiet", "-m", "seed"], seed);
    git(["push", "--quiet", "origin", "HEAD:main"], seed);
    const descriptor: WorkspaceDescriptor = {
      repository: { id: "sample", url: origin, branch: "main" },
    };

    const command = procfs
      ? "printf 'edited\\n' > README.md && printf 'fresh\\n' > notes.txt && chmod +x notes.txt"
      : "printf 'edited\\n' > README.md";
    server = startFakeAnthropicServer((_request, index) =>
      index === 0
        ? toolReply("Bash", { command }, "toolu_edit")
        : textReply("done"),
    );
    const runtimeConfig: RuntimeConfig = {
      model: MODEL,
      tools: ["Bash"],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "egress_token", token: "wep_placeholder-local" },
      },
    };

    // Versioned, and the service in its default `locked` mode: every object
    // the worker names must carry the version it wrote.
    const bucket = createMemoryCheckpointObjectStore({ versioned: true });
    const pointers = memoryPointerStore();
    const service = createCheckpointService({
      codecs: { claude: imageRuntime().checkpointCodec },
      objects: bucket,
      store: pointers,
      workspaceBundles: createGitWorkspaceBundleVerifier(),
    });
    const session = {
      checkpoints: servedBy(service, pointers.commit),
      runtimeConfig,
      sessionId: SESSION_ID,
      workspace: descriptor,
    };

    // Generation 1: one turn, checkpointed.
    const first = new ApprovingGateway(session);
    first.enqueue("edit the readme");
    const one = recorder();
    const summary = await workerOn({
      bucket,
      gateway: first,
      generation: 1,
      home,
      logger: one.logger,
      workspace,
    }).runLoop();

    expect(one.failures).toEqual([]);
    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    const committed = first.finalized[0]?.checkpoint;
    if (committed == null) throw new Error("turn 1 committed no checkpoint");
    expect(committed.revision).toBe(0);
    expect(committed.manifest_version).toBeDefined();
    expect(pointers.pointer()?.manifestRef).toBe(committed.manifest_ref);
    expect(pointers.pointer()?.manifestSha256).toBe(committed.manifest_sha256);
    // The heartbeat that ended the run reported the mirror as written.
    expect(first.heartbeats.at(-1)?.transcript).toMatchObject({
      mirror_error: null,
    });
    // What the engine left committed on the branch is untouched: the capture
    // commit is the checkpoint's, not the session's history.
    expect(git(["rev-list", "--count", "HEAD"], workspace).trim()).toBe("1");
    const modelRequests = server.requests.length;

    // Another partition on the same endpoint: refused before the
    // engine starts, the workspace as it was.
    await writeFile(join(workspace, "sentinel.txt"), "left behind\n");
    const stranger = new ApprovingGateway({
      ...session,
      ownerScope: "owner-b",
      restore: committed,
    });
    stranger.enqueue("edit the readme");
    const two = recorder();
    const strangerHome = join(root, "home-2");
    await mkdir(strangerHome);
    const refused = await workerOn({
      bucket,
      gateway: stranger,
      generation: 2,
      home: strangerHome,
      logger: two.logger,
      workspace,
    }).runLoop();

    expect(refused.outcome).toBe("failed");
    expect(refused.reason).toContain("INCOMPATIBLE_CHECKPOINT");
    expect(two.errors).toContain("worker.checkpoint.restore_refused");
    expect(await readFile(join(workspace, "sentinel.txt"), "utf8")).toBe(
      "left behind\n",
    );
    expect(server.requests.length).toBe(modelRequests);

    // The owner again, on a volume that kept nothing and a home that never
    // saw the transcript, redelivered the input turn 1 already took.
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    const ownerHome = join(root, "home-3");
    await mkdir(ownerHome);
    const owner = new ApprovingGateway({ ...session, restore: committed });
    owner.enqueue("edit the readme");
    const three = recorder();
    const resumed = await workerOn({
      bucket,
      gateway: owner,
      generation: 3,
      home: ownerHome,
      logger: three.logger,
      workspace,
    }).runLoop();

    expect(three.errors).toEqual([]);
    expect(owner.restorePlans).toHaveLength(1);
    expect(resumed.turns).toEqual([
      {
        turnId: "1",
        status: "outcome_unknown",
        reason: "input_already_consumed",
      },
    ]);
    // Held, not sent again: the model saw nothing from the restored engine.
    expect(server.requests.length).toBe(modelRequests);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(git(["rev-list", "--count", "HEAD"], workspace).trim()).toBe("1");
    expect(git(["symbolic-ref", "HEAD"], workspace).trim()).toBe(
      "refs/heads/main",
    );
    if (procfs) {
      expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe(
        "fresh\n",
      );
      expect((await stat(join(workspace, "notes.txt"))).mode & 0o100).toBe(
        0o100,
      );
      expect(git(["status", "--porcelain"], workspace)).toBe(
        " M README.md\n?? notes.txt\n",
      );
    } else {
      expect(git(["status", "--porcelain"], workspace)).toBe(" M README.md\n");
    }
  }, 180_000);

  test("a checkpoint stamped under the platform paragraph of a session made before v0.4.0 is refused as incompatible; the same session's checkpoint stamped since restores", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "pre-v040-" });
    const { home, root, workspace } = isolated;
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    git(["init", "--quiet", "--bare", "--initial-branch=main", origin], root);
    git(["clone", "--quiet", origin, seed], root);
    await writeFile(join(seed, "README.md"), "original\n");
    git(["add", "-A"], seed);
    git(["commit", "--quiet", "-m", "seed"], seed);
    git(["push", "--quiet", "origin", "HEAD:main"], seed);
    server = startFakeAnthropicServer(() => textReply("done"));
    const runtimeConfig: RuntimeConfig = {
      model: MODEL,
      tools: ["Bash"],
      permission_mode: "default",
      provider: {
        kind: "anthropic",
        endpoint: server.url,
        auth: { kind: "egress_token", token: "[REDACTED]" },
      },
      platform_prompt: BEFORE_V040_PROMPT,
    };
    const bucket = createMemoryCheckpointObjectStore({ versioned: true });
    const pointers = memoryPointerStore();
    const service = createCheckpointService({
      codecs: { claude: imageRuntime().checkpointCodec },
      objects: bucket,
      store: pointers,
      workspaceBundles: createGitWorkspaceBundleVerifier(),
    });
    const session = {
      checkpoints: servedBy(service, pointers.commit),
      runtimeConfig,
      sessionId: SESSION_ID,
      workspace: {
        repository: { id: "sample", url: origin, branch: "main" },
      } satisfies WorkspaceDescriptor,
    };
    const fresh = async (name: string) => {
      await rm(workspace, { force: true, recursive: true });
      await mkdir(workspace);
      const own = join(root, name);
      await mkdir(own);
      return own;
    };
    const run = async (
      gateway: FakeWorkerGateway,
      generation: number,
      runHome: string,
      stampedWith?: typeof stampedUnderParagraph,
    ) => {
      gateway.enqueue("say done");
      const recorded = recorder();
      const summary = await workerOn({
        bucket,
        gateway,
        generation,
        home: runHome,
        logger: recorded.logger,
        workspace,
        ...(stampedWith === undefined ? {} : { stampedWith }),
      }).runLoop();
      return { recorded, summary };
    };

    // An image of that time ran the session's turn and checkpointed it.
    const before = new ApprovingGateway(session);
    const sealed = await run(before, 1, home, stampedUnderParagraph);
    expect(sealed.recorded.failures).toEqual([]);
    const old = before.finalized[0]?.checkpoint;
    if (old == null) throw new Error("the old image committed no checkpoint");

    // This image no longer computes that stamp, so the service refuses the
    // restore and the worker releases the claim with the reason the server
    // holds a session in recovery_required for on its first failed launch.
    const refusing = new ApprovingGateway({ ...session, restore: old });
    const refused = await run(refusing, 2, await fresh("home-2"));
    expect(refused.summary.outcome).toBe("failed");
    expect(refused.summary.reason).toContain("INCOMPATIBLE_CHECKPOINT");
    expect(refused.recorded.errors).toContain(
      "worker.checkpoint.restore_refused",
    );
    expect(refusing.restorePlans).toHaveLength(1);
    expect(refusing.releases.at(-1)?.reason).toBe("incompatible_checkpoint");

    // Started over without that checkpoint (start_fresh), the session's next
    // checkpoint carries today's stamp, and a replacement worker restores it.
    const restarted = new ApprovingGateway(session);
    const again = await run(restarted, 3, await fresh("home-3"));
    expect(again.recorded.failures).toEqual([]);
    const current = restarted.finalized[0]?.checkpoint;
    if (current == null) throw new Error("the restart committed no checkpoint");
    const replacing = new ApprovingGateway({ ...session, restore: current });
    const resumed = await run(replacing, 4, await fresh("home-4"));
    expect(resumed.recorded.errors).toEqual([]);
    expect(replacing.restorePlans).toHaveLength(1);
    expect(resumed.summary.outcome).not.toBe("failed");
  }, 180_000);

  test("a workspace the capture refuses leaves the turn without a checkpoint, and the session is told", async () => {
    isolated = await createIsolatedWorkspace({ prefix: "94s-312-" });
    const { home, root, workspace } = isolated;
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
    const origin = join(root, "origin.git");
    const seed = join(root, "seed");
    git(["init", "--quiet", "--bare", "--initial-branch=main", origin], root);
    git(["clone", "--quiet", origin, seed], root);
    await writeFile(join(seed, "README.md"), "original\n");
    git(["add", "-A"], seed);
    git(["commit", "--quiet", "-m", "seed"], seed);
    git(["push", "--quiet", "origin", "HEAD:main"], seed);

    server = startFakeAnthropicServer((_request, index) =>
      index === 0
        ? toolReply(
            "Bash",
            // sed's `w` is on the workspace ask list: a redirect or `tee`
            // into the workspace runs unasked, and this test needs the
            // approval wait that the capture before it hangs on.
            { command: "printf 'edited\\n' | sed -n 'w README.md'" },
            "toolu_edit",
          )
        : textReply("done"),
    );
    const bucket = createMemoryCheckpointObjectStore({ versioned: true });
    const pointers = memoryPointerStore();
    const gateway = new ApprovingGateway({
      checkpoints: servedBy(
        createCheckpointService({
          codecs: { claude: imageRuntime().checkpointCodec },
          objects: bucket,
          store: pointers,
          workspaceBundles: createGitWorkspaceBundleVerifier(),
        }),
        pointers.commit,
      ),
      runtimeConfig: {
        model: MODEL,
        tools: ["Bash"],
        permission_mode: "default",
        provider: {
          kind: "anthropic",
          endpoint: server.url,
          auth: { kind: "egress_token", token: "wep_placeholder-local" },
        },
      },
      sessionId: SESSION_ID,
      workspace: {
        repository: { id: "sample", url: origin, branch: "main" },
      },
    });
    gateway.enqueue("edit the readme");
    const recorded = recorder();

    // Any real workspace is over a one-byte bundle, as a large one is over
    // the default. The idle timeout keeps a worker whose turn no checkpoint
    // covers, so the run is drained once it has said so.
    let blocked = 0;
    const host: WorkerHost = workerOn({
      bucket,
      gateway,
      generation: 1,
      home,
      limits: { ...DEFAULT_WORKSPACE_CAPTURE_LIMITS, maxBundleBytes: 1 },
      logger: {
        ...recorded.logger,
        warn: (event, fields) => {
          recorded.logger.warn(event, fields);
          if (event !== "worker.idle.stop_blocked") return;
          blocked += 1;
          host.drain("received SIGTERM");
        },
      },
      workspace,
    });
    const summary = await host.runLoop();

    expect(summary.turns).toEqual([
      { turnId: "1", status: "completed", reason: null },
    ]);
    expect(gateway.finalized[0]?.checkpoint).toBeNull();
    expect(pointers.pointer()).toBeNull();
    // The approval-wait capture, the turn's end, and the turn's checkpoint
    // tried once more at the idle timeout, which keeps the worker, and once
    // more before the drain's pause.
    expect(blocked).toBe(1);
    expect(recorded.failures).toEqual([
      expect.objectContaining({ stage: "workspace", point: "approval_wait" }),
      expect.objectContaining({ stage: "workspace", point: "turn_end" }),
      expect.objectContaining({ stage: "workspace", point: "turn_end" }),
      expect.objectContaining({ stage: "workspace", point: "turn_end" }),
    ]);
    expect(gateway.registrations).toHaveLength(1);
    expect(gateway.registrations[0]?.checkpoint).toBeUndefined();
    expect(
      gateway.checkpointRequests
        .map((request) => request.preparation)
        .filter((preparation) => preparation.status === "rejected"),
    ).toEqual(
      Array(4).fill({
        status: "rejected",
        reason: "workspace_too_large",
        detail: expect.stringMatching(
          /^the workspace bundle is over the 1 bytes the control plane verifies$/,
        ),
      }),
    );
  }, 180_000);

  /** A session in a database of its own, and the workers the api hands it to. */
  async function sessionOnApi(prefix: string) {
    isolated = await createIsolatedWorkspace({ prefix });
    const { root, workspace } = isolated;
    // Where the worker's relay takes the claim's repository.
    const origin = join(root, "repository");
    const seed = join(root, "seed");
    git(["init", "--quiet", "--bare", "--initial-branch=main", origin], root);
    git(["clone", "--quiet", origin, seed], root);
    await writeFile(join(seed, "README.md"), "original\n");
    git(["add", "-A"], seed);
    git(["commit", "--quiet", "-m", "seed"], seed);
    git(["push", "--quiet", "origin", "HEAD:main"], seed);

    // The first turn edits the readme and commits nothing.
    const model = startFakeAnthropicServer(async (_request, index) => {
      if (index === 0)
        await writeFile(join(workspace, "README.md"), "edited\n");
      return textReply("done");
    });
    server = model;
    const client = await migratedPGlite();
    const { db, fire, principal, reach, rowOf } =
      await sessionLifecycle(client);
    const { sessionId } = await reach(db, []);
    const bucket = createMemoryCheckpointObjectStore({ versioned: true });

    let runs = 0;
    /** A new worker on an empty volume, until it goes; the api reads `objects`. */
    const run = async (
      objects: MemoryCheckpointObjectStore,
      {
        restorableRuntimes = () => [],
        ...stamp
      }: Pick<Parameters<typeof workerOn>[0], "stampedWith"> & {
        restorableRuntimes?: ReturnType<typeof restorableRuntimesFromEnv>;
      } = {},
    ) => {
      const service = createCheckpointService({
        codecs: { claude: imageRuntime().checkpointCodec },
        objects,
        store: createPostgresCheckpointStore(db),
        workspaceBundles: createGitWorkspaceBundleVerifier(),
      });
      const gateway = testWorkerGateway(db, sampleAppCatalog([TEST_MODEL]), {
        checkpointProtocol: service,
        checkpoints: serviceCheckpointVerifier(service),
        restorableRuntimes,
        options: {
          sessionBudget: { costUsd: 1_000, tokens: null },
          leaseTtlMs: 60_000,
        },
      });
      const app = createApiApp({
        registerInternalRoutes: (router) =>
          registerWorkerRoutes(router, {
            ...gateway,
            // The fake model serves no MCP: the engine would wait on it.
            bootstrapClaim: (principal, { capabilities, ...request }) =>
              gateway.bootstrapClaim(principal, {
                ...request,
                capabilities: { ...capabilities, werft_mcp: undefined },
              }),
          }),
      });
      await rm(workspace, { force: true, recursive: true });
      await mkdir(workspace);
      runs += 1;
      const home = join(root, `home-${runs}`);
      await mkdir(home);
      const { generation, ...launch } = await launchSession(db, { sessionId });
      const recorded = recorder();
      const summary = await workerOn({
        bucket,
        gateway: new HttpWorkerGatewayClient({
          baseUrl: "http://gateway.test",
          credential: launch.nonce,
          fetch: async (input, init) => app.request(input, init),
          requestTimeoutMs: 5_000,
        }),
        generation,
        home,
        launch,
        logger: recorded.logger,
        repositoryTransport: () => `file://${root}`,
        sessionId,
        workspace,
        ...stamp,
      }).runLoop();
      await confirmExecutionGone(db, launch.executionId);
      return { recorded, summary };
    };
    const does = async (step: LifecycleStep) => {
      const { observed } = await fire(db, step, { sessionId });
      expect(observed?.refused).toBeNull();
      return observed?.to;
    };
    return {
      bucket,
      client,
      does,
      model,
      row: () => rowOf(db, sessionId),
      run,
      say: (message: string) => sendInput(db, principal, sessionId, message),
      workspace,
    };
  }

  test("a session whose resume failed goes on from its checkpoint once that is fixed, the change it never pushed included", async () => {
    const { bucket, client, does, model, row, run, say, workspace } =
      await sessionOnApi("resume-failed-");
    const first = await run(bucket);
    expect(first.recorded.failures).toEqual([]);
    expect((await row()).checkpointRevision).not.toBeNull();
    expect(await does("pause")).toBe("paused");
    expect(await does("resume")).toBe("resuming");

    // The api reads its checkpoints from a store that has none of them.
    const failed = await run(
      createMemoryCheckpointObjectStore({ versioned: true }),
    );
    expect(failed.summary.outcome).toBe("failed");
    expect((await row()).admissionState).toBe("recovery_required");

    expect(await does("retry_restore")).toBe("active");
    await say("go on");
    const again = await run(bucket);
    expect(again.recorded.failures).toEqual([]);
    expect(again.summary.turns).toEqual([
      { turnId: "2", status: "completed", reason: null },
    ]);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(git(["status", "--porcelain"], workspace)).toBe(" M README.md\n");
    // The engine goes on in the same conversation.
    expect(JSON.stringify(model.requests.at(-1)?.body.messages)).toContain(
      "first input",
    );
    await client.close();
  }, 180_000);

  /** The stamp of an image on another engine build, its profile digest the same. */
  const stampedOn =
    (build: RestorableRuntime) =>
    (config: WorkerConfig): ReturnType<typeof stampedUnderParagraph> => {
      const { fingerprint } = checkpointFingerprints(config);
      return (claim) => ({ ...fingerprint(claim), ...build });
    };
  // An installation that configures no image runtime.
  const unconfigured = restorableRuntimesFromEnv({});

  test.each([...CLAUDE_RESTORABLE_RUNTIMES.restorableRuntimes])(
    "with no image runtime configured, a session saved on the verified earlier engine %o and already stopped for it goes on after retry_restore",
    async (earlier) => {
      const { bucket, client, does, model, row, run, say, workspace } =
        await sessionOnApi("earlier-engine-");
      const first = await run(bucket, { stampedWith: stampedOn(earlier) });
      expect(first.recorded.failures).toEqual([]);
      const { checkpointRevision } = await row();
      expect(checkpointRevision).not.toBeNull();

      // An api that names no earlier build stops it.
      await say("go on");
      await run(bucket);
      expect(await row()).toMatchObject({
        admissionState: "recovery_required",
        checkpointRevision,
        restoreFailureReason: "incompatible_checkpoint",
      });

      // The message that met the refusal is still queued, and runs.
      expect(await does("retry_restore")).toBe("active");
      const again = await run(bucket, { restorableRuntimes: unconfigured });
      expect(again.recorded.failures).toEqual([]);
      expect(again.summary.turns).toEqual([
        { turnId: "2", status: "completed", reason: null },
      ]);
      expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
        "edited\n",
      );
      const sent = JSON.stringify(model.requests.at(-1)?.body.messages);
      expect(sent).toContain("first input");
      expect(sent).toContain("go on");
      await client.close();
    },
    180_000,
  );

  test("with no image runtime configured, a session saved on an engine nobody verified stops as before and keeps its checkpoint", async () => {
    const { bucket, client, row, run, say } =
      await sessionOnApi("unverified-engine-");
    await run(bucket, {
      stampedWith: stampedOn({ sdkVersion: "0.3.1", cliVersion: "2.1.1" }),
    });
    const { checkpointRevision } = await row();
    expect(checkpointRevision).not.toBeNull();
    const saved = bucket.keys();

    await say("go on");
    await run(bucket, { restorableRuntimes: unconfigured });
    expect(await row()).toMatchObject({
      admissionState: "recovery_required",
      checkpointRevision,
      restoreFailureReason: "incompatible_checkpoint",
    });
    expect(bucket.keys()).toEqual(saved);
    await client.close();
  }, 180_000);
});

describe("the time background work is left running", () => {
  test("the scheduler counts the thirty minutes a worker waits before it stops it", () => {
    // Neither side imports the other: a replacement waits on the
    // scheduler's number for a worker that stops by its own.
    expect(IDLE_BACKGROUND_WAIT_MS).toBe(
      OUTSIDE_TURN_CHECKPOINT.idleBackgroundGraceMs,
    );
    expect(IDLE_BACKGROUND_WAIT_MS).toBe(30 * 60_000);
  });
});

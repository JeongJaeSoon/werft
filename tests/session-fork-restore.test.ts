// A forked session's first worker, on the real engine against a fake model:
// session A runs a turn and commits a checkpoint, the copier copies it to
// session B's place, every object of A is deleted, and B's worker — the
// worker code as it is, on another config than A ran and offered A's as an
// earlier one — restores the copy on an empty volume, remembers A's
// conversation, and commits its own next checkpoint.
import { afterAll, afterEach, describe, expect, test } from "bun:test";
import { existsSync } from "node:fs";
import { mkdir, readFile, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import type {
  CheckpointRef,
  CheckpointRequestResponse,
  RegisterPendingRequest,
  RegisterPendingResponse,
  RuntimeConfig,
  WorkspaceDescriptor,
} from "@werft-ai/contracts";
import {
  CHECKPOINT_ROOT_PARENT,
  type CheckpointPointer,
  type CheckpointStore,
  createCheckpointService,
  createSessionForkCopier,
  FORK_REVISION,
  forkSessionId,
  restorePlanOnWire,
  sessionObjectPrefix,
} from "@werft-ai/platform";
import {
  type CommitCheckpoint,
  finalizeCheckpoint,
} from "@werft-ai/platform/testing/checkpoints";
import { digestParts } from "@werft-ai/runtime-codec-kit";
import {
  type CheckpointObjectStore,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import {
  createCheckpointObjectStore,
  createGitWorkspaceBundleVerifier,
  scopedCheckpointObjectStore,
} from "@werft-ai/storage";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import {
  type FakeAnthropicServer,
  startFakeAnthropicServer,
  textReply,
  toolReply,
} from "@werft-ai/testkit/fake-anthropic";
import {
  createLocalstackBucket,
  type LocalstackBucket,
  localstackEnabled,
} from "@werft-ai/testkit/localstack";
import {
  createIsolatedWorkspace,
  type IsolatedWorkspace,
} from "@werft-ai/testkit/workspace";

import {
  checkpointFingerprints,
  imageRuntime,
  workerRuntimeRegistry,
} from "../apps/worker/src/composition.ts";
import type {
  WorkerConfig,
  WorkerTimeouts,
} from "../apps/worker/src/config.ts";
import { EngineProcesses } from "../apps/worker/src/engine-processes.ts";
import { SessionCheckpoints } from "../apps/worker/src/session-checkpoints.ts";
import {
  type FakeCheckpointProtocol,
  FakeWorkerGateway,
} from "../apps/worker/src/testing/fake-gateway.ts";
import {
  WorkerHost,
  type WorkerLogger,
} from "../apps/worker/src/worker-host.ts";
import { GitWorkspace } from "../apps/worker/src/workspace.ts";
import { PARTS_NOT_FORKED } from "../packages/db/src/sessions/session-state.ts";

const MODEL = "claude-sonnet-4-5";
// A capture reads untracked files through procfs, which macOS has none of.
const procfs = existsSync("/proc/self/fd");
const codecs = { claude: imageRuntime().checkpointCodec };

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

function pointerStore(initial: CheckpointPointer | null = null) {
  let pointer = initial;
  const store: CheckpointStore = {
    async readPointer() {
      return pointer;
    },
    async listCheckpoints() {
      return [];
    },
    async listPinnedCommits() {
      return [];
    },
  };
  const commit: CommitCheckpoint = async (input) => {
    const revision = input.checkpoint.revision;
    if (pointer !== null && revision <= pointer.revision) {
      return { outcome: "conflict", currentRevision: pointer.revision };
    }
    pointer = {
      committedAt: input.now,
      manifestRef: input.checkpoint.manifest_ref,
      manifestSha256: input.checkpoint.manifest_sha256,
      manifestVersion: input.checkpoint.manifest_version ?? null,
      parentRevision: pointer?.revision ?? null,
      revision,
      turnId: null,
      versionsHeld: input.versionsHeld === true,
    };
    return { outcome: "committed", revision };
  };
  return { commit, store };
}

class ApprovingGateway extends FakeWorkerGateway {
  /** The configs the claim offers a restore besides the one it runs. */
  earlier: RuntimeConfig[] = [];

  override async bootstrapClaim(
    request: Parameters<FakeWorkerGateway["bootstrapClaim"]>[0],
  ) {
    const claimed = await super.bootstrapClaim(request);
    return this.earlier.length === 0
      ? claimed
      : { ...claimed, restore_runtime_configs: this.earlier };
  }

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

/** The checkpoint routes a worker calls, answered by the real service. */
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

function recorder() {
  const events: { event: string; fields: unknown }[] = [];
  const logger: WorkerLogger = {
    info: (event, fields) => events.push({ event, fields }),
    warn: (event, fields) => events.push({ event, fields }),
    error: (event, fields) => events.push({ event, fields }),
  };
  return { events, logger };
}

function workerOn(input: {
  bucket: CheckpointObjectStore;
  gateway: FakeWorkerGateway;
  generation: number;
  home: string;
  logger: WorkerLogger;
  sessionId: string;
  workspace: string;
}): WorkerHost {
  const { gateway, home, logger, workspace } = input;
  const config = {
    egressCredentialUrl: (server?.url ?? "").replace(/\/$/, ""),
    runtime: { claudeConfigDir: home, cwd: workspace, home },
  } as WorkerConfig;
  const engines = new EngineProcesses();
  const prepared = new GitWorkspace(workspace, ["CLAUDE.md"]);
  const prefix = sessionObjectPrefix(input.sessionId);
  return new WorkerHost({
    checkpoints: new SessionCheckpoints({
      ...checkpointFingerprints(config),
      gateway,
      instructionsCommit: () => prepared.instructionsCommit(),
      logger,
      objectPrefix: () => prefix,
      // As the object route confines a worker: its own session's prefix only.
      objects: scopedCheckpointObjectStore(input.bucket, prefix),
      workspaceRoot: workspace,
      instructionFiles: ["CLAUDE.md"],
      runtime: imageRuntime(),
    }),
    engines,
    execution: {
      bootstrapNonce: "wln_local",
      generation: input.generation,
      id: `exec-${input.sessionId.slice(0, 4)}-${input.generation}`,
    },
    gateway,
    logger,
    runtimes: workerRuntimeRegistry(config, engines),
    timeouts,
    workspace: prepared,
  });
}

async function seedRepository(root: string): Promise<WorkspaceDescriptor> {
  const origin = join(root, "origin.git");
  const seed = join(root, "seed");
  git(["init", "--quiet", "--bare", "--initial-branch=main", origin], root);
  git(["clone", "--quiet", origin, seed], root);
  await writeFile(join(seed, "README.md"), "original\n");
  git(["add", "-A"], seed);
  git(["commit", "--quiet", "-m", "seed"], seed);
  git(["push", "--quiet", "origin", "HEAD:main"], seed);
  return { repository: { id: "sample", url: origin, branch: "main" } };
}

type Bucket = {
  objects: CheckpointObjectStore;
  /** Deletes every version under the prefix, the held ones too. */
  purge(prefix: string): Promise<unknown>;
};

const localstackBuckets: LocalstackBucket[] = [];

afterAll(async () => {
  for (const bucket of localstackBuckets) await bucket.destroy();
});

// The LocalStack variant is skipped rather than left out when LocalStack is
// off, as in checkpoint-flow.test.ts.
const backends: Array<[string, boolean, () => Promise<Bucket>]> = [
  [
    "in-memory objects",
    true,
    async () => {
      const objects = createMemoryCheckpointObjectStore({ versioned: true });
      return {
        objects,
        async purge(prefix) {
          for (const entry of await objects.listVersions(prefix)) {
            await objects.purge(entry);
          }
        },
      };
    },
  ],
  [
    "LocalStack objects",
    localstackEnabled(),
    async () => {
      const bucket = await createLocalstackBucket({
        objectLock: true,
        prefix: "session-fork-it",
      });
      localstackBuckets.push(bucket);
      return {
        objects: createCheckpointObjectStore({
          bucket: bucket.bucket,
          client: bucket.s3,
        }),
        purge: bucket.deletePrefix,
      };
    },
  ],
];

for (const [name, enabled, createBucket] of backends) {
  (enabled ? describe : describe.skip)(
    `a forked session's first worker (${name})`,
    () => {
      test("restores the copied checkpoint with the source session's files and conversation, the source's objects gone, on another config than the source ran, and commits its own next one", async () => {
        isolated = await createIsolatedWorkspace({ prefix: "fork-" });
        const { home, root, workspace } = isolated;
        await rm(workspace, { force: true, recursive: true });
        await mkdir(workspace);
        const descriptor = await seedRepository(root);
        const marker = `marker-${crypto.randomUUID()}`;
        const command = procfs
          ? "printf 'edited\\n' > README.md && printf 'fresh\\n' > notes.txt"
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
            auth: { kind: "egress_token", token: `wet_${crypto.randomUUID()}` },
          },
        };
        const { objects: bucket, purge } = await createBucket();
        const serviceOf = (store: CheckpointStore) =>
          createCheckpointService({
            codecs,
            objects: bucket,
            store,
            workspaceBundles: createGitWorkspaceBundleVerifier(),
          });

        // Session A: one turn that edits a tracked file and leaves an untracked one.
        const A = crypto.randomUUID();
        const pointersA = pointerStore();
        const gatewayA = new ApprovingGateway({
          checkpoints: servedBy(serviceOf(pointersA.store), pointersA.commit),
          runtimeConfig,
          sessionId: A,
          workspace: descriptor,
        });
        gatewayA.enqueue(`edit the readme ${marker}`);
        const ranA = await workerOn({
          bucket,
          gateway: gatewayA,
          generation: 1,
          home,
          logger: recorder().logger,
          sessionId: A,
          workspace,
        }).runLoop();
        expect(ranA.turns).toEqual([
          { turnId: "1", status: "completed", reason: null },
        ]);
        const committed = gatewayA.finalized[0]?.checkpoint;
        if (committed?.manifest_version === undefined) {
          throw new Error("session A committed no versioned checkpoint");
        }

        // The copy pass, then everything of A deleted.
        const B = forkSessionId(
          { ownerId: "owner", userId: "user" },
          crypto.randomUUID(),
        );
        const outcomes: unknown[] = [];
        const pass = await createSessionForkCopier({
          codecs,
          digestParts,
          objects: bucket,
          store: {
            leavesOut: PARTS_NOT_FORKED,
            async endedOutputs() {
              return new Map();
            },
            async nextToCopy() {
              return {
                id: B,
                source: {
                  manifestRef: committed.manifest_ref,
                  manifestSha256: committed.manifest_sha256,
                  manifestVersion: committed.manifest_version as string,
                  model: MODEL,
                  revision: committed.revision,
                  runtimeProfileScheme: null,
                  sessionId: A,
                },
              };
            },
            async recordCopy(_forkId, outcome) {
              outcomes.push(outcome.status);
            },
          },
        }).pass({ budgetMs: 60_000 });
        if (pass?.outcome.status !== "copied") {
          throw new Error(`copy ended ${JSON.stringify(pass)}`);
        }
        const { checkpoint } = pass.outcome;
        await purge(sessionObjectPrefix(A));
        expect(await bucket.list(sessionObjectPrefix(A))).toEqual([]);

        // Session B: an empty volume, another home, the copied checkpoint as its
        // pointer, and a launch one generation past the copied transcript's.
        const ref: CheckpointRef = {
          revision: FORK_REVISION,
          manifest_ref: checkpoint.manifestRef,
          manifest_sha256: checkpoint.manifestSha256,
          manifest_version: checkpoint.manifestVersion,
        };
        const pointersB = pointerStore({
          committedAt: new Date(),
          manifestRef: checkpoint.manifestRef,
          manifestSha256: checkpoint.manifestSha256,
          manifestVersion: checkpoint.manifestVersion,
          parentRevision: CHECKPOINT_ROOT_PARENT,
          revision: FORK_REVISION,
          turnId: null,
          versionsHeld: true,
        });
        await rm(workspace, { force: true, recursive: true });
        await mkdir(workspace);
        const homeB = join(root, "home-b");
        await mkdir(homeB);
        // The agent's settings changed since A started: B runs another config,
        // and its claim offers the one A's checkpoint was made under, as the
        // gateway does from what the fork kept of its source.
        const gatewayB = new ApprovingGateway({
          checkpoints: servedBy(serviceOf(pointersB.store), pointersB.commit),
          runtimeConfig: { ...runtimeConfig, tools: ["Bash", "Read"] },
          sessionId: B,
          workspace: descriptor,
          restore: ref,
        });
        gatewayB.earlier = [runtimeConfig];
        gatewayB.enqueue("now say what you did");
        const recorded = recorder();
        const before = server.requests.length;
        const ranB = await workerOn({
          bucket,
          gateway: gatewayB,
          generation: checkpoint.generation + 1,
          home: homeB,
          logger: recorded.logger,
          sessionId: B,
          workspace,
        }).runLoop();

        expect(
          recorded.events.filter(
            (entry) => entry.event === "worker.checkpoint.restore_refused",
          ),
        ).toEqual([]);
        expect(ranB.turns).toEqual([
          { turnId: "1", status: "completed", reason: null },
        ]);
        // The conversation: B's first model call carries A's input and tool call.
        const first = JSON.stringify(
          server.requests.slice(before)[0]?.body.messages ?? [],
        );
        expect(first.includes(marker)).toBe(true);
        expect(first.includes("toolu_edit")).toBe(true);
        // The files: the uncommitted edit, and the untracked file where captured.
        expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
          "edited\n",
        );
        if (procfs) {
          expect(await readFile(join(workspace, "notes.txt"), "utf8")).toBe(
            "fresh\n",
          );
        }
        // Its own next checkpoint, through the service's ordinary finalize.
        expect(gatewayB.finalized[0]?.checkpoint?.revision).toBe(
          FORK_REVISION + 1,
        );
      }, 180_000);
    },
  );
}

import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { createHash, randomBytes } from "node:crypto";
import { existsSync } from "node:fs";
import * as fsPromises from "node:fs/promises";
import {
  lstat,
  mkdir,
  mkdtemp,
  readdir,
  readFile,
  realpath,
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
  CheckpointRequestResponse,
  RestorePlanRequest,
  RestorePlanResponse,
} from "@werft-ai/contracts";
import {
  type CheckpointCodec,
  type CheckpointManifest,
  type CheckpointPreparation,
  DEFAULT_MAX_MANIFEST_BYTES,
  DEFAULT_MAX_MANIFEST_OBJECTS,
  type ImageRuntime,
  ignoredPathsKey,
  isRestoreRefusedReason,
  MAX_TRANSCRIPT_PART_BYTES,
  ObjectIntegrityError,
  type ObjectRef,
  type RuntimeFingerprint,
  readCheckpointSizeRefusal,
  readGitBundleHeader,
  type TranscriptMirror,
  type TranscriptRevision,
  transcriptWarnBytes,
  WorkerGatewayRequestError,
} from "@werft-ai/runtime-core";
import { realRuntimeFor } from "@werft-ai/runtime-registry/testing";
import {
  createMemoryCheckpointObjectStore,
  type MemoryCheckpointObjectStore,
} from "@werft-ai/testkit/checkpoint-objects";
import { isolatedGit } from "@werft-ai/testkit/git";

import { fetchBranchInstructions } from "./branch-instructions.ts";
import type { CaptureRefusal } from "./checkpoint.ts";
import { stageCheckpointBundle } from "./checkpoint-restore.ts";
import {
  RestoreRefused,
  SessionCheckpoints,
  type SessionCheckpointsOptions,
} from "./session-checkpoints.ts";
import {
  FakeWorkerGateway,
  type FakeWorkerGatewayOptions,
} from "./testing/fake-gateway.ts";
import type { WorkerLogger } from "./worker-host.ts";
import {
  WorkerStartup,
  type WorkerStartupDeps,
} from "./worker-host-startup.ts";
import { releaseReason } from "./worker-host-types.ts";
import { GitWorkspace } from "./workspace.ts";
import type {
  UntrackedCapture,
  WorkspaceCaptureResult,
} from "./workspace-capture.ts";
import {
  captureWorkspace,
  DEFAULT_WORKSPACE_CAPTURE_LIMITS,
} from "./workspace-capture.ts";

type UntrackedBody = { bytes: Uint8Array; executable: boolean; path: string };

/**
 * `files` as a capture hands them on, each one part: the first file of each
 * content is written under `root`, where the publisher reads what it uploads.
 */
async function placed(
  root: string,
  files: readonly UntrackedBody[],
): Promise<UntrackedCapture[]> {
  const written = new Set<string>();
  const out: UntrackedCapture[] = [];
  for (const file of files) {
    const digest = sha256(file.bytes);
    if (!written.has(digest)) {
      written.add(digest);
      await mkdir(join(root, file.path, ".."), { recursive: true });
      await writeFile(join(root, file.path), file.bytes, {
        mode: file.executable ? 0o755 : 0o644,
      });
    }
    out.push({
      bytes: file.bytes.byteLength,
      executable: file.executable,
      parts: [{ bytes: file.bytes.byteLength, offset: 0, sha256: digest }],
      path: file.path,
    });
  }
  return out;
}

const claude = realRuntimeFor("claude_agent_sdk");
const claudeCheckpointCodec = claude.checkpointCodec;
/** The build this image runs, short of a profile. */
const {
  profileDigestScheme: _scheme,
  restorableSchemes: _restorable,
  ...engineBuild
}: ImageRuntime = JSON.parse(claude.imageFingerprint());
/** What the transcript mirror a fresh plan opens does beyond `TranscriptMirror`. */
type CapturingMirror = TranscriptMirror & {
  captureRevision(key: {
    projectKey: string;
    sessionId: string;
  }): Promise<TranscriptRevision | null>;
  transcriptSizes(
    sessionId: string,
  ): Promise<Array<{ bytes: number; key: string }> | null>;
};
const runtime: RuntimeFingerprint = {
  ...engineBuild,
  profileSha256: "a".repeat(64),
};
/** FakeWorkerGateway's default session. */
const SESSION = "11111111-1111-4111-8111-111111111111";
const resume = "engine-session-1";
const ready: CheckpointPreparation = {
  status: "ready",
  checkpoint: {
    engine: engineBuild.engine,
    resume,
    sdkVersion: engineBuild.sdkVersion,
  },
};
const root = { projectKey: "-workspace", sessionId: resume };

let scratch: string;
let workspace: string;
const git = isolatedGit(() => scratch);

/** The reasons of the `workspace_reuse_declined` metric lines. */
const declines = (lines: ReadonlyArray<{ fields?: unknown }>) =>
  lines.flatMap(({ fields }) => {
    const line = fields as { metric?: string; reason?: string } | undefined;
    return line?.metric === "workspace_reuse_declined" ? [line.reason] : [];
  });

beforeEach(async () => {
  scratch = await mkdtemp(join(tmpdir(), "94s-246-publish-"));
  workspace = join(scratch, "workspace");
  await mkdir(workspace);
  await git(workspace, "init", "--quiet", "--initial-branch=main");
  await writeFile(join(workspace, "README.md"), "hello\n");
  await git(workspace, "add", "--all");
  await git(workspace, "commit", "--quiet", "-m", "first");
});

afterEach(async () => {
  await rm(scratch, { force: true, recursive: true });
});

type Logged = { event: string; fields: Record<string, unknown> | undefined };

function harness(
  options: {
    gateway?: FakeWorkerGateway;
    objects?: MemoryCheckpointObjectStore;
    captureWorkspace?: ConstructorParameters<
      typeof SessionCheckpoints
    >[0]["captureWorkspace"];
    fingerprint?:
      | RuntimeFingerprint
      | ((claim: BootstrapClaimResponse) => RuntimeFingerprint);
    earlierSchemeFingerprints?: (
      claim: BootstrapClaimResponse,
    ) => RuntimeFingerprint[];
    instructionsCommit?: () => string | null;
    refreshInstructions?: SessionCheckpointsOptions["refreshInstructions"];
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    random?: () => number;
    engineStateDir?: string;
    transcriptLimits?: { partBytes: number; totalBytes: number };
    outputLimits?: {
      maxFileBytes: number;
      maxFiles: number;
      maxTotalBytes: number;
    };
    codec?: CheckpointCodec;
    uploadBytesInFlight?: number;
    mayName?: (path: string) => boolean;
  } = {},
) {
  const gateway = options.gateway ?? new FakeWorkerGateway();
  const { fingerprint } = options;
  const objects = options.objects ?? createMemoryCheckpointObjectStore();
  const infos: Logged[] = [];
  const warnings: Logged[] = [];
  const errors: Logged[] = [];
  const logger: WorkerLogger = {
    info: (event, fields) => infos.push({ event, fields }),
    warn: (event, fields) => warnings.push({ event, fields }),
    error: (event, fields) => errors.push({ event, fields }),
  };
  const port = new SessionCheckpoints({
    ...(options.earlierSchemeFingerprints === undefined
      ? {}
      : { earlierSchemeFingerprints: options.earlierSchemeFingerprints }),
    fingerprint: (claim) =>
      typeof fingerprint === "function"
        ? fingerprint(claim)
        : (fingerprint ?? runtime),
    gateway,
    logger,
    now: () => new Date("2026-09-23T00:00:00.000Z"),
    objectPrefix: () => `sessions/${SESSION}/`,
    objects,
    workspaceRoot: workspace,
    instructionFiles: ["AGENTS.md", "CLAUDE.md"],
    runtime: {
      checkpointCodec: options.codec ?? claudeCheckpointCodec,
      openTranscriptStore: claude.openTranscriptStore,
      transcriptsDirectory: claude.transcriptsDirectory,
    },
    ...(options.captureWorkspace === undefined
      ? {}
      : { captureWorkspace: options.captureWorkspace }),
    ...(options.instructionsCommit === undefined
      ? {}
      : { instructionsCommit: options.instructionsCommit }),
    ...(options.refreshInstructions === undefined
      ? {}
      : { refreshInstructions: options.refreshInstructions }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.random === undefined ? {} : { random: options.random }),
    ...(options.engineStateDir === undefined
      ? {}
      : { engineStateDir: options.engineStateDir }),
    ...(options.transcriptLimits === undefined
      ? {}
      : { transcriptLimits: options.transcriptLimits }),
    ...(options.outputLimits === undefined
      ? {}
      : { outputLimits: options.outputLimits }),
    ...(options.uploadBytesInFlight === undefined
      ? {}
      : { uploadBytesInFlight: options.uploadBytesInFlight }),
    ...(options.mayName === undefined ? {} : { mayName: options.mayName }),
  });
  return { errors, gateway, infos, logger, objects, port, warnings };
}

async function claimOf(
  gateway: FakeWorkerGateway,
  generation = gateway instanceof PlanningGateway ? 2 : 1,
): Promise<BootstrapClaimResponse> {
  return gateway.bootstrapClaim({
    execution_id: `execution-${generation}`,
    execution_generation: generation,
    credential: { kind: "launch_nonce", nonce: "nonce" },
  });
}

function scopeOf(claim: BootstrapClaimResponse) {
  return {
    session_id: claim.session_id,
    turn_id: "turn-1",
    attempt_id: claim.attempt_id,
    lease_epoch: claim.lease_epoch,
    execution_generation: claim.execution_generation,
    auth_revision: claim.auth_revision,
  };
}

async function opened(h: ReturnType<typeof harness>) {
  const claim = await claimOf(h.gateway);
  const plan = await h.port.restorePlan(claim, new AbortController().signal);
  if (plan.mode !== "new" || plan.sessionStore === undefined) {
    throw new Error("expected a fresh plan with a mirror");
  }
  return { claim, mirror: plan.sessionStore as TranscriptMirror };
}

function sha256(bytes: Uint8Array): string {
  return createHash("sha256").update(bytes).digest("hex");
}

describe("SessionCheckpoints", () => {
  test("waits out an object store outage before opening a fresh transcript generation", async () => {
    let elapsed = 0;
    const h = harness({
      sleep: async (ms) => {
        elapsed += ms;
      },
    });
    const list = h.objects.list.bind(h.objects);
    h.objects.list = async (prefix) => {
      if (elapsed < 7_000) throw answered(503);
      return list(prefix);
    };

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    expect(plan.mode).toBe("new");
    expect(elapsed).toBe(7_000);
    expect(h.errors).toEqual([]);
    expect(h.warnings).toEqual(
      [1, 2, 4].map((seconds, retries) => ({
        event: "worker.checkpoint.store_unavailable",
        fields: {
          reason: "status 503",
          retries,
          retry_in_ms: seconds * 1_000,
          execution_generation: 1,
        },
      })),
    );
  });

  // The wait is not endless: the startup budget stops the worker, and the
  // stop names the budget alone, so the wait's own last line says the cause.
  test("an object store that never answers ends the wait when the startup budget stops the worker, with one error line of what the store last said", async () => {
    // As the egress proxy words an object store the installation has not
    // judged yet (its 503 body's Message, which the S3 client hands on).
    const unjudged =
      "object_store_unjudged: the installation has not judged the object store's address yet, so the call was not sent; retry in a few seconds";
    const budget = new AbortController();
    let elapsed = 0;
    const h = harness({
      sleep: async (ms) => {
        elapsed += ms;
        if (elapsed >= 60_000) budget.abort();
      },
    });
    h.objects.list = async () => {
      throw Object.assign(new Error(unjudged), {
        $metadata: { httpStatusCode: 503 },
      });
    };

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), budget.signal),
    ).rejects.toThrow();

    expect(
      h.warnings.map(({ event, fields }) => [
        event,
        fields?.reason,
        fields?.retry_in_ms,
      ]),
    ).toEqual(
      [1, 2, 4, 8, 16, 30].map((seconds) => [
        "worker.checkpoint.store_unavailable",
        unjudged,
        seconds * 1_000,
      ]),
    );
    expect(h.errors).toEqual([
      {
        event: "worker.checkpoint.store_wait_ended",
        fields: { reason: unjudged, tries: 6 },
      },
    ]);
  });

  test("keeps a fresh engine's transcripts on the workspace volume, not in HOME", async () => {
    const config = join(scratch, "home", ".claude");
    const h = harness({ engineStateDir: config });

    await opened(h);

    const projects = join(config, "projects");
    expect((await lstat(projects)).isSymbolicLink()).toBe(true);
    expect(await realpath(projects)).toStartWith(
      join(await realpath(workspace), ".git", "werft-transcripts-"),
    );
    // A directory of its own is left where it is.
    const own = join(scratch, "own-home", ".claude");
    await mkdir(join(own, "projects"), { recursive: true });
    await opened(harness({ engineStateDir: own }));
    expect((await lstat(join(own, "projects"))).isDirectory()).toBe(true);
  });

  test("publishes the workspace, the pinned transcript and a manifest under the key it was handed", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    await writeFile(join(workspace, "README.md"), "edited\n");

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).not.toBeNull();
    if (ref === null) return;
    expect(h.warnings).toEqual([]);
    const [request] = h.gateway.checkpointRequests;
    expect(request?.preparation).toEqual({ status: "ready" });
    expect(request?.turn_id).toBe("turn-1");
    const bytes = await h.objects.get(ref.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    expect(sha256(bytes)).toBe(ref.manifest_sha256);
    const manifest = claudeCheckpointCodec.decode(bytes);
    expect(manifest.revision).toBe(ref.revision);
    expect(manifest.sessionId).toBe(claim.session_id);
    expect(manifest.resume).toBe(resume);
    expect(manifest.runtime).toEqual(runtime);
    expect(manifest.cwd).toBe(workspace);
    const directory = ref.manifest_ref.slice(
      0,
      ref.manifest_ref.lastIndexOf("/") + 1,
    );
    const bundle = manifest.workspace.bundle;
    expect(bundle.key.startsWith(directory)).toBe(true);
    const stored = await h.objects.get(bundle.key);
    if (stored === undefined) throw new Error("bundle missing");
    expect(sha256(stored)).toBe(bundle.sha256);
    expect(stored.byteLength).toBe(bundle.bytes);
    // The capture commits the edit on top of HEAD; HEAD itself is untouched.
    expect(manifest.workspace.gitCommit).not.toBe(
      (await git(workspace, "rev-parse", "HEAD")).trim(),
    );
    expect(manifest.transcripts.root.parts).toHaveLength(1);
    const part = manifest.transcripts.root.parts[0];
    if (part === undefined) throw new Error("part missing");
    const partBytes = await h.objects.get(part.key);
    expect(partBytes === undefined ? null : sha256(partBytes)).toBe(
      part.sha256,
    );
  });

  test("carries the worker state a parked turn hands it into the manifest, and none otherwise", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const workerState = {
      pendingApprovals: [
        {
          input: { command: "rm -rf build" },
          inputHash: "f".repeat(64),
          kind: "permission" as const,
          requestId: "req_1",
          tool: "Bash",
          toolCallId: "toolu_1",
        },
      ],
    };

    const parked = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      workerState,
    });
    await writeFile(join(workspace, "README.md"), "edited again\n");
    const plain = await h.port.capture(ready, {
      scope: { ...scopeOf(claim), turn_id: "turn-2" },
      recheck: async () => ready,
    });

    const decoded = await Promise.all(
      [parked, plain].map(async (ref) => {
        const bytes =
          ref === null ? undefined : await h.objects.get(ref.manifest_ref);
        if (bytes === undefined) throw new Error("manifest missing");
        return claudeCheckpointCodec.decode(bytes);
      }),
    );
    expect(decoded[0]?.workerState).toEqual(workerState);
    expect(decoded[1] !== undefined && "workerState" in decoded[1]).toBe(false);
  });

  test("writes where a capture outside a turn's end was taken into the manifest, and nothing at a turn's end", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const between = await h.port.capture(ready, {
      scope: { ...scopeOf(claim), turn_id: null },
      recheck: async () => ready,
      captureKind: "between_turns",
    });
    await writeFile(join(workspace, "README.md"), "edited once more\n");
    const atEnd = await h.port.capture(ready, {
      scope: { ...scopeOf(claim), turn_id: "turn-2" },
      recheck: async () => ready,
    });

    const decoded = await Promise.all(
      [between, atEnd].map(async (ref) => {
        const bytes =
          ref === null ? undefined : await h.objects.get(ref.manifest_ref);
        if (bytes === undefined) throw new Error("manifest missing");
        return claudeCheckpointCodec.decode(bytes);
      }),
    );
    expect(decoded[0]?.captureKind).toBe("between_turns");
    expect(decoded[1] !== undefined && "captureKind" in decoded[1]).toBe(false);
  });

  test("uploads the bundle from a file in chunks, and leaves no spool behind", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    // Incompressible, so the bundle spans many reads of the file.
    await writeFile(join(workspace, "noise.bin"), randomBytes(512 * 1024));
    await git(workspace, "add", "noise.bin");
    await git(workspace, "commit", "--quiet", "-m", "noise");

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    if (ref === null) throw new Error(`nothing published: ${h.warnings}`);
    const bytes = await h.objects.get(ref.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    const { bundle } = claudeCheckpointCodec.decode(bytes).workspace;
    expect(bundle.bytes).toBeGreaterThan(512 * 1024);
    const [write, ...others] = h.objects
      .streamedWrites()
      .filter(({ key }) => key === bundle.key);
    expect(others).toEqual([]);
    expect(write?.chunks.length).toBeGreaterThan(1);
    expect(Math.max(...(write?.chunks ?? []))).toBeLessThanOrEqual(64 * 1024);
    expect(write?.chunks.reduce((total, size) => total + size, 0)).toBe(
      bundle.bytes,
    );
    expect(
      (await readdir(join(workspace, ".git"))).filter((name) =>
        name.startsWith("werft-"),
      ),
    ).toEqual([]);
  });

  test("a second publish of the same revision number never overwrites the first", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const context = { scope: scopeOf(claim), recheck: async () => ready };

    const first = await h.port.capture(ready, context);
    const second = await h.port.capture(ready, context);

    expect(first?.revision).toBe(second?.revision as number);
    expect(first?.manifest_ref).not.toBe(second?.manifest_ref as string);
  });

  test("reports a refusal to the gateway and commits nothing", async () => {
    const h = harness();
    const { claim } = await opened(h);

    const ref = await h.port.capture(
      { status: "rejected", reason: "tool_in_flight", detail: "Bash running" },
      { scope: scopeOf(claim), recheck: async () => ready },
    );

    expect(ref).toBeNull();
    expect(h.gateway.checkpointRequests.map((r) => r.preparation)).toEqual([
      { status: "rejected", reason: "tool_in_flight", detail: "Bash running" },
    ]);
    expect(h.objects.keys().some((key) => key.includes("/checkpoints/"))).toBe(
      false,
    );
  });

  test("uploads nothing when the gateway answers blocked", async () => {
    const gateway = new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async () => ({
          status: "blocked",
          reason: "mirror_error",
          detail: "an earlier batch was dropped",
        }),
        restorePlan: async () => ({ status: "none" }),
      },
    });
    const h = harness({ gateway });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).toBeNull();
    expect(h.objects.keys().some((key) => key.includes("/checkpoints/"))).toBe(
      false,
    );
    // The gateway made that call itself; nothing is reported back to it.
    expect(
      h.gateway.checkpointRequests.map((request) => request.preparation),
    ).toEqual([{ status: "ready" }]);
  });

  test("a workspace the capture refuses fails the publish before the manifest", async () => {
    const h = harness({
      captureWorkspace: async () => ({
        status: "refused",
        reason: "the checkout is shallow",
      }),
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).toBeNull();
    expect(h.warnings).toEqual([
      {
        event: "worker.checkpoint.failed",
        fields: expect.objectContaining({
          stage: "workspace",
          reason: "the checkout is shallow",
          revision: 0,
        }),
      },
    ]);
    expect(h.objects.keys().some((key) => key.endsWith("manifest.json"))).toBe(
      false,
    );
  });

  test("a transcript batch that failed to mirror keeps the manifest back", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    h.objects.failWrites(1);
    await expect(
      mirror.append(root, [{ type: "user", uuid: "u2", message: "lost" }]),
    ).rejects.toThrow("Injected");

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).toBeNull();
    expect(h.warnings[0]?.fields).toMatchObject({ stage: "transcript" });
    expect(h.objects.keys().some((key) => key.endsWith("manifest.json"))).toBe(
      false,
    );
    // Recorded as the blocking reason before the turn can finish without it.
    expect(h.gateway.checkpointRequests.at(-1)?.preparation).toEqual({
      status: "rejected",
      reason: "mirror_error",
      detail:
        "a transcript batch failed to mirror and has not been written since",
    });
  });

  test("an unsettled mirror is recorded even when the publish stopped for another reason", async () => {
    const h = harness({
      captureWorkspace: async () => ({
        status: "refused",
        reason: "the checkout is shallow",
      }),
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    h.objects.failWrites(1);
    await expect(
      mirror.append(root, [{ type: "user", uuid: "u2", message: "lost" }]),
    ).rejects.toThrow("Injected");

    expect(
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      }),
    ).toBeNull();

    expect(h.gateway.checkpointRequests.at(-1)?.preparation).toMatchObject({
      status: "rejected",
      reason: "mirror_error",
    });
  });

  test("a mirror error the run reports is recorded however early the publish stopped", async () => {
    const h = harness({
      captureWorkspace: async () => ({
        status: "refused",
        reason: "bundle too large",
      }),
    });
    const { claim } = await opened(h);

    expect(
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ({
          status: "rejected",
          reason: "mirror_error",
          detail: "late loss",
        }),
      }),
    ).toBeNull();

    expect(
      h.gateway.checkpointRequests.map((request) => request.preparation),
    ).toEqual([
      { status: "ready" },
      { status: "rejected", reason: "mirror_error", detail: "late loss" },
    ]);
  });

  test("a lost mirror the gateway could not be told about fails the capture", async () => {
    const gateway = new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async (request) => {
          if (request.preparation.status === "rejected") {
            throw new WorkerGatewayRequestError(503, null, "restarting", true);
          }
          return {
            status: "ready",
            revision: 0,
            manifest_ref: `sessions/${SESSION}/checkpoints/0000000000/att_fake/0123456789abcdef0123456789abcdef/manifest.json`,
          };
        },
        restorePlan: async () => ({ status: "none" }),
      },
    });
    const h = harness({ gateway });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const context = {
      scope: scopeOf(claim),
      recheck: async (): Promise<CheckpointPreparation> => ({
        status: "rejected",
        reason: "mirror_error",
        detail: "Transcript mirror dropped a root batch",
      }),
    };

    await expect(h.port.capture(ready, context)).rejects.toThrow(
      "did not record it",
    );
    // The engine's own verdict takes the same path.
    await expect(
      h.port.capture(await context.recheck(), context),
    ).rejects.toThrow("did not record it");
    // An advisory refusal is no way around it: the mirror error the run
    // reports since is still recorded before the turn can close.
    await expect(
      h.port.capture(
        { status: "rejected", reason: "tool_in_flight", detail: "x" },
        context,
      ),
    ).rejects.toThrow("did not record it");
    // One that does not land, with the mirror whole, is only logged.
    expect(
      await h.port.capture(
        { status: "rejected", reason: "tool_in_flight", detail: "x" },
        { ...context, recheck: async () => ready },
      ),
    ).toBeNull();
  });

  test("an upload that fails leaves no manifest naming what is missing", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    // The bundle is the first write of the publish.
    h.objects.failWrites(1);

    expect(
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      }),
    ).toBeNull();

    expect(h.warnings[0]?.fields).toMatchObject({ category: "error" });
    expect(h.objects.keys().some((key) => key.includes("/checkpoints/"))).toBe(
      false,
    );
  });

  test("a mirror error raised while it uploaded keeps the manifest back", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ({
        status: "rejected",
        reason: "mirror_error",
        detail: "Transcript mirror dropped a root batch",
      }),
    });

    expect(ref).toBeNull();
    expect(h.warnings[0]?.fields).toMatchObject({
      stage: "transcript",
      reason: "Transcript mirror dropped a root batch",
    });
    expect(h.gateway.checkpointRequests.at(-1)?.preparation).toEqual({
      status: "rejected",
      reason: "mirror_error",
      detail: "Transcript mirror dropped a root batch",
    });
  });

  test("a key that already holds another manifest is a failure, not an overwrite", async () => {
    const objects = createMemoryCheckpointObjectStore();
    const manifestRef =
      "sessions/11111111-1111-4111-8111-111111111111/checkpoints/0000000000/att_fake/0123456789abcdef0123456789abcdef/manifest.json";
    await objects.putImmutable(manifestRef, new TextEncoder().encode("{}"));
    const gateway = new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async (): Promise<CheckpointRequestResponse> => ({
          status: "ready",
          revision: 0,
          manifest_ref: manifestRef,
        }),
        restorePlan: async () => ({ status: "none" }),
      },
    });
    const h = harness({ gateway, objects });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).toBeNull();
    expect(h.warnings[0]?.fields).toMatchObject({
      stage: "manifest",
      manifest_ref: manifestRef,
    });
    expect(new TextDecoder().decode(await objects.get(manifestRef))).toBe("{}");
  });

  test("refuses a manifest key outside the session it mirrors", async () => {
    const gateway = new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async (): Promise<CheckpointRequestResponse> => ({
          status: "ready",
          revision: 0,
          manifest_ref: "sessions/other/checkpoints/x/manifest.json",
        }),
        restorePlan: async () => ({ status: "none" }),
      },
    });
    const h = harness({ gateway });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    expect(
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      }),
    ).toBeNull();
    expect(h.warnings[0]?.fields).toMatchObject({ stage: "request" });
    expect(h.objects.keys().some((key) => key.includes("/checkpoints/"))).toBe(
      false,
    );
  });

  test("a gateway that says the attempt lost the session is thrown, not logged", async () => {
    const lost = new WorkerGatewayRequestError(
      409,
      "STALE_EPOCH",
      "stale",
      false,
    );
    const gateway = new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async (_request: CheckpointRequest) => {
          throw lost;
        },
        restorePlan: async () => ({ status: "none" }),
      },
    });
    const h = harness({ gateway });
    const { claim } = await opened(h);

    await expect(
      h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      }),
    ).rejects.toBe(lost);
    await expect(
      h.port.capture(
        { status: "rejected", reason: "tool_in_flight", detail: "x" },
        { scope: scopeOf(claim), recheck: async () => ready },
      ),
    ).rejects.toBe(lost);
  });

  test("binds the mirror to the claim's generation and reports when it last wrote", async () => {
    const h = harness();
    expect(h.port.mirror()).toBeUndefined();
    const { mirror } = await opened(h);
    expect(h.port.mirror()).toEqual({ persistedAt: null });

    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    expect(h.port.mirror()?.persistedAt).toBeInstanceOf(Date);
    expect(
      h.objects
        .keys()
        .every((key) =>
          key.startsWith(
            "sessions/11111111-1111-4111-8111-111111111111/transcripts/",
          ),
        ),
    ).toBe(true);
  });

  test("logs how long each stage of a publish took", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    if (ref === null) throw new Error("nothing published");
    const published = h.infos.find(
      ({ event }) => event === "worker.checkpoint.published",
    );
    const stages = published?.fields?.durations_ms as Record<string, number>;
    expect(Object.keys(stages).sort()).toEqual([
      "attribution_check",
      "attribution_repair",
      "bundle_upload",
      "chain",
      "git",
      "limit",
      "manifest",
      "recheck",
      "request",
      "shorten",
      "transcript",
      "untracked_upload",
    ]);
    for (const ms of Object.values(stages)) {
      expect(ms).toBeGreaterThanOrEqual(0);
    }
    expect(published?.fields?.total_ms).toBeGreaterThanOrEqual(
      Math.max(...Object.values(stages)),
    );
    const result = h.infos.find(
      ({ event }) => event === "worker.checkpoint.result",
    );
    expect(result?.fields).toMatchObject({
      message: "Checkpoint capture finished",
      operation: "checkpoint_capture",
      outcome: "succeeded",
      reason_code: "none",
      duration_ms: expect.any(Number),
      durations_ms: expect.any(Object),
      put_count: 2,
      uploaded_bytes: expect.any(Number),
      manifest_bytes: expect.any(Number),
      reused_count: 0,
      conflict_count: 0,
    });
    expect(result?.fields).not.toHaveProperty("manifest_ref");
    expect(JSON.stringify(result)).not.toContain("sessions/");
  });

  test("remembers how long the last capture that reached its publish took, and none that the run refused", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const context = { scope: scopeOf(claim), recheck: async () => ready };

    await h.port.capture(
      { status: "rejected", reason: "tool_in_flight", detail: "Bash running" },
      context,
    );
    expect(h.port.lastCaptureMs()).toBeUndefined();

    if ((await h.port.capture(ready, context)) === null) {
      throw new Error("nothing published");
    }
    const result = h.infos
      .filter(({ event }) => event === "worker.checkpoint.result")
      .at(-1);
    expect(h.port.lastCaptureMs()).toBe(result?.fields?.duration_ms as number);
  });

  test("judges the workspace it would capture, without writing to it", async () => {
    const h = harness();
    await opened(h);
    expect(await h.port.workspaceRefused()).toBeUndefined();

    await mkdir(join(workspace, "vendor/lib"), { recursive: true });
    await writeFile(join(workspace, "vendor/lib/x"), "x\n");
    await git(join(workspace, "vendor/lib"), "init", "--quiet");
    const before = await git(workspace, "status", "--porcelain");
    expect(await h.port.workspaceRefused()).toMatch(
      /^untracked vendor\/lib\/ is a nested repository/,
    );
    expect(await git(workspace, "status", "--porcelain")).toBe(before);
  });

  test("a failed publish logs the stages it reached, up to the one that failed", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    expect(
      await h.port.capture(
        { ...ready, checkpoint: { ...ready.checkpoint, resume: "elsewhere" } },
        { scope: scopeOf(claim), recheck: async () => ready },
      ),
    ).toBeNull();

    expect(h.warnings[0]).toMatchObject({
      event: "worker.checkpoint.failed",
      fields: { stage: "transcript" },
    });
    expect(
      Object.keys(h.warnings[0]?.fields?.durations_ms as object).sort(),
    ).toEqual([
      "attribution_check",
      "attribution_repair",
      "bundle_upload",
      "chain",
      "git",
      "limit",
      "request",
      "shorten",
      "transcript",
      "untracked_upload",
    ]);
    expect(
      h.infos.find(({ event }) => event === "worker.checkpoint.result"),
    ).toMatchObject({
      fields: {
        operation: "checkpoint_capture",
        outcome: "refused",
        reason_code: "transcript",
        put_count: 1,
        manifest_bytes: 0,
      },
    });
  });

  test("an approval wait's failed capture stays told apart from the turn end's capture that follows", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    expect(
      await h.port.capture(
        { ...ready, checkpoint: { ...ready.checkpoint, resume: "elsewhere" } },
        {
          scope: scopeOf(claim),
          recheck: async () => ready,
          point: "approval_wait",
        },
      ),
    ).toBeNull();
    expect(
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      }),
    ).not.toBeNull();

    expect(
      h.warnings.filter(({ event }) => event === "worker.checkpoint.failed"),
    ).toEqual([
      expect.objectContaining({
        fields: expect.objectContaining({
          point: "approval_wait",
          stage: "transcript",
        }),
      }),
    ]);
    expect(
      h.infos
        .filter(({ event }) => event === "worker.checkpoint.result")
        .map(({ fields }) => [fields?.point, fields?.outcome]),
    ).toEqual([
      ["approval_wait", "refused"],
      ["turn_end", "succeeded"],
    ]);
    // What the capture logs on its way says where it ran, too.
    expect(
      h.infos.find(({ event }) => event === "worker.checkpoint.published")
        ?.fields?.point,
    ).toBe("turn_end");
  });

  test("a capture's report that does not land names its point", async () => {
    const h = harness();
    const { claim } = await opened(h);
    h.gateway.requestCheckpoint = async () => {
      throw new Error("connection reset");
    };

    expect(
      await h.port.capture(
        { status: "rejected", reason: "tool_in_flight", detail: "busy" },
        {
          scope: scopeOf(claim),
          recheck: async () => ready,
          point: "approval_wait",
        },
      ),
    ).toBeNull();

    expect(
      h.warnings.find(
        ({ event }) => event === "worker.checkpoint.report_failed",
      )?.fields,
    ).toMatchObject({ point: "approval_wait", reason: "connection reset" });
  });
});

describe("a publish that fails for a reason other than the mirror", () => {
  const manifestRef = `sessions/${SESSION}/checkpoints/0000000000/att_fake/0123456789abcdef0123456789abcdef/manifest.json`;
  const directory = manifestRef.slice(0, manifestRef.lastIndexOf("/") + 1);
  const bundle = new TextEncoder().encode("bundle bytes");
  const captured =
    (
      untracked: readonly UntrackedBody[] = [],
      ignored: { count: number; paths: string[] } = { count: 0, paths: [] },
    ) =>
    async (input: {
      bundlePath: string;
      root: string;
    }): Promise<WorkspaceCaptureResult> => {
      await writeFile(input.bundlePath, bundle);
      return {
        status: "captured",
        capture: {
          bundle: {
            bytes: bundle.byteLength,
            incremental: false,
            path: input.bundlePath,
            sha256: sha256(bundle),
            tips: [],
          },
          fingerprint: "f".repeat(64),
          gitCommit: "c".repeat(40),
          headCommit: "c".repeat(40),
          ignored,
          sources: [],
          untracked: await placed(input.root, untracked),
        },
      };
    };
  // Long paths nest, so the one file written to disk has names it may take.
  const untrackedFiles = (count: number, pathBytes = 8) =>
    Array.from({ length: count }, (_, index) => ({
      bytes: new TextEncoder().encode("same bytes"),
      executable: false,
      path: `${"d/".repeat(Math.max(0, (pathBytes - 8) / 2))}${String(index).padStart(8, "0")}.txt`,
    }));
  /** Hands out `handed` for a ready request and records every refusal. */
  const handing = (
    handed = manifestRef,
    ready: () => Promise<void> = async () => {},
  ) =>
    new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async (request) => {
          if (request.preparation.status === "rejected") {
            return {
              status: "blocked",
              reason: request.preparation.reason,
              detail: request.preparation.detail,
            };
          }
          await ready();
          return { status: "ready", revision: 0, manifest_ref: handed };
        },
        restorePlan: async () => ({ status: "none" }),
      },
    });

  type Case = {
    stage: string;
    options: () => Promise<Parameters<typeof harness>[0]>;
    mirrored?: false;
    failWrites?: number;
    /** The publisher reads the untracked files back, which needs procfs. */
    reads?: true;
  };
  const cases: Array<[string, Case]> = [
    [
      "a workspace the capture refuses",
      {
        stage: "workspace",
        options: async () => ({
          captureWorkspace: async () => ({
            status: "refused",
            reason: "an untracked file's name is not valid UTF-8",
          }),
        }),
      },
    ],
    [
      "an upload key that already holds other bytes",
      {
        stage: "upload",
        options: async () => {
          const objects = createMemoryCheckpointObjectStore();
          await objects.putImmutable(
            `${directory}workspace-${sha256(bundle)}.bundle`,
            new TextEncoder().encode("other bytes"),
          );
          return {
            captureWorkspace: captured(),
            gateway: handing(),
            objects,
          };
        },
      },
    ],
    [
      "a manifest naming more objects than the control plane reads",
      {
        stage: "manifest",
        options: async () => ({
          captureWorkspace: captured(untrackedFiles(20_000)),
        }),
        reads: true,
      },
    ],
    [
      "a manifest larger than the control plane reads",
      {
        stage: "manifest",
        options: async () => ({
          captureWorkspace: captured(untrackedFiles(15_000, 600)),
        }),
        reads: true,
      },
    ],
    [
      "a manifest key that already holds another manifest",
      {
        stage: "manifest",
        options: async () => {
          const objects = createMemoryCheckpointObjectStore();
          await objects.putImmutable(
            manifestRef,
            new TextEncoder().encode("{}"),
          );
          return {
            captureWorkspace: captured(),
            gateway: handing(),
            objects,
          };
        },
      },
    ],
    [
      "a manifest key outside the session",
      {
        stage: "request",
        options: async () => ({
          gateway: handing("sessions/other/checkpoints/x/manifest.json"),
        }),
      },
    ],
    [
      "an engine session with nothing mirrored",
      {
        stage: "transcript",
        mirrored: false,
        options: async () => ({ captureWorkspace: captured() }),
      },
    ],
    [
      "a store that fails an upload",
      {
        stage: "publish",
        failWrites: 1,
        options: async () => ({ captureWorkspace: captured() }),
      },
    ],
    [
      "a gateway that cannot hand out a key",
      {
        stage: "request",
        options: async () => ({
          gateway: handing(manifestRef, async () => {
            throw new WorkerGatewayRequestError(
              503,
              "BACKEND_UNAVAILABLE",
              "checkpoint store unreachable",
              true,
            );
          }),
        }),
      },
    ],
  ];

  const publishFails = async (
    _name: string,
    { stage, options, mirrored, failWrites }: Case,
  ) => {
    const h = harness(await options());
    const { claim, mirror } = await opened(h);
    if (mirrored !== false) {
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    }
    if (failWrites !== undefined) h.objects.failWrites(failWrites);

    const refusals: CaptureRefusal[] = [];
    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      refused: (refusal) => refusals.push(refusal),
    });

    expect(ref).toBeNull();
    expect(
      h.gateway.checkpointRequests
        .map((request) => request.preparation)
        .filter((preparation) => preparation.status === "rejected"),
    ).toEqual([
      {
        status: "rejected",
        reason: "publish_failed",
        detail: expect.stringMatching(new RegExp(`^${stage}: `)),
      },
    ]);
    // Told apart for the caller: a request that did not get through may
    // pass a moment later, a capture that refused itself will not.
    expect(refusals).toEqual([
      {
        reason: "publish_failed",
        infrastructure: h.warnings[0]?.fields?.category === "error",
      },
    ]);
    expect(["error", "refused"]).toContain(
      h.warnings[0]?.fields?.category as string,
    );
    expect(h.warnings[0]).toMatchObject({
      event: "worker.checkpoint.failed",
      fields: { stage },
    });
  };
  test.each(cases.filter(([, { reads }]) => reads !== true))(
    "%s is recorded as publish_failed",
    publishFails,
    30_000,
  );
  test
    .skipIf(!existsSync("/proc/self/fd"))
    .each(cases.filter(([, { reads }]) => reads === true))(
    "%s is recorded as publish_failed",
    publishFails,
    30_000,
  );

  describe("what people are told of a failed save", () => {
    const refusal = async (
      options: Parameters<typeof harness>[0],
      { takesCause = true, failWrites = 0 } = {},
    ) => {
      const h = harness({
        gateway: new FakeWorkerGateway({
          checkpoints: {
            commit: async () => {},
            requestCheckpoint: async ({ preparation }) =>
              preparation.status === "rejected"
                ? {
                    status: "blocked",
                    reason: preparation.reason,
                    detail: preparation.detail,
                  }
                : {
                    status: "ready",
                    revision: 0,
                    manifest_ref: manifestRef,
                    ...(takesCause && { takes_cause: true as const }),
                  },
            restorePlan: async () => ({ status: "none" }),
          },
        }),
        ...options,
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
      if (failWrites > 0) h.objects.failWrites(failWrites);
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });
      return h.gateway.checkpointRequests
        .map(({ preparation }) => preparation)
        .filter(({ status }) => status === "rejected");
    };
    const named = {
      captureWorkspace: async () => ({
        status: "refused" as const,
        reason: "why, for the log",
        cause: { kind: "submodule_changed" as const, path: "vendor/lib" },
      }),
    };

    test("is the cause the capture named, once the server says it takes one", async () => {
      expect(await refusal(named)).toMatchObject([
        { cause: { kind: "submodule_changed", path: "vendor/lib" } },
      ]);
      const [untaken] = await refusal(named, { takesCause: false });
      expect(untaken).not.toHaveProperty("cause");
    });

    test("leaves out a name that may not be shown", async () => {
      expect(
        await refusal({ ...named, mayName: (path) => path !== "vendor/lib" }),
      ).toEqual([
        expect.objectContaining({ cause: { kind: "submodule_changed" } }),
      ]);
    });

    test("is the store for an upload it did not take, and nothing for a cause unknown", async () => {
      expect(
        await refusal({ captureWorkspace: captured() }, { failWrites: 1 }),
      ).toMatchObject([{ cause: { kind: "storage" } }]);
      const [unknown] = await refusal({
        captureWorkspace: async () => {
          throw new Error("git ls-files failed (exit 128)");
        },
      });
      expect(unknown).toMatchObject({ reason: "publish_failed" });
      expect(unknown).not.toHaveProperty("cause");
    });
  });

  test("a manifest the gateway refuses at finalize is recorded the same way", async () => {
    const h = harness();
    const { claim } = await opened(h);

    await h.port.finalizeRefused(
      "Checkpoint manifest rejected: digest mismatch",
      scopeOf(claim),
    );

    expect(h.gateway.checkpointRequests).toEqual([
      {
        ...scopeOf(claim),
        preparation: {
          status: "rejected",
          reason: "publish_failed",
          detail: "finalize: Checkpoint manifest rejected: digest mismatch",
        },
      },
    ]);
  });

  test("a gateway that does not take the report only costs a log line", async () => {
    const gateway = new FakeWorkerGateway({
      checkpoints: {
        commit: async () => {},
        requestCheckpoint: async (request) => {
          if (request.preparation.status === "rejected") {
            throw new WorkerGatewayRequestError(503, null, "restarting", true);
          }
          return { status: "ready", revision: 0, manifest_ref: manifestRef };
        },
        restorePlan: async () => ({ status: "none" }),
      },
    });
    const h = harness({
      gateway,
      captureWorkspace: async () => ({ status: "refused", reason: "shallow" }),
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    expect(
      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      }),
    ).toBeNull();
    expect(h.warnings.map(({ event }) => event)).toEqual([
      "worker.checkpoint.failed",
      "worker.checkpoint.report_failed",
    ]);
  });

  test("an upload answered 503 is sent again after a backoff, and the checkpoint publishes", async () => {
    const slept: number[] = [];
    const h = harness({
      captureWorkspace: captured(),
      gateway: handing(),
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const putImmutable = h.objects.putImmutable.bind(h.objects);
    let busy = 2;
    h.objects.putImmutable = async (key, body, options) => {
      if (key.endsWith(".bundle") && busy > 0) {
        busy -= 1;
        throw answered(503);
      }
      return putImmutable(key, body, options);
    };

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).not.toBeNull();
    expect(slept).toEqual([1_000, 2_000]);
    expect(
      h.warnings
        .filter(({ event }) => event === "worker.checkpoint.upload_busy")
        .map(({ fields }) => fields?.retry_in_ms),
    ).toEqual([1_000, 2_000]);
    expect(
      h.gateway.checkpointRequests.filter(
        (request) => request.preparation.status === "rejected",
      ),
    ).toEqual([]);
  });

  test("an upload answered 503 many times over waits on disk until it goes up, then the body is removed", async () => {
    const slept: number[] = [];
    let bundlePath = "";
    const onDisk: boolean[] = [];
    const capture = captured();
    const h = harness({
      captureWorkspace: async (input) => {
        bundlePath = input.bundlePath;
        return capture(input);
      },
      gateway: handing(),
      sleep: async (ms) => {
        slept.push(ms);
        onDisk.push(existsSync(bundlePath));
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const putImmutable = h.objects.putImmutable.bind(h.objects);
    let busy = 8;
    h.objects.putImmutable = async (key, body, options) => {
      if (key.endsWith(".bundle") && busy > 0) {
        busy -= 1;
        throw answered(503);
      }
      return putImmutable(key, body, options);
    };

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      abandoned: new AbortController().signal,
    });

    expect(ref).not.toBeNull();
    expect(slept).toEqual([
      1_000, 2_000, 4_000, 8_000, 16_000, 30_000, 30_000, 30_000,
    ]);
    expect(onDisk).toEqual([true, true, true, true, true, true, true, true]);
    expect(existsSync(bundlePath)).toBe(false);
    expect(
      h.gateway.checkpointRequests.filter(
        (request) => request.preparation.status === "rejected",
      ),
    ).toEqual([]);
  });

  // Per row: the retry-after header of each 503 (undefined: none), the draws
  // the spread takes in order (then `fallback`), the waits, and the draws left.
  test.each([
    [
      "an upload answered 503 waits the retry-after it names, and the backoff when it names none",
      ["7", "0", "soon", "1"],
      [],
      0,
      [7_000, 2_000, 4_000, 1_000],
      [],
    ],
    [
      // The backoff with no retry-after takes no spread and no draw.
      "a retry-after wait gets up to a second of spread, so busy workers do not resend together",
      ["1", "1", "1", undefined],
      [0, 0.5, 0.999],
      0,
      [1_000, 1_500, 1_999, 8_000],
      [],
    ],
    [
      "a retry-after of a day or past the timer's range waits at most 30 seconds",
      ["86400", "2147484", "30"],
      [],
      0.999,
      [30_000, 30_000, 30_000],
      [],
    ],
  ] as const)(
    "%s",
    async (
      _name,
      retryAfters,
      given,
      fallback,
      expectedSlept,
      expectedDraws,
    ) => {
      const slept: number[] = [];
      const draws: number[] = [...given];
      const h = harness({
        captureWorkspace: captured(),
        gateway: handing(),
        sleep: async (ms) => {
          slept.push(ms);
        },
        random: () => draws.shift() ?? fallback,
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
      const putImmutable = h.objects.putImmutable.bind(h.objects);
      const answers = retryAfters.map((retryAfter) =>
        answered(503, retryAfter),
      );
      h.objects.putImmutable = async (key, body, options) => {
        const next = key.endsWith(".bundle") ? answers.shift() : undefined;
        if (next !== undefined) throw next;
        return putImmutable(key, body, options);
      };

      const ref = await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });

      expect(ref).not.toBeNull();
      expect(slept).toEqual([...expectedSlept]);
      expect(draws).toEqual([...expectedDraws]);
    },
  );

  test("a retry-after past the timer's range does not resend in a hot loop", async () => {
    const abandonment = new AbortController();
    const h = harness({ captureWorkspace: captured(), gateway: handing() });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const putImmutable = h.objects.putImmutable.bind(h.objects);
    let bundlePuts = 0;
    h.objects.putImmutable = async (key, body, options) => {
      if (key.endsWith(".bundle")) {
        bundlePuts += 1;
        throw answered(503, "2147484");
      }
      return putImmutable(key, body, options);
    };
    const giveUp = setTimeout(() => abandonment.abort(), 300);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      abandoned: abandonment.signal,
    });
    clearTimeout(giveUp);

    expect(ref).toBeNull();
    // The real timer: an overflowed wait would fire every millisecond.
    expect(bundlePuts).toBe(1);
  });

  // What the object route answers a bundle PUT without its checksum.
  test("a bundle put answered 403 is not sent again, and the capture fails", async () => {
    const slept: number[] = [];
    const h = harness({
      captureWorkspace: captured(),
      gateway: handing(),
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const putImmutable = h.objects.putImmutable.bind(h.objects);
    let bundlePuts = 0;
    h.objects.putImmutable = async (key, body, options) => {
      if (key.endsWith(".bundle")) {
        bundlePuts += 1;
        throw answered(403);
      }
      return putImmutable(key, body, options);
    };

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).toBeNull();
    expect(bundlePuts).toBe(1);
    expect(slept).toEqual([]);
  });

  test("a manifest put answered 503 is sent again after a backoff, and the checkpoint publishes", async () => {
    const slept: number[] = [];
    const h = harness({
      captureWorkspace: captured(),
      gateway: handing(),
      sleep: async (ms) => {
        slept.push(ms);
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const putImmutable = h.objects.putImmutable.bind(h.objects);
    let busy = 1;
    h.objects.putImmutable = async (key, body, options) => {
      if (key.endsWith("/manifest.json") && busy > 0) {
        busy -= 1;
        throw answered(503);
      }
      return putImmutable(key, body, options);
    };

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    expect(ref).not.toBeNull();
    expect(slept).toEqual([1_000]);
    expect(
      h.warnings
        .filter(({ event }) => event === "worker.checkpoint.upload_busy")
        .map(({ fields }) => String(fields?.key).endsWith("/manifest.json")),
    ).toEqual([true]);
  });

  test("a given-up attempt stops waiting out a busy store, and sends nothing more", async () => {
    const abandonment = new AbortController();
    const slept: number[] = [];
    let bundlePath = "";
    const capture = captured();
    const h = harness({
      captureWorkspace: async (input) => {
        bundlePath = input.bundlePath;
        return capture(input);
      },
      gateway: handing(),
      sleep: async (ms, signal) => {
        slept.push(ms);
        // The lease is lost while the first backoff runs.
        abandonment.abort();
        expect(signal.aborted).toBe(true);
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const putImmutable = h.objects.putImmutable.bind(h.objects);
    let bundlePuts = 0;
    h.objects.putImmutable = async (key, body, options) => {
      if (key.endsWith(".bundle")) {
        bundlePuts += 1;
        throw answered(503);
      }
      return putImmutable(key, body, options);
    };

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      abandoned: abandonment.signal,
    });

    expect(ref).toBeNull();
    expect(slept).toEqual([1_000]);
    expect(bundlePuts).toBe(1);
    expect(bundlePath).not.toBe("");
    expect(existsSync(bundlePath)).toBe(false);
  });

  // The publisher reads untracked files back by descriptor, which needs procfs.
  test.skipIf(!existsSync("/proc/self/fd"))(
    "untracked parts go up with no more bytes at once than the upload budget",
    async () => {
      const sizes = [40, 40, 40, 30, 10];
      const h = harness({
        captureWorkspace: captured(
          sizes.map((bytes, index) => ({
            bytes: new Uint8Array(bytes).fill(index + 1),
            executable: false,
            path: `f${index}.bin`,
          })),
        ),
        gateway: handing(),
        uploadBytesInFlight: 64,
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
      const putImmutable = h.objects.putImmutable.bind(h.objects);
      let held = 0;
      let peak = 0;
      const sent: number[] = [];
      h.objects.putImmutable = async (key, body, options) => {
        if (!key.includes("/untracked/") || body instanceof Uint8Array) {
          return putImmutable(key, body, options);
        }
        held += body.bytes;
        peak = Math.max(peak, held);
        sent.push(body.bytes);
        try {
          await Bun.sleep(5);
          return await putImmutable(key, body, options);
        } finally {
          held -= body.bytes;
        }
      };

      const ref = await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });

      expect(ref).not.toBeNull();
      expect(sent.sort((a, b) => a - b)).toEqual([10, 30, 40, 40, 40]);
      expect(peak).toBeLessThanOrEqual(64);
    },
  );

  // The publisher reads untracked files back by descriptor, which needs procfs.
  test.skipIf(!existsSync("/proc/self/fd"))(
    "writes the bundle and untracked files as content-addressed, the manifest as not",
    async () => {
      const objects = createMemoryCheckpointObjectStore();
      const putImmutable = objects.putImmutable.bind(objects);
      const writes: Array<{ key: string; contentAddressed: boolean }> = [];
      objects.putImmutable = async (key, body, options) => {
        writes.push({
          key,
          contentAddressed: options?.contentAddressed === true,
        });
        return putImmutable(key, body, options);
      };
      const h = harness({
        captureWorkspace: captured(
          ["one", "two"].map((body) => ({
            bytes: new TextEncoder().encode(body),
            executable: false,
            path: `${body}.txt`,
          })),
        ),
        objects,
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

      const ref = await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });

      if (ref === null) throw new Error("nothing published");
      const directory = ref.manifest_ref.slice(
        0,
        ref.manifest_ref.lastIndexOf("/") + 1,
      );
      const published = writes.filter(({ key }) => key.startsWith(directory));
      expect(published.map(({ key }) => key.slice(directory.length))).toEqual([
        expect.stringMatching(/^workspace-[0-9a-f]{64}\.bundle$/),
        expect.stringMatching(/^untracked\/[0-9a-f]{64}$/),
        expect.stringMatching(/^untracked\/[0-9a-f]{64}$/),
        "manifest.json",
      ]);
      expect(published.map(({ contentAddressed }) => contentAddressed)).toEqual(
        [true, true, true, false],
      );
    },
  );

  test.skipIf(!existsSync("/proc/self/fd"))(
    "uploads one content once, however many paths name it",
    async () => {
      const objects = createMemoryCheckpointObjectStore();
      const putImmutable = objects.putImmutable.bind(objects);
      const keys: string[] = [];
      objects.putImmutable = async (key, body, options) => {
        keys.push(key);
        return putImmutable(key, body, options);
      };
      const h = harness({
        captureWorkspace: captured(
          [
            ["same", "a.txt"],
            ["same", "copy/a.txt"],
            ["other", "b.txt"],
          ].map(([body, path]) => ({
            bytes: new TextEncoder().encode(body),
            executable: false,
            path: path as string,
          })),
        ),
        objects,
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

      const ref = await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });

      if (ref === null) throw new Error("nothing published");
      const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
      if (bytes === undefined) throw new Error("manifest missing");
      const { untracked } = claudeCheckpointCodec.decode(bytes).workspace;
      expect(untracked.map(({ path }) => path)).toEqual([
        "a.txt",
        "copy/a.txt",
        "b.txt",
      ]);
      expect(untracked[1]?.key).toBe(untracked[0]?.key as string);
      expect(keys.filter((key) => key.includes("/untracked/"))).toEqual([
        untracked[0]?.key as string,
        untracked[2]?.key as string,
      ]);
    },
  );

  test("a workspace over the claim's limit is reported as workspace_too_large, with no checkpoint object uploaded", async () => {
    const objects = createMemoryCheckpointObjectStore();
    const putImmutable = objects.putImmutable.bind(objects);
    const keys: string[] = [];
    objects.putImmutable = async (key, body, options) => {
      keys.push(key);
      return putImmutable(key, body, options);
    };
    const h = harness({
      // A 12-byte bundle and 10 untracked bytes, against a limit of 20.
      captureWorkspace: captured([
        {
          bytes: new TextEncoder().encode("0123456789"),
          executable: false,
          path: "big.bin",
        },
      ]),
      gateway: handing(),
      objects,
    });
    const claim = {
      ...(await claimOf(h.gateway)),
      checkpoint_workspace_limit_bytes: 20,
    };
    const plan = await h.port.restorePlan(claim, new AbortController().signal);
    if (plan.mode !== "new" || plan.sessionStore === undefined) {
      throw new Error("expected a fresh plan with a mirror");
    }
    await (plan.sessionStore as TranscriptMirror).append(root, [
      { type: "user", uuid: "u1", message: "hi" },
    ]);

    const refusals: CaptureRefusal[] = [];
    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      refused: (refusal) => refusals.push(refusal),
    });

    expect(ref).toBeNull();
    expect(
      h.gateway.checkpointRequests
        .map((request) => request.preparation)
        .filter((preparation) => preparation.status === "rejected"),
    ).toEqual([
      {
        status: "rejected",
        reason: "workspace_too_large",
        detail: expect.stringMatching(/pin 22 bytes .* over the 20 /),
      },
    ]);
    // What the thread is told the workspace came to.
    const [report] = h.gateway.checkpointRequests
      .map((request) => request.preparation)
      .filter((preparation) => preparation.status === "rejected");
    expect(
      readCheckpointSizeRefusal(
        report?.status === "rejected" ? report.detail : "",
      ),
    ).toEqual({ kind: "workspace", value: 22, allowed: 20 });
    expect(refusals).toEqual([
      { reason: "workspace_too_large", infrastructure: false },
    ]);
    // The transcript mirror flushes on its own; no checkpoint object goes up.
    expect(keys.filter((key) => !key.includes("/transcripts/"))).toEqual([]);
  });

  // The bundle is 12 bytes and the untracked file 10: 22 pinned. Past the
  // size check the publish reads the untracked file back, which needs procfs,
  // so only whether the size refused it is asserted.
  const refusedForSizeAt = async (claimed: number, answered?: number) => {
    const h = harness({
      captureWorkspace: captured([
        {
          bytes: new TextEncoder().encode("0123456789"),
          executable: false,
          path: "big.bin",
        },
      ]),
      gateway: new FakeWorkerGateway({
        checkpoints: {
          commit: async () => {},
          requestCheckpoint: async (request) =>
            request.preparation.status === "rejected"
              ? {
                  status: "blocked",
                  reason: request.preparation.reason,
                  detail: request.preparation.detail,
                }
              : {
                  status: "ready",
                  revision: 0,
                  manifest_ref: manifestRef,
                  ...(answered !== undefined && {
                    checkpoint_workspace_limit_bytes: answered,
                  }),
                },
          restorePlan: async () => ({ status: "none" }),
        },
      }),
    });
    const claim = {
      ...(await claimOf(h.gateway)),
      checkpoint_workspace_limit_bytes: claimed,
    };
    const plan = await h.port.restorePlan(claim, new AbortController().signal);
    if (plan.mode !== "new" || plan.sessionStore === undefined) {
      throw new Error("expected a fresh plan with a mirror");
    }
    await (plan.sessionStore as TranscriptMirror).append(root, [
      { type: "user", uuid: "u1", message: "hi" },
    ]);

    const refusals: CaptureRefusal[] = [];
    await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
      refused: (refusal) => refusals.push(refusal),
    });
    return refusals.some((refusal) => refusal.reason === "workspace_too_large");
  };

  test.each([
    ["raised", 20, 40, false],
    ["lowered", 40, 20, true],
  ] as const)(
    "the limit the ready answer carries, %s since the claim, is the one a capture is held to",
    async (_, claimed, answered, refusedForSize) => {
      expect(await refusedForSizeAt(claimed, answered)).toBe(refusedForSize);
    },
  );

  test.each([
    [20, true],
    [40, false],
  ] as const)(
    "a ready answer with no limit, as an older control plane sends, holds a capture to the claim's %d",
    async (claimed, refusedForSize) => {
      expect(await refusedForSizeAt(claimed)).toBe(refusedForSize);
    },
  );

  test.each([
    [true, "workspace_too_large"],
    [false, "publish_failed"],
  ] as const)(
    "a capture refused for size (%s) is reported as %s",
    async (overLimit, reason) => {
      const detail =
        "the workspace bundle is over the 10 bytes the control plane verifies";
      const h = harness({
        captureWorkspace: async () => ({
          status: "refused",
          reason: detail,
          ...(overLimit ? { overLimit: true as const } : {}),
        }),
        gateway: handing(),
      });
      const claim = await claimOf(h.gateway);
      const plan = await h.port.restorePlan(
        claim,
        new AbortController().signal,
      );
      if (plan.mode !== "new" || plan.sessionStore === undefined) {
        throw new Error("expected a fresh plan with a mirror");
      }
      await (plan.sessionStore as TranscriptMirror).append(root, [
        { type: "user", uuid: "u1", message: "hi" },
      ]);

      const refusals: CaptureRefusal[] = [];
      expect(
        await h.port.capture(ready, {
          scope: scopeOf(claim),
          recheck: async () => ready,
          refused: (refusal) => refusals.push(refusal),
        }),
      ).toBeNull();

      expect(
        h.gateway.checkpointRequests
          .map((request) => request.preparation)
          .filter((preparation) => preparation.status === "rejected")
          .map((preparation) => preparation.reason),
      ).toEqual([reason]);
      expect(refusals).toEqual([{ reason, infrastructure: false }]);
    },
  );
});

describe("local branches in a checkpoint", () => {
  const promptOf = (prompt_revision: 1 | 2 | 3 | 4 | 5 | 6) => ({
    prompt_revision,
    agent_identity: { name: "a", description: null },
    origin_surface: "console" as const,
    language: "ko" as const,
    repository: null,
  });

  test.each([
    ["no platform prompt", undefined],
    ["revision 1", 1],
    ["revision 3", 3],
    ["revision 5", 5],
    ["revision 6", 6],
  ] as const)(
    "a session with %s asks the capture for branches",
    async (_label, revision) => {
      const seen: Array<boolean | undefined> = [];
      const h = harness({
        captureWorkspace: async (input) => {
          seen.push(input.keepBranches);
          return captureWorkspace(input);
        },
      });
      const claimed = await claimOf(h.gateway);
      const claim = {
        ...claimed,
        runtime_config: {
          ...claimed.runtime_config,
          ...(revision === undefined
            ? {}
            : { platform_prompt: promptOf(revision) }),
        },
      };
      const plan = await h.port.restorePlan(
        claim,
        new AbortController().signal,
      );
      if (plan.mode !== "new" || plan.sessionStore === undefined) {
        throw new Error("expected a fresh plan with a mirror");
      }
      await (plan.sessionStore as TranscriptMirror).append(root, [
        { type: "user", uuid: "u1", message: "hi" },
      ]);

      await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });

      expect(seen).toEqual([true]);
    },
  );
});

// The publisher reads untracked files back by descriptor, which needs procfs.
describe.skipIf(!existsSync("/proc/self/fd"))(
  "unchanged untracked files",
  () => {
    test("reuses the previous committed version and reports capture sizes", async () => {
      const objects = createMemoryCheckpointObjectStore({ versioned: true });
      const putImmutable = objects.putImmutable.bind(objects);
      const writes: string[] = [];
      objects.putImmutable = async (key, body, options) => {
        writes.push(key);
        return putImmutable(key, body, options);
      };
      const notes = new TextEncoder().encode("notes\n");
      let notesExecutable = false;
      const h = harness({
        objects,
        captureWorkspace: async (input) => {
          const captured = await captureWorkspace(input);
          return captured.status === "refused"
            ? captured
            : {
                ...captured,
                capture: {
                  ...captured.capture,
                  untracked: await placed(input.root, [
                    {
                      bytes: notes,
                      executable: notesExecutable,
                      path: "notes.txt",
                    },
                  ]),
                },
              };
        },
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
      const turn = { scope: scopeOf(claim), recheck: async () => ready };
      const manifestOf = async (ref: CheckpointRef | null) => {
        if (ref === null) {
          throw new Error(
            `checkpoint was not published: ${JSON.stringify(h.warnings)}`,
          );
        }
        const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
        if (bytes === undefined) throw new Error("manifest missing");
        return { manifest: claudeCheckpointCodec.decode(bytes), ref };
      };

      const first = await manifestOf(await h.port.capture(ready, turn));
      h.gateway.checkpointRevision = first.ref.revision;
      const second = await manifestOf(await h.port.capture(ready, turn));

      expect(second.manifest.workspace.untracked).toEqual(
        first.manifest.workspace.untracked,
      );
      const secondDirectory = second.ref.manifest_ref.slice(
        0,
        second.ref.manifest_ref.lastIndexOf("/") + 1,
      );
      expect(
        writes.filter((key) => key.startsWith(`${secondDirectory}untracked/`)),
      ).toEqual([]);
      expect(
        h.infos.filter(
          ({ event }) => event === "worker.checkpoint.published",
        )[1]?.fields,
      ).toMatchObject({
        manifest_bytes: expect.any(Number),
        untracked: 1,
        untracked_bytes: 6,
        untracked_changed: 0,
        untracked_unchanged: 1,
        untracked_uploads: 0,
      });

      h.gateway.checkpointRevision = second.ref.revision;
      notesExecutable = true;
      const third = await manifestOf(await h.port.capture(ready, turn));
      expect(third.manifest.workspace.untracked).not.toEqual(
        second.manifest.workspace.untracked,
      );
      expect(third.manifest.workspace.untracked[0]?.executable).toBe(true);
      expect(
        h.infos.filter(
          ({ event }) => event === "worker.checkpoint.published",
        )[2]?.fields,
      ).toMatchObject({
        // Stored once by content: a chmod names the same bytes again.
        untracked_changed: 0,
        untracked_unchanged: 1,
        untracked_uploads: 0,
      });
    });
  },
);

describe("a checkpoint of uncommitted tracked files", () => {
  const manifestAfter = async (headMoved: boolean) => {
    const objects = createMemoryCheckpointObjectStore();
    const h = harness({
      objects,
      captureWorkspace: async (input) => {
        const captured = await captureWorkspace(input);
        return captured.status === "refused" || !headMoved
          ? captured
          : {
              ...captured,
              // A HEAD other than the workspace commit is what a snapshot
              // of uncommitted edits looks like to the publisher.
              capture: { ...captured.capture, headCommit: "f".repeat(40) },
            };
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    if (ref === null) {
      throw new Error(
        `checkpoint was not published: ${JSON.stringify(h.warnings)}`,
      );
    }
    const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
    if (bytes === undefined) throw new Error("manifest missing");
    return claudeCheckpointCodec.decode(bytes);
  };

  test("names the snapshot commit without judging it", async () => {
    const manifest = await manifestAfter(true);
    expect(manifest.attribution).toEqual({
      mismatches: [{ commit: manifest.workspace.gitCommit, problems: [] }],
    });
  });

  test("leaves the manifest without an attribution entry when HEAD is the workspace commit", async () => {
    expect((await manifestAfter(false)).attribution).toBeUndefined();
  });
});

describe.skipIf(!existsSync("/proc/self/fd"))("files under out/", () => {
  test("are indexed into outputs: a symlink and an escape left out, an oversized file listed as too large, one upload per digest", async () => {
    const objects = createMemoryCheckpointObjectStore({ versioned: true });
    const putImmutable = objects.putImmutable.bind(objects);
    const writes: string[] = [];
    objects.putImmutable = async (key, body, options) => {
      writes.push(key);
      return putImmutable(key, body, options);
    };
    // Ignored by git, so what is indexed cannot have come from the capture's
    // untracked files.
    await writeFile(join(workspace, ".git", "info", "exclude"), "out/\n");
    await mkdir(join(workspace, "out", "tables"), { recursive: true });
    await writeFile(join(workspace, "out", "report.md"), "# 보고서\n");
    await writeFile(join(workspace, "out", "copy.md"), "# 보고서\n");
    await writeFile(join(workspace, "out", "tables", "q3.csv"), "a,b\n1,2\n");
    await writeFile(join(workspace, "out", "video.mp4"), "x".repeat(64));
    await writeFile(join(scratch, "secret.txt"), "worker credentials\n");
    await symlink("report.md", join(workspace, "out", "latest.md"));
    await symlink("../../secret.txt", join(workspace, "out", "escape.txt"));
    const h = harness({
      objects,
      outputLimits: { maxFileBytes: 32, maxFiles: 100, maxTotalBytes: 1024 },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    const turn = { scope: scopeOf(claim), recheck: async () => ready };
    const manifestOf = async (ref: CheckpointRef | null) => {
      if (ref === null) {
        throw new Error(
          `checkpoint was not published: ${JSON.stringify(h.warnings)}`,
        );
      }
      const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
      if (bytes === undefined) throw new Error("manifest missing");
      const directory = ref.manifest_ref.slice(
        0,
        ref.manifest_ref.lastIndexOf("/") + 1,
      );
      return {
        directory,
        manifest: claudeCheckpointCodec.decode(bytes),
        ref,
      };
    };
    const report = new TextEncoder().encode("# 보고서\n");

    const first = await manifestOf(await h.port.capture(ready, turn));

    const reportKey = `${first.directory}outputs/${sha256(report)}`;
    expect(first.manifest.outputs).toEqual([
      expect.objectContaining({
        bytes: report.byteLength,
        key: reportKey,
        lines: 1,
        path: "out/copy.md",
        sha256: sha256(report),
        version: expect.any(String),
      }),
      expect.objectContaining({
        key: reportKey,
        lines: 1,
        path: "out/report.md",
      }),
      expect.objectContaining({
        bytes: 8,
        lines: 2,
        path: "out/tables/q3.csv",
        sha256: sha256(new TextEncoder().encode("a,b\n1,2\n")),
      }),
      { bytes: 64, omitted: "too_large", path: "out/video.mp4" },
    ]);
    expect(
      writes.filter((key) => key.startsWith(`${first.directory}outputs/`)),
    ).toEqual([reportKey, expect.stringContaining("outputs/")]);
    expect(await objects.get(reportKey)).toEqual(report);

    h.gateway.checkpointRevision = first.ref.revision;
    const second = await manifestOf(await h.port.capture(ready, turn));

    expect(second.manifest.outputs).toEqual(first.manifest.outputs);
    expect(writes.filter((key) => key.includes("/outputs/"))).toHaveLength(2);
    expect(
      h.infos.filter(({ event }) => event === "worker.checkpoint.published")[1]
        ?.fields,
    ).toMatchObject({
      outputs: 4,
      outputs_too_large: 1,
      outputs_inherited: 3,
      outputs_uploads: 0,
    });

    // Past its end, a file still there is saved anew; the others are not.
    const request = h.gateway.requestCheckpoint.bind(h.gateway);
    h.gateway.requestCheckpoint = async (input) => {
      const answer = await request(input);
      return answer.status === "ready"
        ? { ...answer, ended_outputs: [sha256(report)] }
        : answer;
    };
    h.gateway.checkpointRevision = second.ref.revision;
    const third = await manifestOf(await h.port.capture(ready, turn));
    const keysOf = ({ manifest }: typeof first) =>
      (manifest.outputs ?? []).map((output) =>
        "key" in output ? output.key : null,
      );
    const anew = `${third.directory}outputs/${sha256(report)}`;
    expect(keysOf(third)).toEqual([anew, anew, ...keysOf(first).slice(2)]);
    expect(writes.filter((key) => key.includes("/outputs/")).slice(2)).toEqual([
      anew,
    ]);
  });

  test("outputs past the objects the manifest has left are dropped, not the checkpoint", async () => {
    await writeFile(join(workspace, ".git", "info", "exclude"), "out/\n");
    await mkdir(join(workspace, "out"));
    for (const name of ["a.md", "b.md", "c.md"]) {
      await writeFile(join(workspace, "out", name), `${name}\n`);
    }
    // The bundle and one transcript part, plus these, leave room for two.
    const padding = Array.from(
      { length: DEFAULT_MAX_MANIFEST_OBJECTS - 4 },
      (_, index) => ({
        bytes: new TextEncoder().encode("same bytes"),
        executable: false,
        path: `pad/${index}.txt`,
      }),
    );
    const h = harness({
      captureWorkspace: async (input) => {
        const result = await captureWorkspace(input);
        return result.status === "captured"
          ? {
              ...result,
              capture: {
                ...result.capture,
                untracked: [
                  ...result.capture.untracked,
                  ...(await placed(input.root, padding)),
                ],
              },
            }
          : result;
      },
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    const bytes =
      ref === null ? undefined : await h.objects.get(ref.manifest_ref);
    if (bytes === undefined) {
      throw new Error(`manifest missing: ${JSON.stringify(h.warnings)}`);
    }

    expect(
      claudeCheckpointCodec.decode(bytes).outputs?.map((output) => output.path),
    ).toEqual(["out/a.md", "out/b.md"]);
    expect(
      h.infos.find(({ event }) => event === "worker.checkpoint.published")
        ?.fields,
    ).toMatchObject({ outputs: 2, outputs_dropped: 1 });
  });

  test("an index that would take the manifest past its bytes is left out, not the checkpoint", async () => {
    await writeFile(join(workspace, ".git", "info", "exclude"), "out/\n");
    await mkdir(join(workspace, "out"));
    await writeFile(join(workspace, "out", "report.md"), "report\n");
    // Stands in for thousands of long paths: only a manifest listing outputs
    // encodes past the limit.
    const codec: CheckpointCodec = {
      engine: claudeCheckpointCodec.engine,
      decode: (bytes) => claudeCheckpointCodec.decode(bytes),
      encode: (manifest) =>
        manifest.outputs === undefined
          ? claudeCheckpointCodec.encode(manifest)
          : {
              bytes: new Uint8Array(DEFAULT_MAX_MANIFEST_BYTES + 1),
              sha256: "0".repeat(64),
            },
      validateCompatibility: (manifest, fingerprint) =>
        claudeCheckpointCodec.validateCompatibility(manifest, fingerprint),
    };
    const h = harness({ codec });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    const bytes =
      ref === null ? undefined : await h.objects.get(ref.manifest_ref);
    if (bytes === undefined) {
      throw new Error(`manifest missing: ${JSON.stringify(h.warnings)}`);
    }

    expect("outputs" in claudeCheckpointCodec.decode(bytes)).toBe(false);
    expect(
      h.infos.find(({ event }) => event === "worker.checkpoint.published")
        ?.fields,
    ).toMatchObject({
      outputs: 0,
      outputs_refused: expect.stringMatching(
        /^listing 1 outputs takes the manifest to \d+ bytes, over the \d+ the control plane reads$/,
      ),
    });
  });

  test("a workspace without out/ writes a manifest without outputs", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    const bytes =
      ref === null ? undefined : await h.objects.get(ref.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");

    expect("outputs" in claudeCheckpointCodec.decode(bytes)).toBe(false);
  });
});

/** A gateway whose restore plan is whatever the test says it is. */
class PlanningGateway extends FakeWorkerGateway {
  constructor(
    options: FakeWorkerGatewayOptions,
    answer: (request: RestorePlanRequest) => RestorePlanResponse,
  ) {
    super(options);
    this.#answer = answer;
  }

  readonly #answer: (request: RestorePlanRequest) => RestorePlanResponse;

  override async restorePlan(
    request: RestorePlanRequest,
  ): Promise<RestorePlanResponse> {
    this.restorePlans.push(request);
    return this.#answer(request);
  }
}

function neverStopped(): AbortSignal {
  return new AbortController().signal;
}

/** The plan the control plane would read out of `manifest`, versions included. */
function planOf(
  ref: CheckpointRef,
  manifest: CheckpointManifest,
): RestorePlanResponse {
  const wire = (object: ObjectRef) => ({
    key: object.key,
    bytes: object.bytes,
    sha256: object.sha256,
    ...(object.version === undefined ? {} : { version: object.version }),
  });
  const { root: rootTranscript, subagents } = manifest.transcripts;
  return {
    status: "ready",
    plan: {
      revision: ref.revision,
      manifest_ref: ref.manifest_ref,
      manifest_sha256: ref.manifest_sha256,
      ...(ref.manifest_version === undefined
        ? {}
        : { manifest_version: ref.manifest_version }),
      engine: manifest.engine,
      resume: manifest.resume,
      cwd: manifest.cwd,
      git_commit: manifest.workspace.gitCommit,
      artifacts: [
        {
          kind: "workspace_bundle",
          label: "workspace",
          objects: [
            ...(manifest.workspace.baseBundles ?? []),
            manifest.workspace.bundle,
          ].map(wire),
        },
        {
          kind: "transcript_root",
          label: "root",
          objects: rootTranscript.parts.map(wire),
        },
        ...(manifest.workspace.untracked.length === 0
          ? []
          : [
              {
                kind: "workspace_untracked" as const,
                label: "workspace",
                objects: manifest.workspace.untracked.map((object) => ({
                  ...wire(object),
                  path: object.path,
                  ...(object.offset === undefined
                    ? {}
                    : { offset: object.offset }),
                  ...(object.executable === true
                    ? { executable: true as const }
                    : {}),
                })),
              },
            ]),
        ...Object.entries(subagents).map(([label, revision]) => ({
          kind: "transcript_subagent" as const,
          label,
          objects: revision.parts.map(wire),
        })),
      ],
      object_keys: [],
    },
  };
}

type Published = {
  manifest: CheckpointManifest;
  objects: MemoryCheckpointObjectStore;
  ref: CheckpointRef;
  port: SessionCheckpoints;
};

/**
 * One turn through a generation-1 worker: an edit in the checkout, a
 * transcript entry, and the checkpoint the gateway would commit.
 */
async function published(
  options: {
    versioned?: boolean;
    instructions?: boolean;
    untracked?: boolean;
    partBytes?: number;
    ignored?: boolean;
    /**
     * With stash writing on: an entry holding an ignored file, or `plain`,
     * a commit that is no stash entry, which git will not put back.
     */
    stash?: boolean | "plain";
  } = {},
): Promise<Published> {
  const objects = createMemoryCheckpointObjectStore({
    versioned: options.versioned === true,
  });
  let instructions: string | null = null;
  if (options.instructions === true) {
    await writeFile(join(workspace, "CLAUDE.md"), "rules as fetched\n");
    await git(workspace, "add", "CLAUDE.md");
    await git(workspace, "commit", "--quiet", "-m", "rules");
    instructions = (await git(workspace, "rev-parse", "HEAD")).trim();
  }
  const { partBytes } = options;
  const h = harness({
    instructionsCommit: () => instructions,
    objects,
    ...(partBytes === undefined
      ? {}
      : {
          captureWorkspace: (input) =>
            captureWorkspace({
              ...input,
              limits: {
                ...(input.limits ?? DEFAULT_WORKSPACE_CAPTURE_LIMITS),
                partBytes,
              },
            }),
        }),
    ...(options.stash !== undefined && options.stash !== false
      ? {
          captureWorkspace: (input) =>
            captureWorkspace({ ...input, writeStash: true }),
        }
      : {}),
  });
  const { claim, mirror } = await opened(h);
  await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
  if (options.stash === "plain") {
    await git(
      workspace,
      "update-ref",
      "--create-reflog",
      "-m",
      "not a stash",
      "refs/stash",
      "HEAD",
    );
  } else if (options.stash === true) {
    const exclude = join(workspace, ".git", "info", "exclude");
    const kept = await readFile(exclude, "utf8").catch(() => "");
    await writeFile(exclude, `${kept}*.cache\n`);
    await writeFile(join(workspace, "README.md"), "stashed\n");
    await writeFile(join(workspace, "a.cache"), "ignored\n");
    await git(workspace, "stash", "push", "--all", "-m", "with a cache");
  }
  await writeFile(join(workspace, "README.md"), "edited\n");
  if (options.untracked === true) {
    await mkdir(join(workspace, "notes"));
    await writeFile(join(workspace, "notes", "new.txt"), "never added\n");
  }
  if (options.instructions === true) {
    await writeFile(join(workspace, "CLAUDE.md"), "rules the engine wrote\n");
  }
  if (options.ignored === true) {
    const exclude = join(workspace, ".git", "info", "exclude");
    const kept = await readFile(exclude, "utf8").catch(() => "");
    await writeFile(exclude, `${kept}node_modules/\n*.log\n`);
    await mkdir(join(workspace, "node_modules"));
    await writeFile(join(workspace, "node_modules", "dep.js"), "x\n");
    await writeFile(join(workspace, "build output.log"), "x\n");
  }
  const ref = await h.port.capture(ready, {
    scope: scopeOf(claim),
    recheck: async () => ready,
  });
  if (ref === null) {
    throw new Error(`nothing published: ${JSON.stringify(h.warnings)}`);
  }
  const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
  if (bytes === undefined) throw new Error("manifest missing");
  return {
    manifest: claudeCheckpointCodec.decode(bytes),
    objects,
    port: h.port,
    ref,
  };
}

/** The volume a replacement worker finds: whatever was there, or nothing. */
async function replaceWorkspaceWithLeftovers(): Promise<void> {
  await rm(workspace, { force: true, recursive: true });
  await mkdir(workspace);
  await writeFile(join(workspace, "left-behind.txt"), "stale\n");
}

function restoring(
  from: Omit<Published, "port">,
  options: {
    answer?: (request: RestorePlanRequest) => RestorePlanResponse;
    claimed?: Partial<CheckpointRef>;
    fingerprint?:
      | RuntimeFingerprint
      | ((claim: BootstrapClaimResponse) => RuntimeFingerprint);
    earlierSchemeFingerprints?: (
      claim: BootstrapClaimResponse,
    ) => RuntimeFingerprint[];
    sleep?: (ms: number, signal: AbortSignal) => Promise<void>;
    engineStateDir?: string;
    refreshInstructions?: SessionCheckpointsOptions["refreshInstructions"];
  } = {},
) {
  const gateway = new PlanningGateway(
    { restore: { ...from.ref, ...options.claimed } },
    options.answer ?? (() => planOf(from.ref, from.manifest)),
  );
  return harness({
    gateway,
    objects: from.objects,
    ...(options.fingerprint === undefined
      ? {}
      : { fingerprint: options.fingerprint }),
    ...(options.earlierSchemeFingerprints === undefined
      ? {}
      : { earlierSchemeFingerprints: options.earlierSchemeFingerprints }),
    ...(options.sleep === undefined ? {} : { sleep: options.sleep }),
    ...(options.engineStateDir === undefined
      ? {}
      : { engineStateDir: options.engineStateDir }),
    ...(options.refreshInstructions === undefined
      ? {}
      : { refreshInstructions: options.refreshInstructions }),
  });
}

/** A bare remote holding the workspace's history, its `main` the session's branch. */
async function originOfWorkspace(): Promise<string> {
  const origin = join(scratch, "origin.git");
  await git(scratch, "clone", "--quiet", "--bare", workspace, origin);
  return origin;
}

/** One commit on `origin`'s main that rewrites CLAUDE.md; its id. */
async function pushInstructions(origin: string, text: string): Promise<string> {
  return pushChange(origin, (clone) =>
    writeFile(join(clone, "CLAUDE.md"), text),
  );
}

/** One commit on `origin`'s main of whatever `change` does to a clone; its id. */
async function pushChange(
  origin: string,
  change: (clone: string) => Promise<unknown>,
): Promise<string> {
  const clone = join(scratch, "upstream");
  await git(scratch, "clone", "--quiet", origin, clone);
  await change(clone);
  await git(clone, "add", "--all");
  await git(clone, "commit", "--quiet", "-m", "pushed");
  await git(clone, "push", "--quiet", "origin", "HEAD:main");
  return (await git(clone, "rev-parse", "HEAD")).trim();
}

/** What the composition wires: the real fetch, reading `url`'s main. */
function refreshFrom(
  url: string,
): SessionCheckpointsOptions["refreshInstructions"] {
  return (input) =>
    fetchBranchInstructions({
      ...input,
      descriptor: { repository: { id: "sample-app", url, branch: "main" } },
      instructionFiles: ["AGENTS.md", "CLAUDE.md"],
      repositoryTransport: null,
    });
}

/** The instructions commit the next capture after `h`'s restore pins. */
async function nextPin(
  h: ReturnType<typeof harness>,
  claim: BootstrapClaimResponse,
  objects: MemoryCheckpointObjectStore,
): Promise<string | null> {
  return pinOf(await nextCapture(h, claim, objects));
}

/** The checkpoint the next capture after `h`'s restore publishes. */
async function nextCapture(
  h: ReturnType<typeof harness>,
  claim: BootstrapClaimResponse,
  objects: MemoryCheckpointObjectStore,
): Promise<Published> {
  await writeFile(join(workspace, "README.md"), "edited again\n");
  const ref = await h.port.capture(ready, {
    scope: scopeOf(claim),
    recheck: async () => ready,
  });
  if (ref === null) throw new Error(`nothing published: ${h.warnings}`);
  const bytes = await objects.get(ref.manifest_ref);
  if (bytes === undefined) throw new Error("manifest missing");
  return {
    manifest: claudeCheckpointCodec.decode(bytes),
    objects,
    port: h.port,
    ref,
  };
}

/** The instructions commit `published`'s bundle pins. */
async function pinOf({ manifest, objects }: Published): Promise<string | null> {
  const bundle = await objects.get(manifest.workspace.bundle.key);
  if (bundle === undefined) throw new Error("bundle missing");
  await writeFile(join(scratch, "next.bundle"), bundle);
  const staged = await stageCheckpointBundle({
    bundle: join(scratch, "next.bundle"),
    gitCommit: manifest.workspace.gitCommit,
    repository: join(scratch, "next.git"),
    signal: neverStopped(),
  });
  return staged.instructions;
}

/** An S3 client error as the SDK throws it, with the status it answered. */
function answered(status: number, retryAfter?: string): Error {
  return Object.assign(new Error(`status ${status}`), {
    $metadata: { httpStatusCode: status },
    ...(retryAfter === undefined
      ? {}
      : { $response: { headers: { "retry-after": retryAfter } } }),
  });
}

/**
 * `objects` failing its streamed reads, and with `gets` every read, with
 * `failure()` until the clock `sleep` advances reaches `outageMs`. The first
 * streamed read fails mid-body instead.
 */
function outage(
  objects: MemoryCheckpointObjectStore,
  outageMs: number,
  failure: () => Error,
  gets = true,
) {
  let now = 0;
  const get = objects.get.bind(objects);
  const stream = objects.stream.bind(objects);
  let cutMidBody = true;
  objects.get = async (key, version) => {
    if (gets && now < outageMs) throw failure();
    return get(key, version);
  };
  objects.stream = async (key, version) => {
    const body = await stream(key, version);
    if (now >= outageMs || body === undefined) return body;
    if (!cutMidBody) throw failure();
    cutMidBody = false;
    return (async function* () {
      for await (const chunk of body) {
        yield chunk;
        throw Object.assign(new Error("read ECONNRESET"), {
          code: "ECONNRESET",
        });
      }
    })();
  };
  return {
    sleep: async (ms: number) => {
      now += ms;
    },
    elapsed: () => now,
  };
}

describe("SessionCheckpoints restoring a checkpoint", () => {
  test("names the paths .gitignore kept out of the checkpoint, read from beside its manifest", async () => {
    const from = await published({ ignored: true });
    const stored = await from.objects.get(
      ignoredPathsKey(from.ref.manifest_ref),
    );
    expect(JSON.parse(new TextDecoder().decode(stored))).toEqual({
      count: 2,
      paths: ["node_modules/"],
    });
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.unrestored).toEqual({ count: 2, paths: ["node_modules/"] });
    expect(existsSync(join(workspace, "node_modules"))).toBe(false);
  });

  // The publisher reads untracked files back by descriptor, which needs procfs.
  test.skipIf(!existsSync("/proc/self/fd"))(
    "brings the other files back without the untracked links, and names those",
    async () => {
      await writeFile(join(scratch, "outside.txt"), "outside\n");
      await writeFile(join(workspace, "plain.txt"), "kept\n");
      await symlink("plain.txt", join(workspace, "inside-link"));
      await symlink(
        join(scratch, "outside.txt"),
        join(workspace, "outside-link"),
      );
      const from = await published();
      expect(from.manifest.workspace.untracked.map(({ path }) => path)).toEqual(
        ["plain.txt"],
      );
      await replaceWorkspaceWithLeftovers();
      const h = restoring(from);

      const plan = await h.port.restorePlan(
        await claimOf(h.gateway),
        neverStopped(),
      );

      if (plan.mode !== "resume") throw new Error("expected a resume plan");
      expect(await readFile(join(workspace, "plain.txt"), "utf8")).toBe(
        "kept\n",
      );
      for (const link of ["inside-link", "outside-link"]) {
        await expect(lstat(join(workspace, link))).rejects.toMatchObject({
          code: "ENOENT",
        });
      }
      expect(plan.unrestored).toEqual({
        count: 2,
        paths: ["inside-link", "outside-link"],
      });
      expect(await readFile(join(scratch, "outside.txt"), "utf8")).toBe(
        "outside\n",
      );
    },
  );

  test("tells the stash entries the capture left out, read from beside the manifest", async () => {
    const from = await published({ stash: true });
    const stored = await from.objects.get(
      ignoredPathsKey(from.ref.manifest_ref),
    );
    expect(JSON.parse(new TextDecoder().decode(stored))).toEqual({
      count: 0,
      paths: [],
      stash: { ignored: 1, overLimit: 0 },
    });
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.stashLeftOut).toEqual({ ignored: 1, overLimit: 0, skipped: 0 });
    expect(plan.unrestored).toBeUndefined();
  });

  test("counts a stash entry git would not put back, though the capture left none out", async () => {
    const from = await published({ stash: "plain" });
    expect(
      await from.objects.get(ignoredPathsKey(from.ref.manifest_ref)),
    ).toBeUndefined();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.stashLeftOut).toEqual({ ignored: 0, overLimit: 0, skipped: 1 });
  });

  test("a checkpoint with nothing kept out stores no list, and its restore names none", async () => {
    const from = await published();
    expect(
      await from.objects.get(ignoredPathsKey(from.ref.manifest_ref)),
    ).toBeUndefined();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.unrestored).toBeUndefined();
    expect(plan.stashLeftOut).toBeUndefined();
    expect(h.warnings).toEqual([]);
  });

  test("a list that cannot be read costs the notice, not the restore", async () => {
    const from = await published({ ignored: true });
    await from.objects.overwrite(
      ignoredPathsKey(from.ref.manifest_ref),
      new TextEncoder().encode('{"count":1,"paths":["$(rm -rf ~)"]'),
    );
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.unrestored).toBeUndefined();
    expect(plan.restoredRevision).toBe(from.ref.revision);
    expect(h.warnings.map((logged) => logged.event)).toEqual([
      "worker.checkpoint.ignored_paths_unread",
    ]);
  });

  test("puts back the checkout and the transcript, reading each object at the version the checkpoint pinned", async () => {
    const from = await published({ versioned: true, instructions: true });
    expect(from.ref.manifest_version).toBeDefined();
    expect(from.manifest.workspace.bundle.version).toBeDefined();
    expect(from.manifest.transcripts.root.parts[0]?.version).toBeDefined();
    // A later write under the same key is not what the checkpoint verified.
    await from.objects.overwrite(
      from.manifest.workspace.bundle.key,
      new TextEncoder().encode("overwritten"),
    );
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    expect(h.errors).toEqual([]);
    expect(h.gateway.restorePlans[0]?.runtime).toEqual({
      cli_version: runtime.cliVersion,
      engine: runtime.engine,
      profile_sha256: runtime.profileSha256,
      sdk_version: runtime.sdkVersion,
    });
    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.resume).toBe(resume);
    expect(plan.restoredRevision).toBe(from.ref.revision);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
    // Uncommitted before, uncommitted again.
    expect(await git(workspace, "status", "--porcelain")).toBe(
      " M CLAUDE.md\n M README.md\n",
    );
    // CLAUDE.md as fetched, not as the engine left it on disk.
    expect(plan.committedInstructions?.()).toBe("rules as fetched\n");
    expect(plan.sessionStore).toBeDefined();
  });

  test.skipIf(!existsSync("/proc/self/fd"))(
    "puts back a file the turn created but never added, still untracked",
    async () => {
      const from = await published({ untracked: true });
      expect(from.manifest.workspace.untracked).toEqual([
        expect.objectContaining({ bytes: 12, path: "notes/new.txt" }),
      ]);
      await replaceWorkspaceWithLeftovers();
      const h = restoring(from);

      await h.port.restorePlan(await claimOf(h.gateway), neverStopped());

      expect(h.errors).toEqual([]);
      expect(await readFile(join(workspace, "notes", "new.txt"), "utf8")).toBe(
        "never added\n",
      );
      expect(
        await git(workspace, "status", "--porcelain", "--untracked-files=all"),
      ).toBe(" M README.md\n?? notes/new.txt\n");
    },
  );

  test.skipIf(!existsSync("/proc/self/fd"))(
    "puts back an untracked file stored in parts, joined in order",
    async () => {
      // "never added\n" is 12 bytes: parts of 5, 5 and 2.
      const from = await published({ untracked: true, partBytes: 5 });
      expect(
        from.manifest.workspace.untracked.map(({ bytes, offset, path }) => [
          path,
          offset,
          bytes,
        ]),
      ).toEqual([
        ["notes/new.txt", undefined, 5],
        ["notes/new.txt", 5, 5],
        ["notes/new.txt", 10, 2],
      ]);
      await replaceWorkspaceWithLeftovers();
      const h = restoring(from);

      await h.port.restorePlan(await claimOf(h.gateway), neverStopped());

      expect(h.errors).toEqual([]);
      expect(await readFile(join(workspace, "notes", "new.txt"), "utf8")).toBe(
        "never added\n",
      );
    },
  );

  test("writes the resumed transcript where the engine reads it, on the workspace volume", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const config = join(scratch, "home", ".claude");
    const h = restoring(from, { engineStateDir: config });

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    const projects = join(config, "projects");
    expect((await lstat(projects)).isSymbolicLink()).toBe(true);
    expect(await realpath(projects)).toStartWith(
      join(await realpath(workspace), ".git", "werft-transcripts-"),
    );
    const file = join(projects, root.projectKey, `${resume}.jsonl`);
    expect(JSON.parse(await readFile(file, "utf8"))).toEqual({
      type: "user",
      uuid: "u1",
      message: "hi",
    });
    // The engine reads the file; the store hands it nothing and names the
    // uuids instead.
    expect(await plan.sessionStore?.load(root)).toBeNull();
    expect([...(plan.sessionStore?.resumedEntryIds?.() ?? [])]).toEqual(["u1"]);
  });

  test("restores the earlier revision a fallback plan names in place of the claim's damaged pointer", async () => {
    const from = await published({ versioned: true });
    await replaceWorkspaceWithLeftovers();
    const damaged: Partial<CheckpointRef> = {
      revision: from.ref.revision + 1,
      manifest_ref: `sessions/${SESSION}/checkpoints/damaged/manifest.json`,
      manifest_sha256: "f".repeat(64),
    };
    const fallbackFrom = (pointerRevision: number) => () => {
      const answer = planOf(from.ref, from.manifest);
      if (answer.status !== "ready") throw new Error("expected a plan");
      return {
        ...answer,
        plan: {
          ...answer.plan,
          fallback: {
            pointer_revision: pointerRevision,
            skipped: [{ revision: pointerRevision, reason: "manifest gone" }],
          },
        },
      };
    };

    // A fallback from some other pointer is not the claim's to take.
    const stray = restoring(from, {
      claimed: damaged,
      answer: fallbackFrom(from.ref.revision + 2),
    });
    await expect(
      stray.port.restorePlan(await claimOf(stray.gateway), neverStopped()),
    ).rejects.toBeInstanceOf(RestoreRefused);

    const h = restoring(from, {
      claimed: damaged,
      answer: fallbackFrom(from.ref.revision + 1),
    });
    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );
    expect(h.errors).toEqual([]);
    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.restoredRevision).toBe(from.ref.revision);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
  });

  test("a capture after the restore pins the same instructions commit", async () => {
    const from = await published({ instructions: true });
    const pinned = (await git(workspace, "rev-parse", "HEAD")).trim();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);
    const claim = await claimOf(h.gateway);
    await h.port.restorePlan(claim, neverStopped());
    await writeFile(join(workspace, "README.md"), "edited again\n");

    const next = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });

    if (next === null) throw new Error(`nothing published: ${h.warnings}`);
    const bytes = await from.objects.get(next.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    const manifest = claudeCheckpointCodec.decode(bytes);
    expect(manifest.resume).toBe(resume);
    const bundle = await from.objects.get(manifest.workspace.bundle.key);
    if (bundle === undefined) throw new Error("bundle missing");
    await writeFile(join(scratch, "next.bundle"), bundle);
    const staged = await stageCheckpointBundle({
      bundle: join(scratch, "next.bundle"),
      gitCommit: manifest.workspace.gitCommit,
      repository: join(scratch, "next.git"),
      signal: neverStopped(),
    });
    expect(staged.instructions).toBe(pinned);
  });

  test("hands the engine the instructions at the session branch's tip, not the checkpoint's, and pins that commit once an input went to the engine", async () => {
    const from = await published({ instructions: true });
    const pinned = (await git(workspace, "rev-parse", "HEAD")).trim();
    const origin = await originOfWorkspace();
    const tip = await pushInstructions(origin, "rules as changed\n");
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { refreshInstructions: refreshFrom(origin) });
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.committedInstructions?.()).toBe("rules as changed\n");
    expect(plan.instructionsChanged).toBe(true);
    expect(h.warnings).toEqual([]);
    expect(
      h.infos.find(
        ({ event }) => event === "worker.checkpoint.instructions_refreshed",
      )?.fields,
    ).toEqual({
      pinned_commit: pinned,
      commit: tip,
      changed: true,
      bytes: "rules as changed\n".length,
    });
    // The checkout is the checkpoint's: only the worker's own repository fetched.
    expect(await readFile(join(workspace, "CLAUDE.md"), "utf8")).toBe(
      "rules the engine wrote\n",
    );
    expect(await git(workspace, "rev-parse", "HEAD")).toBe(`${pinned}\n`);
    h.port.inputSent();
    expect(await nextPin(h, claim, from.objects)).toBe(tip);
  });

  test("a turn that ended before its input went to the engine pins the checkpoint's instructions, so the next restore finds them changed again", async () => {
    const from = await published({ instructions: true });
    const pinned = (await git(workspace, "rev-parse", "HEAD")).trim();
    const origin = await originOfWorkspace();
    await pushInstructions(origin, "rules as changed\n");
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { refreshInstructions: refreshFrom(origin) });
    const claim = await claimOf(h.gateway);
    const plan = await h.port.restorePlan(claim, neverStopped());
    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.instructionsChanged).toBe(true);

    // The turn's own capture, with no input sent; the attempt ends there.
    const next = await nextCapture(h, claim, from.objects);
    expect(await pinOf(next)).toBe(pinned);

    await replaceWorkspaceWithLeftovers();
    const again = restoring(next, { refreshInstructions: refreshFrom(origin) });
    const resumed = await again.port.restorePlan(
      await claimOf(again.gateway),
      neverStopped(),
    );
    if (resumed.mode !== "resume") throw new Error("expected a resume plan");
    expect(resumed.committedInstructions?.()).toBe("rules as changed\n");
    expect(resumed.instructionsChanged).toBe(true);
  });

  test("a branch whose instructions did not change resumes with them and says nothing changed", async () => {
    const from = await published({ instructions: true });
    const pinned = (await git(workspace, "rev-parse", "HEAD")).trim();
    const origin = await originOfWorkspace();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { refreshInstructions: refreshFrom(origin) });
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.committedInstructions?.()).toBe("rules as fetched\n");
    expect(plan.instructionsChanged).toBeUndefined();
    expect(await nextPin(h, claim, from.objects)).toBe(pinned);
  });

  test("a branch that changed only other files says nothing changed and pins its tip next", async () => {
    const from = await published({ instructions: true });
    const origin = await originOfWorkspace();
    const tip = await pushChange(origin, (clone) =>
      writeFile(join(clone, "README.md"), "unrelated\n"),
    );
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { refreshInstructions: refreshFrom(origin) });
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.committedInstructions?.()).toBe("rules as fetched\n");
    expect(plan.instructionsChanged).toBeUndefined();
    expect(await nextPin(h, claim, from.objects)).toBe(tip);
  });

  test("a branch whose instruction files were removed resumes with none and says they changed", async () => {
    const from = await published({ instructions: true });
    const origin = await originOfWorkspace();
    const tip = await pushChange(origin, (clone) =>
      git(clone, "rm", "--quiet", "--ignore-unmatch", "AGENTS.md", "CLAUDE.md"),
    );
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { refreshInstructions: refreshFrom(origin) });
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.committedInstructions?.()).toBeNull();
    expect(plan.instructionsChanged).toBe(true);
    expect(h.warnings).toEqual([]);
    h.port.inputSent();
    expect(await nextPin(h, claim, from.objects)).toBe(tip);
  });

  test("a branch whose instruction file the worker refuses resumes with the checkpoint's and logs why", async () => {
    const from = await published({ instructions: true });
    const pinned = (await git(workspace, "rev-parse", "HEAD")).trim();
    const origin = await originOfWorkspace();
    // Links that only lead to each other pass any hop limit.
    await pushChange(origin, async (clone) => {
      await rm(join(clone, "CLAUDE.md"));
      await symlink("CLAUDE.md", join(clone, "AGENTS.md"));
      await symlink("AGENTS.md", join(clone, "CLAUDE.md"));
    });
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { refreshInstructions: refreshFrom(origin) });
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.committedInstructions?.()).toBe("rules as fetched\n");
    expect(plan.instructionsChanged).toBeUndefined();
    expect(h.warnings).toEqual([
      {
        event: "worker.checkpoint.instructions_unrefreshed",
        fields: {
          pinned_commit: pinned,
          reason: "it links through too many symlinks",
        },
      },
    ]);
    expect(await nextPin(h, claim, from.objects)).toBe(pinned);
  });

  test("a fetch of the branch that fails resumes with the checkpoint's instructions and logs why", async () => {
    const from = await published({ instructions: true });
    const pinned = (await git(workspace, "rev-parse", "HEAD")).trim();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, {
      refreshInstructions: refreshFrom(join(scratch, "gone.git")),
    });
    const claim = await claimOf(h.gateway);

    const plan = await h.port.restorePlan(claim, neverStopped());

    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(plan.restoredRevision).toBe(from.ref.revision);
    expect(plan.committedInstructions?.()).toBe("rules as fetched\n");
    expect(plan.instructionsChanged).toBeUndefined();
    expect(h.errors).toEqual([]);
    expect(h.warnings).toEqual([
      {
        event: "worker.checkpoint.instructions_unrefreshed",
        fields: {
          pinned_commit: pinned,
          reason: expect.stringContaining("git fetch failed"),
        },
      },
    ]);
    expect(await nextPin(h, claim, from.objects)).toBe(pinned);
  });

  test("refuses a checkpoint the gateway calls incompatible, before touching the workspace", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, {
      answer: () => ({
        status: "incompatible",
        code: "INCOMPATIBLE_CHECKPOINT",
        mismatches: [
          {
            field: "profileSha256",
            expected: "b".repeat(64),
            found: "a".repeat(64),
          },
        ],
      }),
    });

    const refused = h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    await expect(refused).rejects.toBeInstanceOf(RestoreRefused);
    await expect(refused).rejects.toMatchObject({
      code: "INCOMPATIBLE_CHECKPOINT",
    });
    expect(await readFile(join(workspace, "left-behind.txt"), "utf8")).toBe(
      "stale\n",
    );
    expect(h.errors.map(({ event }) => event)).toEqual([
      "worker.checkpoint.restore_refused",
    ]);
  });

  test("streams the bundle to the workspace volume, never through get, and keeps only the staged repository", async () => {
    const from = await published({ instructions: true });
    await replaceWorkspaceWithLeftovers();
    const get = from.objects.get.bind(from.objects);
    from.objects.get = async (key, version) => {
      if (key === from.manifest.workspace.bundle.key) {
        throw new Error("the bundle is read whole");
      }
      return get(key, version);
    };
    const h = restoring(from);

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    expect(plan.mode).toBe("resume");
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(
      (await readdir(workspace)).filter((name) => name.startsWith(".werft-")),
    ).toEqual([]);
    expect(await readdir(join(workspace, ".git", "werft-checkpoint"))).toEqual([
      "checkpoint.git",
    ]);
    // Out of the tree's way: nothing new to commit or capture.
    expect(await git(workspace, "status", "--porcelain")).toBe(
      " M CLAUDE.md\n M README.md\n",
    );
  });

  test("refuses bytes that fail the store's checksum as damage, like a digest mismatch", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const get = from.objects.get.bind(from.objects);
    from.objects.get = async (key, version) => {
      if (key === from.ref.manifest_ref) {
        throw new ObjectIntegrityError(key, {
          cause: new Error(
            'Checksum mismatch: expected "lngI3g==" but received "mONkBA==" in response header "x-amz-checksum-crc32".',
          ),
        });
      }
      return get(key, version);
    };
    const h = restoring(from);

    const refused = h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    await expect(refused).rejects.toBeInstanceOf(RestoreRefused);
    await expect(refused).rejects.toMatchObject({
      code: "CHECKPOINT_DAMAGED",
    });
    expect(await readFile(join(workspace, "left-behind.txt"), "utf8")).toBe(
      "stale\n",
    );
    expect(h.errors.map(({ event }) => event)).toEqual([
      "worker.checkpoint.restore_refused",
    ]);
  });

  test("a checkpoint made under the config the session ran before is checked against that one, and the next is stamped with the new", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const switched = { ...runtime, profileSha256: "c".repeat(64) };
    const h = restoring(from, {
      fingerprint: (claim) =>
        claim.runtime_config.model === "claude-haiku-5" ? switched : runtime,
    });
    const claimed = await claimOf(h.gateway);
    const claim: BootstrapClaimResponse = {
      ...claimed,
      runtime_config: { ...claimed.runtime_config, model: "claude-haiku-5" },
      restore_runtime_configs: [claimed.runtime_config],
    };

    const plan = await h.port.restorePlan(claim, neverStopped());

    expect(h.errors).toEqual([]);
    expect(plan.mode).toBe("resume");
    expect(h.gateway.restorePlans[0]).toMatchObject({
      runtime: { profile_sha256: switched.profileSha256 },
      alternate_profile_sha256s: [runtime.profileSha256],
    });
    const next = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    if (next === null) throw new Error(`nothing published: ${h.warnings}`);
    const bytes = await from.objects.get(next.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    expect(claudeCheckpointCodec.decode(bytes).runtime.profileSha256).toBe(
      switched.profileSha256,
    );
  });

  test("a checkpoint stamped under the earlier digest scheme is offered as an alternate for every config", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const current = { ...runtime, profileSha256: "e".repeat(64) };
    const scheme1 = (claim: BootstrapClaimResponse) => [
      {
        ...runtime,
        profileSha256: claim.runtime_config.model === "old-model" ? "1" : "2",
      },
    ];
    const h = restoring(from, {
      fingerprint: () => current,
      earlierSchemeFingerprints: (claim) =>
        scheme1(claim).map((found) => ({
          ...found,
          profileSha256: found.profileSha256.repeat(64),
        })),
    });
    const claimed = await claimOf(h.gateway);
    const claim: BootstrapClaimResponse = {
      ...claimed,
      restore_runtime_configs: [
        { ...claimed.runtime_config, model: "old-model" },
      ],
    };

    await h.port.restorePlan(claim, neverStopped()).catch(() => undefined);

    expect(h.gateway.restorePlans[0]).toMatchObject({
      runtime: { profile_sha256: current.profileSha256 },
      alternate_profile_sha256s: ["2".repeat(64), "1".repeat(64)],
    });
  });

  test("without the earlier config, a checkpoint from it is refused as incompatible", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, {
      fingerprint: (claim) =>
        claim.runtime_config.model === "claude-haiku-5"
          ? { ...runtime, profileSha256: "c".repeat(64) }
          : runtime,
    });
    const claimed = await claimOf(h.gateway);
    await expect(
      h.port.restorePlan(
        {
          ...claimed,
          runtime_config: {
            ...claimed.runtime_config,
            model: "claude-haiku-5",
          },
        },
        neverStopped(),
      ),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_CHECKPOINT" });
  });

  test("a worker of a later build resumes a checkpoint of the earlier build its claim names, and only that one", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const later = { ...runtime, sdkVersion: "9.9.9", cliVersion: "8.8.8" };
    const sealed = {
      sdk_version: runtime.sdkVersion,
      cli_version: runtime.cliVersion,
    };
    const h = restoring(from, { fingerprint: later });
    const claimed = await claimOf(h.gateway);

    await expect(
      h.port.restorePlan(
        { ...claimed, restorable_runtimes: [{ ...sealed, cli_version: "1" }] },
        neverStopped(),
      ),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_CHECKPOINT" });
    const plan = await h.port.restorePlan(
      { ...claimed, restorable_runtimes: [sealed] },
      neverStopped(),
    );

    expect(plan.mode).toBe("resume");
    expect(h.gateway.restorePlans.at(-1)).toMatchObject({
      runtime: { sdk_version: "9.9.9", cli_version: "8.8.8" },
    });
  });

  test("holds the manifest to this worker's runtime even when the gateway plans it", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, {
      fingerprint: { ...runtime, profileSha256: "c".repeat(64) },
    });

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_CHECKPOINT" });
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(true);
  });

  test("refuses a manifest other than the one the claim pinned", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, { claimed: { manifest_sha256: "f".repeat(64) } });

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toThrow("not the one the claim pinned");
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(true);
  });

  test("refuses a plan for a revision the claim does not name", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from, {
      answer: () => {
        const plan = planOf(from.ref, from.manifest);
        if (plan.status !== "ready") throw new Error("unreachable");
        return {
          ...plan,
          plan: { ...plan.plan, revision: from.ref.revision + 1 },
        };
      },
    });

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toThrow("not the claim's");
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(true);
  });

  test("refuses a bundle whose bytes are not the ones the manifest pinned", async () => {
    const from = await published();
    await from.objects.overwrite(
      from.manifest.workspace.bundle.key,
      new TextEncoder().encode("overwritten"),
    );
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toThrow("not the bytes the manifest pinned");
    // Cleared before the download, which then needs no room beside it; the
    // spool goes with the failure.
    expect(await readdir(workspace)).toEqual([]);
    // Damage fails the claim, which the session counts.
    expect(h.warnings).toEqual([]);
    expect(h.gateway.restorePlans).toHaveLength(1);
  });

  test("refuses a transcript part that is gone, before touching the workspace", async () => {
    const from = await published();
    const part = from.manifest.transcripts.root.parts[0];
    if (part === undefined) throw new Error("part missing");
    from.objects.remove(part.key);
    await replaceWorkspaceWithLeftovers();
    const h = restoring(from);

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toThrow();
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(true);
  });

  test("refuses a manifest whose cwd is not this workspace", async () => {
    const from = await published();
    const elsewhere = join(scratch, "elsewhere");
    await mkdir(elsewhere);
    const h = restoring(from);
    const moved = new SessionCheckpoints({
      fingerprint: () => runtime,
      gateway: h.gateway,
      logger: h.logger,
      objectPrefix: () => `sessions/${SESSION}/`,
      objects: from.objects,
      workspaceRoot: elsewhere,
      instructionFiles: ["AGENTS.md", "CLAUDE.md"],
      runtime: claude,
    });

    // This worker's root is why, not the checkpoint.
    await expect(
      moved.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toMatchObject({ code: "CHECKPOINT_UNAVAILABLE" });
  });

  test("waits out an object store that stops answering for 100s, then restores without counting a failure", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    // Down under the bundle's download, cutting the first one short.
    const down = outage(from.objects, 100_000, () => answered(503), false);
    const h = restoring(from, { sleep: down.sleep });

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    expect(plan.mode).toBe("resume");
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
    expect(down.elapsed()).toBeGreaterThanOrEqual(100_000);
    expect(h.errors).toEqual([]);
    const waits = h.warnings.map(({ event, fields }) => ({
      event,
      retry_in_ms: fields?.retry_in_ms,
    }));
    expect(waits).toEqual(
      [1, 2, 4, 8, 16, 30, 30, 30].map((seconds) => ({
        event: "worker.checkpoint.restore_unavailable",
        retry_in_ms: seconds * 1000,
      })),
    );
    expect(h.warnings[0]?.fields?.reason).toBe("read ECONNRESET");
    // Each round asks for the plan again, as a new attempt would.
    expect(h.gateway.restorePlans).toHaveLength(waits.length + 1);
  });

  test("waits out a gateway that cannot plan while the store is down", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const waited: number[] = [];
    const h = restoring(from, {
      answer: () => {
        if (waited.length < 3) {
          throw new WorkerGatewayRequestError(
            503,
            "BACKEND_UNAVAILABLE",
            "The checkpoint's objects cannot be read right now",
            true,
          );
        }
        return planOf(from.ref, from.manifest);
      },
      sleep: async (ms) => {
        waited.push(ms);
      },
    });

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    expect(plan.mode).toBe("resume");
    expect(waited).toEqual([1_000, 2_000, 4_000]);
    expect(h.errors).toEqual([]);
  });

  test("fails at once when the store refuses the request rather than failing to answer", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const down = outage(from.objects, 100_000, () => answered(403));
    const h = restoring(from, { sleep: down.sleep });

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), neverStopped()),
    ).rejects.toThrow("status 403");
    expect(h.warnings).toEqual([]);
    expect(h.gateway.restorePlans).toHaveLength(1);
  });

  test("gives up waiting on the store once stopped", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const down = outage(from.objects, Number.POSITIVE_INFINITY, () =>
      Object.assign(new Error("connect ECONNREFUSED"), {
        code: "ECONNREFUSED",
      }),
    );
    const stop = new AbortController();
    const h = restoring(from, {
      sleep: async (ms) => {
        await down.sleep(ms);
        if (down.elapsed() > 60_000) stop.abort(new Error("stopped"));
      },
    });

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), stop.signal),
    ).rejects.toThrow("stopped");
    expect(h.warnings.length).toBeGreaterThan(1);
    // The stop says only that it stopped: the wait's last line says why.
    expect(h.errors).toEqual([
      {
        event: "worker.checkpoint.store_wait_ended",
        fields: { reason: "connect ECONNREFUSED", tries: h.warnings.length },
      },
    ]);
  });

  test("never replaces the workspace once stopped", async () => {
    const from = await published();
    await replaceWorkspaceWithLeftovers();
    const stop = new AbortController();
    const h = restoring(from, {
      answer: () => {
        // Stopped while the plan was on its way back.
        stop.abort(new Error("stopped"));
        return planOf(from.ref, from.manifest);
      },
    });

    await expect(
      h.port.restorePlan(await claimOf(h.gateway), stop.signal),
    ).rejects.toThrow("stopped");
    expect(await readFile(join(workspace, "left-behind.txt"), "utf8")).toBe(
      "stale\n",
    );
    expect(h.port.mirror()).toBeUndefined();
  });
});

// A restarted session: the claim names no checkpoint to resume and keeps the
// retired one for its workspace alone.
describe("SessionCheckpoints taking a sealed volume as it is", () => {
  const nonce = "ab".repeat(32);
  const ignored = () => join(workspace, "node_modules", "dep.js");

  /** A published turn whose volume was then sealed, as the exit leaves it. */
  async function sealed() {
    const from = await published({ ignored: true });
    const offer = await from.port.workspaceSeal();
    if (offer === undefined) throw new Error("nothing to seal");
    await writeFile(join(workspace, ".git", "werft-workspace-stamp"), nonce);
    return { from, offer };
  }

  async function reopen(
    { from, offer }: Awaited<ReturnType<typeof sealed>>,
    options: Parameters<typeof restoring>[1] = {},
    switched = (claim: BootstrapClaimResponse) => claim,
  ) {
    const h = restoring(from, options);
    const claim = switched(await claimOf(h.gateway));
    const plan = await h.port.restorePlan(
      {
        ...claim,
        workspace: { ...claim.workspace, repository: null },
        workspace_reuse: { nonce, fingerprint: offer.fingerprint },
      },
      neverStopped(),
    );
    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    return { h, plan };
  }

  test("keeps what no checkpoint carries, and says which revision it is", async () => {
    const volume = await sealed();

    const { h, plan } = await reopen(volume);

    expect(h.infos.filter((line) => line.event.includes("reuse"))).toEqual([]);
    expect(existsSync(ignored())).toBe(true);
    expect(plan.restoredRevision).toBe(volume.from.ref.revision);
    expect(plan.unrestored).toBeUndefined();
    expect(existsSync(join(workspace, ".git", "werft-workspace-stamp"))).toBe(
      false,
    );
    expect(declines(h.infos)).toEqual([]);
    // What the worker counts the start as.
    expect(plan.reusedVolume).toBe(true);
  });

  test("is kept after a change of model", async () => {
    const volume = await sealed();

    await reopen(
      volume,
      {
        fingerprint: (claim) =>
          claim.runtime_config.model === "claude-haiku-5"
            ? { ...runtime, profileSha256: "c".repeat(64) }
            : runtime,
      },
      (claim) => ({
        ...claim,
        runtime_config: { ...claim.runtime_config, model: "claude-haiku-5" },
        restore_runtime_configs: [claim.runtime_config],
      }),
    );

    expect(existsSync(ignored())).toBe(true);
  });

  const missing = () => join(scratch, "missing.git");
  const silent = () => "http://127.0.0.1:1/docs.git";
  test.each([
    ["has no repository there", missing, true, ["attach_failed"], 2],
    ["gets no answer", silent, true, ["attach_failed"], 2],
    ["fails after a restore", missing, false, [], 1],
  ])(
    "starts from the checkpoint when a fetch %s",
    async (_name, remote, offered, reasons, plans) => {
      const volume = await sealed();
      const docs = join(scratch, "docs");
      await mkdir(docs);
      await git(docs, "init", "--quiet", "--initial-branch=trunk");
      await writeFile(join(docs, "OLD.md"), "old\n");
      await git(docs, "add", "--all");
      await git(docs, "commit", "--quiet", "-m", "docs");
      const commit = (await git(docs, "rev-parse", "HEAD")).trim();
      const real = new GitWorkspace(workspace, []);
      const listed = { id: "docs", url: docs, branch: "trunk", commit };
      await real.attachRepository(listed, neverStopped());

      const h = restoring(volume.from);
      const claim = await claimOf(h.gateway);
      const startup = new WorkerStartup({
        checkpoints: h.port,
        logger: h.logger,
        options: { workspace: real, gateway: h.gateway },
        preparation: new AbortController(),
        scope: scopeOf(claim),
        untilStopped: <T>(work: Promise<T>) => work,
        withRetry: <T>(call: () => Promise<T>) => call(),
      } as unknown as WorkerStartupDeps);
      const plan = await startup.startUp({
        ...claim,
        workspace: {
          repository: null,
          additional_repositories: [{ ...listed, url: remote() }],
        },
        ...(offered
          ? {
              workspace_reuse: {
                nonce,
                fingerprint: volume.offer.fingerprint,
              },
            }
          : {}),
      });

      if (plan?.mode !== "resume") throw new Error("expected a resume plan");
      expect(plan.reusedVolume).toBeUndefined();
      expect(existsSync(ignored())).toBe(false);
      await expect(git(workspace, "cat-file", "-e", commit)).rejects.toThrow();
      expect(declines(h.infos)).toEqual(reasons);
      expect(h.gateway.restorePlans).toHaveLength(plans);
      expect(startup["startKind"]).toBe("restore");
    },
  );

  /** An object nothing refers to, holding what its name does not say. */
  async function spoiledObject() {
    const loose = async (body: string) => {
      const source = join(workspace, ".git", "werft-loose");
      await writeFile(source, body);
      const oid = (await git(workspace, "hash-object", "-w", source)).trim();
      await rm(source);
      return join(workspace, ".git", "objects", oid.slice(0, 2), oid.slice(2));
    };
    const [spoiled, other] = [await loose("one\n"), await loose("two\n")];
    await rm(spoiled);
    await writeFile(spoiled, await readFile(other));
  }

  test.each([
    [
      "a disk under another seal",
      "other_seal",
      () =>
        writeFile(
          join(workspace, ".git", "werft-workspace-stamp"),
          "cd".repeat(32),
        ),
    ],
    [
      "a disk without one",
      "no_seal",
      () => rm(join(workspace, ".git", "werft-workspace-stamp")),
    ],
    [
      "a tracked file changed since",
      "workspace_changed",
      () => writeFile(join(workspace, "README.md"), "later\n"),
    ],
    [
      "a new file since",
      "workspace_changed",
      () => writeFile(join(workspace, "later.txt"), "later\n"),
    ],
    [
      "a restore that never finished",
      "unfinished_restore",
      () => mkdir(join(workspace, ".werft-restore-abc123")),
    ],
    [
      "a git directory git may not be run on",
      "git_directory",
      () => mkdir(join(workspace, ".git", "modules")),
    ],
    ["an object that is not sound", "unsound_objects", spoiledObject],
  ])("restores over %s", async (_name, reason, change) => {
    const volume = await sealed();
    await change();

    const { h, plan } = await reopen(volume);

    expect(existsSync(ignored())).toBe(false);
    expect(plan.restoredRevision).toBe(volume.from.ref.revision);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(declines(h.infos)).toEqual([reason]);
  });

  test("offers no seal once the workspace has moved on from the checkpoint", async () => {
    const from = await published();
    await writeFile(join(workspace, "README.md"), "moved on\n");

    expect(await from.port.workspaceSeal()).toBeUndefined();
  });
});

describe("SessionCheckpoints bringing back a workspace without its conversation", () => {
  async function restarted(
    from: Published,
    options: Parameters<typeof restoring>[1] = {},
  ) {
    const h = restoring(from, options);
    const claim: BootstrapClaimResponse = {
      ...(await claimOf(h.gateway)),
      restore: null,
      workspace_restore: from.ref,
    };
    return { h, claim };
  }

  async function workspaceGone(): Promise<void> {
    await rm(workspace, { force: true, recursive: true });
    await mkdir(workspace);
  }

  test("keeps the workspace the volume still holds as it is, and asks for no plan", async () => {
    const from = await published({ instructions: true });
    // Written after the last checkpoint: only the volume has it.
    await writeFile(join(workspace, "README.md"), "edited since the save\n");
    await writeFile(join(workspace, "later.txt"), "never saved\n");
    const { h, claim } = await restarted(from);

    expect(await h.port.workspaceRestore(claim)).toBeNull();
    const plan = await h.port.restorePlan(claim, neverStopped());

    expect(h.errors).toEqual([]);
    expect(plan.mode).toBe("new");
    expect(plan.sessionStore).toBeDefined();
    expect(h.gateway.restorePlans).toEqual([]);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited since the save\n",
    );
    expect(await readFile(join(workspace, "later.txt"), "utf8")).toBe(
      "never saved\n",
    );
  });

  test("writes the checkpoint's tree over the workspace a stale volume still holds", async () => {
    const from = await published({ instructions: true });
    // What an earlier worker left there, before the turns run elsewhere.
    await writeFile(join(workspace, "README.md"), "an older turn's\n");
    await writeFile(join(workspace, "older.txt"), "gone since\n");
    const { h, claim } = await restarted(from);
    const stale = { ...claim, workspace_stale: true as const };

    expect(await h.port.clearStale(stale, neverStopped())).toBe(false);
    expect(await h.port.workspaceRestore(stale)).toEqual(from.ref);
    const plan = await h.port.restorePlan(stale, neverStopped());

    expect(h.errors).toEqual([]);
    expect(plan).toMatchObject({ mode: "new" });
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(existsSync(join(workspace, "older.txt"))).toBe(false);
  });

  test("saves the next turn once a workspace too large to save is written over", async () => {
    const from = await published();
    await writeFile(join(workspace, "big.bin"), randomBytes(200_000));
    await git(workspace, "add", "big.bin");
    await git(workspace, "commit", "--quiet", "-m", "too large to save");
    const turnSaved = async (
      said: Pick<
        BootstrapClaimResponse,
        "execution_generation" | "workspace_stale"
      >,
    ) => {
      const { h, claim: restart } = await restarted(from);
      const claim = {
        ...restart,
        ...said,
        checkpoint_workspace_limit_bytes: 100_000,
      };
      await h.port.clearStale(claim, neverStopped());
      const plan = await h.port.restorePlan(claim, neverStopped());
      await (plan.sessionStore as TranscriptMirror).append(root, [
        { type: "user", uuid: "u2", message: "go on" },
      ]);
      const refusals: string[] = [];
      const ref = await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
        refused: ({ reason }) => refusals.push(reason),
      });
      return { saved: ref !== null, refusals };
    };

    // Kept as it is, it keeps the new context from being saved as well.
    expect(await turnSaved({ execution_generation: 2 })).toEqual({
      saved: false,
      refusals: ["workspace_too_large"],
    });
    expect(existsSync(join(workspace, "big.bin"))).toBe(true);

    expect(
      await turnSaved({ execution_generation: 3, workspace_stale: true }),
    ).toEqual({ saved: true, refusals: [] });
    expect(existsSync(join(workspace, "big.bin"))).toBe(false);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
  });

  test.each([
    ["with room for both", null],
    ["with no room for both", "download"],
    ["with no room to begin beside it", "spool"],
  ])(
    "gives up what a stale volume holds only for a checkpoint found whole, %s",
    async (_, full) => {
      const from = await published();
      const { key } = from.manifest.workspace.bundle;
      const kept = join(workspace, "later.txt");
      await writeFile(kept, "never saved\n");
      const stream = from.objects.stream.bind(from.objects);
      const restore = async (whole: boolean) => {
        let left = full === "download" ? 1 : 0;
        from.objects.stream = async (...asked) => {
          if (left > 0) {
            left -= 1;
            throw new Error("ENOSPC: no space left on device, write");
          }
          return asked[0] === key && !whole ? undefined : stream(...asked);
        };
        const { h, claim } = await restarted(from);
        const stale = { ...claim, workspace_stale: true as const };
        await h.port.clearStale(stale, neverStopped());
        if (full !== "spool") return h.port.restorePlan(stale, neverStopped());
        const spool = spyOn(fsPromises, "mkdtemp").mockImplementationOnce(
          async () => {
            throw new Error("ENOSPC: no space left on device, mkdtemp");
          },
        );
        try {
          return await h.port.restorePlan(stale, neverStopped());
        } finally {
          expect(spool).toHaveBeenCalled();
          spool.mockRestore();
        }
      };

      await expect(restore(false)).rejects.toMatchObject({
        code: "CHECKPOINT_DAMAGED",
      });
      expect(await readFile(kept, "utf8")).toBe("never saved\n");

      expect(await restore(true)).toMatchObject({ mode: "new" });
      expect(existsSync(kept)).toBe(false);
      expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
        "edited\n",
      );
    },
  );

  test("keeps what a stale volume holds where a download fails for anything but room", async () => {
    const from = await published();
    const kept = join(workspace, "later.txt");
    await writeFile(kept, "never saved\n");
    const stream = from.objects.stream.bind(from.objects);
    let failed = false;
    from.objects.stream = async (...asked) => {
      if (failed) return stream(...asked);
      failed = true;
      throw new Error("the store hung up");
    };
    const { h, claim } = await restarted(from);
    const stale = { ...claim, workspace_stale: true as const };
    await h.port.clearStale(stale, neverStopped());

    await expect(h.port.restorePlan(stale, neverStopped())).rejects.toThrow(
      "the store hung up",
    );
    expect(await readFile(kept, "utf8")).toBe("never saved\n");
  });

  test("brings the checkpoint's tree back onto an empty volume, uncommitted edits included, and starts a new engine session with no transcript", async () => {
    const from = await published({ instructions: true });
    await workspaceGone();
    const config = join(scratch, "home", ".claude");
    const { h, claim } = await restarted(from, { engineStateDir: config });

    expect(await h.port.workspaceRestore(claim)).toEqual(from.ref);
    const plan = await h.port.restorePlan(claim, neverStopped());

    expect(h.errors).toEqual([]);
    expect(h.gateway.restorePlans).toMatchObject([{ workspace_only: true }]);
    // No conversation: nothing to resume, and no transcript on the volume.
    expect(plan).toMatchObject({ mode: "new" });
    expect("resume" in plan).toBe(false);
    expect(plan.sessionStore).toBeDefined();
    expect(await plan.sessionStore?.load(root)).toBeNull();
    expect(
      existsSync(join(config, "projects", root.projectKey, `${resume}.jsonl`)),
    ).toBe(false);
    // The files, as the turn left them: uncommitted before, uncommitted again.
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(await git(workspace, "status", "--porcelain")).toBe(
      " M CLAUDE.md\n M README.md\n",
    );
    // CLAUDE.md as fetched, which the preparer read none of.
    expect(plan.committedInstructions?.()).toBe("rules as fetched\n");
  });

  test.skipIf(!existsSync("/proc/self/fd"))(
    "brings back a file the turn created but never added, still untracked",
    async () => {
      const from = await published({ untracked: true });
      await workspaceGone();
      const { h, claim } = await restarted(from);

      await h.port.restorePlan(claim, neverStopped());

      expect(h.errors).toEqual([]);
      expect(await readFile(join(workspace, "notes", "new.txt"), "utf8")).toBe(
        "never added\n",
      );
      expect(
        await git(workspace, "status", "--porcelain", "--untracked-files=all"),
      ).toBe(" M README.md\n?? notes/new.txt\n");
    },
  );

  test("starts over a restore an earlier attempt was stopped in the middle of", async () => {
    const from = await published();
    await workspaceGone();
    // What that attempt left: its spool, and part of a tree.
    await mkdir(join(workspace, ".werft-restore-a1B2c3"));
    await writeFile(join(workspace, "README.md"), "half written\n");
    const { h, claim } = await restarted(from);

    expect(await h.port.workspaceRestore(claim)).toEqual(from.ref);
    await h.port.restorePlan(claim, neverStopped());

    expect(h.errors).toEqual([]);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );
    expect(existsSync(join(workspace, ".werft-restore-a1B2c3"))).toBe(false);
  });

  test("brings back a workspace another runtime build saved: the same checkpoint is refused only when its conversation is resumed", async () => {
    const from = await published();
    await workspaceGone();
    const other = { ...runtime, sdkVersion: "9.9.9" };
    const { h, claim } = await restarted(from, { fingerprint: other });

    const plan = await h.port.restorePlan(claim, neverStopped());

    expect(plan.mode).toBe("new");
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "edited\n",
    );

    await workspaceGone();
    const resuming = restoring(from, { fingerprint: other });
    await expect(
      resuming.port.restorePlan(
        await claimOf(resuming.gateway),
        neverStopped(),
      ),
    ).rejects.toMatchObject({ code: "INCOMPATIBLE_CHECKPOINT" });
  });

  test.each([
    ["for a setting", {}, "CHECKPOINT_UNAVAILABLE"],
    ["for its damage", { damaged: true as const }, "CHECKPOINT_DAMAGED"],
  ])(
    "fails the claim when the gateway cannot plan the workspace, rather than start on an empty one: %s",
    async (_, said, code) => {
      const from = await published();
      await workspaceGone();
      const { h, claim } = await restarted(from, {
        answer: () => ({
          status: "unavailable",
          code: "CHECKPOINT_UNAVAILABLE",
          reason: "the bundle is refused",
          ...said,
        }),
      });

      await expect(
        h.port.restorePlan(claim, neverStopped()),
      ).rejects.toMatchObject({ code });
      expect(h.port.mirror()).toBeUndefined();
    },
  );

  test.each([
    ["the manifest", (from: Published) => from.ref.manifest_ref],
    ["the bundle", (from: Published) => from.manifest.workspace.bundle.key],
  ])(
    "releases the claim saying the checkpoint is damaged where %s went after the plan",
    async (_, gone) => {
      const from = await published();
      await workspaceGone();
      const { h, claim } = await restarted(from);
      from.objects.remove(gone(from));

      const refused = await h.port
        .restorePlan(claim, neverStopped())
        .catch((error: unknown) => error);

      expect(
        isRestoreRefusedReason("CHECKPOINT_DAMAGED", releaseReason(refused)),
      ).toBe(true);
    },
  );

  test("the first checkpoint after it stands on its own: no bundle of the retired ones under it, and the new conversation's id", async () => {
    const from = await published();
    await workspaceGone();
    const { h, claim } = await restarted(from);
    // As on the server: the pointer still stands at the retired checkpoint,
    // so the next revision is the one right after it.
    h.gateway.checkpointRevision = from.ref.revision;
    const plan = await h.port.restorePlan(claim, neverStopped());
    if (plan.sessionStore === undefined) throw new Error("no mirror");
    const fresh = {
      projectKey: root.projectKey,
      sessionId: "engine-session-2",
    };
    await plan.sessionStore.append(fresh, [
      { type: "user", uuid: "n1", message: "again" },
    ]);
    await writeFile(
      join(workspace, "README.md"),
      "edited in the new context\n",
    );

    const renewed: CheckpointPreparation = {
      status: "ready",
      checkpoint: { ...engineBuild, resume: fresh.sessionId },
    };
    const next = await h.port.capture(renewed, {
      scope: scopeOf(claim),
      recheck: async () => renewed,
    });

    if (next === null) throw new Error(`nothing published: ${h.warnings}`);
    const bytes = await from.objects.get(next.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    const manifest = claudeCheckpointCodec.decode(bytes);
    expect(manifest.workspace.baseBundles ?? []).toEqual([]);
    expect(manifest.resume).toBe(fresh.sessionId);
  });
});

describe("a long session's transcript", () => {
  const context = (claim: BootstrapClaimResponse) => ({
    scope: scopeOf(claim),
    recheck: async () => ready,
  });

  test("publishes a mirror of 25,000 parts under the manifest's object limit", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    const expected = [];
    for (let index = 0; index < 25_000; index += 1) {
      const entry = { type: "user", uuid: `u${index}`, message: `m${index}` };
      expected.push(entry);
      await mirror.append(root, [entry]);
    }

    const ref = await h.port.capture(ready, context(claim));

    expect(h.warnings).toEqual([]);
    if (ref === null) throw new Error("nothing published");
    const bytes = await h.objects.get(ref.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    const manifest = claudeCheckpointCodec.decode(bytes);
    const referenced =
      1 +
      manifest.workspace.untracked.length +
      manifest.transcripts.root.parts.length;
    expect(referenced).toBeLessThan(20_000);
    expect(manifest.transcripts.root.parts.length).toBeLessThan(10);
    expect(manifest.transcripts.root.entryCount).toBe(25_000);
    expect(await mirror.load(root)).toEqual(expected);
  }, 60_000);

  test("a merged part that fails to upload is publish_failed, and the next capture merges it", async () => {
    const objects = createMemoryCheckpointObjectStore();
    const putImmutable = objects.putImmutable.bind(objects);
    let refuse = true;
    objects.putImmutable = async (key, bytes) => {
      if (refuse && key.includes("/merged-")) {
        throw new Error("store unavailable");
      }
      return putImmutable(key, bytes);
    };
    const h = harness({ objects });
    const { claim, mirror } = await opened(h);
    for (let index = 0; index < 600; index += 1) {
      await mirror.append(root, [{ type: "user", uuid: `u${index}` }]);
    }

    expect(await h.port.capture(ready, context(claim))).toBeNull();

    expect(
      h.gateway.checkpointRequests
        .map((request) => request.preparation)
        .filter((preparation) => preparation.status === "rejected"),
    ).toEqual([
      {
        status: "rejected",
        reason: "publish_failed",
        detail: "publish: store unavailable",
      },
    ]);
    // Nothing a finalize could commit: the last checkpoint stays the one
    // the session resumes from.
    expect(objects.keys().some((key) => key.endsWith("/manifest.json"))).toBe(
      false,
    );

    refuse = false;
    const ref = await h.port.capture(ready, context(claim));
    if (ref === null) throw new Error("nothing published");
    const bytes = await objects.get(ref.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    const parts = claudeCheckpointCodec.decode(bytes).transcripts.root.parts;
    expect(parts).toHaveLength(1);
    expect(parts[0]?.key).toContain("/merged-");
  });

  test("a transcript part over the size limit stops the publish before anything is requested or uploaded", async () => {
    const h = harness();
    const { claim, mirror } = await opened(h);
    // Enough parts that a capture within the limit would merge them.
    for (let index = 0; index < 600; index += 1) {
      await mirror.append(root, [{ type: "user", uuid: `u${index}` }]);
    }
    await mirror.append(root, [
      {
        type: "user",
        uuid: "big",
        message: "x".repeat(MAX_TRANSCRIPT_PART_BYTES),
      },
    ]);

    expect(await h.port.capture(ready, context(claim))).toBeNull();

    expect(h.warnings[0]).toMatchObject({
      event: "worker.checkpoint.transcript_limit",
      fields: { reason: "transcript_part_too_large" },
    });
    // Its own reason, not publish_failed, and no revision was asked for.
    expect(
      h.gateway.checkpointRequests.map((request) => request.preparation),
    ).toEqual([
      {
        status: "rejected",
        reason: "transcript_part_too_large",
        detail: expect.stringMatching(/over the \d+-byte part limit$/),
      },
    ]);
    expect(
      h.objects
        .keys()
        .some(
          (key) =>
            key.endsWith("/manifest.json") ||
            key.includes("/merged-") ||
            key.includes("/workspace-"),
        ),
    ).toBe(false);
  });
});

describe("transcript limits, judged against limits a test sets", () => {
  const context = (claim: BootstrapClaimResponse) => ({
    scope: scopeOf(claim),
    recheck: async () => ready,
  });
  // Mutated once the transcript is written, so each test can put the limit
  // exactly at, or one byte from, the size it produced.
  async function sized(limits: { partBytes: number; totalBytes: number }) {
    const h = harness({ transcriptLimits: limits });
    const { claim, mirror } = await opened(h);
    for (let index = 0; index < 20; index += 1) {
      await mirror.append(root, [
        { type: "user", uuid: `u${index}`, message: "y".repeat(100) },
      ]);
    }
    const sizes = await (mirror as CapturingMirror).transcriptSizes(resume);
    if (sizes === null) throw new Error("expected a root transcript");
    const total = sizes.reduce((sum, part) => sum + part.bytes, 0);
    return { claim, h, mirror: mirror as CapturingMirror, sizes, total };
  }
  const nearLimit = (h: ReturnType<typeof harness>) =>
    h.warnings.filter(
      (logged) => logged.event === "worker.checkpoint.transcript_near_limit",
    );
  const reasons = (h: ReturnType<typeof harness>) =>
    h.gateway.checkpointRequests.map((request) =>
      request.preparation.status === "ready"
        ? "ready"
        : request.preparation.reason,
    );

  test("a transcript just under 80% of the limit publishes with no warning", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, total } = await sized(limits);
    // The smallest limit whose warning threshold is still above the total.
    limits.totalBytes = Math.ceil((total + 1) / 0.8);
    while (transcriptWarnBytes(limits) <= total) limits.totalBytes += 1;
    expect(transcriptWarnBytes(limits)).toBe(total + 1);

    expect(await h.port.capture(ready, context(claim))).not.toBeNull();
    expect(nearLimit(h)).toEqual([]);
    expect(reasons(h)).toEqual(["ready"]);
  });

  test("a transcript at 80% of the limit publishes and warns", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, total } = await sized(limits);
    limits.totalBytes = Math.ceil(total / 0.8);
    while (transcriptWarnBytes(limits) > total) limits.totalBytes -= 1;
    while (transcriptWarnBytes(limits) < total) limits.totalBytes += 1;
    expect(transcriptWarnBytes(limits)).toBe(total);

    expect(await h.port.capture(ready, context(claim))).not.toBeNull();
    expect(nearLimit(h)).toEqual([
      {
        event: "worker.checkpoint.transcript_near_limit",
        fields: { transcript_bytes: total, limit_bytes: limits.totalBytes },
      },
    ]);
    expect(reasons(h)).toEqual(["ready"]);
  });

  test("a transcript exactly at the limit still publishes", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, total } = await sized(limits);
    limits.totalBytes = total;

    expect(await h.port.capture(ready, context(claim))).not.toBeNull();
    expect(reasons(h)).toEqual(["ready"]);
  });

  test("a transcript one byte over the limit is transcript_too_large before any upload", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, total } = await sized(limits);
    limits.totalBytes = total - 1;
    const before = h.objects.keys().length;

    expect(await h.port.capture(ready, context(claim))).toBeNull();
    expect(reasons(h)).toEqual(["transcript_too_large"]);
    expect(h.gateway.checkpointRequests[0]?.preparation).toEqual({
      status: "rejected",
      reason: "transcript_too_large",
      detail: `the transcript is ${total} bytes, over the ${total - 1}-byte limit`,
    });
    // Nothing went up: no bundle, no merged part, no manifest.
    expect(h.objects.keys().length).toBe(before);
  });

  test("a part one byte over the part limit is transcript_part_too_large", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, sizes, total } = await sized(limits);
    // The parts fit the total; the largest of them is one byte too many.
    limits.totalBytes = total;
    limits.partBytes = Math.max(...sizes.map((part) => part.bytes)) - 1;

    expect(await h.port.capture(ready, context(claim))).toBeNull();
    expect(reasons(h)).toEqual(["transcript_part_too_large"]);
  });

  test("a transcript that outgrew the limit after the size check is still transcript_too_large", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, mirror, total } = await sized(limits);
    limits.totalBytes = total - 1;
    // As if it grew past the limit between the size check and the capture.
    mirror.transcriptSizes = async () => null;

    expect(await h.port.capture(ready, context(claim))).toBeNull();
    expect(reasons(h)).toEqual(["ready", "transcript_too_large"]);
  });

  /** One the engine has summarized, and left the beginning out of its own file. */
  async function summarized(limitOf: (total: number) => number) {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const engineStateDir = join(scratch, "home", ".claude");
    const h = harness({ engineStateDir, transcriptLimits: limits });
    const { claim, mirror } = await opened(h);
    const early = Array.from({ length: 20 }, (_, index) => ({
      type: "user",
      uuid: `u${index}`,
      message: "y".repeat(100),
    }));
    const kept = [
      { type: "system", subtype: "compact_boundary", uuid: "summary" },
      { type: "user", uuid: "after", message: "go on" },
    ];
    await mirror.append(root, [...early, ...kept]);
    const directory = join(engineStateDir, "projects", root.projectKey);
    await mkdir(directory, { recursive: true });
    await writeFile(
      join(directory, `${resume}.jsonl`),
      kept.map((entry) => `${JSON.stringify(entry)}\n`).join(""),
    );
    const sizes = await (mirror as CapturingMirror).transcriptSizes(resume);
    const total = (sizes ?? []).reduce((sum, part) => sum + part.bytes, 0);
    limits.totalBytes = limitOf(total);
    const archived = () =>
      h.objects.keys().filter((key) => key.includes("/transcript-archive/"));
    return { archived, claim, h };
  }

  test("a transcript past the limit is judged by what is left once its summarized beginning is archived", async () => {
    const { archived, claim, h } = await summarized((total) => total - 1);

    expect(await h.port.capture(ready, context(claim))).not.toBeNull();
    expect(reasons(h)).toEqual(["ready"]);
    expect(archived()).toHaveLength(2);
    expect(h.infos.map(({ event }) => event)).toContain(
      "worker.checkpoint.transcript_shortened",
    );
  });

  test("the checkpoint a finished turn went without leaves the summarized beginning out too", async () => {
    const { archived, claim, h } = await summarized((total) => total - 1);

    expect(
      await h.port.capture(ready, {
        ...context(claim),
        captureKind: "between_turns",
      }),
    ).not.toBeNull();
    expect(archived()).toHaveLength(2);
  });

  test.each([
    { point: "approval_wait" as const },
    {
      workerState: {
        pendingApprovals: [
          {
            input: { command: "ls" },
            inputHash: "f".repeat(64),
            kind: "permission" as const,
            requestId: "req_1",
            tool: "Bash",
            toolCallId: "toolu_1",
          },
        ],
      },
    },
  ])("a turn that is to go on keeps every line: %j", async (waiting) => {
    const { archived, claim, h } = await summarized((total) => total + 1);

    expect(
      await h.port.capture(ready, { ...context(claim), ...waiting }),
    ).not.toBeNull();
    expect(archived()).toEqual([]);
  });

  /** Refuses every write to the archive until the answer is called. */
  function archiveClosed({ objects }: ReturnType<typeof harness>) {
    const put = objects.putImmutable;
    objects.putImmutable = async (key, ...rest) => {
      if (key.includes("/transcript-archive/")) throw answered(403);
      return put.call(objects, key, ...rest);
    };
    return () => {
      objects.putImmutable = put;
    };
  }

  test("an archive that cannot be written costs a transcript within the limit nothing", async () => {
    const { archived, claim, h } = await summarized((total) => total + 1);
    archiveClosed(h);

    expect(await h.port.capture(ready, context(claim))).not.toBeNull();
    expect(reasons(h)).toEqual(["ready"]);
    expect(archived()).toEqual([]);
    expect(h.warnings.map(({ event }) => event)).toContain(
      "worker.checkpoint.transcript_not_shortened",
    );
  });

  test("one past the limit whose archive cannot be written is not called too large, and the next capture shortens it", async () => {
    const { archived, claim, h } = await summarized((total) => total - 1);
    const reopen = archiveClosed(h);

    await expect(h.port.capture(ready, context(claim))).rejects.toThrow();
    expect(reasons(h)).toEqual([]);

    reopen();
    expect(
      await h.port.capture(ready, {
        ...context(claim),
        captureKind: "between_turns",
      }),
    ).not.toBeNull();
    expect(archived()).toHaveLength(2);
  });

  test("a limit the gateway did not record keeps the capture from answering", async () => {
    const limits = { partBytes: 1 << 20, totalBytes: 1 << 20 };
    const { claim, h, total } = await sized(limits);
    limits.totalBytes = total - 1;
    h.gateway.requestCheckpoint = async () => {
      throw new Error("restarting");
    };

    await expect(h.port.capture(ready, context(claim))).rejects.toThrow(
      "The transcript is past its limits and the gateway did not record it: restarting",
    );
  });
});

describe("restoring a transcript over the size limit", () => {
  test("is refused before any transcript part is fetched", async () => {
    const from = await published();
    // A real revision of one part just over the limit, pinned where nothing
    // is ever read from.
    const elsewhere = (await opened(harness())).mirror as CapturingMirror;
    await elsewhere.append(root, [
      {
        type: "user",
        uuid: "big",
        message: "x".repeat(MAX_TRANSCRIPT_PART_BYTES),
      },
    ]);
    const revision = await elsewhere.captureRevision(root);
    if (revision === null) throw new Error("expected a revision");
    const oversized: CheckpointManifest = {
      ...from.manifest,
      transcripts: { ...from.manifest.transcripts, root: revision },
    };
    const encoded = claudeCheckpointCodec.encode(oversized);
    await from.objects.overwrite(from.ref.manifest_ref, encoded.bytes);
    const ref = { ...from.ref, manifest_sha256: encoded.sha256 };
    await replaceWorkspaceWithLeftovers();
    const h = restoring({ manifest: oversized, objects: from.objects, ref });
    from.objects.resetReads();

    const refused = h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );

    await expect(refused).rejects.toBeInstanceOf(RestoreRefused);
    await expect(refused).rejects.toThrow(/over the \d+-byte part limit/);
    expect(from.objects.reads()).toEqual([from.ref.manifest_ref]);
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(true);
  });
});

describe("a bundle built on the checkpoint before", () => {
  /** Two turns of one run, the gateway committing the first in between. */
  async function twoTurns(
    between: (
      h: ReturnType<typeof harness>,
      first: CheckpointManifest,
      scope: ReturnType<typeof scopeOf>,
    ) => Promise<void> = async () => {},
  ) {
    const h = harness();
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    await writeFile(
      join(workspace, "random.txt"),
      crypto.getRandomValues(new Uint8Array(64 * 1024)).join(),
    );
    await git(workspace, "add", "random.txt");
    await git(workspace, "commit", "--quiet", "-m", "big");
    const turn = { scope: scopeOf(claim), recheck: async () => ready };
    const manifestOf = async (ref: CheckpointRef | null) => {
      if (ref === null)
        throw new Error(`nothing published: ${JSON.stringify(h.warnings)}`);
      const bytes = await h.objects.get(ref.manifest_ref);
      if (bytes === undefined) throw new Error("manifest missing");
      return {
        manifest: claudeCheckpointCodec.decode(bytes),
        objects: h.objects,
        ref,
      };
    };
    const first = await manifestOf(await h.port.capture(ready, turn));
    h.gateway.checkpointRevision = first.ref.revision;
    await between(h, first.manifest, turn.scope);
    await writeFile(join(workspace, "README.md"), "second turn\n");
    const second = await manifestOf(await h.port.capture(ready, turn));
    return { first, h, second };
  }

  test("uploads only what is new, and a restore fetches the chain in order", async () => {
    const { first, second } = await twoTurns();

    expect(second.ref.revision).toBe(first.ref.revision + 1);
    expect(second.manifest.workspace.baseBundles).toEqual([
      first.manifest.workspace.bundle,
    ]);
    expect(second.manifest.workspace.bundle.bytes).toBeLessThan(
      first.manifest.workspace.bundle.bytes / 10,
    );

    await replaceWorkspaceWithLeftovers();
    const h = restoring(second);
    const claim = await claimOf(h.gateway);
    const plan = await h.port.restorePlan(claim, neverStopped());
    expect(h.errors).toEqual([]);
    if (plan.mode !== "resume") throw new Error("expected a resume plan");
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "second turn\n",
    );
    expect(await git(workspace, "status", "--porcelain")).toBe(
      " M README.md\n",
    );

    // The restored chain is what the next capture builds on.
    h.gateway.checkpointRevision = second.ref.revision;
    await writeFile(join(workspace, "README.md"), "third turn\n");
    const third = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    if (third === null)
      throw new Error(`nothing published: ${JSON.stringify(h.warnings)}`);
    const bytes = await second.objects.get(third.manifest_ref);
    if (bytes === undefined) throw new Error("manifest missing");
    expect(claudeCheckpointCodec.decode(bytes).workspace.baseBundles).toEqual([
      first.manifest.workspace.bundle,
      second.manifest.workspace.bundle,
    ]);
  });

  test("a restore the store failed is redone only once the round's other downloads are over", async () => {
    const { first, second } = await twoTurns();
    await replaceWorkspaceWithLeftovers();
    const stream = second.objects.stream.bind(second.objects);
    const tip = second.manifest.workspace.bundle.key;
    const base = first.manifest.workspace.bundle.key;
    let round = 0;
    let pulledAfterRedo = 0;
    second.objects.stream = async (key, version) => {
      if (round > 0 || (key !== tip && key !== base)) {
        return stream(key, version);
      }
      if (key === tip) throw answered(503);
      // A slow body that would keep writing into the spool if nothing
      // stopped reading it.
      return {
        [Symbol.asyncIterator]: () => ({
          next: () =>
            new Promise<IteratorResult<Uint8Array>>((resolve) =>
              setTimeout(() => {
                if (round > 0) pulledAfterRedo += 1;
                resolve({ done: false, value: new Uint8Array(1) });
              }, 20),
            ),
          return: async () => ({ done: true, value: undefined }),
        }),
      };
    };
    const h = restoring(second, {
      sleep: async () => {
        round += 1;
      },
    });

    const plan = await h.port.restorePlan(
      await claimOf(h.gateway),
      neverStopped(),
    );
    await Bun.sleep(200);

    expect(plan.mode).toBe("resume");
    expect(round).toBe(1);
    // At most the read already in flight when the round stopped.
    expect(pulledAfterRedo).toBeLessThanOrEqual(1);
    expect(await readFile(join(workspace, "README.md"), "utf8")).toBe(
      "second turn\n",
    );
  });

  test("stands alone once a bundle it would build on is gone from the store", async () => {
    const { second } = await twoTurns(async (h, first) => {
      h.objects.remove(first.workspace.bundle.key);
    });

    expect(second.manifest.workspace.baseBundles).toBeUndefined();
    const bundle = await second.objects.get(
      second.manifest.workspace.bundle.key,
    );
    if (bundle === undefined) throw new Error("bundle missing");
    expect(readGitBundleHeader(bundle)?.prerequisites).toEqual([]);
  });

  test("stands alone after finalize refused the one before", async () => {
    const { second } = await twoTurns(async (h, first, scope) => {
      h.gateway.checkpointRevision =
        first.revision > 0 ? first.revision - 1 : null;
      await h.port.finalizeRefused("refused", scope);
    });

    expect(second.manifest.workspace.baseBundles).toBeUndefined();
  });
});

describe("SessionCheckpoints for a session without a repository", () => {
  test("publishes the engine's files in the bundle and restores them on a new volume with no origin", async () => {
    await rm(workspace, { force: true, recursive: true });
    await new GitWorkspace(workspace, ["AGENTS.md", "CLAUDE.md"]).prepare({
      descriptor: { repository: null },
      restore: null,
      signal: neverStopped(),
    });
    const objects = createMemoryCheckpointObjectStore();
    const h = harness({
      gateway: new FakeWorkerGateway({ workspace: { repository: null } }),
      objects,
    });
    const { claim, mirror } = await opened(h);
    await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
    await mkdir(join(workspace, "out"));
    await writeFile(join(workspace, "out", "report.md"), "report\n");

    const ref = await h.port.capture(ready, {
      scope: scopeOf(claim),
      recheck: async () => ready,
    });
    if (ref === null) throw new Error("nothing published");
    const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
    if (bytes === undefined) throw new Error("manifest missing");
    const manifest = claudeCheckpointCodec.decode(bytes);
    expect(manifest.workspace.untracked).toEqual([]);

    await replaceWorkspaceWithLeftovers();
    const r = harness({
      gateway: new PlanningGateway(
        { restore: ref, workspace: { repository: null } },
        () => planOf(ref, manifest),
      ),
      objects,
    });
    const plan = await r.port.restorePlan(
      await claimOf(r.gateway),
      neverStopped(),
    );

    expect(r.errors).toEqual([]);
    expect(plan.mode).toBe("resume");
    expect(await readFile(join(workspace, "out", "report.md"), "utf8")).toBe(
      "report\n",
    );
    expect(existsSync(join(workspace, "left-behind.txt"))).toBe(false);
    expect(await git(workspace, "remote")).toBe("");
    expect(
      await readFile(join(workspace, ".git", "info", "exclude"), "utf8"),
    ).toBe(
      "node_modules/\n.venv/\n__pycache__/\n.cache/\n/dist/\n/build/\n/target/\n/.next/\n/.nuxt/\n/.svelte-kit/\n/.turbo/\n/.gradle/\n",
    );
  });

  test.skipIf(!existsSync("/proc/self/fd"))(
    "indexes out/ beside the bundle, which carries the symlink the index leaves out",
    async () => {
      await rm(workspace, { force: true, recursive: true });
      await new GitWorkspace(workspace, ["AGENTS.md", "CLAUDE.md"]).prepare({
        descriptor: { repository: null },
        restore: null,
        signal: neverStopped(),
      });
      const objects = createMemoryCheckpointObjectStore({ versioned: true });
      const h = harness({
        gateway: new FakeWorkerGateway({ workspace: { repository: null } }),
        objects,
        outputLimits: { maxFileBytes: 16, maxFiles: 10, maxTotalBytes: 64 },
      });
      const { claim, mirror } = await opened(h);
      await mirror.append(root, [{ type: "user", uuid: "u1", message: "hi" }]);
      await mkdir(join(workspace, "out"));
      await writeFile(join(workspace, "out", "report.md"), "report\n");
      await writeFile(join(workspace, "out", "big.bin"), "x".repeat(32));
      await symlink("report.md", join(workspace, "out", "latest.md"));

      const ref = await h.port.capture(ready, {
        scope: scopeOf(claim),
        recheck: async () => ready,
      });
      if (ref === null) {
        throw new Error(`nothing published: ${JSON.stringify(h.warnings)}`);
      }
      const bytes = await objects.get(ref.manifest_ref, ref.manifest_version);
      if (bytes === undefined) throw new Error("manifest missing");
      const manifest = claudeCheckpointCodec.decode(bytes);
      const report = new TextEncoder().encode("report\n");

      expect(manifest.workspace.untracked).toEqual([]);
      expect(manifest.outputs).toEqual([
        { bytes: 32, omitted: "too_large", path: "out/big.bin" },
        expect.objectContaining({
          bytes: report.byteLength,
          key: `${ref.manifest_ref.slice(0, ref.manifest_ref.lastIndexOf("/") + 1)}outputs/${sha256(report)}`,
          path: "out/report.md",
          sha256: sha256(report),
        }),
      ]);
    },
  );
});

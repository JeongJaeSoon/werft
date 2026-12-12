import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { createHash, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { PlatformPrompt, RuntimeConfig } from "@werft-ai/contracts";
import { storableLegacyConfig, type WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import {
  type TestWorker,
  testWorkerGateway,
  workerOf,
} from "../testing/gateway.ts";
import { confirmExecutionGone, launchSession } from "../testing/launches.ts";
import {
  makeFixtureRelease,
  TEST_MODEL,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { earlierConfigs } from "./legacy-configs.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";
import { sessionPinFromRelease } from "./session-spec-pin.ts";

/**
 * A session pinned to another release keeps the config it ran, so the
 * checkpoint it made under that config still restores once a claim runs
 * the new one.
 */

const OWNER = testCaller(randomUUID());
const LIMITS = { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 };
const OTHER_MODEL = "claude-opus-5";
const PROMPT: PlatformPrompt = {
  prompt_revision: 6,
  agent_identity: { name: "fixture agent", description: null },
  origin_surface: "console",
  language: "en",
  repository: null,
};

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
let gateway: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  gateway = testWorkerGateway(
    db,
    testSessionCatalog({
      models: [TEST_MODEL, OTHER_MODEL],
      repositories: {
        "sample-app": {
          url: "https://example.invalid/app.git",
          branch: "main",
          auth: { kind: "github_app", registered: true },
        },
      },
    }),
  );
});

afterEach(async () => {
  await client.close();
});

/** Two releases of one workspace: the one a session starts on, and another. */
async function releases(spec: Parameters<typeof makeFixtureRelease>[1] = {}) {
  const workspaceId = randomUUID();
  return {
    first: await makeFixtureRelease(db, { workspaceId, ...spec }),
    next: await makeFixtureRelease(db, { workspaceId, model: OTHER_MODEL }),
  };
}

async function queuedSession(agentReleaseId: string): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: LIMITS,
    principal: OWNER,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    agentReleaseId,
    model: TEST_MODEL,
    repository: {
      id: "sample-app",
      url: "https://example.invalid/app.git",
      branch: "main",
    },
    message: "first input",
  });
  if (accepted.outcome !== "accepted") throw new Error(accepted.outcome);
  return accepted.response.session_id;
}

async function send(sessionId: string, message: string): Promise<void> {
  const appended = await createPostgresSessionUnitOfWork(db).appendInputAtomic({
    principal: OWNER,
    sessionId,
    idempotencyKey: randomUUID(),
    payloadHash: randomUUID(),
    message,
    limits: LIMITS,
  });
  if (appended.outcome !== "accepted") throw new Error(appended.outcome);
}

async function claim(sessionId: string) {
  const launch = await launchSession(db, { sessionId });
  const claimed = await gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
    },
  );
  return { claimed, worker: workerOf(claimed, launch.executionId) };
}

/** The worker runs the turn it is handed, checkpoints it, and goes. */
async function runOneTurn(worker: TestWorker, sessionId: string) {
  const held = await gateway.nextInput(worker.principal, worker.scope);
  const turnId = held.input?.turn_id;
  if (turnId === undefined) throw new Error("no turn handed over");
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status: "completed", reason: null, result: null, usage: null },
    checkpoint: {
      revision: 0,
      manifest_ref: `manifests/${sessionId}/0`,
      manifest_sha256: createHash("sha256").update(sessionId).digest("hex"),
    },
  });
  await confirmExecutionGone(db, worker.executionId);
}

/** What the turn-boundary re-pin writes: the new release's pin, the configs kept. */
async function repin(sessionId: string, releaseId: string, model: string) {
  const legacy = await earlierConfigs(db, sessionId);
  const [release] = await db
    .select({
      spec_source: schema.agentReleases.specSource,
      runtime_spec: schema.agentReleases.runtimeSpec,
      spec_source_digest: schema.agentReleases.specSourceDigest,
      spec_digest: schema.agentReleases.specDigest,
    })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  const pin =
    release === undefined ? null : sessionPinFromRelease(release, model);
  if (pin === null) throw new Error("the release's spec does not verify");
  await db
    .update(schema.sessions)
    .set({
      agentReleaseId: releaseId,
      model,
      ...pin,
      legacyRuntimeConfigs: legacy,
    })
    .where(eq(schema.sessions.id, sessionId));
}

async function stored(sessionId: string): Promise<RuntimeConfig[]> {
  const [row] = await db
    .select({ legacy: schema.sessions.legacyRuntimeConfigs })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  return (row?.legacy ?? []) as RuntimeConfig[];
}

async function setSession(
  sessionId: string,
  values: Partial<typeof schema.sessions.$inferInsert>,
) {
  await db
    .update(schema.sessions)
    .set(values)
    .where(eq(schema.sessions.id, sessionId));
}

/**
 * A session that ran one turn on its first release and checkpointed it, then
 * was pinned to the next and sent another message; the two claims.
 */
async function ranThenRepinned(
  before: (sessionId: string) => Promise<void> = async () => {},
  spec: Parameters<typeof makeFixtureRelease>[1] = {},
) {
  const { first, next } = await releases(spec);
  const sessionId = await queuedSession(first);
  await before(sessionId);
  const earlier = await claim(sessionId);
  await runOneTurn(earlier.worker, sessionId);
  await repin(sessionId, next, OTHER_MODEL);
  await send(sessionId, "second input");
  const later = await claim(sessionId);
  return {
    sessionId,
    ran: earlier.claimed.runtime_config,
    claimed: later.claimed,
  };
}

const withToken = (config: RuntimeConfig, from: RuntimeConfig) => ({
  ...config,
  provider: { ...config.provider, auth: from.provider.auth },
});

describe("a session pinned to another release at a turn boundary", () => {
  test("runs the new release's model and is offered first the config it ran before, with this claim's token", async () => {
    const { ran, claimed } = await ranThenRepinned((sessionId) =>
      setSession(sessionId, { platformPrompt: PROMPT }),
    );
    expect(ran.model).toBe(TEST_MODEL);
    expect(ran.platform_prompt).toEqual(PROMPT);
    expect(claimed.runtime_config.model).toBe(OTHER_MODEL);
    expect(claimed.restore_runtime_configs?.[0]).toEqual(
      withToken(ran, claimed.runtime_config),
    );
  });

  test("keeps the tool list its caller limit left, the one its checkpoints were digested over", async () => {
    const { sessionId, ran } = await ranThenRepinned((id) =>
      setSession(id, {
        callerLimit: {
          v: 1,
          tools_deny: ["Bash"],
          repositories: null,
          mcp_servers: null,
          credentials_deny: [],
          revision: 1,
        },
      }),
    );
    expect(ran.tools).toEqual(["Read", "Edit"]);
    expect((await stored(sessionId))[0]?.tools).toEqual(["Read", "Edit"]);
  });

  test("keeps the mode its spec recorded next to the one a claim ran, for a checkpoint sealed under digest scheme 1", async () => {
    const { sessionId, ran } = await ranThenRepinned(undefined, {
      spec: { permission_mode: "default" },
    });
    expect(ran.permission_mode).toBe("auto");
    expect(
      (await stored(sessionId)).map((config) => [
        config.model,
        config.permission_mode,
      ]),
    ).toEqual([
      [TEST_MODEL, "auto"],
      [TEST_MODEL, "default"],
    ]);
  });

  test("stores no credential of the claim it ran under", async () => {
    const { sessionId, ran } = await ranThenRepinned();
    const kept = await stored(sessionId);
    expect(kept).toHaveLength(1);
    expect(kept[0]?.provider.auth).toEqual(
      storableLegacyConfig(ran).provider.auth,
    );
    expect(ran.provider.auth.kind).toBe("egress_token");
    if (ran.provider.auth.kind !== "egress_token") return;
    expect(JSON.stringify(kept)).not.toContain(ran.provider.auth.token);
  });

  test("offers the very config the earlier worker ran, so the checkpoint stamped with its digest restores; with nothing kept none matches", async () => {
    const kept = await ranThenRepinned();
    const offered = kept.claimed.restore_runtime_configs ?? [];
    expect(offered).toContainEqual(
      withToken(kept.ran, kept.claimed.runtime_config),
    );

    // The same pin moved without the configs kept.
    const { first, next } = await releases();
    const sessionId = await queuedSession(first);
    const earlier = await claim(sessionId);
    await runOneTurn(earlier.worker, sessionId);
    await repin(sessionId, next, OTHER_MODEL);
    await setSession(sessionId, { legacyRuntimeConfigs: null });
    await send(sessionId, "second input");
    const bare = (await claim(sessionId)).claimed;
    expect(bare.restore_runtime_configs ?? []).not.toContainEqual(
      withToken(earlier.claimed.runtime_config, bare.runtime_config),
    );
  });
});

describe("the config a pin reads from the row", () => {
  test("a repository session whose spec reads the project settings keeps them in the config it ran", async () => {
    const { first } = await releases({
      spec: { project_settings: { claude_md: true } },
    });
    const sessionId = await queuedSession(first);
    const launch = await launchSession(db, { sessionId });
    const { runtime_config: ran } = await gateway.bootstrapClaim(
      { kind: "bootstrap" },
      {
        execution_id: launch.executionId,
        execution_generation: launch.generation,
        credential: { kind: "launch_nonce", nonce: launch.nonce },
      },
    );
    expect(ran.project_settings).toEqual({ claude_md: true });

    const [stored] = (await earlierConfigs(db, sessionId)) as Parameters<
      typeof withToken
    >[0][];
    if (stored === undefined) throw new Error("nothing kept");
    expect(stored.project_settings).toEqual({ claude_md: true });
    expect(withToken(stored, ran)).toEqual(ran);
  });

  test("a spec that no longer parses keeps what the row held", async () => {
    const { first } = await releases();
    const sessionId = await queuedSession(first);
    await setSession(sessionId, {
      specSource: {},
      legacyRuntimeConfigs: [{ model: "claude-held" }],
    });
    expect(await earlierConfigs(db, sessionId)).toEqual([
      { model: "claude-held" },
    ]);

    await setSession(sessionId, { legacyRuntimeConfigs: null });
    expect(await earlierConfigs(db, sessionId)).toBeNull();
  });

  test("pinned again to the config it already keeps, a session holds that config once", async () => {
    const { first } = await releases();
    const sessionId = await queuedSession(first);
    const once = (await earlierConfigs(db, sessionId)) as unknown[];
    expect(once).toHaveLength(1);

    await setSession(sessionId, { legacyRuntimeConfigs: once });
    expect(await earlierConfigs(db, sessionId)).toEqual(once);
  });
});

describe("the configs kept", () => {
  test("hold at most 16, the one the session ran first and the oldest dropped", async () => {
    const { first } = await releases();
    const sessionId = await queuedSession(first);
    const [ran] = (await earlierConfigs(db, sessionId)) as RuntimeConfig[];
    if (ran === undefined) throw new Error("nothing kept");
    await setSession(sessionId, {
      legacyRuntimeConfigs: Array.from({ length: 16 }, (_, at) => ({
        ...ran,
        model: `claude-old-${at}`,
      })),
    });
    const models = (
      (await earlierConfigs(db, sessionId)) as RuntimeConfig[]
    ).map((config) => config.model);
    expect(models).toHaveLength(16);
    expect(models[0]).toBe(TEST_MODEL);
    expect(models[1]).toBe("claude-old-0");
    expect(models[15]).toBe("claude-old-14");
  });
});

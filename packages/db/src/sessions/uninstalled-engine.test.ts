import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import {
  fixtureRelease,
  sessionPinColumns,
  TEST_MODEL,
  TEST_RUNTIME_VERSION,
  testSessionCatalog,
} from "../testing/spec-pins.ts";
import { createPostgresSessionUnitOfWork } from "./postgres-unit-of-work.ts";

/**
 * While versions run mixed, an older image can still ask for work: a worker
 * of an engine this build does not install is bound to nothing, and a token
 * an older replica gave one is handed no input. The catalog lists no runtime
 * versions, so nothing else narrows what such a worker could take.
 */

const OWNER = testCaller("00000000-0000-4000-8000-0000000000e1");
const PROVIDER = {
  kind: "litellm",
  endpoint: "https://litellm.invalid",
  auth: {
    kind: "api_key",
    value: "provider-key",
    ref: { stored: "connection:test-connection" },
  },
} as const;
const REPOSITORIES = {
  "sample-app": {
    url: "https://example.invalid/app.git",
    branch: "main",
    auth: { kind: "github_app", registered: true },
  },
} as const;
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: PROVIDER,
  models: [TEST_MODEL],
  repositories: REPOSITORIES,
});
const OLD_ENGINE = {
  engine: "codex",
  sdkVersion: "0.9.0",
  cliVersion: "0.9.0",
  profileDigestScheme: 1,
};
const OLD_IMAGE_RUNTIME = {
  engine: OLD_ENGINE.engine,
  sdk_version: OLD_ENGINE.sdkVersion,
  cli_version: OLD_ENGINE.cliVersion,
  profile_digest_scheme: OLD_ENGINE.profileDigestScheme,
};

let client: PGlite;
let db: PgliteDatabase<typeof schema>;
/** This build: it installs the claude engine only. */
let current: WorkerGateway;
/** An older replica, which still ran the old engine. */
let older: WorkerGateway;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema });
  current = testWorkerGateway(db, CATALOG, {
    engines: [{ engine: "claude", runtime: "claude_agent_sdk" }],
  });
  older = testWorkerGateway(db, CATALOG);
});

afterEach(async () => {
  await client.close();
});

async function queuedSession(): Promise<string> {
  const accepted = await createPostgresSessionUnitOfWork(db).acceptInputAtomic({
    limits: { queuedInputLimitPerSession: 1_000, storageLimitBytes: 1e15 },
    principal: OWNER,
    idempotencyKey: crypto.randomUUID(),
    payloadHash: crypto.randomUUID(),
    agentReleaseId: await fixtureRelease(db),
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

function claim(
  gateway: WorkerGateway,
  launch: { executionId: string; generation: number; nonce: string },
  imageRuntime?: typeof OLD_IMAGE_RUNTIME,
) {
  return gateway.bootstrapClaim(
    { kind: "bootstrap" },
    {
      execution_id: launch.executionId,
      execution_generation: launch.generation,
      credential: { kind: "launch_nonce", nonce: launch.nonce },
      ...(imageRuntime === undefined ? {} : { image_runtime: imageRuntime }),
    },
  );
}

async function refusal(promise: Promise<unknown>) {
  try {
    await promise;
  } catch (error) {
    return error as { status: number; code: string };
  }
  throw new Error("not refused");
}

describe("a worker of an engine this build does not install", () => {
  test("is bound to nothing, by the engine it reports", async () => {
    const launch = await launchSession(db, {
      sessionId: await queuedSession(),
    });
    expect(
      await refusal(claim(current, launch, OLD_IMAGE_RUNTIME)),
    ).toMatchObject({ status: 404, code: "NOT_FOUND" });
    // Nothing was spent: the same launch binds a worker of an installed engine.
    const claimed = await claim(current, launch);
    expect(claimed.session_id).toBeString();
  });

  test("is bound to nothing, by its launch's engine when it reports none", async () => {
    const launch = await launchSession(db, {
      sessionId: await queuedSession(),
      imageRuntime: OLD_ENGINE,
    });
    expect(await refusal(claim(current, launch))).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
  });

  test("is not handed its binding again when it sends its claim again", async () => {
    const launch = await launchSession(db, {
      sessionId: await queuedSession(),
    });
    await claim(older, launch, OLD_IMAGE_RUNTIME);
    expect(
      await refusal(claim(current, launch, OLD_IMAGE_RUNTIME)),
    ).toMatchObject({ status: 503, code: "BACKEND_UNAVAILABLE" });
    // The older replica still hands it back: only the engine refused it.
    expect(
      (await claim(older, launch, OLD_IMAGE_RUNTIME)).session_id,
    ).toBeString();
  });

  test("is handed no input on a token an older replica gave it, and told to drain", async () => {
    const launch = await launchSession(db, {
      sessionId: await queuedSession(),
      imageRuntime: OLD_ENGINE,
    });
    const worker = workerOf(
      await claim(older, launch, OLD_IMAGE_RUNTIME),
      launch.executionId,
    );
    expect(
      await current.nextInput(worker.principal, worker.scope),
    ).toMatchObject({ input: null, draining: true });
    // The turn is still there: the older replica hands it over.
    expect(
      (await older.nextInput(worker.principal, worker.scope)).input?.message,
    ).toBe("first input");
  });
});

/**
 * A Codex session started without a runtime declaration: neither its row nor
 * its launch names an engine until its first checkpoint, and no worker
 * reports one, so only the runtime its stored spec names gives it away. The
 * spec is rewritten after any older replica's claim, which verified it.
 */
async function storeCodexRuntime(sessionId: string): Promise<void> {
  await db
    .update(schema.sessions)
    .set({
      runtimeSpec: sql`jsonb_set(${schema.sessions.runtimeSpec}, '{runtime}', '{"kind":"codex_app_server","version":"0.9.0"}'::jsonb)`,
    })
    .where(eq(schema.sessions.id, sessionId));
}

async function engines(sessionId: string, executionId: string) {
  const [session] = await db
    .select({ engine: schema.sessions.runtimeEngine })
    .from(schema.sessions)
    .where(eq(schema.sessions.id, sessionId));
  const [launch] = await db
    .select({ engine: schema.workerLaunches.runtimeEngine })
    .from(schema.workerLaunches)
    .where(eq(schema.workerLaunches.executionId, executionId));
  return { session: session?.engine, launch: launch?.engine };
}

describe("a session of a runtime no installed engine runs, with no engine named", () => {
  for (const [name, codex] of [
    ["a legacy Codex session", true],
    ["a Claude session (control)", false],
  ] as const) {
    const legacy = async (sessionId: string) => {
      if (codex) await storeCodexRuntime(sessionId);
    };

    test(`${name}: a new claim ${codex ? "is refused" : "binds"}`, async () => {
      const sessionId = await queuedSession();
      await legacy(sessionId);
      const launch = await launchSession(db, { sessionId });
      expect(await engines(sessionId, launch.executionId)).toEqual({
        session: null,
        launch: null,
      });
      if (codex) {
        expect(await refusal(claim(current, launch))).toMatchObject({
          status: 404,
          code: "NOT_FOUND",
        });
        // Left for a replica that runs it, not failed as a catalog mismatch.
        const [session] = await db
          .select({ state: schema.sessions.admissionState })
          .from(schema.sessions)
          .where(eq(schema.sessions.id, sessionId));
        expect(session?.state).toBe("active");
      } else {
        expect((await claim(current, launch)).session_id).toBe(sessionId);
      }
    });

    test(`${name}: a re-sent claim ${codex ? "is refused" : "is answered"}`, async () => {
      const sessionId = await queuedSession();
      const launch = await launchSession(db, { sessionId });
      await claim(older, launch);
      await legacy(sessionId);
      expect(await engines(sessionId, launch.executionId)).toEqual({
        session: null,
        launch: null,
      });
      if (codex) {
        expect(await refusal(claim(current, launch))).toMatchObject({
          status: 503,
          code: "BACKEND_UNAVAILABLE",
        });
      } else {
        expect((await claim(current, launch)).session_id).toBe(sessionId);
      }
    });

    test(`${name}: a token already issued is ${codex ? "handed no input and told to drain" : "handed its input"}`, async () => {
      const sessionId = await queuedSession();
      const launch = await launchSession(db, { sessionId });
      const worker = workerOf(await claim(older, launch), launch.executionId);
      await legacy(sessionId);
      const next = await current.nextInput(worker.principal, worker.scope);
      if (codex) {
        expect(next).toMatchObject({ input: null, draining: true });
      } else {
        expect(next.input?.message).toBe("first input");
      }
    });
  }
});

describe("a Claude session on this build is claimed and fed", () => {
  const CLAUDE_ENGINE = {
    engine: "claude",
    sdkVersion: TEST_RUNTIME_VERSION,
    cliVersion: TEST_RUNTIME_VERSION,
    profileDigestScheme: 1,
  };
  const CLAUDE_IMAGE_RUNTIME = {
    engine: CLAUDE_ENGINE.engine,
    sdk_version: CLAUDE_ENGINE.sdkVersion,
    cli_version: CLAUDE_ENGINE.cliVersion,
    profile_digest_scheme: CLAUDE_ENGINE.profileDigestScheme,
  };
  const CLAUDE_PAIR = {
    kind: "claude_agent_sdk",
    version: TEST_RUNTIME_VERSION,
    engine: "claude",
  };

  async function claimedAndFed(gateway: WorkerGateway, declared: boolean) {
    const sessionId = await queuedSession();
    const launch = await launchSession(db, {
      sessionId,
      ...(declared ? { imageRuntime: CLAUDE_ENGINE } : {}),
    });
    const claimed = await claim(
      gateway,
      launch,
      declared ? CLAUDE_IMAGE_RUNTIME : undefined,
    );
    expect(claimed.session_id).toBe(sessionId);
    const worker = workerOf(claimed, launch.executionId);
    expect(
      (await gateway.nextInput(worker.principal, worker.scope)).input?.message,
    ).toBe("first input");
  }

  test("on a declared single image", async () => {
    await claimedAndFed(
      testWorkerGateway(
        db,
        { ...CATALOG, runtime_versions: { accepted: [CLAUDE_PAIR] } },
        { engines: [{ engine: "claude", runtime: "claude_agent_sdk" }] },
      ),
      true,
    );
  });

  test("on one of several images", async () => {
    await claimedAndFed(
      testWorkerGateway(
        db,
        {
          ...CATALOG,
          runtime_versions: {
            accepted: [
              CLAUDE_PAIR,
              { kind: "pi_coding_agent", version: "1.0.0", engine: "pi" },
            ],
          },
        },
        {
          engines: [
            { engine: "claude", runtime: "claude_agent_sdk" },
            { engine: "pi", runtime: "pi_coding_agent" },
          ],
        },
      ),
      true,
    );
  });

  test("once a checkpoint named its engine claude", async () => {
    const sessionId = await queuedSession();
    const launch = await launchSession(db, { sessionId });
    await claim(current, launch);
    await db
      .update(schema.sessions)
      .set({ runtimeEngine: "claude" })
      .where(eq(schema.sessions.id, sessionId));
    // The re-sent claim and the next input both judge the engine.
    const claimed = await claim(current, launch);
    expect(claimed.session_id).toBe(sessionId);
    const worker = workerOf(claimed, launch.executionId);
    expect(
      (await current.nextInput(worker.principal, worker.scope)).input?.message,
    ).toBe("first input");
  });
});

describe("a session whose model left its connection, with a successor listed", () => {
  const SUCCESSOR = "claude-successor-9";
  const MOVING: SessionCatalog = testSessionCatalog({
    provider: PROVIDER,
    models: [SUCCESSOR],
    model_families: {
      [TEST_MODEL]: { family: "series", rank: 1 },
      [SUCCESSOR]: { family: "series", rank: 2 },
    },
    repositories: REPOSITORIES,
  });
  const row = async (sessionId: string) =>
    (
      await db
        .select({
          model: schema.sessions.model,
          runtimeSpec: schema.sessions.runtimeSpec,
          specDigest: schema.sessions.specDigest,
          updatedAt: schema.sessions.updatedAt,
        })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId))
    )[0];

  for (const [name, engines] of [
    ["this build", [{ engine: "claude", runtime: "claude_agent_sdk" }]],
    ["a gateway given no engines", undefined],
  ] as const) {
    test(`a legacy Codex one is neither moved nor bound by a new claim on ${name}`, async () => {
      const gateway = testWorkerGateway(
        db,
        MOVING,
        engines === undefined ? {} : { engines },
      );
      const sessionId = await queuedSession();
      await storeCodexRuntime(sessionId);
      const launch = await launchSession(db, { sessionId });
      const before = await row(sessionId);
      expect(await refusal(claim(gateway, launch))).toMatchObject({
        status: 404,
        code: "NOT_FOUND",
      });
      expect(await row(sessionId)).toEqual(before);
    });
  }

  test("a Pi one, whose pin this build could move, is neither moved nor bound on a gateway that installs Claude alone", async () => {
    const gateway = testWorkerGateway(db, MOVING, {
      engines: [{ engine: "claude", runtime: "claude_agent_sdk" }],
    });
    const sessionId = await queuedSession();
    // The pin a Pi release writes verifies here: only the engines the claim
    // names keep its model where it is.
    await db
      .update(schema.sessions)
      .set(
        sessionPinColumns(TEST_MODEL, {
          runtime: { kind: "pi_coding_agent", version: "1.0.0" },
        }),
      )
      .where(eq(schema.sessions.id, sessionId));
    const launch = await launchSession(db, { sessionId });
    const before = await row(sessionId);
    expect(before?.runtimeSpec).toMatchObject({
      runtime: { kind: "pi_coding_agent" },
    });
    expect(await refusal(claim(gateway, launch))).toMatchObject({
      status: 404,
      code: "NOT_FOUND",
    });
    expect(await row(sessionId)).toEqual(before);
  });

  test("a Claude one moves to the successor and is bound", async () => {
    const gateway = testWorkerGateway(db, MOVING, {
      engines: [{ engine: "claude", runtime: "claude_agent_sdk" }],
    });
    const sessionId = await queuedSession();
    const launch = await launchSession(db, { sessionId });
    expect((await claim(gateway, launch)).session_id).toBe(sessionId);
    expect((await row(sessionId))?.model).toBe(SUCCESSOR);
  });
});

test("a re-sent claim of a legacy Codex session whose variables lapsed is refused before anything is written", async () => {
  const sessionId = await queuedSession();
  const launch = await launchSession(db, { sessionId });
  const worker = workerOf(await claim(older, launch), launch.executionId);
  await storeCodexRuntime(sessionId);
  // Past the retention a snapshot is refused: on its own, the re-sent claim
  // would end the attempt, revoke its token and fail the session.
  await db
    .update(schema.sessions)
    .set({
      envStart: {
        entries: [],
        skipped: [],
        captured_at: "2000-01-01T00:00:00.000Z",
      },
    })
    .where(eq(schema.sessions.id, sessionId));
  const state = async () => ({
    session: (
      await db
        .select({
          status: schema.sessions.status,
          admission: schema.sessions.admissionState,
          leaseEpoch: schema.sessions.leaseEpoch,
          authRevision: schema.sessions.authRevision,
        })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, sessionId))
    )[0],
    attempt: (
      await db
        .select({ state: schema.attempts.state })
        .from(schema.attempts)
        .where(eq(schema.attempts.sessionId, sessionId))
    )[0],
    turns: await db
      .select({ status: schema.turns.status })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, sessionId)),
  });
  const before = await state();
  expect(before.turns).toEqual([{ status: "queued" }]);
  expect(await refusal(claim(current, launch))).toMatchObject({
    status: 503,
    code: "BACKEND_UNAVAILABLE",
  });
  expect(await state()).toEqual(before);
  // The token the older replica issued still holds, and its turn is there.
  expect(
    (await older.nextInput(worker.principal, worker.scope)).input?.message,
  ).toBe("first input");
});

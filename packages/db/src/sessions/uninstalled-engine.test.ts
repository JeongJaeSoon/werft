import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { SessionCatalog, WorkerGateway } from "@werft-ai/platform";
import { testCaller } from "@werft-ai/testkit/callers";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle, type PgliteDatabase } from "drizzle-orm/pglite";
import * as schema from "../schema.ts";
import { testWorkerGateway, workerOf } from "../testing/gateway.ts";
import { launchSession } from "../testing/launches.ts";
import {
  fixtureRelease,
  TEST_MODEL,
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
const CATALOG: SessionCatalog = testSessionCatalog({
  provider: {
    kind: "litellm",
    endpoint: "https://litellm.invalid",
    auth: {
      kind: "api_key",
      value: "provider-key",
      ref: { stored: "connection:test-connection" },
    },
  },
  models: [TEST_MODEL],
  repositories: {
    "sample-app": {
      url: "https://example.invalid/app.git",
      branch: "main",
      auth: { kind: "github_app", registered: true },
    },
  },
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
  current = testWorkerGateway(db, CATALOG, { engines: ["claude"] });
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

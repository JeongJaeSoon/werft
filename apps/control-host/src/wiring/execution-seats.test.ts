import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  createPostgresUsageReader,
  type Database,
  recordExecutionSeats,
} from "@werft-ai/db";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  callerFor,
  createAuthorizationPolicy,
  createUsageService,
  installationLimitsFromEnv,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { executionSeatsOf } from "./execution-seats.ts";

const WORKSPACE = crypto.randomUUID();
const admin = () =>
  callerFor(
    {
      kind: "user",
      id: crypto.randomUUID(),
      workspace_id: WORKSPACE,
      role: "admin",
      scopes: [...scopesForRole("admin")],
    },
    { kind: "web" },
    crypto.randomUUID(),
  );

describe("execution seats from the scheduler's row", () => {
  let pg: PGlite;
  let db: Database;
  let sink: MemoryLogSink;

  beforeEach(async () => {
    pg = await migratedPGlite();
    db = drizzle(pg, { schema }) as unknown as Database;
    sink = new MemoryLogSink();
  });

  afterEach(async () => {
    if (!pg.closed) await pg.close();
  });

  /** `GET /v1/limits` as the API composes it. */
  async function apiLimits() {
    const seats = executionSeatsOf(db, createLogger({ sinks: [sink] }));
    const body = await createUsageService({
      authorization: createAuthorizationPolicy(),
      reader: createPostgresUsageReader(db),
      limits: async () => ({
        executionSeats: await seats(),
        queuedInputLimitPerSession: 20,
        storageLimitBytes: 1_073_741_824,
        sessionCostLimitUsd: 25,
        sessionTokenLimit: null,
        maxTurnSeconds: 3600,
        providerMaxRetries: 2,
      }),
    }).getInstallationLimits(admin());
    return {
      seats: body.limits.execution_slot_limit,
      basis: body.limits.execution_seats_basis,
    };
  }

  test("the API answers the count and basis the scheduler wrote", async () => {
    await recordExecutionSeats(db, { seats: 7, basis: "configured" });
    expect(await apiLimits()).toEqual({ seats: 7, basis: "configured" });
    await recordExecutionSeats(db, { seats: 4, basis: "computed" });
    expect(await apiLimits()).toEqual({ seats: 4, basis: "computed" });
  });

  test("before any pass wrote a row, the API answers 10 by default", async () => {
    expect(await apiLimits()).toEqual({ seats: 10, basis: "default" });
  });

  test("a row that cannot be read is 10 by default, with a warning", async () => {
    await recordExecutionSeats(db, { seats: 7, basis: "configured" });
    await pg.close();
    const seats = executionSeatsOf(db, createLogger({ sinks: [sink] }));
    expect(await seats()).toEqual({ seats: 10, basis: "default" });
    expect(sink.records.map((record) => record.message)).toEqual([
      "Execution seats not read; using the default",
    ]);
  });

  test("EXECUTION_SLOT_LIMIT=3 reaches the API as the operator's 3", async () => {
    const { executionSeats } = installationLimitsFromEnv({
      EXECUTION_SLOT_LIMIT: "3",
    });
    await recordExecutionSeats(db, executionSeats);
    expect(await apiLimits()).toEqual({ seats: 3, basis: "configured" });
  });

  test("a scheduler with no slot count set runs and reports 10 by default", async () => {
    const { executionSeats } = installationLimitsFromEnv({});
    await recordExecutionSeats(db, executionSeats);
    expect(await apiLimits()).toEqual({ seats: 10, basis: "default" });
  });

  test("the compose default of 10 still runs 10", async () => {
    const { executionSeats } = installationLimitsFromEnv({
      EXECUTION_SLOT_LIMIT: "10",
    });
    await recordExecutionSeats(db, executionSeats);
    expect(await apiLimits()).toEqual({ seats: 10, basis: "configured" });
  });
});

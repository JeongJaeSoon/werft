import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";

/** What the triggers of provider_usage add up as calls are recorded. */

let client: PGlite;
let agentId: string;
let releaseId: string;

async function seedAttempt() {
  const sessionId = randomUUID();
  // Closed, so that it needs no spec pin.
  await client.query(
    `INSERT INTO sessions (id, owner_id, repo_url, branch, status, cost_usd, agent_release_id, created_at)
     VALUES ($1, 'owner-a', 'https://example.invalid/r.git', $2, 'stopped', 1.5, $3, '2026-10-01T00:00:00Z')`,
    [sessionId, `session/${sessionId}`, releaseId],
  );
  const executionId = `exec-${randomUUID()}`;
  await client.query(
    `INSERT INTO executions (id, session_id, backend, generation, desired_state, observed_state)
     VALUES ($1, $2, 'local_docker', 1, 'running', 'running')`,
    [executionId, sessionId],
  );
  const attemptId = `att-${randomUUID()}`;
  await client.query(
    `INSERT INTO attempts (id, session_id, execution_id, lease_epoch, execution_generation, auth_revision, state, lease_expires_at)
     VALUES ($1, $2, $3, 1, 1, 1, 'exited', now())`,
    [attemptId, sessionId, executionId],
  );
  return { sessionId, attemptId };
}

async function call(
  at: { sessionId: string; attemptId: string },
  model: string,
  tokens: {
    input: number | string;
    output: number | string;
    cacheRead: number | string;
    cacheWrite: number | string;
  },
  costUsd: number,
) {
  await client.query(
    `INSERT INTO provider_usage (exchange_id, session_id, attempt_id, model, input_tokens, output_tokens, cache_read_input_tokens, cache_creation_input_tokens, cache_creation_1h_input_tokens, estimated, cost_usd, priced_by)
     VALUES ($1, $2, $3, $4, $5, $6, $7, $8, 0, false, $9, 'table')`,
    [
      randomUUID(),
      at.sessionId,
      at.attemptId,
      model,
      tokens.input,
      tokens.output,
      tokens.cacheRead,
      tokens.cacheWrite,
      costUsd,
    ],
  );
}

const session = async (id: string) =>
  (
    await client.query(
      "SELECT provider_tokens::text AS tokens, cost_usd::text AS cost FROM sessions WHERE id = $1",
      [id],
    )
  ).rows[0];

const pairs = async (sessionId: string) =>
  (
    await client.query(
      `SELECT model, session_created_at = '2026-10-01T00:00:00Z' AS dated, agent_id::text,
              input_tokens::text AS input, output_tokens::text AS output,
              cache_read_input_tokens::text AS read, cache_creation_input_tokens::text AS written, cost_usd::text AS cost
       FROM session_model_usage WHERE session_id = $1 ORDER BY model`,
      [sessionId],
    )
  ).rows;

beforeAll(async () => {
  client = await migratedPGlite();
  releaseId = await makeFixtureRelease(
    drizzle(client) as unknown as Database,
    {},
  );
  const { rows } = await client.query<{ agent_id: string }>(
    "SELECT agent_id FROM agent_releases WHERE id = $1",
    [releaseId],
  );
  agentId = rows[0]?.agent_id ?? "";
});

afterAll(() => client.close());

describe("a recorded call", () => {
  test("counts in its session and in its model's row under the agent, and leaves the session's cost", async () => {
    const at = await seedAttempt();
    const tokens = { input: 100, output: 50, cacheRead: 30, cacheWrite: 20 };
    await call(at, "claude-opus-5-5", tokens, 0.5);
    await call(
      at,
      "claude-opus-5-5",
      { input: 1, output: 2, cacheRead: 3, cacheWrite: 4 },
      0.25,
    );
    await call(at, "claude-haiku-5-5", tokens, 0.01);
    // Another session's call is not this one's.
    await call(await seedAttempt(), "claude-opus-5-5", tokens, 1);

    expect(await session(at.sessionId)).toEqual({
      tokens: "410",
      cost: "1.500000",
    });
    expect(await pairs(at.sessionId)).toEqual([
      {
        model: "claude-haiku-5-5",
        dated: true,
        agent_id: agentId,
        input: "100",
        output: "50",
        read: "30",
        written: "20",
        cost: "0.010000",
      },
      {
        model: "claude-opus-5-5",
        dated: true,
        agent_id: agentId,
        input: "101",
        output: "52",
        read: "33",
        written: "24",
        cost: "0.750000",
      },
    ]);
  });

  test("counts no further than the largest safe integer", async () => {
    const at = await seedAttempt();
    // bigint's own maximum: one call is clamped, and then the sum of two.
    const huge = "9223372036854775807";
    const max = String(Number.MAX_SAFE_INTEGER);
    for (let n = 0; n < 2; n++) {
      await call(
        at,
        "claude-opus-5-5",
        { input: huge, output: huge, cacheRead: huge, cacheWrite: huge },
        0,
      );
      expect(await session(at.sessionId)).toMatchObject({ tokens: max });
      expect(await pairs(at.sessionId)).toMatchObject([
        { input: max, output: max, read: max, written: max },
      ]);
    }
  });
});

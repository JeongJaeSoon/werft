import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  AGENT_NAME_MAX_LENGTH,
  MODEL_OF_FAMILY,
  modelRatesSchema,
  TURN_MAX_REQUEST_BYTES,
  TURN_MAX_TOKENS,
} from "@werft-ai/contracts";
import {
  type BudgetAmount,
  type BudgetChoice,
  InvalidCursorError,
  meteredCallReserve,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { encodeNameCursor } from "../cursors.ts";
import {
  createPostgresAgentBudgetStore,
  settleDeadUnknownBudget,
} from "../index.ts";
import { markBudgetUnknownIn } from "../limits/budget-accounts.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  budgetAccounts,
  budgetLimits,
  installationConfig,
  memberTeams,
  providerConnections,
  workspaces,
} from "../schema.ts";
import { createBudgetLedger } from "../testing/budget-ledger.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { idOf, person } from "../testing/people.ts";
import {
  makeFixtureRelease,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { readAgentBudget } from "./agent-budget.ts";

let client: PGlite;
let db: Database;

// One database: each test makes its own workspace.
beforeAll(async () => {
  client = await migratedPGlite({ agentBudgets: false });
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const micro = (usd: number) => Math.round(usd * 1e6);

async function workspace() {
  const workspaceId = randomUUID();
  const slug = `ws-${workspaceId.slice(0, 8)}`;
  await db.insert(workspaces).values({ id: workspaceId, slug, name: slug });
  return { workspaceId, admin: await person(db, workspaceId, "owner") };
}

async function team(workspaceId: string, name: string) {
  const id = randomUUID();
  await db.insert(memberTeams).values({ id, workspaceId, name });
  return id;
}

// Made with no release: a draft never published.
async function agent(workspaceId: string, name: string, teamId: string) {
  const id = randomUUID();
  await fixtureAgent(db, {
    id,
    workspaceId,
    managingTeamId: teamId,
    slug: `agent-${id.slice(0, 8)}`,
    name,
  });
  return id;
}

const budget = (workspaceId: string, agentId: string, costUsd: number) =>
  db.insert(budgetLimits).values({
    workspaceId,
    subject: "agent",
    subjectId: agentId,
    costUsd,
  });

const chargedTo = (agentId: string): BudgetChoice => ({
  rootKind: "key",
  owner: { kind: "agent", agentId },
});

async function readAll(workspaceId: string, limit = 50) {
  const store = createPostgresAgentBudgetStore(db);
  const pages = [];
  let cursor: string | undefined;
  do {
    const page = await store.list(workspaceId, {
      limit,
      ...(cursor === undefined ? {} : { cursor }),
    });
    pages.push(page.items);
    cursor = page.nextCursor ?? undefined;
  } while (cursor !== undefined);
  return pages;
}

/**
 * Runs `then` with the database's clock_timestamp() standing at `iso`: a
 * clock_timestamp() on the search path ahead of pg_catalog's.
 */
async function at<T>(iso: string, then: () => Promise<T>): Promise<T> {
  const path = (await client.query<{ search_path: string }>("SHOW search_path"))
    .rows[0]?.search_path;
  await client.exec(`CREATE SCHEMA IF NOT EXISTS frozen_clock;
    CREATE OR REPLACE FUNCTION frozen_clock.clock_timestamp()
      RETURNS timestamptz LANGUAGE sql VOLATILE
      AS 'SELECT current_setting(''frozen_clock.at'')::timestamptz';
    SET frozen_clock.at = '${iso}';
    SET search_path = ${path}, frozen_clock, pg_catalog`);
  try {
    return await then();
  } finally {
    await client.exec(`SET search_path = ${path}`);
  }
}

async function reserve(
  workspaceId: string,
  agentId: string,
  amount: BudgetAmount,
  unmetered = false,
) {
  const callId = randomUUID();
  const reserved = await createBudgetLedger(db).reserve({
    callId,
    workspaceId,
    choice: chargedTo(agentId),
    reserve: amount,
    unmetered,
  });
  expect(reserved.outcome).toBe("reserved");
  return callId;
}

async function settled(
  workspaceId: string,
  agentId: string,
  amount: BudgetAmount,
) {
  const callId = await reserve(workspaceId, agentId, amount);
  expect(await createBudgetLedger(db).settle({ callId, actual: amount })).toBe(
    "settled",
  );
  return callId;
}

describe("every agent's budget this month, with what its account was charged each day", () => {
  test("the days add up to the agent's spent: settled calls, a converted one, ones closed with no end and late reports both ways, a charge dated before the month on its first day; a held call, other accounts, other workspaces and last month are not in them", async () => {
    const { workspaceId, admin } = await workspace();
    const liveTeamId = await team(workspaceId, "research");
    const archivedTeamId = await team(workspaceId, "gone");
    const agentId = await agent(workspaceId, "release keeper", liveTeamId);
    const otherAgentId = await agent(workspaceId, "triage", archivedTeamId);
    const deletedAgentId = await agent(workspaceId, "deleted", liveTeamId);
    await budget(workspaceId, agentId, 100);
    await budget(workspaceId, otherAgentId, 100);
    // Held with no end for a day, closed at what it held, then reported late
    // at `reported`.
    const resolvedThenReported = async (
      held: BudgetAmount,
      reported: BudgetAmount,
    ) => {
      const callId = await reserve(workspaceId, agentId, held);
      await db.transaction((tx) => markBudgetUnknownIn(tx, callId, true));
      await client.query(
        "UPDATE budget_reservations SET unknown_at = now() - interval '25 hours' WHERE call_id = $1",
        [callId],
      );
      expect(
        await settleDeadUnknownBudget(db, { limit: 10, dryRun: false }),
      ).toMatchObject([{ callId, callKind: "unlinked", charged: held }]);
      expect(
        await createBudgetLedger(db).settle({ callId, actual: reported }),
      ).toBe("adjusted");
    };

    await settled(workspaceId, agentId, { costUsd: 10.5, tokens: 100 });
    const early = await settled(workspaceId, agentId, {
      costUsd: 2.25,
      tokens: 20,
    });
    // Ended before the month turned, on this month's account.
    await client.query(
      `UPDATE budget_reservations
       SET ended_at = (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') AT TIME ZONE 'UTC') - interval '1 hour'
       WHERE call_id = $1`,
      [early],
    );
    // On a connection nobody is billed for: charged at the list price.
    const unbilled = await reserve(
      workspaceId,
      agentId,
      { costUsd: 4, tokens: 40 },
      true,
    );
    expect(
      await createBudgetLedger(db).settle({
        callId: unbilled,
        actual: { costUsd: 0, tokens: 40, convertedUsd: 3.75 },
      }),
    ).toBe("settled");
    await resolvedThenReported(
      { costUsd: 3, tokens: 30 },
      { costUsd: 4.5, tokens: 45 },
    );
    await resolvedThenReported(
      { costUsd: 2, tokens: 20 },
      { costUsd: 1, tokens: 10 },
    );
    // Held, not charged.
    await reserve(workspaceId, agentId, { costUsd: 5, tokens: 50 });
    await settled(workspaceId, otherAgentId, { costUsd: 7, tokens: 70 });
    // Another workspace's account under the agent's id, and that
    // workspace's own agent.
    const elsewhere = await workspace();
    const elsewhereAgentId = await agent(
      elsewhere.workspaceId,
      "release keeper",
      await team(elsewhere.workspaceId, "research"),
    );
    await budget(elsewhere.workspaceId, agentId, 100);
    await settled(elsewhere.workspaceId, agentId, {
      costUsd: 11,
      tokens: 110,
    });
    // Last month's accounts of the agent and of the other workspace's.
    await db.insert(budgetAccounts).values(
      [
        { workspaceId, ownerId: agentId },
        { workspaceId: elsewhere.workspaceId, ownerId: elsewhereAgentId },
      ].map((account) => ({
        ...account,
        id: randomUUID() as never,
        ownerKind: "agent" as const,
        periodStart:
          sql`(date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC') - interval '1 month')::date` as never,
        spentCostUsd: 999,
        spentConvertedUsd: 999,
        spentTokens: 999,
      })),
    );
    // Past the trigger that keeps an agent's team: a row the read must
    // still survive.
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "UPDATE member_teams SET archived_at = now() WHERE id = $1",
      [archivedTeamId],
    );
    await client.exec("SET session_replication_role = origin");
    await client.query(
      "UPDATE agents SET status = 'archived', deleted_at = now(), deleted_by = $2 WHERE id = $1",
      [deletedAgentId, idOf(admin)],
    );

    const [page] = await readAll(workspaceId);
    const read = page?.find((row) => row.id === agentId);
    if (!read) throw new Error("agent not listed");
    const { periodStart } = read.usage;
    const today = new Date().toISOString().slice(0, 10);

    expect(read).toMatchObject({
      name: "release keeper",
      team: { id: liveTeamId, name: "research" },
      limit: { costUsd: 100 },
      unpricedModel: null,
    });
    // 10.5 + 2.25 + 3.75 + (3 + 1.5) + (2 - 1)
    expect(read.usage.costUsd).toMatchObject({
      spent: 22,
      converted: 3.75,
      reserved: 5,
    });
    expect(read.usage.tokens).toEqual({ spent: 215, reserved: 50 });
    expect(micro(read.days.reduce((sum, day) => sum + day.costUsd, 0))).toBe(
      micro(read.usage.costUsd.spent),
    );
    expect(read.days.reduce((sum, day) => sum + day.tokens, 0)).toBe(
      read.usage.tokens.spent,
    );
    expect(read.days).toEqual(
      today === periodStart
        ? [{ date: periodStart, costUsd: 22, tokens: 215 }]
        : [
            { date: periodStart, costUsd: 2.25, tokens: 20 },
            { date: today, costUsd: 19.75, tokens: 195 },
          ],
    );

    // The deleted agent is left out; the one whose team was archived has none.
    expect(page?.map((row) => row.name)).toEqual(["release keeper", "triage"]);
    expect(page?.find((row) => row.id === otherAgentId)).toMatchObject({
      team: null,
      days: [{ date: today, costUsd: 7, tokens: 70 }],
      // Its own is none; the other agent's in the workspace is not.
      usage: { costUsd: { converted: 0, convertedInWorkspace: true } },
    });
    // Each workspace reads its own agents alone, and this month alone.
    expect(
      (await readAll(elsewhere.workspaceId))
        .flat()
        .map((row) => [row.id, row.usage.costUsd.convertedInWorkspace]),
    ).toEqual([[elsewhereAgentId, false]]);
  });

  test("the read says what one call of a conversation's turn holds, at the called model's price or the operator's, and null where there is none", async () => {
    const { workspaceId } = await workspace();
    const teamId = await team(workspaceId, "research");
    const rated = "hanbit-large";
    // Past the trigger that asks for the key's value: none is read here.
    await client.exec("SET session_replication_role = replica");
    await db.insert(providerConnections).values({
      id: TEST_CONNECTION_ID,
      definition: {
        kind: "litellm",
        endpoint: "https://llm.example.com",
        auth: { kind: "api_key", stored: `connection:${TEST_CONNECTION_ID}` },
      },
      credentialSource: "stored",
      origin: "console",
      network: "public",
      billingOverrides: {
        [rated]: {
          billing: "per_token",
          rates: modelRatesSchema.parse({ input: "0", output: "1000" }),
          changed_by: null,
          changed_at: "2026-12-15T10:00:00Z",
        },
      },
    });
    await client.exec("SET session_replication_role = origin");
    const held = async (model: string | null) => {
      const agentId = await agent(workspaceId, `on ${model}`, teamId);
      if (model !== null)
        await makeFixtureRelease(db, { workspaceId, agentId, model });
      return (await readAgentBudget(db, workspaceId, agentId))?.turnCallUsd;
    };
    expect(await held("opus")).toBe(
      meteredCallReserve({
        model: MODEL_OF_FAMILY.opus as string,
        maxTokens: TURN_MAX_TOKENS,
        maxRequestBytes: TURN_MAX_REQUEST_BYTES,
      }).costUsd,
    );
    expect(await held("opus")).toBeGreaterThan(0);
    // 4,096 tokens of an answer at $1,000 a million, times 6 and 1.1 for the
    // dearest speed and region the call may have had.
    expect(await held(rated)).toBeCloseTo(4.096 * 6.6, 6);
    expect(await held("hanbit-small")).toBeNull();
    expect(await held(null)).toBeNull();
  });

  test("days are cut in the installation's budget time zone, like the month", async () => {
    const { workspaceId } = await workspace();
    const agentId = await agent(
      workspaceId,
      "release keeper",
      await team(workspaceId, "research"),
    );
    await budget(workspaceId, agentId, 100);
    // UTC+14: 23:00 and 01:00 the next day there are both Dec 1 in UTC.
    await db
      .insert(installationConfig)
      .values({ key: "budget_time_zone", value: "Pacific/Kiritimati" });
    try {
      for (const [iso, amount] of [
        ["2026-12-01T09:00:00Z", { costUsd: 1.5, tokens: 10 }],
        ["2026-12-01T11:00:00Z", { costUsd: 2.25, tokens: 20 }],
      ] as const)
        await at(iso, () => settled(workspaceId, agentId, amount));

      const [page] = await at("2026-12-15T00:00:00Z", () =>
        readAll(workspaceId),
      );
      expect(page).toHaveLength(1);
      expect(page?.[0]?.usage.periodStart).toBe("2026-12-01");
      expect(page?.[0]?.days).toEqual([
        { date: "2026-12-01", costUsd: 1.5, tokens: 10 },
        { date: "2026-12-02", costUsd: 2.25, tokens: 20 },
      ]);
    } finally {
      await client.query(
        "DELETE FROM installation_config WHERE key = 'budget_time_zone'",
      );
    }
  });

  test("a cursor whose name no agent can have is refused", async () => {
    const { workspaceId } = await workspace();
    const from = (name: string) =>
      createPostgresAgentBudgetStore(db).list(workspaceId, {
        limit: 1,
        cursor: encodeNameCursor({ name, id: randomUUID() }),
      });
    expect((await from("a".repeat(AGENT_NAME_MAX_LENGTH))).items).toEqual([]);
    for (const name of ["", "a".repeat(AGENT_NAME_MAX_LENGTH + 1), "a\0b"]) {
      await expect(from(name)).rejects.toThrow(InvalidCursorError);
    }
  });

  test("past 100 agents the pages, read on by cursor, hold every agent once, by name; one no budget was set for reads 0", async () => {
    const { workspaceId } = await workspace();
    const teamId = await team(workspaceId, "research");
    const order: string[] = [];
    for (let i = 0; i < 105; i++) {
      // Padded, so the database's collation and this order agree.
      order.push(
        await agent(workspaceId, `agent-${String(i).padStart(3, "0")}`, teamId),
      );
    }

    for (const [limit, sizes] of [
      [100, [100, 5]],
      [50, [50, 50, 5]],
    ] as const) {
      const pages = await readAll(workspaceId, limit);
      expect(pages.map((items) => items.length)).toEqual([...sizes]);
      const read = pages.flat();
      expect(read.map((row) => row.id)).toEqual(order);
      expect(read[0]).toMatchObject({
        team: { id: teamId, name: "research" },
        limit: { costUsd: 0 },
        revision: null,
        usage: {
          costUsd: { spent: 0, reserved: 0, stopped: true, short: false },
        },
        days: [],
      });
    }
  });
});

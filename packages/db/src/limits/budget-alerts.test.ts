import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetRootKind } from "@werft-ai/contracts";
import type { BudgetOwner } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { usageEstimated } from "../sessions/index.ts";
import { SLACK_WAKE_CHANNEL } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { activatedRelease, makeFixtureRelease } from "../testing/spec-pins.ts";
import {
  budgetUsageOf,
  markBudgetUnknownIn,
  reserveBudgetIn,
  saveBudgetLimit,
  settleBudgetIn,
} from "./budget-accounts.ts";
import {
  agentBudgetAlertsOf,
  endPassedBudgetStops,
  standingAgentBudgetAlerts,
} from "./budget-alerts.ts";

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  agentId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId}`],
  );
});

afterEach(async () => {
  await client.close();
});

const agent = () => ({ kind: "agent" as const, agentId });

const budgetOf = (costUsd: number) =>
  saveBudgetLimit(db, workspaceId, agent(), { costUsd });

const reserve = (
  costUsd: number,
  rootKind: BudgetRootKind = "user",
  owner: BudgetOwner = agent(),
  callId: string = randomUUID(),
) =>
  reserveBudgetIn(db, {
    callId,
    workspaceId,
    choice: { rootKind, owner },
    reserve: { costUsd, tokens: 0 },
    unmetered: false,
  });

/** A call held and settled at `costUsd`. */
async function spend(costUsd: number) {
  const callId = randomUUID();
  await reserve(costUsd, "user", agent(), callId);
  await settleBudgetIn(db, { callId, actual: { costUsd, tokens: 0 } });
}

const kept = async () =>
  (
    await client.query<{ line: number; limit_usd: number }>(
      "SELECT line, limit_usd::float8 AS limit_usd FROM agent_budget_alerts ORDER BY line",
    )
  ).rows;

const lines = async () => (await kept()).map((row) => row.line);

/** The lines kept, one work stopped before as "<line> short". */
const said = async () =>
  (
    await client.query<{ said: string }>(
      "SELECT line || CASE WHEN short THEN ' short' ELSE '' END AS said FROM agent_budget_alerts ORDER BY line",
    )
  ).rows.map((row) => row.said);

/** Whether the agent's work is stopped now, as every reader is told it. */
const stop = async () => {
  const [row] = (
    await client.query<{ cost_usd: number }>(
      "SELECT cost_usd::float8 AS cost_usd FROM budget_limits",
    )
  ).rows;
  const { stopped, short } = (
    await budgetUsageOf(
      db,
      workspaceId,
      agent(),
      { costUsd: row?.cost_usd ?? 0 },
      usageEstimated,
    )
  ).costUsd;
  return { stopped, short };
};

const standing = async () =>
  rowsOf<{ line: number; short: boolean }>(
    await db.execute(
      sql`SELECT line, short FROM ${standingAgentBudgetAlerts()} al`,
    ),
  );

describe("the lines a reserve of an agent's account keeps", () => {
  test("a reserve that stays under 80% keeps no line", async () => {
    await budgetOf(10);
    expect(await reserve(7.99)).toMatchObject({ outcome: "reserved" });
    expect(await lines()).toEqual([]);
  });

  test("the reserve that takes the account to 80% keeps 80 once, with the budget it was reached at; the next reserves add none", async () => {
    await budgetOf(10);
    await reserve(8);
    expect(await kept()).toEqual([{ line: 80, limit_usd: 10 }]);
    await reserve(0.5);
    await budgetOf(11);
    await reserve(0.5);
    expect(await kept()).toEqual([{ line: 80, limit_usd: 10 }]);
  });

  test.each([
    ["alone", async () => {}, "reserve", ["100 short"]],
    [
      "beside a running call smaller than that room",
      () => reserve(2),
      "reserve",
      ["80"],
    ],
    [
      "beside what was spent, the whole budget",
      async () => {
        const callId = randomUUID();
        await reserve(2, "user", agent(), callId);
        await settleBudgetIn(db, { callId, actual: { costUsd: 3, tokens: 0 } });
      },
      "spent",
      ["80", "100"],
    ],
  ] as const)(
    "a reservation of unknown end is no other work that ends by itself, %s: a call it leaves no room for is not told so, and the lines are kept",
    async (_, beside, reason, kept) => {
      await budgetOf(10);
      const callId = randomUUID();
      await reserve(7, "user", agent(), callId);
      await markBudgetUnknownIn(db, callId, true);
      await beside();
      for (let i = 0; i < 2; i++) {
        expect(await reserve(4)).toMatchObject({
          outcome: "refused",
          limitBy: { reason },
        });
      }
      expect(await said()).toEqual([...kept]);
    },
  );

  test("beside a reservation of unknown end, a call that fits once the running ones end still waits for them, and keeps no 100", async () => {
    await budgetOf(10);
    const callId = randomUUID();
    await reserve(3, "user", agent(), callId);
    await markBudgetUnknownIn(db, callId, true);
    await reserve(5);
    expect(await reserve(4)).toMatchObject({ limitBy: { reason: "held" } });
    expect(await said()).toEqual(["80"]);
  });

  test.each(["none", "user"] as const)(
    "a call of root %s between 80%% and the whole budget is held as any other",
    async (rootKind) => {
      await budgetOf(10);
      await spend(8);
      expect(await reserve(1.99, rootKind)).toMatchObject({
        outcome: "reserved",
      });
      expect(await said()).toEqual(["80"]);
      expect(await stop()).toEqual({ stopped: false, short: false });
    },
  );

  test("a call larger than what is left stops the agent short while no call of this month fits; spending the rest makes that a plain stop", async () => {
    await budgetOf(10);
    await spend(5);
    for (let i = 0; i < 2; i++) {
      expect(await reserve(6)).toMatchObject({
        outcome: "refused",
        limitBy: { reason: "reserve" },
      });
      expect(await said()).toEqual(["100 short"]);
      expect(await stop()).toEqual({ stopped: true, short: true });
    }
    await budgetOf(9);
    const callId = randomUUID();
    await reserve(3, "user", agent(), callId);
    await settleBudgetIn(db, { callId, actual: { costUsd: 4, tokens: 0 } });
    for (let i = 0; i < 2; i++) {
      expect(await reserve(1)).toMatchObject({
        outcome: "refused",
        limitBy: { reason: "spent" },
      });
      expect(await said()).toEqual(["80", "100"]);
      expect((await kept()).at(-1)).toEqual({ line: 100, limit_usd: 9 });
      expect(await stop()).toEqual({ stopped: true, short: false });
    }
  });

  test("a stop ends with the next call that gets through", async () => {
    await budgetOf(10);
    await spend(5);
    await reserve(6);
    expect(await stop()).toEqual({ stopped: true, short: true });
    expect(await reserve(1)).toMatchObject({ outcome: "reserved" });
    expect(await said()).toEqual([]);
    expect(await standing()).toEqual([]);
    expect(await stop()).toEqual({ stopped: false, short: false });
  });

  test("an agent whose large calls alone are refused is not stopped while its smaller ones fit, and is once those do not either", async () => {
    await budgetOf(10);
    await spend(1);
    await spend(7);
    expect(await reserve(5)).toMatchObject({
      outcome: "refused",
      limitBy: { reason: "reserve" },
    });
    expect(await said()).toEqual(["80"]);
    expect(await stop()).toEqual({ stopped: false, short: false });
    await spend(1);
    expect(await reserve(5)).toMatchObject({ outcome: "refused" });
    expect(await said()).toEqual(["80", "100 short"]);
    expect(await stop()).toEqual({ stopped: true, short: true });
  });

  test("another agent's small call neither keeps this one going nor ends its stop", async () => {
    await budgetOf(10);
    await spend(9);
    const other = { kind: "agent" as const, agentId: randomUUID() };
    await saveBudgetLimit(db, workspaceId, other, { costUsd: 10 });
    await reserve(0.1, "user", other);
    await reserve(2);
    expect(await said()).toEqual(["80", "100 short"]);
    await reserve(0.1, "user", other);
    expect(await said()).toEqual(["80", "100 short"]);
  });

  test("a stop short of the whole stands at no higher budget, and one with the budget spent while that reaches it", async () => {
    await budgetOf(10);
    await spend(5);
    await reserve(6);
    expect(await standing()).toEqual([{ line: 100, short: true }]);
    await budgetOf(11);
    expect(await standing()).toEqual([]);
    expect(await stop()).toEqual({ stopped: false, short: false });

    await client.query("UPDATE budget_accounts SET spent_cost_usd = 11");
    await reserve(1);
    expect(await standing()).toEqual([{ line: 100, short: false }]);
    await budgetOf(12);
    expect(await standing()).toEqual([{ line: 80, short: false }]);
    expect(await stop()).toEqual({ stopped: false, short: false });
  });

  test("no stop of last month stands in this one", async () => {
    await budgetOf(10);
    await spend(5);
    await reserve(6);
    await client.query(
      "UPDATE budget_accounts SET period_start = period_start - interval '1 month'",
    );
    expect(await standing()).toEqual([]);
    expect(await stop()).toEqual({ stopped: false, short: false });
  });

  test("an 80 an older image kept as short stands for nothing, and is 80 once the account is there", async () => {
    await budgetOf(10);
    await spend(7);
    await client.query(
      `INSERT INTO agent_budget_alerts (workspace_id, account_id, line, short, limit_usd)
       SELECT workspace_id, id, 80, true, 10 FROM budget_accounts`,
    );
    expect(await standing()).toEqual([]);
    await reserve(1);
    expect(await said()).toEqual(["80"]);
  });

  test("a call refused only for what other calls hold keeps no line: the budget did not run out", async () => {
    await budgetOf(10);
    await reserve(7);
    for (const rootKind of ["none", "user"] as const) {
      expect(await reserve(4, rootKind)).toMatchObject({
        outcome: "refused",
        limitBy: { reason: "held" },
      });
    }
    expect(await lines()).toEqual([]);
    expect(await stop()).toEqual({ stopped: false, short: false });
  });

  test("a refusal for a budget of 0, set or never set, keeps no line", async () => {
    for (const rootKind of ["none", "user"] as const) {
      expect(await reserve(1, rootKind)).toMatchObject({ outcome: "refused" });
    }
    await budgetOf(0);
    for (const rootKind of ["none", "user"] as const) {
      expect(await reserve(1, rootKind)).toMatchObject({ outcome: "refused" });
    }
    expect(await lines()).toEqual([]);
  });

  test("a settle that takes the account past both lines keeps none", async () => {
    await budgetOf(10);
    const callId = randomUUID();
    await reserve(1, "user", agent(), callId);
    expect(
      await settleBudgetIn(db, {
        callId,
        actual: { costUsd: 12, tokens: 0 },
      }),
    ).toBe("settled");
    expect(await lines()).toEqual([]);
  });

  test("an account that is no agent's keeps no line, refused or not", async () => {
    const team = { kind: "team" as const, teamId: randomUUID() };
    await reserve(9, "user", team);
    expect(await reserve(5, "none", team)).toMatchObject({
      outcome: "refused",
    });
    expect(await lines()).toEqual([]);
  });

  test("a new line wakes the Slack role, a line kept before does not", async () => {
    await budgetOf(10);
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    await reserve(1);
    expect(woken).toEqual([]);
    await reserve(7);
    expect(woken).toEqual(["outbox"]);
    await reserve(0.5);
    expect(woken).toEqual(["outbox"]);
  });

  test("the Slack role is woken once for the refusals of one stop", async () => {
    await budgetOf(10);
    await spend(7);
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    await reserve(4);
    await reserve(4);
    expect(woken).toEqual(["outbox"]);
  });
});

describe("the stops a turn's call has fitted in again since", () => {
  /** An agent at 80% of its budget, stopped short: a turn's call costs more than is left. */
  async function stoppedAgent(workspaceId: string): Promise<string> {
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      slug: `a-${agentId}`,
      name: "agent",
      managingTeamId: await fixtureTeam(db, workspaceId),
    });
    await makeFixtureRelease(db, {
      workspaceId,
      agentId,
      model: "claude-opus-5-6",
    });
    const owner = { kind: "agent" as const, agentId };
    await saveBudgetLimit(db, workspaceId, owner, { costUsd: 2 });
    const reserveOf = (callId: string, costUsd: number) =>
      reserveBudgetIn(db, {
        callId,
        workspaceId,
        choice: { rootKind: "user", owner },
        reserve: { costUsd, tokens: 0 },
        unmetered: false,
      });
    const callId = randomUUID();
    await reserveOf(callId, 1.8);
    await settleBudgetIn(db, {
      callId,
      actual: { costUsd: 1.8, tokens: 0 },
    });
    expect(await reserveOf(randomUUID(), 1)).toMatchObject({
      outcome: "refused",
      limitBy: { reason: "reserve" },
    });
    return agentId;
  }

  /** The agents run on a model whose turn's call fits in what is left. */
  async function runCheaper(...agentIds: string[]) {
    const model = "claude-haiku-5-5";
    const { rows } = await client.query<{ id: string }>(
      "SELECT active_release_id AS id FROM agents WHERE id = ANY($1::uuid[])",
      [agentIds],
    );
    for (const { id } of rows) {
      await activatedRelease(
        db,
        id,
        { model },
        { runtimeConfigSnapshot: { model } },
      );
    }
  }

  /** The lines kept of the agent, as `said` has them. */
  const keptOf = async (agentId: string) =>
    (
      await client.query<{ said: string }>(
        `SELECT al.line || CASE WHEN al.short THEN ' short' ELSE '' END AS said
         FROM agent_budget_alerts al
         JOIN budget_accounts ac ON ac.id = al.account_id
         WHERE ac.owner_id = $1 ORDER BY al.line`,
        [agentId],
      )
    ).rows.map((row) => row.said);

  test("only they end, of several agents in two workspaces: the other stops stand, and every agent keeps its 80", async () => {
    const other = randomUUID();
    await client.query(
      "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
      [other, `ws-${other}`],
    );
    const going = await stoppedAgent(workspaceId);
    const stopped = await stoppedAgent(workspaceId);
    const otherGoing = await stoppedAgent(other);
    const otherStopped = await stoppedAgent(other);
    const shown = async (workspaceId: string) =>
      new Map(
        (await agentBudgetAlertsOf(db, workspaceId)).map((row) => [
          row.agentId,
          `${row.line}${row.short ? " short" : ""}`,
        ]),
      );
    expect(await shown(workspaceId)).toEqual(
      new Map([
        [going, "100 short"],
        [stopped, "100 short"],
      ]),
    );

    await runCheaper(going, otherGoing);
    // Read the same before the rows of the stops that are over go and after.
    const reads = async () => {
      expect(await shown(workspaceId)).toEqual(
        new Map([
          [going, "80"],
          [stopped, "100 short"],
        ]),
      );
      expect(await shown(other)).toEqual(
        new Map([
          [otherGoing, "80"],
          [otherStopped, "100 short"],
        ]),
      );
    };
    await reads();
    await endPassedBudgetStops(db);
    expect(await keptOf(going)).toEqual(["80"]);
    expect(await keptOf(otherGoing)).toEqual(["80"]);
    expect(await keptOf(stopped)).toEqual(["80", "100 short"]);
    expect(await keptOf(otherStopped)).toEqual(["80", "100 short"]);
    await reads();
  });

  test("a stop that became one of the whole budget meanwhile is kept, and so is an 80 an older image kept as short", async () => {
    const agentId = await stoppedAgent(workspaceId);
    await client.query(
      "UPDATE agent_budget_alerts SET short = true WHERE line = 80",
    );
    await runCheaper(agentId);
    const spentMeanwhile: Database = Object.assign(Object.create(db), {
      execute: async (query: Parameters<Database["execute"]>[0]) => {
        const result = await db.execute(query);
        await client.query(
          "UPDATE agent_budget_alerts SET short = false WHERE line = 100",
        );
        return result;
      },
    });
    await endPassedBudgetStops(spentMeanwhile);
    expect(await keptOf(agentId)).toEqual(["80 short", "100"]);
  });
});

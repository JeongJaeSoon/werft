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
import {
  budgetUsageOf,
  markBudgetUnknownIn,
  reserveBudgetIn,
  saveBudgetLimit,
  settleBudgetIn,
} from "./budget-accounts.ts";
import { standingAgentBudgetAlerts } from "./budget-alerts.ts";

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
    ["beside a running call", () => reserve(2), "reserve", ["80", "100 short"]],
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
    "a reservation of unknown end is no other work that ends by itself, %s: a call it leaves no room for is not told so, and the line is kept",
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

  test("the agent's own call refused for its size keeps 80 short, and is 80 once the account is there", async () => {
    await budgetOf(10);
    await spend(7);
    expect(await reserve(1, "none")).toMatchObject({ outcome: "refused" });
    expect(await said()).toEqual(["80 short"]);
    const read = () =>
      budgetUsageOf(db, workspaceId, agent(), { costUsd: 10 }, usageEstimated);
    expect(await read()).toMatchObject({
      shortOfPercent: 80,
      costUsd: { agentStopped: false },
    });
    await reserve(1);
    expect(await said()).toEqual(["80"]);
    expect(await read()).toMatchObject({
      shortOfPercent: null,
      costUsd: { agentStopped: true },
    });
  });

  test.each([
    ["a line work stopped short of stands no more", "none", true, []],
    ["a line reached still does at that share", "user", false, [80]],
  ] as const)(
    "once the budget is raised, %s",
    async (_, rootKind, short, after) => {
      const standing = async () =>
        rowsOf<{ line: number; short: boolean }>(
          await db.execute(
            sql`SELECT line, short FROM ${standingAgentBudgetAlerts()} al`,
          ),
        );
      await budgetOf(10);
      const callId = randomUUID();
      await reserve(7, "user", agent(), callId);
      await reserve(1, rootKind);
      if (short) {
        await settleBudgetIn(db, { callId, actual: { costUsd: 7, tokens: 0 } });
        await reserve(1, rootKind);
      }
      expect(await standing()).toEqual([{ line: 80, short }]);
      // What the account spent since is 80% of the higher budget too.
      await client.query("UPDATE budget_accounts SET spent_cost_usd = 9");
      await budgetOf(11);
      expect((await standing()).map(({ line }) => line)).toEqual([...after]);
    },
  );

  test("a call larger than what is left keeps 100 short once; the refusal after the budget is really spent makes it 100, with the budget it was reached at, once", async () => {
    await budgetOf(10);
    await spend(5);
    for (let i = 0; i < 2; i++) {
      expect(await reserve(6)).toMatchObject({
        outcome: "refused",
        limitBy: { reason: "reserve" },
      });
      expect(await said()).toEqual(["100 short"]);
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
    }
    // Reached stays reached: a raise and a call too large for it change none.
    await budgetOf(12);
    expect(await reserve(4)).toMatchObject({ limitBy: { reason: "reserve" } });
    expect(await said()).toEqual(["80", "100"]);
  });

  test("a call refused only for what other calls hold keeps no line: the budget did not run out", async () => {
    await budgetOf(10);
    await reserve(7);
    for (const [costUsd, rootKind] of [
      [1, "none"],
      [4, "user"],
    ] as const) {
      expect(await reserve(costUsd, rootKind)).toMatchObject({
        outcome: "refused",
        limitBy: { reason: "held" },
      });
    }
    expect(await lines()).toEqual([]);
  });

  test("a person's call refused at the whole budget keeps 100 once; raising and lowering the budget keeps it no second time", async () => {
    await budgetOf(10);
    await spend(9.5);
    expect(await reserve(1)).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([80, 100]);
    await budgetOf(100);
    expect(await reserve(1)).toMatchObject({ outcome: "reserved" });
    await budgetOf(10);
    expect(await reserve(1)).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([80, 100]);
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

  test("the Slack role is woken again when a line work stopped short of is reached", async () => {
    await budgetOf(10);
    await spend(7);
    const woken: string[] = [];
    await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
      woken.push(payload);
    });
    await reserve(1, "none");
    await reserve(1, "none");
    expect(woken).toEqual(["outbox"]);
    await reserve(1);
    expect(woken).toEqual(["outbox", "outbox"]);
  });
});

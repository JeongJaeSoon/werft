import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetRootKind } from "@werft-ai/contracts";
import type { BudgetOwner } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { SLACK_WAKE_CHANNEL } from "../slack-wake.ts";
import {
  reserveBudgetIn,
  saveBudgetLimit,
  settleBudgetIn,
} from "./budget-accounts.ts";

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

  test("the agent's own call refused at 80% keeps 80, kept in the refusal's transaction", async () => {
    await budgetOf(10);
    await spend(7);
    expect(await reserve(1, "none")).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([80]);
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
});

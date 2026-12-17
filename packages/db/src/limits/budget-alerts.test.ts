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

const agent = (): BudgetOwner => ({ kind: "agent", agentId });

const limitOf = (costUsd: number | null) =>
  saveBudgetLimit(db, workspaceId, agent(), { costUsd, tokens: null });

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

const lines = async () =>
  (
    await client.query<{ line: number }>(
      "SELECT line FROM agent_budget_alerts ORDER BY line",
    )
  ).rows.map((row) => row.line);

describe("the lines a reserve of an agent's account keeps", () => {
  test("a reserve that stays under 80% keeps no line and wakes nothing", async () => {
    await limitOf(10);
    expect(await reserve(7.99)).toMatchObject({ outcome: "reserved" });
    expect(await lines()).toEqual([]);
  });

  test("the reserve that takes the account to 80% keeps 80 once; the next reserves add none", async () => {
    await limitOf(10);
    await reserve(8);
    expect(await lines()).toEqual([80]);
    await reserve(0.5);
    await reserve(0.5);
    expect(await lines()).toEqual([80]);
  });

  test("the agent's own call refused at 80% keeps 80, kept in the refusal's transaction", async () => {
    await limitOf(10);
    await reserve(7);
    expect(await reserve(1, "none")).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([80]);
  });

  test("a person's call refused at the whole limit keeps 100 once; raising and lowering the limit keeps it no second time", async () => {
    await limitOf(10);
    await reserve(9.5);
    expect(await reserve(1)).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([80, 100]);
    await limitOf(100);
    expect(await reserve(1)).toMatchObject({ outcome: "reserved" });
    await limitOf(10);
    expect(await reserve(1)).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([80, 100]);
  });

  test("a refusal for having no limit is no line", async () => {
    expect(await reserve(1, "none")).toMatchObject({ outcome: "refused" });
    await limitOf(null);
    expect(await reserve(1, "none")).toMatchObject({ outcome: "refused" });
    expect(await lines()).toEqual([]);
  });

  test("a settle that takes the account past both lines keeps none", async () => {
    await limitOf(10);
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

  test("a person's own account keeps no line, past its limit or not", async () => {
    const person: BudgetOwner = { kind: "user", userId: randomUUID() };
    await saveBudgetLimit(db, workspaceId, person, {
      costUsd: 10,
      tokens: null,
    });
    await reserve(9, "user", person);
    expect(await reserve(5, "user", person)).toMatchObject({
      outcome: "refused",
    });
    expect(await lines()).toEqual([]);
  });

  test("a new line wakes the Slack role, a line kept before does not", async () => {
    await limitOf(10);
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

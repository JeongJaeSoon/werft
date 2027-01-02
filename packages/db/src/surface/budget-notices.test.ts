import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { BudgetRootKind } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { readAgentBudget } from "../agents/agent-budget.ts";
import {
  markBudgetUnknownIn,
  settleBudgetIn,
} from "../limits/budget-accounts.ts";
import {
  agentBudgetAlertsOf,
  reserveBudgetIn,
  saveBudgetLimit,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  PUBLISHED_NOTICE_LOCALE_CASES,
  publishForNotice,
} from "../testing/notice-locale-cases.ts";
import {
  activatedRelease,
  makeFixtureRelease,
  TEST_CONNECTION_ID,
} from "../testing/spec-pins.ts";
import { untoldBudgetAlerts } from "./budget-notices.ts";
import { createPostgresSlackOutboxStore } from "./slack-outbox.ts";

const HOME = "C0HOME";

let client: PGlite;
let db: Database;
let workspaceId: string;
let agentId: string;
let installationId: string;
let slackAppId: string;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId}`],
  );
  agentId = randomUUID();
  await fixtureAgent(db, {
    id: agentId,
    workspaceId,
    managingTeamId: await fixtureTeam(db, workspaceId),
    slug: `agent-${agentId.slice(0, 8)}`,
    name: "budgeted",
  });
  slackAppId = randomUUID();
  installationId = randomUUID();
  const appId = `A0${slackAppId.slice(0, 8).toUpperCase()}`;
  await client.query(
    `INSERT INTO slack_apps (id, workspace_id, kind, agent_id, state, app_id, client_id, redirect_url)
     VALUES ($1, $2, 'agent', $3, 'created', $4, '1.2', 'https://console.example/cb')`,
    [slackAppId, workspaceId, agentId, appId],
  );
  await client.query(
    `INSERT INTO slack_installations (id, workspace_id, app_id, team_id, bot_user_id, status, verified_at)
     VALUES ($1, $2, $3, 'T0BUDGET', 'U0BOT', 'verified', now())`,
    [installationId, workspaceId, appId],
  );
  await client.query(
    `INSERT INTO agent_identities (id, workspace_id, agent_id, provider, installation_id, external_principal_id, credential_ref)
     VALUES ($1, $2, $3, 'slack_bot', $4, 'U0BOT', $5)`,
    [
      randomUUID(),
      workspaceId,
      agentId,
      installationId,
      `slack-app/${slackAppId}/bot`,
    ],
  );
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface, installation_id, external_surface_id, surface_kind, status, mode, listen, home, ceiling_actions, ceiling_disclosure)
     VALUES ($1, $2, $3, 'slack', $4, $5, 'public_channel', 'ready', 'on', 'free', true, ARRAY['session.read'], 'summary')`,
    [randomUUID(), workspaceId, agentId, installationId, HOME],
  );
  await budgetOf(10);
});

afterEach(async () => {
  await client.close();
});

const budgetOf = (costUsd: number) =>
  saveBudgetLimit(db, workspaceId, { kind: "agent", agentId }, { costUsd });

const reserve = (
  costUsd: number,
  rootKind: BudgetRootKind = "user",
  callId: string = randomUUID(),
) =>
  reserveBudgetIn(db, {
    callId,
    workspaceId,
    choice: { rootKind, owner: { kind: "agent", agentId } },
    reserve: { costUsd, tokens: 0 },
    unmetered: false,
  });

/** A call held at `costUsd` that cost `actual`. */
async function spend(costUsd: number, actual = costUsd) {
  const callId = randomUUID();
  await reserve(costUsd, "user", callId);
  await settleBudgetIn(db, { callId, actual: { costUsd: actual, tokens: 0 } });
}

const home = (change: string) =>
  client.query(`UPDATE surface_bindings SET ${change} WHERE agent_id = $1`, [
    agentId,
  ]);

const lastMonth = () =>
  client.query(
    "UPDATE budget_accounts SET period_start = (period_start - interval '1 month')::date",
  );

/** A line as it stands, or one work stopped before as "<line>:short". */
const said = ({ line, short }: { line: number; short: boolean }) =>
  short ? `${line}:short` : line;

const untold = async () => (await untoldBudgetAlerts(db, 10)).map(said);

const inbox = async () =>
  (await agentBudgetAlertsOf(db, workspaceId)).map(said);

/** Puts what is untold in the outbox, as the Slack pass does. */
async function enqueue() {
  const store = createPostgresSlackOutboxStore(db);
  for (const target of await untoldBudgetAlerts(db, 10)) {
    await store.enqueue({
      workspaceId: target.workspaceId,
      agentId: target.agentId,
      appId: target.slackAppId,
      installationId: target.installationId,
      kind: "budget_notice",
      channelId: target.channelId,
      threadTs: "",
      surfaceUserId: null,
      sessionId: null,
      sessionLinkId: null,
      body: { tells: "budgetAlert80", text: String(said(target)) },
      dedupeKey: `budget-alert:${target.accountId}:${said(target)}`,
    });
  }
}

/** The lines a pass would send now, after it closed those that may not go. */
async function sendable() {
  const store = createPostgresSlackOutboxStore(db);
  await store.closeUnaddressed();
  return (await store.claim({ limit: 10, leaseMs: 30_000 })).map(
    ({ kind, channelId, body }) => [kind, channelId, body.text],
  );
}

describe("the budget line the Slack pass tells the agent's home channel", () => {
  test("a line of an agent whose home is ready is told there, once", async () => {
    await reserve(8);
    expect(await untoldBudgetAlerts(db, 10)).toMatchObject([
      {
        workspaceId,
        agentId,
        slackAppId,
        installationId,
        channelId: HOME,
        line: 80,
      },
    ]);
    await enqueue();
    expect(await untold()).toEqual([]);
    expect(await sendable()).toEqual([["budget_notice", HOME, "80"]]);
    // Raised past it and lowered again, the same line is not told again.
    await budgetOf(100);
    await budgetOf(10);
    expect(await untold()).toEqual([]);
  });

  for (const at of PUBLISHED_NOTICE_LOCALE_CASES) {
    test(`is written in ${at.expected}: ${JSON.stringify(at)}`, async () => {
      await publishForNotice(client, agentId, at);
      await reserve(8);
      const [target] = await untoldBudgetAlerts(db, 10);
      expect(target?.locale ?? "en").toBe(at.expected);
    });
  }

  test("a reserve past both lines is told as 100 alone, in the channel and the inbox", async () => {
    await spend(9, 10);
    expect(await reserve(1)).toMatchObject({ outcome: "refused" });
    expect(await untold()).toEqual([100]);
    expect(await inbox()).toEqual([100]);
  });

  test("an 80 waiting to go when the agent reaches 100 is not sent, and the 100 is", async () => {
    await spend(9, 10);
    await enqueue();
    await reserve(1);
    await enqueue();
    expect(await sendable()).toEqual([["budget_notice", HOME, "100"]]);
  });

  test("a budget too short for one call is told as that once, and as used up once more when it really is", async () => {
    await spend(9);
    expect(await reserve(2)).toMatchObject({ outcome: "refused" });
    expect(await inbox()).toEqual(["100:short"]);
    await enqueue();
    expect(await sendable()).toEqual([["budget_notice", HOME, "100:short"]]);
    await reserve(2);
    expect(await untold()).toEqual([]);

    await spend(0.5, 1);
    expect(await reserve(2)).toMatchObject({ outcome: "refused" });
    expect(await inbox()).toEqual([100]);
    await enqueue();
    expect(await sendable()).toEqual([["budget_notice", HOME, "100"]]);
    await reserve(2);
    expect(await untold()).toEqual([]);
  });

  test("calls refused and let through by turns leave the inbox and come back to it, and the channel is told of the stop once", async () => {
    await spend(7);
    expect(await reserve(4)).toMatchObject({ outcome: "refused" });
    await enqueue();
    expect(await sendable()).toEqual([["budget_notice", HOME, "100:short"]]);
    await spend(0.5);
    expect(await inbox()).toEqual([]);

    await client.query("UPDATE budget_reservations SET cost_usd = 5");
    expect(await reserve(4)).toMatchObject({ outcome: "refused" });
    expect(await inbox()).toEqual(["100:short"]);
    expect(await untold()).toEqual([]);
    await enqueue();
    expect(await sendable()).toEqual([]);
  });

  test("a short budget still waiting to be told when it is used up is told as used up alone", async () => {
    await spend(9);
    await reserve(2);
    await enqueue();
    await spend(0.5, 1);
    await reserve(2);
    await enqueue();
    expect(await sendable()).toEqual([["budget_notice", HOME, "100"]]);
  });

  for (const [name, change] of [
    ["no home", "home = false"],
    ["a home not ready", "status = 'failed'"],
    ["a revoked home", "status = 'revoked', revoked_at = now(), home = false"],
    [
      "a home stopped in an emergency",
      "emergency_stopped_at = now(), emergency_stop_reason = 'test', mode = 'off'",
    ],
    ["a home shared with another organization", "external_shared = true"],
  ] as const) {
    test(`${name}: nothing is told or sent, and the inbox line stays`, async () => {
      await reserve(8);
      await enqueue();
      await home(change);
      expect(await untold()).toEqual([]);
      expect(await sendable()).toEqual([]);
      expect(await inbox()).toEqual([80]);
    });
  }
});

describe("a line the agent no longer stands at", () => {
  for (const [name, change] of [
    ["the budget was raised past it", () => budgetOf(100)],
    ["the budget is 0 now", () => budgetOf(0)],
    ["the month ended", lastMonth],
  ] as const) {
    test(`${name}: neither told, sent nor in the inbox`, async () => {
      await reserve(8);
      await enqueue();
      await change();
      expect(await sendable()).toEqual([]);
      expect(await inbox()).toEqual([]);
      await client.query("DELETE FROM slack_outbox");
      expect(await untold()).toEqual([]);
    });
  }

  test("a raise that leaves the account past the line keeps it", async () => {
    await reserve(9);
    await budgetOf(11);
    expect(await untold()).toEqual([80]);
    expect(await inbox()).toEqual([80]);
  });

  test("a call refused for its own size stands until the budget is raised, though the account is under the line", async () => {
    await spend(5);
    expect(await reserve(6)).toMatchObject({ outcome: "refused" });
    expect(await inbox()).toEqual(["100:short"]);
    await budgetOf(12);
    expect(await inbox()).toEqual([]);
  });

  test("after a raise from 100 that leaves it past 80% the agent stands at 80", async () => {
    await spend(9.5);
    await reserve(1);
    await budgetOf(11);
    expect(await inbox()).toEqual([80]);
  });
});

describe("an agent is stopped short only while a turn's call on its model, as set now, does not fit", () => {
  // No price table names it, so only the operator's rates price it.
  const RATED = "werft-test-model-nothing-prices";
  const STOPPED = { stopped: true, inbox: ["100:short"] };
  const RUNS = { stopped: false, inbox: [] };

  const runsOn = (model: string) =>
    makeFixtureRelease(db, { workspaceId, agentId, model });

  const read = () => readAgentBudget(db, workspaceId, agentId);

  const turnCallUsd = async () => (await read())?.turnCallUsd as number;

  /** What the checks before a run and the home screen are told. */
  const told = async () => ({
    stopped: (await read())?.usage.costUsd.stopped,
    inbox: await inbox(),
  });

  const rates = (output: string) =>
    client.query(
      "UPDATE provider_connections SET billing_overrides = $1::jsonb",
      [
        JSON.stringify({
          [RATED]: {
            billing: "per_token",
            rates: { input: "0", output },
            changed_by: null,
            changed_at: "2026-12-15T10:00:00Z",
          },
        }),
      ],
    );

  test("the month's first call refused for its own size stops nothing, in a month after one of smaller calls too", async () => {
    await runsOn("claude-haiku-5-5");
    await budgetOf(2);
    for (const before of [async () => {}, () => spend(0.1).then(lastMonth)]) {
      await before();
      expect(await reserve(3)).toMatchObject({
        outcome: "refused",
        limitBy: { reason: "reserve" },
      });
      expect(
        (await client.query("SELECT line FROM agent_budget_alerts")).rows,
      ).toEqual([]);
      expect(await told()).toEqual(RUNS);
      expect(await untold()).toEqual([]);
    }
  });

  for (const [name, model, change] of [
    [
      "the model",
      "claude-opus-5-5",
      async (releaseId: string) => {
        await activatedRelease(
          db,
          releaseId,
          {},
          { runtimeConfigSnapshot: { model: "claude-haiku-5-5" } as never },
        );
      },
    ],
    ["the operator's rates", RATED, () => rates("1")],
    ["the budget", "claude-opus-5-5", () => budgetOf(100)],
  ] as const) {
    test(`a stop ends by itself when ${name} changes so that a turn's call fits, and what waits to be told of it is not sent`, async () => {
      await client.exec("SET session_replication_role = replica");
      await client.query(
        `INSERT INTO provider_connections (id, definition, credential_source, origin, network)
         VALUES ($1, $2::jsonb, 'stored', 'console', 'public')
         ON CONFLICT (id) DO NOTHING`,
        [
          TEST_CONNECTION_ID,
          JSON.stringify({
            kind: "litellm",
            endpoint: "https://llm.example.com",
            auth: {
              kind: "api_key",
              stored: `connection:${TEST_CONNECTION_ID}`,
            },
          }),
        ],
      );
      await client.exec("SET session_replication_role = origin");
      await rates("1000");
      const releaseId = await runsOn(model);
      const turn = await turnCallUsd();
      await budgetOf(Math.floor(turn * 50) / 100);
      expect(await reserve(turn)).toMatchObject({ outcome: "refused" });
      expect(await told()).toEqual(STOPPED);
      await enqueue();

      await change(releaseId);
      expect(await told()).toEqual(RUNS);
      expect(await untold()).toEqual([]);
      expect(await sendable()).toEqual([]);
    });
  }

  test("one whose turn's call does not fit stays stopped, and a call of unknown end takes its room while a running one does not", async () => {
    await runsOn("claude-haiku-5-5");
    const turn = await turnCallUsd();
    const callId = randomUUID();
    await reserve(10 - turn / 2, "user", callId);
    expect(await reserve(turn)).toMatchObject({
      limitBy: { reason: "held" },
    });
    expect(await told()).toEqual({ stopped: false, inbox: [80] });
    await markBudgetUnknownIn(db, callId, true);
    expect(await reserve(turn)).toMatchObject({
      limitBy: { reason: "reserve" },
    });
    expect(await told()).toEqual(STOPPED);
    expect(await untold()).toEqual(["100:short"]);
    await settleBudgetIn(db, {
      callId,
      actual: { costUsd: 10 - turn / 2, tokens: 0 },
    });
    await reserve(turn);
    expect(await told()).toEqual(STOPPED);
  });
});

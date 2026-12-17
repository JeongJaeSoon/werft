import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  agentBudgetAlertsOf,
  reserveBudgetIn,
  saveBudgetLimit,
} from "../limits/index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { unnoticedBudgetAlerts } from "./budget-notices.ts";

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
  await saveBudgetLimit(
    db,
    workspaceId,
    { kind: "agent", agentId },
    { costUsd: 10, tokens: null },
  );
});

afterEach(async () => {
  await client.close();
});

const reserve = (costUsd: number) =>
  reserveBudgetIn(db, {
    callId: randomUUID(),
    workspaceId,
    choice: { rootKind: "user", owner: { kind: "agent", agentId } },
    reserve: { costUsd, tokens: 0 },
    unmetered: false,
  });

const told = async () =>
  (await unnoticedBudgetAlerts(db, 10)).map(({ line, channelId }) => ({
    line,
    channelId,
  }));

const inbox = async () =>
  (await agentBudgetAlertsOf(db, workspaceId)).map((alert) => alert.line);

describe("the budget lines the Slack pass tells the agent's home channel", () => {
  test("a line of an agent whose home is ready is told there, until a row of its key is in the outbox", async () => {
    await reserve(8);
    const [target] = await unnoticedBudgetAlerts(db, 10);
    expect(target).toMatchObject({
      workspaceId,
      agentId,
      slackAppId,
      installationId,
      channelId: HOME,
      line: 80,
    });
    await client.query(
      `INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id, installation_id, kind, channel_id, thread_ts, body, dedupe_key, status)
       VALUES ($1, $2, $3, $4, $5, 'budget_notice', $6, '', '{"text":"x"}', $7, 'failed')`,
      [
        randomUUID(),
        workspaceId,
        agentId,
        slackAppId,
        installationId,
        HOME,
        `budget-alert:${target?.accountId}:80`,
      ],
    );
    expect(await told()).toEqual([]);
  });

  test("a reserve past both lines is told as the 100 alone; the inbox keeps both", async () => {
    await reserve(9.5);
    expect(await reserve(1)).toMatchObject({ outcome: "refused" });
    expect(await told()).toEqual([{ line: 100, channelId: HOME }]);
    expect(await inbox()).toEqual(expect.arrayContaining([80, 100]));
    expect(await inbox()).toHaveLength(2);
  });

  for (const [name, change] of [
    ["no home", "home = false"],
    ["a home not ready", "status = 'failed'"],
    ["a revoked home", "status = 'revoked', revoked_at = now(), home = false"],
    [
      "a home stopped in an emergency",
      "emergency_stopped_at = now(), emergency_stop_reason = 'test', mode = 'off'",
    ],
  ] as const) {
    test(`${name}: nothing is told, and the inbox line stays`, async () => {
      await client.query(
        `UPDATE surface_bindings SET ${change} WHERE agent_id = $1`,
        [agentId],
      );
      await reserve(8);
      expect(await told()).toEqual([]);
      expect(await inbox()).toEqual([80]);
    });
  }
});

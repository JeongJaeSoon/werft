import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { fixtureAgent } from "@werft-ai/db/testing/fixture-agent";
import { fixtureTeam } from "@werft-ai/db/testing/fixture-team";
import {
  type Caller,
  type ChannelMemberCheckable,
  callerFor,
  createAuthorizationPolicy,
  createShadowDayResultService,
  SessionServiceError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";

let client: PGlite;
let db: Database;
const workspaceId = randomUUID();
const people = {
  admin: randomUUID(),
  adminOfA: randomUUID(),
  teamMember: randomUUID(),
  holdingMember: randomUUID(),
  stranger: randomUUID(),
};
const agentIds = { a: "", b: "", held: "" };
const INSTALL = randomUUID();
const NOW = new Date();
const DAY_MS = 86_400_000;

async function person(id: string, role: WorkspaceRole) {
  await client.query(
    "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
    [id, `u-${id.slice(0, 8)}@example.invalid`],
  );
  await client.query(
    "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
    [workspaceId, id, role],
  );
}

const web = (userId: string, role: WorkspaceRole): Caller =>
  callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: workspaceId,
      role,
      scopes: [...scopesForRole(role)],
    },
    { kind: "web" },
    randomUUID(),
  );

const adminKey = (): Caller =>
  callerFor(
    {
      kind: "api_key",
      id: randomUUID(),
      owner_id: workspaceId,
      workspace_id: workspaceId,
      scopes: [...scopesForRole("owner")],
    },
    { kind: "api" },
    randomUUID(),
    { creatorId: people.admin },
  );

/** The channels the signed-in person is in, by the cached list. */
let inChannels = new Set<string>();
const membership = async (question: { channelId: string }) =>
  inChannels.has(question.channelId)
    ? ("member" as const)
    : ("not_member" as const);
const channelMembers: ChannelMemberCheckable = {
  isMember: async (question) => inChannels.has(question.channelId),
  membership,
  cachedMembership: membership,
  answerMembership: membership,
};

let service: ReturnType<typeof createShadowDayResultService>;

async function dayOf(
  agentId: string,
  endedAgoMs: number,
  extra = "",
  name?: string,
) {
  const ended = new Date(NOW.getTime() - endedAgoMs);
  await client.query(
    `UPDATE agents SET proactive_enabled = true, conversation_rollout = 'on',
      shadow_day_started_at = $2, shadow_day_ended_at = $3 ${extra}
     WHERE id = $1`,
    [agentId, new Date(ended.getTime() - DAY_MS), ended],
  );
  if (name !== undefined) {
    await client.query("UPDATE agents SET name = $2 WHERE id = $1", [
      agentId,
      name,
    ]);
  }
}

/** A speak judgment `minute` minutes into the agent's day. */
async function speak(
  agentId: string,
  channel: string,
  ts: string,
  minute: number,
) {
  const agent = await client.query<{ started: Date }>(
    "SELECT shadow_day_started_at AS started FROM agents WHERE id = $1",
    [agentId],
  );
  const judgedAt = new Date(
    (agent.rows[0]?.started.getTime() ?? 0) + minute * 60_000,
  );
  await client.query(
    `INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
     VALUES ($1, $2, $3, 'channel', 'T0DAY', $4) ON CONFLICT DO NOTHING`,
    [randomUUID(), workspaceId, agentId, channel],
  );
  const conversation = await client.query<{ id: string }>(
    "SELECT id FROM conversations WHERE agent_id = $1 AND channel_id = $2",
    [agentId, channel],
  );
  await client.query(
    `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
      conversation_id, grade, slack_team_id, slack_channel_id, refs,
      prompt_version, outcome, decision, reason, judged_at, target_ts)
     VALUES ($1, $2, $3, $4, 'buffer_m1', 'T0DAY', $5, $6, 1, 'judged',
      'speak', 'needs_agent', $7, $8)`,
    [
      randomUUID(),
      workspaceId,
      agentId,
      conversation.rows[0]?.id,
      channel,
      [ts],
      judgedAt,
      ts,
    ],
  );
}

async function bind(agentId: string, channel: string, kind: string) {
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
      installation_id, external_surface_id, surface_kind, mode, listen,
      ceiling_actions, ceiling_disclosure, status)
     VALUES ($1, $2, $3, 'slack', $4, $5, $6, 'on', 'free', '{}', 'full',
      'ready')`,
    [randomUUID(), workspaceId, agentId, INSTALL, channel, kind],
  );
}

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
  );
  await person(people.admin, "owner");
  await person(people.adminOfA, "member");
  await person(people.teamMember, "member");
  await person(people.holdingMember, "member");
  await person(people.stranger, "member");
  const team = await fixtureTeam(db, workspaceId);
  await client.query(
    "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, $4, 'manager')",
    [randomUUID(), workspaceId, team, people.teamMember],
  );
  const holding = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name, holds_unassigned) VALUES ($1, $2, 'holding', true)",
    [holding, workspaceId],
  );
  await client.query(
    "INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role) VALUES ($1, $2, $3, $4, 'member')",
    [randomUUID(), workspaceId, holding, people.holdingMember],
  );
  // Agent A is administered by `adminOfA` and managed by the fixture team;
  // B is administered by no one live and managed by it too; the third is
  // managed by the holding team.
  agentIds.a = await fixtureAgent(
    db,
    {
      id: randomUUID(),
      workspaceId,
      managingTeamId: team,
      slug: "a",
      name: "A",
    },
    { userId: people.adminOfA },
  );
  agentIds.b = await fixtureAgent(db, {
    id: randomUUID(),
    workspaceId,
    managingTeamId: team,
    slug: "b",
    name: "B",
  });
  agentIds.held = await fixtureAgent(db, {
    id: randomUUID(),
    workspaceId,
    managingTeamId: holding,
    slug: "held",
    name: "Held",
  });
  // The people and agents are real; the judgments and bindings the tests add
  // are only the rows the store reads, so their foreign keys are not checked.
  await client.exec("SET session_replication_role = replica");
  service = createShadowDayResultService({
    authorization: createAuthorizationPolicy({
      identity: schema.createDatabaseIdentityReader(db),
      agents: schema.createDatabaseAgentAuthority(db),
      channelMembers,
      conversations: schema.createPostgresConversationAccess(db, {
        members: { subject: async () => null },
        channelMembers,
      }),
    }),
    store: schema.createPostgresShadowDayResultStore(db),
  });
  await client.query(
    "INSERT INTO slack_installations (id, workspace_id, app_id, team_id) VALUES ($1, $2, 'A0DAY', 'T0DAY')",
    [INSTALL, workspaceId],
  );
}, 60_000);

afterAll(async () => {
  await client.close();
});

const namesFor = async (caller: Caller) =>
  (await service.list(caller)).items.map((item) => item.name);

describe("whose first-day results a person reads", () => {
  test("a workspace owner reads every agent's, an agent's manager and the managing team's member read their agents', and a member of a holding team or of no team reads none", async () => {
    await dayOf(agentIds.a, 1_000, "", "A");
    await dayOf(agentIds.b, 2_000, "", "B");
    await dayOf(agentIds.held, 3_000, "", "Held");

    expect(await namesFor(web(people.admin, "owner"))).toEqual([
      "A",
      "B",
      "Held",
    ]);
    expect(await namesFor(web(people.adminOfA, "member"))).toEqual(["A"]);
    expect(await namesFor(web(people.teamMember, "member"))).toEqual([
      "A",
      "B",
    ]);
    expect(await namesFor(web(people.holdingMember, "member"))).toEqual([]);
    expect(await namesFor(web(people.stranger, "member"))).toEqual([]);
  });

  test("an API key is refused, as it is for turning speaking first off", async () => {
    const error = await service.list(adminKey()).then(
      () => null,
      (caught: unknown) => caught,
    );
    expect(error).toBeInstanceOf(SessionServiceError);
    expect((error as SessionServiceError).code).toBe("FORBIDDEN");
  });

  test("an agent whose speaking first a person turned off is left out", async () => {
    await dayOf(agentIds.a, 1_000, "", "A");
    await dayOf(agentIds.b, 2_000, "", "B");
    await dayOf(agentIds.held, 3_000, "", "Held");
    await client.query(
      "UPDATE agents SET proactive_enabled = false WHERE id = $1",
      [agentIds.a],
    );
    expect(await namesFor(web(people.admin, "owner"))).toEqual(["B", "Held"]);
  });

  test("four agents with a result list three, the latest end first", async () => {
    const extra = await fixtureAgent(db, {
      id: randomUUID(),
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: "extra",
      name: "Extra",
    });
    await dayOf(agentIds.a, 4_000, "", "A");
    await dayOf(agentIds.b, 1_000, "", "B");
    await dayOf(agentIds.held, 3_000, "", "Held");
    await dayOf(extra, 2_000, "", "Extra");
    expect(await namesFor(web(people.admin, "owner"))).toEqual([
      "B",
      "Extra",
      "Held",
    ]);
    await client.query(
      "UPDATE agents SET shadow_day_ended_at = NULL WHERE id = $1",
      [extra],
    );
  });
});

describe("what a result says", () => {
  test("the counts, the two times and links to the latest two messages it would have answered, no text", async () => {
    await dayOf(agentIds.a, 1_000, "", "A");
    await client.query("DELETE FROM conversation_judgments");
    await client.query("DELETE FROM surface_bindings");
    await bind(agentIds.a, "C0PAYMENTS", "public_channel");
    await speak(agentIds.a, "C0PAYMENTS", "1766380320.000100", 1);
    await speak(agentIds.a, "C0PAYMENTS", "1766380380.000100", 2);
    await speak(agentIds.a, "C0PAYMENTS", "1766380440.000100", 3);
    const [item] = (await service.list(web(people.adminOfA, "member"))).items;
    expect(item).toMatchObject({
      agent_id: agentIds.a,
      name: "A",
      judged: 3,
      would_speak: 3,
      quiet: 0,
    });
    expect(new Date(item?.ended_at ?? "").getTime()).toBe(
      new Date(item?.started_at ?? "").getTime() + DAY_MS,
    );
    expect(item?.examples).toHaveLength(2);
    expect(item?.examples[0]?.url).toBe(
      "https://slack.com/archives/C0PAYMENTS/p1766380440000100",
    );
    expect(item?.examples[1]?.url).toBe(
      "https://slack.com/archives/C0PAYMENTS/p1766380380000100",
    );
  });

  test("a private channel's messages are listed and counted only for a person who is in the channel now, and a channel nothing says the kind of is left out", async () => {
    await dayOf(agentIds.a, 1_000, "", "A");
    await client.query("DELETE FROM conversation_judgments");
    await client.query("DELETE FROM surface_bindings");
    await bind(agentIds.a, "G0SECRET", "private_channel");
    await bind(agentIds.a, "C0OPEN", "public_channel");
    await speak(agentIds.a, "G0SECRET", "1766380320.000100", 1);
    await speak(agentIds.a, "C0UNBOUND", "1766380380.000100", 2);
    await speak(agentIds.a, "C0OPEN", "1766380440.000100", 3);
    const shown = async () => {
      const { items } = await service.list(web(people.admin, "owner"));
      const item = items.find((each) => each.agent_id === agentIds.a);
      return [item?.judged, item?.examples.map((e) => e.channel_id)];
    };

    inChannels = new Set();
    expect(await shown()).toEqual([1, ["C0OPEN"]]);
    inChannels = new Set(["G0SECRET"]);
    expect(await shown()).toEqual([2, ["C0OPEN", "G0SECRET"]]);
    inChannels = new Set();
  });
});

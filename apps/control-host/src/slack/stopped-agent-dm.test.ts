import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  createOutboxSlackNoticeSink,
  drainSlackInbox,
  slackConversationKey,
} from "@werft-ai/chat-slack";
import {
  agentCardRequestSchema,
  BOT_SCOPES,
  DEFAULT_SURFACE_CEILING,
  SESSION_SCOPE_VALUES,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { createLogger } from "@werft-ai/observability";
import {
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  SecretKey,
} from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import { slackCatalog, slackSessionHandler } from "./main.ts";

// A person's Slack DM to an agent someone stopped, taken by the Slack role's
// own handler over the real stores: who is told so, how often, and in what
// words.

const APP_ID = "A0STOPPED";
const TEAM = "T0STOPPED";
const BOT_USER = "U0BOT";
const MEMBER = "U0MEMBER";
const CHANNEL = "C0STOPPED";
const DAY_S = 86_400;
const ENVIRONMENT = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};
const LINES = SLACK_NOTICE_MESSAGES.en;
const random = () => randomBytes(16).toString("hex");
const botToken = random();
const secretKey = SecretKey.fromHex(
  randomBytes(32).toString("hex"),
  "TEST_KEY",
);
const logger = createLogger({ level: "error" });
const slack = startFakeSlackApi({ teamId: TEAM });
slack.apps.set(APP_ID, {
  appId: APP_ID,
  clientId: "1.1",
  clientSecret: random(),
  signingSecret: random(),
  manifest: {},
  botTokens: [botToken],
});

let client: PGlite;
let db: schema.Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as schema.Database;
  slack.users.clear();
  await seedSettings(
    db,
    settingsDocument(`connections:
  main:
    kind: anthropic
    endpoint: https://api.anthropic.invalid
    models: [claude-sonnet-5]
    auth:
      kind: api_key
      stored: true
`),
  );
}, 60_000);

afterEach(() => client.close());

afterAll(() => {
  slack.stop();
});

/** An agent in Slack, and a member of its workspace whose account is linked. */
async function agentInSlack() {
  const workspaceId = randomUUID();
  await client.query(
    "INSERT INTO workspaces (id, slug, name) VALUES ($1, $2, 'ws')",
    [workspaceId, `ws-${workspaceId.slice(0, 8)}`],
  );
  const person = async (role: "admin" | "member", slackUserId?: string) => {
    const id = randomUUID();
    await client.query(
      "INSERT INTO users (id, email, display_name) VALUES ($1, $2, 'u')",
      [id, `${id}@example.invalid`],
    );
    await client.query(
      "INSERT INTO memberships (workspace_id, user_id, role) VALUES ($1, $2, $3)",
      [workspaceId, id, role],
    );
    if (slackUserId !== undefined) {
      await client.query(
        `INSERT INTO linked_accounts (id, workspace_id, user_id, provider,
           external_tenant, external_user_id, status, verified_via, verified_at)
         VALUES (gen_random_uuid(), $1, $2, 'slack', $3, $4, 'active',
           'slack_oidc', now())`,
        [workspaceId, id, TEAM, slackUserId],
      );
    }
    return id;
  };
  const adminId = await person("admin");
  await person("member", MEMBER);
  const admin = callerFor(
    {
      kind: "user",
      id: adminId,
      workspace_id: workspaceId,
      role: "admin",
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "web" },
    randomUUID(),
  );
  const managingTeamId = randomUUID();
  await client.query(
    "INSERT INTO member_teams (id, workspace_id, name) VALUES ($1, $2, 'notes')",
    [managingTeamId, workspaceId],
  );
  await client.query(
    `INSERT INTO member_team_members (id, workspace_id, team_id, user_id)
     VALUES (gen_random_uuid(), $1, $2, $3)`,
    [workspaceId, managingTeamId, adminId],
  );
  const service = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: schema.createDatabaseIdentityReader(db),
    }),
    store: schema.createPostgresAgentStore(db),
    catalog: await settingsCatalog(db),
    runtimes: TEST_RUNTIMES,
  });
  const created = await service.createAgent(admin, {
    slug: "notes",
    name: "Notes",
    managing_team_id: managingTeamId,
    card: agentCardRequestSchema.parse({
      role: "r",
      instructions: "i",
      model: "claude-sonnet-5",
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
    }),
  });
  const agentId = created.agent.id;
  const { release } = await service.createRelease(admin, agentId, {
    version_id: created.versions[0]?.id ?? "",
    connection_id: "main",
  });
  await service.activateAgent(admin, agentId, {
    release_id: release.id,
    expected_revision: -1,
  });
  await client.query(
    "UPDATE agents SET conversation_rollout = 'on' WHERE id = $1",
    [agentId],
  );

  const slackAppId = randomUUID();
  await db.insert(schema.slackApps).values({
    id: slackAppId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: APP_ID,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
  });
  await schema.createPostgresSlackAppStore(db, secretKey).storeBotToken({
    actor: null,
    workspaceId,
    slackAppId,
    scopes: [...BOT_SCOPES],
    botToken,
  });
  const app = { appId: APP_ID, teamId: TEAM };
  await schema.registerSlackInstallation(db, { ...app, workspaceId });
  await schema.verifySlackInstallation(db, { ...app, botUserId: BOT_USER });
  const linked = await schema.createPostgresAgentIdentityStore(db).link({
    principal: admin,
    workspaceId,
    agentId,
    key: app,
    credentialRef: "slack_bot_token",
  });
  if (linked.outcome !== "linked") throw new Error(linked.outcome);
  const bound = await schema.createPostgresSurfaceBindingStore(db).set({
    principal: admin,
    workspaceId,
    agentId,
    channelId: CHANNEL,
    channelKind: "public_channel",
    mode: "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
  if (bound.outcome !== "set") throw new Error(bound.outcome);

  const inbox = schema.createPostgresSlackInboundEventStore(db);
  const catalog = slackCatalog(db, ENVIRONMENT);
  const handler = slackSessionHandler({
    catalog,
    db,
    pool: {
      connect: () => {
        throw new Error("no session control is asked of this role");
      },
    },
    environment: ENVIRONMENT,
    logger,
    secretKey,
    leaseMs: 30_000,
    notices: createOutboxSlackNoticeSink(
      schema.createPostgresSlackOutboxStore(db),
    ),
    slackApiUrl: slack.url,
  });
  let delivered = 0;
  /** Slack's events, each taken by the handler before the next comes. */
  const takes = async (...events: Record<string, unknown>[]) => {
    await catalog.refresh();
    for (const event of events) {
      delivered += 1;
      const eventId = `Ev${delivered}`;
      await inbox.record({
        workspaceId,
        agentId,
        slackAppId,
        teamId: TEAM,
        appId: APP_ID,
        eventId,
        eventType: String(event.type),
        eventSubtype: null,
        eventTime: new Date(Date.now() + delivered),
        status: "received",
        payload: { type: "event_callback", event_id: eventId, event },
        conversationKey: slackConversationKey(slackAppId, event),
      });
      const passed = await drainSlackInbox({
        inbox,
        handler,
        logger,
        concurrency: 1,
        leaseMs: 30_000,
        deadline: Date.now() + 10_000,
      });
      expect(passed).toMatchObject({ claimed: 1, processed: 1 });
    }
  };
  const actor = { principal: admin, workspaceId, reason: "why it was stopped" };
  const agentStops = schema.createPostgresAgentEmergencyStopStore(db);
  return {
    takes,
    stop: async () => {
      const { outcome } = await agentStops.stop({ ...actor, agentId });
      expect(outcome).toBe("stopped");
    },
    turnOn: async () => {
      const { outcome } = await agentStops.reenable({ ...actor, agentId });
      expect(outcome).toBe("reenabled");
    },
    stopWorkspace: async () => {
      const { outcome } = await schema
        .createPostgresWorkspaceEmergencyStopStore(db)
        .stop({ ...actor, actorUserId: adminId });
      expect(outcome).toBe("stopped");
    },
    /** Leaves the agent to its admins and its managing team. */
    narrow: () =>
      client.query(
        `INSERT INTO agent_usage (agent_id, workspace_id, scope)
         VALUES ($1, $2, 'private')
         ON CONFLICT (agent_id) DO UPDATE SET scope = 'private'`,
        [agentId, workspaceId],
      ),
    /** What Slack is sent, oldest first. */
    sent: async () =>
      (
        await client.query<{
          to: string | null;
          thread: string;
          text: string;
        }>(
          `SELECT slack_user_id AS "to", thread_ts AS thread,
             body ->> 'text' AS text
           FROM slack_outbox WHERE agent_id = $1 ORDER BY created_at, id`,
          [agentId],
        )
      ).rows,
    turns: async () =>
      (
        await client.query<{ n: number }>(
          `SELECT (SELECT count(*) FROM conversation_turns WHERE agent_id = $1)::int
             + (SELECT count(*) FROM sessions WHERE workspace_id = $2)::int AS n`,
          [agentId, workspaceId],
        )
      ).rows[0]?.n,
  };
}

/** A DM at `second` of 1970, in a thread of its own. */
const dm = (second: number, extra: Record<string, unknown> = {}) => ({
  type: "message",
  channel: `D0${String(extra.user ?? MEMBER)}`,
  channel_type: "im",
  user: MEMBER,
  ts: `${second}.000100`,
  text: "what changed this week",
  ...extra,
});
const mention = (second: number) => ({
  type: "app_mention",
  channel: CHANNEL,
  user: MEMBER,
  ts: `${second}.000100`,
  text: `<@${BOT_USER}> what changed this week`,
});
const toldAt = (second: number, text: string) => ({
  to: null,
  thread: `${second}.000100`,
  text,
});

describe("a Slack DM to a stopped agent", () => {
  test("gets the line a channel's mention gets, once a day, and no turn", async () => {
    const a = await agentInSlack();
    await a.stop();
    await a.takes(dm(100), dm(200), dm(DAY_S + 100), mention(300));
    expect(await a.sent()).toEqual([
      toldAt(100, LINES.agentInactive),
      toldAt(DAY_S + 100, LINES.agentInactive),
      toldAt(300, LINES.agentInactive),
    ]);
    expect(await a.turns()).toBe(0);
  });

  test("once it is back on, what was written before is not answered; stopped again the same day, it is told again once", async () => {
    const a = await agentInSlack();
    await a.stop();
    await a.takes(dm(100));
    await a.turnOn();
    await a.takes();
    expect(await a.turns()).toBe(0);
    await a.takes(dm(200));
    expect(await a.turns()).toBe(1);
    await a.stop();
    await a.takes(dm(300), dm(400));
    expect(
      (await a.sent()).filter(({ text }) => text === LINES.agentInactive),
    ).toEqual([
      toldAt(100, LINES.agentInactive),
      toldAt(300, LINES.agentInactive),
    ]);
    expect(await a.turns()).toBe(1);
  });

  test("from each of two people is told to each", async () => {
    const a = await agentInSlack();
    await a.stop();
    await client.query(
      "UPDATE linked_accounts SET external_user_id = 'U0SECOND'",
    );
    await a.takes(dm(100, { user: "U0SECOND" }));
    await client.query("UPDATE linked_accounts SET external_user_id = $1", [
      MEMBER,
    ]);
    await a.takes(dm(200));
    expect(await a.sent()).toEqual([
      toldAt(100, LINES.agentInactive),
      toldAt(200, LINES.agentInactive),
    ]);
  });

  type Agent = Awaited<ReturnType<typeof agentInSlack>>;
  const OUTSIDERS: [string, string, (a: Agent) => unknown][] = [
    ["an account linked to no one", "U0STRANGER", () => {}],
    ["a member who may not use it", MEMBER, (a) => a.narrow()],
    [
      "someone of another organization",
      "U0ELSEWHERE",
      () => slack.users.set("U0ELSEWHERE", { teamId: "T0ELSEWHERE" }),
    ],
    [
      "a guest",
      "U0GUEST",
      () => slack.users.set("U0GUEST", { isRestricted: true }),
    ],
  ];
  const STOPS: [string, (a: Agent) => Promise<void>, string][] = [
    ["agent", (a) => a.stop(), LINES.agentInactive],
    ["workspace", (a) => a.stopWorkspace(), LINES.workspaceStopped],
  ];
  test.each(
    STOPS.flatMap(([what, stop, line]) =>
      OUTSIDERS.map(
        ([who, user, prepare]) =>
          [who, what, user, prepare, stop, line] as const,
      ),
    ),
  )(
    "from %s gets the same while the %s is stopped",
    async (_who, _what, user, prepare, stop, line) => {
      const a = await agentInSlack();
      await prepare(a);
      const writes = (second: number) => [
        dm(second, { user }),
        dm(second + 1, { user, text: "!help" }),
        dm(second + 2, { user, text: "!status" }),
      ];
      await a.takes(...writes(100));
      const on = await a.sent();
      expect(on.length).toBeGreaterThan(0);
      await stop(a);
      await client.query("TRUNCATE slack_outbox CASCADE");
      await a.takes(...writes(200));
      const stopped = await a.sent();
      expect(stopped.map(({ to, text }) => ({ to, text }))).toEqual(
        on.map(({ to, text }) => ({ to, text })),
      );
      expect(JSON.stringify(stopped)).not.toContain(line);
      expect(await a.turns()).toBe(0);
    },
  );

  test("of an emergency-stopped workspace gets the line its channels get, once a day", async () => {
    const a = await agentInSlack();
    await a.stopWorkspace();
    await a.takes(dm(100), dm(200), mention(300));
    expect(await a.sent()).toEqual([
      toldAt(100, LINES.workspaceStopped),
      toldAt(300, LINES.workspaceStopped),
    ]);
    expect(await a.turns()).toBe(0);
  });
});

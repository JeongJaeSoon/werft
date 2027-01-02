// Test fixtures only: an agent in Slack over the real stores in PGlite, taken
// by the Slack role's own handler, Slack a fake.
import { afterAll, afterEach, beforeEach, expect } from "bun:test";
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
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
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
import { installedRuntimeVersions } from "../../api/catalog-config.ts";
import { slackCatalog } from "../catalog.ts";
import { slackSessionHandler } from "../session-handler.ts";

export const APP_ID = "A0STAGE";
export const TEAM = "T0STAGE";
export const BOT_USER = "U0BOT";
export const MEMBER = "U0MEMBER";
export const CHANNEL = "C0STAGE";
const ENVIRONMENT = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};
const random = () => randomBytes(16).toString("hex");

/** `src/testing/settings.ts`, which only a test file may import. */
interface SettingsHelpers {
  settingsDocument(...sections: readonly string[]): unknown;
  seedSettings(db: schema.Database, document: unknown): Promise<void>;
  settingsCatalog(
    db: schema.Database,
  ): Promise<Parameters<typeof createAgentService>[0]["catalog"]>;
}

/** Called once by a test file: a database of its own for each of its tests. */
export function slackAgentStage(settings: SettingsHelpers) {
  const held = random();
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
    botTokens: [held],
  });
  let client: PGlite;
  let db: schema.Database;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema: tables }) as unknown as schema.Database;
    slack.users.clear();
    slack.channels.clear();
    await settings.seedSettings(
      db,
      settings.settingsDocument(`connections:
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
    const person = async (role: "owner" | "member", slackUserId?: string) => {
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
    const adminId = await person("owner");
    const memberId = await person("member", MEMBER);
    const admin = callerFor(
      {
        kind: "user",
        id: adminId,
        workspace_id: workspaceId,
        role: "owner",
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
      `INSERT INTO member_team_members (id, workspace_id, team_id, user_id, role)
       VALUES (gen_random_uuid(), $1, $2, $3, 'manager')`,
      [workspaceId, managingTeamId, adminId],
    );
    const service = createAgentService({
      authorization: createAuthorizationPolicy({
        identity: schema.createDatabaseIdentityReader(db),
      }),
      store: schema.createPostgresAgentStore(db),
      catalog: await settings.settingsCatalog(db),
      runtimes: installedRuntimeVersions,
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
    const saved = await service.createRelease(admin, agentId, {
      version_id: created.versions[0]?.id ?? "",
      connection_id: "main",
    });
    await service.activateAgent(admin, agentId, {
      settings_id: saved.settings.id,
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
      botToken: held,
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
    /** One event of Slack's put in the inbox, taken by the next pass. */
    const comes = async (event: Record<string, unknown>) => {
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
    };
    /** A pass of the Slack role over what is due in the inbox. */
    const pass = async () => {
      await catalog.refresh();
      return drainSlackInbox({
        inbox,
        handler,
        logger,
        concurrency: 1,
        leaseMs: 30_000,
        deadline: Date.now() + 10_000,
      });
    };
    /** Slack's events, each taken by the handler before the next comes. */
    const takes = async (...events: Record<string, unknown>[]) => {
      for (const event of events) {
        await comes(event);
        expect(await pass()).toMatchObject({ claimed: 1, processed: 1 });
      }
    };
    const actor = {
      principal: admin,
      workspaceId,
      reason: "why it was stopped",
    };
    const agentStops = schema.createPostgresAgentEmergencyStopStore(db);
    return {
      agentId,
      memberId,
      comes,
      pass,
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
      /** Leaves the agent to its owners and its managing team. */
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

  return { slack, client: () => client, db: () => db, secretKey, agentInSlack };
}

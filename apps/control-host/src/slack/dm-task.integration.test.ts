import {
  afterAll,
  afterEach,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  createRowDelivery,
  createSlackBotApi,
  drainSlackInbox,
  drainSlackOutbox,
  type SlackAudienceCache,
  slackBotToken,
  slackConversationKey,
} from "@werft-ai/chat-slack";
import { createMemorySlackNoticeSink } from "@werft-ai/chat-slack/testing/slack";
import {
  agentCardRequestSchema,
  BOT_SCOPES,
  CONVERSATION_TURN_LEASE_MS,
  type ConversationDecision,
  type ConversationTurnId,
  type ConversationTurnResult,
  conversationRuntimeIdSchema,
  conversationTurnLeaseIdSchema,
  DEFAULT_SURFACE_CEILING,
  formatSurfaceRef,
  GITHUB_CEILING_NONE,
  GITHUB_FEATURES_NONE,
  SESSION_SCOPE_VALUES,
  SLACK_NOTICE_MESSAGES,
  slackWerftWord,
  TASK_CLOSING_DEFAULT,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createDatabaseIdentityReader,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresConversationReadToolStore,
  createPostgresConversationTurnQueue,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSurfaceBindingStore,
  type Database,
  linkedAccounts,
  memberships,
  registerSlackInstallation,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  surfaceBindings,
  users,
  verifySlackInstallation,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { pinnedRelease } from "@werft-ai/db/testing/pinned-release";
import { createLogger } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  type MentionTurnStatusStore,
  SecretKey,
  type SessionCatalog,
  type SurfaceInboundClaim,
  type SurfaceInboundEventStore,
} from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { asc, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { slackCatalog } from "./catalog.ts";
import { slackConversationTasks } from "./conversation-tasks.ts";
import { slackMentionTurnEndings } from "./mention-turn-endings.ts";
import { slackSessionHandler } from "./session-handler.ts";

const APP_ID = "A0NOTES";
const TEAM = "T0ACME";
const BOT_USER = "U0BOT";
const PERSON = "U0OWNER";
const CHANNEL = "C0OPS";
const BOT_CREDENTIAL = "fake-bot-credential";
/** The first word of a progress message before its turn runs. */
const QUEUED = slackWerftWord("en", "queued");
const LIMITS = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};

const slack = startFakeSlackApi({ teamId: TEAM });
const OTHER_APP_ID = "A0REVIEW";
for (const appId of [APP_ID, OTHER_APP_ID])
  slack.apps.set(appId, {
    appId,
    clientId: "1.1",
    clientSecret: "unused",
    signingSecret: "unused",
    manifest: {},
    botTokens: [BOT_CREDENTIAL],
  });
const logger = createLogger({ level: "error" });
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");
const SETTINGS = settingsDocument(
  `connections:
  main:
    kind: anthropic
    endpoint: https://api.anthropic.invalid
    models: [claude-sonnet-5]
    auth:
      kind: api_key
      stored: true
`,
  `repositories:
  notes-repo:
    url: https://github.com/acme/notes
    branch: main
    auth: {kind: github_app}
`,
);

afterAll(() => {
  slack.stop();
});

let db: Database;

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];

function useDatabase(engine: string) {
  let close = async () => {};
  beforeEach(async () => {
    if (engine === "PGlite") {
      const client = await migratedPGlite();
      const pglite = drizzle(client, { schema: tables });
      db = pglite as unknown as Database;
      close = () => client.close();
    } else {
      const database = await createTempDatabase({ prefix: "slack_session" });
      const pool = new Pool({ connectionString: database.url, max: 8 });
      db = drizzlePostgres(pool, { schema: tables });
      close = async () => {
        await pool.end();
        await database.drop();
      };
    }
    await seedSettings(db, SETTINGS);
    slack.statuses.length = 0;
    slack.failures.clear();
    slack.channels.clear();
  }, 60_000);
  afterEach(() => close());
}

type Fixture = Awaited<ReturnType<typeof agentInSlack>>;

async function agentInSlack(
  connectionId = "main",
  options: {
    repositoryId?: string;
    /** The catalog the release is made against; the handler's stays as loaded. */
    releasedUnder?: (catalog: SessionCatalog) => SessionCatalog;
    activate?: boolean;
    mode?: "off" | "on";
    mentionOnly?: boolean;
    channelKind?: "public_channel" | "private_channel";
    /** Another app makes another agent in the same Slack team and channel. */
    appId?: string;
    /** False leaves PERSON unlinked, as their Slack account links once. */
    linkPerson?: boolean;
    listen?: "free" | "mention" | "off";
    rollout?: "off" | "shadow" | "on";
    /** The card's language; none follows the user. */
    language?: "ko" | "en" | "ja";
  } = {},
) {
  const appId = options.appId ?? APP_ID;
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId.slice(0, 8)}`,
    name: "ws",
  });
  if (options.repositoryId !== undefined) {
    // A session's repository is judged by the workspace's ceiling alone.
    await db.insert(schema.githubWorkspaceSettings).values({
      workspaceId,
      ceiling: GITHUB_CEILING_NONE,
      repositoryCeiling: {
        repository_ids: [options.repositoryId],
        github_app_repositories: "listed",
      },
    });
  }
  const ownerId = randomUUID();
  await db.insert(users).values({
    id: ownerId,
    email: `${ownerId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
  });
  await db
    .insert(memberships)
    .values({ workspaceId, userId: ownerId, role: "owner" });
  const owner: Caller = callerFor(
    {
      kind: "user",
      id: ownerId,
      workspace_id: workspaceId,
      role: "owner",
      scopes: [...SESSION_SCOPE_VALUES],
    },
    { kind: "web" },
    randomUUID(),
  );
  const agentsService = createAgentService({
    authorization: createAuthorizationPolicy({
      identity: createDatabaseIdentityReader(db),
    }),
    store: createPostgresAgentStore(db),
    catalog: (options.releasedUnder ?? ((same) => same))(
      await settingsCatalog(db),
    ),
    runtimes: TEST_RUNTIMES,
  });
  const managingTeamId = randomUUID();
  await db
    .insert(schema.memberTeams)
    .values({ id: managingTeamId, workspaceId, name: "notes" });
  // An agent's managing team keeps an active manager: the owner, who
  // administers it anyway.
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId: managingTeamId,
    userId: owner.actor?.userId ?? "",
    role: "manager",
  });
  const created = await agentsService.createAgent(owner, {
    slug: "notes",
    name: "Notes",
    managing_team_id: managingTeamId,
    card: agentCardRequestSchema.parse({
      role: "r",
      instructions: "i",
      model: "claude-sonnet-5",
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
      ...(options.language === undefined ? {} : { language: options.language }),
    }),
  });
  const agentId = created.agent.id;
  const { settings: release } = await agentsService.createRelease(
    owner,
    agentId,
    {
      version_id: created.versions[0]?.id ?? "",
      connection_id: connectionId,
    },
  );
  const releaseId =
    options.repositoryId === undefined
      ? release.id
      : await pinnedRelease(db, release.id, {
          repositoryId: options.repositoryId,
        });
  if (options.activate !== false) {
    await agentsService.activateAgent(owner, agentId, {
      settings_id: releaseId,
      expected_revision: -1,
    });
  }

  const slackAppId = randomUUID();
  await db.insert(slackApps).values({
    id: slackAppId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
  });
  await createPostgresSlackAppStore(db, key).storeBotToken({
    actor: null,
    workspaceId,
    slackAppId,
    scopes: [...BOT_SCOPES],
    botToken: BOT_CREDENTIAL,
  });
  await registerSlackInstallation(db, {
    appId,
    teamId: TEAM,
    workspaceId,
  });
  await verifySlackInstallation(db, {
    appId,
    teamId: TEAM,
    botUserId: BOT_USER,
  });
  const linked = await createPostgresAgentIdentityStore(db).link({
    principal: owner,
    workspaceId,
    agentId,
    key: { appId, teamId: TEAM },
    credentialRef: "slack_bot_token",
  });
  if (linked.outcome !== "linked") throw new Error(linked.outcome);
  const bound = await createPostgresSurfaceBindingStore(db).set({
    principal: owner,
    workspaceId,
    agentId,
    channelId: CHANNEL,
    channelKind: options.channelKind ?? "public_channel",
    mode: options.mode ?? "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
  if (bound.outcome !== "set") throw new Error(bound.outcome);
  // Set after the channel was connected: it covers that channel too.
  if (options.mentionOnly === false) {
    await db
      .update(agents)
      .set({ slackMentionOnly: false })
      .where(eq(agents.id, agentId));
  }
  if (options.rollout !== undefined) {
    await db
      .update(agents)
      .set({ conversationRollout: options.rollout })
      .where(eq(agents.id, agentId));
  }
  if (options.listen !== undefined) {
    await db
      .update(surfaceBindings)
      .set({ listen: options.listen })
      .where(eq(surfaceBindings.id, bound.binding.id));
  }
  if (options.linkPerson !== false)
    await db.insert(linkedAccounts).values({
      id: randomUUID(),
      workspaceId,
      userId: ownerId,
      provider: "slack",
      externalTenant: TEAM,
      externalUserId: PERSON,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  return {
    workspaceId,
    ownerId,
    owner,
    agentId,
    slackAppId,
    appId,
    releaseId,
    bindingId: bound.binding.id,
  };
}

let eventCounter = 0;

async function deliver(
  fixture: Fixture,
  event: Record<string, unknown>,
  options: { teamId?: string; thread?: boolean; eventId?: string } = {},
) {
  eventCounter += 1;
  const eventId = options.eventId ?? `Ev${eventCounter}`;
  return createPostgresSlackInboundEventStore(db).record({
    workspaceId: fixture.workspaceId,
    agentId: fixture.agentId,
    slackAppId: fixture.slackAppId,
    teamId: options.teamId ?? TEAM,
    appId: fixture.appId,
    eventId,
    eventType: String(event.type),
    eventSubtype: typeof event.subtype === "string" ? event.subtype : null,
    // Strictly later than the event before: two in one millisecond would
    // fall back to their random ids for thread order.
    eventTime: new Date(Date.now() + eventCounter),
    status: "received",
    payload: { type: "event_callback", event_id: eventId, event },
    conversationKey:
      options.thread === false
        ? null
        : slackConversationKey(fixture.slackAppId, event),
  });
}

function handler(
  inbox?: Partial<Pick<SurfaceInboundEventStore, "renew" | "followers">>,
  log: typeof logger = logger,
  audienceCache?: SlackAudienceCache,
  environment: Record<string, string> = LIMITS,
  taskReplyWaitMs?: number,
  sink?: ReturnType<typeof createOutboxSlackNoticeSink>,
) {
  const notices = createMemorySlackNoticeSink();
  // A pass reads the catalog before its first event (main); here each event
  // reads it, so a setting changed between two deliveries is seen.
  const catalog = slackCatalog(db, LIMITS);
  const handle = slackSessionHandler({
    catalog,
    db,
    pool: {
      connect: () => {
        throw new Error("no session control is asked of this role");
      },
    },
    environment,
    logger: log,
    secretKey: key,
    leaseMs: 30_000,
    notices: sink ?? notices.sink,
    slackApiUrl: slack.url,
    // A test's own inbox renews; the rows behind a claim are the database's.
    ...(inbox === undefined
      ? {}
      : {
          inbox: {
            renew: (fence, leaseMs) =>
              createPostgresSlackInboundEventStore(db).renew(fence, leaseMs),
            followers: (fence, limit) =>
              createPostgresSlackInboundEventStore(db).followers(fence, limit),
            ...inbox,
          },
        }),
    ...(audienceCache === undefined ? {} : { audienceCache }),
    ...(taskReplyWaitMs === undefined ? {} : { taskReplyWaitMs }),
  });
  return {
    notices: notices.notices,
    threadNotices: notices.threadNotices,
    sink: notices.sink,
    handle: async (claim: SurfaceInboundClaim) => {
      await catalog.refresh();
      return handle(claim);
    },
  };
}

async function drain(
  handle: ReturnType<typeof handler>["handle"],
  inbox: SurfaceInboundEventStore = createPostgresSlackInboundEventStore(db),
) {
  return drainSlackInbox({
    inbox,
    handler: handle,
    logger,
    concurrency: 4,
    leaseMs: 30_000,
    deadline: Date.now() + 10_000,
  });
}

const sessionsOf = (fixture: Fixture) =>
  db
    .select()
    .from(sessions)
    .where(eq(sessions.workspaceId, fixture.workspaceId))
    .orderBy(asc(sessions.createdAt));

const links = () => db.select().from(sessionLinks);

describe.each(ENGINES)("Slack DM turns opening tasks on %s", (engine) => {
  useDatabase(engine);
  const RUNTIME = conversationRuntimeIdSchema.parse(randomUUID());
  const queue = () => createPostgresConversationTurnQueue(db, key);
  const secrets = () => createPostgresSecretStore(db, key);
  /** The Slack role's step, as a pass runs it after the inbox. */
  const endings = async (
    now?: Date,
    claimMs = 60_000,
    statuses?: MentionTurnStatusStore,
    on: typeof db = db,
  ) => {
    // As a pass does: the catalog read before a task is opened. Read as
    // the first turn ends, not before the pass looks for turns, so the
    // pass reads its turns as soon as a pass would.
    const catalog = slackCatalog(db, LIMITS);
    let refreshed: Promise<unknown> | undefined;
    const tasks = slackConversationTasks({
      db,
      pool: {
        connect: () => {
          throw new Error("no session control is asked of this role");
        },
      },
      environment: LIMITS,
      logger,
      secretKey: key,
      catalog,
      slack: createSlackBotApi({ apiUrl: slack.url }),
      botToken: (workspaceId, slackAppId) =>
        slackBotToken(secrets(), workspaceId, slackAppId),
      outbox: schema.createPostgresSlackOutboxStore(db),
      slackApiUrl: slack.url,
    });
    // A try again reads the release's connection from the catalog, which
    // a pass reads before its endings.
    const mentionCatalog = slackCatalog(db, LIMITS);
    await mentionCatalog.refresh();
    return slackMentionTurnEndings({
      db: on,
      secretKey: key,
      catalog: mentionCatalog,
      slack: createSlackBotApi({ apiUrl: slack.url }),
      botToken: (workspaceId, slackAppId) =>
        slackBotToken(secrets(), workspaceId, slackAppId),
      authorization: wireAuthorization({
        db,
        apiUrl: slack.url,
        appStore: createPostgresSlackAppStore(db, key),
        secrets,
        logger,
      }).authorization,
      logger,
      tasks: {
        spawn: async (turnId) => {
          refreshed ??= catalog.refresh();
          await refreshed;
          return tasks.spawn(turnId);
        },
        route: (turnId) => tasks.route(turnId),
      },
      limit: 10,
      claimMs,
      ...(statuses === undefined ? {} : { statuses }),
      deadline: Date.now() + 10_000,
      ...(now === undefined ? {} : { now: () => now }),
    });
  };
  const leased = async () => {
    const turn = await queue().lease({
      runtimeId: RUNTIME,
      now: new Date(),
      leaseMs: CONVERSATION_TURN_LEASE_MS,
    });
    if (turn === null) throw new Error("no turn was queued");
    return turn;
  };
  const report = (
    turn: { turn_id: ConversationTurnId; lease_id: string },
    result: ConversationTurnResult,
  ) =>
    queue().report({
      turnId: turn.turn_id,
      leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
      runtimeId: RUNTIME,
      result,
      now: new Date(),
    });
  /** The outbox's sends, as the pass runs them after the endings. */
  const sendOutbox = () => {
    const api = createSlackBotApi({ apiUrl: slack.url });
    const botToken = (workspaceId: string, slackAppId: string) =>
      slackBotToken(secrets(), workspaceId, slackAppId);
    return drainSlackOutbox({
      outbox: schema.createPostgresSlackOutboxStore(db),
      slack: api,
      botToken,
      delivery: createRowDelivery({
        slack: api,
        botToken,
        consoleOrigin: null,
      }),
      sharingOf: async () => "internal",
      logger,
      consoleOrigin: null,
      batchSize: 10,
      leaseMs: 30_000,
      deadline: Date.now() + 10_000,
    });
  };
  const DRAFT = {
    goal: "Summarize the thread for the release notes.",
    done_when: "The summary is posted in the thread.",
  };
  const spawnDecided = async (
    draft: { goal?: string; done_when?: string; repository?: string } = {},
  ) => {
    slack.messages.length = 0;
    const turn = await leased();
    const decision: ConversationDecision = {
      tool: "spawn_task",
      ...DRAFT,
      ...draft,
      reason: "asked for work",
    };
    expect(
      await createPostgresConversationReadToolStore(db).recordDecision({
        turnId: turn.turn_id,
        leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
        runtimeId: RUNTIME,
        decision,
      }),
    ).toMatchObject({ outcome: "recorded" });
    await report(turn, {
      outcome: "completed",
      text: "MODEL-TEXT I will start on it.",
      decision,
    });
    return turn;
  };
  const taskOfTurn = async (turnId: ConversationTurnId) => {
    const [row] = await db
      .select({
        conversationId: schema.conversationTurns.conversationId,
        effect: schema.conversationTurns.taskEffect,
        draft: schema.conversationTurns.taskDraft,
        sources: schema.conversationTurns.sources,
        nonce: schema.conversationTurnQueue.turnNonce,
        keptUntil: schema.conversationTurnQueue.inputKeptUntil,
      })
      .from(schema.conversationTurns)
      .innerJoin(
        schema.conversationTurnQueue,
        eq(schema.conversationTurnQueue.turnId, schema.conversationTurns.id),
      )
      .where(eq(schema.conversationTurns.id, turnId));
    return row;
  };
  const ephemerals = () =>
    slack.messages.filter((posted) => posted.method === "chat.postEphemeral");
  const threadPosts = () =>
    slack.messages.filter((posted) => posted.method === "chat.postMessage");

  const DM_CHANNEL = "D0OWNER";
  const dmMessage = (ts: string) => ({
    type: "message",
    channel: DM_CHANNEL,
    channel_type: "im",
    user: PERSON,
    ts,
    text: "start the weekly report",
  });
  /** Null: at the top of the DM. */
  const dmPosts = (threadTs: string | null) =>
    threadPosts().filter(
      (posted) =>
        posted.channelId === DM_CHANNEL && posted.threadTs === threadTs,
    );
  const dmConversationOf = async (fixture: Fixture) => {
    const dm = (await db.select().from(schema.conversations)).find(
      (row) => row.kind === "dm" && row.workspaceId === fixture.workspaceId,
    );
    if (dm === undefined) throw new Error("no DM conversation");
    return dm;
  };
  const shareOf = async (sessionId: string) =>
    (
      await db
        .select({ scope: schema.sessionShares.scope })
        .from(schema.sessionShares)
        .where(eq(schema.sessionShares.sessionId, sessionId))
    )[0]?.scope;
  const visibleTo = async (userId: string) =>
    (
      await db
        .select({ id: sessions.id })
        .from(sessions)
        .where(
          schema.sessionVisibleTo(db, {
            userId,
            apiKeyId: null,
            agentIds: [],
            privateChannels: [],
          }),
        )
    ).map((row) => row.id);

  test("a DM turn is offered spawn_task, as a channel's", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    const turn = await leased();
    expect(turn.decision_tools).toEqual([
      "reply",
      "route_to_task",
      "spawn_task",
      "no_reply",
    ]);
  });

  test("a DM turn ending in spawn_task opens the person's private task, bound to the DM thread, its progress there", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    const turn = await spawnDecided();
    expect(await endings()).toMatchObject({ ended: 1, spawned: 1 });
    const [session, ...others] = await sessionsOf(fixture);
    expect(others).toEqual([]);
    if (session === undefined) throw new Error("no task opened");
    const dm = await dmConversationOf(fixture);
    expect(session.parentConversationId).toBe(dm.id);
    expect(session.createdByUserId).toBe(fixture.ownerId);
    expect(session.taskRequest?.text).toBe("start the weekly report");
    expect(session.taskClosing).toEqual(TASK_CLOSING_DEFAULT);
    expect(await shareOf(session.id)).toBe("private");
    expect(await taskOfTurn(turn.turn_id)).toMatchObject({
      effect: "opened",
      nonce: null,
    });
    const [dmBinding] = await db
      .select({ id: surfaceBindings.id })
      .from(surfaceBindings)
      .where(eq(surfaceBindings.surfaceKind, "dm"));
    expect(await links()).toMatchObject([
      {
        sessionId: session.id,
        channelId: DM_CHANNEL,
        threadId: "100.000100",
        openedByTs: "100.000100",
        surfaceBindingId: dmBinding?.id ?? "missing",
        role: "primary",
        closedAt: null,
      },
    ]);
    await sendOutbox();
    // The task's report in the DM thread, and nothing the model wrote.
    expect(dmPosts("100.000100").map((post) => post.text)).toEqual([
      `${QUEUED}\n\nAI agent · Werft · ${QUEUED}`,
    ]);
    expect(
      slack.messages.filter((posted) => posted.text.includes("MODEL-TEXT")),
    ).toEqual([]);
    expect(ephemerals()).toEqual([]);
  });

  test("the DM's task is the person's alone: another member does not see it", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    await spawnDecided();
    await endings();
    const [session] = await sessionsOf(fixture);
    if (session === undefined) throw new Error("no task opened");
    expect(await visibleTo(fixture.ownerId)).toContain(session.id);
    const memberId = randomUUID();
    await db.insert(users).values({
      id: memberId,
      email: `${memberId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "member",
    });
    await db.insert(memberships).values({
      workspaceId: fixture.workspaceId,
      userId: memberId,
      role: "member",
    });
    expect(await visibleTo(memberId)).not.toContain(session.id);
  });

  test.each(["unlinked", "stale_link"] as const)(
    "a DM's task.spawn refused as %s: the account link notice to the person alone, nothing opened",
    async (why) => {
      const fixture = await agentInSlack("main", { rollout: "on" });
      await deliver(fixture, dmMessage("100.000100"));
      await drain(handler().handle);
      const turn = await spawnDecided();
      if (why === "unlinked") {
        await db.delete(linkedAccounts);
      } else {
        await db
          .update(linkedAccounts)
          .set({ revision: sql`${linkedAccounts.revision} + 1` });
      }
      expect(await endings()).toMatchObject({ spawned: 0 });
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(await links()).toEqual([]);
      expect(await taskOfTurn(turn.turn_id)).toMatchObject({
        effect: "refused",
        nonce: null,
      });
      // Queued as the receive path queues it, not sent at once.
      expect(ephemerals()).toEqual([]);
      // A turn led to it: an emergency stop of the agent ends it.
      const [queued] = await db
        .select({ body: schema.slackOutbox.body })
        .from(schema.slackOutbox)
        .where(eq(schema.slackOutbox.kind, "notice"));
      expect(queued?.body).not.toHaveProperty("under_stop");
      await sendOutbox();
      expect(ephemerals()).toMatchObject([
        { channelId: DM_CHANNEL, userId: PERSON, threadTs: "100.000100" },
      ]);
      expect(ephemerals()[0]?.text).toContain(SLACK_NOTICE_MESSAGES.en.connect);
      expect(threadPosts()).toEqual([]);
    },
  );

  test("a DM thread the receive path told to link the account already is not told again", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    await spawnDecided();
    await db.delete(linkedAccounts);
    const [installation] = await db.select().from(slackInstallations);
    if (installation === undefined) throw new Error("no installation");
    // The receive path's notice, as a DM from an unlinked person makes it.
    await createOutboxSlackNoticeSink(
      schema.createPostgresSlackOutboxStore(db),
    ).record({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      installationId: installation.id,
      slackAppId: fixture.slackAppId,
      teamId: TEAM,
      channelId: DM_CHANNEL,
      threadTs: "100.000100",
      slackUserId: PERSON,
      reason: "unlinked",
      notice: { message: "connect", link_url: "https://console.invalid" },
      onceKey: `${installation.id}:${formatSurfaceRef(DM_CHANNEL, "100.000100")}:${PERSON}`,
    });
    expect(await endings()).toMatchObject({ spawned: 0 });
    await sendOutbox();
    // One account link notice in all, and no line in the thread.
    expect(ephemerals()).toHaveLength(1);
    expect(threadPosts()).toEqual([]);
  });

  test("a DM's drafted repository name opens the task on that repository's id", async () => {
    const fixture = await agentInSlack("main", {
      rollout: "on",
      repositoryId: "notes-repo",
    });
    // A name is read against the agent's own list, so it has one.
    await db.insert(schema.agentGitHubSettings).values({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      repositories: ["notes-repo"],
      features: GITHUB_FEATURES_NONE,
      actionsAllow: [],
    });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    await spawnDecided({ repository: "acme/notes" });
    expect(await endings()).toMatchObject({ ended: 1, spawned: 1 });
    expect(await sessionsOf(fixture)).toMatchObject([
      { repositoryId: "notes-repo" },
    ]);
  });

  test("a DM's other refusal is a line in the DM itself, no ephemeral", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    const turn = await spawnDecided({ repository: "another-agents-repo" });
    await endings();
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await taskOfTurn(turn.turn_id)).toMatchObject({
      effect: "refused",
    });
    await sendOutbox();
    expect(dmPosts(null).map((post) => post.text)).toEqual([
      SLACK_NOTICE_MESSAGES.en.taskRepository,
    ]);
    expect(ephemerals()).toEqual([]);
  });

  test("a DM thread told another notice first is not told to link the account: one notice per thread and person", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    await spawnDecided();
    await db.delete(linkedAccounts);
    const [installation] = await db.select().from(slackInstallations);
    if (installation === undefined) throw new Error("no installation");
    await createOutboxSlackNoticeSink(
      schema.createPostgresSlackOutboxStore(db),
    ).record({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      installationId: installation.id,
      slackAppId: fixture.slackAppId,
      teamId: TEAM,
      channelId: DM_CHANNEL,
      threadTs: "100.000100",
      slackUserId: PERSON,
      reason: "guest_disabled",
      notice: { message: "guestDisabled" },
      onceKey: `${installation.id}:${formatSurfaceRef(DM_CHANNEL, "100.000100")}:${PERSON}`,
    });
    expect(await endings()).toMatchObject({ spawned: 0 });
    await sendOutbox();
    expect(ephemerals().map((posted) => posted.text)).toEqual([
      SLACK_NOTICE_MESSAGES.en.guestDisabled,
    ]);
    expect(threadPosts()).toEqual([]);
  });

  test("after a Slack relink a DM's task is not the new DM's: not listed there, and a route to it is not handed", async () => {
    const fixture = await agentInSlack("main", { rollout: "on" });
    await deliver(fixture, dmMessage("100.000100"));
    await drain(handler().handle);
    await spawnDecided();
    expect(await endings()).toMatchObject({ spawned: 1 });
    const [task] = await sessionsOf(fixture);
    if (task === undefined) throw new Error("no task opened");
    // The person links another Slack account; its DM is another channel.
    await db.update(linkedAccounts).set({ externalUserId: "U0RELINKED" });
    await deliver(fixture, {
      ...dmMessage("100.000200"),
      channel: "D0RELINKED",
      user: "U0RELINKED",
      text: "carry on with the report",
    });
    await drain(handler().handle);
    const turn = await leased();
    const store = createPostgresConversationReadToolStore(db);
    const admitted = await store.admit({
      turnId: turn.turn_id,
      leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
      runtimeId: RUNTIME,
      tool: "find_work",
      now: new Date(),
    });
    if (admitted.outcome !== "admitted") throw new Error(admitted.outcome);
    expect(String(admitted.turn.conversationId)).toBe(
      task.parentConversationId ?? "missing",
    );
    expect(admitted.turn.place).toMatchObject({
      kind: "dm",
      channel: { channelId: "D0RELINKED" },
    });
    const listed = async (channelId: string) =>
      (
        await store.openTasks({
          turn:
            admitted.turn.place.kind !== "dm"
              ? admitted.turn
              : {
                  ...admitted.turn,
                  place: {
                    ...admitted.turn.place,
                    channel: { teamId: TEAM, channelId },
                  },
                },
          viewer: {
            userId: fixture.ownerId,
            apiKeyId: null,
            agentIds: [],
            privateChannels: [],
          },
          limit: 20,
        })
      ).map((row) => row.sessionId);
    expect(await listed("D0RELINKED")).toEqual([]);
    // The same turn in the task's own DM would list it.
    expect(await listed(DM_CHANNEL)).toEqual([task.id]);
    const decision: ConversationDecision = {
      tool: "route_to_task",
      task_id: task.id,
      reason: "that task",
    };
    await store.recordDecision({
      turnId: turn.turn_id,
      leaseId: conversationTurnLeaseIdSchema.parse(turn.lease_id),
      runtimeId: RUNTIME,
      decision,
    });
    await report(turn, {
      outcome: "completed",
      text: "MODEL-TEXT handing it over.",
      decision,
    });
    expect(await endings()).toMatchObject({ routed: 0 });
    expect(await taskOfTurn(turn.turn_id)).toMatchObject({ effect: "failed" });
    const taskInputs = await db
      .select({ message: schema.turns.message })
      .from(schema.turns)
      .where(eq(schema.turns.sessionId, task.id));
    expect(taskInputs.map((row) => row.message)).not.toContain(
      "carry on with the report",
    );
    expect(
      (await links()).filter((link) => link.sessionId === task.id),
    ).toMatchObject([{ channelId: DM_CHANNEL, threadId: "100.000100" }]);
  });
});

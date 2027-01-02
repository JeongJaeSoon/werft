import { afterAll, afterEach, beforeEach, expect } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  type createOutboxSlackNoticeSink,
  drainSlackInbox,
  type SlackAudienceCache,
  slackConversationKey,
} from "@werft-ai/chat-slack";
import { createMemorySlackNoticeSink } from "@werft-ai/chat-slack/testing/slack";
import {
  agentCardRequestSchema,
  BOT_SCOPES,
  DEFAULT_SURFACE_CEILING,
  GITHUB_CEILING_NONE,
  SESSION_SCOPE_VALUES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createDatabaseIdentityReader,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSurfaceBindingStore,
  type Database,
  linkedAccounts,
  memberships,
  registerSlackInstallation,
  sessionLinks,
  sessionShares,
  sessions,
  slackApps,
  slackInboundEvents,
  surfaceBindings,
  turns,
  users,
  verifySlackInstallation,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { emptyAdminTeam } from "@werft-ai/db/testing/empty-admin-team";
import { confirmExecutionGone } from "@werft-ai/db/testing/launches";
import { pinnedRelease } from "@werft-ai/db/testing/pinned-release";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import { createLogger } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  createWorkerGateway,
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
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { TEST_RUNTIMES } from "../../testing/catalog.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../../testing/settings.ts";
import { slackCatalog } from "../catalog.ts";
import { slackSessionHandler } from "../session-handler.ts";

export const APP_ID = "A0NOTES";

export const TEAM = "T0ACME";

export const BOT_USER = "U0BOT";

export const PERSON = "U0OWNER";

export const CHANNEL = "C0OPS";

const BOT_CREDENTIAL = "fake-bot-credential";

export const LIMITS = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};

export let slack: ReturnType<typeof startFakeSlackApi>;

export const OTHER_APP_ID = "A0REVIEW";

/**
 * Each test file calls this before its describes: bun shares this module
 * between the files of one process, so a fake started here would outlive a file.
 */
export function useSlack() {
  const fake = startFakeSlackApi({ teamId: TEAM });
  for (const appId of [APP_ID, OTHER_APP_ID])
    fake.apps.set(appId, {
      appId,
      clientId: "1.1",
      clientSecret: "unused",
      signingSecret: "unused",
      manifest: {},
      botTokens: [BOT_CREDENTIAL],
    });
  slack = fake;
  afterAll(() => {
    fake.stop();
  });
}

export const logger = createLogger({ level: "error" });

export const key = SecretKey.fromHex(
  randomBytes(32).toString("hex"),
  "TEST_KEY",
);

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

export let db: Database;

/** What `db` is until the next test's own database: a test's wrapped one. */
export function useConnection(connection: Database) {
  db = connection;
}

export const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];

/**
 * A session's share, and whether the transaction that made the session wrote
 * it: a row's xmin is the transaction that wrote it last.
 */
export const shareAsMade = (sessionId: string) =>
  db
    .select({
      scope: sessionShares.scope,
      sameTransaction: sql<boolean>`session_shares.xmin = sessions.xmin`,
    })
    .from(sessions)
    .innerJoin(sessionShares, eq(sessionShares.sessionId, sessions.id))
    .where(eq(sessions.id, sessionId));

export function useDatabase(engine: string) {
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

export type Fixture = Awaited<ReturnType<typeof agentInSlack>>;

export async function agentInSlack(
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
    // An agent whose first day is over.
    await db
      .update(agents)
      .set({
        conversationRollout: options.rollout,
        conversationShadowAwaitsInvite: false,
      })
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

export let eventCounter = 0;

export async function deliver(
  fixture: Fixture,
  event: Record<string, unknown>,
  options: {
    teamId?: string;
    thread?: boolean;
    eventId?: string;
    // As intake reads a stop word; left out, as an older image wrote it.
    stopWord?: true;
    // The events request's traceparent; left out, as an older image wrote it.
    traceContext?: string;
  } = {},
  inbox: SurfaceInboundEventStore = createPostgresSlackInboundEventStore(db),
) {
  eventCounter += 1;
  const eventId = options.eventId ?? `Ev${eventCounter}`;
  return inbox.record({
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
    ...(options.stopWord ? { stopWord: true } : {}),
    ...(options.traceContext === undefined
      ? {}
      : { traceContext: options.traceContext }),
  });
}

/** A join/leave event_ts that many seconds after now, so after any approval. */
export const lifecycleTs = (seconds: number) =>
  `${Math.floor(Date.now() / 1000) + seconds}.000100`;

export const mention = (ts: string, extra: Record<string, unknown> = {}) => ({
  type: "app_mention",
  channel: CHANNEL,
  user: PERSON,
  ts,
  text: `<@${BOT_USER}> summarize the thread`,
  ...extra,
});

export const message = (ts: string, extra: Record<string, unknown> = {}) => ({
  type: "message",
  channel: CHANNEL,
  channel_type: "channel",
  user: PERSON,
  ts,
  text: "and the next step",
  ...extra,
});

/** A new worker takes the session's next turn, ends it as `status` with
 * nothing saved, and goes away. */
export async function runTurn(
  sessionId: string,
  status: "completed" | "failed",
) {
  const gateway = createWorkerGateway({
    work: schema.createPostgresWorkerUnitOfWork(db),
    catalog: await settingsCatalog(db),
    checkpoints: { verify: async () => ({ status: "verified" }) },
    options: {
      sessionBudget: { costUsd: 1_000, tokens: null },
      leaseTtlMs: 60_000,
      sleep: async () => {},
    },
  });
  const { worker } = await claimLaunch(db, gateway, sessionId);
  const next = await gateway.nextInput(worker.principal, worker.scope);
  const turnId = next.input?.turn_id;
  if (turnId === undefined) throw new Error("no input delivered");
  await gateway.finalize(worker.principal, {
    ...worker.scope,
    turn_id: turnId,
    finalize_key: `${worker.scope.attempt_id}:${turnId}`,
    final_source_sequence: 0,
    terminal: { status, reason: null, result: null, usage: null },
    checkpoint: null,
  });
  await confirmExecutionGone(db, worker.executionId);
}

export const admissionOfSession = async (sessionId: string | undefined) =>
  (
    await db
      .select({ admission: sessions.admissionState })
      .from(sessions)
      .where(eq(sessions.id, sessionId ?? ""))
  )[0]?.admission;

export function handler(
  inbox?: Partial<Pick<SurfaceInboundEventStore, "renew" | "followers">>,
  log: typeof logger = logger,
  audienceCache?: SlackAudienceCache,
  environment: Record<string, string> = LIMITS,
  taskReplyWaitMs?: number,
  sink?: ReturnType<typeof createOutboxSlackNoticeSink>,
  interrupts?: Parameters<typeof slackSessionHandler>[0]["interrupts"],
  send?: typeof fetch,
  closeLinks?: boolean,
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
    ...(closeLinks === undefined ? {} : { closeLinks }),
    ...(interrupts === undefined ? {} : { interrupts }),
    ...(send === undefined ? {} : { fetch: send }),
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

export async function drain(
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

export async function claimAll(
  leaseMs: number,
): Promise<SurfaceInboundClaim[]> {
  return createPostgresSlackInboundEventStore(db).claim({
    limit: 10,
    leaseMs,
    maxAttempts: 5,
  });
}

/**
 * Leases every received row at once, channel lines aside. The claim hands a
 * channel one row at a time, but a row whose lease ran out mid-effect can
 * still be running when the next one of its channel is taken; this is the
 * handler meeting that.
 */
export async function claimSideBySide(
  leaseMs: number,
): Promise<SurfaceInboundClaim[]> {
  const t = schema.slackInboundEvents;
  const rows = await db
    .update(t)
    .set({
      claimToken: sql`gen_random_uuid()`,
      leaseExpiresAt: sql`now() + make_interval(secs => ${leaseMs / 1000})`,
      attempts: sql`${t.attempts} + 1`,
    })
    .where(eq(t.status, "received"))
    .returning();
  const installs = await db.select().from(schema.slackInstallations);
  return rows
    .sort(
      (a, b) => (a.eventTime?.getTime() ?? 0) - (b.eventTime?.getTime() ?? 0),
    )
    .map((row) => ({
      id: row.id,
      claimToken: row.claimToken as string,
      attempts: row.attempts,
      workspaceId: row.workspaceId,
      agentId: row.agentId,
      slackAppId: row.slackAppId,
      teamId: row.teamId,
      appId: row.appId,
      eventId: row.eventId,
      eventType: row.eventType,
      eventSubtype: row.eventSubtype,
      eventTime: row.eventTime,
      conversationKey: row.conversationKey,
      payload: row.payload as Record<string, unknown>,
      installationStatus:
        installs.find(
          (install) =>
            install.appId === row.appId && install.teamId === row.teamId,
        )?.status ?? null,
      traceContext: row.traceContext,
    }));
}

export const sessionsOf = (fixture: Fixture) =>
  db
    .select()
    .from(sessions)
    .where(eq(sessions.workspaceId, fixture.workspaceId))
    .orderBy(asc(sessions.createdAt));

/** Narrows who may use the agent to its managing team and owners. */
export async function usedByItsTeam({ agentId, workspaceId }: Fixture) {
  await db
    .insert(schema.agentUsage)
    .values({ agentId, workspaceId, scope: "private" })
    .onConflictDoUpdate({
      target: schema.agentUsage.agentId,
      set: { scope: "private" },
    });
}

/**
 * Leaves the agent with no manager row at all, the way deleting its last additional
 * team does, and marks it ownerless `days` ago as the reconciler would have.
 */
export async function adminless(fixture: Fixture, days: number) {
  const teamId = await emptyAdminTeam(db, fixture.workspaceId, fixture.agentId);
  await db
    .delete(schema.agentAdmins)
    .where(eq(schema.agentAdmins.agentId, fixture.agentId));
  // The last manager row goes only with its team archived in the same write.
  await db.transaction(async (tx) => {
    await tx
      .update(schema.memberTeams)
      .set({ archivedAt: sql`now()` })
      .where(eq(schema.memberTeams.id, teamId));
    await tx
      .delete(schema.agentAdminTeams)
      .where(eq(schema.agentAdminTeams.teamId, teamId));
  });
  await db
    .update(agents)
    .set({ ownerlessSince: sql`now() - make_interval(days => ${days})` })
    .where(eq(agents.id, fixture.agentId));
  const left = [
    ...(await db
      .select({ id: schema.agentAdmins.agentId })
      .from(schema.agentAdmins)
      .where(eq(schema.agentAdmins.agentId, fixture.agentId))),
    ...(await db
      .select({ id: schema.agentAdminTeams.agentId })
      .from(schema.agentAdminTeams)
      .where(eq(schema.agentAdminTeams.agentId, fixture.agentId))),
  ];
  expect(left).toEqual([]);
}

export const turnsOf = (sessionId: string | undefined) =>
  db
    .select({
      sequence: turns.sequence,
      message: turns.message,
      actorId: turns.actorId,
    })
    .from(turns)
    .where(eq(turns.sessionId, sessionId ?? ""))
    .orderBy(asc(turns.sequence));

export const links = () => db.select().from(sessionLinks);

/** Renews the lease the handler holds for its effects to 50 ms only. */
export const shortLease: Pick<SurfaceInboundEventStore, "renew"> = {
  renew: (fence) => createPostgresSlackInboundEventStore(db).renew(fence, 50),
};

export const inputsOf = (fixture: Fixture) =>
  db
    .select({
      topicId: schema.conversationInputs.topicId,
      seq: schema.conversationInputs.seq,
      channelId: schema.conversationInputs.slackChannelId,
      ts: schema.conversationInputs.slackTs,
      requesterKind: schema.conversationInputs.requesterKind,
      requesterId: schema.conversationInputs.requesterId,
      turnId: schema.conversationInputs.turnId,
    })
    .from(schema.conversationInputs)
    .where(eq(schema.conversationInputs.agentId, fixture.agentId))
    .orderBy(
      asc(schema.conversationInputs.topicId),
      asc(schema.conversationInputs.seq),
    );

export const turnIdsOf = async (sessionId: string | undefined) =>
  (
    await db
      .select({ id: turns.id })
      .from(turns)
      .where(eq(turns.sessionId, sessionId ?? ""))
      .orderBy(asc(turns.sequence))
  ).map((turn) => turn.id);

export const inboxDrops = () =>
  db
    .select({
      status: slackInboundEvents.status,
      dropReason: slackInboundEvents.dropReason,
    })
    .from(slackInboundEvents)
    .orderBy(asc(slackInboundEvents.receivedAt));

export const inboxStatuses = async () =>
  (
    await db
      .select({ status: slackInboundEvents.status })
      .from(slackInboundEvents)
      .orderBy(asc(slackInboundEvents.receivedAt))
  ).map((row) => row.status);

export const REVIEW_BOT = "U0REVIEW";

/** A post of another app's bot: Slack names its bot user and its bot id. */
export const botMention = (ts: string, extra: Record<string, unknown> = {}) =>
  mention(ts, {
    user: REVIEW_BOT,
    bot_id: "B0REVIEW",
    text: `<@${BOT_USER}> review this`,
    ...extra,
  });

export async function allowBots(fixture: Fixture, ids: string[]) {
  await db
    .update(agents)
    .set({ slackAllowedBotUserIds: ids })
    .where(eq(agents.id, fixture.agentId));
}

/** The session's first turn was handed the folder of someone in no thread. */
export async function handFolderOfAnother(fixture: Fixture, sessionId: string) {
  const userId = randomUUID();
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    displayName: "another",
  });
  const id = randomUUID();
  await db.insert(schema.memoryFolders).values({
    id,
    workspaceId: fixture.workspaceId,
    agentId: fixture.agentId,
    kind: "person",
    key: `person:${userId}`,
    userId,
  });
  await db
    .update(turns)
    .set({ memoryFolderIds: [id] })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
}

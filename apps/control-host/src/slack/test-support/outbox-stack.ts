import { afterAll, afterEach, beforeEach } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  createRowDelivery,
  createSlackBotApi,
  drainSlackInbox,
  drainSlackOutbox,
  settleUnsureAnswers,
  slackBotToken,
  slackConversationKey,
} from "@werft-ai/chat-slack";
import {
  type AGENT_CARD_LANGUAGE_VALUES,
  agentCardRequestSchema,
  BOT_SCOPES,
  DEFAULT_SURFACE_CEILING,
  SESSION_SCOPE_VALUES,
  slackWerftWord,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  createDatabaseIdentityReader,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresSecretStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  createPostgresUnsureAnswerStore,
  type Database,
  events,
  linkedAccounts,
  memberships,
  registerSlackInstallation,
  sessionLinks,
  sessions,
  slackApps,
  slackOutbox,
  turns,
  users,
  verifySlackInstallation,
  workspaces,
} from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { createLogger, type LogRecord } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  SecretKey,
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
import { slackCatalog } from "../catalog.ts";
import { slackSessionHandler } from "../session-handler.ts";

const CONNECTIONS = `connections:
  main:
    kind: anthropic
    endpoint: https://api.anthropic.invalid
    models: [claude-sonnet-5]
    auth:
      kind: api_key
      stored: true
`;
const APP_ID = "A0OUTBOX";
const TEAM = "T0ACME";
const BOT_USER = "U0BOT";
const PERSON = "U0OWNER";
const STRANGER = "U0STRANGER";
const CHANNEL = "C0OPS";
const THREAD = "100.000100";
/** What a transaction adds around its statements; EXPLAIN takes none of it. */
const TRANSACTION = /^(begin|commit|SET LOCAL)\b/i;
const CONSOLE = "https://console.example";
// Made here, at runtime: the fake only checks it is the one it handed out.
const BOT_CREDENTIAL = `bot-${randomBytes(12).toString("hex")}`;
const ENVIRONMENT = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
  CONSOLE_ORIGIN: CONSOLE,
};

/** `testing/` helpers, which only a test file may import. */
interface StackHelpers {
  settleSession(db: Database, sessionId: string): Promise<unknown>;
  seedSettings(db: Database, document: unknown): Promise<unknown>;
  settingsDocument(...sections: readonly string[]): unknown;
  settingsCatalog(
    db: Database,
  ): Promise<Parameters<typeof createAgentService>[0]["catalog"]>;
  TEST_RUNTIMES: Parameters<typeof createAgentService>[0]["runtimes"];
  copyFirstTurn(
    db: Database,
    sessionId: string,
    sequence: number,
  ): Promise<void>;
}
let copyFirstTurn: StackHelpers["copyFirstTurn"];
let settleSession: StackHelpers["settleSession"];
let seedSettings: StackHelpers["seedSettings"];
let settingsDocument: StackHelpers["settingsDocument"];
let settingsCatalog: StackHelpers["settingsCatalog"];
let TEST_RUNTIMES: StackHelpers["TEST_RUNTIMES"];

let slack: ReturnType<typeof startFakeSlackApi>;
/**
 * Each test file calls this before its describes: bun shares this module
 * between the files of one worker, so a fake started here would outlive a file.
 */
function useSlack(helpers: StackHelpers) {
  ({
    settleSession,
    seedSettings,
    settingsDocument,
    settingsCatalog,
    TEST_RUNTIMES,
    copyFirstTurn,
  } = helpers);
  const fake = startFakeSlackApi({ teamId: TEAM });
  fake.apps.set(APP_ID, {
    appId: APP_ID,
    clientId: "1.1",
    clientSecret: randomBytes(8).toString("hex"),
    signingSecret: randomBytes(8).toString("hex"),
    manifest: {},
    botTokens: [BOT_CREDENTIAL],
  });
  slack = fake;
  afterAll(() => {
    fake.stop();
  });
}
const logged: LogRecord[] = [];
const logger = createLogger({
  level: "debug",
  sinks: [{ write: (record) => void logged.push(record) }],
});
const key = SecretKey.fromHex(randomBytes(32).toString("hex"), "TEST_KEY");

let db: Database;

/** The catalog a pass reads before its first event (main). */
async function refreshedSlackCatalog() {
  const catalog = slackCatalog(db, ENVIRONMENT);
  await catalog.refresh();
  return catalog;
}

/** The first words of a progress message with no note of the agent's. */
const werftWord = (
  word: Parameters<typeof slackWerftWord>[1],
  locale: UserLocale = "ko",
) => slackWerftWord(locale, word).split(" · ")[0] as string;

const ENGINES = testDatabaseUrl() ? ["PostgreSQL"] : ["PGlite"];

function useDatabase(engine: string) {
  let close = async () => {};
  beforeEach(async () => {
    if (engine === "PGlite") {
      const client = await migratedPGlite();
      const pglite = drizzle(client, { schema });
      db = pglite as unknown as Database;
      close = () => client.close();
    } else {
      const database = await createTempDatabase({ prefix: "slack_outbox" });
      const pool = new Pool({ connectionString: database.url, max: 8 });
      db = drizzlePostgres(pool, { schema });
      close = async () => {
        await pool.end();
        await database.drop();
      };
    }
    await seedSettings(db, settingsDocument(CONNECTIONS));
    slack.statuses.length = 0;
    slack.messages.length = 0;
    slack.failures.clear();
    slack.missingTs.clear();
    slack.refusedBlockTypes.clear();
    slack.users.clear();
    logged.length = 0;
  }, 60_000);
  afterEach(() => close());
}

type Fixture = Awaited<ReturnType<typeof agentInSlack>>;

async function agentInSlack({
  language,
}: {
  language?: (typeof AGENT_CARD_LANGUAGE_VALUES)[number];
} = {}) {
  const workspaceId = randomUUID();
  await db.insert(workspaces).values({
    id: workspaceId,
    slug: `ws-${workspaceId.slice(0, 8)}`,
    name: "ws",
  });
  const ownerId = randomUUID();
  await db.insert(users).values({
    id: ownerId,
    email: `${ownerId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "owner",
    // Saved on purpose: a person with none reads English (see the test below).
    locale: "ko",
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
    catalog: await settingsCatalog(db),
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
      ...(language === undefined ? {} : { language }),
    }),
  });
  const agentId = created.agent.id;
  const { settings: release } = await agentsService.createRelease(
    owner,
    agentId,
    {
      version_id: created.versions[0]?.id ?? "",
      connection_id: "main",
    },
  );
  await agentsService.activateAgent(owner, agentId, {
    settings_id: release.id,
    expected_revision: -1,
  });
  const slackAppId = randomUUID();
  await db.insert(slackApps).values({
    id: slackAppId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId: APP_ID,
    clientId: "1.1",
    redirectUrl: `${CONSOLE}/cb`,
  });
  await createPostgresSlackAppStore(db, key).storeBotToken({
    actor: null,
    workspaceId,
    slackAppId,
    scopes: [...BOT_SCOPES],
    botToken: BOT_CREDENTIAL,
  });
  await registerSlackInstallation(db, {
    appId: APP_ID,
    teamId: TEAM,
    workspaceId,
  });
  await verifySlackInstallation(db, {
    appId: APP_ID,
    teamId: TEAM,
    botUserId: BOT_USER,
  });
  const linked = await createPostgresAgentIdentityStore(db).link({
    principal: owner,
    workspaceId,
    agentId,
    key: { appId: APP_ID, teamId: TEAM },
    credentialRef: "slack_bot_token",
  });
  if (linked.outcome !== "linked") throw new Error(linked.outcome);
  const bound = await createPostgresSurfaceBindingStore(db).set({
    principal: owner,
    workspaceId,
    agentId,
    channelId: CHANNEL,
    channelKind: "public_channel",
    mode: "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
  if (bound.outcome !== "set") throw new Error(bound.outcome);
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
    agentId,
    slackAppId,
    owner,
    bindingId: bound.binding.id,
  };
}

let eventCounter = 0;
const takeEventNumber = () => eventCounter++;

async function mention(
  fixture: Fixture,
  ts: string,
  user = PERSON,
  extra: Record<string, unknown> = {},
) {
  eventCounter += 1;
  const eventId = `EvOut${eventCounter}`;
  const event = {
    type: "app_mention",
    channel: CHANNEL,
    user,
    ts,
    ...(ts === THREAD ? {} : { thread_ts: THREAD }),
    text: `<@${BOT_USER}> summarize the thread`,
    ...extra,
  };
  await createPostgresSlackInboundEventStore(db).record({
    workspaceId: fixture.workspaceId,
    agentId: fixture.agentId,
    slackAppId: fixture.slackAppId,
    teamId: TEAM,
    appId: APP_ID,
    eventId,
    eventType: String(event.type),
    eventSubtype: null,
    eventTime: new Date(Date.now() + eventCounter),
    status: "received",
    payload: { type: "event_callback", event_id: eventId, event },
    conversationKey: slackConversationKey(fixture.slackAppId, event),
  });
  await drainSlackInbox({
    inbox: createPostgresSlackInboundEventStore(db),
    handler: slackSessionHandler({
      catalog: await refreshedSlackCatalog(),
      db,
      pool: {
        connect: () => {
          throw new Error("no session control is asked of this role");
        },
      },
      environment: ENVIRONMENT,
      logger,
      secretKey: key,
      leaseMs: 30_000,
      notices: createOutboxSlackNoticeSink(createPostgresSlackOutboxStore(db)),
      slackApiUrl: slack.url,
    }),
    logger,
    concurrency: 4,
    leaseMs: 30_000,
    deadline: Date.now() + 10_000,
  });
}

async function sessionOf(fixture: Fixture) {
  const [session] = await db
    .select({ id: sessions.id })
    .from(sessions)
    .where(eq(sessions.workspaceId, fixture.workspaceId));
  if (!session) throw new Error("no session");
  return session.id;
}

const text = (value: string) => ({ text: value });
const toolUse = { tool_call: { id: "tu1", name: "Read", input: {} } };

/**
 * Ends turn `sequence` as the worker would, with these assistant events: one
 * stored event per block, with its engine-neutral fields.
 */
async function endTurn(
  sessionId: string,
  sequence: number,
  status: "completed" | "failed",
  said: Record<string, unknown>[][] = [],
) {
  const attemptId = `att-${randomUUID()}`;
  const [turn] = await db
    .update(turns)
    .set({ status, attemptId, endedAt: new Date() })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)))
    .returning({ id: turns.id });
  if (!turn) throw new Error("no turn");
  let sourceSequence = 0;
  for (const block of said.flat()) {
    sourceSequence += 1;
    await db.insert(events).values({
      sessionId,
      turnId: turn.id,
      attemptId,
      sourceSequence,
      type: "assistant",
      payload: { type: "assistant", parent_tool_use_id: null, ...block },
    });
  }
  await settleSession(db, sessionId);
}

function outboxPass(
  overrides: Partial<Parameters<typeof drainSlackOutbox>[0]> = {},
) {
  const secrets = createPostgresSecretStore(db, key);
  const slackApi = createSlackBotApi({ apiUrl: slack.url });
  const botToken = (workspaceId: string, slackAppId: string) =>
    slackBotToken(secrets, workspaceId, slackAppId);
  return drainSlackOutbox({
    outbox: createPostgresSlackOutboxStore(db),
    slack: slackApi,
    botToken,
    sharingOf: async () => "internal",
    logger,
    consoleOrigin: CONSOLE,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 10_000,
    ...overrides,
    // A test that swaps the Slack client or the token swaps it for the send too.
    delivery: createRowDelivery({
      slack: overrides.slack ?? slackApi,
      botToken: overrides.botToken ?? botToken,
      consoleOrigin: CONSOLE,
    }),
  });
}

/**
 * Slack is asked whether it holds the answers it never confirmed, `thread`
 * being what it has in theirs beside its first post and what was posted.
 */
async function answersLookedUp(
  thread: { ts: string; botId: string; text: string }[] = [],
) {
  slack.threads.set(`${CHANNEL}/${THREAD}`, [
    { ts: THREAD, user: PERSON, text: "a mention" },
    ...thread,
  ]);
  await db
    .update(slackOutbox)
    .set({ nextAttemptAt: sql`now()` })
    .where(eq(slackOutbox.status, "uncertain"));
  const secrets = createPostgresSecretStore(db, key);
  await settleUnsureAnswers({
    store: createPostgresUnsureAnswerStore(db),
    slack: {
      ...createSlackBotApi({ apiUrl: slack.url }),
      botUserOf: async (_token, botId) =>
        botId === someBotsPost().botId ? null : BOT_USER,
    },
    botToken: (workspaceId, slackAppId) =>
      slackBotToken(secrets, workspaceId, slackAppId),
    logger,
    limit: 10,
  });
}

/** A post of a bot Slack names no user of, which may be the answer. */
const someBotsPost = () => ({
  ts: `${Math.floor(Date.now() / 1000)}.900000`,
  botId: "B0SOME",
  text: "something else",
});

// A copy of the session's first turn as turn `sequence`, still running.
async function addTurn(sessionId: string, sequence: number) {
  await copyFirstTurn(db, sessionId, sequence);
}

async function answeredThrough() {
  const [link] = await db
    .select({ answeredThrough: sessionLinks.answeredThrough })
    .from(sessionLinks);
  return link?.answeredThrough;
}

// Turn `sequence`, queued as asked from the web or the API: by the person
// who asked turn 1, or by no one.
async function askFrom(
  sessionId: string,
  sequence: number,
  channel: "web" | "api",
  message: string,
  byPerson: boolean,
) {
  await addTurn(sessionId, sequence);
  const [first] = await db
    .select({ actorId: turns.actorId })
    .from(turns)
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  await db
    .update(turns)
    .set({
      channel,
      message,
      status: "queued",
      actorId: byPerson ? (first?.actorId ?? null) : null,
    })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, sequence)));
  await settleSession(db, sessionId);
}

const rows = () => db.select().from(slackOutbox).orderBy(asc(slackOutbox.seq));

const posted = () =>
  slack.messages.filter((message) => message.method === "chat.postMessage");

/** The session's first turn, waiting `seconds` for a worker by now. */
async function waitedToStart(sessionId: string, seconds: number) {
  const since = sql`now() - make_interval(secs => ${seconds})`;
  // A link hears only of turns asked since it was made: it is dated first.
  await db
    .update(sessionLinks)
    .set({ createdAt: since })
    .where(eq(sessionLinks.sessionId, sessionId));
  await db
    .update(turns)
    .set({ createdAt: since })
    .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 1)));
  await db.execute(
    sql`UPDATE unassigned_sessions SET signaled_at = ${since} WHERE session_id = ${sessionId}`,
  );
}

type PlanNode = {
  "Node Type": string;
  "Relation Name"?: string;
  Alias?: string;
  "Index Cond"?: string;
  "Recheck Cond"?: string;
  Plans?: PlanNode[];
};

const reads = (node: PlanNode, relation: string): boolean =>
  node["Relation Name"] === relation ||
  (node.Plans ?? []).some((child) => reads(child, relation));

// The pass's own turns scan (alias `turns`; subplans use ot/st) either
// fetches by id, or is the inner side of a nested loop whose outer side has
// already read session_links and is bounded to that row's session by its
// index: probed once per live link, never per session or whole.
function turnsReadPerLink(plan: PlanNode, linkedOuter = false): boolean {
  if (plan["Relation Name"] === "turns" && plan.Alias === "turns") {
    // A bitmap scan by the same ids keeps its condition as the recheck.
    const cond = plan["Index Cond"] ?? plan["Recheck Cond"] ?? "";
    return (
      /\bid = ANY \(/.test(cond) ||
      (linkedOuter && /\bsession_id = /.test(cond))
    );
  }
  const children = plan.Plans ?? [];
  if (children.length === 0) return true;
  return children.every((child, index) =>
    turnsReadPerLink(
      child,
      linkedOuter ||
        (plan["Node Type"] === "Nested Loop" &&
          index > 0 &&
          reads(children[0] as PlanNode, "session_links")),
    ),
  );
}

export {
  addTurn,
  agentInSlack,
  answeredThrough,
  answersLookedUp,
  APP_ID,
  askFrom,
  BOT_CREDENTIAL,
  BOT_USER,
  CHANNEL,
  CONSOLE,
  db,
  endTurn,
  ENGINES,
  ENVIRONMENT,
  type Fixture,
  key,
  logged,
  logger,
  mention,
  outboxPass,
  PERSON,
  type PlanNode,
  posted,
  reads,
  refreshedSlackCatalog,
  rows,
  sessionOf,
  slack,
  someBotsPost,
  STRANGER,
  takeEventNumber,
  TEAM,
  text,
  THREAD,
  toolUse,
  TRANSACTION,
  turnsReadPerLink,
  useDatabase,
  useSlack,
  waitedToStart,
  werftWord,
};

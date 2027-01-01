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
  createRowDelivery,
  createSlackBotApi,
  drainSlackInbox,
  drainSlackOutbox,
  slackBotToken,
  slackConversationKey,
} from "@werft-ai/chat-slack";
import { createMemorySlackNoticeSink } from "@werft-ai/chat-slack/testing/slack";
import {
  agentCardRequestSchema,
  BOT_SCOPES,
  type ConversationId,
  type ConversationTopicId,
  DEFAULT_SURFACE_CEILING,
  DEFAULT_USER_LOCALE,
  formatSurfaceRef,
  GITHUB_FEATURES_NONE,
  type RoutineLocalTime,
  type RoutineSkipReason,
  type RoutineTimeZone,
  routineNoticeText,
  SESSION_SCOPE_VALUES,
  SLACK_NOTICE_MESSAGES,
  type TaskProposalId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createDatabaseIdentityReader,
  createPostgresAgentBudgetStore,
  createPostgresAgentIdentityStore,
  createPostgresAgentStore,
  createPostgresChannelMemberStore,
  createPostgresConversationStore,
  createPostgresConversationTurnQueue,
  createPostgresLinkedAccountStore,
  createPostgresRoutineRunTurns,
  createPostgresRoutineStore,
  createPostgresSecretStore,
  createPostgresSessionLinkStore,
  createPostgresSlackAppStore,
  createPostgresSlackInboundEventStore,
  createPostgresSlackOutboxStore,
  createPostgresSurfaceBindingStore,
  type Database,
  linkedAccounts,
  memberships,
  registerSlackInstallation,
  routinePausedKey,
  routineRunNoticeKey,
  sessionLinks,
  slackApps,
  slackInstallations,
  surfaceBindings,
  users,
  verifySlackInstallation,
  workspaces,
} from "@werft-ai/db";
import * as tables from "@werft-ai/db/schema";
import { createLogger } from "@werft-ai/observability";
import {
  type Caller,
  callerFor,
  createAgentService,
  createAuthorizationPolicy,
  ROUTINE_RUN_FIRST_LINE,
  ROUTINE_TURN_TAKE_MS,
  type RoutineCreateInput,
  SecretKey,
  SessionServiceError,
} from "@werft-ai/platform";
import { startFakeSlackApi } from "@werft-ai/testkit/fakes/slack";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  createTempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { eq, sql } from "drizzle-orm";
import { drizzle as drizzlePostgres } from "drizzle-orm/node-postgres";
import { drizzle } from "drizzle-orm/pglite";
import { Pool } from "pg";
import { installedRuntimeKinds } from "../api/catalog-config.ts";
import { TEST_RUNTIMES } from "../testing/catalog.ts";
import { allowRepositories } from "../testing/releases.ts";
import {
  seedSettings,
  settingsCatalog,
  settingsDocument,
} from "../testing/settings.ts";
import { wireAuthorization } from "../wiring/authorization.ts";
import { slackOutboxSharing } from "../wiring/channel-reading.ts";
import { slackRoutinePauser } from "../wiring/slack-routine-pause.ts";
import { slackCatalog } from "./catalog.ts";
import { createChannelIntroductionWakes } from "./channel-introductions.ts";
import { slackFollowUpPlaces } from "./follow-up-wakes.ts";
import { slackRoutineRuns } from "./routine-runs.ts";
import { slackSessionHandler } from "./session-handler.ts";

// A routine's runs through the `slack` role's own step: the real stores, the
// real session service and policy, the outbox drained to a stand-in Slack.

const APP_ID = "A0NOTES";
const TEAM = "T0ACME";
const BOT_USER = "U0BOT";
/** The owner's Slack account, linked; and one linked to no one. */
const PERSON = "U0OWNER";
const STRANGER = "U0OTHER";
const CHANNEL = "C0OPS";
const BOT_CREDENTIAL = `bot-${randomUUID()}`;
const LIMITS = {
  EXECUTION_SLOT_LIMIT: "10",
  SESSION_COST_LIMIT_USD: "25",
  STORAGE_LIMIT_BYTES: "1073741824",
};

const slack = startFakeSlackApi({ teamId: TEAM });
slack.apps.set(APP_ID, {
  appId: APP_ID,
  clientId: "1.1",
  clientSecret: randomUUID(),
  signingSecret: randomUUID(),
  manifest: {},
  botTokens: [BOT_CREDENTIAL],
});
// The thread the routines here are made in: Slack has its first message, as
// a run asks before each scheduled time.
const MADE_IN = "1792700000.000900";
slack.threads.set(`${CHANNEL}/${MADE_IN}`, [
  { ts: MADE_IN, user: PERSON, text: "every morning, here" },
]);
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
      db = drizzle(client, { schema: tables }) as unknown as Database;
      close = () => client.close();
    } else {
      const database = await createTempDatabase({ prefix: "routine_runs" });
      const pool = new Pool({ connectionString: database.url, max: 8 });
      db = drizzlePostgres(pool, { schema: tables });
      close = async () => {
        await pool.end();
        await database.drop();
      };
    }
    await seedSettings(db, SETTINGS);
    slack.messages.length = 0;
    slack.updates.length = 0;
    slack.conversations.length = 0;
    slack.calls.length = 0;
    slack.failures.clear();
    slack.channels.clear();
  }, 60_000);
  afterEach(() => close());
}

/**
 * An active agent with a release, its Slack app installed and bound to one
 * public channel, an owner who administers it, and a budget of its own.
 */
async function agentInSlack(
  options: {
    /** 100 by default; `spent`: a budget already used up this month. */
    budgetUsd?: number | "spent";
    /** A budget an older release kept on the managing team; none by default. */
    teamBudgetUsd?: number;
    /**
     * A private channel, approved, in place of the public one: Slack lists
     * the bot in it, and the owner unless they are said to have left.
     */
    privateChannel?: boolean | "owner left";
  } = {},
) {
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
    displayName: "Dana Owner",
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
  const teamId = randomUUID();
  await db
    .insert(schema.memberTeams)
    .values({ id: teamId, workspaceId, name: "notes" });
  await db.insert(schema.memberTeamMembers).values({
    id: randomUUID(),
    workspaceId,
    teamId,
    userId: ownerId,
    role: "manager",
  });
  const created = await agentsService.createAgent(owner, {
    slug: "notes",
    name: "Notes",
    managing_team_id: teamId,
    card: agentCardRequestSchema.parse({
      role: "r",
      instructions: "i",
      model: "claude-sonnet-5",
      capabilities: { tools: ["Read"], mcp: null, forbidden: [] },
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
    channelKind: options.privateChannel ? "private_channel" : "public_channel",
    mode: "on",
    home: false,
    ceiling: DEFAULT_SURFACE_CEILING,
  });
  if (bound.outcome !== "set") throw new Error(bound.outcome);
  if (options.privateChannel) {
    const approved = await createPostgresSurfaceBindingStore(db).approve({
      principal: owner,
      workspaceId,
      agentId,
      bindingId: bound.binding.id,
      revision: 1,
    });
    if (approved.outcome !== "resolved") throw new Error(approved.outcome);
    slack.conversations.push({
      id: CHANNEL,
      name: "ops",
      isPrivate: true,
      isArchived: false,
      members: [APP_ID],
      people: options.privateChannel === true ? [PERSON] : [],
    });
  }
  const spent = options.budgetUsd === "spent";
  const budgetUsd = spent ? 1 : Number(options.budgetUsd ?? 100);
  await setAgentBudget({ workspaceId, agentId, owner }, budgetUsd);
  if (spent) {
    await db.insert(schema.budgetAccounts).values({
      id: randomUUID() as never,
      workspaceId,
      ownerKind: "agent",
      ownerId: agentId,
      periodStart: sql<string>`date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC')::date`,
      spentCostUsd: budgetUsd,
    });
  }
  if (options.teamBudgetUsd !== undefined) {
    await db.insert(schema.budgetLimits).values({
      workspaceId,
      subject: "team",
      subjectId: teamId,
      costUsd: options.teamBudgetUsd,
    });
  }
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
    teamId,
    slackAppId,
    installationId: linked.identity.installationId,
    releaseId: release.id,
    bindingId: bound.binding.id,
  };
}

type Fixture = Awaited<ReturnType<typeof agentInSlack>>;

async function setAgentBudget(
  of: { workspaceId: string; agentId: string; owner: Caller },
  costUsd: number,
) {
  const set = await createPostgresAgentBudgetStore(db).set({
    workspaceId: of.workspaceId,
    agentId: of.agentId,
    principal: of.owner,
    receiptId: randomUUID(),
    limit: { costUsd },
  });
  if (set.outcome !== "set") throw new Error(set.outcome);
}

const INSTRUCTIONS = "List the pull requests that wait for review.";

/**
 * A daily time in UTC half a day from now. These tests set a routine's due
 * time back from the clock, to a time its schedule does not name; a scheduled
 * time between that and the pass is a second time passed, which is the server
 * down and no run. Any fixed time comes between them once a day.
 */
const halfADayAway = () =>
  new Date(Date.now() + 12 * 3_600_000)
    .toISOString()
    .slice(11, 16) as RoutineLocalTime;

const routineOf = (fixture: Fixture, more: Partial<RoutineCreateInput> = {}) =>
  createPostgresRoutineStore(db).create({
    id: randomUUID(),
    workspaceId: fixture.workspaceId,
    agentId: fixture.agentId,
    createdByUserId: fixture.ownerId,
    name: "Monday pull requests",
    instructions: INSTRUCTIONS,
    schedule: { kind: "daily", time: halfADayAway() },
    timeZone: "UTC" as RoutineTimeZone,
    installationId: fixture.installationId,
    channelId: CHANNEL,
    threadTs: null,
    runTokenMax: null,
    kind: "task",
    sources: null,
    nextRunAt: Date.now() - 1_000,
    ...more,
  });

/** One run of the role's routine step. */
async function pass() {
  const catalog = slackCatalog(db, LIMITS);
  await catalog.refresh();
  return slackRoutineRuns({
    db,
    pool: {
      connect: () => {
        throw new Error("no session control is asked of this step");
      },
    },
    environment: LIMITS,
    logger,
    secretKey: key,
    catalog,
    outbox: createPostgresSlackOutboxStore(db),
    claimMs: 60_000,
    slackApiUrl: slack.url,
  })({ limit: 10, deadline: Date.now() + 30_000 });
}

/** The role's outbox step, to the stand-in Slack. */
function sendOutbox() {
  const api = createSlackBotApi({ apiUrl: slack.url });
  const botToken = (workspaceId: string, slackAppId: string) =>
    slackBotToken(createPostgresSecretStore(db, key), workspaceId, slackAppId);
  return drainSlackOutbox({
    outbox: createPostgresSlackOutboxStore(db),
    slack: api,
    botToken,
    delivery: createRowDelivery({ slack: api, botToken, consoleOrigin: null }),
    sharingOf: slackOutboxSharing({ db, secretKey: key, slack: api }),
    logger,
    consoleOrigin: null,
    batchSize: 10,
    leaseMs: 30_000,
    deadline: Date.now() + 10_000,
  });
}

const NOTHING = { opened: 0, skipped: 0, started: 0, ended: 0, failed: 0 };

const runsOf = async (routineId: string) =>
  (await createPostgresRoutineStore(db).runs(routineId)).reverse();

const sessionsOf = (fixture: Fixture) =>
  db
    .select({ id: schema.sessions.id })
    .from(schema.sessions)
    .where(eq(schema.sessions.workspaceId, fixture.workspaceId));

/** Each session's sharing, and the conversation it was made under. */
const sharingOf = (fixture: Fixture) =>
  db
    .select({
      scope: schema.sessionShares.scope,
      under: schema.conversations.kind,
      channelId: schema.conversations.channelId,
      teamId: schema.conversations.teamId,
    })
    .from(schema.sessions)
    .leftJoin(
      schema.sessionShares,
      eq(schema.sessionShares.sessionId, schema.sessions.id),
    )
    .leftJoin(
      schema.conversations,
      eq(schema.conversations.id, schema.sessions.parentConversationId),
    )
    .where(eq(schema.sessions.workspaceId, fixture.workspaceId));

const noticesOf = (routineId: string) =>
  db
    .select({
      kind: schema.slackOutbox.kind,
      status: schema.slackOutbox.status,
      channelId: schema.slackOutbox.channelId,
      threadTs: schema.slackOutbox.threadTs,
      dedupeKey: schema.slackOutbox.dedupeKey,
    })
    .from(schema.slackOutbox)
    .where(sql`${schema.slackOutbox.body} ->> 'routine_id' = ${routineId}`);

describe.each(ENGINES)("a routine's runs (%s)", (engine) => {
  useDatabase(engine);

  test("at its time a routine posts one line at the top of its channel and opens one session under it, asked as the routine, however often the step runs", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);

    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(await pass()).toEqual(NOTHING);
    const [run] = await runsOf(routine.id);
    expect(await noticesOf(routine.id)).toEqual([
      {
        kind: "routine_notice",
        status: "pending",
        channelId: CHANNEL,
        threadTs: "",
        dedupeKey: routineRunNoticeKey(run?.id ?? ""),
      },
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);

    await sendOutbox();
    expect(slack.messages.length).toBe(1);
    const [line] = slack.messages;
    expect({ channelId: line?.channelId, threadTs: line?.threadTs }).toEqual({
      channelId: CHANNEL,
      threadTs: null,
    });
    expect(line?.text).toContain("Monday pull requests");
    expect(line?.text).toContain("Dana Owner");

    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(await pass()).toEqual(NOTHING);
    await sendOutbox();

    const made = await sessionsOf(fixture);
    expect(made.length).toBe(1);
    const sessionId = made[0]?.id ?? "";
    expect(await runsOf(routine.id)).toMatchObject([
      {
        state: "open",
        reason: null,
        noticeTs: line?.ts,
        sessionId,
        turnSequence: 1,
        sessionTokensAtStart: 0,
      },
    ]);
    expect(
      await db
        .select({
          sessionId: sessionLinks.sessionId,
          surfaceRef: sessionLinks.surfaceRef,
          threadId: sessionLinks.threadId,
          createdBy: sessionLinks.createdBy,
        })
        .from(sessionLinks)
        .where(eq(sessionLinks.workspaceId, fixture.workspaceId)),
    ).toEqual([
      {
        sessionId,
        surfaceRef: formatSurfaceRef(CHANNEL, line?.ts ?? ""),
        threadId: line?.ts ?? "",
        createdBy: null,
      },
    ]);
    expect(
      await db
        .select({
          sequence: schema.turns.sequence,
          requesterKind: schema.turns.requesterKind,
          requesterId: schema.turns.requesterId,
          queueOwner: schema.turns.queueOwner,
          queueSource: schema.turns.queueSource,
          sentByPerson: schema.turns.sentByPerson,
        })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, sessionId)),
    ).toEqual([
      {
        sequence: 1,
        requesterKind: "routine",
        requesterId: routine.id,
        queueOwner: `agent:${fixture.agentId}`,
        queueSource: `routine:${routine.id}`,
        sentByPerson: false,
      },
    ] as never);
    // One line in the channel: what else went out is in the run's thread.
    expect(
      slack.messages.filter((message) => message.threadTs === null).length,
    ).toBe(1);
    expect((await noticesOf(routine.id)).length).toBe(1);
    expect(await sharingOf(fixture)).toEqual([
      { scope: null, under: "channel", channelId: CHANNEL, teamId: TEAM },
    ]);
  });

  /** A look-around routine watching the agent's past tasks, which every agent may read. */
  const lookAroundOf = (fixture: Fixture) =>
    routineOf(fixture, {
      kind: "look_around",
      sources: [{ id: randomUUID(), kind: "past_tasks" }],
    });

  /** Each turn of the workspace's sessions, as the scheduler's queue takes it. */
  const queuedTurnsOf = (fixture: Fixture) =>
    db
      .select({
        sequence: schema.turns.sequence,
        status: schema.turns.status,
        requesterKind: schema.turns.requesterKind,
        requesterId: schema.turns.requesterId,
        queueOwner: schema.turns.queueOwner,
        queueSource: schema.turns.queueSource,
        sentByPerson: schema.turns.sentByPerson,
      })
      .from(schema.turns)
      .innerJoin(
        schema.sessions,
        eq(schema.sessions.id, schema.turns.sessionId),
      )
      .where(eq(schema.sessions.workspaceId, fixture.workspaceId));

  test("a look-around routine's run posts nothing and opens one session of its own at once, under the channel's conversation, its first turn asked as the routine and queued for the agent as any session's", async () => {
    const fixture = await agentInSlack();
    const routine = await lookAroundOf(fixture);

    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect(await pass()).toEqual(NOTHING);
    await sendOutbox();
    expect(slack.messages).toEqual([]);
    expect(await noticesOf(routine.id)).toEqual([]);

    const made = await sessionsOf(fixture);
    expect(made.length).toBe(1);
    expect(await runsOf(routine.id)).toMatchObject([
      {
        state: "open",
        reason: null,
        noticeTs: null,
        sessionId: made[0]?.id,
        turnSequence: 1,
        sessionTokensAtStart: 0,
      },
    ]);
    expect(
      await db
        .select({ id: sessionLinks.id })
        .from(sessionLinks)
        .where(eq(sessionLinks.workspaceId, fixture.workspaceId)),
    ).toEqual([]);
    expect(await queuedTurnsOf(fixture)).toMatchObject([
      {
        sequence: 1,
        requesterKind: "routine",
        requesterId: routine.id,
        queueOwner: `agent:${fixture.agentId}`,
        queueSource: `routine:${routine.id}`,
        sentByPerson: false,
      },
    ]);
    expect(await sharingOf(fixture)).toEqual([
      { scope: null, under: "channel", channelId: CHANNEL, teamId: TEAM },
    ]);
  });

  const lookAroundBlocked: [
    string,
    RoutineSkipReason,
    Parameters<typeof agentInSlack>[0],
    (fixture: Fixture) => Promise<unknown>,
  ][] = [
    [
      "an agent whose budget is used up",
      "budget_refused",
      { budgetUsd: "spent" },
      async () => {},
    ],
    [
      "an agent that is paused",
      "agent_stopped",
      {},
      (fixture) =>
        db
          .update(agents)
          .set({ status: "paused" })
          .where(eq(agents.id, fixture.agentId)),
    ],
    [
      "a channel an owner stopped in an emergency",
      "agent_stopped",
      {},
      async (fixture) => {
        const stopped = await createPostgresSurfaceBindingStore(
          db,
        ).emergencyStop({
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        });
        expect(stopped.outcome).toBe("stopped");
      },
    ],
  ];
  test.each(lookAroundBlocked)(
    "a look-around routine of %s: its time is skipped as %s, with no session, as a task routine's is",
    async (_what, reason, options, change) => {
      const fixture = await agentInSlack(options);
      const routine = await lookAroundOf(fixture);
      await change(fixture);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(
        (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
      ).toEqual([["skipped", reason]]);
      expect(await sessionsOf(fixture)).toEqual([]);
    },
  );

  const channelHeard = async (fixture: Fixture) => {
    const [binding] = await db
      .select({
        shared: surfaceBindings.externalShared,
        at: surfaceBindings.externalSharedAt,
      })
      .from(surfaceBindings)
      .where(eq(surfaceBindings.id, fixture.bindingId));
    return [binding?.shared, binding?.at != null];
  };

  test("a look-around turned on before anyone heard who shares its channel: each time Slack does not say is skipped with no session and no miss; once Slack says not shared, that is kept and the run opens", async () => {
    const fixture = await agentInSlack();
    const routine = await lookAroundOf(fixture);
    slack.failures.set("conversations.info", "fatal_error");
    for (let time = 1; time <= 4; time += 1) {
      if (time > 1) await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    }
    expect(await stateOf(fixture, routine.id)).toEqual({
      misses: 0,
      runs: Array(4).fill(["skipped", "sharing_unconfirmed"]),
    });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await channelHeard(fixture)).toEqual([false, false]);

    slack.failures.clear();
    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    expect((await sessionsOf(fixture)).length).toBe(1);
    expect(await channelHeard(fixture)).toEqual([false, true]);
  });

  test("a look-around whose channel another organization shares since it was turned on is stopped at its next time with no run, and the share is kept", async () => {
    const fixture = await agentInSlack();
    const routine = await lookAroundOf(fixture);
    // Heard as not shared, longer ago than a word of it holds.
    await db
      .update(surfaceBindings)
      .set({ externalSharedAt: new Date(Date.now() - 6 * 60_000) })
      .where(eq(surfaceBindings.id, fixture.bindingId));
    slack.channels.set(CHANNEL, { isExtShared: true });
    expect(await pass()).toEqual(NOTHING);
    expect(await runsOf(routine.id)).toEqual([]);
    expect(
      await createPostgresRoutineStore(db).find(
        fixture.workspaceId,
        routine.id,
      ),
    ).toMatchObject({ state: "paused", pausedReason: "channel_shared" });
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await channelHeard(fixture)).toEqual([true, true]);
  });

  describe("what a look-around run proposed, its channel judged again before each try to send it", () => {
    /** A run that opened in an internal channel, proposed `goals` and is over. */
    const proposed = async (...goals: string[]) => {
      const fixture = await agentInSlack();
      const routine = await lookAroundOf(fixture);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
      const [run] = await runsOf(routine.id);
      await db.insert(schema.taskProposals).values(
        goals.map((goal) => ({
          id: randomUUID() as TaskProposalId,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          draft: { goal, doneWhen: "it is done", repository: null },
          sourceKind: "look_around" as const,
          routineRunId: run?.id ?? "",
          targetKey: `test:${goal}` as never,
          state: "open" as const,
          expiresAt: new Date(Date.now() + 86_400_000),
        })),
      );
      await db
        .update(schema.turns)
        .set({ status: "completed" })
        .where(eq(schema.turns.requesterId, routine.id));
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      // What the run read is judged already: its proposals wait for nothing.
      await db.execute(
        sql`UPDATE routine_runs SET place_reads = '[]' WHERE id = ${run?.id ?? ""}::uuid`,
      );
      return {
        /** Heard as internal, longer ago than that holds: Slack is asked. */
        askAgain: () =>
          db
            .update(surfaceBindings)
            .set({
              externalShared: false,
              externalSharedAt: new Date(Date.now() - 6 * 60_000),
            })
            .where(eq(surfaceBindings.id, fixture.bindingId)),
        /** One pass of the role, a row waiting to be tried again due now. */
        send: async () => {
          await pass();
          await db.execute(
            sql`UPDATE slack_outbox SET next_attempt_at = now() WHERE status = 'pending'`,
          );
          await sendOutbox();
        },
        unposted: async () => {
          const { runs } = await createPostgresRoutineStore(db).runPage(
            routine.id,
            { viewer: { userId: null, apiKeyId: null, agentIds: [] }, size: 1 },
          );
          const said = runs[0]?.proposals;
          return [
            said?.unposted,
            said?.unposted_channel_shared,
            said?.unposted_sharing_unconfirmed,
          ];
        },
      };
    };
    // In the channel: a share also tells the agent's managers, in their DMs.
    const posted = () =>
      slack.messages
        .filter((message) => message.channelId === CHANNEL)
        .map((message) => message.threadTs);

    test("a channel still internal takes the card", async () => {
      const run = await proposed("one");
      await run.askAgain();
      await run.send();
      expect(posted()).toEqual([null]);
      expect(await run.unposted()).toEqual([0, 0, 0]);
    });

    test.each([
      ["card", ["one"]],
      ["post, nor its cards", ["one", "two"]],
    ])(
      "a channel shared since the run opened does not take its %s, nor once it is shared no more, and the run says why",
      async (_what, goals) => {
        const run = await proposed(...goals);
        await run.askAgain();
        slack.channels.set(CHANNEL, { isExtShared: true });
        await run.send();
        slack.channels.clear();
        await run.askAgain();
        await run.send();
        expect(posted()).toEqual([]);
        expect(await run.unposted()).toEqual([goals.length, goals.length, 0]);
      },
    );

    test("cards whose post went up on a word still fresh, before the channel was shared, are not sent, and the post stays", async () => {
      const run = await proposed("one", "two");
      slack.calls.length = 0;
      await run.send();
      expect(slack.calls.map((call) => call.method)).not.toContain(
        "conversations.info",
      );
      await run.askAgain();
      slack.channels.set(CHANNEL, { isExtShared: true });
      await run.send();
      expect(posted()).toEqual([null]);
      expect(await run.unposted()).toEqual([2, 2, 0]);
    });

    test.each([
      [4, [null], [0, 0, 0]],
      [5, [], [1, 0, 1]],
    ])(
      "a channel Slack would not say of at %i tries, asked again at each, then says is internal: up after four, given up unsent at the fifth",
      async (tries, up, counts) => {
        const run = await proposed("one");
        await run.askAgain();
        slack.failures.set("conversations.info", "fatal_error");
        for (let tried = 1; tried <= tries; tried += 1) await run.send();
        expect(posted()).toEqual([]);
        expect(await run.unposted()).toEqual(counts);
        slack.failures.clear();
        await run.send();
        expect(posted()).toEqual(up);
      },
    );

    test("a card whose first send failed is not sent again to a channel shared since", async () => {
      const run = await proposed("one");
      slack.failures.set("chat.postMessage", "fatal_error");
      await run.send();
      slack.failures.clear();
      expect(await run.unposted()).toEqual([0, 0, 0]);
      await run.askAgain();
      slack.channels.set(CHANNEL, { isExtShared: true });
      await run.send();
      expect(posted()).toEqual([]);
      expect(await run.unposted()).toEqual([1, 1, 0]);
    });
  });

  test("an emergency stop of the channel after a look-around run opened reaches its session: its queued turn is cancelled", async () => {
    const fixture = await agentInSlack();
    await lookAroundOf(fixture);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1, started: 1 });
    const [before] = await queuedTurnsOf(fixture);
    const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop({
      principal: fixture.owner,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      bindingId: fixture.bindingId,
      reason: "test",
    });
    expect(stopped.outcome).toBe("stopped");
    const [after] = await queuedTurnsOf(fixture);
    expect([before?.status, after?.status]).toEqual(["queued", "cancelled"]);
  });

  test("in a private channel the run's session is the channel's members': made under the channel's conversation with the private channel's sharing", async () => {
    const fixture = await agentInSlack({ privateChannel: true });
    const routine = await routineOf(fixture);

    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    await sendOutbox();
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(await pass()).toEqual(NOTHING);

    expect(await runsOf(routine.id)).toMatchObject([
      { state: "open", reason: null },
    ]);
    expect(await sharingOf(fixture)).toEqual([
      {
        scope: "private_channel",
        under: "channel",
        channelId: CHANNEL,
        teamId: TEAM,
      },
    ]);
  });

  const makerNotSeen: [string, () => Promise<Fixture>][] = [
    [
      "its maker has left",
      () => agentInSlack({ privateChannel: "owner left" }),
    ],
    [
      "its maker's Slack account is no longer linked",
      async () => {
        const fixture = await agentInSlack({ privateChannel: true });
        await db
          .delete(linkedAccounts)
          .where(eq(linkedAccounts.userId, fixture.ownerId));
        return fixture;
      },
    ],
    [
      "Slack cannot say who is in it",
      async () => {
        const fixture = await agentInSlack({ privateChannel: true });
        slack.failures.set("conversations.members", "fatal_error");
        return fixture;
      },
    ],
  ];
  test.each(makerNotSeen)(
    "a private channel's routine runs on when %s: a run opens and ends in the channel members' session, and it stays on with no miss",
    async (_what, stage) => {
      const fixture = await stage();
      const routine = await routineOf(fixture);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      await db
        .update(schema.turns)
        .set({ status: "completed" })
        .where(eq(schema.turns.requesterId, routine.id));
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      expect(
        await createPostgresRoutineStore(db).find(
          fixture.workspaceId,
          routine.id,
        ),
      ).toMatchObject({ state: "on", consecutiveMisses: 0 });
      expect((await sharingOf(fixture)).map((share) => share.scope)).toEqual([
        "private_channel",
      ]);
    },
  );

  test("a private channel's routine not yet asked for its maker, who has left, is paused at its next time with one line and no session", async () => {
    const fixture = await agentInSlack({ privateChannel: "owner left" });
    const routine = await routineOf(fixture);
    // As a release that did not ask for its maker left it.
    await db.execute(
      sql`UPDATE routines SET maker_checked = false WHERE id = ${routine.id}::uuid`,
    );

    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(
      await createPostgresRoutineStore(db).find(
        fixture.workspaceId,
        routine.id,
      ),
    ).toMatchObject({ state: "paused", pausedReason: "misses" });
    const [run] = await runsOf(routine.id);
    expect(
      await db
        .select({
          channelId: schema.slackOutbox.channelId,
          threadTs: schema.slackOutbox.threadTs,
          dedupeKey: schema.slackOutbox.dedupeKey,
        })
        .from(schema.slackOutbox)
        .where(sql`${schema.slackOutbox.dedupeKey} LIKE 'routine-paused:%'`),
    ).toEqual([
      {
        channelId: CHANNEL,
        threadTs: "",
        dedupeKey: routinePausedKey(run?.id ?? ""),
      },
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  test("a private channel the bot is out of: three skipped times in a row pause the routine", async () => {
    const fixture = await agentInSlack({ privateChannel: true });
    await db
      .update(surfaceBindings)
      .set({ membership: "awaiting_invite" })
      .where(eq(surfaceBindings.id, fixture.bindingId));
    const routine = await routineOf(fixture);
    for (let time = 1; time <= 3; time += 1) {
      if (time > 1) await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    }
    expect(
      await createPostgresRoutineStore(db).find(
        fixture.workspaceId,
        routine.id,
      ),
    ).toMatchObject({ state: "paused", pausedReason: "misses" });
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  test("a public channel's routine runs though its maker is not in the channel", async () => {
    const fixture = await agentInSlack();
    slack.conversations.push({
      id: CHANNEL,
      name: "ops",
      isPrivate: false,
      isArchived: false,
      members: [APP_ID],
      people: [],
    });
    await routineOf(fixture);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(
      slack.calls.some((call) => call.method === "conversations.members"),
    ).toBe(false);
  });

  test("the run's turn starts with the fixed first line and the routine's words", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    await pass();
    const [session] = await sessionsOf(fixture);
    // The input as the worker's queue holds it for the turn.
    const queued = await db
      .select({ payload: schema.queueMessages.payload })
      .from(schema.queueMessages)
      .where(eq(schema.queueMessages.sessionId, session?.id ?? ""));
    expect(queued.length).toBe(1);
    expect(JSON.stringify(queued[0]?.payload)).toContain(
      JSON.stringify(
        `${ROUTINE_RUN_FIRST_LINE}\n\n${routine.instructions}`,
      ).slice(1, -1),
    );
    expect(routine.instructions).toBe(INSTRUCTIONS);
  });

  test("the run's session is named as its routine, not from the first line every run starts with", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    await pass();
    expect(
      await db
        .select({
          title: schema.sessions.title,
          titleSource: schema.sessions.titleSource,
        })
        .from(schema.sessions)
        .where(eq(schema.sessions.workspaceId, fixture.workspaceId)),
    ).toEqual([{ title: routine.name, titleSource: "user" }]);
    expect(routine.name).toBe("Monday pull requests");
  });

  test("a channel that listens to nothing, with the agent's conversation switch off, still runs its routine", async () => {
    const fixture = await agentInSlack();
    await db
      .update(surfaceBindings)
      .set({ listen: "off" })
      .where(eq(surfaceBindings.id, fixture.bindingId));
    await db
      .update(agents)
      .set({ conversationRollout: "off" })
      .where(eq(agents.id, fixture.agentId));
    const routine = await routineOf(fixture);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    await sendOutbox();
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect((await runsOf(routine.id)).map((run) => run.state)).toEqual([
      "open",
    ]);
  });

  const blocked: [
    string,
    RoutineSkipReason,
    (fixture: Fixture) => Promise<unknown>,
  ][] = [
    [
      "an agent that is paused",
      "agent_stopped",
      (fixture) =>
        db
          .update(agents)
          .set({ status: "paused" })
          .where(eq(agents.id, fixture.agentId)),
    ],
    [
      "a channel whose binding is switched off",
      "place_unreachable",
      (fixture) =>
        db
          .update(surfaceBindings)
          .set({ mode: "off" })
          .where(eq(surfaceBindings.id, fixture.bindingId)),
    ],
    [
      "a channel the bot left",
      "place_unreachable",
      (fixture) =>
        createPostgresSurfaceBindingStore(db).botLeft(
          fixture.installationId,
          CHANNEL,
          null,
        ),
    ],
    [
      "a channel whose binding is gone",
      "place_unreachable",
      (fixture) =>
        db
          .update(surfaceBindings)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(surfaceBindings.id, fixture.bindingId)),
    ],
    [
      "an install that was revoked",
      "place_unreachable",
      (fixture) =>
        db
          .update(slackInstallations)
          .set({ status: "revoked", revokedAt: new Date() })
          .where(eq(slackInstallations.id, fixture.installationId)),
    ],
  ];
  test.each(blocked)(
    "%s: its time is recorded skipped as %s, with no line and no session",
    async (_what, reason, change) => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      await change(fixture);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(await pass()).toEqual(NOTHING);
      expect(
        (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
      ).toEqual([["skipped", reason]]);
      expect(await noticesOf(routine.id)).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
      const after = await createPostgresRoutineStore(db).find(
        fixture.workspaceId,
        routine.id,
      );
      expect(after?.consecutiveMisses).toBe(1);
    },
  );

  test("an agent with a budget of 0 takes no routine run though its team has one: skipped as budget_zero with nothing posted and no miss counted, and the first time after a budget runs", async () => {
    const fixture = await agentInSlack({ budgetUsd: 0, teamBudgetUsd: 100 });
    // What the settings tab reads to say its own work is off.
    const screen = await createPostgresAgentBudgetStore(db).get(
      fixture.workspaceId,
      fixture.agentId,
    );
    expect(screen?.limit).toEqual({ costUsd: 0 });
    const routine = await routineOf(fixture);
    // One more than the misses in a row that pause a routine.
    for (let run = 0; run < 4; run += 1) {
      if (run > 0) await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    }
    expect(await noticesOf(routine.id)).toEqual([]);
    expect(await sessionsOf(fixture)).toEqual([]);
    expect(await stateOf(fixture, routine.id)).toEqual({
      misses: 0,
      runs: Array.from({ length: 4 }, () => ["skipped", "budget_zero"]),
    });

    await setAgentBudget(fixture, 100);
    await dueAgain(routine.id);
    expect(await pass()).not.toMatchObject({ skipped: 1 });
    expect((await stateOf(fixture, routine.id)).runs).toHaveLength(5);
  });

  test("a budget that refuses three times in a row: after two the routine is on; the third pauses it for misses and one line goes to the top of its channel, calling its maker and owner once", async () => {
    const fixture = await agentInSlack({ budgetUsd: "spent" });
    await db.execute(
      sql`UPDATE users SET locale = 'en' WHERE id = ${fixture.ownerId}::uuid`,
    );
    const routine = await routineOf(fixture);
    const store = createPostgresRoutineStore(db);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await store.find(fixture.workspaceId, routine.id)).toMatchObject({
      state: "on",
      consecutiveMisses: 2,
    });

    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await store.find(fixture.workspaceId, routine.id)).toMatchObject({
      state: "paused",
      pausedReason: "misses",
      consecutiveMisses: 3,
    });
    await dueAgain(routine.id);
    expect(await pass()).toEqual(NOTHING);
    const third = (await runsOf(routine.id)).at(-1);
    const pausedLines = await db
      .select({
        threadTs: schema.slackOutbox.threadTs,
        dedupeKey: schema.slackOutbox.dedupeKey,
      })
      .from(schema.slackOutbox)
      .where(sql`${schema.slackOutbox.dedupeKey} LIKE 'routine-paused:%'`);
    expect(pausedLines).toEqual([
      { threadTs: "", dedupeKey: routinePausedKey(third?.id ?? "") },
    ]);
    await sendOutbox();
    expect(
      slack.messages.map((message) => [
        message.channelId,
        message.threadTs,
        message.text,
      ]),
    ).toEqual([
      // Said of the first of the runs in a row, never again of the next.
      [
        CHANNEL,
        null,
        routineNoticeText("en", {
          kind: "budget_short",
          name: "Monday pull requests",
          once: false,
        }),
      ],
      [
        CHANNEL,
        null,
        routineNoticeText("en", {
          kind: "paused_itself",
          name: "Monday pull requests",
          cause: "missed",
          count: 3,
          mentionUserIds: [PERSON],
        }),
      ],
    ]);
  });

  test("an agent paused after the run opened and before its session: the run is failed and opens none", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    await sendOutbox();
    await db
      .update(agents)
      .set({ status: "paused" })
      .where(eq(agents.id, fixture.agentId));
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(
      (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
    ).toEqual([["failed", "agent_stopped"]]);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  /** The routine's next time, come a second ago. */
  const dueAgain = (routineId: string) =>
    db.execute(sql`
      UPDATE routines SET next_run_at = now() - interval '1 second'
      WHERE id = ${routineId}::uuid`);

  const stateOf = async (fixture: Fixture, routineId: string) => {
    const routine = await createPostgresRoutineStore(db).find(
      fixture.workspaceId,
      routineId,
    );
    return {
      misses: routine?.consecutiveMisses,
      runs: (await runsOf(routineId)).map((run) => [run.state, run.reason]),
    };
  };

  test("a channel introduction asks no model on the agent's team budget: the agent with a budget of 0 is greeted, and queues once it has its own", async () => {
    const fixture = await agentInSlack({ budgetUsd: 0, teamBudgetUsd: 100 });
    const catalog = slackCatalog(db, LIMITS);
    await catalog.refresh();
    let queued = 0;
    const token = randomUUID();
    const wake = createChannelIntroductionWakes({
      store: {
        placeAtomic: async () => ({
          conversationId: randomUUID() as ConversationId,
          topicId: randomUUID() as ConversationTopicId,
        }),
      },
      agents: createPostgresAgentStore(db),
      budgets: createPostgresAgentBudgetStore(db),
      issue: async () => ({ outcome: "issued", token }),
      endTurn: async () => {},
      queue: {
        enqueue: async () => {
          queued += 1;
          return "queued";
        },
      },
      catalog,
      runtimeKinds: installedRuntimeKinds,
    });
    const intro = {
      installationId: fixture.installationId,
      channelId: CHANNEL,
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      teamId: TEAM,
      state: "queued" as const,
      invitedAt: Date.now(),
      invited: true,
      emoji: false,
      quiet: false,
      fixedLanguage: null,
      inviterLanguage: null,
      queuedAt: Date.now(),
      changedAt: Date.now(),
      attempt: 0,
      turnId: null,
      conversationId: null,
      topicId: null,
    };
    const how = {
      attempt: 1,
      text: "introduce",
      sources: [{ ts: "1.0", slackUserId: "U0WRITER" }],
    };
    expect(await wake(intro, how)).toEqual({ outcome: "no_budget" });
    expect(queued).toBe(0);

    await setAgentBudget(fixture, 100);
    expect((await wake(intro, how)).outcome).toBe("queued");
  });

  test("a due follow-up of the agent is read against the agent's budget: its team's alone wakes none, its own does", async () => {
    const fixture = await agentInSlack({ budgetUsd: 0, teamBudgetUsd: 100 });
    const read = slackFollowUpPlaces(db, {
      door: {
        membership: async () => {
          throw new Error("no channel's membership is asked here");
        },
        slackMembership: async () => {
          throw new Error("no channel's membership is asked here");
        },
      },
      sharingOf: async () => {
        throw new Error("no channel's sharing is asked here");
      },
    });
    const due = {
      followUp: {
        workspaceId: fixture.workspaceId,
        agentId: fixture.agentId,
        askedBy: { kind: "user", id: fixture.ownerId },
      } as never,
      channelId: null,
      binding: null,
    };
    expect(await read(due)).toEqual({
      block: "budget_refused",
      asker: null,
      sharing: null,
      release: expect.objectContaining({ id: fixture.releaseId }),
    });

    await setAgentBudget(fixture, 100);
    expect((await read(due)).block).toBeNull();
  });

  test("while a run's turn is not over the next time is skipped; once it is over the run ends, though its session stays, and the next run is told what was skipped", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    const [first] = await sessionsOf(fixture);

    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await stateOf(fixture, routine.id)).toEqual({
      misses: 1,
      runs: [
        ["open", null],
        ["skipped", "previous_run_open"],
      ],
    });

    await db
      .update(schema.turns)
      .set({ status: "completed" })
      .where(eq(schema.turns.sessionId, first?.id ?? ""));
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect((await stateOf(fixture, routine.id)).misses).toBe(0);
    expect(
      await db
        .select({ status: schema.sessions.status })
        .from(schema.sessions)
        .where(eq(schema.sessions.id, first?.id ?? "")),
    ).not.toEqual([{ status: "closed" }]);

    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    await sendOutbox();
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect((await stateOf(fixture, routine.id)).runs).toEqual([
      ["ended", null],
      ["skipped", "previous_run_open"],
      ["open", null],
    ]);
    const made = await sessionsOf(fixture);
    expect(made.length).toBe(2);
    const second = made.find((session) => session.id !== first?.id);
    const queued = await db
      .select({ payload: schema.queueMessages.payload })
      .from(schema.queueMessages)
      .where(eq(schema.queueMessages.sessionId, second?.id ?? ""));
    expect(JSON.stringify(queued[0]?.payload)).toContain(
      JSON.stringify(
        `${ROUTINE_RUN_FIRST_LINE}\nScheduled times that did not run since the last run: 1 (the run before was still open: 1).\n\n${INSTRUCTIONS}`,
      ).slice(1, -1),
    );
    // Two lines at the top of the channel, one a run.
    expect(
      slack.messages.filter((message) => message.threadTs === null).length,
    ).toBe(2);
  });

  test("a look-around's time is skipped as unchanged while its repository's mark is the one its last run kept; it opens once the mark is another, or could not be read", async () => {
    const fixture = await agentInSlack();
    await allowRepositories(db, fixture.workspaceId, ["notes-repo"]);
    await db.insert(schema.agentGitHubSettings).values({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      repositories: ["notes-repo"],
      features: GITHUB_FEATURES_NONE,
      actionsAllow: [],
    });
    const routine = await routineOf(fixture, {
      kind: "look_around",
      sources: [{ id: randomUUID(), kind: "code", repositoryId: "notes-repo" }],
    });
    const endsHavingRead = async () => {
      await db.update(schema.turns).set({ status: "completed" });
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      await db.execute(
        sql`UPDATE routine_runs SET place_reads = '[]' WHERE state = 'ended'`,
      );
    };
    const marks = schema.createPostgresLookAroundMarks(db);
    const code = {
      workspaceId: fixture.workspaceId,
      repositoryId: "notes-repo",
      kind: "code",
    } as const;
    expect(await marks.claim(code)).toBe(true);
    for (const [mark, opens] of [
      ["one", true],
      ["one", false],
      ["one", false],
      ["two", true],
      ["two", false],
      [null, true],
      ["two", true],
      ["two", false],
    ] as const) {
      await marks.record(code, mark);
      await dueAgain(routine.id);
      expect(await pass()).toEqual({
        ...NOTHING,
        ...(opens ? { opened: 1, started: 1 } : { skipped: 1 }),
      });
      if (!opens) continue;
      await endsHavingRead();
    }
    const ran = ["ended" as const, null];
    const skipped = ["skipped" as const, "unchanged" as const];
    expect(await stateOf(fixture, routine.id)).toEqual({
      misses: 0,
      runs: [ran, skipped, skipped, ran, skipped, ran, ran, skipped],
    });

    // Saved instructions that differ are looked at once, though nothing
    // changed; the same ones saved again are not.
    const save = (instructions: string) =>
      createPostgresRoutineStore(db).saveAudited(
        fixture.workspaceId,
        routine.id,
        { instructions },
        {
          principal: fixture.owner,
          receiptId: randomUUID(),
          operation: "save_routine_instructions",
          teamChangedAt: null,
        },
      );
    for (const [instructions, opens] of [
      [INSTRUCTIONS, false],
      ["look for flaky tests alone", true],
      ["look for flaky tests alone", false],
    ] as const) {
      expect(await save(instructions)).not.toBeNull();
      await dueAgain(routine.id);
      expect(await pass()).toEqual({
        ...NOTHING,
        ...(opens ? { opened: 1, started: 1 } : { skipped: 1 }),
      });
      if (!opens) continue;
      await endsHavingRead();
    }
  });

  test("a run whose turn failed is recorded failed, for that reason, and counts as a miss", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    await pass();
    const [session] = await sessionsOf(fixture);
    await db
      .update(schema.turns)
      .set({ status: "failed" })
      .where(eq(schema.turns.sessionId, session?.id ?? ""));
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(await stateOf(fixture, routine.id)).toEqual({
      misses: 1,
      runs: [["failed", "failed"]],
    });
  });

  test("a run whose session ended on a budget account's refusal of its model call is recorded failed as budget_refused, not with no reason, and counts as a miss", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    await pass();
    const [session] = await sessionsOf(fixture);
    const [turn] = await db
      .update(schema.turns)
      .set({ status: "failed", endedAt: new Date() })
      .where(eq(schema.turns.sessionId, session?.id ?? ""))
      .returning({ id: schema.turns.id });
    // As the authorizer records an account's refusal of the call's reserve.
    await db.insert(schema.events).values({
      sessionId: session?.id ?? "",
      type: "error",
      payload: {
        code: "BUDGET_EXCEEDED",
        message: "refused",
        budget_owner: "team",
        reserve_cost_usd: "2.870000",
      },
      turnId: turn?.id ?? null,
    });
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(await stateOf(fixture, routine.id)).toEqual({
      misses: 1,
      runs: [["failed", "budget_refused"]],
    });
  });

  test("nine minutes late a run still starts; after two days down none does, and one record counts the times that passed", async () => {
    const fixture = await agentInSlack();
    const late = await routineOf(fixture, {
      nextRunAt: Date.now() - 9 * 60_000,
    });
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect((await stateOf(fixture, late.id)).runs).toEqual([["open", null]]);

    const down = await routineOf(fixture, {
      nextRunAt: Date.now() - 2 * 24 * 3_600_000,
    });
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    const [record] = await runsOf(down.id);
    expect(record).toMatchObject({
      state: "skipped",
      reason: "server_down",
      sessionId: null,
      noticeTs: null,
    });
    // The due time, and the daily time a day and a half and half a day ago.
    expect(record?.missedCount).toBe(3);
    expect((await stateOf(fixture, down.id)).misses).toBe(0);
    expect(await noticesOf(down.id)).toEqual([]);
    expect((await runsOf(down.id)).length).toBe(1);
  });

  test("a line Slack turned away fails the run", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    slack.failures.set("chat.postMessage", "channel_not_found");
    await sendOutbox();
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect((await runsOf(routine.id)).map((run) => run.state)).toEqual([
      "failed",
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);
    // A line that never went up is not edited.
    expect(slack.calls.filter((call) => call.method === "chat.update")).toEqual(
      [],
    );
  });

  const rows = async <T>(query: ReturnType<typeof sql>) =>
    ((await db.execute(query)) as unknown as { rows: T[] }).rows;

  const runIdOf = async (routineId: string) =>
    (
      await rows<{ id: string }>(sql`
        SELECT id::text AS id FROM routine_runs
        WHERE routine_id = ${routineId}::uuid`)
    )[0]?.id ?? "";

  /** The run's tries in its thread's line, oldest first: each one's turn and row. */
  const triesOf = (runId: string) =>
    rows<Record<string, unknown>>(sql`
      SELECT q.attempt, q.state AS line, q.priority_class AS class,
        q.take_ms AS "takeMs", t.origin, t.state, t.decision,
        t.task_effect AS effect, t.end_reason AS "endReason",
        t.requester_kind AS "requesterKind", t.requester_id AS "requesterId",
        (SELECT count(*)::int FROM conversation_calls c
          WHERE c.conversation_turn_id = t.id) AS calls,
        (SELECT count(*)::int FROM conversation_turn_permits p
          WHERE p.turn_id = t.id) AS permits
      FROM conversation_turn_queue q
      JOIN conversation_turns t ON t.id = q.turn_id
      WHERE q.input_id = ${runId}::uuid
      ORDER BY q.attempt`);

  type Thread = { workspaceId: string; agentId: string; ts: string };

  /** The topic of the thread under the run's line, as a mention makes it. */
  const topicOf = async (thread: Thread) => {
    const store = createPostgresConversationStore(db);
    const conversation = await store.findOrCreateConversation({
      kind: "channel",
      workspaceId: thread.workspaceId,
      agentId: thread.agentId,
      teamId: TEAM,
      channelId: CHANNEL,
    });
    const topic = await store.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs: thread.ts,
    });
    return { conversationId: conversation.id, topicId: topic.id };
  };

  /**
   * A person's mention turn in the thread under the run's line that decided
   * a task not opened yet: what goes before the run's try in that thread.
   */
  const taskStillToHappen = async (thread: Thread, ownerId: string) => {
    const { conversationId, topicId } = await topicOf(thread);
    const turnId = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id, decision, ended_at)
      VALUES (${turnId}::uuid, ${thread.workspaceId}::uuid,
        ${thread.agentId}::uuid, ${conversationId}::uuid,
        ${topicId}::uuid, 'm2', 'decided', 'user', ${ownerId},
        'spawn_task', now())`);
    return turnId;
  };

  /** A person's mention turn still waiting in that thread's line. */
  const turnWaiting = async (thread: Thread, ownerId: string) => {
    const { conversationId, topicId } = await topicOf(thread);
    const turnId = randomUUID();
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id)
      VALUES (${turnId}::uuid, ${thread.workspaceId}::uuid,
        ${thread.agentId}::uuid, ${conversationId}::uuid,
        ${topicId}::uuid, 'm2', 'running', 'user', ${ownerId})`);
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt,
        topic_id, state, take_by, take_ms, priority_class, requester_kind,
        requester_id, turn_nonce, turn_ciphertext)
      VALUES (${turnId}::uuid, ${randomUUID()}::uuid, 1, ${topicId}::uuid,
        'queued', now() + interval '1 hour', 30000, 'called', 'user',
        ${ownerId}, '\\x00'::bytea, '\\x00'::bytea)`);
    return turnId;
  };

  test("C1: the run waits its turn as one try in its thread's line and the server runs it with no model: spawn_task decided, opened, no call and no permit, and the step again adds none", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(await triesOf(await runIdOf(routine.id))).toEqual([
      {
        attempt: 1,
        line: "ended",
        class: "scheduled",
        takeMs: ROUTINE_TURN_TAKE_MS,
        origin: "routine_run",
        state: "decided",
        decision: "spawn_task",
        effect: "opened",
        endReason: null,
        requesterKind: "routine",
        requesterId: routine.id,
        calls: 0,
        permits: 0,
      },
    ]);
    expect((await sessionsOf(fixture)).length).toBe(1);
  });

  // The hold takes the routine's row FOR UPDATE, and the session's write
  // takes it FOR SHARE as the run's requester: on PostgreSQL, a session
  // opened inside the hold's transaction would wait on that hold for good.
  test("N2: one step that holds the routine for its next time and opens the session of its run already open does both, the hold over before the session opens", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1, started: 1 });
    expect(
      (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
    ).toEqual([
      ["open", null],
      ["skipped", "previous_run_open"],
    ]);
    expect((await sessionsOf(fixture)).length).toBe(1);
  });

  test("a try held back at the front of its thread's line ends untaken by the line's own clock at 30 s, not a millisecond before; the run then queues again at the back as attempt 2 and opens its one session", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    const held = await taskStillToHappen(
      { ...routine, ts: slack.messages[0]?.ts ?? "" },
      fixture.ownerId,
    );
    expect(await pass()).toEqual(NOTHING);
    const runId = await runIdOf(routine.id);
    expect(await triesOf(runId)).toMatchObject([
      { attempt: 1, line: "queued", state: "running" },
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);

    const [queuedAt] = await rows<{ at: number }>(sql`
      SELECT (extract(epoch FROM created_at) * 1000)::float8 AS at
      FROM conversation_turn_queue WHERE input_id = ${runId}::uuid`);
    const queue = createPostgresConversationTurnQueue(db, key);
    const lease = (at: number) =>
      queue.lease({
        runtimeId: randomUUID() as never,
        now: new Date(at),
        leaseMs: 60_000,
      });
    const at = queuedAt?.at ?? 0;
    expect(await lease(at + ROUTINE_TURN_TAKE_MS - 1)).toBeNull();
    expect((await triesOf(runId)).map((t) => t.line)).toEqual(["queued"]);
    expect(await lease(at + ROUTINE_TURN_TAKE_MS)).toBeNull();
    expect((await triesOf(runId)).map((t) => [t.line, t.state])).toEqual([
      ["ended", "running"],
    ]);

    await db.execute(
      sql`UPDATE conversation_turns SET task_effect = 'failed' WHERE id = ${held}::uuid`,
    );
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(await triesOf(runId)).toMatchObject([
      {
        attempt: 1,
        line: "ended",
        state: "no_decision",
        endReason: "not_taken",
      },
      { attempt: 2, line: "ended", state: "decided", effect: "opened" },
    ]);
    expect((await sessionsOf(fixture)).length).toBe(1);
    expect(
      (
        await rows<{ misses: number }>(sql`
        SELECT consecutive_misses AS misses FROM routines
        WHERE id = ${routine.id}::uuid`)
      )[0]?.misses,
    ).toBe(0);
  });

  test("C3: a person's turn queued before the run in its thread's line goes first: the run's try waits behind it, and opens its session once that turn has left the line", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    const ahead = await turnWaiting(
      { ...routine, ts: slack.messages[0]?.ts ?? "" },
      fixture.ownerId,
    );
    expect(await pass()).toEqual(NOTHING);
    expect(await pass()).toEqual(NOTHING);
    const runId = await runIdOf(routine.id);
    expect(await triesOf(runId)).toMatchObject([
      { attempt: 1, line: "queued", state: "running", decision: null },
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);

    await db.execute(sql`
      UPDATE conversation_turns SET state = 'no_decision',
        end_reason = 'not_taken', ended_at = now()
      WHERE id = ${ahead}::uuid`);
    await db.execute(sql`
      UPDATE conversation_turn_queue SET state = 'ended',
        outcome = '{"outcome":"failed","reason":"not_taken"}'::jsonb,
        ended_at = now(), turn_nonce = NULL, turn_ciphertext = NULL
      WHERE turn_id = ${ahead}::uuid`);
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect(await triesOf(runId)).toMatchObject([
      { attempt: 1, line: "ended", state: "decided", effect: "opened" },
    ]);
    expect((await sessionsOf(fixture)).length).toBe(1);
  });

  test("C10: a try an emergency stop ended between the run reaching the front and its decision stays ended: the late decision is refused, and the next step fails the run with no session", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    const held = await taskStillToHappen(
      { ...routine, ts: slack.messages[0]?.ts ?? "" },
      fixture.ownerId,
    );
    expect(await pass()).toEqual(NOTHING);
    const runId = await runIdOf(routine.id);
    const turns = createPostgresRoutineRunTurns(db, key);
    const tried = await turns.latest(runId);
    await db.execute(
      sql`UPDATE conversation_turns SET task_effect = 'failed' WHERE id = ${held}::uuid`,
    );
    expect(await turns.atFront(tried?.turnId ?? "")).toBe(true);

    await db.execute(sql`
      UPDATE conversation_turns SET state = 'no_decision',
        end_reason = 'emergency_stopped', ended_at = now()
      WHERE id = ${tried?.turnId ?? ""}::uuid`);
    expect(await turns.decide(tried?.turnId ?? "", { kind: "spawn" })).toBe(
      false,
    );
    expect(await triesOf(runId)).toMatchObject([
      { state: "no_decision", decision: null, endReason: "emergency_stopped" },
    ]);
    expect(await pass()).toEqual({ ...NOTHING, failed: 1 });
    expect(
      (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
    ).toEqual([["failed", "failed"]]);
    expect(await sessionsOf(fixture)).toEqual([]);
  });

  /**
   * A person's mention in the thread under the run's line, taken in by the
   * role's receive path on the path with no line (the agent's conversation
   * switch off): it opens the person's task there, or joins the thread's.
   */
  const personMentions = async (fixture: Fixture, threadTs: string) => {
    const [app] = await db
      .select({ id: slackApps.id })
      .from(slackApps)
      .where(eq(slackApps.agentId, fixture.agentId));
    const appRowId = app?.id ?? "";
    const ts = `${Number(threadTs.split(".")[0]) + 5}.000300`;
    const event = {
      type: "message",
      channel: CHANNEL,
      channel_type: "channel",
      user: PERSON,
      ts,
      thread_ts: threadTs,
      text: `<@${BOT_USER}> what is still open?`,
    };
    const eventId = `Ev${randomUUID()}`;
    await createPostgresSlackInboundEventStore(db).record({
      workspaceId: fixture.workspaceId,
      agentId: fixture.agentId,
      slackAppId: appRowId,
      teamId: TEAM,
      appId: APP_ID,
      eventId,
      eventType: "message",
      eventSubtype: null,
      eventTime: new Date(),
      status: "received",
      payload: { type: "event_callback", event_id: eventId, event },
      conversationKey: slackConversationKey(appRowId, event),
    });
    const catalog = slackCatalog(db, LIMITS);
    await catalog.refresh();
    await drainSlackInbox({
      inbox: createPostgresSlackInboundEventStore(db),
      handler: slackSessionHandler({
        catalog,
        db,
        pool: {
          connect: () => {
            throw new Error("no session control is asked of this role");
          },
        },
        environment: LIMITS,
        logger,
        secretKey: key,
        leaseMs: 30_000,
        notices: createMemorySlackNoticeSink().sink,
        slackApiUrl: slack.url,
      }),
      logger,
      concurrency: 1,
      leaseMs: 30_000,
      deadline: Date.now() + 10_000,
    });
    return ts;
  };

  const switchOff = (fixture: Fixture) =>
    db
      .update(agents)
      .set({ conversationRollout: "off" })
      .where(eq(agents.id, fixture.agentId));

  /** A session's turns, oldest first, and the routine that asked each, if one did. */
  const turnsIn = (sessionId: string) =>
    rows<{ sequence: number; routine: string | null }>(sql`
      SELECT sequence::int AS sequence,
        CASE WHEN requester_kind = 'routine' THEN requester_id END AS routine
      FROM turns WHERE session_id = ${sessionId}::uuid ORDER BY sequence`);

  const missesOf = async (routineId: string) =>
    (
      await rows<{ misses: number }>(sql`
        SELECT consecutive_misses AS misses FROM routines
        WHERE id = ${routineId}::uuid`)
    )[0]?.misses;

  /** The run's words, as its first turn's queued input carries them. */
  const carriesRunInput = async (sessionId: string, sequence: number) => {
    const queued = await rows<{ payload: unknown }>(sql`
      SELECT q.payload FROM queue_messages q
      JOIN turns t ON t.id = q.turn_id
      WHERE t.session_id = ${sessionId}::uuid AND t.sequence = ${sequence}`);
    return JSON.stringify(queued[0]?.payload ?? null).includes(INSTRUCTIONS);
  };

  test.each([
    ["C9", "a person's mention on the path with no line opened it"],
    [
      "C2",
      "a person's mention turn before the run in its line decided it, and it opened",
    ],
  ])(
    "P1 %s: a person who opened a task in the run's thread before the run did (%s): one turn more in that same session carries the run's words as the routine's, the run ends, not failed, and no miss counts",
    async (scene) => {
      const fixture = await agentInSlack();
      await switchOff(fixture);
      const routine = await routineOf(fixture);
      await pass();
      await sendOutbox();
      const ts = slack.messages[0]?.ts ?? "";
      const thread = { ...routine, ts };
      const held =
        scene === "C2"
          ? await taskStillToHappen(thread, fixture.ownerId)
          : null;
      if (held !== null) {
        expect(await pass()).toEqual(NOTHING);
        expect((await triesOf(await runIdOf(routine.id))).length).toBe(1);
      }
      await personMentions(fixture, ts);
      const made = await sessionsOf(fixture);
      expect(made.length).toBe(1);
      const theirs = made[0]?.id ?? "";
      expect(await turnsIn(theirs)).toEqual([{ sequence: 1, routine: null }]);
      if (held !== null) {
        await db.execute(
          sql`UPDATE conversation_turns SET task_effect = 'opened' WHERE id = ${held}::uuid`,
        );
      }

      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect((await sessionsOf(fixture)).map((s) => s.id)).toEqual([theirs]);
      expect(await turnsIn(theirs)).toEqual([
        { sequence: 1, routine: null },
        { sequence: 2, routine: routine.id },
      ]);
      expect(await carriesRunInput(theirs, 2)).toBe(true);
      expect(await triesOf(await runIdOf(routine.id))).toMatchObject([
        { decision: "route_to_task", effect: "routed", line: "ended" },
      ]);
      expect(
        (await runsOf(routine.id)).map((run) => [
          run.state,
          run.sessionId,
          run.turnSequence,
        ]),
      ).toEqual([["open", theirs, 2]]);

      await db
        .update(schema.turns)
        .set({ status: "completed" })
        .where(eq(schema.turns.sessionId, theirs));
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      expect(
        (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
      ).toEqual([["ended", null]]);
      expect(await missesOf(routine.id)).toBe(0);
    },
  );

  test("P1: a person's mention turn before the run that only replied, opening no task: the run opens its own new session", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    const ts = slack.messages[0]?.ts ?? "";
    const ahead = await turnWaiting({ ...routine, ts }, fixture.ownerId);
    expect(await pass()).toEqual(NOTHING);

    await db.execute(sql`
      UPDATE conversation_turns SET state = 'decided', decision = 'reply',
        ended_at = now()
      WHERE id = ${ahead}::uuid`);
    await db.execute(sql`
      UPDATE conversation_turn_queue SET state = 'ended',
        outcome = '{"outcome":"completed","text":""}'::jsonb,
        ended_at = now(), turn_nonce = NULL, turn_ciphertext = NULL
      WHERE turn_id = ${ahead}::uuid`);
    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    const made = await sessionsOf(fixture);
    expect(made.length).toBe(1);
    const own = made[0]?.id ?? "";
    expect(await turnsIn(own)).toEqual([{ sequence: 1, routine: routine.id }]);
    expect(await carriesRunInput(own, 1)).toBe(true);
    expect(await triesOf(await runIdOf(routine.id))).toMatchObject([
      { decision: "spawn_task", effect: "opened", line: "ended" },
    ]);
    expect(
      await rows(sql`
        SELECT opened_by_ts AS "openedByTs" FROM session_links
        WHERE session_id = ${own}::uuid`),
    ).toEqual([{ openedByTs: ts }]);
    expect(await missesOf(routine.id)).toBe(0);
  });

  /**
   * The run at the front of its line chose to open its task and took the
   * thread's link, as the pass does before the session opens.
   */
  const decidedToOpen = async (fixture: Fixture, routineId: string) => {
    await pass();
    await sendOutbox();
    const ts = slack.messages[0]?.ts ?? "";
    const held = await taskStillToHappen(
      { workspaceId: fixture.workspaceId, agentId: fixture.agentId, ts },
      fixture.ownerId,
    );
    expect(await pass()).toEqual(NOTHING);
    await db.execute(
      sql`UPDATE conversation_turns SET task_effect = 'failed' WHERE id = ${held}::uuid`,
    );
    await createPostgresSessionLinkStore(db).reserve({
      workspaceId: fixture.workspaceId,
      installationId: fixture.installationId,
      surfaceBindingId: fixture.bindingId,
      surfaceRef: formatSurfaceRef(CHANNEL, ts),
      channelId: CHANNEL,
      threadId: ts,
      openedByTs: ts,
      agentId: fixture.agentId,
      releaseId: fixture.releaseId,
      createdBy: null,
    });
    const turns = createPostgresRoutineRunTurns(db, key);
    const tried = await turns.latest(await runIdOf(routineId));
    expect(await turns.decide(tried?.turnId ?? "", { kind: "spawn" })).toBe(
      true,
    );
    return { ts, turnId: tried?.turnId ?? "" };
  };

  test("C9: a person's mention on the path with no line that takes the run's link after the run chose to open its task, before its session: the run hands its words to the person's task instead, its choice now a hand-over, and ends, not failed", async () => {
    const fixture = await agentInSlack();
    await switchOff(fixture);
    const routine = await routineOf(fixture);
    const { ts } = await decidedToOpen(fixture, routine.id);
    const mentionTs = await personMentions(fixture, ts);
    expect(
      await rows(sql`
        SELECT opened_by_ts AS "openedByTs" FROM session_links
        WHERE surface_ref = ${formatSurfaceRef(CHANNEL, ts)}`),
    ).toEqual([{ openedByTs: mentionTs }]);
    const made = await sessionsOf(fixture);
    expect(made.length).toBe(1);
    const theirs = made[0]?.id ?? "";

    expect(await pass()).toEqual({ ...NOTHING, started: 1 });
    expect((await sessionsOf(fixture)).map((s) => s.id)).toEqual([theirs]);
    expect(await turnsIn(theirs)).toEqual([
      { sequence: 1, routine: null },
      { sequence: 2, routine: routine.id },
    ]);
    expect(await carriesRunInput(theirs, 2)).toBe(true);
    expect(await triesOf(await runIdOf(routine.id))).toMatchObject([
      { decision: "route_to_task", effect: "routed", line: "ended" },
    ]);

    await db
      .update(schema.turns)
      .set({ status: "completed" })
      .where(eq(schema.turns.sessionId, theirs));
    expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    expect(
      (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
    ).toEqual([["ended", null]]);
    expect(await missesOf(routine.id)).toBe(0);
  });

  test("C9: a person's message that took the run's link after the run chose to open its task, whose session never came: the run waits ten minutes from its decision at the front, then is skipped as server_down once with its try settled, the misses stay, one grey line goes in its thread, and the next time opens its own run", async () => {
    const fixture = await agentInSlack();
    await db.execute(
      sql`UPDATE users SET locale = 'en' WHERE id = ${fixture.ownerId}::uuid`,
    );
    const routine = await routineOf(fixture);
    const { ts, turnId } = await decidedToOpen(fixture, routine.id);
    const runId = await runIdOf(routine.id);
    // The person's opening took the link, as a claim does, and gave out
    // before it made a session.
    await db.execute(sql`
      UPDATE session_links
      SET opened_by_ts = ${`${Number(ts.split(".")[0]) + 5}.000300`}
      WHERE surface_ref = ${formatSurfaceRef(CHANNEL, ts)}`);
    expect(await pass()).toEqual(NOTHING);
    const decidedAgo = (minutes: number) =>
      db.execute(sql`
        UPDATE conversation_turns
        SET ended_at = now() - ${minutes}::int * interval '1 minute'
        WHERE id = ${turnId}::uuid`);
    await decidedAgo(9);
    expect(await pass()).toEqual(NOTHING);
    expect((await runsOf(routine.id)).map((run) => run.state)).toEqual([
      "open",
    ]);

    await decidedAgo(11);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(
      await rows(sql`
        SELECT r.state, r.reason, r.missed_count AS missed,
          u.consecutive_misses AS misses
        FROM routine_runs r JOIN routines u ON u.id = r.routine_id
        WHERE r.id = ${runId}::uuid`),
    ).toEqual([
      { state: "skipped", reason: "server_down", missed: 1, misses: 0 },
    ]);
    expect(await triesOf(runId)).toMatchObject([
      { decision: "spawn_task", effect: "failed", line: "ended" },
    ]);
    expect(await sessionsOf(fixture)).toEqual([]);
    await sendOutbox();
    const under = slack.messages.filter((message) => message.threadTs === ts);
    expect(under.length).toBe(1);
    expect(under[0]?.text).toContain(
      routineNoticeText("en", {
        kind: "server_down",
        name: "Monday pull requests",
        count: 1,
      }),
    );

    await dueAgain(routine.id);
    expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    expect(
      (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
    ).toEqual([
      ["skipped", "server_down"],
      ["open", null],
    ]);
    expect(await missesOf(routine.id)).toBe(0);
  });

  test("a run's choice to open a task turns into a hand-over only while it is a routine's, decided, and nothing came of it; every other turn stays as it was", async () => {
    const fixture = await agentInSlack();
    const routine = await routineOf(fixture);
    const { ts, turnId } = await decidedToOpen(fixture, routine.id);
    const turns = createPostgresRoutineRunTurns(db, key);
    const somewhere = randomUUID();
    const rowOf = async (id: string) =>
      (
        await rows<{
          origin: string;
          state: string;
          decision: string | null;
          effect: string | null;
          routed: string | null;
        }>(sql`
          SELECT origin, state, decision, task_effect AS effect,
            routed_session_id::text AS routed
          FROM conversation_turns WHERE id = ${id}::uuid`)
      )[0];

    // Off the table: a person's turn, one still waiting, one ended
    // undecided, one handed over already, one whose task came of it.
    const person = await taskStillToHappen(
      { workspaceId: fixture.workspaceId, agentId: fixture.agentId, ts },
      fixture.ownerId,
    );
    const waiting = await turnWaiting(
      { workspaceId: fixture.workspaceId, agentId: fixture.agentId, ts },
      fixture.ownerId,
    );
    await db.execute(sql`
      UPDATE conversation_turns SET origin = 'routine_run',
        requester_kind = 'routine', requester_id = ${routine.id}
      WHERE id = ${waiting}::uuid`);
    const undecided = await turnWaiting(
      { workspaceId: fixture.workspaceId, agentId: fixture.agentId, ts },
      fixture.ownerId,
    );
    await db.execute(sql`
      UPDATE conversation_turns SET origin = 'routine_run',
        requester_kind = 'routine', requester_id = ${routine.id},
        state = 'no_decision', end_reason = 'not_taken', ended_at = now()
      WHERE id = ${undecided}::uuid`);
    const opened = await turnWaiting(
      { workspaceId: fixture.workspaceId, agentId: fixture.agentId, ts },
      fixture.ownerId,
    );
    await db.execute(sql`
      UPDATE conversation_turns SET origin = 'routine_run',
        requester_kind = 'routine', requester_id = ${routine.id},
        state = 'decided', decision = 'spawn_task', task_effect = 'opened',
        ended_at = now()
      WHERE id = ${opened}::uuid`);
    const others = [person, waiting, undecided, opened];
    const before = await Promise.all(others.map(rowOf));
    for (const id of others) {
      expect(await turns.reroute(id, somewhere)).toBe(false);
    }
    expect(await Promise.all(others.map(rowOf))).toEqual(before);

    // On the table, once.
    expect(await turns.reroute(turnId, somewhere)).toBe(true);
    expect(await rowOf(turnId)).toEqual({
      origin: "routine_run",
      state: "decided",
      decision: "route_to_task",
      effect: null,
      routed: somewhere,
    });
    expect(await turns.reroute(turnId, randomUUID())).toBe(false);
    await turns.settle(turnId, "routed");
    expect((await rowOf(turnId))?.effect).toBe("routed");
    expect(await turns.reroute(turnId, randomUUID())).toBe(false);
    expect((await rowOf(turnId))?.routed).toBe(somewhere);
  });

  test("C7: past ten minutes after its time a run the server held and never ran is skipped as server_down once, the misses stay, and one grey line in its first line's language goes in its thread, none at the top", async () => {
    const fixture = await agentInSlack();
    // Not the default, which a line that lost its language is in.
    await db.execute(
      sql`UPDATE users SET locale = 'ja' WHERE id = ${fixture.ownerId}::uuid`,
    );
    const routine = await routineOf(fixture);
    await pass();
    await sendOutbox();
    const ts = slack.messages[0]?.ts ?? "";
    const runId = await runIdOf(routine.id);
    await db.execute(sql`
      UPDATE routine_runs SET scheduled_at = scheduled_at - interval '11 minutes'
      WHERE id = ${runId}::uuid`);
    expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
    expect(await pass()).toEqual(NOTHING);
    expect(
      await rows(sql`
        SELECT r.state, r.reason, r.missed_count AS missed,
          u.consecutive_misses AS misses
        FROM routine_runs r JOIN routines u ON u.id = r.routine_id
        WHERE r.id = ${runId}::uuid`),
    ).toEqual([
      { state: "skipped", reason: "server_down", missed: 1, misses: 0 },
    ]);
    expect(await triesOf(runId)).toEqual([]);
    expect(await sessionsOf(fixture)).toEqual([]);

    await sendOutbox();
    expect(
      slack.messages.filter((message) => message.threadTs === null).length,
    ).toBe(1);
    const under = slack.messages.filter((message) => message.threadTs === ts);
    expect(under.length).toBe(1);
    expect(under[0]?.text).toContain(
      routineNoticeText("ja", {
        kind: "server_down",
        name: "Monday pull requests",
        count: 1,
      }),
    );
  });

  describe("[Pause] on a run's line", () => {
    const pauser = (bindings = createPostgresSurfaceBindingStore(db)) => {
      const { authorization, channelMembers } = wireAuthorization({
        db,
        apiUrl: slack.url,
        appStore: createPostgresSlackAppStore(db, key),
        secrets: () => createPostgresSecretStore(db, key),
        logger,
      });
      return slackRoutinePauser({
        db,
        secrets: () => createPostgresSecretStore(db, key),
        botApi: createSlackBotApi({ apiUrl: slack.url }),
        authorization,
        channelMembers,
        startChannels: { named: async () => null, botName: async () => null },
        logger,
        agents: createPostgresAgentIdentityStore(db),
        links: createPostgresLinkedAccountStore(db),
        bindings,
        consoleOrigin: null,
      });
    };
    const press = (
      fixture: Fixture,
      routineId: string,
      more: Partial<Parameters<ReturnType<typeof pauser>["pause"]>[0]> = {},
    ) =>
      pauser().pause({
        agentId: fixture.agentId,
        workspaceId: fixture.workspaceId,
        slackAppId: fixture.slackAppId,
        appId: APP_ID,
        teamId: TEAM,
        slackUserId: PERSON,
        channelId: CHANNEL,
        threadTs: "1792800000.000100",
        messageTs: "1792800000.000100",
        routineId,
        ...more,
      });
    const routineNow = async (fixture: Fixture, routineId: string) => {
      const routine = await createPostgresRoutineStore(db).find(
        fixture.workspaceId,
        routineId,
      );
      return [routine?.state, routine?.pausedReason];
    };
    const pauseReceipts = async (routineId: string) =>
      (
        await db
          .select({ operation: schema.receipts.operation })
          .from(schema.receipts)
          .where(
            sql`${schema.receipts.targetRef} -> 'resource' ->> 'id' = ${routineId}`,
          )
      ).map((row) => row.operation);

    test("a person who may start work in the channel pauses the routine, once, with a receipt; its next time does not run", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id)).toBe("paused");
      expect(await routineNow(fixture, routine.id)).toEqual([
        "paused",
        "person",
      ]);
      expect(await press(fixture, routine.id)).toBe("already_paused");
      expect(await pauseReceipts(routine.id)).toEqual(["pause_routine"]);
      expect(await pass()).toEqual(NOTHING);
      expect(await runsOf(routine.id)).toEqual([]);
    });

    test("a Slack account linked to no one is refused, and the routine stays on", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id, { slackUserId: STRANGER })).toBe(
        "refused",
      );
      expect(await routineNow(fixture, routine.id)).toEqual(["on", null]);
      expect(await pauseReceipts(routine.id)).toEqual([]);
    });

    test("a press from another channel by one linked to no one, on another agent's app, or naming no routine of the workspace reaches none", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect([
        await press(fixture, routine.id, {
          channelId: "C0ELSE",
          slackUserId: STRANGER,
        }),
        await press(fixture, routine.id, { agentId: randomUUID() }),
        await press(fixture, randomUUID()),
        await press(fixture, routine.id, { workspaceId: randomUUID() }),
      ]).toEqual(["unavailable", "unavailable", "unavailable", "unavailable"]);
      expect(await routineNow(fixture, routine.id)).toEqual(["on", null]);
    });

    const resume = (
      fixture: Fixture,
      routineId: string,
      more: Partial<Parameters<ReturnType<typeof pauser>["resume"]>[0]> = {},
      by = pauser(),
    ) =>
      by.resume({
        agentId: fixture.agentId,
        workspaceId: fixture.workspaceId,
        slackAppId: fixture.slackAppId,
        appId: APP_ID,
        teamId: TEAM,
        slackUserId: PERSON,
        channelId: CHANNEL,
        threadTs: "1792800000.000200",
        messageTs: "1792800000.000200",
        routineId,
        ...more,
      });

    test("[Turn back on]: the routine's maker turns a paused routine back on, once, with a receipt", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await resume(fixture, routine.id)).toBe("already_on");
      expect(await press(fixture, routine.id)).toBe("paused");
      expect(await resume(fixture, routine.id)).toBe("resumed");
      expect(await routineNow(fixture, routine.id)).toEqual(["on", null]);
      expect(await resume(fixture, routine.id)).toBe("already_on");
      expect(await pauseReceipts(routine.id)).toEqual([
        "pause_routine",
        "resume_routine",
      ]);
      const [resumed] = await db
        .select({ actor: schema.receipts.actor })
        .from(schema.receipts)
        .where(
          sql`${schema.receipts.targetRef} -> 'resource' ->> 'id' = ${routine.id} AND ${schema.receipts.operation} = 'resume_routine'`,
        );
      expect(resumed?.actor).toMatchObject({
        principal: { kind: "user" },
        actor_user_id: fixture.ownerId,
      });
    });

    test("[Turn back on] in a private channel: the press itself says its presser is in the channel", async () => {
      const fixture = await agentInSlack({ privateChannel: true });
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id)).toBe("paused");
      expect(await resume(fixture, routine.id)).toBe("resumed");
      expect(await routineNow(fixture, routine.id)).toEqual(["on", null]);
    });

    test("[Turn back on]: a server error is thrown, not told as a refusal; the routine stays paused", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id)).toBe("paused");
      const failing = pauser({
        ...createPostgresSurfaceBindingStore(db),
        findLiveSlackChannel: async () => {
          throw new SessionServiceError("BACKEND_UNAVAILABLE", "busy");
        },
      });
      await expect(resume(fixture, routine.id, {}, failing)).rejects.toThrow(
        "busy",
      );
      expect(await routineNow(fixture, routine.id)).toEqual([
        "paused",
        "person",
      ]);
    });

    test("[Turn back on] from a Slack account linked to no one is refused as unlinked, judged at each press; the routine stays paused", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id)).toBe("paused");
      expect(await resume(fixture, routine.id, { slackUserId: STRANGER })).toBe(
        "unlinked",
      );
      await db
        .delete(linkedAccounts)
        .where(eq(linkedAccounts.userId, fixture.ownerId));
      expect(await resume(fixture, routine.id)).toBe("unlinked");
      expect(await routineNow(fixture, routine.id)).toEqual([
        "paused",
        "person",
      ]);
      expect(await pauseReceipts(routine.id)).toEqual(["pause_routine"]);
    });

    test("[Turn back on] from a Slack account Slack reported deactivated is refused as inactive, judged at each press; the routine stays paused", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id)).toBe("paused");
      const linkStatus = (status: "stale" | "active") =>
        db
          .update(linkedAccounts)
          .set({ status })
          .where(eq(linkedAccounts.userId, fixture.ownerId));
      await linkStatus("stale");
      expect(await resume(fixture, routine.id)).toBe("inactive");
      expect(await routineNow(fixture, routine.id)).toEqual([
        "paused",
        "person",
      ]);
      await linkStatus("active");
      expect(await resume(fixture, routine.id)).toBe("resumed");
    });

    test("[Turn back on]: an agent manager who did not make the routine turns it on; a linked member who neither made it nor manages the agent is refused", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture, { createdByUserId: null });
      expect(await press(fixture, routine.id)).toBe("paused");
      const memberId = randomUUID();
      await db.insert(users).values({
        id: memberId,
        email: `${memberId}@example.invalid`,
        displayName: "Mo Member",
      });
      await db.insert(memberships).values({
        workspaceId: fixture.workspaceId,
        userId: memberId,
        role: "member",
      });
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId: fixture.workspaceId,
        userId: memberId,
        provider: "slack",
        externalTenant: TEAM,
        externalUserId: STRANGER,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
      expect(await resume(fixture, routine.id, { slackUserId: STRANGER })).toBe(
        "refused",
      );
      expect(await routineNow(fixture, routine.id)).toEqual([
        "paused",
        "person",
      ]);
      expect(await resume(fixture, routine.id)).toBe("resumed");
    });

    test("[Turn back on] from another channel by one linked to no one, or on another agent's app, reaches none; a deleted routine says so", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      expect(await press(fixture, routine.id)).toBe("paused");
      expect([
        await resume(fixture, routine.id, {
          channelId: "C0ELSE",
          slackUserId: STRANGER,
        }),
        await resume(fixture, routine.id, { agentId: randomUUID() }),
      ]).toEqual(["unavailable", "unavailable"]);
      await createPostgresRoutineStore(db).remove(routine.id);
      expect(await resume(fixture, routine.id)).toBe("deleted");
    });

    const completeRunOnItsLine = async (routineId: string) => {
      await pass();
      await sendOutbox();
      await pass();
      await db.update(schema.turns).set({ status: "completed" });
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      expect(await runsOf(routineId)).toMatchObject([{ state: "ended" }]);
      return slack.messages[0]?.ts ?? "";
    };

    test("the line of a run that is over is edited once: how it came out where [Pause] was", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      const ts = await completeRunOnItsLine(routine.id);
      await sendOutbox();
      await sendOutbox();
      expect(slack.updates.map((u) => [u.channelId, u.ts])).toEqual([
        [CHANNEL, ts],
      ]);
      const blocks = JSON.stringify(slack.updates[0]?.blocks);
      expect(blocks).not.toContain("routine.pause");
      expect(blocks).toContain(
        SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE].routineRunEnded,
      );
    });

    test("a run whose line Slack takes no edit of is over all the same, and the [Pause] left on it changes nothing", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      slack.failures.set("chat.update", "message_not_found");
      const ts = await completeRunOnItsLine(routine.id);
      expect(await press(fixture, routine.id, { messageTs: ts })).toBe(
        "run_over",
      );
      expect(await routineNow(fixture, routine.id)).toEqual(["on", null]);
      expect(await pauseReceipts(routine.id)).toEqual([]);
    });

    test("after a run is over, the [Pause] on the next run's line still pauses the routine", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      const over = await completeRunOnItsLine(routine.id);
      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      const ts =
        slack.messages.filter((message) => message.threadTs === null).pop()
          ?.ts ?? "";
      expect(ts).not.toBe(over);
      expect(await press(fixture, routine.id, { messageTs: ts })).toBe(
        "paused",
      );
    });

    test("a deleted routine says so", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture);
      await createPostgresRoutineStore(db).remove(routine.id);
      expect(await press(fixture, routine.id)).toBe("deleted");
    });

    test("a press on the run's line in the thread a routine was made in pauses it like one at the top of the channel", async () => {
      const fixture = await agentInSlack();
      const routine = await routineOf(fixture, {
        threadTs: "1792700000.000900",
      });
      await pass();
      await sendOutbox();
      const [line] = slack.messages;
      expect(line?.threadTs).toBe("1792700000.000900");
      expect(
        await press(fixture, routine.id, { messageTs: line?.ts ?? "" }),
      ).toBe("paused");
      expect(await routineNow(fixture, routine.id)).toEqual([
        "paused",
        "person",
      ]);
    });
  });

  // A routine made in a thread works in that thread: its line goes there, its
  // turn joins the session the thread holds, and it opens one only when the
  // thread holds none.
  describe("made in a thread", () => {
    const THREAD = "1792700000.000900";
    const inThread = (
      fixture: Fixture,
      more: Partial<RoutineCreateInput> = {},
    ) => routineOf(fixture, { threadTs: THREAD, ...more });

    /** The session's turns, oldest first, with who asked for each. */
    const turnsOf = (sessionId: string) =>
      db
        .select({
          sequence: schema.turns.sequence,
          requesterKind: schema.turns.requesterKind,
          requesterId: schema.turns.requesterId,
          status: schema.turns.status,
        })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, sessionId))
        .orderBy(schema.turns.sequence);

    /** The routine's first run, its turn over: the session it left in the thread. */
    const firstRunOver = async (fixture: Fixture) => {
      await pass();
      await sendOutbox();
      await pass();
      const [session] = await sessionsOf(fixture);
      const sessionId = session?.id ?? "";
      await db
        .update(schema.turns)
        .set({ status: "completed" })
        .where(eq(schema.turns.sessionId, sessionId));
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
      // The finished turn's own line in the thread, sent before what follows.
      await sendOutbox();
      return sessionId;
    };

    /** A person's turn in the session, after the routine's, as it stands. */
    const personsTurn = (sessionId: string, status: string) =>
      db.execute(sql`
        INSERT INTO turns (session_id, sequence, message, status)
        VALUES (${sessionId}::uuid, 2, 'and the summary', ${status})`);

    test("a thread whose first message Slack no longer has: each time is skipped as place_unreachable with no line, and the third pauses the routine with one line at the top of its channel", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture, {
        threadTs: "1792700000.000500",
      });
      for (const time of [1, 2, 3]) {
        if (time > 1) await dueAgain(routine.id);
        expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      }
      expect(
        (await runsOf(routine.id)).map((run) => [run.state, run.reason]),
      ).toEqual([
        ["skipped", "place_unreachable"],
        ["skipped", "place_unreachable"],
        ["skipped", "place_unreachable"],
      ]);
      expect(await noticesOf(routine.id)).toEqual([]);
      expect(await sessionsOf(fixture)).toEqual([]);
      expect(
        await createPostgresRoutineStore(db).find(
          fixture.workspaceId,
          routine.id,
        ),
      ).toMatchObject({
        state: "paused",
        pausedReason: "misses",
        consecutiveMisses: 3,
      });
      await sendOutbox();
      expect(
        slack.messages.map((message) => [message.channelId, message.threadTs]),
      ).toEqual([[CHANNEL, null]]);
    });

    test("with no work in the thread: the run's line goes in the thread and not at the top of the channel, and a session opens under the thread's link, as the run's first turn", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);

      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(
        slack.messages.map((message) => [message.channelId, message.threadTs]),
      ).toEqual([[CHANNEL, THREAD]]);
      const [line] = slack.messages;
      expect(line?.text).toContain("Monday pull requests");

      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect(await pass()).toEqual(NOTHING);
      const made = await sessionsOf(fixture);
      expect(made.length).toBe(1);
      const sessionId = made[0]?.id ?? "";
      expect(
        await db
          .select({
            sessionId: sessionLinks.sessionId,
            surfaceRef: sessionLinks.surfaceRef,
            threadId: sessionLinks.threadId,
            openedByTs: sessionLinks.openedByTs,
            createdBy: sessionLinks.createdBy,
          })
          .from(sessionLinks)
          .where(eq(sessionLinks.workspaceId, fixture.workspaceId)),
      ).toEqual([
        {
          sessionId,
          surfaceRef: formatSurfaceRef(CHANNEL, THREAD),
          threadId: THREAD,
          openedByTs: line?.ts ?? "",
          createdBy: null,
        },
      ]);
      expect(await runsOf(routine.id)).toMatchObject([
        {
          state: "open",
          noticeTs: line?.ts,
          sessionId,
          turnSequence: 1,
          sessionTokensAtStart: 0,
        },
      ]);
      expect(await turnsOf(sessionId)).toMatchObject([
        { sequence: 1, requesterKind: "routine", requesterId: routine.id },
      ]);
      expect(await sharingOf(fixture)).toEqual([
        { scope: null, under: "channel", channelId: CHANNEL, teamId: TEAM },
      ]);
    });

    test("a budget that refuses three times in a row: the third pauses it for misses and its one line goes in the thread, not at the top of the channel, calling its maker once", async () => {
      const fixture = await agentInSlack({ budgetUsd: "spent" });
      await db.execute(
        sql`UPDATE users SET locale = 'en' WHERE id = ${fixture.ownerId}::uuid`,
      );
      const routine = await inThread(fixture);
      const store = createPostgresRoutineStore(db);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(await store.find(fixture.workspaceId, routine.id)).toMatchObject({
        state: "on",
        consecutiveMisses: 2,
      });

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
      expect(await store.find(fixture.workspaceId, routine.id)).toMatchObject({
        state: "paused",
        pausedReason: "misses",
        consecutiveMisses: 3,
      });
      await dueAgain(routine.id);
      expect(await pass()).toEqual(NOTHING);

      const third = (await runsOf(routine.id)).at(-1);
      expect(
        await db
          .select({
            channelId: schema.slackOutbox.channelId,
            threadTs: schema.slackOutbox.threadTs,
            dedupeKey: schema.slackOutbox.dedupeKey,
          })
          .from(schema.slackOutbox)
          .where(sql`${schema.slackOutbox.dedupeKey} LIKE 'routine-paused:%'`),
      ).toEqual([
        {
          channelId: CHANNEL,
          threadTs: THREAD,
          dedupeKey: routinePausedKey(third?.id ?? ""),
        },
      ]);
      await sendOutbox();
      expect(
        slack.messages.map((message) => [
          message.channelId,
          message.threadTs,
          message.text,
        ]),
      ).toEqual([
        [
          CHANNEL,
          THREAD,
          routineNoticeText("en", {
            kind: "budget_short",
            name: "Monday pull requests",
            once: false,
          }),
        ],
        [
          CHANNEL,
          THREAD,
          routineNoticeText("en", {
            kind: "paused_itself",
            name: "Monday pull requests",
            cause: "missed",
            count: 3,
            mentionUserIds: [PERSON],
          }),
        ],
      ]);
    });

    test("T2: its next run is one try in the thread's line that the server hands to the session there with no model: route_to_task decided, routed, no call and no permit", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      await dueAgain(routine.id);
      await pass();
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });

      const [first, second] = await rows<{ id: string }>(sql`
        SELECT id::text AS id FROM routine_runs
        WHERE routine_id = ${routine.id}::uuid ORDER BY scheduled_at`);
      expect(await triesOf(first?.id ?? "")).toMatchObject([
        { attempt: 1, decision: "spawn_task", effect: "opened" },
      ]);
      expect(await triesOf(second?.id ?? "")).toMatchObject([
        {
          attempt: 1,
          line: "ended",
          origin: "routine_run",
          state: "decided",
          decision: "route_to_task",
          effect: "routed",
          requesterKind: "routine",
          requesterId: routine.id,
          calls: 0,
          permits: 0,
        },
      ]);
      expect((await turnsOf(sessionId)).length).toBe(2);
    });

    test("T3: a person's turn queued in the thread's line before the run goes first: the run's try waits behind it, and opens the thread's session once that turn has left the line", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      await pass();
      await sendOutbox();
      const ahead = await turnWaiting(
        { ...routine, ts: THREAD },
        fixture.ownerId,
      );
      expect(await pass()).toEqual(NOTHING);
      const runId = await runIdOf(routine.id);
      expect(await triesOf(runId)).toMatchObject([
        { attempt: 1, line: "queued", state: "running", decision: null },
      ]);
      expect(await sessionsOf(fixture)).toEqual([]);

      await db.execute(sql`
        UPDATE conversation_turns SET state = 'no_decision',
          end_reason = 'not_taken', ended_at = now()
        WHERE id = ${ahead}::uuid`);
      await db.execute(sql`
        UPDATE conversation_turn_queue SET state = 'ended',
          outcome = '{"outcome":"failed","reason":"not_taken"}'::jsonb,
          ended_at = now(), turn_nonce = NULL, turn_ciphertext = NULL
        WHERE turn_id = ${ahead}::uuid`);
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect(await triesOf(runId)).toMatchObject([
        {
          attempt: 1,
          state: "decided",
          decision: "spawn_task",
          effect: "opened",
        },
      ]);
      expect((await sessionsOf(fixture)).length).toBe(1);
    });

    test("T11: two routines made in one thread due at once go in the thread's line in turn: the first opens the thread's session and the second hands its input to it, one session, a turn each", async () => {
      const fixture = await agentInSlack();
      const first = await inThread(fixture, { nextRunAt: Date.now() - 2_000 });
      const second = await inThread(fixture, {
        name: "Friday pull requests",
        nextRunAt: Date.now() - 1_000,
      });
      expect(await pass()).toEqual({ ...NOTHING, opened: 2 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 2 });
      expect(await pass()).toEqual(NOTHING);

      const made = await sessionsOf(fixture);
      expect(made.length).toBe(1);
      const sessionId = made[0]?.id ?? "";
      expect(await triesOf(await runIdOf(first.id))).toMatchObject([
        { decision: "spawn_task", effect: "opened" },
      ]);
      expect(await triesOf(await runIdOf(second.id))).toMatchObject([
        { decision: "route_to_task", effect: "routed" },
      ]);
      expect(await turnsOf(sessionId)).toMatchObject([
        { sequence: 1, requesterKind: "routine", requesterId: first.id },
        { sequence: 2, requesterKind: "routine", requesterId: second.id },
      ]);
    });

    test("its next run adds one turn to the session the thread holds, however often the step runs: one session, one link, a turn a run, what the session had spent noted as the run's start", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      await db
        .update(schema.sessions)
        .set({ providerTokens: 4_200 })
        .where(eq(schema.sessions.id, sessionId));

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      expect(await pass()).toEqual(NOTHING);
      expect((await turnsOf(sessionId)).length).toBe(1);
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect(await pass()).toEqual(NOTHING);

      expect((await sessionsOf(fixture)).map((session) => session.id)).toEqual([
        sessionId,
      ]);
      expect(
        (
          await db
            .select({ id: sessionLinks.id })
            .from(sessionLinks)
            .where(eq(sessionLinks.workspaceId, fixture.workspaceId))
        ).length,
      ).toBe(1);
      expect(await turnsOf(sessionId)).toEqual([
        {
          sequence: 1,
          requesterKind: "routine",
          requesterId: routine.id,
          status: "completed",
        },
        {
          sequence: 2,
          requesterKind: "routine",
          requesterId: routine.id,
          status: "queued",
        },
      ] as never);
      expect(await runsOf(routine.id)).toMatchObject([
        { state: "ended", sessionId, turnSequence: 1 },
        {
          state: "open",
          sessionId,
          turnSequence: 2,
          sessionTokensAtStart: 4_200,
        },
      ]);
      // Both runs' lines are in the thread; nothing is at the top.
      expect(
        slack.messages.filter((message) => message.threadTs === null),
      ).toEqual([]);

      // The second run ends on its own turn, whatever the first was.
      await db
        .update(schema.turns)
        .set({ status: "completed" })
        .where(eq(schema.turns.sessionId, sessionId));
      expect(await pass()).toEqual({ ...NOTHING, ended: 1 });
    });

    test("a run that joins the session its thread holds leaves the session's name as it was", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      const named = { title: "Release notes, as Dana named them" };
      await db
        .update(schema.sessions)
        .set(named)
        .where(eq(schema.sessions.id, sessionId));

      await dueAgain(routine.id);
      await pass();
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect((await turnsOf(sessionId)).length).toBe(2);
      expect(
        await db
          .select({ title: schema.sessions.title })
          .from(schema.sessions)
          .where(eq(schema.sessions.id, sessionId)),
      ).toEqual([named]);
    });

    test("a person's turn that is still queued or running stops nothing: the run's turn takes its place behind it", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      await personsTurn(sessionId, "running");

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect(
        (await turnsOf(sessionId)).map((turn) => [
          turn.sequence,
          turn.requesterKind,
        ]),
      ).toEqual([
        [1, "routine"],
        [2, null],
        [3, "routine"],
      ]);
      expect((await runsOf(routine.id)).at(-1)).toMatchObject({
        state: "open",
        sessionId,
        turnSequence: 3,
      });
    });

    const stopped: [string, (sessionId: string) => Promise<unknown>][] = [
      [
        "a person paused it",
        (sessionId) =>
          db
            .update(schema.sessions)
            .set({ admissionState: "paused" })
            .where(eq(schema.sessions.id, sessionId)),
      ],
      [
        "it is paused for heavy token use",
        (sessionId) =>
          db
            .update(schema.sessions)
            .set({ admissionState: "paused", pauseReason: "heavy_token_use" })
            .where(eq(schema.sessions.id, sessionId)),
      ],
      [
        "it is paused until someone answers",
        (sessionId) =>
          db
            .update(schema.sessions)
            .set({ admissionState: "paused", pauseReason: "awaiting_input" })
            .where(eq(schema.sessions.id, sessionId)),
      ],
      [
        "it is stopped",
        (sessionId) =>
          db
            .update(schema.sessions)
            .set({ admissionState: "stopped" })
            .where(eq(schema.sessions.id, sessionId)),
      ],
      [
        "a person's turn waits on an answer",
        (sessionId) => personsTurn(sessionId, "needs_input"),
      ],
      [
        "a person's turn was cut off",
        (sessionId) => personsTurn(sessionId, "interrupted"),
      ],
      [
        "the end of a person's turn is not known",
        (sessionId) => personsTurn(sessionId, "outcome_unknown"),
      ],
    ];
    test("while the work in the thread is stopped, whichever way, the time is recorded skipped as thread_work_stopped and counts, with no line and no turn; the next one after it runs", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      // A line reaches Slack as a row of the outbox, so the rows are counted for
      // each way and the outbox, the slowest step here, is sent once after all.
      const queued = async () =>
        (await db.select().from(schema.slackOutbox)).length;
      const lines = slack.messages.length;
      for (const [what, stop] of stopped) {
        await stop(sessionId);
        const rows = await queued();
        const turns = (await turnsOf(sessionId)).length;

        await dueAgain(routine.id);
        expect(await pass(), what).toEqual({ ...NOTHING, skipped: 1 });
        expect(await pass(), what).toEqual(NOTHING);
        const { misses, runs } = await stateOf(fixture, routine.id);
        expect([misses, runs.at(-1)], what).toEqual([
          1,
          ["skipped", "thread_work_stopped"],
        ]);
        expect(await queued(), what).toBe(rows);
        expect((await turnsOf(sessionId)).length, what).toBe(turns);

        // As it was before the stop, for the next one to stop it alone.
        await db
          .update(schema.sessions)
          .set({ admissionState: "active", pauseReason: null })
          .where(eq(schema.sessions.id, sessionId));
        await db.execute(sql`
          DELETE FROM turns
          WHERE session_id = ${sessionId}::uuid AND sequence = 2`);
        await db.execute(sql`
          UPDATE routines SET consecutive_misses = 0
          WHERE id = ${routine.id}::uuid`);
      }
      await sendOutbox();
      expect(slack.messages.slice(lines)).toEqual([]);
      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
    });

    const unreachable: [
      string,
      (sessionId: string, fixture: Fixture) => Promise<unknown>,
      string[],
    ][] = [
      [
        "link was revoked",
        (_sessionId, fixture) =>
          db
            .update(sessionLinks)
            .set({ revokedAt: new Date() })
            .where(eq(sessionLinks.workspaceId, fixture.workspaceId)),
        [],
      ],
      [
        "session is shared with its maker alone",
        (sessionId, fixture) =>
          db.insert(schema.sessionShares).values({
            sessionId,
            ownerId: fixture.workspaceId,
            workspaceId: fixture.workspaceId,
            scope: "private",
          }),
        // The thread's own line that the session ended there, not the run's.
        [SLACK_NOTICE_MESSAGES.en.threadEndedHere],
      ],
    ];
    test.each(unreachable)(
      "a thread whose %s cannot be reached: skipped as place_unreachable, with no line of the run's and no turn",
      async (_what, change, said) => {
        const fixture = await agentInSlack();
        const routine = await inThread(fixture);
        const sessionId = await firstRunOver(fixture);
        const lines = slack.messages.length;
        await change(sessionId, fixture);

        await dueAgain(routine.id);
        expect(await pass()).toEqual({ ...NOTHING, skipped: 1 });
        await sendOutbox();
        expect(await stateOf(fixture, routine.id)).toEqual({
          misses: 1,
          runs: [
            ["ended", null],
            ["skipped", "place_unreachable"],
          ],
        });
        expect(slack.messages.slice(lines).map(({ text }) => text)).toEqual(
          said,
        );
        expect((await turnsOf(sessionId)).length).toBe(1);
      },
    );

    test("once its session left the thread, the next run opens a new session there", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      await db.insert(schema.sessionShares).values({
        sessionId,
        ownerId: fixture.workspaceId,
        workspaceId: fixture.workspaceId,
        scope: "private",
      });
      await sendOutbox();

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect((await turnsOf(sessionId)).length).toBe(1);
      expect((await sessionsOf(fixture)).length).toBe(2);
    });

    test("once its session was stopped on a deleted message, the next run opens a new session there", async () => {
      const fixture = await agentInSlack();
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      await db
        .update(schema.sessions)
        .set({ admissionState: "stopped", sourceDeletedAt: new Date() })
        .where(eq(schema.sessions.id, sessionId));

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect((await turnsOf(sessionId)).length).toBe(1);
      expect((await sessionsOf(fixture)).length).toBe(2);
    });

    test("in a private channel the routine's run passes its own channel's door: its next run adds its turn to the session behind it", async () => {
      const fixture = await agentInSlack({ privateChannel: true });
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      expect(await sharingOf(fixture)).toEqual([
        {
          scope: "private_channel",
          under: "channel",
          channelId: CHANNEL,
          teamId: TEAM,
        },
      ]);

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect(
        (await turnsOf(sessionId)).map((turn) => [
          turn.sequence,
          turn.requesterKind,
          turn.requesterId,
        ]),
      ).toEqual([
        [1, "routine", routine.id],
        [2, "routine", routine.id],
      ]);
      expect((await sessionsOf(fixture)).length).toBe(1);
    });

    test("in a private channel a routine whose maker left runs on in its thread: its next run adds its turn to the session", async () => {
      const fixture = await agentInSlack({ privateChannel: true });
      const routine = await inThread(fixture);
      const sessionId = await firstRunOver(fixture);
      const listed = slack.conversations.find(
        (channel) => channel.id === CHANNEL,
      );
      if (listed === undefined) throw new Error("no channel");
      listed.people = [];
      // Slack's list is kept a while: a leave voids it, as its event does.
      await createPostgresChannelMemberStore(db).forget(
        fixture.installationId,
        CHANNEL,
      );

      await dueAgain(routine.id);
      expect(await pass()).toEqual({ ...NOTHING, opened: 1 });
      await sendOutbox();
      expect(await pass()).toEqual({ ...NOTHING, started: 1 });
      expect((await turnsOf(sessionId)).length).toBe(2);
    });
  });
});

describe.each(ENGINES)(
  "a budget line for a home channel no one heard who shares (%s)",
  (engine) => {
    useDatabase(engine);

    /** An agent at 80% of its budget, not yet told in its quiet home channel. */
    async function atLine() {
      const fixture = await agentInSlack();
      await db
        .update(surfaceBindings)
        .set({ home: true })
        .where(eq(surfaceBindings.id, fixture.bindingId));
      const account = randomUUID();
      await db.execute(sql`
      INSERT INTO budget_accounts (id, workspace_id, owner_kind, owner_id, period_start)
      VALUES (${account}, ${fixture.workspaceId}, 'agent', ${fixture.agentId},
        (date_trunc('month', clock_timestamp() AT TIME ZONE 'UTC'))::date)`);
      await db.execute(sql`
      INSERT INTO agent_budget_alerts (account_id, line, workspace_id, limit_usd)
      VALUES (${account}, 80, ${fixture.workspaceId}, 1000000)`);
      return async () => {
        const lines = await db
          .select({
            status: schema.slackOutbox.status,
            code: schema.slackOutbox.errorCode,
          })
          .from(schema.slackOutbox)
          .where(eq(schema.slackOutbox.kind, "budget_notice"));
        const [home] = await db
          .select({
            shared: surfaceBindings.externalShared,
            heardAt: surfaceBindings.externalSharedAt,
          })
          .from(surfaceBindings)
          .where(eq(surfaceBindings.id, fixture.bindingId));
        return {
          posted: slack.messages.map((message) => message.channelId),
          lines,
          heard: home?.heardAt == null ? null : home.shared,
        };
      };
    }

    test.each([
      ["not shared, so it goes", {}, [CHANNEL], "sent", null, false],
      ["shared", { isExtShared: true }, [], "failed", "channel_shared", true],
      [
        "another organization invited",
        { isPendingExtShared: true },
        [],
        "failed",
        "channel_shared",
        true,
      ],
    ])(
      "Slack is asked as the line goes out, and its answer is kept: %s",
      async (_what, channel, posted, status, code, heard) => {
        const state = await atLine();
        slack.channels.set(CHANNEL, channel);
        await sendOutbox();
        await sendOutbox();
        expect(await state()).toEqual({
          posted,
          lines: [{ status: status as "sent" | "failed", code }],
          heard,
        });
      },
    );

    test("while Slack does not say, the line is neither sent nor kept as sent; the next try asks again, and it goes once", async () => {
      const state = await atLine();
      slack.failures.set("conversations.info", "fatal_error");
      await sendOutbox();
      expect(await state()).toEqual({
        posted: [],
        lines: [{ status: "pending", code: "sharing_unconfirmed" }],
        heard: null,
      });
      slack.failures.clear();
      await db.execute(sql`UPDATE slack_outbox SET next_attempt_at = now()`);
      await sendOutbox();
      await sendOutbox();
      expect(await state()).toEqual({
        posted: [CHANNEL],
        lines: [{ status: "sent", code: null }],
        heard: false,
      });
    });
  },
);

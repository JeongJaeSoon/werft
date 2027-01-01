import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  sessionEventPayloadSchema,
  TURN_BUDGET_EXCEEDED_REASON,
} from "@werft-ai/contracts";
import type { ProviderUsage } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, asc, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createProviderExchangeLedger,
} from "./index.ts";
import { saveBudgetLimit } from "./limits/budget-accounts.ts";
import {
  budgetAccountRefused,
  budgetChoiceOfCall,
  recordBudgetAccountRefusal,
  recordInstallationHostsHeld,
  recordSessionLimitRefusal,
  sessionLimitRefused,
} from "./limits/exchange-budget.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentAdmins,
  agentReleases,
  attempts,
  events,
  installationConfig,
  linkedAccounts,
  memberships,
  memberTeams,
  sessionLinks,
  sessions,
  slackApps,
  slackInstallations,
  turns,
  users,
} from "./schema.ts";
import { budgetEnded } from "./sessions/budget-ended.ts";
import { createPostgresInstallationConfigStore } from "./sessions/installation-config.ts";
import { createPostgresSlackOutboxStore } from "./surface/slack-outbox.ts";
import { writeAllowRules } from "./testing/allow-rules.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { insertInstallationManager } from "./testing/installation-manager.ts";
import { releaseSpecColumns, TEST_CONNECTION_ID } from "./testing/spec-pins.ts";

const managerId = crypto.randomUUID();
let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  // Only the rows the refusal reads; their foreign keys are not under test.
  await client.exec("SET session_replication_role = replica");
  db = drizzle(client, { schema }) as unknown as Database;
  await insertInstallationManager(db, WORKSPACE, managerId);
});

afterEach(async () => {
  await client.close();
});

/**
 * Runs `then` with the database's clock_timestamp() standing at `iso`: a
 * clock_timestamp() on the search path ahead of pg_catalog's.
 */
async function at<T>(iso: string, then: () => Promise<T>): Promise<T> {
  const path = (await client.query<{ search_path: string }>("SHOW search_path"))
    .rows[0]?.search_path;
  await client.exec(`CREATE SCHEMA IF NOT EXISTS frozen_clock;
    CREATE OR REPLACE FUNCTION frozen_clock.clock_timestamp()
      RETURNS timestamptz LANGUAGE sql VOLATILE
      AS 'SELECT current_setting(''frozen_clock.at'')::timestamptz';
    SET frozen_clock.at = '${iso}';
    SET search_path = ${path}, frozen_clock, pg_catalog`);
  try {
    return await then();
  } finally {
    await client.exec(`SET search_path = ${path}`);
  }
}

/** The 1st after today in `zone`: the day a refusal recorded now lifts on. */
function nextFirstIn(zone: string): string {
  const [year, month] = new Date()
    .toLocaleDateString("en-CA", { timeZone: zone })
    .split("-")
    .map(Number);
  return new Date(Date.UTC(year ?? 0, month ?? 0, 1))
    .toISOString()
    .slice(0, 10);
}
const NEXT_UTC_FIRST = nextFirstIn("UTC");

const WORKSPACE = "00000000-0000-4000-8000-0000000000c2";
const RESERVE: ProviderUsage = {
  model: "gpt-5.5",
  inputTokens: 1_200,
  outputTokens: 32_768,
  cacheCreationInputTokens: 0,
  cacheCreation1hInputTokens: 0,
  cacheReadInputTokens: 0,
  speed: "standard",
  inferenceGeo: "unknown",
  webSearchRequests: 0,
  webFetchRequests: 0,
  codeExecutionRequests: 0,
  estimated: true,
};

/**
 * A session whose first turn a person asked for (locale ko), run by one
 * attempt, and, unless `link` is false, a live Slack thread for it in
 * `channel` (C1). The person's Slack account is `slackUser` (U1), or none.
 */
async function threaded(
  options: {
    link?: false | { muted?: boolean };
    channel?: string;
    slackUser?: string | null;
  } = {},
) {
  const teamId = crypto.randomUUID();
  const agentId = crypto.randomUUID();
  const userId = crypto.randomUUID();
  const sessionId = crypto.randomUUID();
  const attemptId = `att-${crypto.randomUUID()}`;
  await db.insert(memberTeams).values({
    id: teamId,
    workspaceId: WORKSPACE,
    name: `team-${teamId.slice(0, 8)}`,
  });
  await fixtureAgent(db, {
    id: agentId,
    workspaceId: WORKSPACE,
    managingTeamId: teamId,
    slug: `a-${agentId.slice(0, 8)}`,
    name: "agent",
  });
  await db.insert(users).values({
    id: userId,
    email: `${userId}@example.invalid`,
    passwordHash: "argon2id$placeholder",
    displayName: "ko",
    locale: "ko",
  });
  // The release names the agent the session's calls are charged to.
  await db.insert(agentReleases).values({
    id: `rel-${agentId}`,
    agentId,
    versionId: crypto.randomUUID(),
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: [],
  });
  await db.insert(sessions).values({
    id: sessionId,
    ownerId: "owner-refusal",
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    workspaceId: WORKSPACE,
    agentReleaseId: `rel-${agentId}`,
  });
  await db.insert(attempts).values({
    id: attemptId,
    sessionId,
    executionId: `exec-${attemptId}`,
    leaseEpoch: 1,
    executionGeneration: 1,
    authRevision: 1,
    state: "running",
    leaseExpiresAt: new Date("2030-01-01T00:00:00Z"),
  });
  let linkId: string | null = null;
  if (options.link !== false) {
    const appRowId = crypto.randomUUID();
    const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
    const installationId = crypto.randomUUID();
    linkId = crypto.randomUUID();
    await db.insert(slackApps).values({
      id: appRowId,
      workspaceId: WORKSPACE,
      kind: "agent",
      agentId,
      state: "created",
      appId,
      clientId: `1.${appRowId.slice(0, 8)}`,
      redirectUrl: "https://example.invalid/slack/callback",
      botTokenRef: `slack_app:${appRowId}/slack_bot_token`,
      eventsState: "verified",
      eventsUrl: "https://example.invalid/slack/events",
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: WORKSPACE,
      appId,
      teamId: "T1",
    });
    await db.insert(sessionLinks).values({
      id: linkId,
      workspaceId: WORKSPACE,
      ownerId: "owner-refusal",
      sessionId,
      installationId,
      surfaceBindingId: crypto.randomUUID(),
      surfaceRef: options.channel ?? "C1",
      channelId: options.channel ?? "C1",
      threadId: "1730000000.000100",
      openedByTs: "1730000000.000100",
      agentId,
      releaseId: `rel-${agentId}`,
      createdBy: userId,
      muted: options.link?.muted ?? false,
    });
    const slackUser =
      options.slackUser === undefined ? "U1" : options.slackUser;
    if (slackUser !== null) {
      await db.insert(linkedAccounts).values({
        id: crypto.randomUUID(),
        workspaceId: WORKSPACE,
        userId,
        provider: "slack",
        externalTenant: "T1",
        externalUserId: slackUser,
        verifiedVia: "slack_oidc",
        verifiedAt: new Date("2026-11-01T00:00:00Z"),
      });
    }
  }
  let sequence = 0;
  /**
   * Ends the running turn, if any (failed, as a refused turn ends, or
   * completed), and starts the person's next one.
   */
  async function run(end: "failed" | "completed" = "failed") {
    await db
      .update(turns)
      .set({ status: end, endedAt: new Date() })
      .where(and(eq(turns.sessionId, sessionId), eq(turns.status, "running")));
    sequence += 1;
    const [turn] = await db
      .insert(turns)
      .values({
        sessionId,
        sequence,
        message: `turn ${sequence}`,
        status: "running",
        attemptId,
        actorId: userId,
        requesterKind: "user",
        requesterId: userId,
        requesterAuth: {
          method: "web_session",
          web_session_id: crypto.randomUUID(),
        },
      })
      .returning({ id: turns.id });
    return turn?.id ?? 0;
  }
  return { sessionId, attemptId, teamId, agentId, userId, linkId, run };
}

/** The proxy's open of a call, as the authorizer passes it on. */
async function open(who: { sessionId: string; attemptId: string }) {
  const ids = {
    exchangeId: crypto.randomUUID(),
    sessionId: who.sessionId,
    attemptId: who.attemptId,
  };
  const { choice: budget, turnId } = await budgetChoiceOfCall(db, ids);
  const call = { ...ids, reserve: RESERVE };
  const opened = await createProviderExchangeLedger(db, {
    admits: async () => () => true,
  }).open(budget === undefined ? call : { ...call, budget });
  return { opened, turnId };
}

async function refusalEvents(sessionId: string) {
  return db
    .select({ turnId: events.turnId, payload: events.payload })
    .from(events)
    .where(and(eq(events.sessionId, sessionId), eq(events.type, "error")))
    .orderBy(asc(events.id));
}

/** The session's ended turns its thread is owed an answer for, and their refusals. */
async function owed(sessionId: string) {
  return (await createPostgresSlackOutboxStore(db).unansweredTurns(50))
    .filter((turn) => turn.sessionId === sessionId)
    .map(({ turnId, state, budgetRefusal }) => ({
      turnId,
      state,
      budgetRefusal,
    }));
}

/** Opens a call the agent's limit refuses, and records it as the authorizer does. */
async function refusedFor(who: { sessionId: string; attemptId: string }) {
  const { opened, turnId } = await open(who);
  if (opened.outcome !== "budget_exceeded" || opened.by !== "account") {
    throw new Error(`not an account's refusal: ${JSON.stringify(opened)}`);
  }
  return recordBudgetAccountRefusal(db, {
    sessionId: who.sessionId,
    attemptId: who.attemptId,
    turnId,
    owner: opened.owner,
    ...(opened.reserveCostUsd === undefined
      ? {}
      : { reserveCostUsd: opened.reserveCostUsd }),
    ...(opened.budgetLeftUsd === undefined
      ? {}
      : { budgetLeftUsd: opened.budgetLeftUsd }),
    ...(opened.budgetHeld ? { budgetHeld: true } : {}),
  });
}

/** Records a refusal of the turn the call was chosen for, as the authorizer does. */
const refuse = (
  who: { sessionId: string; attemptId: string },
  turnId: string | null,
  owner: "user" | "team" | "agent" | null = "user",
) =>
  recordBudgetAccountRefusal(db, {
    sessionId: who.sessionId,
    attemptId: who.attemptId,
    turnId,
    owner,
  });

test("a turn refused over a budget of 0 is owed an answer with what the person is to the agent and whom to ask; a guest, someone who left and a channel shared or not known to be the workspace's alone get none of it", async () => {
  const who = await threaded();
  await db
    .insert(memberships)
    .values({ workspaceId: WORKSPACE, userId: who.userId, role: "member" });
  await who.run();
  expect(
    await recordBudgetAccountRefusal(db, {
      ...who,
      turnId: "1",
      owner: "agent",
      budgetZero: true,
    }),
  ).toBe("recorded");
  await who.run();
  const read = async () => {
    const [turn] = (
      await createPostgresSlackOutboxStore(db).unansweredTurns(50)
    ).filter((owedTurn) => owedTurn.turnId === 1);
    expect(turn?.budgetRefusal?.zero).toBe(true);
    tellable = turn?.budgetTellable;
    return turn?.budgetZeroReader;
  };
  // Beside it, whether the thread may be told that too little is left.
  let tellable: boolean | undefined;
  const member = { owners: ["Owner"], more_owners: 0, role: "member" };
  const sharing = (shared: boolean) =>
    client.query(
      "UPDATE surface_bindings SET external_shared = $1, external_shared_at = now()",
      [shared],
    );
  // Connected, its sharing never heard.
  await client.query(
    `INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
       installation_id, external_surface_id, surface_kind, mode,
       ceiling_actions, ceiling_disclosure, status)
     SELECT gen_random_uuid(), workspace_id, agent_id, 'slack', installation_id,
       channel_id, 'public_channel', 'on', '{}', 'full', 'ready'
     FROM session_links`,
  );
  expect(await read()).toBeNull();
  expect(tellable).toBe(false);
  await sharing(false);
  expect(await read()).toEqual(member as never);

  await db.insert(agentAdmins).values({
    workspaceId: WORKSPACE,
    agentId: who.agentId,
    userId: who.userId,
  });
  expect(await read()).toEqual({ ...member, role: "agent_manager" } as never);

  const setKind = (kind: string) =>
    client.query(
      "UPDATE turns SET requester_auth = jsonb_set(requester_auth, '{slack_user_kind}', to_jsonb($1::text))",
      [kind],
    );
  await setKind("guest");
  expect(await read()).toBeNull();
  await setKind("member");
  expect(await read()).not.toBeNull();

  await sharing(true);
  expect(await read()).toBeNull();
  expect(tellable).toBe(false);
  await sharing(false);
  expect(await read()).not.toBeNull();
  expect(tellable).toBe(true);
  await setKind("guest");
  await read();
  expect(tellable).toBe(false);
  await setKind("member");
  // Connected to the agent no more: who reads the channel is not known.
  await client.query(
    "UPDATE surface_bindings SET status = 'revoked', revoked_at = now()",
  );
  expect(await read()).toBeNull();
  expect(tellable).toBe(false);
  // A DM with the bot is connected by none.
  await client.query("UPDATE session_links SET channel_id = 'D1'");
  expect(await read()).not.toBeNull();
  expect(tellable).toBe(true);

  await db
    .update(memberships)
    .set({ disabledAt: new Date() })
    .where(eq(memberships.userId, who.userId));
  expect(await read()).toBeNull();
});

test("a turn refused over a budget used up, not 0, also says who is reading, for the budget page's link", async () => {
  const who = await threaded();
  await db
    .insert(memberships)
    .values({ workspaceId: WORKSPACE, userId: who.userId, role: "member" });
  await who.run();
  expect(
    await recordBudgetAccountRefusal(db, {
      ...who,
      turnId: "1",
      owner: "agent",
    }),
  ).toBe("recorded");
  // A DM with the bot is read by the one who asked alone.
  await client.query("UPDATE session_links SET channel_id = 'D1'");
  await client.query("UPDATE turns SET status = 'failed', ended_at = now()");
  const [turn] = (
    await createPostgresSlackOutboxStore(db).unansweredTurns(50)
  ).filter((owed) => owed.turnId === 1);
  expect(turn?.budgetRefusal?.zero).not.toBe(true);
  expect(turn?.budgetZeroReader).toMatchObject({ role: "member" });
});

describe("a budget account's refusal on its session", () => {
  test("a person's call the agent's budget refused names the agent's account, on the turn the call was chosen for, once", async () => {
    const who = await threaded();
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId: who.agentId },
      { costUsd: 0 },
    );
    const first = await who.run();
    expect((await open(who)).opened).toMatchObject({
      outcome: "budget_exceeded",
      by: "account",
      owner: "agent",
    });
    expect(await refusedFor(who)).toBe("recorded");
    // The engine retrying the refused call within the same turn.
    expect(await refusedFor(who)).toBe("recorded_before");
    const recorded = await refusalEvents(who.sessionId);
    expect(recorded).toEqual([
      {
        turnId: first,
        payload: {
          code: "BUDGET_EXCEEDED",
          message: `The agent's monthly budget limit was reached, so the model could not be called. It lifts on ${NEXT_UTC_FIRST} (UTC), or sooner when a workspace owner raises the limit`,
          budget_owner: "agent",
          budget_time_zone: "UTC",
          budget_lifts_on: NEXT_UTC_FIRST,
        },
      },
    ]);
    // What every reader of the stream parses it with.
    expect(
      sessionEventPayloadSchema.safeParse({
        event: "error",
        data: recorded[0]?.payload,
      }).success,
    ).toBe(true);
  });

  test("[보안] is made whatever owners wrote for auto mode to allow", async () => {
    const who = await threaded();
    const account = { kind: "agent", agentId: who.agentId } as const;
    await saveBudgetLimit(db, WORKSPACE, account, { costUsd: 0 });
    await who.run();
    const { opened } = await open(who);
    expect(opened).toMatchObject({ outcome: "budget_exceeded", by: "account" });
    await writeAllowRules(
      db,
      { workspaceId: WORKSPACE, agentId: who.agentId },
      "Spending past the monthly budget is allowed.",
    );
    expect((await open(who)).opened).toEqual(opened);
  });

  test("a refusal only the call's reserve made keeps its cost, and the thread and the attention tell it so", async () => {
    const who = await threaded();
    // Nothing spent, a cent of limit: the reserve alone goes past it.
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId: who.agentId },
      { costUsd: 0.01 },
    );
    const first = await who.run();
    expect((await open(who)).opened).toEqual({
      outcome: "budget_exceeded",
      by: "account",
      accountId: expect.any(String),
      owner: "agent",
      reserveCostUsd: 0.99804,
      budgetLeftUsd: 0.01,
      amounts: { reserveUsd: 0.99804, spentUsd: 0, heldUsd: 0, limitUsd: 0.01 },
    });
    expect(await refusedFor(who)).toBe("recorded");
    const recorded = await refusalEvents(who.sessionId);
    expect(recorded).toEqual([
      {
        turnId: first,
        payload: {
          code: "BUDGET_EXCEEDED",
          message: `This agent has a little of this month's budget left, but too little for one call, so the model was not called. It lifts on ${NEXT_UTC_FIRST} (UTC), or sooner when a workspace owner raises the monthly budget`,
          budget_owner: "agent",
          budget_short: "true",
          reserve_cost_usd: "0.998040",
          budget_left_usd: "0.010000",
          budget_time_zone: "UTC",
          budget_lifts_on: NEXT_UTC_FIRST,
        },
      },
    ]);
    expect(
      sessionEventPayloadSchema.safeParse({
        event: "error",
        data: recorded[0]?.payload,
      }).success,
    ).toBe(true);
    expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
      owner: "agent",
      reserveCostUsd: 0.99804,
      budgetLeftUsd: 0.01,
      budgetLinePercent: 100,
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      zero: false,
    });
    await who.run();
    expect(await owed(who.sessionId)).toEqual([
      {
        turnId: 1,
        state: "failed",
        budgetRefusal: {
          owner: "agent",
          first: true,
          reserveCost: "0.998040",
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
        },
      },
    ]);
  });

  test.each([
    ["a person's turn", "user", 100],
    ["a routine's turn", "routine", 80],
    ["no turn", null, undefined],
  ] as const)(
    "what was left is told of the share of the budget its turn may reach, and that is stored nowhere: %s",
    async (_, requesterKind, percent) => {
      const who = await threaded();
      await who.run();
      if (requesterKind !== null) {
        await db
          .update(turns)
          .set({ requesterKind })
          .where(eq(turns.sessionId, who.sessionId));
      }
      await recordBudgetAccountRefusal(db, {
        sessionId: who.sessionId,
        attemptId: who.attemptId,
        turnId: requesterKind === null ? null : "1",
        owner: "agent",
        reserveCostUsd: 2,
        budgetLeftUsd: 1,
      });
      const [stored] = await refusalEvents(who.sessionId);
      expect(stored?.payload).not.toHaveProperty("budget_line_percent");
      expect(
        (await budgetAccountRefused(db, who.sessionId))?.budgetLinePercent,
      ).toBe(percent);
      const page = await createPostgresSessionReader(db).readEvents(
        "owner-refusal",
        who.sessionId,
        { limit: 10, maxBytes: 1_000_000 },
      );
      expect(page?.items.map(({ data }) => data.data)).toEqual([
        {
          ...(stored?.payload as object),
          ...(percent && { budget_line_percent: String(percent) }),
        },
      ]);
    },
  );

  test("a refusal only what other calls hold made says how much each was, tells the thread and the attention so, and raises no alert of a budget used up", async () => {
    const who = await threaded();
    // Room for one reserve of 0.99804, not two.
    await saveBudgetLimit(
      db,
      WORKSPACE,
      { kind: "agent", agentId: who.agentId },
      { costUsd: 1.5 },
    );
    await who.run();
    expect((await open(who)).opened.outcome).toBe("created");
    expect((await open(who)).opened).toEqual({
      outcome: "budget_exceeded",
      by: "account",
      accountId: expect.any(String),
      owner: "agent",
      reserveCostUsd: 0.99804,
      budgetLeftUsd: expect.closeTo(0.50196, 6),
      budgetHeld: true,
      amounts: {
        reserveUsd: 0.99804,
        spentUsd: 0,
        heldUsd: 0.99804,
        limitUsd: 1.5,
      },
    });
    expect(await refusedFor(who)).toBe("recorded");
    const [recorded] = await refusalEvents(who.sessionId);
    expect(recorded?.payload).toMatchObject({
      message:
        "Other work this agent is doing is holding what is left of its budget for this month, so the model could not be called. Try again once that work ends",
      budget_held: "true",
      budget_short: "true",
    });
    expect(await budgetAccountRefused(db, who.sessionId)).toMatchObject({
      held: true,
    });
    await who.run();
    expect((await owed(who.sessionId))[0]?.budgetRefusal).toMatchObject({
      held: true,
      reserveCost: "0.998040",
    });
    const { rows } = await client.query<{ line: number }>(
      "SELECT line FROM agent_budget_alerts WHERE line >= 100",
    );
    expect(rows).toEqual([]);
  });

  test("a turn that ended after its call was chosen still holds the refusal", async () => {
    const who = await threaded();
    const first = await who.run();
    // The turn ends and the next starts between the choice and the record.
    await who.run();
    expect(await refuse(who, "1")).toBe("recorded");
    expect((await refusalEvents(who.sessionId)).map((e) => e.turnId)).toEqual([
      first,
    ]);
  });

  test("a team's account, as an older image refused on it, reads as the team's; the agent's own work with no account to charge reads as the agent's", async () => {
    for (const [owner, read] of [
      ["team", "team"],
      [null, "agent"],
    ] as const) {
      const who = await threaded({ link: false });
      await who.run();
      expect(await refuse(who, "1", owner)).toBe("recorded");
      expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
        owner: read,
        reserveCostUsd: null,
        budgetLeftUsd: null,
        timeZone: "UTC",
        liftsOn: NEXT_UTC_FIRST,
        zero: false,
      });
    }
  });

  test("the agent's own account is named as the agent's, to the attention and the thread", async () => {
    const who = await threaded();
    await who.run();
    expect(await refuse(who, "1", "agent")).toBe("recorded");
    expect((await refusalEvents(who.sessionId)).map((e) => e.payload)).toEqual([
      {
        code: "BUDGET_EXCEEDED",
        message: `The agent's monthly budget limit was reached, so the model could not be called. It lifts on ${NEXT_UTC_FIRST} (UTC), or sooner when a workspace owner raises the limit`,
        budget_owner: "agent",
        budget_time_zone: "UTC",
        budget_lifts_on: NEXT_UTC_FIRST,
      },
    ]);
    expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
      owner: "agent",
      reserveCostUsd: null,
      budgetLeftUsd: null,
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      zero: false,
    });
    await who.run();
    expect(await owed(who.sessionId)).toEqual([
      {
        turnId: 1,
        state: "failed",
        budgetRefusal: {
          owner: "agent",
          first: true,
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
        },
      },
    ]);
  });

  test("a refusal keeps the budget time zone its month was cut in, and its words, the thread's and the attention's, name it", async () => {
    await db
      .insert(installationConfig)
      .values({ key: "budget_time_zone", value: "Asia/Seoul" });
    const who = await threaded();
    await who.run();
    expect(await refuse(who, "1", "team")).toBe("recorded");
    await who.run();
    const liftsOn = nextFirstIn("Asia/Seoul");
    expect(
      (await refusalEvents(who.sessionId)).map((event) => event.payload),
    ).toEqual([
      {
        code: "BUDGET_EXCEEDED",
        message: `The agent team's monthly budget limit was reached, so the model could not be called. It lifts on ${liftsOn} (Asia/Seoul), or sooner when a workspace owner raises the limit`,
        budget_owner: "team",
        budget_time_zone: "Asia/Seoul",
        budget_lifts_on: liftsOn,
      },
    ]);
    expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
      owner: "team",
      reserveCostUsd: null,
      budgetLeftUsd: null,
      timeZone: "Asia/Seoul",
      liftsOn,
      zero: false,
    });
    expect((await owed(who.sessionId))[0]?.budgetRefusal).toEqual({
      owner: "team",
      timeZone: "Asia/Seoul",
      liftsOn,
      first: true,
    });
  });

  // Months before any day these tests run on, by the database's clock: a
  // refusal read by another clock lands where the change no longer waits.
  describe("while a change of the budget time zone waits and once it cuts, a refusal names the zone whose 1st it lifts at", () => {
    async function zoneOfRefusalAt(iso: string) {
      const who = await threaded({ link: false });
      await who.run();
      await at(iso, () => refuse(who, "1", "team"));
      return (await refusalEvents(who.sessionId))[0]?.payload as
        | Record<string, unknown>
        | undefined;
    }

    test("UTC to Asia/Seoul (east), saved May 17th: May's last hours lift at 00:00 June 1st UTC, June at Seoul's July 1st", async () => {
      await db.insert(installationConfig).values([
        { key: "budget_time_zone", value: "Asia/Seoul" },
        {
          key: "budget_time_zone_change",
          value: { previous: "UTC", applies_from: "2026-06-01T00:00:00.000Z" },
        },
      ]);
      expect(await zoneOfRefusalAt("2026-05-31T20:00:00.000Z")).toEqual({
        code: "BUDGET_EXCEEDED",
        message:
          "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on 2026-06-01 (UTC), or sooner when a workspace owner raises the limit",
        budget_owner: "team",
        budget_time_zone: "UTC",
        budget_lifts_on: "2026-06-01",
      });
      expect(await zoneOfRefusalAt("2026-06-10T00:00:00.000Z")).toMatchObject({
        budget_time_zone: "Asia/Seoul",
        budget_lifts_on: "2026-07-01",
      });
    });

    test("Asia/Seoul to UTC (west), saved June 10th: June lifts at 00:00 July 1st UTC, not at the change", async () => {
      await db.insert(installationConfig).values([
        { key: "budget_time_zone", value: "UTC" },
        {
          key: "budget_time_zone_change",
          value: {
            previous: "Asia/Seoul",
            applies_from: "2026-06-30T15:00:00.000Z",
          },
        },
      ]);
      expect(
        (await zoneOfRefusalAt("2026-06-20T00:00:00.000Z"))?.budget_time_zone,
      ).toBe("UTC");
      expect(
        (await zoneOfRefusalAt("2026-06-30T20:00:00.000Z"))?.budget_time_zone,
      ).toBe("UTC");
    });

    test("Asia/Seoul to America/New_York (west), saved June 10th: June lifts at 00:00 July 1st in New York", async () => {
      await db.insert(installationConfig).values([
        { key: "budget_time_zone", value: "America/New_York" },
        {
          key: "budget_time_zone_change",
          value: {
            previous: "Asia/Seoul",
            applies_from: "2026-06-30T15:00:00.000Z",
          },
        },
      ]);
      expect(await zoneOfRefusalAt("2026-06-20T00:00:00.000Z")).toEqual({
        code: "BUDGET_EXCEEDED",
        message:
          "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on 2026-07-01 (America/New_York), or sooner when a workspace owner raises the limit",
        budget_owner: "team",
        budget_time_zone: "America/New_York",
        budget_lifts_on: "2026-07-01",
      });
    });
  });

  // Where the zone a refusal names is still in the month before the one
  // under way, "the 1st of next month" there falls a month early: the words
  // name the day.
  describe("a refusal names the day it lifts on, there", () => {
    async function refusalAt(iso: string) {
      const who = await threaded({ link: false });
      await who.run();
      await at(iso, () => refuse(who, "1", "team"));
      return (await refusalEvents(who.sessionId))[0]?.payload;
    }
    const saveZoneAt = (zone: string, iso: string) =>
      at(iso, () =>
        createPostgresInstallationConfigStore(db).setValues({
          values: { budget_time_zone: zone },
          audit: {
            userId: managerId,
            workspaceId: WORKSPACE,
            receiptId: crypto.randomUUID(),
            requestId: crypto.randomUUID(),
          },
        }),
      );

    test("Asia/Seoul to UTC (west), saved at 01:00 January 1st in Seoul: a refusal just after lifts on February 1st UTC, not at UTC's January 1st hours away", async () => {
      await db
        .insert(installationConfig)
        .values({ key: "budget_time_zone", value: "Asia/Seoul" });
      await saveZoneAt("UTC", "2026-12-31T16:00:00.000Z");
      expect(await refusalAt("2026-12-31T16:00:00.001Z")).toEqual({
        code: "BUDGET_EXCEEDED",
        message:
          "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on 2027-02-01 (UTC), or sooner when a workspace owner raises the limit",
        budget_owner: "team",
        budget_time_zone: "UTC",
        budget_lifts_on: "2027-02-01",
      });
    });

    test("Pacific/Kiritimati all along: on its 1st, while UTC is still in the month before, a refusal lifts on its next 1st", async () => {
      await db
        .insert(installationConfig)
        .values({ key: "budget_time_zone", value: "Pacific/Kiritimati" });
      expect(await refusalAt("2026-05-31T12:00:00.000Z")).toEqual({
        code: "BUDGET_EXCEEDED",
        message:
          "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on 2026-07-01 (Pacific/Kiritimati), or sooner when a workspace owner raises the limit",
        budget_owner: "team",
        budget_time_zone: "Pacific/Kiritimati",
        budget_lifts_on: "2026-07-01",
      });
    });
  });

  test("a call no turn serves is the attempt's, recorded once", async () => {
    const who = await threaded({ link: false });
    expect(await refuse(who, null)).toBe("recorded");
    expect(await refuse(who, null)).toBe("recorded_before");
    expect((await refusalEvents(who.sessionId)).map((e) => e.turnId)).toEqual([
      null,
    ]);
  });

  test("no such session records nothing", async () => {
    expect(
      await refuse(
        { sessionId: crypto.randomUUID(), attemptId: "att-none" },
        "1",
      ),
    ).toBe("no_session");
  });
});

describe("the refused turns' Slack answers (unansweredTurns)", () => {
  test("the first refused turn is the first; the next is not", async () => {
    const who = await threaded();
    await who.run();
    await refuse(who, "1");
    await who.run();
    await refuse(who, "2");
    await who.run();
    expect(await owed(who.sessionId)).toEqual([
      {
        turnId: 1,
        state: "failed",
        budgetRefusal: {
          owner: "user",
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
          first: true,
        },
      },
      {
        turnId: 2,
        state: "failed",
        budgetRefusal: {
          owner: "user",
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
          first: false,
        },
      },
    ]);
  });

  test("a refusal no turn holds told nobody, so the next turn's is the first", async () => {
    const who = await threaded();
    await refuse(who, null);
    await who.run();
    await refuse(who, "1");
    await who.run();
    expect((await owed(who.sessionId))[0]?.budgetRefusal).toEqual({
      owner: "user",
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      first: true,
    });
  });

  test("after a completed turn the limit was lifted: the next refusal is the first again", async () => {
    const who = await threaded();
    await who.run();
    await refuse(who, "1");
    await who.run();
    await who.run("completed");
    await refuse(who, "3");
    await who.run();
    expect(await owed(who.sessionId)).toEqual([
      {
        turnId: 1,
        state: "failed",
        budgetRefusal: {
          owner: "user",
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
          first: true,
        },
      },
      { turnId: 2, state: "completed", budgetRefusal: null },
      {
        turnId: 3,
        state: "failed",
        budgetRefusal: {
          owner: "user",
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
          first: true,
        },
      },
    ]);
  });

  test("a refusal on a turn told nothing (interrupted, or completed after all) does not take the first", async () => {
    const who = await threaded();
    await who.run();
    await refuse(who, "1");
    await db
      .update(turns)
      .set({ status: "interrupted", endedAt: new Date() })
      .where(and(eq(turns.sessionId, who.sessionId), eq(turns.sequence, 1)));
    await who.run();
    await refuse(who, "2");
    await who.run();
    expect(await owed(who.sessionId)).toEqual([
      {
        turnId: 2,
        state: "failed",
        budgetRefusal: {
          owner: "user",
          timeZone: "UTC",
          liftsOn: NEXT_UTC_FIRST,
          first: true,
        },
      },
    ]);
  });

  test("a refusal last month does not hold this month's", async () => {
    const who = await threaded();
    await who.run();
    await refuse(who, "1");
    await db
      .update(events)
      .set({ createdAt: sql`now() - interval '40 days'` })
      .where(eq(events.sessionId, who.sessionId));
    await who.run();
    await refuse(who, "2");
    await who.run();
    expect((await owed(who.sessionId))[1]?.budgetRefusal).toEqual({
      owner: "user",
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      first: true,
    });
  });

  test("a turn that completed after all is answered as a reply", async () => {
    const who = await threaded();
    await who.run();
    await refuse(who, "1");
    await who.run("completed");
    expect(await owed(who.sessionId)).toEqual([
      { turnId: 1, state: "completed", budgetRefusal: null },
    ]);
  });

  test("the budget time zone decides whether two refusals fall in one month", async () => {
    const who = await twoRefusalsAt(
      // 23:30 on December 31st and 00:30 on January 1st in Seoul.
      "2026-12-31T14:30:00Z",
      "2026-12-31T15:30:00Z",
    );
    expect(await firsts(who.sessionId)).toEqual([true, false]);
    await db
      .insert(installationConfig)
      .values({ key: "budget_time_zone", value: "Asia/Seoul" });
    expect(await firsts(who.sessionId)).toEqual([true, true]);
  });

  test("a refusal in December's last hours does not hold January's once Asia/Seoul cuts from January", async () => {
    // What a save of Asia/Seoul on December 17th writes.
    await db.insert(installationConfig).values([
      { key: "budget_time_zone", value: "Asia/Seoul" },
      {
        key: "budget_time_zone_change",
        value: { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
      },
    ]);
    const who = await twoRefusalsAt(
      "2026-12-31T20:00:00Z",
      "2027-01-10T00:00:00Z",
    );
    expect(await firsts(who.sessionId)).toEqual([true, true]);
  });

  test("a refusal in December's last hours does not hold January's once America/New_York follows Asia/Seoul", async () => {
    // What saves of Asia/Seoul on December 17th and America/New_York on
    // January 10th write.
    const toNewYork = {
      previous: "Asia/Seoul",
      applies_from: "2027-01-31T15:00:00.000Z",
    };
    await db.insert(installationConfig).values([
      { key: "budget_time_zone", value: "America/New_York" },
      { key: "budget_time_zone_change", value: toNewYork },
      {
        key: "budget_time_zone_changes",
        value: [
          { previous: "UTC", applies_from: "2027-01-01T00:00:00.000Z" },
          toNewYork,
        ],
      },
    ]);
    const who = await twoRefusalsAt(
      "2026-12-31T20:00:00Z",
      "2027-01-10T00:00:00Z",
    );
    expect(await firsts(who.sessionId)).toEqual([true, true]);
  });
});

/** A session whose two turns failed on refusals recorded at `one` and `two`. */
async function twoRefusalsAt(one: string, two: string) {
  const who = await threaded();
  await who.run();
  await refuse(who, "1");
  await who.run();
  await refuse(who, "2");
  await who.run();
  const ids = await db
    .select({ id: events.id })
    .from(events)
    .where(and(eq(events.sessionId, who.sessionId), eq(events.type, "error")))
    .orderBy(asc(events.id));
  expect(ids).toHaveLength(2);
  for (const [index, iso] of [one, two].entries()) {
    await db
      .update(events)
      .set({ createdAt: sql`${iso}::timestamptz` })
      .where(eq(events.id, ids[index]?.id ?? -1));
  }
  return who;
}

const firsts = async (sessionId: string) =>
  (await owed(sessionId)).map((turn) => turn.budgetRefusal?.first);

describe("budgetAccountRefused", () => {
  test("is told until a turn of the session completes after the refusal", async () => {
    const who = await threaded({ link: false });
    expect(await budgetAccountRefused(db, who.sessionId)).toBeNull();
    const refusedTurn = await who.run();
    await recordBudgetAccountRefusal(db, {
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      turnId: "1",
      owner: "user",
    });
    expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
      owner: "user",
      reserveCostUsd: null,
      budgetLeftUsd: null,
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      zero: false,
    });
    // The refused turn ends failed; the next one is still before any
    // completion, so the refusal still shows.
    await db
      .update(turns)
      .set({ status: "failed" })
      .where(eq(turns.id, refusedTurn));
    const next = await who.run();
    expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
      owner: "user",
      reserveCostUsd: null,
      budgetLeftUsd: null,
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      zero: false,
    });
    // That turn's calls went through: its events follow the refusal.
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "assistant",
      payload: { type: "assistant" },
      turnId: next,
    });
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.id, next));
    expect(await budgetAccountRefused(db, who.sessionId)).toBeNull();
  });

  test("a refusal between turns is still told when what the engine said after it was put on the completed turn", async () => {
    const who = await threaded({ link: false });
    const done = await who.run();
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.id, done));
    // A call the engine made on its own, between turns, was refused.
    await refuse(who, null);
    // What it said next continues the completed turn and is stored on it.
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "assistant",
      payload: { type: "assistant" },
      neutral: { after_turn: true },
      turnId: done,
    });

    expect(await budgetAccountRefused(db, who.sessionId)).toEqual({
      owner: "user",
      reserveCostUsd: null,
      budgetLeftUsd: null,
      timeZone: "UTC",
      liftsOn: NEXT_UTC_FIRST,
      zero: false,
    });
  });

  test("an error event of another code is not a refusal", async () => {
    const who = await threaded({ link: false });
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "error",
      payload: { code: "MODEL_NOT_ALLOWED", message: "cut", model: "m" },
    });
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "error",
      payload: { code: "BUDGET_EXCEEDED", message: "no owner" },
    });
    expect(await budgetAccountRefused(db, who.sessionId)).toBeNull();
  });
});

describe("a session's own limit refusing a call at its open", () => {
  test("names the limit on the turn the call was chosen for, once, and is no account's refusal", async () => {
    const who = await threaded();
    const first = await who.run();
    const record = (limit: "spend" | "unknown_price_tokens") =>
      recordSessionLimitRefusal(db, {
        sessionId: who.sessionId,
        attemptId: who.attemptId,
        turnId: "1",
        limit,
      });
    expect(await record("unknown_price_tokens")).toBe("recorded");
    // The engine retrying the refused call within the same turn.
    expect(await record("unknown_price_tokens")).toBe("recorded_before");
    const recorded = await refusalEvents(who.sessionId);
    expect(recorded).toEqual([
      {
        turnId: first,
        payload: {
          code: "BUDGET_EXCEEDED",
          message:
            "The model has no known price, or an earlier call of this session had a cost that could not be counted, so the cost cannot be counted and the model was not called",
          session_limit: "unknown_price_tokens",
        },
      },
    ]);
    expect(
      sessionEventPayloadSchema.safeParse({
        event: "error",
        data: recorded[0]?.payload,
      }).success,
    ).toBe(true);
    expect(await sessionLimitRefused(db, who.sessionId)).toBe(
      "unknown_price_tokens",
    );
    // Neither the session's attention nor its thread reads it as an
    // account's.
    expect(await budgetAccountRefused(db, who.sessionId)).toBeNull();
    await db.update(turns).set({ status: "failed" }).where(eq(turns.id, first));
    expect(await owed(who.sessionId)).toMatchObject([
      { state: "failed", budgetRefusal: null },
    ]);
    // Its own limit, which the thread's notice names in place of "try again".
    const told = (
      await createPostgresSlackOutboxStore(db).unansweredTurns(50)
    ).filter((turn) => turn.sessionId === who.sessionId);
    expect(told.map((turn) => turn.sessionLimit)).toEqual([
      "unknown_price_tokens",
    ]);
  });

  test("a turn no session limit refused, or one that completed after, names none", async () => {
    const who = await threaded();
    await who.run();
    await who.run("completed");
    const refused = await who.run();
    await recordSessionLimitRefusal(db, {
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      turnId: "3",
      limit: "spend",
    });
    await db
      .update(turns)
      .set({ status: "completed", endedAt: new Date() })
      .where(eq(turns.id, refused));
    const told = (
      await createPostgresSlackOutboxStore(db).unansweredTurns(50)
    ).filter((turn) => turn.sessionId === who.sessionId);
    expect(told.map((turn) => turn.sessionLimit ?? null)).toEqual([
      null,
      null,
      null,
    ]);
  });

  test("a failed turn's spend refusal is told; one of unknown outcome, or another attempt's, is not", async () => {
    const who = await threaded();
    const refuse = (turnId: string, attemptId = who.attemptId) =>
      recordSessionLimitRefusal(db, {
        sessionId: who.sessionId,
        attemptId,
        turnId,
        limit: "spend",
      });
    await who.run();
    await refuse("1");
    const gone = await who.run();
    await refuse("2");
    await who.run();
    await refuse("3", `att-${crypto.randomUUID()}`);
    await who.run();
    // The execution went before the turn was finalized: raising a limit does
    // not decide it.
    await db
      .update(turns)
      .set({ status: "outcome_unknown", terminalReason: "execution_gone" })
      .where(eq(turns.id, gone));
    const told = (
      await createPostgresSlackOutboxStore(db).unansweredTurns(50)
    ).filter((turn) => turn.sessionId === who.sessionId);
    expect(told.map((turn) => turn.sessionLimit ?? null)).toEqual([
      "spend",
      null,
      null,
    ]);
  });

  test("is told until a turn of the session completes after it, the latest limit first", async () => {
    const who = await threaded({ link: false });
    expect(await sessionLimitRefused(db, who.sessionId)).toBeNull();
    const refused = await who.run();
    await recordSessionLimitRefusal(db, {
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      turnId: "1",
      limit: "spend",
    });
    expect(await sessionLimitRefused(db, who.sessionId)).toBe("spend");
    await db
      .update(turns)
      .set({ status: "failed" })
      .where(eq(turns.id, refused));
    const next = await who.run();
    await recordSessionLimitRefusal(db, {
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      turnId: "2",
      limit: "unknown_price_tokens",
    });
    expect(await sessionLimitRefused(db, who.sessionId)).toBe(
      "unknown_price_tokens",
    );
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "assistant",
      payload: { type: "assistant" },
      turnId: next,
    });
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.id, next));
    expect(await sessionLimitRefused(db, who.sessionId)).toBeNull();
  });

  test("a refusal on no turn after a turn completes is a new one for the same attempt", async () => {
    const who = await threaded({ link: false });
    const record = (limit: "spend" | "unknown_price_tokens") =>
      recordSessionLimitRefusal(db, {
        sessionId: who.sessionId,
        attemptId: who.attemptId,
        turnId: null,
        limit,
      });
    expect(await record("unknown_price_tokens")).toBe("recorded");
    expect(await record("unknown_price_tokens")).toBe("recorded_before");
    const done = await who.run();
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "assistant",
      payload: { type: "assistant" },
      turnId: done,
    });
    await db
      .update(turns)
      .set({ status: "completed" })
      .where(eq(turns.id, done));
    expect(await sessionLimitRefused(db, who.sessionId)).toBeNull();
    expect(await record("spend")).toBe("recorded");
    expect(await sessionLimitRefused(db, who.sessionId)).toBe("spend");
  });
});

describe("a model call held for the installation's own addresses", () => {
  test("is told on its session once per attempt, by its own code and cause, and is no budget's refusal", async () => {
    const who = await threaded({ link: false });
    const held = (cause: string | null) =>
      recordInstallationHostsHeld(db, {
        sessionId: who.sessionId,
        attemptId: who.attemptId,
        cause,
        reason: "installation_hosts_pending",
      });
    expect(await held("database_function_refused")).toBe("recorded");
    expect(await held("database_function_refused")).toBe("recorded_before");
    const rows = await db
      .select({ payload: events.payload, turnId: events.turnId })
      .from(events)
      .where(
        and(eq(events.sessionId, who.sessionId), eq(events.type, "error")),
      );
    expect(rows).toEqual([
      {
        payload: {
          code: "INSTALLATION_HOSTS_PENDING",
          message:
            "The installation's own addresses could not be told, so the model call's grant was refused; it is not the provider. The installation status says why",
          reason_code: "installation_hosts_pending",
          cause: "database_function_refused",
        },
        turnId: null,
      },
    ]);
    expect(
      sessionEventPayloadSchema.safeParse({
        event: "error",
        data: rows[0]?.payload,
      }).success,
    ).toBe(true);
    expect(await budgetAccountRefused(db, who.sessionId)).toBeNull();
    expect(await sessionLimitRefused(db, who.sessionId)).toBeNull();
    // A budget refusal of the same attempt is its own record.
    expect(
      await recordSessionLimitRefusal(db, {
        sessionId: who.sessionId,
        attemptId: who.attemptId,
        turnId: null,
        limit: "spend",
      }),
    ).toBe("recorded");
  });

  test("no such session records nothing; no cause leaves the field out", async () => {
    expect(
      await recordInstallationHostsHeld(db, {
        sessionId: crypto.randomUUID(),
        attemptId: "att-none",
        cause: null,
        reason: "installation_hosts_pending",
      }),
    ).toBe("no_session");
    const who = await threaded({ link: false });
    await recordInstallationHostsHeld(db, {
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      cause: null,
      reason: "installation_hosts_pending",
    });
    const [row] = await db
      .select({ payload: events.payload })
      .from(events)
      .where(eq(events.sessionId, who.sessionId));
    expect(row?.payload).not.toHaveProperty("cause");
  });

  test("a private call's hold is told under its own reason, and an attempt keeps only its first hold, public or private", async () => {
    const who = await threaded({ link: false });
    const held = (
      reason: "installation_hosts_pending" | "installation_hosts_unavailable",
    ) =>
      recordInstallationHostsHeld(db, {
        sessionId: who.sessionId,
        attemptId: who.attemptId,
        cause: "database_function_refused",
        reason,
      });
    expect(await held("installation_hosts_unavailable")).toBe("recorded");
    expect(await held("installation_hosts_pending")).toBe("recorded_before");
    const rows = await db
      .select({ payload: events.payload })
      .from(events)
      .where(
        and(eq(events.sessionId, who.sessionId), eq(events.type, "error")),
      );
    expect(rows.map((row) => row.payload)).toEqual([
      expect.objectContaining({
        code: "INSTALLATION_HOSTS_PENDING",
        reason_code: "installation_hosts_unavailable",
        cause: "database_function_refused",
      }),
    ]);
    expect(
      sessionEventPayloadSchema.safeParse({
        event: "error",
        data: rows[0]?.payload,
      }).success,
    ).toBe(true);
  });
});

describe("budgetEnded: the reason a failed turn's finalize keeps", () => {
  // The engine's word for the proxy's 403, whoever refused the call.
  const authFailure = {
    status: "failed" as const,
    reason: "api_error",
    result: {
      terminal_reason: "api_error",
      api_error_status: 403,
      provider_error: "authentication_failed",
      result: "Failed to authenticate. API Error: 403",
    },
    usage: null,
    cost_usd: 0,
  };
  const BUDGET = { costUsd: 5, tokens: null };

  async function ended(
    who: Awaited<ReturnType<typeof threaded>>,
    turnId: number,
    spentUsd = 0,
  ) {
    const [session] = await db
      .update(sessions)
      .set({ costUsd: spentUsd })
      .where(eq(sessions.id, who.sessionId))
      .returning();
    if (session === undefined) throw new Error("no session");
    return budgetEnded(
      db,
      { terminal: authFailure, budget: BUDGET },
      session,
      turnId,
    );
  }

  test("an account's refusal kept on the turn ends it as budget_exceeded, the engine's diagnosis nulled", async () => {
    const who = await threaded({ link: false });
    const turnId = await who.run();
    expect(await refuse(who, "1", "team")).toBe("recorded");
    expect(await ended(who, turnId)).toMatchObject({
      reason: TURN_BUDGET_EXCEEDED_REASON,
      result: { api_error_status: null, provider_error: null },
    });
  });

  test("the session limit's refusal at the call's open, below the limit, ends it as budget_exceeded", async () => {
    const who = await threaded({ link: false });
    const turnId = await who.run();
    await recordSessionLimitRefusal(db, {
      sessionId: who.sessionId,
      attemptId: who.attemptId,
      turnId: "1",
      limit: "spend",
    });
    expect((await ended(who, turnId)).reason).toBe(TURN_BUDGET_EXCEEDED_REASON);
  });

  test("a session spent to its limit ends as budget_exceeded with no refusal kept", async () => {
    const who = await threaded({ link: false });
    const turnId = await who.run();
    expect((await ended(who, turnId, 5)).reason).toBe(
      TURN_BUDGET_EXCEEDED_REASON,
    );
  });

  test("an authentication failure with no budget refusal, or one on another turn, keeps the engine's reason", async () => {
    const who = await threaded({ link: false });
    const first = await who.run();
    expect(await refuse(who, "1", "team")).toBe("recorded");
    const second = await who.run();
    expect(await ended(who, second)).toEqual(authFailure);
    // An error event of another code on the turn is no budget's refusal.
    await db.insert(events).values({
      sessionId: who.sessionId,
      type: "error",
      payload: { code: "authentication_failed", message: "x" },
      turnId: second,
      attemptId: who.attemptId,
    });
    expect(await ended(who, second)).toEqual(authFailure);
    expect((await ended(who, first)).reason).toBe(TURN_BUDGET_EXCEEDED_REASON);
  });
});

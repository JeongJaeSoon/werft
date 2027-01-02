import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  DEFAULT_USER_LOCALE,
  parseSessionId,
  SLACK_NOTICE_MESSAGES,
  scopesForRole,
  TURN_EMERGENCY_STOPPED_REASON,
} from "@werft-ai/contracts";
import {
  callerFor,
  createPendingRequestService,
  type SurfaceOutboxBody,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { turnRowPlace } from "./access-control/session-shares.ts";
import { agentSummaries } from "./agents/agent-summaries.ts";
import {
  createPostgresPendingRequests,
  expireParkedGroups,
  remindParkedGroups,
} from "./index.ts";
import type { Database } from "./queries.ts";
import * as schema from "./schema.ts";
import {
  agentAdmins,
  agentIdentities,
  agentReleases,
  agentVersions,
  attempts,
  codeChannels,
  conversations,
  installationConfig,
  linkedAccounts,
  memberships,
  memberTeamMembers,
  pendingRequests,
  sessionLinks,
  sessionShares,
  sessionShareTargets,
  sessions,
  slackApps,
  slackChannelMemberCache,
  slackInstallations,
  slackOutbox,
  surfaceBindings,
  turns,
  users,
  workspaces,
} from "./schema.ts";
import { cleanupKeepOf } from "./sessions/cleanup-keep.ts";
import { closeWithoutSurface } from "./sessions/close-participation.ts";
import { withNoticeNow } from "./surface/person-notices.ts";
import { slackPeopleKinds } from "./surface/schema-slack-people.ts";
import { createPostgresSlackOutboxStore } from "./surface/slack-outbox.ts";
import { fixtureAgent } from "./testing/fixture-agent.ts";
import { fixtureTeam } from "./testing/fixture-team.ts";
import { databasePolicy } from "./testing/policy.ts";
import { seedSessionCleanup } from "./testing/session-cleanups.ts";
import { settledNotices } from "./testing/settle-notices.ts";
import {
  releaseSpecColumns,
  sessionPinColumns,
  TEST_CONNECTION_ID,
} from "./testing/spec-pins.ts";

/**
 * Approval wait reminders: a turn the clock parked tells the people who may
 * answer it, a stage at a time, once per stage and person, and stops as soon
 * as the group waits no more.
 */

const MINUTE = 60_000;
const HOUR = 60 * MINUTE;
const DAY = 24 * HOUR;
const ON = { limit: 100, dryRun: false };
const THREAD = "1700000000.000300";
const TEXT = SLACK_NOTICE_MESSAGES[DEFAULT_USER_LOCALE];
const CALL_DM = "An agent is waiting for your answer\nAnswer by: {time}";
// A line with its Slack date put back as the copy's placeholder.
const undated = (text: string) =>
  text.replace(/<!date\^\d+\^[^|>]+\|[^>]+>/g, "{time}");

let client: PGlite;
let db: Database;

beforeEach(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
});

afterEach(async () => {
  await client.close();
});

/**
 * One agent installed in Slack, a session of it paused on a turn the clock
 * parked with two requests: its requester, the agent's manager and a
 * workspace owner each with a linked Slack account, and someone else.
 * `channel` is where the turn was asked: `web` (the console) or `slack`
 * with no channel (a DM, held to its requester). `thread` gives the
 * session a Slack thread, in its `conversation` if it has one.
 */
async function world(input: {
  channel: "web" | "slack";
  thread: boolean;
  /** A Slack channel the session was opened in; a public one is bound so. */
  conversation?: "public" | "private";
}) {
  // The rows seeded here are not what is under test; skip their keys.
  await client.exec("SET session_replication_role = replica");
  const workspaceId = crypto.randomUUID();
  const [requester, admin, owner, other] = [
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
    crypto.randomUUID(),
  ];
  const agentId = crypto.randomUUID();
  const releaseId = `rel-${crypto.randomUUID()}`;
  const sessionId = parseSessionId(crypto.randomUUID());
  const appRowId = crypto.randomUUID();
  const installationId = crypto.randomUUID();
  const appId = `A${appRowId.slice(0, 8).toUpperCase()}`;
  // A Slack team per world: one test may build two, each linking U0REQ.
  const team = `T${appRowId.slice(0, 8).toUpperCase()}`;
  await db
    .insert(workspaces)
    .values({ id: workspaceId, slug: `ws-${workspaceId}`, name: "ws" });
  for (const [userId, role] of [
    [requester, "member"],
    [admin, "member"],
    [owner, "owner"],
    [other, "member"],
  ] as const) {
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: role,
    });
    await db.insert(memberships).values({ workspaceId, userId, role });
  }
  await fixtureAgent(
    db,
    {
      id: agentId,
      workspaceId,
      slug: `a-${agentId.slice(0, 8)}`,
      name: "agent",
      managingTeamId: await fixtureTeam(db, workspaceId),
    },
    { userId: admin },
  );
  const versionId = crypto.randomUUID();
  await db.insert(agentVersions).values({
    id: versionId,
    agentId,
    versionNo: 1,
    card: { capabilities: { mcp: null } },
    contentSha256: "a".repeat(64),
  });
  await db.insert(agentReleases).values({
    id: releaseId,
    agentId,
    versionId,
    cardSha256: "0".repeat(64),
    connectionId: TEST_CONNECTION_ID,
    ...releaseSpecColumns(),
    runtimeConfigSnapshot: {},
    effectiveTools: { tools: [], mcp: [] },
  });
  await db.insert(slackApps).values({
    id: appRowId,
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: `1.${appRowId.slice(0, 8)}`,
    redirectUrl: "https://example.invalid/slack/callback",
    eventsState: "verified",
  });
  await db.insert(slackInstallations).values({
    id: installationId,
    workspaceId,
    appId,
    teamId: team,
    status: "verified",
    botUserId: "UBOT",
    verifiedAt: new Date(),
  });
  await db.insert(agentIdentities).values({
    id: crypto.randomUUID(),
    workspaceId,
    agentId,
    provider: "slack_bot",
    installationId,
    externalPrincipalId: "B0BOT",
    credentialRef: "slack-bot-token",
  });
  const slackOf: Record<string, string> = {
    [requester]: "U0REQ",
    [admin]: "U0ADM",
    [owner]: "U0OWN",
  };
  for (const [userId, slackUserId] of Object.entries(slackOf)) {
    await db.insert(linkedAccounts).values({
      id: crypto.randomUUID(),
      workspaceId,
      userId,
      provider: "slack",
      externalTenant: team,
      externalUserId: slackUserId,
      verifiedVia: "slack_oidc",
      verifiedAt: new Date(),
    });
  }
  const conversationId = input.conversation ? crypto.randomUUID() : null;
  if (conversationId !== null) {
    await db.insert(conversations).values({
      id: conversationId,
      workspaceId,
      agentId,
      kind: "channel",
      teamId: team,
      channelId: "C0CHAN",
    });
  }
  if (input.conversation === "public") {
    await db.insert(surfaceBindings).values({
      id: crypto.randomUUID(),
      workspaceId,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: "C0CHAN",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
  }
  await db.insert(sessions).values({
    id: sessionId,
    parentConversationId: conversationId,
    ownerId: workspaceId,
    repoUrl: "https://github.com/acme/app.git",
    branch: "main",
    repositoryId: "app",
    checkpointRevision: 1,
    workspaceId,
    ...sessionPinColumns(),
    agentReleaseId: releaseId,
    createdByUserId: requester,
    channel: input.channel,
    admissionState: "paused",
    pauseReason: "awaiting_input",
  });
  const [turn] = await db
    .insert(turns)
    .values({
      sessionId,
      sequence: 1,
      message: "deploy it",
      status: "interrupted",
      attemptId: "attempt-1",
      channel: input.channel,
      requesterKind: "user",
      requesterId: requester,
    })
    .returning({ id: turns.id });
  if (!turn) throw new Error("no turn");
  const turnRowId = turn.id;
  let linkId: string | null = null;
  const threadChannel = input.conversation ? "C0CHAN" : "D0DM";
  if (input.thread) {
    linkId = crypto.randomUUID();
    await db.insert(sessionLinks).values({
      id: linkId,
      workspaceId,
      ownerId: workspaceId,
      sessionId,
      installationId,
      surfaceBindingId: crypto.randomUUID(),
      surfaceRef: `slack:${team}:${threadChannel}:${THREAD}`,
      channelId: threadChannel,
      threadId: THREAD,
      openedByTs: THREAD,
      agentId,
      releaseId,
      role: "primary",
      muted: false,
      createdBy: null,
    });
  }
  const requestIds = [
    `req_${crypto.randomUUID()}`,
    `req_${crypto.randomUUID()}`,
  ];
  for (const requestId of requestIds) {
    await db.insert(pendingRequests).values({
      requestId,
      sessionId,
      turnId: turnRowId,
      attemptId: "attempt-1",
      kind: "permission",
      payload: { kind: "permission", tool: "Bash", input: { command: "ls" } },
      inputHash: "a".repeat(64),
      expiresAt: new Date(),
      parkAt: new Date(),
      parkedAt: new Date(),
    });
  }
  await client.exec("SET session_replication_role = DEFAULT");

  /**
   * Moves the park back so that `sinceMs` has passed since it, the group
   * expiring seven days after it was registered, five minutes before it.
   */
  const parkedAgo = (sinceMs: number) =>
    db
      .update(pendingRequests)
      .set({
        parkAt: sql`now() - ${`${sinceMs + 5 * MINUTE} milliseconds`}::interval`,
        parkedAt: sql`now() - ${`${sinceMs} milliseconds`}::interval`,
        expiresAt: sql`now() - ${`${sinceMs} milliseconds`}::interval + interval '7 days' - interval '5 minutes'`,
      })
      .where(eq(pendingRequests.sessionId, sessionId));
  const rows = () =>
    db
      .select()
      .from(slackOutbox)
      .where(eq(slackOutbox.sessionId, sessionId))
      .orderBy(slackOutbox.createdAt, slackOutbox.dedupeKey);
  const keyOf = (stage: string, userId: string, thread = false) =>
    `approval_wait:${turnRowId}:${stage}:${userId}${thread ? `:${linkId}` : ""}`;
  return {
    sessionId,
    conversationId,
    turnRowId,
    requestIds,
    requester,
    admin,
    owner,
    other,
    agentId,
    workspaceId,
    linkId,
    parkedAgo,
    rows,
    keyOf,
  };
}

describe("a console session's parked turn", () => {
  test("the park tells its requester, four hours on its agent's manager, each day after and the day before expiry both: each once, in a DM, to no one else", async () => {
    const w = await world({ channel: "web", thread: false });
    const told: string[][] = [];
    for (const since of [MINUTE, 5 * HOUR, 30 * HOUR, 6 * DAY + 12 * HOUR]) {
      await w.parkedAgo(since);
      expect(await remindParkedGroups(db, ON)).toEqual([w.sessionId]);
      // The same pass again tells no one anything new.
      expect(await remindParkedGroups(db, ON)).toEqual([]);
      told.push((await w.rows()).map((row) => row.dedupeKey));
    }
    expect(told).toEqual([
      [w.keyOf("parked", w.requester)],
      [w.keyOf("parked", w.requester), w.keyOf("first", w.admin)],
      [
        w.keyOf("parked", w.requester),
        w.keyOf("first", w.admin),
        ...[w.keyOf("day_1", w.admin), w.keyOf("day_1", w.requester)].sort(),
      ],
      [
        w.keyOf("parked", w.requester),
        w.keyOf("first", w.admin),
        ...[w.keyOf("day_1", w.admin), w.keyOf("day_1", w.requester)].sort(),
        ...[w.keyOf("last", w.admin), w.keyOf("last", w.requester)].sort(),
      ],
    ]);
    const byKey = Object.fromEntries(
      (await w.rows()).map((row) => [row.dedupeKey, row] as const),
    );
    expect(byKey[w.keyOf("parked", w.requester)]).toMatchObject({
      kind: "approval_dm",
      channelId: "U0REQ",
      threadTs: "",
      sessionLinkId: null,
      status: "pending",
      body: { locale: DEFAULT_USER_LOCALE, approver_as: "requester" },
    });
    expect(byKey[w.keyOf("first", w.admin)]).toMatchObject({
      kind: "approval_dm",
      channelId: "U0ADM",
      body: { approver_as: "agent_admin" },
    });
    const said = (stage: string, userId: string) =>
      undated((byKey[w.keyOf(stage, userId)]?.body as { text: string }).text);
    // The same words at each stage, with nothing of the work; the agent is
    // named to who sees it.
    expect(said("parked", w.requester)).toBe(CALL_DM);
    expect(said("first", w.admin)).toBe(CALL_DM.replace("An agent", "agent"));
    expect(said("last", w.requester)).toBe(CALL_DM);
    const channels = new Set((await w.rows()).map((row) => row.channelId));
    expect([...channels].sort()).toEqual(["U0ADM", "U0REQ"]);
  });

  test("[보안] the DM names the work to who is sure to open it as it goes out or is edited, and says the same without it to the others", async () => {
    const w = await world({ channel: "web", thread: false });
    await db
      .update(sessions)
      .set({ title: "Roll back the release", titleSource: "user" })
      .where(eq(sessions.id, w.sessionId));
    await w.parkedAgo(5 * HOUR);
    await remindParkedGroups(db, ON);
    const rows = await w.rows();
    const installationId = rows[0]?.installationId;
    if (!installationId) throw new Error("no DM");
    const plain = CALL_DM.replace("An agent", "agent");
    const named = plain.replace("\n", "\nSession: Roll back the release\n");
    const said = async (key = w.keyOf("first", w.admin)) => {
      const row = rows.find(({ dedupeKey }) => dedupeKey === key);
      const body = row?.body as SurfaceOutboxBody;
      const { sessionId, workspaceId } = w;
      const going = { installationId, workspaceId, sessionId, body };
      return undated((await withNoticeNow(db, going)).body.text);
    };
    // Slack has not said yet whether they are a member.
    expect(JSON.stringify(rows)).not.toContain("Roll back");
    expect(await said()).toBe(plain);
    for (const slackUserId of ["U0ADM", "U0REQ"]) {
      await db.insert(slackPeopleKinds).values({
        installationId,
        slackUserId,
        kind: "member",
        seenAt: new Date(),
      });
    }
    expect(await said()).toBe(named);
    // Whoever asked for it no longer has the agent.
    expect(await said(w.keyOf("parked", w.requester))).toBe(CALL_DM);
    await db.insert(sessionShares).values({
      sessionId: w.sessionId,
      ownerId: w.workspaceId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    expect(await said()).toBe(plain);
  });

  test("a pass after an outage sends the stage it finds and the park's line, not the stages it missed", async () => {
    const w = await world({ channel: "web", thread: false });
    await w.parkedAgo(3 * DAY);
    await remindParkedGroups(db, ON);
    expect((await w.rows()).map((row) => row.dedupeKey).sort()).toEqual(
      [
        w.keyOf("parked", w.requester),
        w.keyOf("day_2", w.requester),
        w.keyOf("day_2", w.admin),
      ].sort(),
    );
  });

  for (const left of [null, false, true]) {
    test(`a park is reminded with ${left === null ? "no row" : `a ${left} row`} for the removed switch`, async () => {
      const w = await world({ channel: "web", thread: false });
      await leaveRemovedSwitchRow(left);
      await w.parkedAgo(MINUTE);
      expect(await remindParkedGroups(db, ON)).toEqual([w.sessionId]);
      expect((await w.rows()).map((row) => row.dedupeKey)).toEqual([
        w.keyOf("parked", w.requester),
      ]);
    });
  }

  test("a dry run names the session and writes nothing", async () => {
    const w = await world({ channel: "web", thread: false });
    await w.parkedAgo(MINUTE);
    expect(await remindParkedGroups(db, { ...ON, dryRun: true })).toEqual([
      w.sessionId,
    ]);
    expect(await w.rows()).toEqual([]);
  });

  test("a group the clock did not park (no park time) is not reminded", async () => {
    const w = await world({ channel: "web", thread: false });
    await db
      .update(pendingRequests)
      .set({ parkAt: null })
      .where(eq(pendingRequests.sessionId, w.sessionId));
    expect(await remindParkedGroups(db, ON)).toEqual([]);
    expect(await w.rows()).toEqual([]);
  });

  for (const kind of ["guest", "external"] as const) {
    test(`a manager told to be ${kind} is reminded of a question, not of an approval they may not give`, async () => {
      const told = async (asks: "permission" | "question") => {
        const w = await world({ channel: "web", thread: false });
        await db
          .update(pendingRequests)
          .set({ kind: asks })
          .where(eq(pendingRequests.requestId, w.requestIds[0] ?? ""));
        const [install] = await db
          .select({ id: agentIdentities.installationId })
          .from(agentIdentities)
          .where(eq(agentIdentities.agentId, w.agentId));
        await db.insert(slackPeopleKinds).values({
          installationId: install?.id ?? "",
          slackUserId: "U0ADM",
          kind,
          seenAt: new Date(),
        });
        await w.parkedAgo(30 * HOUR);
        await remindParkedGroups(db, ON);
        return (await w.rows()).map((row) => row.channelId).sort();
      };
      expect(await told("permission")).toEqual(["U0REQ", "U0REQ"]);
      expect(await told("question")).toEqual(["U0ADM", "U0REQ", "U0REQ"]);
    });
  }

  test("an approver with no linked Slack account is told nowhere in Slack", async () => {
    const w = await world({ channel: "web", thread: false });
    await db
      .update(linkedAccounts)
      .set({
        status: "revoked",
        revokedAt: new Date(),
        revokedReason: "unlinked",
      })
      .where(eq(linkedAccounts.userId, w.admin));
    await w.parkedAgo(5 * HOUR);
    await remindParkedGroups(db, ON);
    expect((await w.rows()).map((row) => row.dedupeKey)).toEqual([
      w.keyOf("parked", w.requester),
    ]);
  });
});

describe("an agent whose managing team has 501 members", () => {
  // The first reminder goes to the agent's managers alone, as at a scheduled
  // run's place; the stored turns name no such place, so a console one.
  test("the first reminder writes a DM for every owner, the last of them by user id too", async () => {
    const w = await world({ channel: "web", thread: false });
    const team = Array.from({ length: 501 }, () => crypto.randomUUID()).sort();
    const teamId = await fixtureTeam(db, w.workspaceId);
    const [slackTeam] = await db
      .select({ teamId: slackInstallations.teamId })
      .from(slackInstallations)
      .where(eq(slackInstallations.workspaceId, w.workspaceId));
    if (!slackTeam) throw new Error("no install");
    await db.insert(users).values(
      team.map((id) => ({
        id,
        email: `${id}@example.invalid`,
        passwordHash: "argon2id$placeholder",
        displayName: "member",
      })),
    );
    await db.insert(memberships).values(
      team.map((userId) => ({
        workspaceId: w.workspaceId,
        userId,
        role: "member" as const,
      })),
    );
    await db.insert(memberTeamMembers).values(
      team.map((userId) => ({
        id: crypto.randomUUID(),
        workspaceId: w.workspaceId,
        role: "manager",
        teamId,
        userId,
      })),
    );
    await db.insert(linkedAccounts).values(
      team.map((userId, index) => ({
        id: crypto.randomUUID(),
        workspaceId: w.workspaceId,
        userId,
        provider: "slack" as const,
        externalTenant: slackTeam.teamId,
        externalUserId: `U1${String(index).padStart(4, "0")}`,
        verifiedVia: "slack_oidc" as const,
        verifiedAt: new Date(),
      })),
    );
    await w.parkedAgo(4 * HOUR + MINUTE);
    await remindParkedGroups(db, ON);
    const firsts = (await w.rows()).filter((row) =>
      row.dedupeKey.includes(":first:"),
    );
    expect(firsts.map((row) => row.dedupeKey).sort()).toEqual(
      [w.admin, ...team].map((userId) => w.keyOf("first", userId)).sort(),
    );
    const last = team.at(-1) ?? "";
    expect(
      firsts.find((row) => row.dedupeKey === w.keyOf("first", last)),
    ).toMatchObject({ kind: "approval_dm", channelId: "U10500" });
  });
});

describe("a DM session's parked turn, in its thread", () => {
  test("a DM names no owner: every stage tells its requester, in the thread", async () => {
    const w = await world({ channel: "slack", thread: true });
    for (const since of [MINUTE, 5 * HOUR, 30 * HOUR]) {
      await w.parkedAgo(since);
      await remindParkedGroups(db, ON);
    }
    const rows = await w.rows();
    expect(rows.map((row) => row.dedupeKey)).toEqual([
      w.keyOf("parked", w.requester, true),
      w.keyOf("first", w.requester, true),
      w.keyOf("day_1", w.requester, true),
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: "failure_notice",
        channelId: "D0DM",
        threadTs: THREAD,
        sessionLinkId: w.linkId,
      });
    }
    expect(undated((rows[0]?.body as { text: string }).text)).toBe(
      TEXT.approvalWaitParked,
    );
  });

  test("and one with no linked account reads every stage there all the same", async () => {
    const w = await world({ channel: "slack", thread: true });
    await db
      .delete(linkedAccounts)
      .where(eq(linkedAccounts.userId, w.requester));
    for (const since of [MINUTE, 5 * HOUR]) {
      await w.parkedAgo(since);
      await remindParkedGroups(db, ON);
    }
    expect((await w.rows()).map((row) => row.dedupeKey)).toEqual([
      w.keyOf("parked", w.requester, true),
      w.keyOf("first", w.requester, true),
    ]);
  });
});

describe("a parked turn of a session kept private", () => {
  test("every stage tells whoever started the session, not who asked, nor an owner", async () => {
    const w = await world({ channel: "web", thread: false });
    // The agent's manager asked for the turn in the starter's session.
    await db
      .update(turns)
      .set({ requesterId: w.admin })
      .where(eq(turns.id, w.turnRowId));
    await db.insert(sessionShares).values({
      sessionId: w.sessionId,
      ownerId: w.workspaceId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    for (const since of [MINUTE, 5 * HOUR, 30 * HOUR, 6 * DAY + 12 * HOUR]) {
      await w.parkedAgo(since);
      await remindParkedGroups(db, ON);
    }
    expect(
      (await w.rows()).map((row) => [row.dedupeKey, row.channelId]),
    ).toEqual(
      ["parked", "first", "day_1", "last"].map((stage) => [
        w.keyOf(stage, w.requester),
        "U0REQ",
      ]),
    );
  });

  test("work another agent handed the session is asked of the person it is for, by DM alone: not of an owner, though it was handed on in a channel", async () => {
    for (const conversation of ["public", "private"] as const) {
      const w = await world({ channel: "slack", thread: false, conversation });
      await db
        .update(sessions)
        .set({ handedByAgentId: crypto.randomUUID() })
        .where(eq(sessions.id, w.sessionId));
      for (const since of [MINUTE, 5 * HOUR]) {
        await w.parkedAgo(since);
        await remindParkedGroups(db, ON);
      }
      expect(
        (await w.rows()).map(({ kind, channelId }) => [kind, channelId]),
      ).toEqual([
        ["approval_dm", "U0REQ"],
        ["approval_dm", "U0REQ"],
      ]);
    }
  });

  test("and nowhere in Slack where they linked no account: it waits on the web", async () => {
    const w = await world({ channel: "slack", thread: false });
    await db
      .update(sessions)
      .set({ handedByAgentId: crypto.randomUUID() })
      .where(eq(sessions.id, w.sessionId));
    await db
      .delete(linkedAccounts)
      .where(eq(linkedAccounts.userId, w.requester));
    await w.parkedAgo(5 * HOUR);
    await remindParkedGroups(db, ON);
    expect(await w.rows()).toEqual([]);
  });

  test("a DM's session, shared as it opens, is told in its thread; one from the console, in a DM", async () => {
    for (const [channel, thread, said] of [
      ["slack", true, TEXT.approvalWaitParked],
      ["web", false, CALL_DM],
    ] as const) {
      const w = await world({ channel, thread });
      await db.insert(sessionShares).values({
        sessionId: w.sessionId,
        ownerId: w.workspaceId,
        workspaceId: w.workspaceId,
        scope: "private",
      });
      await w.parkedAgo(MINUTE);
      await remindParkedGroups(db, ON);
      const rows = await w.rows();
      expect(rows.map((row) => row.dedupeKey)).toEqual([
        w.keyOf("parked", w.requester, thread),
      ]);
      expect(undated((rows[0]?.body as { text: string }).text)).toBe(said);
    }
  });

  test("where no person started the session, no stage tells anyone", async () => {
    const w = await world({ channel: "web", thread: false });
    await db
      .update(sessions)
      .set({ createdByUserId: null })
      .where(eq(sessions.id, w.sessionId));
    await db.insert(sessionShares).values({
      sessionId: w.sessionId,
      ownerId: w.workspaceId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    for (const since of [MINUTE, 5 * HOUR, 30 * HOUR, 6 * DAY + 12 * HOUR]) {
      await w.parkedAgo(since);
      await remindParkedGroups(db, ON);
    }
    expect(await w.rows()).toEqual([]);
  });

  test("a reminder written before the session was made private is not sent to an owner after", async () => {
    const w = await world({ channel: "web", thread: false });
    await w.parkedAgo(5 * HOUR);
    await remindParkedGroups(db, ON);
    const states = async () =>
      Object.fromEntries(
        (await w.rows()).map((row) => [row.channelId, row.status]),
      );
    const written = await states();
    expect(written).toMatchObject({ U0REQ: "pending", U0ADM: "pending" });
    await db.insert(sessionShares).values({
      sessionId: w.sessionId,
      ownerId: w.workspaceId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    await createPostgresSlackOutboxStore(db).closeUnaddressed();
    const { U0REQ, ...others } = await states();
    expect(U0REQ).toBe("pending");
    expect(Object.keys(others).sort()).toEqual(
      Object.keys(written)
        .filter((id) => id !== "U0REQ")
        .sort(),
    );
    expect(Object.values(others)).not.toContain("pending");
  });
});

describe("the group stops waiting", () => {
  const outbox = () => createPostgresSlackOutboxStore(db);
  const statuses = async (w: Awaited<ReturnType<typeof world>>) =>
    (await w.rows()).map((row) => [row.dedupeKey, row.status, row.errorCode]);

  test("an answer to every request: no later stage is told, and a row not yet sent is closed unsent", async () => {
    const w = await world({ channel: "web", thread: false });
    await w.parkedAgo(MINUTE);
    await remindParkedGroups(db, ON);
    await outbox().closeUnaddressed();
    expect(await statuses(w)).toEqual([
      [w.keyOf("parked", w.requester), "pending", null],
    ]);
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date(), answeredAt: new Date() })
      .where(eq(pendingRequests.sessionId, w.sessionId));
    await w.parkedAgo(5 * HOUR);
    expect(await remindParkedGroups(db, ON)).toEqual([]);
    await outbox().closeUnaddressed();
    expect(await statuses(w)).toEqual([
      [w.keyOf("parked", w.requester), "failed", "not_addressed"],
    ]);
  });

  test("one request answered and one still waiting: the group is still reminded", async () => {
    const w = await world({ channel: "web", thread: false });
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date(), answeredAt: new Date() })
      .where(eq(pendingRequests.requestId, w.requestIds[0] ?? ""));
    await w.parkedAgo(5 * HOUR);
    await remindParkedGroups(db, ON);
    expect((await w.rows()).map((row) => row.dedupeKey).sort()).toEqual(
      [w.keyOf("parked", w.requester), w.keyOf("first", w.admin)].sort(),
    );
  });

  test("a person who took the pause over (resumed, or paused it themselves) stops the reminders", async () => {
    for (const taken of [
      { admissionState: "active" as const, pauseReason: null },
      { admissionState: "paused" as const, pauseReason: null },
    ]) {
      const w = await world({ channel: "web", thread: false });
      await w.parkedAgo(MINUTE);
      await remindParkedGroups(db, ON);
      await db.update(sessions).set(taken).where(eq(sessions.id, w.sessionId));
      await w.parkedAgo(5 * HOUR);
      expect(await remindParkedGroups(db, ON)).toEqual([]);
      await outbox().closeUnaddressed();
      expect(await statuses(w)).toEqual([
        [w.keyOf("parked", w.requester), "failed", "not_addressed"],
      ]);
    }
  });

  test("an owner who is the agent's manager no more, or unlinked the account, is not sent the DM written before", async () => {
    for (const lose of ["admin", "link"] as const) {
      const w = await world({ channel: "web", thread: false });
      await w.parkedAgo(5 * HOUR);
      await remindParkedGroups(db, ON);
      if (lose === "admin") {
        await db.delete(agentAdmins).where(eq(agentAdmins.userId, w.admin));
      } else {
        await db
          .update(linkedAccounts)
          .set({
            status: "revoked",
            revokedAt: new Date(),
            revokedReason: "unlinked",
          })
          .where(eq(linkedAccounts.userId, w.admin));
      }
      await outbox().closeUnaddressed();
      expect(
        Object.fromEntries(
          (await statuses(w)).map(([key, ...rest]) => [key, rest]),
        ),
      ).toEqual({
        [w.keyOf("parked", w.requester)]: ["pending", null],
        [w.keyOf("first", w.admin)]: ["failed", "not_addressed"],
      });
    }
  });
});

describe("the agent's summary for the owner home", () => {
  test("counts the sessions parked waiting on approval, whatever their stored status, and not one parked without a park time or answered", async () => {
    const w = await world({ channel: "web", thread: false });
    const count = async () =>
      (
        await agentSummaries(db, w.workspaceId, [w.agentId], {
          userId: w.admin,
          apiKeyId: null,
          agentIds: [],
        })
      ).get(w.agentId)?.parked_wait_count;
    await db
      .update(sessions)
      .set({ status: "idle" })
      .where(eq(sessions.id, w.sessionId));
    expect(await count()).toBe(1);
    // Its starter's alone while kept private.
    await db.insert(sessionShares).values({
      sessionId: w.sessionId,
      ownerId: w.workspaceId,
      workspaceId: w.workspaceId,
      scope: "private",
    });
    expect(await count()).toBe(0);
    // Shared with people by name: an agent's manager may answer there, but only
    // one who is named sees it, from the next read on.
    await db
      .update(sessionShares)
      .set({ scope: "people" })
      .where(eq(sessionShares.sessionId, w.sessionId));
    expect(await count()).toBe(0);
    await db.insert(sessionShareTargets).values({
      id: crypto.randomUUID(),
      workspaceId: w.workspaceId,
      sessionId: w.sessionId,
      userId: w.admin,
      addedBy: w.requester,
    });
    expect(await count()).toBe(1);
    await db
      .delete(sessionShareTargets)
      .where(eq(sessionShareTargets.sessionId, w.sessionId));
    expect(await count()).toBe(0);
    await db
      .delete(sessionShares)
      .where(eq(sessionShares.sessionId, w.sessionId));
    await db
      .update(pendingRequests)
      .set({ parkAt: null })
      .where(eq(pendingRequests.sessionId, w.sessionId));
    expect(await count()).toBe(0);
    await db
      .update(pendingRequests)
      .set({
        parkAt: new Date(),
        resolvedAt: new Date(),
        answeredAt: new Date(),
      })
      .where(eq(pendingRequests.sessionId, w.sessionId));
    expect(await count()).toBe(0);
  });

  for (const kind of ["guest", "external"] as const) {
    test(`counts for a manager told to be ${kind} a question, not an approval they may not give`, async () => {
      const w = await world({ channel: "web", thread: false });
      const count = async () =>
        (
          await agentSummaries(db, w.workspaceId, [w.agentId], {
            userId: w.admin,
            apiKeyId: null,
            agentIds: [],
          })
        ).get(w.agentId)?.parked_wait_count;
      expect(await count()).toBe(1);
      const [install] = await db
        .select({ id: agentIdentities.installationId })
        .from(agentIdentities)
        .where(eq(agentIdentities.agentId, w.agentId));
      await db.insert(slackPeopleKinds).values({
        installationId: install?.id ?? "",
        slackUserId: "U0ADM",
        kind,
        seenAt: new Date(),
      });
      expect(await count()).toBe(0);
      await db
        .update(pendingRequests)
        .set({ kind: "question" })
        .where(eq(pendingRequests.requestId, w.requestIds[0] ?? ""));
      expect(await count()).toBe(1);
    });
  }

  test("does not count a session the cleanup of unused sessions hid, and counts it again once restored", async () => {
    const w = await world({ channel: "web", thread: false });
    const count = async () =>
      (
        await agentSummaries(db, w.workspaceId, [w.agentId], {
          userId: w.admin,
          apiKeyId: null,
          agentIds: [],
        })
      ).get(w.agentId)?.parked_wait_count;
    expect(await count()).toBe(1);
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, {
        sessionId: w.sessionId,
        workspaceId: w.workspaceId,
        state,
      });
      expect(await count(), state).toBe(0);
    }
    await seedSessionCleanup(db, {
      sessionId: w.sessionId,
      workspaceId: w.workspaceId,
      state: "restored",
    });
    expect(await count()).toBe(1);
  });
});

describe("who sees the owner home's parked count", () => {
  test("the agent's managers who may approve: a member who administers it and an owner who does, not an owner who administers no agent", async () => {
    const w = await world({ channel: "web", thread: false });
    const seen = async (userId: string) =>
      (
        await agentSummaries(db, w.workspaceId, [w.agentId], {
          userId,
          apiKeyId: null,
          agentIds: [],
        })
      ).get(w.agentId)?.parked_wait_count;
    // w.admin is a member and the agent's manager; w.owner a workspace owner
    // who manages no agent until made this one's manager below.
    expect(await seen(w.admin)).toBe(1);
    expect(await seen(w.owner)).toBe(0);
    await db.insert(agentAdmins).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      userId: w.owner,
    });
    expect(await seen(w.owner)).toBe(1);
  });

  test.each([
    ["console", { channel: "web" }, { admin: 1, requester: 1 }],
    [
      "public_channel",
      { channel: "slack", conversation: "public" },
      { admin: 1, requester: 1 },
    ],
    // Its members are Slack's to say: the home counts it for no one.
    [
      "private_channel",
      { channel: "slack", conversation: "private" },
      { admin: 0, requester: 0 },
    ],
    // Only its requester may answer a DM's request.
    ["dm", { channel: "slack" }, { admin: 0, requester: 1 }],
  ] as const)(
    "a request asked in %s counts for the agent's managers who may approve it there, and no other",
    async (place, input, expected) => {
      const w = await world({ ...input, thread: false });
      expect((await turnRowPlace(db, async () => [], w.turnRowId))?.place).toBe(
        place,
      );
      // Both are the agent's managers; one of them asked.
      await db.insert(agentAdmins).values({
        workspaceId: w.workspaceId,
        agentId: w.agentId,
        userId: w.requester,
      });
      const seen = async (userId: string) =>
        (
          await agentSummaries(db, w.workspaceId, [w.agentId], {
            userId,
            apiKeyId: null,
            agentIds: [],
            // Each viewer passes the channel's door, as one of its members.
            privateChannels:
              w.conversationId === null ? [] : [w.conversationId],
          })
        ).get(w.agentId)?.parked_wait_count;
      expect({
        admin: await seen(w.admin),
        requester: await seen(w.requester),
      }).toEqual(expected);
    },
  );
});

describe("a private channel session's parked turn, its owner's DM", () => {
  // Four hours on: the agent's manager's stage.
  const adminRow = async (w: Awaited<ReturnType<typeof world>>) => {
    await w.parkedAgo(4 * HOUR + MINUTE);
    await remindParkedGroups(db, ON);
    return (await w.rows()).find(
      (row) => row.dedupeKey === w.keyOf("first", w.admin),
    );
  };
  const cache = async (
    w: Awaited<ReturnType<typeof world>>,
    memberIds: string[],
  ) => {
    const [install] = await db
      .select({ id: slackInstallations.id })
      .from(slackInstallations)
      .innerJoin(slackApps, eq(slackApps.appId, slackInstallations.appId))
      .where(eq(slackApps.agentId, w.agentId));
    if (!install) throw new Error("no install");
    await db.insert(slackChannelMemberCache).values({
      installationId: install.id,
      channelId: "C0CHAN",
      memberIds,
      fetchedAt: new Date(),
    });
  };

  test("a cold cached list still writes the DM, carrying the channel for the sender to ask Slack before it goes", async () => {
    const w = await world({
      channel: "slack",
      conversation: "private",
      thread: false,
    });
    const row = await adminRow(w);
    expect(row?.kind).toBe("approval_dm");
    expect(row?.channelId).toBe("U0ADM");
    expect(row?.body.member_of).toEqual({
      user_id: w.admin,
      channels: [{ agent_id: w.agentId, channel_id: "C0CHAN" }],
    });
  });

  test("a warm list that holds the owner writes the DM with the channel to ask Slack of", async () => {
    const w = await world({
      channel: "slack",
      conversation: "private",
      thread: false,
    });
    await cache(w, ["U0ADM", "U0REQ"]);
    const row = await adminRow(w);
    expect(row?.kind).toBe("approval_dm");
    expect(row?.body.member_of).toEqual({
      user_id: w.admin,
      channels: [{ agent_id: w.agentId, channel_id: "C0CHAN" }],
    });
  });

  test("[보안] it names the work only where Slack is asked who is in the channel, which the row has to name", async () => {
    const w = await world({
      channel: "slack",
      conversation: "private",
      thread: false,
    });
    await db
      .update(sessions)
      .set({ title: "Roll back the release", titleSource: "user" })
      .where(eq(sessions.id, w.sessionId));
    const row = await adminRow(w);
    if (!row?.installationId) throw new Error("no DM");
    const { installationId, sessionId, workspaceId } = row;
    const named = row.body as SurfaceOutboxBody;
    const { member_of: _, ...unnamed } = named;
    await db.insert(slackPeopleKinds).values({
      installationId,
      slackUserId: "U0ADM",
      kind: "member",
      seenAt: new Date(),
    });
    const said = async (body: SurfaceOutboxBody) => {
      const going = { installationId, sessionId, workspaceId, body };
      return (await withNoticeNow(db, going)).body.text;
    };
    expect(await said(named)).toContain("Roll back the release");
    expect(await said(unnamed)).not.toContain("Roll back the release");
    // Nor where what Slack is asked of is another person than is told.
    const { member_of } = named;
    if (!member_of) throw new Error("no channel named");
    expect(
      await said({
        ...named,
        member_of: { ...member_of, user_id: crypto.randomUUID() },
      }),
    ).not.toContain("Roll back the release");
  });

  test("a warm list without the owner writes no DM for them", async () => {
    const w = await world({
      channel: "slack",
      conversation: "private",
      thread: false,
    });
    await cache(w, ["U0REQ"]);
    expect(await adminRow(w)).toBeUndefined();
  });
});

describe("a channel's parked turn, in the thread it was asked in", () => {
  type World = Awaited<ReturnType<typeof world>>;
  const inChannel = (conversation: "public" | "private", thread = true) =>
    world({ channel: "slack", conversation, thread });
  const pass = async (w: World, since: number) => {
    await w.parkedAgo(since);
    await remindParkedGroups(db, ON);
    return w.rows();
  };
  const calledIn = (row: Awaited<ReturnType<World["rows"]>>[number]) =>
    row.body.calls?.people.map(({ user_id }) => user_id).sort();
  const byRoutine = (w: World) =>
    db
      .update(turns)
      .set({ requesterKind: "routine", requesterId: crypto.randomUUID() })
      .where(eq(turns.id, w.turnRowId));
  const closeThread = (w: World) =>
    db
      .update(sessionLinks)
      .set({ closedAt: new Date(), closedReason: "abandoned" })
      .where(eq(sessionLinks.sessionId, w.sessionId));
  const bind = (w: World, set: Partial<typeof surfaceBindings.$inferInsert>) =>
    db
      .update(surfaceBindings)
      .set(set)
      .where(eq(surfaceBindings.workspaceId, w.workspaceId));
  // The work goes on in a code channel opened from its private one.
  const openCodeChannel = async (w: World) => {
    const [install] = await db
      .select({ id: slackInstallations.id })
      .from(slackInstallations)
      .where(eq(slackInstallations.workspaceId, w.workspaceId));
    if (!install) throw new Error("no install");
    await client.exec("SET session_replication_role = replica");
    await db.insert(codeChannels).values({
      id: crypto.randomUUID(),
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      sessionId: w.sessionId,
      installationId: install.id,
      originLinkId: crypto.randomUUID(),
      originChannelId: "C0CHAN",
      originThreadTs: THREAD,
      originPrivate: true,
      requestedSlackUserId: "U0REQ",
      locale: "en",
      state: "open",
      channelId: "C0CODE",
      conversationId: crypto.randomUUID(),
      linkId: crypto.randomUUID(),
      openedAt: new Date(),
    });
    await client.exec("SET session_replication_role = DEFAULT");
  };
  const keptTo = (w: World, code: boolean) =>
    (code ? ["C0CHAN", "C0CODE"] : ["C0CHAN"]).map((channel_id) => ({
      agent_id: w.agentId,
      channel_id,
    }));
  const byChannel = (channels: { channel_id: string }[] | undefined) =>
    channels &&
    [...channels].sort((a, b) => a.channel_id.localeCompare(b.channel_id));

  test("four hours on it calls one of the agent's managers there, again once a day, and writes no one a DM; each line takes the place of the one before", async () => {
    const w = await inChannel("public");
    const { cards } = createPostgresSlackOutboxStore(db);
    if (!cards) throw new Error("no cards");
    const sentUp = async () => {
      await db
        .update(slackOutbox)
        .set({ status: "sent", slackTs: sql`${slackOutbox.seq}::text` })
        .where(
          and(
            eq(slackOutbox.sessionId, w.sessionId),
            eq(slackOutbox.status, "pending"),
          ),
        );
      await cards.markDue();
      const due = await cards.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 });
      const ends = await Promise.all(due.map((row) => cards.standing(row)));
      return due.map((row, n) => [
        row.dedupeKey.split(":")[2],
        ends[n]?.standing,
      ]);
    };
    await pass(w, MINUTE);
    expect(await sentUp()).toEqual([]);
    await pass(w, 5 * HOUR);
    // Not until the new one is up.
    expect(
      (await cards.markDue(),
      await cards.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 })),
    ).toEqual([]);
    expect(await sentUp()).toEqual([["parked", "over"]]);
    await pass(w, 6 * HOUR);
    await pass(w, 30 * HOUR);
    expect(await sentUp()).toContainEqual(["first", "over"]);
    const rows = await w.rows();
    expect(rows.map((row) => [row.dedupeKey, calledIn(row)])).toEqual([
      // The card there mentioned the requester already.
      [w.keyOf("parked", w.requester, true), undefined],
      [w.keyOf("first", w.linkId ?? "", true), [w.admin]],
      [w.keyOf("day_1", w.linkId ?? "", true), [w.admin]],
    ]);
    for (const row of rows) {
      expect(row).toMatchObject({
        kind: "failure_notice",
        channelId: "C0CHAN",
        threadTs: THREAD,
      });
    }
    expect(rows[1]?.body.calls).toMatchObject({
      people: [{ slack_user_id: "U0ADM", as: "agent_admin" }],
      kept_to: [],
    });
  });

  test("a routine's work has no requester: its park calls the agent's managers", async () => {
    const w = await inChannel("public");
    await byRoutine(w);
    const rows = await pass(w, MINUTE);
    expect(rows.map((row) => [row.channelId, calledIn(row)])).toEqual([
      ["C0CHAN", [w.admin]],
    ]);
  });

  test("a routine's work none of the agent's managers has a Slack account for says once in its thread that it waits, and no more once it is answered", async () => {
    const w = await inChannel("public");
    await byRoutine(w);
    await db.delete(linkedAccounts).where(eq(linkedAccounts.userId, w.admin));
    for (const since of [MINUTE, 5 * HOUR, 30 * HOUR]) await pass(w, since);
    const [row, ...more] = await w.rows();
    expect(more).toEqual([]);
    expect(row).toMatchObject({
      kind: "failure_notice",
      dedupeKey: w.keyOf("parked", w.admin, true),
      channelId: "C0CHAN",
      threadTs: THREAD,
      body: { tells: "approvalWaitParked" },
    });
    // It names nobody, and nothing of what is asked.
    expect(calledIn(row!)).toBeUndefined();
    expect(row?.body.text).not.toMatch(/Bash|ls\b|deploy/);

    await db
      .update(slackOutbox)
      .set({ status: "sent", slackTs: "1700000000.000900" })
      .where(eq(slackOutbox.id, row!.id));
    expect(await settledNotices(db)).toEqual([]);
    await db
      .update(pendingRequests)
      .set({ resolvedAt: new Date(), answeredAt: new Date() })
      .where(eq(pendingRequests.sessionId, w.sessionId));
    expect(await settledNotices(db)).toMatchObject([
      { tells: "approvalWaitParked", standing: "over" },
    ]);
  });

  test("and nowhere once its thread is muted, closed or its channel gone, nor again once an owner links one", async () => {
    const quiet = {
      muted: (w: World) =>
        db
          .update(sessionLinks)
          .set({ muted: true })
          .where(eq(sessionLinks.sessionId, w.sessionId)),
      closed: closeThread,
      gone: (w: World) => bind(w, { status: "gone" }),
    };
    for (const how of Object.values(quiet)) {
      const w = await inChannel("public");
      await byRoutine(w);
      await db.delete(linkedAccounts).where(eq(linkedAccounts.userId, w.admin));
      await how(w);
      expect(await pass(w, MINUTE)).toEqual([]);
    }

    const w = await inChannel("public");
    await byRoutine(w);
    const unlinked = await db
      .delete(linkedAccounts)
      .where(eq(linkedAccounts.userId, w.admin))
      .returning();
    await pass(w, MINUTE);
    await db.insert(linkedAccounts).values(unlinked);
    expect(await pass(w, 2 * MINUTE)).toHaveLength(1);
    expect(calledIn((await pass(w, 5 * HOUR))[1]!)).toEqual([w.admin]);
  });

  test("a private channel's work, a routine's too, names every channel it is kept to", async () => {
    for (const code of [false, true]) {
      for (const routine of [false, true]) {
        const w = await inChannel("private");
        if (routine) await byRoutine(w);
        if (code) await openCodeChannel(w);
        const rows = await pass(w, 5 * HOUR);
        const call = rows.find((row) => row.dedupeKey.includes(":first:"));
        expect(byChannel(call?.body.calls?.kept_to)).toEqual(keptTo(w, code));
        expect(rows.map((row) => row.kind)).not.toContain("approval_dm");
      }
    }
  });

  test("with its thread gone the people it would call get a DM, of a private channel only as members of every one", async () => {
    for (const kept of ["public", "private", "code"] as const) {
      for (const routine of [false, true]) {
        const w = await inChannel(kept === "public" ? "public" : "private");
        if (routine) await byRoutine(w);
        if (kept === "code") await openCodeChannel(w);
        await closeThread(w);
        const rows = await pass(w, 5 * HOUR);
        const dm = rows.find(
          (row) => row.dedupeKey === w.keyOf("first", w.admin),
        );
        expect(dm).toMatchObject({ kind: "approval_dm", channelId: "U0ADM" });
        expect(byChannel(dm?.body.member_of?.channels)).toEqual(
          kept === "public" ? undefined : keptTo(w, kept === "code"),
        );
      }
    }
  });

  test("a channel that is gone or waits for approval takes no line: each stage is a DM", async () => {
    for (const set of [
      { status: "gone" },
      { surfaceKind: "private_channel", status: "pending_approval" },
    ] as const) {
      const w = await inChannel("public");
      await bind(w, set);
      const rows = await pass(w, 5 * HOUR);
      expect(rows.map((row) => row.dedupeKey).sort()).toEqual(
        [w.keyOf("parked", w.requester), w.keyOf("first", w.admin)].sort(),
      );
      for (const row of rows) {
        expect(row.kind).toBe("approval_dm");
        expect(row.body.member_of?.channels).toEqual(
          set.status === "gone" ? undefined : keptTo(w, false),
        );
      }
    }
  });

  test("a line that never got to its thread is told in DMs, once, unless an emergency stop ended it", async () => {
    const ends = [
      ["failed", "not_in_channel", true],
      ["uncertain", "lease_expired", true],
      ["failed", TURN_EMERGENCY_STOPPED_REASON, false],
      ["sent", null, false],
    ] as const;
    for (const [status, errorCode, turned] of ends) {
      const w = await inChannel("private");
      await pass(w, 5 * HOUR);
      await db
        .update(slackOutbox)
        .set({
          status,
          errorCode,
          ...(status === "sent" && { slackTs: THREAD }),
        })
        .where(eq(slackOutbox.sessionId, w.sessionId));
      const dms = async () =>
        (await pass(w, 6 * HOUR)).filter((row) => row.kind === "approval_dm");
      const written = await dms();
      expect(written.map((row) => row.dedupeKey).sort()).toEqual(
        turned
          ? [w.keyOf("parked", w.requester), w.keyOf("first", w.admin)].sort()
          : [],
      );
      for (const row of written) {
        expect(row.body.member_of?.channels).toEqual(keptTo(w, false));
      }
      await db
        .update(slackOutbox)
        .set({ status: "failed", errorCode: "not_member" })
        .where(
          and(
            eq(slackOutbox.sessionId, w.sessionId),
            eq(slackOutbox.kind, "approval_dm"),
          ),
        );
      expect(await dms()).toHaveLength(written.length);
    }
  });

  test("a lost line that its group expired is told in a DM while an answer still carries it on", async () => {
    for (const answered of [false, true]) {
      const w = await inChannel("public");
      await db
        .update(pendingRequests)
        .set({ expiresAt: sql`now() - interval '1 minute'` })
        .where(eq(pendingRequests.sessionId, w.sessionId));
      await expireParkedGroups(db, ON);
      await bind(w, { status: "gone" });
      await createPostgresSlackOutboxStore(db).closeUnaddressed();
      if (answered) {
        await db
          .update(pendingRequests)
          .set({ answeredAt: new Date() })
          .where(eq(pendingRequests.sessionId, w.sessionId));
      }
      for (const told of [answered ? [] : [w.sessionId], []]) {
        expect(await remindParkedGroups(db, ON)).toEqual(told);
      }
      const dms = (await w.rows()).filter((row) => row.kind === "approval_dm");
      expect(dms.map((row) => [row.dedupeKey, row.body.tells])).toEqual(
        answered
          ? []
          : [[w.keyOf("expired", w.requester), "approvalWaitExpired"]],
      );
    }
  });

  test("a stage told in the thread is not told again in DMs once the thread is gone", async () => {
    const w = await inChannel("public");
    const before = await pass(w, 5 * HOUR);
    await closeThread(w);
    expect(await pass(w, 6 * HOUR)).toHaveLength(before.length);
  });

  test("a DM written while the channel was public does not go once it is private, unless the work is one person's own", async () => {
    const statusAfter = async (own: "none" | "handed" | "private") => {
      const w = await inChannel("public", false);
      if (own === "handed") {
        await db
          .update(sessions)
          .set({ handedByAgentId: crypto.randomUUID() })
          .where(eq(sessions.id, w.sessionId));
      }
      if (own === "private") {
        await db.insert(sessionShares).values({
          sessionId: w.sessionId,
          ownerId: w.workspaceId,
          workspaceId: w.workspaceId,
          scope: "private",
        });
      }
      await pass(w, MINUTE);
      await db
        .update(surfaceBindings)
        .set({ surfaceKind: "private_channel" })
        .where(eq(surfaceBindings.workspaceId, w.workspaceId));
      await createPostgresSlackOutboxStore(db).closeUnaddressed();
      return (await w.rows()).map((row) => [row.kind, row.status]);
    };
    expect(await statusAfter("none")).toEqual([["approval_dm", "failed"]]);
    expect(await statusAfter("handed")).toEqual([["approval_dm", "pending"]]);
    expect(await statusAfter("private")).toEqual([["approval_dm", "pending"]]);
  });
});

describe("once one person has answered, the calls to the others", () => {
  test.each(["deny", "allow"] as const)(
    "with %s: the thread's call and each sent DM are taken up to be closed, and not before",
    async (decision) => {
      for (const thread of [true, false]) {
        const w = await world({
          channel: thread ? "slack" : "web",
          ...(thread && { conversation: "public" }),
          thread,
        });
        await w.parkedAgo(30 * HOUR);
        await remindParkedGroups(db, ON);
        await db
          .update(slackOutbox)
          .set({ status: "sent", slackTs: THREAD })
          .where(eq(slackOutbox.sessionId, w.sessionId));
        const { cards } = createPostgresSlackOutboxStore(db);
        if (!cards) throw new Error("no cards");
        const take = async () => {
          await cards.markDue();
          return cards.claim({ limit: 10, leaseMs: 30_000, graceMs: 0 });
        };
        // The thread's later line takes the place of the one on the park.
        expect((await take()).map((claim) => claim.dedupeKey)).toEqual(
          thread ? [w.keyOf("parked", w.requester, true)] : [],
        );
        const pausedBy = (pauseReason: "awaiting_input" | null) =>
          db
            .update(sessions)
            .set({ pauseReason })
            .where(eq(sessions.id, w.sessionId));
        await pausedBy(null);
        expect(await take()).toEqual([]);
        await pausedBy("awaiting_input");
        await db
          .update(pendingRequests)
          .set({ expiresAt: sql`now() - interval '1 minute'` })
          .where(eq(pendingRequests.sessionId, w.sessionId));
        expect(await take()).toEqual([]);
        await expireParkedGroups(db, ON);
        expect(await take()).toEqual([]);
        const { answer } = createPendingRequestService({
          authorization: databasePolicy(db),
          store: createPostgresPendingRequests(db),
        });
        await answer(
          callerFor(
            {
              kind: "user",
              id: w.owner,
              workspace_id: w.workspaceId,
              role: "owner",
              scopes: [...scopesForRole("owner")],
            },
            { kind: "web" },
            crypto.randomUUID(),
          ),
          w.sessionId,
          {
            idempotencyKey: crypto.randomUUID(),
            body: {
              request_id: w.requestIds[0] ?? "",
              kind: "permission",
              decision,
            },
          },
        );
        const taken = await take();
        expect(taken.map((claim) => claim.dedupeKey).sort()).toEqual(
          (thread
            ? [w.keyOf("day_1", w.linkId ?? "", true)]
            : [
                w.keyOf("parked", w.requester),
                w.keyOf("day_1", w.requester),
                w.keyOf("day_1", w.admin),
              ]
          ).sort(),
        );
        for (const claim of taken) {
          expect(await cards.turnWaits(claim)).toBe(false);
        }
      }
    },
  );
});

describe("slack_outbox_channel_check", () => {
  test("an approval wait's DM may name a Slack user as its channel; no other kind may", async () => {
    const w = await world({ channel: "web", thread: false });
    await w.parkedAgo(MINUTE);
    await remindParkedGroups(db, ON);
    const [row] = await w.rows();
    if (!row) throw new Error("no row");
    const failed = await db
      .insert(slackOutbox)
      .values({
        ...row,
        id: crypto.randomUUID(),
        seq: undefined,
        kind: "failure_notice",
        dedupeKey: `other:${crypto.randomUUID()}`,
      })
      .then(
        () => "inserted",
        (error: unknown) =>
          String((error as { cause?: unknown }).cause ?? error),
      );
    expect(failed).toContain("slack_outbox_channel_check");
    expect(
      await db
        .select({ n: sql<number>`count(*)::int` })
        .from(slackOutbox)
        .where(
          and(
            eq(slackOutbox.sessionId, w.sessionId),
            eq(slackOutbox.kind, "approval_dm"),
          ),
        ),
    ).toEqual([{ n: 1 }]);
  });
});

/**
 * Leaves the row the removed `timed_park_enabled` key had in the table, which
 * nothing reads; null leaves none.
 */
async function leaveRemovedSwitchRow(value: boolean | null) {
  if (value === null) return;
  await db
    .insert(installationConfig)
    .values({ key: "timed_park_enabled", value })
    .onConflictDoUpdate({ target: installationConfig.key, set: { value } });
}

const PASS = { limit: 100, dryRun: false };

describe("what a parked request's listing says its lapse does (on_expiry)", () => {
  const onExpiry = async (sessionId: string, ownerId: string) =>
    (
      (await createPostgresPendingRequests(db).listOpen(ownerId, sessionId)) ??
      []
    ).map((request) => request.on_expiry);
  // The list joins the attempt that asked; the world seeds none.
  const asked = async (sessionId: string) => {
    await client.exec("SET session_replication_role = replica");
    await db.insert(attempts).values({
      id: "attempt-1",
      sessionId,
      executionId: `exec-${sessionId}`,
      leaseEpoch: 0,
      executionGeneration: 0,
      authRevision: 0,
      state: "exited",
      leaseExpiresAt: new Date(0),
    });
    await client.exec("SET session_replication_role = DEFAULT");
  };

  test("a system park holds, with no row or whatever row the removed switch left; so does a person's pause; a drain park carries on", async () => {
    const w = await world({ channel: "web", thread: false });
    await w.parkedAgo(MINUTE);
    await asked(w.sessionId);
    const owner = w.workspaceId;
    expect(await onExpiry(w.sessionId, owner)).toEqual(["hold", "hold"]);
    await leaveRemovedSwitchRow(true);
    expect(await onExpiry(w.sessionId, owner)).toEqual(["hold", "hold"]);
    // A person took the pause over.
    await db
      .update(sessions)
      .set({ pauseReason: null })
      .where(eq(sessions.id, w.sessionId));
    expect(await onExpiry(w.sessionId, owner)).toEqual(["hold", "hold"]);
    // The worker drained: the session stayed active.
    await db
      .update(sessions)
      .set({ admissionState: "active" })
      .where(eq(sessions.id, w.sessionId));
    expect(await onExpiry(w.sessionId, owner)).toEqual([
      "carry_on",
      "carry_on",
    ]);
  });

  test("a request held past its expiry keeps no session from the cleanup, so the open lists leave it out while the cleanup hides its session", async () => {
    const w = await world({ channel: "web", thread: false });
    await db
      .update(pendingRequests)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(pendingRequests.sessionId, w.sessionId));
    await asked(w.sessionId);
    const owner = w.workspaceId;
    const store = createPostgresPendingRequests(db);
    const listed = async () => [
      ((await store.listOpen(owner, w.sessionId)) ?? []).length,
      (
        await store.listOpenAcross(
          owner,
          { userId: null, apiKeyId: null, agentIds: [] },
          10,
        )
      ).length,
    ];
    expect(await listed()).toEqual([2, 2]);
    expect(await cleanupKeepOf(db, w.sessionId, closeWithoutSurface)).toBe(
      "none",
    );
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, {
        sessionId: w.sessionId,
        workspaceId: owner,
        state,
      });
      expect(await listed(), state).toEqual([0, 0]);
    }
    await seedSessionCleanup(db, {
      sessionId: w.sessionId,
      workspaceId: owner,
      state: "restored",
    });
    expect(await listed()).toEqual([2, 2]);
  });
});

describe("a parked group that lapses with no answer", () => {
  const lapse = (sessionId: string) =>
    db
      .update(pendingRequests)
      .set({ expiresAt: sql`now() - interval '1 minute'` })
      .where(eq(pendingRequests.sessionId, sessionId));

  test("a console session's requester is told in a DM that it expired and the task is paused, to answer it or carry on in its session on the web", async () => {
    const w = await world({ channel: "web", thread: false });
    await lapse(w.sessionId);
    expect(await expireParkedGroups(db, PASS)).toEqual([w.sessionId]);
    const told = (await w.rows()).filter((row) =>
      row.dedupeKey.includes(":expired:"),
    );
    expect(told.map((row) => [row.kind, row.dedupeKey])).toEqual([
      ["approval_dm", w.keyOf("expired", w.requester)],
    ]);
    expect((told[0]?.body as { text: string }).text).toBe(
      TEXT.approvalWaitExpired,
    );
    // Once: a second pass finds nothing left to expire.
    expect(await expireParkedGroups(db, PASS)).toEqual([]);
    // The group waits no more, yet its expiry's line still goes.
    await createPostgresSlackOutboxStore(db).closeUnaddressed();
    expect(
      (await w.rows())
        .filter((row) => row.dedupeKey.includes(":expired:"))
        .map((row) => [row.status, row.errorCode]),
    ).toEqual([["pending", null]]);
  });

  test("a DM session's requester is told in its thread that the task is paused, to answer it or carry on there", async () => {
    const w = await world({ channel: "slack", thread: true });
    await lapse(w.sessionId);
    await expireParkedGroups(db, PASS);
    const told = (await w.rows()).filter((row) =>
      row.dedupeKey.includes(":expired:"),
    );
    expect(told.map((row) => [row.kind, row.dedupeKey])).toEqual([
      ["failure_notice", w.keyOf("expired", w.requester, true)],
    ]);
    expect((told[0]?.body as { text: string }).text).toBe(
      TEXT.approvalWaitExpired,
    );
    await createPostgresSlackOutboxStore(db).closeUnaddressed();
    expect(
      (await w.rows())
        .filter((row) => row.dedupeKey.includes(":expired:"))
        .map((row) => [row.status, row.errorCode]),
    ).toEqual([["pending", null]]);
  });

  for (const left of [null, true]) {
    test(`with ${left === null ? "no row" : "a true row"} for the removed switch, no group held at its expiry is left untold: the requester is told it is paused`, async () => {
      const w = await world({ channel: "slack", thread: true });
      await leaveRemovedSwitchRow(left);
      await lapse(w.sessionId);
      await expireParkedGroups(db, PASS);
      expect(
        (await w.rows())
          .filter((row) => row.dedupeKey.includes(":expired:"))
          .map((row) => [row.kind, row.dedupeKey]),
      ).toEqual([["failure_notice", w.keyOf("expired", w.requester, true)]]);
    });
  }
});

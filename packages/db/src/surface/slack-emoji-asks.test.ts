import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import { SLACK_FEATURES } from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresSlackEmojiStore } from "./slack-emoji-asks.ts";
import {
  openSlackRequestMark,
  slackRequestMarksDue,
} from "./slack-request-marks.ts";

const TEAM = "T0EMOJI";
const CHANNEL = "C0EMOJI";
const THREAD = "1792800000.000100";

let client: PGlite;
let db: Database;
let workspaceId: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);
beforeEach(() => {
  workspaceId = randomUUID();
});
afterAll(() => client.close());

const store = () => createPostgresSlackEmojiStore(db);

/** An agent of the workspace whose app is in the channel. */
async function inChannel(
  over: {
    scopes?: string[];
    status?: "ready" | "pending_approval";
    mode?: "on" | "off";
  } = {},
) {
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [release] = await db
    .select({ agentId: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (release === undefined) throw new Error("no release");
  const { agentId } = release;
  const installationId = randomUUID();
  const appId = `A${installationId.slice(0, 8)}`;
  await db.insert(schema.slackApps).values({
    id: randomUUID(),
    workspaceId,
    kind: "agent",
    agentId,
    state: "created",
    appId,
    clientId: "1.1",
    redirectUrl: "https://console.example/cb",
    botScopes: over.scopes ?? [...SLACK_FEATURES.quick_asks.scopes],
  });
  await db.insert(schema.slackInstallations).values({
    id: installationId,
    workspaceId,
    appId,
    teamId: TEAM,
    status: "verified",
    botUserId: "U0BOT",
    verifiedAt: new Date(),
  });
  await db.insert(schema.surfaceBindings).values({
    id: randomUUID(),
    workspaceId,
    agentId,
    surface: "slack",
    installationId,
    externalSurfaceId: CHANNEL,
    surfaceKind: "public_channel",
    mode: over.mode ?? "on",
    ceilingActions: [],
    ceilingDisclosure: "summary",
    ...(over.status === undefined ? {} : { status: over.status }),
  });
  return agentId;
}

const agentsIn = (self: string) =>
  store().agentsIn({
    workspaceId,
    teamId: TEAM,
    channelId: CHANNEL,
    threadTs: THREAD,
    self,
  });

describe("the agents an emoji in a channel could be for", () => {
  test("every agent told reads the same ones, in the same order", async () => {
    const agents = [await inChannel(), await inChannel(), await inChannel()];
    const lists = await Promise.all(agents.map(agentsIn));
    expect(lists[0]?.map((one) => one.agentId)).toEqual([...agents].sort());
    expect(lists[1]).toEqual(lists[0] ?? []);
    expect(lists[2]).toEqual(lists[0] ?? []);
  });

  test("one whose app may not read emoji is left out, as Slack tells it of none; another workspace's too", async () => {
    const agent = await inChannel();
    await inChannel({ scopes: ["chat:write"] });
    const mine = workspaceId;
    workspaceId = randomUUID();
    await inChannel();
    workspaceId = mine;
    expect((await agentsIn(agent)).map((one) => one.agentId)).toEqual([agent]);
  });

  test("one turned off there is not called on", async () => {
    const off = await inChannel({ mode: "off" });
    const on = await inChannel();
    expect(
      new Map((await agentsIn(on)).map((one) => [one.agentId, one.callable])),
    ).toEqual(
      new Map([
        [off, false],
        [on, true],
      ]),
    );
  });
});

describe("the emoji on a message a turn is to answer", () => {
  /** A message an agent with the scope was asked by, its turn as given. */
  async function askedOf(turn: {
    state: "decided" | "no_decision";
    decision: "reply" | "spawn_task" | null;
    givenUp: boolean;
    /** Where its answer's row stands; absent, it has none. */
    said?: "sent" | "pending";
  }) {
    const agentId = await inChannel({ scopes: ["reactions:write"] });
    const conversationId = randomUUID();
    const topicId = randomUUID();
    const turnId = randomUUID();
    await db.transaction(async (tx) => {
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      await tx.execute(sql`
        INSERT INTO conversations (id, workspace_id, agent_id, kind, team_id, channel_id)
        VALUES (${conversationId}, ${workspaceId}, ${agentId}, 'channel', ${TEAM}, ${CHANNEL})`);
      await tx.execute(sql`
        INSERT INTO conversation_topics (id, workspace_id, agent_id,
          conversation_id, conversation_kind, slack_team_id, slack_channel_id,
          slack_thread_ts)
        VALUES (${topicId}, ${workspaceId}, ${agentId}, ${conversationId},
          'channel', ${TEAM}, ${CHANNEL}, ${THREAD})`);
      await tx.execute(sql`
        INSERT INTO conversation_turns (id, workspace_id, agent_id,
          conversation_id, topic_id, origin, state, requester_kind,
          requester_id, decision, decision_reason, answer_text, ended_at,
          given_up_at)
        VALUES (${turnId}, ${workspaceId}, ${agentId}, ${conversationId},
          ${topicId}, 'm2', ${turn.state}, 'user', ${randomUUID()},
          ${turn.decision}, ${turn.decision === null ? null : "asked"},
          ${turn.decision === "reply" ? "Here it is." : null}, now(),
          ${turn.givenUp ? sql`now()` : null})`);
      await tx.execute(sql`
        INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
          channel_id, ts, kind, conversation_turn_id)
        VALUES (${workspaceId}, ${agentId}, ${TEAM}, ${CHANNEL}, ${THREAD},
          'mention', ${turnId})`);
      if (turn.said !== undefined) {
        await tx.execute(sql`
          INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
            installation_id, kind, channel_id, thread_ts, body, dedupe_key,
            status, conversation_turn_id)
          VALUES (${randomUUID()}, ${workspaceId}, ${agentId}, ${randomUUID()},
            ${randomUUID()}, 'conversation_reply', ${CHANNEL}, ${THREAD},
            '{"text": "Here it is."}', ${`said:${turnId}`}, ${turn.said},
            ${turnId})`);
      }
      await openSlackRequestMark(tx, {
        workspaceId,
        agentId,
        teamId: TEAM,
        channelId: CHANNEL,
        askTs: THREAD,
      });
    });
    return slackMark(agentId);
  }
  const slackMark = async (agentId: string) =>
    (await slackRequestMarksDue(db, 100)).find(
      (mark) => mark.agentId === agentId,
    );

  test.each(["reply", "spawn_task"] as const)(
    "a %s on its way shows it is at work; one an emergency stop gave up shows nothing more",
    async (decision) => {
      const turn = { state: "decided", decision } as const;
      expect(await askedOf({ ...turn, givenUp: false })).toMatchObject({
        wanted: "eyes",
        final: false,
      });
      expect(await askedOf({ ...turn, givenUp: true })).toMatchObject({
        wanted: "none",
        final: true,
      });
    },
  );

  test.each([
    ["sent", "white_check_mark"],
    ["pending", "none"],
  ] as const)(
    "a turn a stop gave up with its answer %s shows %s",
    async (said, wanted) => {
      expect(
        await askedOf({
          state: "decided",
          decision: "reply",
          givenUp: true,
          said,
        }),
      ).toMatchObject({ wanted, final: true });
    },
  );

  test("nor does one given up before it decided", async () => {
    expect(
      await askedOf({ state: "no_decision", decision: null, givenUp: true }),
    ).toMatchObject({ wanted: "none", final: true });
  });
});

describe("one ask of an emoji on a message", () => {
  const claim = (agentId: string, ts: string, over = {}) =>
    store().claim({
      workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      postTs: THREAD,
      ask: "take",
      ts,
      agentId,
      ...over,
    });
  const later = () =>
    db.execute(sql`UPDATE slack_emoji_asks
      SET created_at = created_at - interval '11 minutes'
      WHERE workspace_id = ${workspaceId}::uuid`);

  test("the first holds it, asked again or not; another emoji and another message are their own", async () => {
    const agent = await inChannel();
    expect(await claim(agent, "1.1")).toBe(true);
    expect(await claim(agent, "1.1")).toBe(true);
    expect(await claim(agent, "1.2", { ask: "look" })).toBe(true);
    expect(await claim(agent, "1.3", { postTs: "1792800000.000200" })).toBe(
      true,
    );
  });

  test("one that became nothing gives way: to the same agent at once, to another once it had its time", async () => {
    const agent = await inChannel();
    const other = await inChannel();
    expect(await claim(agent, "1.1")).toBe(true);
    expect(await claim(agent, "1.2")).toBe(true);
    expect(await claim(other, "1.3")).toBe(false);
    await later();
    expect(await claim(other, "1.3")).toBe(true);
    expect(await claim(agent, "1.2")).toBe(false);
  });

  test("once it is work, it stays that ask's own, tried again, and gives way to no other", async () => {
    const agent = await inChannel();
    const other = await inChannel();
    expect(await claim(agent, "1.1")).toBe(true);
    const sessionId = randomUUID();
    await db.insert(schema.sessions).values({
      id: sessionId,
      ownerId: workspaceId,
      workspaceId,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: await makeFixtureRelease(db, { workspaceId }),
      ...sessionPinColumns(),
    });
    await db.insert(schema.conversationEngagements).values({
      sessionId,
      workspaceId,
      agentId: agent,
      teamId: TEAM,
      channelId: CHANNEL,
      ts: "1.1",
      kind: "mention",
    });
    expect(await claim(agent, "1.1")).toBe(true);
    expect(await claim(agent, "1.2")).toBe(false);
    await later();
    expect(await claim(other, "1.1")).toBe(false);
    expect(await claim(other, "1.3")).toBe(false);
  });
});

describe("how the routine drafted in a message's thread stands", () => {
  const OTHER_CHANNEL = "C0ELSEWHERE";
  const at = (agentId: string, threadTs = THREAD) =>
    store().routineAt({
      workspaceId,
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs,
      agentId,
    });

  /** A routine of the agent's, as a press of its card made it. */
  async function routineOf(
    tx: Database,
    agentId: string,
    over: { state?: string; channelId?: string; told?: boolean } = {},
  ) {
    const id = randomUUID();
    const state = over.state ?? "on";
    await tx.execute(sql`
      INSERT INTO routines (id, workspace_id, agent_id, name, instructions,
        schedule, time_zone, installation_id, channel_id, state,
        paused_reason, deleted_at, told_updates)
      VALUES (${id}, ${workspaceId}, ${agentId}, 'Sum up', 'Sum up the channel',
        '{"kind": "once", "date": "2026-12-31", "time": "09:00"}', 'Asia/Seoul',
        ${randomUUID()}, ${over.channelId ?? CHANNEL}, ${state},
        ${state === "paused" ? "person" : null},
        ${state === "deleted" ? sql`now()` : null},
        ${over.told ? "[]" : null}::jsonb)`);
    return id;
  }

  /** The draft a turn in the thread put up; `routine`, as it was started. */
  async function drafted(
    agentId: string,
    how: {
      routine?: Parameters<typeof routineOf>[2];
      expired?: boolean;
      card?: boolean;
      /** In a DM's talk: known by the message alone. */
      talk?: boolean;
      hidden?: boolean;
      age?: number;
    } = {},
  ) {
    const conversationId = randomUUID();
    const turnId = randomUUID();
    await db.transaction(async (transaction) => {
      const tx = transaction as unknown as Database;
      await tx.execute(sql`SET LOCAL session_replication_role = replica`);
      const routineId =
        how.routine === undefined
          ? null
          : await routineOf(tx, agentId, how.routine);
      const [held] = rowsOf<{ id: string }>(
        await tx.execute(sql`
          SELECT id FROM conversation_topics WHERE agent_id = ${agentId}`),
      );
      const topicId = held?.id ?? randomUUID();
      if (held === undefined) {
        await tx.execute(sql`
          INSERT INTO conversation_topics (id, workspace_id, agent_id,
            conversation_id, conversation_kind, slack_team_id,
            slack_channel_id, slack_thread_ts, floor, slack_placed_at)
          VALUES (${topicId}, ${workspaceId}, ${agentId}, ${conversationId},
            ${how.talk ? "dm" : "channel"}, ${TEAM}, ${CHANNEL},
            ${how.talk ? null : THREAD}, ${how.talk === true},
            ${how.talk ? sql`now()` : null})`);
      }
      await tx.execute(sql`
        INSERT INTO conversation_turns (id, workspace_id, agent_id,
          conversation_id, topic_id, origin, state, requester_kind,
          requester_id, decision, decision_reason, answer_text, ended_at)
        VALUES (${turnId}, ${workspaceId}, ${agentId}, ${conversationId},
          ${topicId}, 'm2', 'decided', 'user', ${randomUUID()}, 'reply',
          'asked', 'Here it is.', now())`);
      await tx.execute(sql`
        INSERT INTO conversation_engagements (workspace_id, agent_id, team_id,
          channel_id, ts, kind, conversation_turn_id)
        VALUES (${workspaceId}, ${agentId}, ${TEAM}, ${CHANNEL},
          ${how.talk ? THREAD : `${Date.now()}.${turnId.replace(/\D/g, "").slice(0, 6)}`},
          'mention', ${turnId})`);
      const opened = sql`now() - make_interval(hours => ${how.age ?? 1})`;
      if (how.card) {
        await tx.execute(sql`
          INSERT INTO routine_cards (id, workspace_id, agent_id, act, subject,
            routine_id, topic_id, turn_id, changes, target, channel_id,
            closed_to_guests, created_at, decided_by_user_id, decided_at)
          VALUES (${randomUUID()}, ${workspaceId}, ${agentId}, 'make',
            'make:Sum up', ${routineId}, ${topicId}, ${turnId}, '{}', '{}',
            ${CHANNEL}, false, ${opened},
            ${routineId === null ? null : randomUUID()},
            ${routineId === null ? null : sql`now()`})`);
      } else {
        await tx.execute(sql`
          INSERT INTO routine_proposals (id, workspace_id, agent_id,
            conversation_id, topic_id, turn_id, installation_id, channel_id,
            draft, state, opened_at, expires_at, started_by_user_id,
            started_at, routine_id)
          VALUES (${randomUUID()}, ${workspaceId}, ${agentId},
            ${conversationId}, ${topicId}, ${turnId}, ${randomUUID()},
            ${CHANNEL}, '{}', ${routineId === null ? "open" : "started"},
            ${opened}, ${how.expired ? sql`now() - interval '1 minute'` : sql`now() + interval '1 day'`},
            ${routineId === null ? null : randomUUID()},
            ${routineId === null ? null : sql`now()`}, ${routineId})`);
      }
      if (how.hidden) {
        await tx.execute(sql`
          INSERT INTO hidden_conversations (id, workspace_id, topic_id,
            slack_team_id, slack_channel_id, slack_thread_ts, state, reason,
            hider_saw, hidden_at)
          VALUES (${randomUUID()}, ${workspaceId}, ${topicId}, ${TEAM},
            ${CHANNEL}, ${THREAD}, 'hidden', 'other', true, now())`);
      }
    });
  }

  const rows = async () =>
    rowsOf(
      await db.execute(sql`
        SELECT (SELECT count(*)::int FROM routines) AS routines,
          (SELECT count(*)::int FROM routine_proposals) AS drafts,
          (SELECT count(*)::int FROM routine_cards) AS cards`),
    )[0];

  test.each([
    ["on", "on"],
    ["paused", "paused"],
    ["ended", "ended"],
    ["deleted", "deleted"],
  ] as const)(
    "one started and now %s is told so, by either card, and nothing is drafted for it",
    async (state, told) => {
      for (const card of [false, true]) {
        const agentId = await inChannel();
        await drafted(agentId, { routine: { state }, card });
        const before = await rows();
        expect(await at(agentId)).toBe(told);
        expect(await rows()).toEqual(before);
      }
    },
  );

  test("one not started is a draft, until its time to start is over", async () => {
    const waiting = await inChannel();
    await drafted(waiting);
    expect(await at(waiting)).toBe("draft");
    const over = await inChannel();
    await drafted(over, { expired: true });
    expect(await at(over)).toBe("expired");
  });

  test("of one that posts elsewhere, only that it was started is told", async () => {
    const agentId = await inChannel();
    await drafted(agentId, {
      routine: { state: "paused", channelId: OTHER_CHANNEL },
    });
    expect(await at(agentId)).toBe("unseen");
  });

  test("one no guest is to know of is not told, nor one in a hidden thread", async () => {
    const closed = await inChannel();
    await drafted(closed, { routine: { told: true } });
    expect(await at(closed)).toBeNull();
    const hidden = await inChannel();
    await drafted(hidden, { routine: {}, hidden: true });
    expect(await at(hidden)).toBeNull();
  });

  test("the last one drafted counts; another agent's and another thread's do not", async () => {
    const agentId = await inChannel();
    await drafted(agentId, { routine: { state: "on" }, age: 5 });
    await drafted(agentId, { routine: { state: "paused" }, age: 2 });
    expect(await at(agentId)).toBe("paused");
    expect(await at(agentId, "1792800001.000100")).toBeNull();
    expect(await at(await inChannel())).toBeNull();
  });

  test("in a DM's talk it is known by the message that asked for it", async () => {
    const agentId = await inChannel();
    await drafted(agentId, { routine: {}, talk: true });
    expect(await at(agentId)).toBe("on");
  });
});

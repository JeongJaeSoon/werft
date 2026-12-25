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
import { askForHeldSlackFeatures } from "@werft-ai/testkit/slack-features";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { makeFixtureRelease, sessionPinColumns } from "../testing/spec-pins.ts";
import { createPostgresSlackEmojiStore } from "./slack-emoji-asks.ts";
import {
  openSlackRequestMark,
  slackRequestMarksDue,
} from "./slack-request-marks.ts";

const TEAM = "T0EMOJI";
const CHANNEL = "C0EMOJI";
const THREAD = "1792800000.000100";

askForHeldSlackFeatures("quick_asks");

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

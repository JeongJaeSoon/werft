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
import {
  type ConversationId,
  type ConversationTurnId,
  conversationIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
} from "@werft-ai/contracts";
import {
  type ConversationViewer,
  createChannelReads,
  type HeldChannelRead,
  type TurnChannelRead,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { tablesHolding } from "../testing/tables-holding.ts";
import { answerChannelsRead } from "./answer-channels.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import {
  createPostgresChannelReadStore,
  turnChannelReads,
} from "./turn-channel-reads.ts";

const {
  channelContexts,
  conversations,
  conversationTopics,
  slackInstallations,
  surfaceBindings,
  workspaces,
} = schema;
const TEAM = "T0HERE";

describe("a turn's channel reads on PostgreSQL", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const agentId = randomUUID();
  const install = randomUUID();
  const home = conversationIdSchema.parse(randomUUID());
  const topicId = conversationTopicIdSchema.parse(randomUUID());
  const viewer: ConversationViewer = {
    userId: randomUUID(),
    agentIds: [agentId],
    presentIn: [],
  };
  const store = () => createPostgresChannelReadStore(db);

  async function agentOf(workspaceId: string, id: string) {
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-${id.slice(0, 8)}`, name: "ws" })
      .onConflictDoNothing();
    await fixtureAgent(db, {
      id,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `a-${id.slice(0, 8)}`,
      name: "agent",
    });
  }
  async function installOf(
    id: string,
    workspaceId: string,
    teamId: string = TEAM,
  ) {
    await db.insert(slackInstallations).values({
      id,
      workspaceId,
      appId: `A${id.slice(0, 8).toUpperCase()}`,
      teamId,
      botUserId: "U0BOT",
      status: "verified",
      verifiedAt: new Date(),
    });
  }
  /** A channel the agent is in, turned on; the id of its binding. */
  async function bind(
    channelId: string,
    values: Partial<typeof surfaceBindings.$inferInsert> = {},
  ) {
    const id = randomUUID();
    await db.insert(surfaceBindings).values({
      id,
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId: install,
      externalSurfaceId: channelId,
      surfaceKind: "public_channel",
      mode: "on",
      membership: "joined",
      ceilingActions: [],
      ceilingDisclosure: "summary",
      ...values,
    });
    return id;
  }
  async function conversationIn(channelId: string, id: ConversationId) {
    await db.insert(channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: TEAM,
      channelId,
    });
    await db.insert(conversations).values({
      id,
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId,
    });
    return id;
  }
  const look = (
    channelId: string,
    asked: {
      viewer?: ConversationViewer | null;
      installationId?: string | null;
    } = {},
  ) =>
    store().agentChannel({
      turn: {
        workspaceId: ws,
        agentId,
        installationId:
          asked.installationId === undefined ? install : asked.installationId,
      },
      channelId,
      viewer: asked.viewer === undefined ? viewer : asked.viewer,
    });

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await agentOf(ws, agentId);
    await installOf(install, ws);
    await bind("C0HOME");
    await conversationIn("C0HOME", home);
    await db.insert(conversationTopics).values({
      id: topicId,
      workspaceId: ws,
      agentId,
      conversationId: home,
      conversationKind: "channel",
      slackTeamId: TEAM,
      slackChannelId: "C0HOME",
      slackThreadTs: "300.000001",
    });
  }, 60_000);
  afterAll(() => client.close());

  describe("the channel an agent is connected to", () => {
    test("is judged with no conversation there, and asking makes none", async () => {
      await bind("C0NEW");
      const count = async () => (await db.select().from(conversations)).length;
      const before = await count();
      expect(await look("C0NEW")).toEqual({
        installationId: install,
        teamId: TEAM,
        channelId: "C0NEW",
        conversationId: null,
        private: false,
        joined: true,
        on: true,
        externalShared: false,
        sharingObservedAt: null,
        seen: true,
      });
      expect(await count()).toBe(before);
    });

    test("is seen by one who may use the agent alone", async () => {
      expect((await look("C0HOME"))?.seen).toBe(true);
      const outside = { ...viewer, agentIds: [] };
      expect((await look("C0HOME", { viewer: outside }))?.seen).toBe(false);
      expect((await look("C0HOME", { viewer: null }))?.seen).toBe(false);
    });

    test("is private when Slack said so, or no one knows its kind, and seen by one present in it", async () => {
      await bind("C0PRIV", { surfaceKind: "private_channel" });
      const id = await conversationIn(
        "C0PRIV",
        conversationIdSchema.parse(randomUUID()),
      );
      expect(await look("C0PRIV")).toMatchObject({
        private: true,
        conversationId: id,
        seen: false,
      });
      const present = { ...viewer, presentIn: [id] };
      expect((await look("C0PRIV", { viewer: present }))?.seen).toBe(true);
      await bind("C0KIND", { surfaceKind: null, status: "partial" });
      expect(await look("C0KIND")).toMatchObject({
        private: true,
        seen: false,
      });
    });

    test("is not another workspace's, another agent's or another Slack team's", async () => {
      const otherWs = randomUUID();
      const otherAgent = randomUUID();
      const otherInstall = randomUUID();
      await agentOf(otherWs, otherAgent);
      await installOf(otherInstall, otherWs, "T0ELSEWHERE");
      await bind("C0THEIRS", {
        workspaceId: otherWs,
        agentId: otherAgent,
        installationId: otherInstall,
      });
      const colleague = randomUUID();
      const colleagueInstall = randomUUID();
      await agentOf(ws, colleague);
      await installOf(colleagueInstall, ws);
      await bind("C0COLLEAGUE", {
        agentId: colleague,
        installationId: colleagueInstall,
      });
      const secondTeam = randomUUID();
      await installOf(secondTeam, ws, "T0SECOND");
      await bind("C0SECOND", { installationId: secondTeam });
      for (const channelId of ["C0THEIRS", "C0COLLEAGUE", "C0SECOND"]) {
        expect(await look(channelId)).toBeNull();
      }
      // A web turn has no install of its own: any of its agent's, no other's.
      const web = { installationId: null };
      expect(await look("C0SECOND", web)).toMatchObject({ teamId: "T0SECOND" });
      expect(await look("C0THEIRS", web)).toBeNull();
      expect(await look("C0COLLEAGUE", web)).toBeNull();
    });

    test("is not joined once the agent left, waits for approval or an invite, or the channel is archived", async () => {
      const id = await bind("C0LEFT", { surfaceKind: "private_channel" });
      const conversationId = await conversationIn(
        "C0LEFT",
        conversationIdSchema.parse(randomUUID()),
      );
      const now = (values: Partial<typeof surfaceBindings.$inferInsert>) =>
        db
          .update(surfaceBindings)
          .set(values)
          .where(eq(surfaceBindings.id, id));
      for (const values of [
        { status: "left" },
        { status: "pending_approval" },
        { status: "ready", membership: "awaiting_invite" },
        { status: "ready", membership: null },
      ] as const) {
        await now(values);
        expect((await look("C0LEFT"))?.joined).toBe(false);
      }
      await now({ status: "ready", membership: "joined" });
      expect((await look("C0LEFT"))?.joined).toBe(true);
      await db
        .update(conversations)
        .set({ channelState: "archived" })
        .where(eq(conversations.id, conversationId));
      expect((await look("C0LEFT"))?.joined).toBe(false);
      await now({ status: "revoked", revokedAt: new Date() });
      expect(await look("C0LEFT")).toBeNull();
    });

    test("is on unless turned off or not listened to, and carries what Slack last said of its sharing", async () => {
      await bind("C0OFF", { mode: "off" });
      await bind("C0DEAF", { listen: "off" });
      const at = new Date("2026-12-20T00:00:00.000Z");
      await bind("C0MENTION", {
        listen: "mention",
        externalShared: true,
        externalSharedAt: at,
      });
      expect((await look("C0OFF"))?.on).toBe(false);
      expect((await look("C0DEAF"))?.on).toBe(false);
      expect(await look("C0MENTION")).toMatchObject({
        on: true,
        externalShared: true,
        sharingObservedAt: at,
      });
    });
  });

  test("the team a turn reads in is its own install's, or for a web turn its agent's", async () => {
    const elsewhere = randomUUID();
    await installOf(elsewhere, ws, "T0OTHERAPP");
    await client.query(
      "INSERT INTO slack_apps (id, workspace_id, kind, state, redirect_url, app_id, client_id, agent_id) SELECT $1, $2, 'agent', 'created', 'https://console.example/slack', app_id, 'client', $3 FROM slack_installations WHERE id = $4",
      [randomUUID(), ws, agentId, install],
    );
    const teamOf = (installationId: string | null, workspaceId = ws) =>
      store().teamOf({ workspaceId, agentId, installationId });
    expect(await teamOf(install)).toBe(TEAM);
    expect(await teamOf(null)).toBe(TEAM);
    // Another app's install, or another workspace asking.
    expect(await teamOf(elsewhere)).toBeNull();
    expect(await teamOf(install, randomUUID())).toBeNull();
  });

  test("a channel is read as far back and as many posts at a time as the owner set", async () => {
    const settings = (value: object) =>
      db
        .update(workspaces)
        .set({ settings: value })
        .where(eq(workspaces.id, ws));
    await settings({});
    expect(await store().historyOf(ws)).toEqual({ days: 7, posts: 50 });
    await settings({ channel_history_days: 14, channel_history_posts: 100 });
    expect(await store().historyOf(ws)).toEqual({ days: 14, posts: 100 });
    await settings({});
  });

  describe("what a turn keeps of its reads", () => {
    let turnId: ConversationTurnId;
    const read = (values: Partial<TurnChannelRead> = {}): TurnChannelRead => ({
      channel: { teamId: TEAM, id: "C0HOME", name: "home" },
      method: "history",
      since: new Date("2026-12-10T00:00:00.000Z"),
      until: new Date("2026-12-11T00:00:00.000Z"),
      posts: 3,
      refused: null,
      ...values,
    });
    const shown = (as: ConversationViewer = viewer) =>
      turnChannelReads(db, turnId, as);

    const insertTurn = () =>
      client.query(
        `INSERT INTO conversation_turns (id, workspace_id, agent_id,
           conversation_id, topic_id, origin, state, requester_kind,
           requester_id)
         VALUES ($1, $2, $3, $4, $5, 'm2', 'running', 'agent', $6)`,
        [turnId, ws, agentId, home, topicId, agentId],
      );
    beforeEach(async () => {
      turnId = conversationTurnIdSchema.parse(randomUUID());
      await insertTurn();
    });
    const instead = { text: "said instead", reason: "kept_reason" };
    const decide = () =>
      client.query(
        `UPDATE conversation_turns SET state = 'decided', decision = 'reply',
           decision_reason = 'asked', answer_text = 'the answer',
           ended_at = now()
         WHERE id = $1`,
        [turnId],
      );

    test("a further page widens the period and adds its posts; another way of reading is its own line", async () => {
      expect(await store().record(turnId, read())).toBe("recorded");
      await store().record(
        turnId,
        read({ since: new Date("2026-12-08T00:00:00.000Z"), posts: 4 }),
      );
      await store().record(
        turnId,
        read({ method: "search", since: null, until: null, posts: 1 }),
      );
      const { items, hidden } = await shown();
      expect(hidden).toBe(0);
      expect(items).toHaveLength(2);
      expect(items).toContainEqual({
        channel: { id: "C0HOME", name: "home" },
        method: "history",
        since: "2026-12-08T00:00:00.000Z",
        until: "2026-12-11T00:00:00.000Z",
        posts: 7,
        refused: null,
        read_at: expect.any(String),
      });
      const kept = await store().channelsRead(turnId);
      expect(kept).toHaveLength(2);
      for (const method of ["history", "search"] as const) {
        expect(kept).toContainEqual({
          channelId: "C0HOME",
          channelName: "home",
          method,
          readAt: expect.any(Date),
          ageMs: expect.any(Number),
        });
      }
    });

    test("how long ago a search found posts is told by the first, whatever a later one finds", async () => {
      const search = read({ method: "search", since: null, until: null });
      await store().record(turnId, search);
      await client.query(
        "UPDATE conversation_turn_channel_reads SET read_at = read_at - interval '9 minutes' WHERE turn_id = $1",
        [turnId],
      );
      await store().record(turnId, search);
      const [found] = (await store().channelsRead(turnId)) as HeldChannelRead[];
      expect(found?.ageMs).toBeGreaterThanOrEqual(9 * 60_000);
      expect(found?.ageMs).toBeLessThan(10 * 60_000);
    });

    test("a refusal that may not name the channel is kept with none, and is no channel read", async () => {
      const none = { since: null, until: null, posts: 0 };
      await store().record(
        turnId,
        read({ ...none, channel: null, refused: "private_elsewhere" }),
      );
      expect((await shown()).items).toMatchObject([
        { channel: null, refused: "private_elsewhere" },
      ]);
      expect(await store().channelsRead(turnId)).toEqual([]);
      await expect(
        store().record(turnId, read({ ...none, refused: "not_found" })),
      ).rejects.toThrow();
    });

    test("a reader who may not see a channel is told how many reads they are not shown", async () => {
      await store().record(turnId, read());
      expect(await shown({ ...viewer, agentIds: [] })).toEqual({
        items: [],
        hidden: 1,
      });
    });

    test("the line under the answer is of the other channels it was made from alone", async () => {
      const line = async () =>
        (await answerChannelsRead(db, [turnId])).get(turnId);
      const other = (id: string) => ({ teamId: TEAM, id, name: id });
      // Its own channel, one refused, and one with no post in the period.
      await store().record(turnId, read());
      await store().record(
        turnId,
        read({
          channel: other("C0OFF"),
          since: null,
          until: null,
          posts: 0,
          refused: "channel_off",
        }),
      );
      await store().record(
        turnId,
        read({ channel: other("C0QUIET"), posts: 0 }),
      );
      expect(await line()).toBeUndefined();

      const dayMs = 86_400_000;
      const until = new Date();
      await store().record(
        turnId,
        read({
          channel: other("C0SUPPORT"),
          since: new Date(until.getTime() - 7 * dayMs),
          until,
        }),
      );
      await store().record(
        turnId,
        read({
          channel: { ...other("C0NEWS"), name: null },
          method: "search",
          since: null,
          until: null,
        }),
      );
      expect(await line()).toEqual({
        history: [{ id: "C0SUPPORT", name: "C0SUPPORT", days: 7 }],
        search: [{ id: "C0NEWS", name: null }],
        found_at: expect.any(String),
      });
      // What a search found is said of the turn's own channel too, and the
      // day told is the first search's.
      const first = (await line())?.found_at;
      await store().record(
        turnId,
        read({ method: "search", since: null, until: null }),
      );
      expect(await line()).toMatchObject({
        search: [{ id: "C0NEWS" }, { id: "C0HOME" }],
        found_at: first,
      });
      // Going on to an earlier page widens the period it tells.
      await store().record(
        turnId,
        read({
          channel: other("C0SUPPORT"),
          since: new Date(until.getTime() - 20.5 * dayMs),
          until: new Date(until.getTime() - 7 * dayMs),
        }),
      );
      expect((await line())?.history).toMatchObject([{ days: 21 }]);
      await store().withhold(turnId, "withheld", instead);
      expect(await line()).toBeUndefined();
    });

    test("[보안] no table holds a word of a post a turn read, nor the time or link of one a search found, while it runs or once it answered", async () => {
      const marker = `marker-${randomUUID()}`;
      const holding = (text: string) => tablesHolding(client, text);
      const channel = await look("C0HOME");
      const turn = await store().turnOf(turnId);
      if (channel === null || turn === null) throw new Error("no fixture");
      const ts = `${Math.floor(Date.now() / 1000) - 60}.000100`;
      const said = {
        ts,
        author: { kind: "person" as const, slackUserId: "U0PERSON" },
        text: marker,
      };
      const foundTs = `${Math.floor(Date.now() / 1000) - 120}.000200`;
      const reads = createChannelReads({
        timeZoneOf: async () => null,
        gate: {
          judge: async () => ({ outcome: "open", channel }),
          searchRefusal: async () => null,
          foundRefusal: async () => null,
        },
        store: {
          ...store(),
          teamOf: async () => TEAM,
          searchOf: async () => ({
            on: true,
            pass: "sealed",
            rateLimited: false,
          }),
        },
        openPass: async () => "opened",
        turns: createPostgresConversationReadToolStore(db),
        posts: {
          channelIdOf: async () => "C0HOME",
          posts: async () => ({
            outcome: "read",
            name: "home",
            posts: [said],
            withheld: 0,
            earlierBefore: null,
          }),
          search: async () => ({
            outcome: "found",
            posts: [
              {
                ...said,
                ts: foundTs,
                channel: { id: "C0NEWS", name: "news" },
              },
            ],
          }),
        },
      });
      for (const call of [
        { tool: "read_channel", args: { channel: "home" } },
        { tool: "search_channels", args: { query: "news" } },
      ] as const) {
        expect(await reads.call(turn, call)).toMatchObject({
          outcome: "read",
          text: expect.stringContaining(marker),
        });
      }
      expect(await store().channelsRead(turnId)).toHaveLength(2);
      // The tables' search does find what is kept: the place of a post read
      // where the agent is, among the turn's sources.
      expect(await holding(ts)).toContain("public.conversation_turns");
      // A link to a post is its channel and its time without the dot.
      const never = [marker, foundTs, foundTs.replace(".", "")];
      for (const text of never) expect(await holding(text)).toEqual([]);
      await decide();
      for (const text of never) expect(await holding(text)).toEqual([]);
    });

    test("[보안] a turn may search while neither its workspace nor its agent has it off, and Slack has not said to wait", async () => {
      const set = async (settings: object, off: boolean) => {
        await db
          .update(workspaces)
          .set({ settings })
          .where(eq(workspaces.id, ws));
        await db
          .update(schema.agents)
          .set({ channelSearchOff: off })
          .where(eq(schema.agents.id, agentId));
      };
      const on = async () => (await store().searchOf({ turnId })).on;
      for (const [workspace, agentOff, may] of [
        [undefined, false, true],
        [true, false, true],
        [true, true, false],
        [false, false, false],
        [false, true, false],
      ] as const) {
        await set(
          workspace === undefined ? {} : { channel_search: workspace },
          agentOff,
        );
        expect(await on()).toBe(may);
      }
      await set({}, false);
      const none = { since: null, until: null, posts: 0, channel: null };
      await store().record(
        turnId,
        read({ ...none, method: "search", refused: "search_call_again" }),
      );
      expect((await store().searchOf({ turnId })).rateLimited).toBe(false);
      await store().record(
        turnId,
        read({ ...none, method: "search", refused: "search_rate_limited" }),
      );
      expect((await store().searchOf({ turnId })).rateLimited).toBe(true);
      await decide();
      expect(await on()).toBe(false);
    });

    test("nothing is kept once the turn ended", async () => {
      await decide();
      expect(await store().record(turnId, read())).toBe("turn_ended");
      expect((await shown()).items).toEqual([]);
    });

    test("withheld, the reads say so and the answer kept is what is said instead", async () => {
      await store().record(turnId, read());
      await store().withhold(turnId, "withheld", instead);
      const answer = async () =>
        (
          await client.query<Record<string, unknown>>(
            "SELECT answer_text, decision_reason FROM conversation_turns WHERE id = $1",
            [turnId],
          )
        ).rows[0];
      // Still running: its decision is written with those words.
      expect(await answer()).toEqual({
        answer_text: null,
        decision_reason: null,
      });
      expect(await store().channelsRead(turnId)).toBe("withheld");
      expect((await shown()).items).toMatchObject([{ refused: "withheld" }]);
      await decide();
      await store().withhold(turnId, "withheld", instead);
      expect(await answer()).toEqual({
        answer_text: "said instead",
        decision_reason: "kept_reason",
      });
    });

    test("one whose answer came too late says that, and is still held so", async () => {
      await store().record(turnId, read({ method: "search" }));
      await store().withhold(turnId, "answer_late", instead);
      expect(await store().channelsRead(turnId)).toBe("answer_late");
      expect((await shown()).items).toMatchObject([{ refused: "answer_late" }]);
    });

    test("withheld, the task and the routine it proposed are closed, and no other turn's", async () => {
      const proposals = async (turn: ConversationTurnId) => {
        await client.query(
          `INSERT INTO task_proposals (id, workspace_id, agent_id,
             conversation_id, topic_id, turn_id, source_ts, draft, state,
             opened_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, '300.000001',
             '{"goal":"g","doneWhen":"d","repository":null}', 'open', now(),
             now() + interval '1 day')`,
          [randomUUID(), ws, agentId, home, topicId, turn],
        );
        await client.query(
          `INSERT INTO routine_proposals (id, workspace_id, agent_id,
             conversation_id, topic_id, turn_id, installation_id, channel_id,
             draft, state, opened_at, expires_at)
           VALUES ($1, $2, $3, $4, $5, $6, $7, 'C0HOME', '{}', 'open', now(),
             now() + interval '1 day')`,
          [randomUUID(), ws, agentId, home, topicId, turn, install],
        );
      };
      const statesOf = async (turn: ConversationTurnId) => ({
        task: (
          await client.query<{ state: string; ended: boolean }>(
            "SELECT state, ended_at IS NOT NULL AS ended FROM task_proposals WHERE turn_id = $1",
            [turn],
          )
        ).rows,
        routine: (
          await client.query<{ state: string }>(
            "SELECT state FROM routine_proposals WHERE turn_id = $1",
            [turn],
          )
        ).rows,
      });
      await decide();
      const other = turnId;
      await proposals(other);
      turnId = conversationTurnIdSchema.parse(randomUUID());
      await insertTurn();
      await store().record(turnId, read());
      await decide();
      await proposals(turnId);

      await store().withhold(turnId, "withheld", instead);
      expect(await statesOf(turnId)).toEqual({
        task: [{ state: "expired", ended: true }],
        routine: [{ state: "expired" }],
      });
      expect(await statesOf(other)).toEqual({
        task: [{ state: "open", ended: false }],
        routine: [{ state: "open" }],
      });
    });

    test("the turn is read back as its tool calls are judged by", async () => {
      expect(await store().turnOf(turnId)).toMatchObject({
        turnId,
        workspaceId: ws,
        requester: { kind: "agent", id: agentId },
        place: { kind: "channel", channelId: "C0HOME", private: false },
      });
      const gone = conversationTurnIdSchema.parse(randomUUID());
      expect(await store().turnOf(gone)).toBeNull();
    });
  });
});

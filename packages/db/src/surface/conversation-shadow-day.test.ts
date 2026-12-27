import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { PGlite } from "@electric-sql/pglite";
import {
  type ConversationTurnId,
  conversationCallKeySchema,
} from "@werft-ai/contracts";
import {
  type DueChannelIntroduction,
  type FollowUpTurnWrite,
  hashConversationCallToken,
  runChannelIntroductionPass,
  SHADOW_DAY_MS,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresJudgmentBufferStore } from "../conversations/judgment-buffer.ts";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agents,
  conversationRuntimeReports,
  conversationRuntimeTokens,
  deletedSources,
  slackApps,
  slackInstallations,
  surfaceBindings,
  workspaces,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { migrationsThrough } from "../testing/migrations-through.ts";
import { createPostgresChannelIntroductionTurns } from "./channel-introduction-turns.ts";
import { createPostgresChannelIntroductionStore } from "./channel-introductions.ts";
import {
  beginShadowDay,
  endShadowDays,
  raiseToAnswering,
} from "./conversation-rollout.ts";
import { unnoticedSlackChannels } from "./slack-channel-notices.ts";

const INVITED_AT = new Date("2026-12-18T09:00:00.000Z");
const DAY_OVER = new Date(INVITED_AT.getTime() + SHADOW_DAY_MS);
const DAY_NOT_OVER = new Date(DAY_OVER.getTime() - 1);
// Days begun before any other test's, so a batch of one reads them first.
const LONG_AGO = new Date("2020-01-01T00:00:00.000Z");
const LONG_AGO_LATER = new Date("2020-06-01T00:00:00.000Z");

// The receipts of a new agent's first day, none of a person.
const RAISED = {
  operation: "set_conversation_rollout",
  by: "shadow_day",
  before: "off",
  after: "on",
  actor: null,
};
const BEGUN = {
  operation: "set_agent_proactive",
  by: "shadow_day",
  before: "waiting",
  after: "listening",
  actor: null,
};
const ENDED = { ...BEGUN, before: "listening", after: "on" };

/**
 * `real` as a pass sees it when something is written after it read its list
 * and before it locks the first agent it found: `between` runs once, just
 * before the first transaction starts.
 */
function racing(real: Database, between: () => Promise<unknown>): Database {
  let done = false;
  return new Proxy(real, {
    get(target, prop, receiver) {
      if (prop !== "transaction") return Reflect.get(target, prop, receiver);
      return async (...args: Parameters<Database["transaction"]>) => {
        if (!done) {
          done = true;
          await between();
        }
        return target.transaction(...args);
      };
    },
  });
}

describe("a new agent's shadow day", () => {
  let client: PGlite;
  let db: Database;
  let counter = 0;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  }, 120_000);
  afterAll(async () => {
    await client.close();
  });

  const turns = () =>
    createPostgresChannelIntroductionTurns(db, {
      noticeText: () => "notice",
      openForMs: async () => 60_000,
      greetingText: () => "greeting",
    });

  const turnWrite = (): FollowUpTurnWrite => {
    const turnId = randomUUID() as ConversationTurnId;
    return {
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
      ttlMs: 180_000,
    };
  };

  /**
   * The install's one report: a conversation runtime asked a turn, or none
   * ever did; and whether one is there when a pass looks.
   */
  async function runtime(reported: boolean, there = reported) {
    await db.delete(conversationRuntimeReports);
    await db.delete(conversationRuntimeTokens);
    if (reported) {
      await db
        .insert(conversationRuntimeReports)
        .values({ turnsAtOnce: 1, reportedAt: INVITED_AT });
    }
    if (there) {
      await db.insert(conversationRuntimeTokens).values({
        id: randomUUID(),
        seat: "seat",
        tokenHash: Buffer.from(randomUUID()),
        origin: "env",
        // Ahead of every time a pass here runs at, so it never goes stale.
        reportedAt: new Date("2030-01-01T00:00:00.000Z"),
      });
    }
  }

  /**
   * A new agent, as created now, with its app installed and no channel, on an
   * install a conversation runtime has asked a turn on.
   */
  async function world() {
    await runtime(true);
    counter += 1;
    const workspaceId = randomUUID();
    await db
      .insert(workspaces)
      .values({ id: workspaceId, slug: `ws-shadow-${counter}`, name: "ws" });
    const agentId = randomUUID();
    await fixtureAgent(db, {
      id: agentId,
      workspaceId,
      managingTeamId: await fixtureTeam(db, workspaceId),
      slug: `shadow-${counter}`,
      name: "agent",
      conversationShadowAwaitsInvite: true,
    });
    const appId = `A0SHADOW${counter}`;
    await db.insert(slackApps).values({
      id: randomUUID(),
      workspaceId,
      kind: "agent",
      agentId,
      state: "created",
      appId,
      clientId: `${counter}.9`,
      redirectUrl: "https://console.example/cb",
    });
    const installationId = randomUUID();
    await db
      .insert(slackInstallations)
      .values({ id: installationId, workspaceId, appId, teamId: "T0SHADOW" });
    await db.insert(agentIdentities).values({
      id: randomUUID(),
      workspaceId,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: `U0BOT${counter}`,
      credentialRef: `slack/bot-${counter}`,
    });
    const place = { workspaceId, agentId };

    const bind = (
      channelId: string,
      kind: "public" | "private",
      home = false,
    ) =>
      db.insert(surfaceBindings).values({
        home,
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: kind === "public" ? "public_channel" : "private_channel",
        status: kind === "public" ? undefined : "pending_approval",
        mode: "on",
        listen: "free",
        membership: "joined",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
    const claim = (channelId: string) =>
      createPostgresChannelIntroductionStore(db).claim({
        installationId,
        channelId,
        inviterSlackUserId: "U0PERSON",
      });
    const ofChannel = (channelId: string) =>
      sql`installation_id = ${installationId}::uuid AND channel_id = ${channelId}`;
    /** A person's invite to a bound public channel, at `at`: heard at once. */
    const invite = async (channelId: string, at: Date, home = false) => {
      await bind(channelId, "public", home);
      const claimed = await claim(channelId);
      await db.execute(sql`
        UPDATE channel_introductions
        SET created_at = ${at.toISOString()}::timestamptz,
          queued_at = ${at.toISOString()}::timestamptz
        WHERE ${ofChannel(channelId)}`);
      return claimed;
    };
    /** An invite to a private channel, at `at`: it waits for its approval. */
    const invitePrivate = async (channelId: string, at: Date) => {
      await bind(channelId, "private");
      const claimed = await claim(channelId);
      await db.execute(sql`
        UPDATE channel_introductions
        SET created_at = ${at.toISOString()}::timestamptz
        WHERE ${ofChannel(channelId)}`);
      return claimed;
    };
    /** The private channel's approval, at `at`: only now can it be heard. */
    const approve = async (channelId: string, at: Date) => {
      await db
        .update(surfaceBindings)
        .set({ status: "ready" })
        .where(
          and(
            eq(surfaceBindings.installationId, installationId),
            eq(surfaceBindings.externalSurfaceId, channelId),
          ),
        );
      const step = await createPostgresChannelIntroductionStore(db).approved(
        installationId,
        channelId,
      );
      await db.execute(sql`
        UPDATE channel_introductions
        SET queued_at = ${at.toISOString()}::timestamptz
        WHERE ${ofChannel(channelId)}`);
      return step;
    };
    const due = async (channelId: string): Promise<DueChannelIntroduction> => {
      const found = (await turns().due(1_000)).find(
        (intro) =>
          intro.installationId === installationId &&
          intro.channelId === channelId,
      );
      if (found === undefined) throw new Error("not due");
      return found;
    };
    /**
     * Its guest check passed: the turn of the channel's introduction.
     * `before` runs between the pass reading the introduction and the wake.
     */
    const woken = async (
      channelId: string,
      options: {
        before?: (intro: DueChannelIntroduction) => Promise<unknown>;
        sources?: string[];
      } = {},
    ) => {
      const intro = await due(channelId);
      const placed = await turns().placeAtomic(intro);
      if (placed === null) throw new Error("not placed");
      await options.before?.(intro);
      return turns().wakeAtomic({
        intro: { ...intro, ...placed },
        sources: (options.sources ?? []).map((ts) => ({
          ts,
          slackUserId: "U0WRITER",
        })),
        turn: turnWrite(),
      });
    };
    const setSince = (at: Date) =>
      db
        .update(agents)
        .set({ conversationShadowSince: at })
        .where(eq(agents.id, agentId));
    /** As a person's invite left it, or a person's choice of an older version. */
    const leaveAs = (
      rollout: "off" | "shadow" | "on",
      awaitsInvite: boolean,
      since: Date | null,
    ) =>
      db
        .update(agents)
        .set({
          conversationRollout: rollout,
          conversationShadowAwaitsInvite: awaitsInvite,
          conversationShadowSince: since,
        })
        .where(eq(agents.id, agentId));
    const asPerson = async () => {
      const userId = randomUUID();
      await db.execute(sql`
        INSERT INTO users (id, email, display_name)
        VALUES (${userId}::uuid, ${`${userId}@example.invalid`}, 'u')`);
      return userId;
    };
    const remove = async () => {
      const userId = await asPerson();
      await db.execute(sql`
        UPDATE agents
        SET status = 'archived', deleted_at = now(), deleted_by = ${userId}::uuid
        WHERE id = ${agentId}::uuid`);
    };
    const stop = async () => {
      const userId = await asPerson();
      await db.execute(sql`
        UPDATE agents
        SET status = 'paused', emergency_stopped_at = now(),
          emergency_stopped_by = ${userId}::uuid, emergency_stop_reason = 'test'
        WHERE id = ${agentId}::uuid`);
    };
    const deleteSource = (channelId: string, ts: string) =>
      db.insert(deletedSources).values({
        workspaceId,
        teamId: "T0SHADOW",
        channelId,
        ts,
        deletedAt: new Date(),
      });
    const switchBinding = (channelId: string, mode: "off" | "on") =>
      db
        .update(surfaceBindings)
        .set({ mode })
        .where(
          and(
            eq(surfaceBindings.installationId, installationId),
            eq(surfaceBindings.externalSurfaceId, channelId),
          ),
        );
    const agent = async () => {
      const [row] = await db
        .select({
          rollout: agents.conversationRollout,
          awaitsInvite: agents.conversationShadowAwaitsInvite,
          since: agents.conversationShadowSince,
        })
        .from(agents)
        .where(eq(agents.id, agentId));
      return row;
    };
    const receipts = async () =>
      rowsOf<typeof RAISED>(
        await db.execute(sql`
          SELECT operation, result->>'by' AS by, result->>'before' AS before,
            result->>'after' AS after, actor
          FROM receipts
          WHERE operation IN ('set_agent_proactive', 'set_conversation_rollout')
            AND target_ref->'resource'->>'id' = ${agentId}
          ORDER BY created_at, operation`),
      );
    const introState = async (channelId: string) =>
      rowsOf<{ state: string }>(
        await db.execute(sql`
          SELECT state FROM channel_introductions
          WHERE installation_id = ${installationId}::uuid AND channel_id = ${channelId}`),
      )[0]?.state;
    return {
      place,
      invite,
      invitePrivate,
      approve,
      due,
      woken,
      agent,
      receipts,
      introState,
      setSince,
      leaveAs,
      remove,
      stop,
      deleteSource,
      switchBinding,
    };
  }

  /** A new agent whose first invite began its day at INVITED_AT. */
  async function listening() {
    const w = await world();
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    return w;
  }

  test("a new agent waits at off for its first invite", async () => {
    const w = await world();
    expect(await w.agent()).toEqual({
      rollout: "off",
      awaitsInvite: true,
      since: null,
    });
  });

  test("a person's first invite queues the channel's introduction, and once its guest check passed the agent answers when called and only listens to the rest from that invite, with receipts of no person", async () => {
    const w = await world();
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.agent())?.rollout).toBe("off");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toEqual([BEGUN, RAISED]);
  });

  test("a new agent with only a home channel is introduced there as in any other, so its day begins and it is on a day later", async () => {
    const w = await world();
    expect(await w.invite("C0HOME", INVITED_AT, true)).toBe("queued");
    expect((await w.woken("C0HOME")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    await endShadowDays(db, DAY_OVER, 1_000);
    expect((await w.agent())?.since).toBeNull();
  });

  test("a new agent that does not speak first is greeted, not offered tasks, so its day begins and it is on a day later", async () => {
    const w = await world();
    await db
      .update(agents)
      .set({ proactiveEnabled: false })
      .where(eq(agents.id, w.place.agentId));
    expect(await w.invite("C0QUIET", INVITED_AT)).toBe("queued");
    const intro = await w.due("C0QUIET");
    expect(intro.quiet).toBe(true);
    expect(await turns().greetAtomic(intro, "en")).toBe("greeted");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    await endShadowDays(db, DAY_OVER, 1_000);
    expect((await w.agent())?.since).toBeNull();
    const [offered] = rowsOf<{ count: number }>(
      await db.execute(sql`
        SELECT count(*)::int AS count FROM task_proposals
        WHERE agent_id = ${w.place.agentId}::uuid`),
    );
    expect(offered?.count).toBe(0);
  });

  for (const [name, reported] of [
    ["has ever asked a turn", false],
    ["is there now, though one was", true],
  ] as const)
    test(`no conversation runtime ${name}: a first invite past its guest check is introduced, and the agent stays at off, still waiting, with no receipt`, async () => {
      const w = await world();
      await runtime(reported, false);
      expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
      expect((await w.woken("C0FIRST")).outcome).toBe("issued");
      expect(await w.agent()).toEqual({
        rollout: "off",
        awaitsInvite: true,
        since: null,
      });
      expect(await w.receipts()).toEqual([]);
    });

  test("an agent that answers when called already begins its day while the conversation runtime is away", async () => {
    const w = await world();
    await raiseToAnswering(db, INVITED_AT, 100);
    await runtime(true, false);
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
  });

  test("an invite after a conversation runtime has asked a turn begins the day from that invite, not from the one before", async () => {
    const w = await world();
    await runtime(false);
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    await runtime(true);
    const later = new Date(INVITED_AT.getTime() + 3 * 60 * 60 * 1000);
    expect(await w.invite("C0SECOND", later)).toBe("queued");
    expect((await w.woken("C0SECOND")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: later,
    });
    expect(await w.receipts()).toEqual([BEGUN, RAISED]);
  });

  test("a first invite to a channel with a guest or a person of another organization does not begin the day", async () => {
    const w = await world();
    expect(await w.invite("C0GUESTS", INVITED_AT)).toBe("queued");
    const notAsked = () => {
      throw new Error("asked past the guest check");
    };
    await runChannelIntroductionPass(
      {
        store: turns(),
        guests: async () => "present",
        channel: notAsked,
        wake: notAsked,
        queue: { outcome: notAsked },
        endTurn: notAsked,
        claimMs: 60_000,
        logger: { info: () => {}, warn: () => {} },
        now: () => INVITED_AT.getTime() + 1_000,
      },
      { limit: 1_000, deadline: Number.POSITIVE_INFINITY },
    );
    expect(await w.introState("C0GUESTS")).toBe("guests_present");
    expect(await w.agent()).toEqual({
      rollout: "off",
      awaitsInvite: true,
      since: null,
    });
    expect(await w.receipts()).toEqual([]);
  });

  test("a second channel's invite during the day is introduced but does not move the day", async () => {
    const w = await listening();
    const later = new Date(INVITED_AT.getTime() + 60 * 60 * 1000);
    expect(await w.invite("C0SECOND", later)).toBe("queued");
    expect((await w.woken("C0SECOND")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toEqual([BEGUN, RAISED]);
  });

  test("a millisecond before the day is over the agent still listens; at the day it speaks first, with a receipt of no person", async () => {
    const w = await listening();
    await endShadowDays(db, DAY_NOT_OVER, 1_000);
    expect((await w.agent())?.since).not.toBeNull();
    expect(await endShadowDays(db, DAY_OVER, 1_000)).toBeGreaterThanOrEqual(1);
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: null,
    });
    expect(await w.receipts()).toEqual([BEGUN, RAISED, ENDED]);
  });

  const dayRecord = async (agentId: string) =>
    (
      await db
        .select({
          startedAt: agents.shadowDayStartedAt,
          endedAt: agents.shadowDayEndedAt,
        })
        .from(agents)
        .where(eq(agents.id, agentId))
    )[0];

  test("the pass that turns an agent on after its day keeps when the day began and the pass's own time, and nothing before", async () => {
    const w = await listening();
    expect(await dayRecord(w.place.agentId)).toEqual({
      startedAt: null,
      endedAt: null,
    });
    await endShadowDays(db, DAY_NOT_OVER, 1_000);
    expect(await dayRecord(w.place.agentId)).toEqual({
      startedAt: null,
      endedAt: null,
    });
    const late = new Date(DAY_OVER.getTime() + 90_000);
    await endShadowDays(db, late, 1_000);
    expect(await dayRecord(w.place.agentId)).toEqual({
      startedAt: INVITED_AT,
      endedAt: late,
    });
  });

  test("no conversation runtime has ever asked a turn: a day past its end does not end, and does once one has", async () => {
    const w = await listening();
    await runtime(false);
    const long = new Date(DAY_OVER.getTime() + SHADOW_DAY_MS);
    expect(await endShadowDays(db, long, 1_000)).toBe(0);
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toEqual([BEGUN, RAISED]);
    await runtime(true);
    expect(await endShadowDays(db, DAY_OVER, 1_000)).toBeGreaterThanOrEqual(1);
    expect((await w.agent())?.since).toBeNull();
  });

  test("a runtime that asked once and is not there now: a day past its end turns nothing on until one is back", async () => {
    const w = await listening();
    await runtime(true, false);
    expect(await endShadowDays(db, DAY_OVER, 1_000)).toBe(0);
    expect((await w.agent())?.since).not.toBeNull();
    await runtime(true);
    expect(await endShadowDays(db, DAY_OVER, 1_000)).toBeGreaterThanOrEqual(1);
    expect((await w.agent())?.since).toBeNull();
  });

  test("a new agent raised before its first invite begins its day at that invite as any other", async () => {
    const w = await world();
    await raiseToAnswering(db, INVITED_AT, 1_000);
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toEqual([
      { ...RAISED, by: "answers_when_called" },
      BEGUN,
    ]);
  });

  /** Every day other tests left running is over: a batch then reads only what a test sets up. */
  async function drain() {
    await runtime(true);
    await endShadowDays(db, new Date("2100-01-01T00:00:00.000Z"), 10_000);
  }

  test("a private channel approved more than a day after its invite begins the day at the approval, and the agent listens a day from it", async () => {
    await drain();
    const w = await world();
    expect(await w.invitePrivate("C0PRIVATE", INVITED_AT)).toBe(
      "awaiting_approval",
    );
    const approvedAt = new Date(INVITED_AT.getTime() + 3 * SHADOW_DAY_MS);
    expect(await w.approve("C0PRIVATE", approvedAt)).toBe("queued");
    expect((await w.woken("C0PRIVATE")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: approvedAt,
    });
    const over = new Date(approvedAt.getTime() + SHADOW_DAY_MS);
    await endShadowDays(db, new Date(over.getTime() - 1), 1_000);
    expect((await w.agent())?.since).not.toBeNull();
    expect(await endShadowDays(db, over, 1_000)).toBe(1);
    expect((await w.agent())?.since).toBeNull();
  });

  test("the pass that begins a day does not end it, even when the invite was days before the approval", async () => {
    await drain();
    const w = await world();
    await w.invitePrivate("C0PRIVATE", INVITED_AT);
    const approvedAt = new Date(INVITED_AT.getTime() + 3 * SHADOW_DAY_MS);
    await w.approve("C0PRIVATE", approvedAt);
    expect((await w.woken("C0PRIVATE")).outcome).toBe("issued");
    const samePass = new Date(approvedAt.getTime() + 1_000);
    expect(await endShadowDays(db, samePass, 1_000)).toBe(0);
    expect((await w.agent())?.since).not.toBeNull();
    expect(await w.receipts()).toEqual([BEGUN, RAISED]);
  });

  test("an agent deleted during its day is not turned on, and holds no place in a batch of one", async () => {
    await drain();
    const gone = await listening();
    const live = await listening();
    await gone.setSince(LONG_AGO);
    await live.setSince(LONG_AGO_LATER);
    await gone.remove();
    expect(await endShadowDays(db, DAY_OVER, 1)).toBe(1);
    expect((await live.agent())?.since).toBeNull();
    expect(await gone.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: LONG_AGO,
    });
    expect(await gone.receipts()).toEqual([BEGUN, RAISED]);
  });

  test("an agent deleted after the pass listed it is not turned on", async () => {
    await drain();
    const w = await listening();
    await w.setSince(LONG_AGO);
    await endShadowDays(racing(db, w.remove), DAY_OVER, 1);
    expect((await w.agent())?.since).not.toBeNull();
    expect(await w.receipts()).toEqual([BEGUN, RAISED]);
  });

  test("a day judged again once its agent is locked: a switch an older version moved off meanwhile stays, and a day begun again meanwhile is not over", async () => {
    type Listening = Awaited<ReturnType<typeof listening>>;
    const changes: {
      why: string;
      meanwhile: (w: Listening) => Promise<unknown>;
      left: { rollout: "off" | "on"; since: Date };
    }[] = [
      {
        why: "an older version's choice, which leaves its day behind",
        meanwhile: (w: Listening) => w.leaveAs("off", false, LONG_AGO),
        left: { rollout: "off", since: LONG_AGO },
      },
      {
        why: "a day begun again",
        meanwhile: (w: Listening) => w.setSince(DAY_OVER),
        left: { rollout: "on", since: DAY_OVER },
      },
    ];
    for (const change of changes) {
      await drain();
      const w = await listening();
      await w.setSince(LONG_AGO);
      await endShadowDays(
        racing(db, () => change.meanwhile(w)),
        DAY_OVER,
        1,
      );
      expect({ why: change.why, ...(await w.agent()) }).toEqual({
        why: change.why,
        awaitsInvite: false,
        ...change.left,
      });
      expect(await w.receipts()).toEqual([BEGUN, RAISED]);
    }
  });

  test("a batch reads the days begun longest ago first, and says how many it turned on", async () => {
    await drain();
    const first = await listening();
    const second = await listening();
    // The day begun longest ago is the one with the higher id.
    const [early, late] =
      first.place.agentId > second.place.agentId
        ? [first, second]
        : [second, first];
    await early.setSince(LONG_AGO);
    await late.setSince(LONG_AGO_LATER);
    expect(await endShadowDays(db, DAY_OVER, 1)).toBe(1);
    expect((await early.agent())?.since).toBeNull();
    expect((await late.agent())?.since).not.toBeNull();
    expect(await endShadowDays(db, DAY_OVER, 1)).toBe(1);
    expect((await late.agent())?.since).toBeNull();
  });

  test("a day an older version kept in shadow ends as any other, its agent raised; a switch it moved off, leaving its day behind, is not, and holds no place in a batch of one", async () => {
    await drain();
    const off = await world();
    const live = await world();
    await off.leaveAs("off", false, LONG_AGO);
    await live.leaveAs("shadow", false, LONG_AGO_LATER);
    expect(await endShadowDays(db, DAY_OVER, 1)).toBe(1);
    expect(await live.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: null,
    });
    expect(await live.receipts()).toEqual([
      ENDED,
      { ...RAISED, before: "shadow" },
    ]);
    expect(await off.agent()).toEqual({
      rollout: "off",
      awaitsInvite: false,
      since: LONG_AGO,
    });
    expect(await off.receipts()).toEqual([]);
  });

  test("a channel's place says awaitsInvite until the day begins, and shadowListening only on a day an older version kept in the rollout", async () => {
    const w = await world();
    const read = () =>
      createPostgresJudgmentBufferStore(db).place({
        kind: "channel",
        workspaceId: w.place.workspaceId,
        agentId: w.place.agentId,
        teamId: "T0SHADOW",
        channelId: "C0FIRST",
      });
    expect(await read()).toMatchObject({ awaitsInvite: true });
    await w.leaveAs("on", false, INVITED_AT);
    expect(await read()).not.toHaveProperty("awaitsInvite");
    expect(await read()).not.toHaveProperty("shadowListening");
    await w.leaveAs("shadow", false, INVITED_AT);
    expect(await read()).toMatchObject({
      rollout: "shadow",
      shadowListening: true,
    });
    await w.leaveAs("shadow", false, null);
    expect(await read()).not.toHaveProperty("shadowListening");
  });

  describe("having every agent answer when called", () => {
    const raise = (limit = 1_000) => raiseToAnswering(db, INVITED_AT, limit);
    const proactive = async (agentId: string) =>
      (
        await db
          .select({ enabled: agents.proactiveEnabled })
          .from(agents)
          .where(eq(agents.id, agentId))
      )[0]?.enabled;
    /** None another test left to raise: a batch then reads only this test's. */
    beforeEach(async () => {
      await runtime(true);
      await raise(10_000);
    });

    test.each<
      [string, "off" | "shadow" | "on", boolean, Date | null, object, boolean]
    >([
      [
        "off by a person: answers, speaking first turned off",
        "off",
        false,
        null,
        { rollout: "on", awaitsInvite: false, since: null },
        false,
      ],
      [
        "shadow by a person: answers, speaking first turned off",
        "shadow",
        false,
        null,
        { rollout: "on", awaitsInvite: false, since: null },
        false,
      ],
      [
        "off by a person, an old day left behind: the same",
        "off",
        false,
        LONG_AGO,
        { rollout: "on", awaitsInvite: false, since: null },
        false,
      ],
      [
        "a new agent: answers, and still waits for its first invite",
        "off",
        true,
        null,
        { rollout: "on", awaitsInvite: true, since: null },
        true,
      ],
      [
        "a first day an older version kept in shadow: untouched",
        "shadow",
        false,
        INVITED_AT,
        { rollout: "shadow", awaitsInvite: false, since: INVITED_AT },
        true,
      ],
      [
        "already on: untouched",
        "on",
        false,
        null,
        { rollout: "on", awaitsInvite: false, since: null },
        true,
      ],
    ])("%s", async (_name, rollout, awaits, since, after, speaksFirst) => {
      const w = await world();
      await w.leaveAs(rollout, awaits, since);
      const raised = await raise();
      expect(await w.agent()).toEqual(after as never);
      expect(await proactive(w.place.agentId)).toBe(speaksFirst);
      const moved = rollout === "off" || (rollout === "shadow" && !since);
      expect(raised).toBe(moved ? 1 : 0);
      expect(await w.receipts()).toEqual(
        moved
          ? [{ ...RAISED, by: "answers_when_called", before: rollout }]
          : [],
      );
      expect(await raise()).toBe(0);
    });

    test("with no conversation runtime there, none is raised, whether one reported before or not", async () => {
      const w = await world();
      await w.leaveAs("off", false, null);
      await runtime(false);
      expect(await raise()).toBe(0);
      await runtime(true, false);
      expect(await raise()).toBe(0);
      expect((await w.agent())?.rollout).toBe("off");
      await runtime(true);
      expect(await raise()).toBe(1);
    });

    test("a pass cut short goes on where it stopped: each agent is raised once, its receipt with it", async () => {
      const [first, second] = [await world(), await world()];
      expect(await raise(1)).toBe(1);
      expect(await raise(1)).toBe(1);
      expect(await raise(1)).toBe(0);
      for (const w of [first, second]) {
        expect(await w.receipts()).toHaveLength(1);
      }
    });

    test("an agent raised by another pass after this one listed it is not raised twice, nor one deleted", async () => {
      const w = await world();
      expect(
        await raiseToAnswering(
          racing(db, () => raise()),
          INVITED_AT,
          1,
        ),
      ).toBe(0);
      expect(await w.receipts()).toHaveLength(1);
      const gone = await world();
      expect(
        await raiseToAnswering(racing(db, gone.remove), INVITED_AT, 1),
      ).toBe(0);
      expect(await gone.receipts()).toEqual([]);
    });

    test("a channel owes no notice while the agent waits or its speaking first is off, and one once it is turned on", async () => {
      const told = (w: Awaited<ReturnType<typeof world>>) =>
        unnoticedSlackChannels(db, { limit: 1_000 }).then((channels) =>
          channels
            .filter((channel) => channel.agentId === w.place.agentId)
            .map((channel) => channel.channelId),
        );
      const waiting = await world();
      await waiting.invite("C0WAITING", INVITED_AT);
      const chosen = await world();
      await chosen.leaveAs("off", false, null);
      await chosen.invite("C0CHOSEN", INVITED_AT);
      expect(await raise()).toBe(2);
      expect(await told(waiting)).toEqual([]);
      expect(await told(chosen)).toEqual([]);
      await db
        .update(agents)
        .set({ proactiveEnabled: true })
        .where(eq(agents.id, chosen.place.agentId));
      expect(await told(chosen)).toEqual(["C0CHOSEN"]);
    });
  });

  test("beginShadowDay says whether it began the day: not for a deleted agent, not without a runtime report, once with one, never twice", async () => {
    const deleted = await world();
    await deleted.remove();
    expect(
      await db.transaction((tx) =>
        beginShadowDay(tx, deleted.place, INVITED_AT),
      ),
    ).toBe(false);
    expect((await deleted.agent())?.rollout).toBe("off");
    const w = await world();
    const begin = () =>
      db.transaction((tx) => beginShadowDay(tx, w.place, INVITED_AT));
    await runtime(false);
    expect(await begin()).toBe(false);
    expect((await w.agent())?.rollout).toBe("off");
    await runtime(true);
    expect(await begin()).toBe(true);
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await begin()).toBe(false);
  });

  describe("a first invite whose introduction does not go on begins no day", () => {
    const stillWaiting = async (w: Awaited<ReturnType<typeof world>>) => {
      expect(await w.agent()).toEqual({
        rollout: "off",
        awaitsInvite: true,
        since: null,
      });
      expect(await w.receipts()).toEqual([]);
    };

    test("one another pass moved on after this one read it is left as it is", async () => {
      const w = await world();
      expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
      const { outcome } = await w.woken("C0FIRST", {
        before: (intro) => turns().close(intro, "expired"),
      });
      expect(outcome).toBe("moved");
      await stillWaiting(w);
    });

    test("an agent stopped meanwhile withdraws it", async () => {
      const w = await world();
      expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
      const { outcome } = await w.woken("C0FIRST", { before: () => w.stop() });
      expect(outcome).toBe("withdrawn");
      await stillWaiting(w);
    });

    test("a channel switched off meanwhile withdraws it", async () => {
      const w = await world();
      expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
      const { outcome } = await w.woken("C0FIRST", {
        before: () => w.switchBinding("C0FIRST", "off"),
      });
      expect(outcome).toBe("withdrawn");
      await stillWaiting(w);
    });

    test("a post of it Slack deleted ends it as source_deleted", async () => {
      const w = await world();
      expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
      const ts = "1766048400.000100";
      await w.deleteSource("C0FIRST", ts);
      const { outcome } = await w.woken("C0FIRST", { sources: [ts] });
      expect(outcome).toBe("source_deleted");
      await stillWaiting(w);
    });
  });
});

describe("the agents already there when the first day came apart from the rollout", () => {
  const tag = readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_conversation_first_day_apart"),
  )?.tag;
  let client: PGlite;
  let before: string;

  beforeAll(async () => {
    if (tag === undefined) throw new Error("no first day migration");
    client = new PGlite();
    before = migrationsThrough(tag, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    await client.exec("SET session_replication_role = replica");
  }, 120_000);
  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("a day left behind on an agent already on is over; one waiting, listening or set by a person keeps its values", async () => {
    const kinds = [
      ["on-day-left-behind", "on", false, INVITED_AT],
      ["on-wait-left-behind", "on", true, null],
      ["waiting", "off", true, null],
      ["listening", "shadow", false, INVITED_AT],
      ["off-by-a-person", "off", false, null],
      ["shadow-by-a-person", "shadow", false, null],
    ] as const;
    for (const [slug, rollout, awaits, since] of kinds) {
      await client.query(
        `INSERT INTO agents (id, workspace_id, slug, name, managing_team_id,
           conversation_rollout, conversation_shadow_awaits_invite,
           conversation_shadow_since)
         VALUES ($1, $2, $3, 'a', $4, $5, $6, $7)`,
        [
          randomUUID(),
          randomUUID(),
          slug,
          randomUUID(),
          rollout,
          awaits,
          since,
        ],
      );
    }
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
    const { rows } = await client.query(
      `SELECT slug, conversation_rollout AS rollout,
         conversation_shadow_awaits_invite AS awaits,
         conversation_shadow_since AS since
       FROM agents`,
    );
    const over = { rollout: "on", awaits: false, since: null };
    expect(rows).toHaveLength(kinds.length);
    expect(rows).toEqual(
      expect.arrayContaining(
        kinds.map(([slug, rollout, awaits, since]) => ({
          slug,
          ...(rollout === "on" ? over : { rollout, awaits, since }),
        })),
      ),
    );
  });
});

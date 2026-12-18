import { afterAll, beforeAll, describe, expect, test } from "bun:test";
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
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { migrate } from "../migrate.ts";
import { MIGRATIONS_FOLDER, readJournal } from "../migration-journal.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentIdentities,
  agents,
  conversationRuntimeReports,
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
  endShadowDays,
  setConversationRollout,
} from "./conversation-rollout.ts";

const INVITED_AT = new Date("2026-12-18T09:00:00.000Z");
const DAY_OVER = new Date(INVITED_AT.getTime() + SHADOW_DAY_MS);
const DAY_NOT_OVER = new Date(DAY_OVER.getTime() - 1);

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
    createPostgresChannelIntroductionTurns(db, { noticeText: "notice" });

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

  /** The install's one report: a conversation runtime asked a turn, or none ever did. */
  async function runtime(reported: boolean) {
    await db.delete(conversationRuntimeReports);
    if (reported) {
      await db
        .insert(conversationRuntimeReports)
        .values({ turnsAtOnce: 1, reportedAt: INVITED_AT });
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

    /** A person's invite to a bound channel, at `at`. */
    const invite = async (channelId: string, at: Date) => {
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: "public_channel",
        mode: "on",
        listen: "free",
        membership: "joined",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
      const claimed = await createPostgresChannelIntroductionStore(db).claim({
        installationId,
        channelId,
        inviterSlackUserId: "U0PERSON",
      });
      await db.execute(sql`
        UPDATE channel_introductions SET created_at = ${at.toISOString()}::timestamptz
        WHERE installation_id = ${installationId}::uuid AND channel_id = ${channelId}`);
      return claimed;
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
    /** Its guest check passed: the turn of the channel's introduction. */
    const woken = async (channelId: string) => {
      const intro = await due(channelId);
      const placed = await turns().placeAtomic(intro);
      if (placed === null) throw new Error("not placed");
      return turns().wakeAtomic({
        intro: { ...intro, ...placed },
        sources: [],
        turn: turnWrite(),
      });
    };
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
      rowsOf<{ by: string; before: string; after: string; actor: unknown }>(
        await db.execute(sql`
          SELECT result->>'by' AS by, result->>'before' AS before,
            result->>'after' AS after, actor
          FROM receipts
          WHERE operation = 'set_conversation_rollout'
            AND target_ref->'resource'->>'id' = ${agentId}
          ORDER BY created_at, result->>'after'`),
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
      due,
      woken,
      agent,
      receipts,
      introState,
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

  test("a person's first invite queues the channel's introduction, and once its guest check passed the agent listens in shadow from that invite, with one receipt of no person", async () => {
    const w = await world();
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.agent())?.rollout).toBe("off");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "shadow",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toEqual([
      { by: "shadow_day", before: "off", after: "shadow", actor: null },
    ]);
  });

  test("no conversation runtime has ever asked a turn: a first invite past its guest check is introduced, and the agent stays at off, still waiting, with no receipt", async () => {
    const w = await world();
    await runtime(false);
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("queued");
    expect((await w.woken("C0FIRST")).outcome).toBe("issued");
    expect(await w.agent()).toEqual({
      rollout: "off",
      awaitsInvite: true,
      since: null,
    });
    expect(await w.receipts()).toEqual([]);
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
      rollout: "shadow",
      awaitsInvite: false,
      since: later,
    });
    expect(await w.receipts()).toEqual([
      { by: "shadow_day", before: "off", after: "shadow", actor: null },
    ]);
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
      rollout: "shadow",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toHaveLength(1);
  });

  test("a millisecond before the day is over the agent stays in shadow; at the day it is on, with a receipt of no person", async () => {
    const w = await listening();
    await endShadowDays(db, DAY_NOT_OVER, 1_000);
    expect((await w.agent())?.rollout).toBe("shadow");
    expect(await endShadowDays(db, DAY_OVER, 1_000)).toBeGreaterThanOrEqual(1);
    expect(await w.agent()).toEqual({
      rollout: "on",
      awaitsInvite: false,
      since: null,
    });
    expect(await w.receipts()).toEqual([
      { by: "shadow_day", before: "off", after: "shadow", actor: null },
      { by: "shadow_day", before: "shadow", after: "on", actor: null },
    ]);
  });

  test("no conversation runtime has ever asked a turn: a day past its end turns nothing on, and the agent is on once one has", async () => {
    const w = await listening();
    await runtime(false);
    const long = new Date(DAY_OVER.getTime() + SHADOW_DAY_MS);
    expect(await endShadowDays(db, long, 1_000)).toBe(0);
    expect(await w.agent()).toEqual({
      rollout: "shadow",
      awaitsInvite: false,
      since: INVITED_AT,
    });
    expect(await w.receipts()).toEqual([
      { by: "shadow_day", before: "off", after: "shadow", actor: null },
    ]);
    await runtime(true);
    expect(await endShadowDays(db, DAY_OVER, 1_000)).toBeGreaterThanOrEqual(1);
    expect((await w.agent())?.rollout).toBe("on");
  });

  test("shadow a person chose during the day stays shadow past it, and a later invite is not introduced", async () => {
    const w = await listening();
    const kept = await setConversationRollout(db, {
      ...w.place,
      rollout: "shadow",
      by: "operator_cli",
    });
    expect(kept.outcome).toBe("unchanged");
    expect(await w.agent()).toEqual({
      rollout: "shadow",
      awaitsInvite: false,
      since: null,
    });
    await endShadowDays(
      db,
      new Date(DAY_OVER.getTime() + SHADOW_DAY_MS),
      1_000,
    );
    expect((await w.agent())?.rollout).toBe("shadow");
    expect(await w.invite("C0LATER", DAY_OVER)).toBe("rollout_not_on");
  });

  test("off a person chose before any invite stays off: the invite is not introduced and begins no day", async () => {
    const w = await world();
    await setConversationRollout(db, {
      ...w.place,
      rollout: "off",
      by: "operator_cli",
    });
    expect(await w.invite("C0FIRST", INVITED_AT)).toBe("rollout_not_on");
    await endShadowDays(db, DAY_OVER, 1_000);
    expect(await w.agent()).toEqual({
      rollout: "off",
      awaitsInvite: false,
      since: null,
    });
    expect(await w.receipts()).toEqual([]);
  });

  test("off a person chose during the day stays off past it, and shadow they choose after stays shadow", async () => {
    const w = await listening();
    await setConversationRollout(db, {
      ...w.place,
      rollout: "off",
      by: "operator_cli",
    });
    await endShadowDays(db, DAY_OVER, 1_000);
    expect(await w.agent()).toEqual({
      rollout: "off",
      awaitsInvite: false,
      since: null,
    });
    await setConversationRollout(db, {
      ...w.place,
      rollout: "shadow",
      by: "operator_cli",
    });
    await endShadowDays(db, DAY_OVER, 1_000);
    expect(await w.agent()).toEqual({
      rollout: "shadow",
      awaitsInvite: false,
      since: null,
    });
  });
});

describe("the agents already there when the shadow day came", () => {
  const tag = readJournal(MIGRATIONS_FOLDER).find((entry) =>
    entry.tag.endsWith("_conversation_shadow_day"),
  )?.tag;
  let client: PGlite;
  let before: string;
  const agentId = randomUUID();

  beforeAll(async () => {
    if (tag === undefined) throw new Error("no shadow day migration");
    client = new PGlite();
    before = migrationsThrough(tag, { exclusive: true });
    await migrate(drizzle(client), { migrationsFolder: before });
    await client.exec("SET session_replication_role = replica");
    await client.query(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'a', 'a', $3)",
      [agentId, randomUUID(), randomUUID()],
    );
    await migrate(drizzle(client), { migrationsFolder: MIGRATIONS_FOLDER });
  }, 120_000);
  afterAll(async () => {
    await client.close();
    rmSync(before, { recursive: true, force: true });
  });

  test("keep the switch their people set and wait for no invite; one created after waits", async () => {
    const after = randomUUID();
    await client.query(
      "INSERT INTO agents (id, workspace_id, slug, name, managing_team_id) VALUES ($1, $2, 'b', 'b', $3)",
      [after, randomUUID(), randomUUID()],
    );
    const { rows } = await client.query<{
      id: string;
      conversation_rollout: string;
      conversation_shadow_awaits_invite: boolean;
      conversation_shadow_since: Date | null;
    }>(
      `SELECT id, conversation_rollout, conversation_shadow_awaits_invite,
         conversation_shadow_since
       FROM agents WHERE id IN ($1, $2)`,
      [agentId, after],
    );
    expect(rows.find((row) => row.id === agentId)).toEqual({
      id: agentId,
      conversation_rollout: "off",
      conversation_shadow_awaits_invite: false,
      conversation_shadow_since: null,
    });
    expect(rows.find((row) => row.id === after)).toEqual({
      id: after,
      conversation_rollout: "off",
      conversation_shadow_awaits_invite: true,
      conversation_shadow_since: null,
    });
  });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type ConversationId,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationJudgmentIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
  formatSurfaceRef,
} from "@werft-ai/contracts";
import {
  conversationWorkTool,
  createConversationReadTools,
  createTopicSessionChecks,
  createTurnPeople,
  createWorkFinder,
  hashConversationCallToken,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  createPostgresSessionReader,
  createPostgresWorkReadStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  agentReleases,
  agents,
  agentUsage,
  channelContexts,
  conversations,
  conversationTopics,
  events,
  linkedAccounts,
  sessionLinks,
  sessionShares,
  sessions,
  slackInstallations,
  slackPeopleKinds,
  slackPostAuthors,
  surfaceBindings,
} from "../schema.ts";
import { idOf, person } from "../testing/people.ts";
import { databasePolicy } from "../testing/policy.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresTopicTurnContexts } from "./context-fragments.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { createPostgresWorkStore } from "./find-work.ts";
import { takeMentionCarried } from "./slack-turn-inputs.ts";

const TEAM = "T0ASK";
const APP = "A0ASK";
const PUBLIC = "C0ASK";
const PRIVATE = "C0ASKPRIVATE";
const SAID = "The build passed and I am writing the notes.";

/** A thread with a task. */
type Place = { channelId: string; ts: string; title: string; taskId: string };

/** The kinds of person who ask, by the Slack account each writes with. */
const ASKERS = {
  sees: "U0SEES",
  seesToo: "U0SEESTOO",
  unlinked: "U0UNLINKED",
  noAgent: "U0NOAGENT",
  guest: "U0GUEST",
  /** Linked, but of a kind Slack has not told of. */
  untold: "U0UNTOLD",
} as const;
type Asker = keyof typeof ASKERS;

// A thread's task, as each person who asks about it in the thread is told.
describe("a thread's task is told only to those who may see it", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const installationId = randomUUID();
  const people = new Map<Asker, string>();
  let agentId: string;
  let release: string;
  const channel = new Map<string, ConversationId>();
  const binding = new Map<string, string>();
  /** Who is in the private channel now. */
  const inPrivate = new Set<string>();
  let clock = 0;

  const nextTs = () => {
    clock += 1;
    return `${Math.floor(Date.now() / 1000)}.${String(clock).padStart(6, "0")}`;
  };

  beforeAll(async () => {
    client = await migratedPGlite();
    await client.exec("SET session_replication_role = replica");
    db = drizzle(client, { schema }) as unknown as Database;
    release = await makeFixtureRelease(db, { workspaceId: ws });
    agentId = (
      await db
        .select({ id: agentReleases.agentId })
        .from(agentReleases)
        .where(eq(agentReleases.id, release))
    )[0]?.id as string;
    await db
      .update(agents)
      .set({ conversationRollout: "on" })
      .where(eq(agents.id, agentId));
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: APP,
      teamId: TEAM,
      botUserId: "U0ASKBOT",
      status: "verified",
      verifiedAt: new Date(),
    });
    await db.insert(schema.agentIdentities).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      provider: "slack_bot",
      installationId,
      externalPrincipalId: "U0ASKBOT",
      credentialRef: `slack_app:${installationId}/bot`,
    });
    for (const [channelId, kind] of [
      [PUBLIC, "public_channel"],
      [PRIVATE, "private_channel"],
    ] as const) {
      const bindingId = randomUUID();
      const conversationId = conversationIdSchema.parse(randomUUID());
      binding.set(channelId, bindingId);
      channel.set(channelId, conversationId);
      await db.insert(surfaceBindings).values({
        id: bindingId,
        workspaceId: ws,
        agentId,
        surface: "slack",
        installationId,
        externalSurfaceId: channelId,
        surfaceKind: kind,
        mode: "on",
        listen: "free",
        status: "ready",
        ceilingActions: [],
        ceilingDisclosure: "summary",
        externalSharedAt: new Date(),
      });
      await db.insert(schema.slackChannelMemberCache).values({
        installationId,
        channelId,
        memberIds: [ASKERS.sees, ASKERS.seesToo],
        fetchedAt: new Date(),
      });
      await db
        .insert(channelContexts)
        .values({ id: randomUUID(), workspaceId: ws, teamId: TEAM, channelId });
      await db.insert(conversations).values({
        id: conversationId,
        workspaceId: ws,
        agentId,
        kind: "channel",
        teamId: TEAM,
        channelId,
      });
    }
    for (const asker of [
      "sees",
      "seesToo",
      "noAgent",
      "guest",
      "untold",
    ] as const) {
      const userId = idOf(await person(db, ws, "member"));
      people.set(asker, userId);
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId: ws,
        userId,
        provider: "slack",
        externalTenant: TEAM,
        externalUserId: ASKERS[asker],
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
      inPrivate.add(userId);
    }
    for (const [asker, slackUserId] of Object.entries(ASKERS)) {
      if (asker === "untold") continue;
      await db.insert(slackPeopleKinds).values({
        installationId,
        slackUserId,
        kind: asker === "guest" ? "guest" : "member",
        seenAt: new Date(),
      });
    }
    await db
      .insert(schema.slackPeopleReads)
      .values({ installationId, readAt: new Date() } as never);
    // The agent is its teams' own: whoever may use it is an owner of it.
    await db
      .insert(agentUsage)
      .values({ agentId, workspaceId: ws, scope: "private" })
      .onConflictDoUpdate({
        target: agentUsage.agentId,
        set: { scope: "private" },
      });
    for (const asker of ["sees", "seesToo", "guest", "untold"] as const) {
      await db.insert(schema.agentAdmins).values({
        workspaceId: ws,
        agentId,
        userId: people.get(asker) as string,
      });
    }
  }, 60_000);

  afterAll(() => client.close());

  /** A thread with a task going on in it, whose last words are not posted. */
  async function threadWithTask(
    channelId: string = PUBLIC,
    share?: "private",
  ): Promise<Place> {
    const ts = nextTs();
    const title = `ship ${randomUUID()}`;
    const sessionId = randomUUID();
    await db.insert(sessions).values({
      id: sessionId,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      agentReleaseId: release,
      parentConversationId: channel.get(channelId) as ConversationId,
      createdByUserId: randomUUID(),
      title,
      titleSource: "user",
    });
    await db.insert(sessionLinks).values({
      id: randomUUID(),
      workspaceId: ws,
      ownerId: ws,
      sessionId,
      installationId,
      surfaceBindingId: binding.get(channelId) as string,
      surfaceRef: formatSurfaceRef(channelId, ts),
      channelId,
      threadId: ts,
      openedByTs: ts,
      agentId,
      releaseId: release,
    });
    if (share !== undefined) {
      await db
        .insert(sessionShares)
        .values({ sessionId, ownerId: ws, workspaceId: ws, scope: share });
    }
    await db.insert(events).values({
      sessionId,
      type: "assistant",
      payload: { type: "assistant", text: SAID },
    });
    return { channelId, ts, title, taskId: sessionId };
  }

  /** Posts of the thread, each written by one of the askers; their ts. */
  async function posted(channelId: string, by: readonly (Asker | null)[]) {
    const tss: string[] = [];
    for (const asker of by) {
      const ts = nextTs();
      tss.push(ts);
      // Null: a post whose writer nobody kept.
      if (asker === null) continue;
      await db.insert(slackPostAuthors).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId,
        ts,
        authorKind: "slack_user",
        authorId: ASKERS[asker],
      });
    }
    return tss;
  }

  const issueOf = (turnId: ReturnType<typeof conversationTurnIdSchema.parse>) =>
    ({
      turnId,
      tokenHash: hashConversationCallToken(randomUUID()),
      workspaceId: ws,
      agentId,
      releaseId: null,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      ttlMs: 180_000,
    }) as const;

  type Held = {
    turnId: ReturnType<typeof conversationTurnIdSchema.parse>;
    leaseId: ReturnType<typeof conversationTurnLeaseIdSchema.parse>;
    runtimeId: ReturnType<typeof conversationRuntimeIdSchema.parse>;
    title: string;
    taskId: string;
    /** The first post it answers. */
    firstTs: string;
  };

  /**
   * The turn the thread's posts by `by` make, handed to a runtime: with a
   * mention the first one's own, else the agent's own of a judgment that spoke.
   */
  async function asked(
    place: Place,
    by: readonly (Asker | null)[],
    mention: boolean,
    /** The mention's turn this one tries again. */
    before?: Held,
  ) {
    const conversationId = channel.get(place.channelId) as ConversationId;
    const topicId = conversationTopicIdSchema.parse(randomUUID());
    await db
      .insert(conversationTopics)
      .values({
        id: topicId,
        workspaceId: ws,
        agentId,
        conversationId,
        conversationKind: "channel",
        slackTeamId: TEAM,
        slackChannelId: place.channelId,
        slackThreadTs: place.ts,
      })
      .onConflictDoNothing();
    const [topic] = await db
      .select({ id: conversationTopics.id })
      .from(conversationTopics)
      .where(eq(conversationTopics.slackThreadTs, place.ts));
    const [first, ...rest] =
      before === undefined
        ? await posted(place.channelId, by)
        : [before.firstTs];
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const calls = createPostgresConversationCalls(db, {
      mentionCarried: takeMentionCarried,
    });
    const of = {
      ...issueOf(turnId),
      conversationId,
      topicId: conversationTopicIdSchema.parse(topic?.id),
    };
    if (mention) {
      const issued = await calls.issueMentionTurnAtomic({
        ...of,
        requesterUserId: people.get(by[0] as Asker) as string,
        installationId,
        message: {
          teamId: TEAM,
          channelId: place.channelId,
          ts: first as string,
        },
        written: [],
        ...(before === undefined ? {} : { retryOf: before.turnId }),
        ...(rest.length === 0
          ? {}
          : { carried: { posts: rest, mentions: [], inboundEventIds: [] } }),
      });
      expect(issued.outcome).toBe("issued");
    } else {
      const judgmentId = conversationJudgmentIdSchema.parse(randomUUID());
      await client.query(
        `INSERT INTO conversation_judgments (id, workspace_id, agent_id,
          conversation_id, grade, slack_team_id, slack_channel_id, refs,
          prompt_version, outcome, decision, reason, judged_at, target_ts)
         VALUES ($1, $2, $3, $4, 'buffer_m1', $5, $6, $7, 3, 'judged', 'speak',
          'needs_agent', now(), $8)`,
        [
          judgmentId,
          ws,
          agentId,
          conversationId,
          TEAM,
          place.channelId,
          [first, ...rest],
          first,
        ],
      );
      const issued = await calls.issueUnsolicitedTurnAtomic({
        ...of,
        judgmentId,
        teamId: TEAM,
        channelId: place.channelId,
        sources: [first as string, ...rest],
      });
      expect(issued.outcome).toBe("issued");
    }
    const leaseId = conversationTurnLeaseIdSchema.parse(randomUUID());
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
        state, take_by, take_ms, lease_id, runtime_id, lease_expires_at)
      VALUES (${turnId}::uuid, ${randomUUID()}::uuid, 1, ${of.topicId}::uuid,
        'leased', now(), 0, ${leaseId}::uuid, ${runtimeId}::uuid,
        now() + interval '150 seconds')`);
    return {
      turnId,
      leaseId,
      runtimeId,
      title: place.title,
      taskId: place.taskId,
      firstTs: first as string,
    } satisfies Held;
  }

  const door: Parameters<typeof createTurnPeople>[0]["door"] = {
    membership: async ({ userId }) =>
      inPrivate.has(userId) ? "member" : "not_member",
    slackMembership: async () => "not_member",
  };
  const tools = () =>
    createConversationReadTools({
      store: createPostgresConversationReadToolStore(db),
      threads: {} as never,
      door,
      contexts: { sharing: async () => "internal" } as never,
      sharingOf: {} as never,
    });

  /** What `find_work` tells the turn: of the works listed, or of the one. */
  async function find({ turnId }: Held, args: { id?: string } = {}) {
    const turns = createPostgresConversationReadToolStore(db);
    const turn = await turns.toolTurn(turnId);
    if (turn === null) throw new Error("no turn");
    const tool = conversationWorkTool({
      turns,
      people: createTurnPeople({ store: turns, door }),
      finder: createWorkFinder({
        store: createPostgresWorkStore(db),
        events: createPostgresSessionReader(db),
        consoleOrigin: null,
      }),
      reads: createPostgresWorkReadStore(db),
      readers: { settle: async () => {} },
      authorization: databasePolicy(db),
    });
    const answered = await tool.call(args, { turn, requestId: "r" });
    if (answered.isError) throw new Error(JSON.stringify(answered));
    return JSON.stringify(answered.structuredContent);
  }

  /** What the turn is told of the thread's task. */
  async function told(turn: Held) {
    const progress = await find(turn, { id: turn.taskId });
    const all = progress + (await find(turn));
    return {
      progress: progress.includes(SAID),
      title: all.includes(turn.title),
    };
  }
  const EVERYTHING = { progress: true, title: true };
  const NOTHING = { progress: false, title: false };

  for (const [name, by, expected] of [
    ["who may see it", ["sees"], EVERYTHING],
    ["with no linked account", ["unlinked"], NOTHING],
    ["who may not use the agent", ["noAgent"], NOTHING],
    ["who is a guest", ["guest"], NOTHING],
    ["not known to be a member", ["untold"], NOTHING],
    ["whose post nobody kept the writer of", [null], NOTHING],
    ["of whom all may see it", ["sees", "seesToo"], EVERYTHING],
    ["of whom one may not see it", ["sees", "unlinked"], NOTHING],
    ["of whom only the other may see it", ["unlinked", "sees"], NOTHING],
  ] as const) {
    test(`not mentioned, asked by people ${name}`, async () => {
      const place = await threadWithTask();
      expect(await told(await asked(place, by, false))).toEqual(expected);
    });
  }

  for (const [name, by, expected] of [
    ["who may see it", ["sees"], EVERYTHING],
    ["of whom all may see it", ["sees", "seesToo"], EVERYTHING],
    ["of whom one has no linked account", ["sees", "unlinked"], NOTHING],
    ["of whom one may not use the agent", ["sees", "noAgent"], NOTHING],
  ] as const) {
    test(`mentioned, asked by people ${name}`, async () => {
      const place = await threadWithTask();
      expect(await told(await asked(place, by, true))).toEqual(expected);
    });
  }

  for (const mention of [true, false]) {
    test(`${mention ? "mentioned" : "not mentioned"}, a task shared with others is not told`, async () => {
      const place = await threadWithTask(PUBLIC, "private");
      expect(await told(await asked(place, ["sees"], mention))).toEqual(
        NOTHING,
      );
    });
  }

  test("[보안] a turn told of work gives its answer, none of it from a post deleted before, and none at all once one it was told from is", async () => {
    const [here, resting] = [await threadWithTask(), await threadWithTask()];
    const [asks, before] = [nextTs(), nextTs()];
    const keyOf = (ts: string) => ({
      team_id: TEAM,
      channel_id: PUBLIC,
      ts,
    });
    const deleted = (ts: string) =>
      db.insert(schema.deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: PUBLIC,
        ts,
        deletedAt: new Date(),
      });
    const request = `count ${randomUUID()}`;
    await db.insert(schema.turns).values({
      sessionId: resting.taskId,
      sequence: 1,
      message: request,
      status: "completed",
      sources: { direct: [keyOf(asks)], inherited: [keyOf(before)] },
    });
    const answers = async ({ turnId, leaseId, runtimeId }: Held) =>
      await createPostgresConversationReadToolStore(db).recordDecision({
        turnId,
        leaseId,
        runtimeId,
        decision: { tool: "reply", body: "It goes well.", reason: "asked" },
      });
    const told = async (turn: Held) =>
      (await find(turn)) + (await find(turn, { id: resting.taskId }));

    const during = await asked(here, ["sees"], true);
    expect(await told(during)).toContain(request);
    await deleted(before);
    expect(await answers(during)).toEqual({
      outcome: "recorded",
      state: "voided_by_delete",
    });

    const after = await asked(here, ["sees"], true);
    const all = await told(after);
    expect(all).toContain(resting.title);
    expect(all).toContain(here.title);
    expect(all).not.toContain(request);
    expect(await answers(after)).toEqual({
      outcome: "recorded",
      state: "decided",
    });
  });

  test("a mention's turn tried again is still told as those whose posts it carries may see it", async () => {
    const place = await threadWithTask();
    const first = await asked(place, ["sees", "unlinked"], true);
    await db.execute(sql`
      UPDATE conversation_turn_queue SET state = 'ended', outcome = '{}'::jsonb,
        ended_at = now(), lease_id = NULL, runtime_id = NULL,
        lease_expires_at = NULL
      WHERE turn_id = ${first.turnId}::uuid`);
    expect(await told(await asked(place, ["sees"], true, first))).toEqual(
      NOTHING,
    );
  });

  test("a turn of a judgment that names no post it answers is not told the task", async () => {
    const turn = await asked(await threadWithTask(), ["sees"], false);
    await db
      .update(schema.conversationTurns)
      .set({ inputPosts: null })
      .where(eq(schema.conversationTurns.id, turn.turnId));
    expect(await told(turn)).toEqual(NOTHING);
  });

  test("a turn a follow-up woke is told the task as whom it is for may see it", async () => {
    for (const [asker, expected] of [
      [{ kind: "slack_user", id: ASKERS.sees }, EVERYTHING],
      [{ kind: "user", id: people.get("sees") as string }, EVERYTHING],
      [{ kind: "slack_user", id: ASKERS.unlinked }, NOTHING],
      [{ kind: "user", id: people.get("noAgent") as string }, NOTHING],
    ] as const) {
      const turn = await asked(await threadWithTask(), ["sees"], false);
      await db
        .delete(schema.conversationJudgments)
        .where(eq(schema.conversationJudgments.turnId, turn.turnId));
      await db.execute(sql`
        UPDATE conversation_turns SET input_posts = NULL
        WHERE id = ${turn.turnId}::uuid`);
      await db.execute(sql`
        INSERT INTO conversation_follow_ups (id, workspace_id, agent_id,
          conversation_id, topic_id, armed_turn_id, asked_by_kind, asked_by_id,
          source_ts, created_at, due_at, state, note, woken_turn_id)
        SELECT gen_random_uuid(), workspace_id, agent_id, conversation_id,
          topic_id, gen_random_uuid(), ${asker.kind}, ${asker.id}, ${nextTs()},
          now() - interval '2 hours', now() - interval '1 minute', 'pending',
          'look again', id
        FROM conversation_turns WHERE id = ${turn.turnId}::uuid`);
      expect(await told(turn)).toEqual(expected);
    }
  });

  test("a private channel's task is told to who is in the channel now", async () => {
    const place = await threadWithTask(PRIVATE);
    expect(await told(await asked(place, ["sees"], false))).toEqual(EVERYTHING);
    const userId = people.get("sees") as string;
    inPrivate.delete(userId);
    try {
      const again = await threadWithTask(PRIVATE);
      expect(await told(await asked(again, ["sees"], false))).toEqual(NOTHING);
    } finally {
      inPrivate.add(userId);
    }
  });

  test("a mention by one who may not use the agent now is told nothing of it", async () => {
    const place = await threadWithTask();
    expect(await told(await asked(place, ["noAgent"], true))).toEqual(NOTHING);
  });

  /** Runs `then` with "sees" no longer let to use the agent. */
  async function withoutTheAgent(then: () => Promise<void>) {
    const admin = {
      workspaceId: ws,
      agentId,
      userId: people.get("sees") as string,
    };
    await db
      .delete(schema.agentAdmins)
      .where(eq(schema.agentAdmins.userId, admin.userId));
    try {
      await then();
    } finally {
      await db.insert(schema.agentAdmins).values(admin);
    }
  }

  test("nor a turn asked for by an account linked to no one, whatever is kept of its posts", async () => {
    for (const [asker, expected] of [
      ["sees", EVERYTHING],
      ["unlinked", NOTHING],
    ] as const) {
      const turn = await asked(await threadWithTask(), ["sees"], true);
      await db
        .update(schema.conversationTurns)
        .set({
          requesterKind: "slack_user",
          requesterId: ASKERS[asker],
          inputPosts: null,
        })
        .where(eq(schema.conversationTurns.id, turn.turnId));
      expect(await told(turn)).toEqual(expected);
    }
  });

  test("each read of a turn is judged by what its people may do then", async () => {
    const turn = await asked(await threadWithTask(), ["sees"], true);
    expect(await told(turn)).toEqual(EVERYTHING);
    await withoutTheAgent(async () => {
      expect(await told(turn)).toEqual(NOTHING);
    });
    expect(await told(turn)).toEqual(EVERYTHING);
  });

  describe("the engine session a thread's turns go on in", () => {
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());

    /** Hands turns out as the control host does, over the real store and tools. */
    function handing() {
      const checks = createTopicSessionChecks({
        contexts: createPostgresTopicTurnContexts(db, async () => "internal"),
        turns: createPostgresConversationReadToolStore(db),
        instructions: async () => "",
        progress: tools().progress,
        outsidersRead: async () => false,
      });
      return {
        async out(turn: Held) {
          const [row] = await db
            .select()
            .from(schema.conversationTurns)
            .where(eq(schema.conversationTurns.id, turn.turnId));
          return await checks.handOut(
            {
              turn_id: turn.turnId,
              input: { text: "how is it going?" },
              fresh_input: { text: "" },
              scope: {
                workspace_id: ws,
                agent_id: agentId,
                conversation_id: row?.conversationId,
                topic_id: row?.topicId,
              },
            } as never,
            runtimeId,
            true,
          );
        },
        async end(turn: Held, completed = true) {
          await db.execute(sql`
            UPDATE conversation_turn_queue SET state = 'ended',
              outcome = '{}'::jsonb, ended_at = now(), lease_id = NULL,
              runtime_id = NULL, lease_expires_at = NULL
            WHERE turn_id = ${turn.turnId}::uuid`);
          await db.execute(
            completed
              ? sql`UPDATE conversation_turns SET state = 'decided',
                  decision = 'no_reply', ended_at = now()
                  WHERE id = ${turn.turnId}::uuid`
              : sql`UPDATE conversation_turns SET state = 'no_decision',
                  ended_at = now() WHERE id = ${turn.turnId}::uuid`,
          );
          checks.ended(turn.turnId, completed);
        },
      };
    }

    /** A task of another thread that only "sees" is shown: its giver is theirs. */
    async function ownTask() {
      const { title } = await threadWithTask();
      const giver = randomUUID();
      await db.insert(sessions).values({
        id: giver,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        agentReleaseId: release,
        createdByUserId: people.get("sees") as string,
      });
      await db.insert(sessionShares).values({
        sessionId: giver,
        ownerId: ws,
        workspaceId: ws,
        scope: "private",
      });
      await db
        .update(sessions)
        .set({ handedFromSessionId: giver, handedByAgentId: agentId })
        .where(eq(sessions.title, title));
      return title;
    }

    test("goes on for people who may each see what it may hold", async () => {
      const place = await threadWithTask();
      const { out, end } = handing();
      for (const [by, session] of [
        [["sees"], "drop"],
        [["sees"], "keep"],
        [["seesToo"], "keep"],
        [["seesToo", "sees"], "keep"],
      ] as const) {
        const turn = await asked(place, by, false);
        expect((await out(turn)).topic_session).toBe(session);
        await end(turn);
      }
    });

    test("starts anew for one who may see no task, after a turn that could list some", async () => {
      const elsewhere = await threadWithTask();
      const place = await threadWithTask(PUBLIC, "private");
      const { out, end } = handing();
      const first = await asked(place, ["sees"], true);
      await out(first);
      expect(await find(first)).toContain(elsewhere.title);
      await end(first);
      const second = await asked(place, ["unlinked"], false);
      expect((await out(second)).topic_session).toBe("drop");
    });

    test("starts anew for one who may not see a task that it may hold, ended since or not", async () => {
      // The one still open would hide what the ended one alone does.
      for (const ended of [true, false]) {
        const place = await threadWithTask();
        const title = await ownTask();
        const { out, end } = handing();
        const first = await asked(place, ["sees"], true);
        await out(first);
        // The channel's others may not see it either.
        expect(await find(first)).not.toContain(title);
        if (ended) {
          await db
            .update(sessions)
            .set({
              admissionState: "closed",
              status: "stopped",
              updatedAt: new Date(),
            })
            .where(eq(sessions.title, title));
        }
        await end(first);
        const second = await asked(place, ["seesToo"], true);
        const handed = await out(second);
        expect([ended, handed.topic_session]).toEqual([ended, "drop"]);
        // What it starts anew holds no more than they see.
        await end(second);
        const third = await asked(place, ["seesToo"], true);
        expect((await out(third)).topic_session).toBe("keep");
      }
    });

    test("a session its thread holds counts as its task, whoever asked for it", async () => {
      const place = await threadWithTask(PUBLIC, "private");
      const [task] = await db
        .update(sessions)
        .set({ parentConversationId: null })
        .where(eq(sessions.title, place.title))
        .returning({ id: sessions.id });
      const store = createPostgresConversationReadToolStore(db);
      const { turnId } = await asked(place, ["sees"], true);
      const turn = await store.toolTurn(turnId);
      if (turn === null) throw new Error("no turn");
      const unseen = await store.unseenTasks({
        turn,
        people: [],
        since: new Date(),
      });
      expect(unseen.map(({ sessionId }) => sessionId)).toContain(
        task?.id as string,
      );
    });

    test("starts anew once a task it may hold left its thread or was hidden", async () => {
      const left = async (title: string) => {
        const [task] = await db
          .update(sessions)
          .set({ createdByUserId: people.get("sees") as string })
          .where(eq(sessions.title, title))
          .returning({ id: sessions.id });
        await db.insert(sessionShares).values({
          sessionId: task?.id as string,
          ownerId: ws,
          workspaceId: ws,
          scope: "private",
        });
      };
      const hide = (title: string) =>
        db.execute(sql`INSERT INTO hidden_sessions (hidden_id, session_id, relation)
          SELECT gen_random_uuid(), id, 'own' FROM sessions WHERE title = ${title}`);
      for (const goes of [left, hide]) {
        const place = await threadWithTask();
        const elsewhere = await threadWithTask();
        const { out, end } = handing();
        const first = await asked(place, ["sees"], true);
        await out(first);
        await end(first);
        await goes(elsewhere.title);
        const second = await asked(place, ["sees"], true);
        expect((await out(second)).topic_session).toBe("drop");
      }
    });

    test("goes on past a task made only after its last turn", async () => {
      const place = await threadWithTask();
      const { out, end } = handing();
      const first = await asked(place, ["seesToo"], true);
      await out(first);
      await end(first);
      await db
        .update(sessions)
        .set({ createdAt: new Date(Date.now() + 5 * 60_000) })
        .where(eq(sessions.title, await ownTask()));
      const second = await asked(place, ["seesToo"], true);
      expect((await out(second)).topic_session).toBe("keep");
    });

    test("a failed turn tried again is judged anew, and goes on in nothing", async () => {
      const place = await threadWithTask();
      const { out, end } = handing();
      const first = await asked(place, ["sees"], true);
      await out(first);
      expect(await told(first)).toEqual(EVERYTHING);
      await end(first, false);
      await withoutTheAgent(async () => {
        const again = await asked(place, ["sees"], true, first);
        expect((await out(again)).topic_session).toBe("drop");
        expect(await told(again)).toEqual(NOTHING);
      });
    });

    test("tells one who may see no task of an open proposal, but not what only its draft says", async () => {
      const place = await threadWithTask(PUBLIC, "private");
      const { out, end } = handing();
      const first = await asked(place, ["sees"], true);
      await end(first);
      const [row] = await db
        .select()
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.id, first.turnId));
      await db.insert(schema.taskProposals).values({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        conversationId: row?.conversationId,
        topicId: row?.topicId,
        turnId: first.turnId,
        state: "open",
        effect: "none",
        sourceTs: first.firstTs,
        installationId,
        teamId: TEAM,
        channelId: place.channelId,
        threadTs: place.ts,
        openedAt: new Date(),
        expiresAt: new Date(Date.now() + 3_600_000),
        draft: {
          goal: "finish the export of the ledger",
          doneWhen: "done",
          repository: null,
        },
      } as never);
      const second = await asked(place, ["unlinked"], false);
      const { fresh_input } = await out(second);
      expect(fresh_input.text).toContain("[open proposal]");
      expect(fresh_input.text).not.toContain("ledger");
    });
  });
});

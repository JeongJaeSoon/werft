import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  CONVERSATION_THREAD_PART_CALLS_LEFT,
  CONVERSATION_TURN_TOOL_CALL_LIMIT,
  type ConversationDecision,
  type ConversationId,
  type ConversationRuntimeId,
  type ConversationTurnId,
  type ConversationTurnLeaseId,
  conversationCallIdSchema,
  conversationCallKeySchema,
  conversationIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  conversationTurnLeaseIdSchema,
  SCHEDULED_WORK_TOOL,
} from "@werft-ai/contracts";
import {
  type ConversationRuntimeToken,
  conversationTurnLimitReached,
  createConversationReadTools,
  hashConversationCallToken,
  placeSource,
  readSources,
  type SourceKey,
  sourceSetOf,
  storedSourceSet,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { and, eq, inArray, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import { createPostgresAgentStore } from "../index.ts";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  channelContexts,
  conversations,
  conversationTopics,
  conversationTurnPermits,
  conversationTurns,
  deletedSources,
  memberships,
  sessionShares,
  sessions,
  slackInstallations,
  slackPostAuthors,
  surfaceBindings,
  users,
  workspaces,
} from "../schema.ts";
import { SLACK_WAKE_CHANNEL } from "../slack-wake.ts";
import { rowsOf } from "../statement-rows.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import { idOf, person } from "../testing/people.ts";
import { seedSessionCleanup } from "../testing/session-cleanups.ts";
import { createPostgresConversationCalls } from "./conversation-call-store.ts";
import { createPostgresConversationReadToolStore } from "./conversation-read-tools.ts";
import { beginConversationTurn } from "./conversation-turns.ts";
import { createPostgresChannelReadStore } from "./turn-channel-reads.ts";

const TEAM = "T0READ";
const at = (ts: string) => ({ teamId: TEAM, channelId: "C0OPEN", ts });

describe("the read tools' store on PostgreSQL", () => {
  let client: PGlite;
  let db: Database;
  const ws = randomUUID();
  const agentId = randomUUID();
  const installationId = randomUUID();
  const userId = randomUUID();
  // A public channel the agent is bound to, and one no binding names.
  const open = conversationIdSchema.parse(randomUUID());
  const unbound = conversationIdSchema.parse(randomUUID());
  let thread = 0;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    await db.insert(workspaces).values({ id: ws, slug: "ws-read", name: "ws" });
    await db.insert(users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      passwordHash: "argon2id$placeholder",
      displayName: "person",
    });
    await fixtureAgent(db, {
      id: agentId,
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: "reader",
      name: "reader",
    });
    await db.insert(slackInstallations).values({
      id: installationId,
      workspaceId: ws,
      appId: "A0READ",
      teamId: TEAM,
    });
    await db.insert(surfaceBindings).values({
      id: randomUUID(),
      workspaceId: ws,
      agentId,
      surface: "slack",
      installationId,
      externalSurfaceId: "C0OPEN",
      surfaceKind: "public_channel",
      mode: "on",
      ceilingActions: [],
      ceilingDisclosure: "summary",
    });
    for (const [id, channelId] of [
      [open, "C0OPEN"],
      [unbound, "C0NONE"],
    ] as const) {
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
    }
  }, 60_000);

  afterAll(() => client.close());

  const store = () => createPostgresConversationReadToolStore(db);

  async function topicOf(
    conversationId: ConversationId,
    owner: string = agentId,
  ) {
    const id = conversationTopicIdSchema.parse(randomUUID());
    thread += 1;
    const [row] = await db
      .select({ channelId: conversations.channelId, kind: conversations.kind })
      .from(conversations)
      .where(eq(conversations.id, conversationId));
    await db.insert(conversationTopics).values({
      id,
      workspaceId: ws,
      agentId: owner,
      conversationId,
      conversationKind: row?.kind ?? "channel",
      slackTeamId: TEAM,
      // A DM's thread is in the D… channel Slack sent; its row keeps none.
      slackChannelId: row?.channelId ?? "D0DM",
      slackThreadTs: `300.${String(thread).padStart(6, "0")}`,
    });
    return id;
  }

  /** A running turn of the conversation, leased to a runtime now. */
  async function leased(
    conversationId: ConversationId = open,
    options: {
      sources?: SourceKey[];
      leaseMs?: number;
      overflow?: boolean;
      requester?: { kind: string; id: string };
      /** The input it is a try of, and which try; its own input's first. */
      tryOf?: { inputId: string; attempt: number };
      /** The Slack install the turn came through; the fixture's own. */
      installationId?: string;
      /** The runtime token its lease was taken under; none by default. */
      tokenId?: string;
      /** The agent whose conversation it is; the fixture's own. */
      owner?: string;
      /** Its permit's call token; one nobody holds by default. */
      token?: string;
    } = {},
  ) {
    const topicId = await topicOf(conversationId, options.owner);
    const turnId = conversationTurnIdSchema.parse(randomUUID());
    const leaseId = conversationTurnLeaseIdSchema.parse(randomUUID());
    const runtimeId = conversationRuntimeIdSchema.parse(randomUUID());
    await db.insert(conversationTurns).values({
      id: turnId,
      workspaceId: ws,
      agentId: options.owner ?? agentId,
      conversationId,
      topicId,
      origin: "m2",
      state: "running",
      requesterKind: options.requester?.kind ?? "user",
      requesterId: options.requester?.id ?? userId,
      slackInstallationId: options.installationId ?? installationId,
      sources: storedSourceSet({
        direct: options.sources ?? [],
        inherited: [],
        overflow: options.overflow ?? false,
      }),
    });
    await db.insert(conversationTurnPermits).values({
      turnId,
      tokenHash: hashConversationCallToken(options.token ?? randomUUID()),
      rootKind: "user",
      requesterUserId: userId,
      connectionId: "conn-messages",
      path: "/v1/messages",
      model: "claude-haiku-4-5",
      maxTokens: 256,
      maxRequestBytes: 4_096,
      callKey: conversationCallKeySchema.parse(`turn-${turnId}:m2`),
      expiresAt: new Date(Date.now() + 180_000),
    });
    await db.execute(sql`
      INSERT INTO conversation_turn_queue (turn_id, input_id, attempt, topic_id,
        state, take_by, take_ms, lease_id, runtime_id, lease_expires_at,
        runtime_token_id)
      VALUES (${turnId}::uuid, ${options.tryOf?.inputId ?? randomUUID()}::uuid,
        ${options.tryOf?.attempt ?? 1}, ${topicId}::uuid,
        'leased', now(), 0, ${leaseId}::uuid, ${runtimeId}::uuid,
        now() + make_interval(secs => ${(options.leaseMs ?? 150_000) / 1000}),
        ${options.tokenId ?? null}::uuid)`);
    return { turnId, leaseId, runtimeId, topicId, conversationId };
  }

  const admit = (
    turn: {
      turnId: ConversationTurnId;
      leaseId: ConversationTurnLeaseId;
      runtimeId: ConversationRuntimeId;
    },
    tool: Parameters<
      ReturnType<typeof store>["admit"]
    >[0]["tool"] = "read_turns",
    token?: ConversationRuntimeToken,
    part?: true,
  ) =>
    store().admit({
      ...(part && { part }),
      turnId: turn.turnId,
      leaseId: turn.leaseId,
      runtimeId: turn.runtimeId,
      tool,
      now: new Date(),
      ...(token === undefined ? {} : { token }),
    });
  const tokenOf = (origin: ConversationRuntimeToken["origin"]) => ({
    id: randomUUID(),
    seat: `runtime-${randomUUID()}`,
    origin,
  });

  const permitOf = async (turnId: ConversationTurnId) =>
    (
      await db
        .select()
        .from(conversationTurnPermits)
        .where(eq(conversationTurnPermits.turnId, turnId))
    )[0];

  describe("the read tools an earlier try of a turn's input used", () => {
    const tryOf = (inputId: string, attempt: number) =>
      leased(open, { tryOf: { inputId, attempt } });
    const earlier = (turn: { turnId: ConversationTurnId }) =>
      store().earlierReads(turn.turnId);

    test("a first try has none; a later one has those of the latest earlier try that read, in the order it first used them", async () => {
      const inputId = randomUUID();
      const first = await tryOf(inputId, 1);
      expect(await earlier(first)).toEqual([]);
      for (const tool of ["read_turns", "read_thread", "read_turns"] as const) {
        expect((await admit(first, tool)).outcome).toBe("admitted");
      }
      // What it read itself is not an earlier try's.
      expect(await earlier(first)).toEqual([]);

      // Refused its place: it ran nothing, and holds the number all the same.
      const second = await tryOf(inputId, 2);
      expect(await earlier(second)).toEqual(["read_turns", "read_thread"]);
      const third = await tryOf(inputId, 3);
      expect(await earlier(third)).toEqual(["read_turns", "read_thread"]);
      // A decision tool is counted as a call and is no read.
      expect((await admit(third, "read_channel_summary")).outcome).toBe(
        "admitted",
      );
      expect(
        (
          await store().admit({
            turnId: third.turnId,
            leaseId: third.leaseId,
            runtimeId: third.runtimeId,
            tool: "reply",
            now: new Date(),
          })
        ).outcome,
      ).toBe("admitted");
      const fourth = await tryOf(inputId, 4);
      expect(await earlier(fourth)).toEqual(["read_channel_summary"]);
      // Not a later try's, read from an earlier one.
      expect(await earlier(third)).toEqual(["read_turns", "read_thread"]);

      // Another input's second try, whose first read nothing.
      const otherInput = randomUUID();
      await tryOf(otherInput, 1);
      expect(await earlier(await tryOf(otherInput, 2))).toEqual([]);
      expect(
        await store().earlierReads(
          conversationTurnIdSchema.parse(randomUUID()),
        ),
      ).toEqual([]);
    });

    test("however the earlier try ended, and after its row is forgotten; a permit from before the names were kept has none", async () => {
      for (const reason of ["lease_expired", "engine_failed", "interrupted"]) {
        const inputId = randomUUID();
        const first = await tryOf(inputId, 1);
        await admit(first, "read_thread");
        await db.execute(sql`
          UPDATE conversation_turn_queue
          SET state = 'ended', ended_at = now(),
            outcome = ${JSON.stringify({ outcome: "failed", reason })}::jsonb
          WHERE turn_id = ${first.turnId}::uuid`);
        const second = await tryOf(inputId, 2);
        expect(await earlier(second)).toEqual(["read_thread"]);

        await db.execute(sql`
          UPDATE conversation_turn_queue SET state = 'forgotten', outcome = NULL
          WHERE turn_id = ${first.turnId}::uuid`);
        expect(await earlier(second)).toEqual(["read_thread"]);

        await db
          .update(conversationTurnPermits)
          .set({ readTools: null })
          .where(eq(conversationTurnPermits.turnId, first.turnId));
        expect(await earlier(second)).toEqual([]);
      }
    });
  });

  describe("a turn's decision, written as its tool is called", () => {
    const decide = (
      turn: {
        turnId: ConversationTurnId;
        leaseId: ConversationTurnLeaseId;
        runtimeId: ConversationRuntimeId;
      },
      decision: ConversationDecision,
      token?: ConversationRuntimeToken,
    ) =>
      store().recordDecision({
        turnId: turn.turnId,
        leaseId: turn.leaseId,
        runtimeId: turn.runtimeId,
        decision,
        ...(token === undefined ? {} : { token }),
      });
    const end = (turnId: ConversationTurnId) =>
      createPostgresConversationCalls(db).endTurnAtomic({
        turnId,
        limitReached: (refusal, toolCallRefused) =>
          conversationTurnLimitReached(
            { outcome: "completed", text: "" },
            refusal,
            toolCallRefused,
          ),
      });
    const rowOf = async (turnId: ConversationTurnId) =>
      (
        await db
          .select({
            state: conversationTurns.state,
            decision: conversationTurns.decision,
            reason: conversationTurns.decisionReason,
            answer: conversationTurns.answerText,
            requesterKind: conversationTurns.requesterKind,
            requesterId: conversationTurns.requesterId,
            limit: conversationTurns.limitReached,
          })
          .from(conversationTurns)
          .where(eq(conversationTurns.id, turnId))
      )[0];
    const effects = async () => {
      const [row] = rowsOf<{ outbox: number; sessions: number; turns: number }>(
        await db.execute(sql`
          SELECT (SELECT count(*)::int FROM slack_outbox) AS outbox,
            (SELECT count(*)::int FROM sessions) AS sessions,
            (SELECT count(*)::int FROM turns) AS turns`),
      );
      return row;
    };
    const read = placeSource({ teamId: TEAM, channelId: "C0OPEN", ts: "41.0" });
    const DECISIONS: ConversationDecision[] = [
      {
        tool: "reply",
        body: "Ask <@U0OTHER>, who owns it.",
        reason: "asked who owns the deploy",
      },
      { tool: "route_to_task", task_id: randomUUID(), reason: "its task's" },
      {
        tool: "spawn_task",
        goal: "write the report",
        done_when: "the report is in the thread",
        repository: "repo-main",
        reason: "new work",
      },
      { tool: "no_reply", reason: "people talking to each other" },
    ];

    test("each of the four is the turn's record, with its reason and only a reply's body, and has no effect", async () => {
      const before = await effects();
      for (const decision of DECISIONS) {
        const turn = await leased(open, { sources: [read] });
        expect(await decide(turn, decision)).toEqual({
          outcome: "recorded",
          state: "decided",
        });
        expect(await rowOf(turn.turnId)).toEqual({
          state: "decided",
          decision: decision.tool,
          reason: decision.reason,
          answer: decision.tool === "reply" ? decision.body : null,
          // The server's value, whoever the reply's body names.
          requesterKind: "user",
          requesterId: userId,
          limit: null,
        });
      }
      // No post, no task, nothing put into a session.
      expect(await effects()).toEqual(before);
    });

    test("a reply that needs an answer is kept as one, and no other is", async () => {
      const reply = { tool: "reply", body: "Which?", reason: "asks" } as const;
      for (const [needs_answer, kept] of [
        [true, true],
        [false, null],
        [undefined, null],
      ] as const) {
        const turn = await leased(open, { sources: [read] });
        await decide(turn, {
          ...reply,
          ...(needs_answer === undefined ? {} : { needs_answer }),
        });
        const [row] = await db
          .select({ needsAnswer: conversationTurns.needsAnswer })
          .from(conversationTurns)
          .where(eq(conversationTurns.id, turn.turnId));
        expect([needs_answer, row?.needsAnswer]).toEqual([needs_answer, kept]);
      }
    });

    test("a proposal is the turn's record with its words and the draft of the task it proposes, and has no effect of its own", async () => {
      const before = await effects();
      const turn = await leased(open, { sources: [read] });
      const decision: ConversationDecision = {
        tool: "propose_task",
        body: "The deploy keeps failing. I can look into it.",
        goal: "find why the deploy fails",
        done_when: "the cause is written up in the thread",
        changes: false,
        evidence: ["41.0"],
        reason: "three reports of the same failure",
      };
      expect(await decide(turn, decision)).toEqual({
        outcome: "recorded",
        state: "decided",
      });
      expect(await rowOf(turn.turnId)).toMatchObject({
        state: "decided",
        decision: "propose_task",
        reason: decision.reason,
        answer: decision.body,
      });
      expect(
        rowsOf(
          await db.execute(sql`
            SELECT task_draft, task_effect FROM conversation_turns
            WHERE id = ${turn.turnId}::uuid`),
        ),
      ).toEqual([
        {
          task_draft: {
            goal: decision.goal,
            doneWhen: decision.done_when,
            repository: null,
            changes: false,
          },
          task_effect: null,
        },
      ]);
      // No proposal and no post yet: those are its effect, the Slack role's.
      expect(await effects()).toEqual(before);
      expect(
        rowsOf(await db.execute(sql`SELECT 1 FROM task_proposals`)),
      ).toEqual([]);
    });

    test("a routine draft is the turn's record with its words and the routine as the model read it, and has no effect of its own", async () => {
      const before = await effects();
      const turn = await leased(open, { sources: [read] });
      const decision: ConversationDecision = {
        tool: "propose_routine",
        body: "Here is the routine you asked for.",
        name: "  Nightly\nreport  ",
        instructions: "Sum up the day's failed builds.",
        schedule: { kind: "weekly", days: [1, 3], time: "09:00" },
        time_zone: "Asia/Seoul",
        run_token_max: 50_000,
        results_in: "thread",
        reason: "asked for a report twice a week",
      };
      expect(await decide(turn, decision)).toEqual({
        outcome: "recorded",
        state: "decided",
      });
      expect(await rowOf(turn.turnId)).toMatchObject({
        decision: "propose_routine",
        answer: decision.body,
      });
      expect(
        rowsOf(
          await db.execute(sql`
            SELECT routine_draft, task_draft, task_effect
            FROM conversation_turns WHERE id = ${turn.turnId}::uuid`),
        ),
      ).toEqual([
        {
          routine_draft: {
            // Its name as a routine's is kept.
            name: "Nightly report",
            instructions: decision.instructions,
            schedule: decision.schedule,
            timeZone: "Asia/Seoul",
            runTokenMax: 50_000,
            resultsIn: "thread",
          },
          task_draft: null,
          task_effect: null,
        },
      ]);
      expect(await effects()).toEqual(before);
      expect(
        rowsOf(await db.execute(sql`SELECT 1 FROM routine_proposals`)),
      ).toEqual([]);

      // A look-around keeps the places the server found, not the named ones.
      const watching = await leased();
      const sources = [
        { kind: "code" as const, repositoryId: "r1", name: "acme/app" },
      ];
      await store().recordDecision({
        turnId: watching.turnId,
        leaseId: watching.leaseId,
        runtimeId: watching.runtimeId,
        decision: {
          ...decision,
          sources: [
            { kind: "code", repository: "app" },
            { kind: "channel" },
            { kind: "channel", channel: "#releases" },
          ],
        },
        sources,
      });
      expect(
        rowsOf(
          await db.execute(sql`
            SELECT routine_draft -> 'sources' AS sources,
              routine_draft -> 'askedChannels' AS asked
            FROM conversation_turns WHERE id = ${watching.turnId}::uuid`),
        ),
      ).toEqual([{ sources, asked: [null, "#releases"] }]);
    });

    test("the turn's first decision is its record: no other decision, tool call or end changes it, and its end closes the permit", async () => {
      const none = await leased();
      expect((await end(none.turnId)).state).toBe("no_decision");
      expect(await decide(none, DECISIONS[3] as ConversationDecision)).toEqual({
        outcome: "turn_not_held",
      });
      const turn = await leased(open, { sources: [read] });
      const first = DECISIONS[3] as ConversationDecision;
      expect((await decide(turn, first)).outcome).toBe("recorded");
      expect(await decide(turn, DECISIONS[0] as ConversationDecision)).toEqual({
        outcome: "turn_not_held",
      });
      // No read or decision tool call after the turn's decision, nor the
      // sources of a read admitted before it.
      expect(await admit(turn)).toEqual({ outcome: "not_holder" });
      expect(await store().addDirectSources(turn.turnId, [read], [])).toBe(
        false,
      );
      expect(await store().markInternalRead(turn.turnId)).toBe(false);
      expect((await permitOf(turn.turnId))?.readInternal).toBe(false);
      const live = (await permitOf(turn.turnId))?.expiresAt.getTime() ?? 0;
      expect(live).toBeGreaterThan(Date.now());
      // Whatever its runtime reports of a decision, the end leaves the record.
      expect(await end(turn.turnId)).toMatchObject({
        ended: "already_ended",
        state: "decided",
      });
      expect(await rowOf(turn.turnId)).toMatchObject({
        state: "decided",
        decision: "no_reply",
        reason: first.reason,
      });
      expect(
        (await permitOf(turn.turnId))?.expiresAt.getTime() ?? 0,
      ).toBeLessThanOrEqual(Date.now());
    });

    test("a turn ended with no decision wakes the Slack role to post its line; a decision written, whose turn is still leased, and an end on an ended turn wake no one", async () => {
      const woken: string[] = [];
      const unlisten = await client.listen(SLACK_WAKE_CHANNEL, (payload) => {
        woken.push(payload);
      });
      // PGlite hands notices over after the statement that committed them.
      const heard = async () => {
        await client.query("SELECT 1");
        return [...woken];
      };
      try {
        const turn = await leased(open, { sources: [read] });
        await decide(turn, DECISIONS[0] as ConversationDecision);
        await decide(turn, DECISIONS[3] as ConversationDecision);
        await end(turn.turnId);
        expect(await heard()).toEqual([]);
        const none = await leased();
        await end(none.turnId);
        await end(none.turnId);
        expect(await heard()).toEqual(["turn_ended"]);
      } finally {
        await unlisten();
      }
    });

    test("a lease or permit that ran out, or another lease, since the call was admitted: nothing is written", async () => {
      const decision = DECISIONS[3] as ConversationDecision;
      const other = await leased();
      expect(
        await decide(
          {
            ...other,
            leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
          },
          decision,
        ),
      ).toEqual({ outcome: "turn_not_held" });
      const lapsed = await leased();
      await db.execute(sql`
        UPDATE conversation_turn_queue
        SET lease_expires_at = now() - interval '1 second'
        WHERE turn_id = ${lapsed.turnId}::uuid`);
      expect(await decide(lapsed, decision)).toEqual({
        outcome: "turn_not_held",
      });
      const unpermitted = await leased();
      await db
        .update(conversationTurnPermits)
        .set({ expiresAt: new Date(Date.now() - 1_000) })
        .where(eq(conversationTurnPermits.turnId, unpermitted.turnId));
      expect(await decide(unpermitted, decision)).toEqual({
        outcome: "turn_not_held",
      });
      for (const turn of [other, lapsed, unpermitted]) {
        expect((await rowOf(turn.turnId))?.state).toBe("running");
      }
    });

    test("B3 a decision under another runtime token than the lease's, or under none, is not written; the holder's is", async () => {
      const decision = DECISIONS[3] as ConversationDecision;
      const mine = tokenOf("enrolled");
      const turn = await leased(open, { tokenId: mine.id });
      expect([
        await decide(turn, decision, tokenOf("enrolled")),
        await decide(turn, decision, tokenOf("env")),
        await decide(turn, decision),
      ]).toEqual([
        { outcome: "turn_not_held" },
        { outcome: "turn_not_held" },
        { outcome: "turn_not_held" },
      ]);
      expect((await rowOf(turn.turnId))?.state).toBe("running");
      expect(await decide(turn, decision, mine)).toEqual({
        outcome: "recorded",
        state: "decided",
      });
    });

    test("two decisions of one turn at once: one is written, the other finds the turn ended", async () => {
      const turn = await leased(open, { sources: [read] });
      const both = await Promise.all([
        decide(turn, DECISIONS[0] as ConversationDecision),
        decide(turn, DECISIONS[3] as ConversationDecision),
      ]);
      expect(both.map((each) => each.outcome).sort()).toEqual([
        "recorded",
        "turn_not_held",
      ]);
    });

    test("a message the turn read, deleted before its decision is written, voids it (check spot ②)", async () => {
      const gone = placeSource({
        teamId: TEAM,
        channelId: "C0OPEN",
        ts: "42.0",
      });
      const turn = await leased(open, { sources: [read, gone] });
      await db.insert(deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: "C0OPEN",
        ts: "42.0",
        deletedAt: new Date(),
      });
      expect(await decide(turn, DECISIONS[0] as ConversationDecision)).toEqual({
        outcome: "recorded",
        state: "voided_by_delete",
      });
      expect(await rowOf(turn.turnId)).toMatchObject({
        state: "voided_by_delete",
        decision: null,
        reason: null,
        answer: null,
      });
    });

    test("a turn whose sources overflowed is void on a delete in its channel since it began, and not on one before", async () => {
      await db.insert(deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: "C0OPEN",
        ts: "43.0",
        deletedAt: new Date(),
        markedAt: new Date(Date.now() - 60_000),
      });
      const kept = await leased(open, { sources: [read], overflow: true });
      expect(
        await decide(kept, DECISIONS[3] as ConversationDecision),
      ).toMatchObject({ state: "decided" });
      const voided = await leased(open, { sources: [read], overflow: true });
      await db.insert(deletedSources).values({
        workspaceId: ws,
        teamId: TEAM,
        channelId: "C0OPEN",
        ts: "44.0",
        deletedAt: new Date(),
      });
      expect(
        await decide(voided, DECISIONS[3] as ConversationDecision),
      ).toMatchObject({ state: "voided_by_delete" });
    });

    test.each(["a Slack channel", "the console"])(
      "[보안] a turn in %s that read more posts than its sources hold still answers, and is void once a post of any channel it read is deleted",
      async (where) => {
        const web = where === "the console";
        const conversationId = conversationIdSchema.parse(randomUUID());
        await db.insert(conversations).values({
          id: conversationId,
          workspaceId: ws,
          agentId,
          kind: "dm",
          personUserId: idOf(await person(db, ws, "member")),
        });
        const begun = async () => {
          const turn = await leased(web ? conversationId : open);
          if (web) {
            await db
              .update(conversationTopics)
              .set({
                slackTeamId: null,
                slackChannelId: null,
                slackThreadTs: null,
              })
              .where(eq(conversationTopics.id, turn.topicId));
          }
          const { turnId } = turn;
          for (const channelId of ["C0FIRST", "C0SECOND"]) {
            const posts = Array.from({ length: 200 }, (_, index) =>
              placeSource({
                teamId: TEAM,
                channelId,
                ts: `50.${1000 + index}`,
              }),
            );
            expect(await store().addDirectSources(turnId, posts, [])).toBe(
              true,
            );
            expect(await store().readTooMuch(turnId)).toBe(
              channelId === "C0SECOND",
            );
            await createPostgresChannelReadStore(db).record(turnId, {
              channel: { teamId: TEAM, id: channelId, name: null },
              method: "history",
              since: new Date(0),
              until: new Date(),
              posts: posts.length,
              refused: null,
            });
          }
          return turn;
        };
        const deletedIn = (channelId: string) =>
          db.insert(deletedSources).values({
            workspaceId: ws,
            teamId: TEAM,
            channelId,
            // The last post read: past what the set holds in the second.
            ts: `50.${1000 + 199}`,
            deletedAt: new Date(),
          });
        const quiet = DECISIONS[3] as ConversationDecision;
        const kept = await begun();
        // Of a channel no turn of the conversation read.
        await deletedIn(`C0OTHER${web ? "WEB" : ""}`);
        expect(await decide(kept, quiet)).toMatchObject({ state: "decided" });
        const voided = await begun();
        await deletedIn("C0SECOND");
        expect(await decide(voided, quiet)).toMatchObject({
          state: "voided_by_delete",
        });
        await db
          .delete(deletedSources)
          .where(eq(deletedSources.channelId, "C0SECOND"));
      },
    );

    test("no Slack or user path begins a turn as the operator's", async () => {
      const topicId = await topicOf(open);
      expect(() =>
        beginConversationTurn(db, {
          workspaceId: ws,
          agentId,
          conversationId: open,
          topicId,
          requester: { kind: "operator", id: "ops@host" } as never,
          sources: null,
          releaseId: null,
          slackInstallationId: null,
          engagement: null,
        }),
      ).toThrow(RangeError);
      expect(
        rowsOf(
          await db.execute(
            sql`SELECT 1 FROM conversation_turns WHERE topic_id = ${topicId}::uuid`,
          ),
        ),
      ).toEqual([]);
    });
  });

  test("admits the turn its runtime holds under its lease, with the server's place and thread", async () => {
    const turn = await leased();
    const admitted = await admit(turn);
    expect(admitted).toEqual({
      outcome: "admitted",
      turn: {
        turnId: turn.turnId,
        workspaceId: ws,
        agentId,
        conversationId: open,
        topicId: turn.topicId,
        requester: { kind: "user", id: userId },
        installationId,
        place: {
          kind: "channel",
          teamId: TEAM,
          channelId: "C0OPEN",
          private: false,
        },
        thread: {
          teamId: TEAM,
          channelId: "C0OPEN",
          ts: expect.stringMatching(/^300\./),
        },
      },
    });
    // A channel no binding names is held private.
    const other = await admit(await leased(unbound));
    expect(other.outcome === "admitted" && other.turn.place).toMatchObject({
      private: true,
    });
  });

  test("a DM conversation's turn is admitted with a DM place, its thread the DM's", async () => {
    await db
      .insert(memberships)
      .values({ workspaceId: ws, userId, role: "member" })
      .onConflictDoNothing();
    const dm = conversationIdSchema.parse(randomUUID());
    await db.insert(conversations).values({
      id: dm,
      workspaceId: ws,
      agentId,
      kind: "dm",
      personUserId: userId,
    });
    const admitted = await admit(await leased(dm));
    expect(admitted.outcome === "admitted" && admitted.turn.place).toEqual({
      kind: "dm",
      personUserId: userId,
      channel: { teamId: TEAM, channelId: "D0DM" },
    });
    expect(
      admitted.outcome === "admitted" && admitted.turn.thread?.channelId,
    ).toBe("D0DM");
  });

  test("another runtime, another lease, an unknown turn or a lease that ran out is not admitted, and not counted", async () => {
    const turn = await leased();
    expect(
      await admit({
        ...turn,
        runtimeId: conversationRuntimeIdSchema.parse(randomUUID()),
      }),
    ).toEqual({ outcome: "not_holder" });
    expect(
      await admit({
        ...turn,
        leaseId: conversationTurnLeaseIdSchema.parse(randomUUID()),
      }),
    ).toEqual({ outcome: "not_holder" });
    expect(
      await admit({
        ...turn,
        turnId: conversationTurnIdSchema.parse(randomUUID()),
      }),
    ).toEqual({ outcome: "unknown_turn" });
    const ran = await leased(open, { leaseMs: -1_000 });
    expect(await admit(ran)).toEqual({ outcome: "lease_expired" });
    expect((await permitOf(turn.turnId))?.toolCalls).toBe(0);
  });

  test("B2 a tool call under another runtime token than the lease's, or under none, is not admitted and not counted; a lease that names no token is no token's", async () => {
    const mine = tokenOf("enrolled");
    const turn = await leased(open, { tokenId: mine.id });
    expect([
      await admit(turn, "read_turns", tokenOf("enrolled")),
      await admit(turn, "read_turns", tokenOf("env")),
      await admit(turn),
    ]).toEqual([
      { outcome: "not_holder" },
      { outcome: "not_holder" },
      { outcome: "not_holder" },
    ]);
    expect((await permitOf(turn.turnId))?.toolCalls).toBe(0);
    expect((await admit(turn, "read_turns", mine)).outcome).toBe("admitted");

    const untokened = await leased();
    for (const origin of ["enrolled", "env"] as const) {
      expect(await admit(untokened, "read_turns", tokenOf(origin))).toEqual({
        outcome: "not_holder",
      });
    }
    expect((await admit(untokened, "read_turns")).outcome).toBe("admitted");
    expect((await permitOf(untokened.turnId))?.toolCalls).toBe(1);
  });

  test("two thread reads a turn, then none; a 429 closes them early", async () => {
    const turn = await leased();
    expect((await admit(turn, "read_thread")).outcome).toBe("admitted");
    expect((await admit(turn, "read_thread")).outcome).toBe("admitted");
    expect(await admit(turn, "read_thread")).toEqual({
      outcome: "thread_read_limit",
    });
    // Another tool still reads.
    expect((await admit(turn, "read_turns")).outcome).toBe("admitted");
    expect(await permitOf(turn.turnId)).toMatchObject({
      toolCalls: 4,
      threadReads: 2,
    });

    const limited = await leased();
    expect((await admit(limited, "read_thread")).outcome).toBe("admitted");
    await store().closeThreadReads(limited.turnId);
    expect(await admit(limited, "read_thread")).toEqual({
      outcome: "thread_read_limit",
    });
  });

  test("reads of parts of posts go on past the thread reads, up to the calls the turn's decision needs; a 429 closes them too", async () => {
    const turn = await leased();
    const part = (of = turn) => admit(of, "read_thread", undefined, true);
    await admit(turn, "read_thread");
    await admit(turn, "read_thread");
    const parts =
      CONVERSATION_TURN_TOOL_CALL_LIMIT -
      CONVERSATION_THREAD_PART_CALLS_LEFT -
      2;
    for (let read = 0; read < parts; read += 1) {
      expect((await part()).outcome).toBe("admitted");
    }
    expect(await part()).toEqual({ outcome: "thread_read_limit" });
    expect(await permitOf(turn.turnId)).toMatchObject({ threadReads: 2 });
    expect((await admit(turn, "reply")).outcome).toBe("admitted");

    const limited = await leased();
    expect((await part(limited)).outcome).toBe("admitted");
    await store().closeThreadReads(limited.turnId);
    expect(await part(limited)).toEqual({ outcome: "thread_read_limit" });
  });

  test("keeps each admitted read tool's name once, first used first, and no refused call's", async () => {
    const turn = await leased();
    expect((await permitOf(turn.turnId))?.readTools).toEqual([]);
    await admit(turn, "read_turns");
    await admit(turn, "read_thread");
    await admit(turn, "read_thread");
    await admit(turn, "read_turns");
    expect(await admit(turn, "read_thread")).toEqual({
      outcome: "thread_read_limit",
    });
    expect((await permitOf(turn.turnId))?.readTools).toEqual([
      "read_turns",
      "read_thread",
    ]);

    // The thread read refused first is not named.
    const refused = await leased();
    await store().closeThreadReads(refused.turnId);
    await admit(refused, "read_thread");
    await admit(refused, "find_work");
    expect((await permitOf(refused.turnId))?.readTools).toEqual(["find_work"]);

    // A permit from before names were kept stays not known.
    const older = await leased();
    await db.execute(
      sql`UPDATE conversation_turn_permits SET read_tools = NULL
        WHERE turn_id = ${older.turnId}::uuid`,
    );
    await admit(older, "read_turns");
    expect((await permitOf(older.turnId))?.readTools).toBeNull();
  });

  test.each([SCHEDULED_WORK_TOOL, "find_work"] as const)(
    "keeps the name of %s, which a later try does not read again",
    async (tool) => {
      const inputId = randomUUID();
      const first = await leased(open, { tryOf: { inputId, attempt: 1 } });
      await admit(first, "read_thread");
      await admit(first, tool);
      expect((await permitOf(first.turnId))?.readTools).toEqual([
        "read_thread",
        tool,
      ]);
      const second = await leased(open, { tryOf: { inputId, attempt: 2 } });
      await admit(second, tool);
      const third = await leased(open, { tryOf: { inputId, attempt: 3 } });
      expect(await store().earlierReads(third.turnId)).toEqual(["read_thread"]);
    },
  );

  describe("a repository read's side of the store", () => {
    // A private channel the agent is bound to and in, on a verified install.
    const install = randomUUID();
    const bindingId = randomUUID();
    const bound = conversationIdSchema.parse(randomUUID());
    const READY = {
      status: "ready",
      revokedAt: null,
      mode: "on",
      listen: "free",
      emergencyStoppedAt: null,
      emergencyStopReason: null,
      membership: "joined",
      externalShared: false,
      externalSharedAt: null,
    } as const;
    const binding = (values: Partial<typeof surfaceBindings.$inferInsert>) =>
      db
        .update(surfaceBindings)
        .set(values)
        .where(eq(surfaceBindings.id, bindingId));
    const installation = (
      values: Partial<typeof slackInstallations.$inferInsert>,
    ) =>
      db
        .update(slackInstallations)
        .set(values)
        .where(eq(slackInstallations.id, install));

    beforeAll(async () => {
      await db.insert(slackInstallations).values({
        id: install,
        workspaceId: ws,
        appId: "A0REPO",
        teamId: TEAM,
        botUserId: "U0REPO",
        status: "verified",
        verifiedAt: new Date(),
      });
      await db.insert(surfaceBindings).values({
        id: bindingId,
        workspaceId: ws,
        agentId,
        surface: "slack",
        installationId: install,
        externalSurfaceId: "C0REPO",
        surfaceKind: "private_channel",
        mode: "on",
        membership: "joined",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
      await db.insert(channelContexts).values({
        id: randomUUID(),
        workspaceId: ws,
        teamId: TEAM,
        channelId: "C0REPO",
      });
      await db.insert(conversations).values({
        id: bound,
        workspaceId: ws,
        agentId,
        kind: "channel",
        teamId: TEAM,
        channelId: "C0REPO",
      });
    });

    /** The agent's own turn in the bound channel, as a read is admitted. */
    async function ownTurn(installationId: string = install) {
      const turn = await leased(bound, {
        requester: { kind: "agent", id: agentId },
        installationId,
      });
      const admitted = await admit(turn, "read_repository_file");
      if (admitted.outcome !== "admitted") throw new Error(admitted.outcome);
      return admitted.turn;
    }
    const bindingNow = async () => store().channelBinding(await ownTurn());

    test("a channel the agent is bound to and in, its install verified, is its binding with what Slack last said of its sharing", async () => {
      expect(await bindingNow()).toEqual({
        channelId: "C0REPO",
        externalShared: false,
        sharingObservedAt: null,
      });
      await binding({
        externalShared: true,
        externalSharedAt: new Date("2026-12-15T00:00:00.000Z"),
      });
      const shared = await bindingNow();
      expect({
        channelId: shared?.channelId,
        externalShared: shared?.externalShared,
        sharingObservedAt: shared?.sharingObservedAt?.toISOString(),
      }).toEqual({
        channelId: "C0REPO",
        externalShared: true,
        sharingObservedAt: "2026-12-15T00:00:00.000Z",
      });
      await binding(READY);
    });

    test("the agent is not bound once it left, the channel is gone or waits for approval, or the binding is revoked", async () => {
      for (const values of [
        { status: "left" },
        { status: "gone" },
        { status: "pending_approval" },
        { status: "revoked", revokedAt: new Date() },
      ] as const) {
        await binding(values);
        expect({ ...values, bound: await bindingNow() }).toEqual({
          ...values,
          bound: null,
        });
        await binding(READY);
      }
      expect(await bindingNow()).not.toBeNull();
    });

    test("the agent is not bound while the channel is off or stopped", async () => {
      await binding({ mode: "off" });
      expect(await bindingNow()).toBeNull();
      await binding({
        mode: "off",
        emergencyStoppedAt: new Date(),
        emergencyStopReason: "incident",
      });
      expect(await bindingNow()).toBeNull();
      await binding(READY);
      expect(await bindingNow()).not.toBeNull();
    });

    test("the agent is not bound while its bot awaits an invite, could not join, or was never seen in the channel", async () => {
      for (const membership of [
        "awaiting_invite",
        "config_error",
        "join_failed",
        null,
      ] as const) {
        await binding({ membership });
        expect({ membership, bound: await bindingNow() }).toEqual({
          membership,
          bound: null,
        });
      }
      await binding(READY);
      expect(await bindingNow()).not.toBeNull();
    });

    test("the agent is not bound once its app is uninstalled, or while its install is not verified", async () => {
      await installation({ status: "revoked", revokedAt: new Date() });
      expect(await bindingNow()).toBeNull();
      await installation({ status: "pending", revokedAt: null });
      expect(await bindingNow()).toBeNull();
      await installation({ status: "verified" });
      expect(await bindingNow()).not.toBeNull();
    });

    test("an agent paused or archived while its turn runs is not bound at the turn's next read (channel_not_bound)", async () => {
      const turn = await ownTurn();
      const agentStatus = (status: string) =>
        db
          .update(schema.agents)
          .set({ status })
          .where(eq(schema.agents.id, agentId));
      for (const status of ["paused", "archived"]) {
        await agentStatus(status);
        expect({ status, bound: await store().channelBinding(turn) }).toEqual({
          status,
          bound: null,
        });
      }
      await agentStatus("active");
      expect(await store().channelBinding(turn)).not.toBeNull();
    });

    test("a channel archived while the turn runs is not bound at the turn's next read (channel_not_bound)", async () => {
      const turn = await ownTurn();
      const channelState = (state: "active" | "archived") =>
        db
          .update(conversations)
          .set({ channelState: state })
          .where(eq(conversations.id, bound));
      await channelState("archived");
      expect(await store().channelBinding(turn)).toBeNull();
      await channelState("active");
      expect(await store().channelBinding(turn)).not.toBeNull();
    });

    test("what the channel listens to does not unbind it", async () => {
      for (const listen of ["mention", "off"] as const) {
        await binding({ listen });
        expect(await bindingNow()).not.toBeNull();
      }
      await binding(READY);
    });

    test("the binding is the turn's own: another install's, another agent's, another channel's, a DM's and a row that is not Slack's are none", async () => {
      const turn = await ownTurn();
      expect(await store().channelBinding(turn)).not.toBeNull();
      // The fixture's other install, which has no binding of this channel.
      expect(
        await store().channelBinding(await ownTurn(installationId)),
      ).toBeNull();
      expect(
        await store().channelBinding({ ...turn, installationId: null }),
      ).toBeNull();
      expect(
        await store().channelBinding({ ...turn, agentId: randomUUID() }),
      ).toBeNull();
      expect(
        await store().channelBinding({
          ...turn,
          place: {
            kind: "channel",
            teamId: TEAM,
            channelId: "C0OPEN",
            private: false,
          },
        }),
      ).toBeNull();
      expect(
        await store().channelBinding({
          ...turn,
          place: { kind: "dm", personUserId: userId },
        }),
      ).toBeNull();
      await db.insert(surfaceBindings).values({
        id: randomUUID(),
        workspaceId: ws,
        agentId,
        surface: "web",
        installationId: install,
        externalSurfaceId: "C0WEB",
        surfaceKind: "public_channel",
        mode: "on",
        membership: "joined",
        ceilingActions: [],
        ceilingDisclosure: "summary",
      });
      expect(
        await store().channelBinding({
          ...turn,
          place: {
            kind: "channel",
            teamId: TEAM,
            channelId: "C0WEB",
            private: false,
          },
        }),
      ).toBeNull();
    });

    test("a repository read tool is counted as a tool call and refused past the twelfth; its name is not kept among the read tools", async () => {
      const turn = await leased(bound, {
        requester: { kind: "agent", id: agentId },
        installationId: install,
      });
      const outcomes = [];
      for (let n = 0; n < 13; n++) {
        outcomes.push((await admit(turn, "read_repository_file")).outcome);
      }
      expect(outcomes.slice(0, 12).every((o) => o === "admitted")).toBe(true);
      expect(outcomes[12]).toBe("tool_call_limit");
      expect(await permitOf(turn.turnId)).toMatchObject({
        toolCalls: 13,
        readTools: [],
      });

      const mixed = await leased(bound, {
        requester: { kind: "agent", id: agentId },
        installationId: install,
      });
      await admit(mixed, "list_repositories");
      await admit(mixed, "read_turns");
      await admit(mixed, "read_ci_status");
      expect(await permitOf(mixed.turnId)).toMatchObject({
        toolCalls: 3,
        readTools: ["read_turns"],
      });
    });

    test("a place a running turn read is kept; an ended turn keeps none", async () => {
      const commit = Array.from(
        crypto.getRandomValues(new Uint8Array(20)),
        (byte) => byte.toString(16).padStart(2, "0"),
      ).join("");
      const place = {
        kind: "file",
        repository: "web",
        path: "src/a.ts",
        number: null,
        commit,
      } as const;
      const kept = async (turnId: ConversationTurnId) =>
        rowsOf<{ n: number }>(
          await db.execute(sql`
            SELECT count(*)::int AS n FROM conversation_turn_repository_reads
            WHERE turn_id = ${turnId}::uuid`),
        )[0]?.n;
      const turn = await leased(bound);
      expect(await store().recordRepositoryRead(turn.turnId, place)).toBe(
        "recorded",
      );
      expect(await kept(turn.turnId)).toBe(1);
      const ended = await leased(bound);
      await db
        .update(conversationTurns)
        .set({ state: "no_decision", endedAt: new Date() })
        .where(eq(conversationTurns.id, ended.turnId));
      expect(await store().recordRepositoryRead(ended.turnId, place)).toBe(
        "turn_ended",
      );
      expect(await kept(ended.turnId)).toBe(0);
    });

    test("a turn's repository reads are open until closed, stay closed when closed again, and closing one turn's leaves another's open", async () => {
      const closedAt = async (turnId: ConversationTurnId) =>
        rowsOf<{ at: string | null }>(
          await db.execute(sql`
            SELECT repository_reads_closed_at::text AS at
            FROM conversation_turn_permits WHERE turn_id = ${turnId}::uuid`),
        )[0]?.at;
      const turn = await leased(bound);
      const other = await leased(bound);
      expect(await store().repositoryReadsClosed(turn.turnId)).toBe(false);
      await store().closeRepositoryReads(turn.turnId);
      expect(await store().repositoryReadsClosed(turn.turnId)).toBe(true);
      const first = await closedAt(turn.turnId);
      expect(first).toEqual(expect.any(String));
      await new Promise((settle) => setTimeout(settle, 20));
      await store().closeRepositoryReads(turn.turnId);
      expect(await closedAt(turn.turnId)).toBe(first);
      expect(await store().repositoryReadsClosed(other.turnId)).toBe(false);
      expect(await closedAt(other.turnId)).toBeNull();
      // A turn with no permit is not closed, and closing it writes nothing.
      const none = conversationTurnIdSchema.parse(randomUUID());
      await store().closeRepositoryReads(none);
      expect(await store().repositoryReadsClosed(none)).toBe(false);
    });
  });

  // The server's decision tool call, as the runtime makes it: neither a
  // thread, a channel door nor a summary is asked on these turns.
  const tools = () =>
    createConversationReadTools({
      store: store(),
      threads: {} as never,
      door: {} as never,
      contexts: { sharing: async () => "internal" } as never,
      sharingOf: {} as never,
    });
  const FOUR: ConversationDecision[] = [
    { tool: "reply", body: "답", reason: "asked" },
    { tool: "no_reply", reason: "not asked" },
    { tool: "route_to_task", task_id: randomUUID(), reason: "its task's" },
    {
      tool: "spawn_task",
      goal: "write the report",
      done_when: "the report is in the thread",
      repository: "repo-main",
      reason: "new work",
    },
  ];

  test('a decision tool after a read tool leaves only the read tool\'s name: read_turns then each of the four decisions is ["read_turns"]', async () => {
    for (const decision of FOUR) {
      const turn = await leased();
      await admit(turn, "read_turns");
      await tools().decide({ ...turn, decision });
      expect({
        tool: decision.tool,
        readTools: (await permitOf(turn.turnId))?.readTools,
      }).toEqual({ tool: decision.tool, readTools: ["read_turns"] });
    }
  });

  test("a decision tool refused as not allowed leaves no name either, and a turn that read nothing names nothing", async () => {
    for (const decision of FOUR.slice(2)) {
      const turn = await leased(open, {
        requester: { kind: "agent", id: "U0BOT" },
      });
      expect(await tools().decide({ ...turn, decision })).toEqual({
        outcome: "refused",
        reason: "tool_not_allowed",
      });
      expect((await permitOf(turn.turnId))?.readTools).toEqual([]);
    }
  });

  test("the thirteenth tool call is refused and counted, and the turn's end records the server's tool limit", async () => {
    const turn = await leased();
    const outcomes = [];
    for (let n = 0; n < 13; n++) outcomes.push((await admit(turn)).outcome);
    expect(outcomes.slice(0, 12).every((o) => o === "admitted")).toBe(true);
    expect(outcomes[12]).toBe("tool_call_limit");
    expect((await permitOf(turn.turnId))?.toolCalls).toBe(13);

    const ended = await createPostgresConversationCalls(db).endTurnAtomic({
      turnId: turn.turnId,
      limitReached: (refusal, toolCallRefused) =>
        conversationTurnLimitReached(
          { outcome: "completed", text: "answer" },
          refusal,
          toolCallRefused,
        ),
    });
    expect(ended).toMatchObject({
      ended: "recorded",
      limit: { limit: "tool_call_limit", by: "server" },
    });
    const [row] = await db
      .select({
        limitReached: conversationTurns.limitReached,
        by: conversationTurns.limitReachedBy,
      })
      .from(conversationTurns)
      .where(eq(conversationTurns.id, turn.turnId));
    expect(row).toEqual({ limitReached: "tool_call_limit", by: "server" });
  });

  test("what a tool read joins the running turn's direct sources, its writer kept; an ended turn's stay as they ended", async () => {
    const own = placeSource(at("1.0"));
    const read = placeSource(at("2.0"));
    const turn = await leased(open, { sources: [own] });
    await store().addDirectSources(
      turn.turnId,
      [read, own],
      [
        { place: at("2.0"), writer: { kind: "slack_user", id: "U0READ" } },
        { place: at("1.0"), writer: { kind: "unknown" } },
      ],
    );
    const writers = () =>
      db
        .select({
          ts: slackPostAuthors.ts,
          kind: slackPostAuthors.authorKind,
          id: slackPostAuthors.authorId,
        })
        .from(slackPostAuthors)
        .where(
          and(
            eq(slackPostAuthors.workspaceId, ws),
            inArray(slackPostAuthors.ts, ["1.0", "2.0", "3.0"]),
          ),
        )
        .orderBy(slackPostAuthors.ts);
    const kept = [
      { ts: "1.0", kind: "unknown" as const, id: null },
      { ts: "2.0", kind: "slack_user" as const, id: "U0READ" },
    ];
    expect(await writers()).toEqual(kept);
    const sourcesOf = async (id: ConversationTurnId) =>
      sourceSetOf(
        (
          await db
            .select({ sources: conversationTurns.sources })
            .from(conversationTurns)
            .where(eq(conversationTurns.id, id))
        )[0]?.sources,
      );
    // Its own message stays its own, read again or not.
    const direct = [own, ...readSources([read])];
    expect(await sourcesOf(turn.turnId)).toMatchObject({
      direct,
      overflow: false,
    });
    // Told of what came from more than it lists, its own list is cut too, and
    // stays so.
    await store().addDirectSources(turn.turnId, [], [], true);
    await store().addDirectSources(turn.turnId, [read], []);
    expect(await sourcesOf(turn.turnId)).toMatchObject({
      direct,
      overflow: true,
    });
    await db
      .update(conversationTurns)
      .set({ state: "no_decision", endedAt: new Date() })
      .where(eq(conversationTurns.id, turn.turnId));
    await store().addDirectSources(
      turn.turnId,
      [placeSource(at("3.0"))],
      [{ place: at("3.0"), writer: { kind: "slack_user", id: "U0READ" } }],
    );
    expect((await sourcesOf(turn.turnId)).direct).toEqual(direct);
    expect(await writers()).toEqual(kept);
  });

  test("the writers of a thread read_thread shows are kept with its posts", async () => {
    const turn = await leased();
    const read = await createConversationReadTools({
      store: store(),
      threads: {
        read: async () => ({
          outcome: "read",
          messages: [
            {
              ts: "71.0",
              author: { kind: "person", slackUserId: "U0SHOWN" },
              text: "a person's",
            },
            {
              ts: "72.0",
              author: { kind: "bot", botId: "B0SHOWN", slackUserId: "U0BOT" },
              text: "a bot's",
            },
          ],
          withheld: 0,
        }),
      },
      door: {} as never,
      contexts: { sharing: async () => "internal" } as never,
      sharingOf: {} as never,
    }).call({ ...turn, tool: "read_thread" });
    expect(read.outcome).toBe("read");
    expect(
      await db
        .select({
          kind: slackPostAuthors.authorKind,
          id: slackPostAuthors.authorId,
        })
        .from(slackPostAuthors)
        .where(inArray(slackPostAuthors.ts, ["71.0", "72.0"]))
        .orderBy(slackPostAuthors.ts),
    ).toEqual([
      { kind: "slack_user", id: "U0SHOWN" },
      { kind: "bot", id: "B0SHOWN" },
    ]);
  });

  test("lists the conversation's ended turns, newest first, leaving out one a deleted message went into", async () => {
    // A conversation of its own: the turns other tests ended are not listed.
    const listing = conversationIdSchema.parse(randomUUID());
    await db.insert(channelContexts).values({
      id: randomUUID(),
      workspaceId: ws,
      teamId: TEAM,
      channelId: "C0LIST",
    });
    await db.insert(conversations).values({
      id: listing,
      workspaceId: ws,
      agentId,
      kind: "channel",
      teamId: TEAM,
      channelId: "C0LIST",
    });
    const turn = await leased(listing);
    const kept = await leased(listing);
    const gone = await leased(listing, {
      sources: [placeSource({ teamId: TEAM, channelId: "C0LIST", ts: "9.0" })],
    });
    const elsewhere = await leased(unbound);
    for (const [ended, at] of [
      [kept, "2026-11-24T01:00:00.000Z"],
      [gone, "2026-11-24T02:00:00.000Z"],
      [elsewhere, "2026-11-24T03:00:00.000Z"],
    ] as const) {
      await db
        .update(conversationTurns)
        .set({
          state: "decided",
          decision: "reply",
          decisionReason: "asked",
          endedAt: new Date(at),
        })
        .where(eq(conversationTurns.id, ended.turnId));
    }
    await db.insert(deletedSources).values({
      workspaceId: ws,
      teamId: TEAM,
      channelId: "C0LIST",
      ts: "9.0",
      deletedAt: new Date(),
    });
    const admitted = await admit(turn);
    if (admitted.outcome !== "admitted") throw new Error(admitted.outcome);
    const listed = (topicId: typeof kept.topicId, topicOnly: boolean) =>
      store().endedTurns({
        turn: { ...admitted.turn, topicId },
        topicOnly,
        limit: 20,
      });
    // Each turn here is of a topic of its own.
    expect(await listed(turn.topicId, true)).toEqual([]);
    expect(
      (await listed(kept.topicId, true)).map((record) => record.turnId),
    ).toEqual([kept.turnId]);
    const records = await listed(turn.topicId, false);
    expect(records.map((record) => record.turnId)).toEqual([kept.turnId]);
    expect(records[0]).toMatchObject({
      topicId: kept.topicId,
      decision: "reply",
      reason: "asked",
      endedAt: new Date("2026-11-24T01:00:00.000Z"),
    });
    // Why it decided so stays with a turn that was told of work of elsewhere,
    // or of a package update closed to guests, wherever that is of.
    for (const [ofUpdate, channelIds, reason] of [
      [false, ["C0LIST"], "asked"],
      [false, ["C0LIST", "C0OTHER"], null],
      [false, null, null],
      [false, [], "asked"],
      [null, [], "asked"],
      [true, [], null],
      [true, ["C0LIST"], null],
    ] as const) {
      await db.delete(schema.agentWorkReads);
      await db.insert(schema.agentWorkReads).values({
        turnId: kept.turnId,
        workId: randomUUID(),
        channelIds: channelIds === null ? null : [...channelIds],
        ofUpdate,
      });
      const [record] = await listed(turn.topicId, false);
      expect([ofUpdate, channelIds, record?.reason]).toEqual([
        ofUpdate,
        channelIds,
        reason,
      ]);
    }
    expect(
      await store().withheldAmong(ws, [
        { teamId: TEAM, channelId: "C0LIST", ts: "9.0" },
        { teamId: TEAM, channelId: "C0LIST", ts: "8.0" },
      ]),
    ).toEqual([{ teamId: TEAM, channelId: "C0LIST", ts: "9.0" }]);
  });

  test("open tasks: none shown to fewer than the channel is listed, whoever asks; nor is an ended one", async () => {
    const turn = await leased();
    const admitted = await admit(turn);
    if (admitted.outcome !== "admitted") throw new Error(admitted.outcome);
    const ids = {
      workspace: randomUUID(),
      untold: randomUUID(),
      mine: randomUUID(),
      chosen: randomUUID(),
      ended: randomUUID(),
    };
    for (const id of Object.values(ids)) {
      await db.insert(sessions).values({
        id,
        ownerId: ws,
        workspaceId: ws,
        repoUrl: "https://example.invalid/repo.git",
        branch: "main",
        createdByUserId: userId,
        parentConversationId: open,
      });
    }
    await db
      .update(sessions)
      .set({ admissionState: "closed" })
      .where(eq(sessions.id, ids.ended));
    for (const [sessionId, chosenScope] of [
      [ids.mine, null],
      [ids.chosen, "people"],
    ] as const) {
      await db.insert(sessionShares).values({
        sessionId,
        ownerId: ws,
        workspaceId: ws,
        scope: "private",
        chosenScope,
        chosenRevision: chosenScope && 1,
      });
    }
    const listed = async (
      viewer: Parameters<ReturnType<typeof store>["openTasks"]>[0]["viewer"],
    ) =>
      (await store().openTasks({ turn: admitted.turn, viewer, limit: 20 }))
        .map((task) => task.sessionId)
        .sort();
    const member = { userId, apiKeyId: null, agentIds: [agentId] };
    const shared = [ids.workspace, ids.untold].sort();
    expect(await listed(null)).toEqual(shared);
    for (const [sessionId, found] of [
      [ids.untold, 1],
      [ids.mine, 0],
    ] as const) {
      const ask = { turn: admitted.turn, viewer: null, limit: 1 };
      expect(await store().openTasks({ ...ask, sessionId })).toHaveLength(
        found,
      );
    }
    expect(await listed(member)).toEqual(shared);
    // Told of other channels, it is named to no one who may be a guest.
    await db
      .update(sessions)
      .set({ closedToGuests: true })
      .where(eq(sessions.id, ids.workspace));
    expect(await listed(null)).toEqual([ids.untold]);
    expect(await listed(member)).toEqual(shared);
  });

  test("open tasks: one the cleanup of unused sessions hid is not listed until it is restored", async () => {
    const turn = await leased();
    const admitted = await admit(turn);
    if (admitted.outcome !== "admitted") throw new Error(admitted.outcome);
    const id = randomUUID();
    await db.insert(sessions).values({
      id,
      ownerId: ws,
      workspaceId: ws,
      repoUrl: "https://example.invalid/repo.git",
      branch: "main",
      createdByUserId: userId,
      parentConversationId: open,
    });
    const listed = async () =>
      (
        await store().openTasks({
          turn: admitted.turn,
          viewer: { userId, apiKeyId: null, agentIds: [agentId] },
          limit: 20,
        })
      ).filter((task) => task.sessionId === id);
    expect(await listed()).toHaveLength(1);
    for (const state of ["deleted", "purging", "purged"] as const) {
      await seedSessionCleanup(db, { sessionId: id, workspaceId: ws, state });
      expect(await listed(), state).toEqual([]);
    }
    await seedSessionCleanup(db, {
      sessionId: id,
      workspaceId: ws,
      state: "restored",
    });
    expect(await listed()).toHaveLength(1);
  });

  test("the topic's previous turn: the newest other one, with what its tools added", async () => {
    const first = await leased();
    const store_ = store();
    const ask = { workspaceId: ws, topicId: first.topicId };
    expect(await store_.previousTurn({ ...ask, turnId: first.turnId })).toBe(
      null,
    );
    const read = placeSource(at("702.000001"));
    await store_.addDirectSources(first.turnId, [read], []);
    const second = conversationTurnIdSchema.parse(randomUUID());
    await db.insert(conversationTurns).values({
      id: second,
      workspaceId: ws,
      agentId,
      conversationId: open,
      topicId: first.topicId,
      origin: "m2",
      state: "running",
      requesterKind: "user",
      requesterId: userId,
      createdAt: new Date(Date.now() + 1_000),
    });
    expect(await store_.previousTurn({ ...ask, turnId: second })).toEqual({
      turnId: first.turnId,
      ended: false,
      sources: readSources([read]),
      overflow: false,
      readInternal: false,
      // What it was told is not kept: it may have been anything.
      toldNotes: true,
      toldWork: false,
    });
    await db
      .update(conversationTurns)
      .set({ told: { sources: { direct: [], inherited: [] }, notes: false } })
      .where(eq(conversationTurns.id, first.turnId));
    expect(
      (await store_.previousTurn({ ...ask, turnId: second }))?.toldNotes,
    ).toBe(false);
    expect(await store_.markInternalRead(first.turnId)).toBe(true);
    await db
      .insert(schema.agentWorkReads)
      .values({ turnId: first.turnId, workId: randomUUID(), channelIds: [] });
    expect(await store_.previousTurn({ ...ask, turnId: second })).toMatchObject(
      { readInternal: true, toldWork: true },
    );
    await db
      .update(conversationTurns)
      .set({ state: "no_decision", endedAt: new Date() })
      .where(eq(conversationTurns.id, first.turnId));
    expect((await store_.previousTurn({ ...ask, turnId: second }))?.ended).toBe(
      true,
    );
    // From the first turn's side, the newer one is the topic's other turn.
    expect(
      (await store_.previousTurn({ ...ask, turnId: first.turnId }))?.turnId,
    ).toBe(second);
  });

  test("an agent deleted while its turns run gets no next model call, tool or answer, a decided turn's closing call and a call's regrant included; another agent's turns go on", async () => {
    const gone = randomUUID();
    const goneChannel = conversationIdSchema.parse(randomUUID());
    await fixtureAgent(db, {
      id: gone,
      workspaceId: ws,
      managingTeamId: await fixtureTeam(db, ws),
      slug: "gone",
      name: "gone",
    });
    await db.insert(conversations).values({
      id: goneChannel,
      workspaceId: ws,
      agentId: gone,
      kind: "channel",
      teamId: TEAM,
      channelId: "C0OPEN",
    });
    const calls = createPostgresConversationCalls(db);
    const authorize = async (token: string, exchangeId: string) =>
      (
        await calls.authorizeTurnCallAtomic({
          tokenHash: hashConversationCallToken(token),
          exchangeId,
          callId: conversationCallIdSchema.parse(randomUUID()),
          reserveFor: () => ({
            reserve: { tokens: 100, costUsd: 0.001 },
            unmetered: false,
            pricedBy: "table",
          }),
        })
      ).outcome;
    const reply = { tool: "reply", body: "Done.", reason: "asked" } as const;
    const answer = async (turn: Awaited<ReturnType<typeof leased>>) =>
      (
        await store().recordDecision({
          turnId: turn.turnId,
          leaseId: turn.leaseId,
          runtimeId: turn.runtimeId,
          decision: reply,
        })
      ).outcome;
    // Of each agent: a turn with a call under way, and one that has decided.
    const turnsOf = async (owner: string, channel: ConversationId) => {
      const running = { token: randomUUID(), exchange: randomUUID() };
      const turn = await leased(channel, { owner, token: running.token });
      expect(await authorize(running.token, running.exchange)).toBe("ok");
      expect((await admit(turn)).outcome).toBe("admitted");
      const closing = { token: randomUUID() };
      const decided = await leased(channel, { owner, token: closing.token });
      expect(await answer(decided)).toBe("recorded");
      return { running, turn, closing };
    };
    // What each next step of them is answered.
    const nextOf = async ({
      running,
      turn,
      closing,
    }: Awaited<ReturnType<typeof turnsOf>>) => ({
      asked:
        (await calls.peekTurnCall({
          tokenHash: hashConversationCallToken(running.token),
        })) !== null,
      regrant: await authorize(running.token, running.exchange),
      closing: await authorize(closing.token, randomUUID()),
      tool: (await admit(turn)).outcome,
      answer: await answer(turn),
      state: (
        await db
          .select({ state: conversationTurns.state })
          .from(conversationTurns)
          .where(eq(conversationTurns.id, turn.turnId))
      )[0]?.state,
    });
    const deleted = await turnsOf(gone, goneChannel);
    const kept = await turnsOf(agentId, open);

    const admin = await person(db, ws, "owner");
    expect(
      (
        await createPostgresAgentStore(db).archive({
          principal: admin,
          workspaceId: ws,
          agentId: gone,
          deletedBy: idOf(admin),
        })
      ).outcome,
    ).toBe("archived");

    expect(await nextOf(deleted)).toEqual({
      asked: false,
      regrant: "invalid_token",
      closing: "invalid_token",
      tool: "not_holder",
      answer: "turn_not_held",
      // The delete itself ends no turn: the refused engine does.
      state: "running",
    });
    expect(await nextOf(kept)).toEqual({
      asked: true,
      regrant: "ok",
      closing: "ok",
      tool: "admitted",
      answer: "recorded",
      state: "decided",
    });
  });
});

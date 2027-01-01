import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  createOutboxSlackNoticeSink,
  HELD_REPLY_REFERENCE_LINE,
  slackBatchMessage,
  withHeldReplies,
} from "@werft-ai/chat-slack";
import {
  CONVERSATION_TURN_LEASE_MS,
  type ConversationTurnId,
  conversationCallKeySchema,
  conversationInputIdSchema,
  conversationRuntimeIdSchema,
  conversationTopicIdSchema,
  conversationTurnIdSchema,
  SLACK_INBOUND_MAX_ATTEMPTS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  agents,
  createPostgresConversationCalls,
  createPostgresConversationReadToolStore,
  createPostgresConversationTurnQueue,
  createPostgresM1JudgmentStore,
  createPostgresSessionFiles,
  createPostgresSessionReader,
  createPostgresSlackInboundEventStore,
  createPostgresSurfaceBindingStore,
  linkedAccounts,
  memberships,
  sessions,
  slackInboundEvents,
  surfaceBindings,
  turns,
  users,
} from "@werft-ai/db";
import { stopSession } from "@werft-ai/db/testing/launches";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import {
  createWorkerGateway,
  hashConversationCallToken,
  type M1Judge,
  type M1Speaker,
  type M1Spoken,
  PERSON_TURN_TAKE_MS,
  runReplyJudgments,
  type StoredSourceSet,
  type SurfaceInboundEventStore,
} from "@werft-ai/platform";
import { and, asc, eq, type SQL, sql } from "drizzle-orm";
import { settingsCatalog } from "../testing/settings.ts";
import {
  admissionOfSession,
  agentInSlack,
  allowBots,
  BOT_USER,
  botMention,
  CHANNEL,
  claimAll,
  db,
  deliver,
  drain,
  ENGINES,
  eventCounter,
  type Fixture,
  handFolderOfAnother,
  handler,
  inboxStatuses,
  inputsOf,
  key,
  LIMITS,
  logger,
  mention,
  message,
  PERSON,
  REVIEW_BOT,
  runTurn,
  sessionsOf,
  slack,
  TEAM,
  turnIdsOf,
  turnsOf,
  useConnection,
  useDatabase,
  useSlack,
} from "./test-support/slack-thread-work.ts";

useSlack();

describe.each(ENGINES)(
  "Slack replies in a work's thread once the rollout is on (v1-b/U1) on %s",
  (engine) => {
    useDatabase(engine);
    const THREAD = "100.000100";
    const REPLY = "100.000200";

    const rollout = (fixture: Fixture, to: "off" | "shadow" | "on") =>
      db
        .update(agents)
        .set({ conversationRollout: to })
        .where(eq(agents.id, fixture.agentId));
    /** A thread whose session a mention opened, its agent switched on since. */
    /** `admission` closing or closed is closed work (decision 35). */
    async function workThread(
      status: "queued" | "running" | "idle",
      admission:
        | "active"
        | "stopped"
        | "paused"
        | "closing"
        | "closed" = "active",
    ) {
      const fixture = await agentInSlack("main", { rollout: "shadow" });
      const { handle, notices, threadNotices } = handler();
      await deliver(fixture, mention(THREAD));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      const [session] = await sessionsOf(fixture);
      if (session === undefined) throw new Error("the mention opened none");
      await db
        .update(sessions)
        .set({ status, admissionState: admission })
        .where(eq(sessions.id, session.id));
      await rollout(fixture, "on");
      return { fixture, handle, notices, threadNotices, sessionId: session.id };
    }
    const reply = (text = "and the next step") =>
      message(REPLY, { thread_ts: THREAD, text });
    const judgments = () =>
      db
        .select({
          id: schema.conversationJudgments.id,
          grade: schema.conversationJudgments.grade,
          outcome: schema.conversationJudgments.outcome,
          decision: schema.conversationJudgments.decision,
          inputId: schema.conversationJudgments.inputId,
          turnId: schema.conversationJudgments.turnId,
        })
        .from(schema.conversationJudgments)
        .orderBy(asc(schema.conversationJudgments.createdAt));
    const replyInput = async () =>
      (
        await db
          .select({
            id: schema.conversationInputs.id,
            body: schema.conversationInputs.body,
            turnId: schema.conversationInputs.turnId,
            held: schema.conversationInputs.bufferExpiresAt,
          })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.slackTs, REPLY))
      ).map(({ held, ...row }) => ({ ...row, held: held !== null }));
    const unaskedTurns = () =>
      db
        .select({ id: schema.conversationTurns.id })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.requesterKind, "agent"));
    const messagesOf = async (sessionId: string) =>
      (await turnsOf(sessionId)).map((turn) => turn.message);
    // A row waiting out its deferral, due now.
    const due = () =>
      db
        .update(slackInboundEvents)
        .set({ nextAttemptAt: sql`now()` })
        .where(eq(slackInboundEvents.status, "received"));

    // `btw` (By The Way) and `tell`: a speak that says what the reply asks;
    // `speak` says nothing of it, as an older judgment did.
    type Said =
      | "speak"
      | "btw"
      | "tell"
      | "quiet"
      | "failed"
      | "budget_refused"
      | "throws";
    const judge = (said: Said): Pick<M1Judge, "judge"> => ({
      judge: async (subject) => {
        if (said === "throws") throw new Error("the model is down");
        const spoke = said === "speak" || said === "btw" || said === "tell";
        const verdict = spoke
          ? ({
              outcome: "judged",
              decision: "speak",
              reason: "needs_agent",
            } as const)
          : said === "quiet"
            ? ({
                outcome: "judged",
                decision: "quiet",
                reason: "human_conversation",
              } as const)
            : said === "failed"
              ? ({
                  outcome: "failed",
                  decision: "quiet",
                  reason: "provider_error",
                } as const)
              : ({
                  outcome: "not_called",
                  decision: "quiet",
                  reason: "budget_refused",
                } as const);
        return {
          record: {
            verdict,
            refs: subject.posts.map((post) => post.ts),
            target: spoke ? (subject.posts[0]?.ts ?? null) : null,
            ...(said === "btw" || said === "tell"
              ? { taskReplyKind: said }
              : {}),
            sources: { keys: [], overflow: false },
            releaseId: null,
            callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
            attempts: said === "budget_refused" ? 0 : 1,
            summary: null,
          },
          left: [],
          modelCalled: said !== "budget_refused",
        };
      },
    });
    /** The api's speaker up to its queue: the unasked turn's write. */
    const issuing = () => {
      const outcomes: string[] = [];
      const speaker: M1Speaker = {
        async speak(spoken) {
          const turnId = conversationTurnIdSchema.parse(randomUUID());
          const issued = await createPostgresConversationCalls(
            db,
          ).issueUnsolicitedTurnAtomic({
            judgmentId: spoken.judgmentId,
            turnId,
            tokenHash: hashConversationCallToken(randomUUID()),
            workspaceId: spoken.workspaceId,
            agentId: spoken.agentId,
            conversationId: spoken.conversationId,
            topicId: spoken.target.topicId,
            teamId: spoken.teamId,
            channelId: spoken.channelId,
            sources: [spoken.target.ts],
            releaseId: null,
            connectionId: "main",
            path: "/v1/messages",
            model: "claude-haiku-5",
            maxTokens: 256,
            maxRequestBytes: 4_096,
            callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
            ttlMs: 180_000,
          });
          outcomes.push(issued.outcome);
        },
      };
      return { speaker, outcomes };
    };
    const judgeReplies = (said: Said, speaker?: M1Speaker) =>
      runReplyJudgments({
        store: createPostgresM1JudgmentStore(db),
        judge: judge(said),
        ...(speaker === undefined ? {} : { speaker }),
        logger,
        deadline: Number.POSITIVE_INFINITY,
      });
    const turnQueue = () => createPostgresConversationTurnQueue(db, key);
    const RUNTIME = conversationRuntimeIdSchema.parse(randomUUID());
    const leaseTurn = () =>
      turnQueue().lease({
        runtimeId: RUNTIME,
        now: new Date(),
        leaseMs: CONVERSATION_TURN_LEASE_MS,
      });
    /** The unasked turn the judgment made, queued as the api queues it. */
    const queueUnaskedTurn = async () => {
      const [made] = await db
        .select({
          id: schema.conversationTurns.id,
          workspaceId: schema.conversationTurns.workspaceId,
          agentId: schema.conversationTurns.agentId,
          conversationId: schema.conversationTurns.conversationId,
          topicId: schema.conversationTurns.topicId,
        })
        .from(schema.conversationTurns)
        .where(eq(schema.conversationTurns.requesterKind, "agent"));
      if (made?.topicId == null) throw new Error("no unasked turn was made");
      const now = new Date();
      await turnQueue().enqueue(
        {
          turn_id: made.id,
          scope: {
            workspace_id: made.workspaceId,
            agent_id: made.agentId,
            conversation_id: made.conversationId,
            topic_id: made.topicId,
          },
          model: "claude-haiku-5",
          provider: {
            kind: "anthropic",
            endpoint: "https://api.anthropic.com",
            auth: {
              kind: "egress_token",
              token: `wec_${randomUUID()}`,
            },
          },
          call: { max_tokens: 256 },
          input: { id: randomUUID(), text: "where is the task now?" },
          fresh_input: { id: randomUUID(), text: "where is the task now?" },
        },
        {
          inputId: conversationInputIdSchema.parse(randomUUID()),
          attempt: 1,
          priorityClass: "called",
          requester: { kind: "agent", id: made.agentId },
          takeBy: new Date(now.getTime() + PERSON_TURN_TAKE_MS),
          now,
        },
      );
      return made.id;
    };
    /** The unasked turn's end on its judgment, as the endings pass writes it. */
    const answerUnasked = (
      answer: "replied" | "no_reply" | "budget_refused" | "source_deleted",
    ) =>
      db.execute(sql`
        UPDATE conversation_judgments SET answer = ${answer}
        WHERE turn_id IS NOT NULL AND answer IS NULL`);
    /** The unasked turn ended with no decision, as the endings pass ends it. */
    const endUnaskedUndecided = async (turnId: ConversationTurnId) => {
      await createPostgresConversationCalls(db).endTurnAtomic({ turnId });
      expect(
        await schema.createPostgresJudgmentAnswers(db).ended(turnId, false),
      ).toBe(true);
    };
    /** The By The Way wait past since M1 judged the reply. */
    const pastTheWait = () =>
      db.execute(sql`
        UPDATE conversation_judgments
        SET judged_at = judged_at - interval '31 seconds'`);

    describe("work stopped before its first answer", () => {
      for (const said of ["speak", "quiet"] as const) {
        test(`the reply waits for M1 as in open work: ${said === "speak" ? "one meant for the agent starts the work over" : "people's own talk leaves it stopped"}`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await runTurn(sessionId, "failed");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect((await judgeReplies(said, issuing().speaker)).judged).toBe(1);
          await due();
          await drain(handle);
          expect(await messagesOf(sessionId)).toEqual([
            "summarize the thread",
            ...(said === "speak" ? ["and the next step"] : []),
          ]);
          expect(await admissionOfSession(sessionId)).toBe(
            said === "speak" ? "active" : "recovery_required",
          );
          expect(await unaskedTurns()).toEqual([]);
        });
      }
    });

    describe("work going on (m1_to_task)", () => {
      test("the reply waits for M1, its thread aside; its speak makes it the work's next turn", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        const waitingEvent = `Ev${eventCounter}`;
        // Another thread of the channel goes on while it waits.
        await deliver(fixture, mention("100.000300"));
        expect(await drain(handle)).toMatchObject({
          deferred: 1,
          processed: 1,
          failed: 0,
        });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        const [waiting] = await judgments();
        expect(waiting).toMatchObject({ grade: "m1_to_task", outcome: null });
        expect(await replyInput()).toEqual([
          {
            id: waiting?.inputId as string,
            body: "and the next step",
            turnId: null,
            held: true,
          },
        ]);
        const { speaker, outcomes } = issuing();
        expect((await judgeReplies("speak", speaker)).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        // The turn took the held row: one input, the judgment's.
        const [taken] = await replyInput();
        expect(taken).toMatchObject({ body: null, held: false });
        expect(taken?.turnId).not.toBeNull();
        expect(await judgments()).toEqual([
          expect.objectContaining({
            grade: "m1_to_task",
            decision: "speak",
            inputId: taken?.id,
            turnId: null,
          }),
        ]);
        // Waiting spent no attempt.
        const [row] = await db
          .select({ attempts: slackInboundEvents.attempts })
          .from(slackInboundEvents)
          .where(eq(slackInboundEvents.eventId, waitingEvent));
        expect(row?.attempts).toBe(1);
        // A post its work took is answered there alone.
        expect(outcomes).toEqual([]);
        expect(await unaskedTurns()).toEqual([]);
      });

      test("a reply with a file waits for M1 and becomes the work's next turn as its text does, its file named both times", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        const said = "and the next step\n\n\u{1F4CE} F1";
        await deliver(fixture, {
          ...reply(),
          subtype: "file_share",
          files: [{ id: "F1" }],
        });
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        expect(await replyInput()).toMatchObject([{ body: said, held: true }]);
        expect((await judgeReplies("speak", issuing().speaker)).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          said,
        ]);
      });

      test("five replies within 1.5 seconds are one turn of the work: the five in order, each under its poster (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        const posts = [
          "100.000200",
          "100.000201",
          "100.000202",
          "100.000203",
          "100.000204",
        ];
        const texts = ["step one", "step two", "step three", "four", "five"];
        await deliver(
          fixture,
          message(posts[0] as string, {
            thread_ts: THREAD,
            text: texts[0] as string,
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // The rest while the first waits for M1: they wait behind it.
        for (const [n, ts] of posts.slice(1).entries()) {
          await deliver(
            fixture,
            message(ts, {
              thread_ts: THREAD,
              text: texts[n + 1] as string,
            }),
          );
        }
        await due();
        expect(await drain(handle)).toMatchObject({
          deferred: 1,
          processed: 0,
        });
        // Each held and judged on its own, as the first is.
        expect((await judgments()).map((row) => row.grade)).toEqual(
          posts.map(() => "m1_to_task"),
        );
        expect((await judgeReplies("speak")).judged).toBe(posts.length);
        await due();
        expect(await drain(handle)).toMatchObject({ failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          slackBatchMessage(
            texts.map((text) => ({
              slackUserId: PERSON,
              text,
              role: "request" as const,
            })),
          ),
        ]);
        const taken = await db
          .select({
            ts: schema.conversationInputs.slackTs,
            turnId: schema.conversationInputs.turnId,
            requesterKind: schema.conversationInputs.requesterKind,
          })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.agentId, fixture.agentId))
          .orderBy(asc(schema.conversationInputs.seq));
        const ofReplies = taken.filter((row) =>
          posts.includes(row.ts as string),
        );
        expect(ofReplies.map((row) => row.ts)).toEqual(posts);
        expect(new Set(ofReplies.map((row) => row.turnId)).size).toBe(1);
        expect(ofReplies.every((row) => row.requesterKind === "user")).toBe(
          true,
        );
        // Every event ended; nothing is a turn of its own after.
        await due();
        await drain(handle);
        expect(await messagesOf(sessionId)).toHaveLength(2);
        const open = await db
          .select({ id: slackInboundEvents.id })
          .from(slackInboundEvents)
          .where(eq(slackInboundEvents.status, "received"));
        expect(open).toEqual([]);
      });

      const LOG = { id: "F1", name: "error.log" };
      const PNG = { id: "F2", name: "screen.png" };
      const share = (ts: string, text: string, files: unknown[]) =>
        message(ts, { thread_ts: THREAD, subtype: "file_share", text, files });
      test.each([
        [
          "words and a file",
          [share(REPLY, "here is the log", [LOG])],
          ["here is the log\n\n\u{1F4CE} error.log"],
          [LOG],
        ],
        [
          "a file alone",
          [share(REPLY, "", [LOG])],
          ["\u{1F4CE} error.log"],
          [LOG],
        ],
        [
          "posts taken together, each with a file",
          [
            share(REPLY, "here is the log", [LOG]),
            share("100.000201", "and the screen", [PNG]),
          ],
          ["here is the log", "error.log", "and the screen", "screen.png"],
          [LOG, PNG],
        ],
      ])(
        "a reply that answers the work's question brings its files to the turn that asked: %s",
        async (_shape, replies, words, files) => {
          const { fixture, handle, sessionId } = await workThread("queued");
          const gateway = createWorkerGateway({
            work: schema.createPostgresWorkerUnitOfWork(db),
            catalog: await settingsCatalog(db),
            checkpoints: { verify: async () => ({ status: "verified" }) },
            pending: schema.createPostgresWorkerPendingStore(db),
            options: {
              sessionBudget: { costUsd: 1_000, tokens: null },
              leaseTtlMs: 60_000,
              sleep: async () => {},
            },
          });
          const { worker } = await claimLaunch(db, gateway, sessionId);
          const { input } = await gateway.nextInput(
            worker.principal,
            worker.scope,
          );
          if (!input) throw new Error("no input delivered");
          await gateway.registerPending(worker.principal, {
            ...worker.scope,
            turn_id: input.turn_id,
            request_id: `req_${randomUUID()}`,
            input_hash: "a".repeat(64),
            request: {
              kind: "question",
              questions: [
                {
                  question_id: "q0",
                  prompt: "Can you post the log?",
                  options: [
                    { option_id: "q0o0", label: "Yes" },
                    { option_id: "q0o1", label: "No" },
                  ],
                  multi_select: false,
                  allow_free_text: true,
                },
              ],
            },
          });
          // The rest come while the first waits to be judged, and go with it.
          for (const one of replies) {
            await deliver(fixture, one);
            await due();
            await drain(handle);
          }
          await judgeReplies("speak");
          await due();
          expect(await drain(handle)).toMatchObject({ failed: 0 });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          const [asked] = await db
            .select({ answer: schema.pendingRequests.answer })
            .from(schema.pendingRequests);
          for (const word of words) {
            expect(JSON.stringify(asked?.answer)).toContain(
              JSON.stringify(word).slice(1, -1),
            );
          }
          expect(
            await createPostgresSessionFiles(db).upToTurn(sessionId, 1),
          ).toEqual(files.map((file) => ({ ...file, this_turn: true })));
        },
      );

      test("a file on such a reply by someone from another organization is no file of the work", async () => {
        const { fixture, handle } = await workThread("queued");
        slack.users.set("U0OTHERORG", { teamId: "T0OTHERORG" });
        await deliver(fixture, {
          ...share(REPLY, "take this", [LOG]),
          user: "U0OTHERORG",
        });
        await drain(handle);
        const kept = await db
          .select({ files: schema.slackPostAuthors.files })
          .from(schema.slackPostAuthors);
        expect(kept.filter((row) => row.files !== null)).toEqual([]);
      });

      // Another person's reply in the work's thread, alone as before 94S-2536
      // or carried behind the first: its delete in Slack stops the work and
      // hides the turn's text either way (94S-2701).
      for (const shape of [
        "its own turn",
        "carried behind another's",
      ] as const) {
        test(`another person's reply that is ${shape}, deleted in Slack, stops the work and hides the turn's text (94S-2701)`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          const SECOND = "U0SECOND";
          const userId = randomUUID();
          await db.insert(users).values({
            id: userId,
            email: `${userId}@example.invalid`,
            passwordHash: "argon2id$placeholder",
            displayName: "second",
          });
          await db.insert(memberships).values({
            workspaceId: fixture.workspaceId,
            userId,
            role: "owner",
          });
          await db.insert(linkedAccounts).values({
            id: randomUUID(),
            workspaceId: fixture.workspaceId,
            userId,
            provider: "slack",
            externalTenant: TEAM,
            externalUserId: SECOND,
            verifiedVia: "slack_oidc",
            verifiedAt: new Date(),
          });
          // Theirs: one alone, or two behind the first; the last is deleted.
          const theirs =
            shape === "its own turn"
              ? ["100.000201"]
              : ["100.000201", "100.000202"];
          if (shape === "carried behind another's") {
            await deliver(
              fixture,
              message(REPLY, { thread_ts: THREAD, text: "first" }),
            );
            expect(await drain(handle)).toMatchObject({ deferred: 1 });
          }
          for (const [n, ts] of theirs.entries()) {
            await deliver(
              fixture,
              message(ts, {
                thread_ts: THREAD,
                text: `second ${n}`,
                user: SECOND,
              }),
            );
          }
          await due();
          await drain(handle);
          await judgeReplies("speak");
          await due();
          expect(await drain(handle)).toMatchObject({ failed: 0 });
          const second =
            shape === "its own turn"
              ? "second 0"
              : slackBatchMessage([
                  { slackUserId: PERSON, text: "first", role: "request" },
                  { slackUserId: SECOND, text: "second 0", role: "request" },
                  { slackUserId: SECOND, text: "second 1", role: "request" },
                ]);
          expect(await messagesOf(sessionId)).toEqual([
            "summarize the thread",
            second,
          ]);
          // Every post the turn took is a direct source of it.
          const [written] = await db
            .select({ sources: turns.sources })
            .from(turns)
            .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
          expect(
            (written?.sources as { direct: { ts: string }[] }).direct
              .map((key) => key.ts)
              .sort(),
          ).toEqual(
            shape === "its own turn" ? theirs : [REPLY, ...theirs].sort(),
          );

          await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
            workspaceId: fixture.workspaceId,
            teamId: TEAM,
            channelId: CHANNEL,
            ts: theirs.at(-1) as string,
            at: new Date(),
          });

          const [stopped] = await db
            .select({
              admissionState: sessions.admissionState,
              sourceDeletedAt: sessions.sourceDeletedAt,
              ownerId: sessions.ownerId,
            })
            .from(sessions)
            .where(eq(sessions.id, sessionId));
          const listed = await createPostgresSessionReader(db).listTurns(
            stopped?.ownerId ?? "",
            sessionId,
            { limit: 10 },
          );
          expect({
            stopped: stopped?.sourceDeletedAt != null,
            admission: stopped?.admissionState,
            turns: listed?.items.map((turn) => ({
              message: turn.message,
              hidden: turn.source_deleted_at !== null,
            })),
          }).toEqual({
            stopped: true,
            admission: "paused",
            turns: [
              { message: "summarize the thread", hidden: false },
              { message: "", hidden: true },
            ],
          });
        });
      }

      test("a context reply under another's request, in a thread whose first message was deleted, makes no turn, and every event ends (94S-2701)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: THREAD,
          at: new Date(),
        });
        await deliver(
          fixture,
          message(REPLY, { thread_ts: THREAD, text: "nice weather" }),
        );
        await drain(handle);
        await deliver(
          fixture,
          message("100.000201", {
            thread_ts: THREAD,
            text: "now run the tests",
          }),
        );
        await due();
        await drain(handle);
        // The first kept quiet, the second spoke: the second leads.
        let n = 0;
        await runReplyJudgments({
          store: createPostgresM1JudgmentStore(db),
          judge: {
            judge: async (subject, options) =>
              (n++ === 0 ? judge("quiet") : judge("speak")).judge(
                subject,
                options,
              ),
          },
          logger,
          deadline: Number.POSITIVE_INFINITY,
        });
        for (let look = 0; look < 4; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        // Ended quietly, not failed through their tries: the mention and the
        // two replies.
        expect(await inboxStatuses()).toEqual([
          "processed",
          "processed",
          "processed",
        ]);
      });

      test("a reply deleted after the first read it behind, and gone from the rows behind when the refusal is read, is looked at again: the first is no lost request (94S-2701)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          message(REPLY, { thread_ts: THREAD, text: "first" }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", { thread_ts: THREAD, text: "second" }),
        );
        await due();
        await drain(handle);
        await judgeReplies("speak");
        // Slack deletes the second between its read and the turn's write, and
        // the read after the refusal no longer has it (pushed past the limit
        // behind a post that came late).
        let reads = 0;
        const racing = handler({
          followers: async (fence, limit) => {
            const rows = await createPostgresSlackInboundEventStore(
              db,
            ).followers(fence, limit);
            reads += 1;
            if (reads === 1) {
              await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
                workspaceId: fixture.workspaceId,
                teamId: TEAM,
                channelId: CHANNEL,
                ts: "100.000201",
                at: new Date(),
              });
              return rows;
            }
            return rows.filter((row) => !row.deleted);
          },
        });
        await due();
        expect(await drain(racing.handle)).toMatchObject({ deferred: 1 });
        expect(reads).toBe(2);
        for (let look = 0; look < 3; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
      });

      test("replies taken together in a thread whose first message was deleted make no turn, and every event ends (94S-2701)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: THREAD,
          at: new Date(),
        });
        await deliver(
          fixture,
          message(REPLY, { thread_ts: THREAD, text: "first" }),
        );
        await drain(handle);
        await deliver(
          fixture,
          message("100.000201", { thread_ts: THREAD, text: "second" }),
        );
        await due();
        await drain(handle);
        await judgeReplies("speak");
        for (let look = 0; look < 4; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        // Ended quietly, not failed through their tries: the mention and the
        // two replies.
        expect(await inboxStatuses()).toEqual([
          "processed",
          "processed",
          "processed",
        ]);
      });

      test("a quiet first reply goes with the next one's request as context, the turn that one's, each input under its poster (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          message("100.000200", {
            thread_ts: THREAD,
            text: "nice weather",
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", {
            thread_ts: THREAD,
            text: "now run the tests",
          }),
        );
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const store = createPostgresM1JudgmentStore(db);
        // The first kept quiet, the second spoke.
        let n = 0;
        await runReplyJudgments({
          store,
          judge: {
            judge: async (subject, options) => {
              const said = n++ === 0 ? judge("quiet") : judge("speak");
              return said.judge(subject, options);
            },
          },
          logger,
          deadline: Number.POSITIVE_INFINITY,
        });
        await due();
        expect(await drain(handle)).toMatchObject({ failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          slackBatchMessage([
            { slackUserId: PERSON, text: "nice weather", role: "context" },
            { slackUserId: PERSON, text: "now run the tests", role: "request" },
          ]),
        ]);
        const inputs = await db
          .select({
            ts: schema.conversationInputs.slackTs,
            turnId: schema.conversationInputs.turnId,
            requesterKind: schema.conversationInputs.requesterKind,
            requesterId: schema.conversationInputs.requesterId,
          })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.agentId, fixture.agentId))
          .orderBy(asc(schema.conversationInputs.seq));
        // By post, not by number: the quiet one's held row went with its
        // judgment, so the turn numbers it anew after the held request.
        const context = inputs.find((row) => row.ts === "100.000200");
        const request = inputs.find((row) => row.ts === "100.000201");
        expect(context).toMatchObject({
          ts: "100.000200",
          requesterKind: "slack_user",
          requesterId: PERSON,
        });
        expect(request).toMatchObject({
          ts: "100.000201",
          requesterKind: "user",
        });
        expect(context?.turnId).toBe(request?.turnId as number);
        // The quiet one's event ended with the turn's claim, and is no turn later.
        await due();
        await drain(handle);
        expect(await messagesOf(sessionId)).toHaveLength(2);
      });

      test("a quiet reply whose author is a guest by the time a member's request takes it makes the turn the guest's, for the workspace's MCP servers", async () => {
        const LATER_GUEST = "U0LATERGUEST";
        slack.users.set(LATER_GUEST, {});
        try {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(
            fixture,
            message("100.000200", {
              thread_ts: THREAD,
              user: LATER_GUEST,
              text: "the numbers are in the sheet",
            }),
          );
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await deliver(
            fixture,
            message("100.000201", {
              thread_ts: THREAD,
              text: "now run the tests",
            }),
          );
          await due();
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          slack.users.set(LATER_GUEST, { isRestricted: true });
          let n = 0;
          await runReplyJudgments({
            store: createPostgresM1JudgmentStore(db),
            judge: {
              judge: async (subject, options) => {
                const said = n++ === 0 ? judge("quiet") : judge("speak");
                return said.judge(subject, options);
              },
            },
            logger,
            deadline: Number.POSITIVE_INFINITY,
          });
          await due();
          expect(await drain(handle)).toMatchObject({ failed: 0 });
          const kinds = await db
            .select({ auth: turns.requesterAuth })
            .from(turns)
            .where(eq(turns.sessionId, sessionId))
            .orderBy(turns.sequence);
          expect(
            kinds.map(
              (row) =>
                (row.auth as { slack_user_kind?: string } | null)
                  ?.slack_user_kind,
            ),
          ).toEqual(["member", "guest"]);
        } finally {
          slack.users.delete(LATER_GUEST);
        }
      });

      test("a quiet reply whose author Slack does not tell about by the time a member's request takes it leaves the turn's kind unknown, never a member's, for the workspace's MCP servers", async () => {
        const UNREAD = "U0UNREAD";
        slack.users.set(UNREAD, {});
        try {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(
            fixture,
            message("100.000200", {
              thread_ts: THREAD,
              user: UNREAD,
              text: "the numbers are in the sheet",
            }),
          );
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await deliver(
            fixture,
            message("100.000201", {
              thread_ts: THREAD,
              text: "now run the tests",
            }),
          );
          await due();
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          slack.users.set(UNREAD, { unread: "user_not_found" });
          let n = 0;
          await runReplyJudgments({
            store: createPostgresM1JudgmentStore(db),
            judge: {
              judge: async (subject, options) => {
                const said = n++ === 0 ? judge("quiet") : judge("speak");
                return said.judge(subject, options);
              },
            },
            logger,
            deadline: Number.POSITIVE_INFINITY,
          });
          await due();
          // The member's request is not held back by the read that failed.
          expect(await drain(handle)).toMatchObject({
            processed: 1,
            retried: 0,
            failed: 0,
          });
          expect((await messagesOf(sessionId)).at(-1)).toBe(
            slackBatchMessage([
              {
                slackUserId: UNREAD,
                text: "the numbers are in the sheet",
                role: "context",
              },
              {
                slackUserId: PERSON,
                text: "now run the tests",
                role: "request",
              },
            ]),
          );
          const kinds = await db
            .select({ auth: turns.requesterAuth })
            .from(turns)
            .where(eq(turns.sessionId, sessionId))
            .orderBy(turns.sequence);
          expect(
            kinds.map(
              (row) =>
                (row.auth as { slack_user_kind?: string } | null)
                  ?.slack_user_kind,
            ),
          ).toEqual(["member", undefined]);
          // Still a linked Slack person's turn, of a kind not known: the MCP
          // egress refuses it as unconfirmed, and says so.
          expect(
            (kinds.at(-1)?.auth as { method?: string } | null)?.method,
          ).toBe("slack_link");
        } finally {
          slack.users.delete(UNREAD);
        }
      });

      test("a request whose author Slack never tells about, taken with a reply behind it, ends failed at its last try and its author is told once in the thread", async () => {
        const UNREAD = "U0UNREAD";
        slack.users.set(UNREAD, {});
        try {
          const { fixture, handle, notices, sessionId } =
            await workThread("queued");
          await deliver(
            fixture,
            message("100.000200", {
              thread_ts: THREAD,
              user: UNREAD,
              text: "can you check the sheet",
            }),
          );
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await deliver(
            fixture,
            message("100.000201", {
              thread_ts: THREAD,
              text: "now run the tests",
            }),
          );
          await due();
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          slack.users.set(UNREAD, { unread: "user_not_found" });
          await runReplyJudgments({
            store: createPostgresM1JudgmentStore(db),
            judge: judge("speak"),
            logger,
            deadline: Number.POSITIVE_INFINITY,
          });
          const failed = () =>
            db
              .select({ id: slackInboundEvents.id })
              .from(slackInboundEvents)
              .where(eq(slackInboundEvents.status, "failed"));
          for (
            let look = 0;
            look < 3 * SLACK_INBOUND_MAX_ATTEMPTS &&
            (await failed()).length === 0;
            look += 1
          ) {
            await due();
            await drain(handle);
          }
          expect(await failed()).toHaveLength(1);
          const toUnread = () =>
            notices.filter(
              (notice) =>
                notice.slackUserId === UNREAD &&
                notice.notice.message === "authorUnconfirmed",
            );
          expect(toUnread()).toMatchObject([
            { threadTs: THREAD, threadIfRefused: true },
          ]);
          // Their next request in the thread fails the same way, untold.
          await deliver(
            fixture,
            message("100.000202", {
              thread_ts: THREAD,
              user: UNREAD,
              text: "and the sheet again",
            }),
          );
          for (let look = 0; look < 3 * SLACK_INBOUND_MAX_ATTEMPTS; look += 1) {
            await runReplyJudgments({
              store: createPostgresM1JudgmentStore(db),
              judge: judge("speak"),
              logger,
              deadline: Number.POSITIVE_INFINITY,
            });
            await due();
            await drain(handle);
          }
          expect(toUnread()).toHaveLength(1);
          // No turn carries theirs; the member's request behind goes on alone.
          const said = (await messagesOf(sessionId)).join("\n");
          expect(said).not.toContain("can you check the sheet");
          expect(said).not.toContain("and the sheet again");
          expect(said).toContain("now run the tests");
        } finally {
          slack.users.delete(UNREAD);
        }
      });

      test("a reply that would lead the turn, deleted after it was read, is no lost context: the first is looked at again and goes with the next request (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        for (const [ts, text] of [
          ["100.000200", "nice weather"],
          ["100.000201", "now run the tests"],
          ["100.000202", "and the docs"],
        ] as const) {
          await deliver(fixture, message(ts, { thread_ts: THREAD, text }));
          await due();
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
        }
        let n = 0;
        await runReplyJudgments({
          store: createPostgresM1JudgmentStore(db),
          judge: {
            judge: async (subject, options) => {
              const said = n++ === 0 ? judge("quiet") : judge("speak");
              return said.judge(subject, options);
            },
          },
          logger,
          deadline: Number.POSITIVE_INFINITY,
        });
        // Slack deletes the second, the turn's lead, once it was read.
        const racing = handler({
          followers: async (fence, limit) => {
            const rows = await createPostgresSlackInboundEventStore(
              db,
            ).followers(fence, limit);
            await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
              workspaceId: fixture.workspaceId,
              teamId: TEAM,
              channelId: CHANNEL,
              ts: "100.000201",
              at: new Date(),
            });
            return rows;
          },
        });
        await due();
        expect(await drain(racing.handle)).toMatchObject({ deferred: 1 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        for (let look = 0; look < 3; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          slackBatchMessage([
            { slackUserId: PERSON, text: "nice weather", role: "context" },
            { slackUserId: PERSON, text: "and the docs", role: "request" },
          ]),
        ]);
      });

      test("a reply behind the first that a turn took before its own row ended is not carried again: the first is its turn alone (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          message("100.000200", { thread_ts: THREAD, text: "first" }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", { thread_ts: THREAD, text: "second" }),
        );
        await due();
        await drain(handle);
        await judgeReplies("speak");
        // The second went into a turn, and its pass stopped before its row
        // ended.
        const [first] = await db
          .select({ id: turns.id })
          .from(turns)
          .where(eq(turns.sessionId, sessionId));
        // Its held row went to the buffer's limit first, its judgment kept.
        const [secondInput] = await db
          .select({ id: schema.conversationInputs.id })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.slackTs, "100.000201"));
        await db
          .update(schema.conversationJudgments)
          .set({ inputId: null })
          .where(
            eq(schema.conversationJudgments.inputId, secondInput?.id as never),
          );
        await db
          .update(schema.conversationInputs)
          .set({
            turnId: first?.id as never,
            bufferExpiresAt: null,
            body: null,
          })
          .where(eq(schema.conversationInputs.slackTs, "100.000201"));
        await due();
        expect(await drain(handle)).toMatchObject({ failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
      });

      test("a reply whose pass stalled past its lease, carried meanwhile by an earlier reply's turn, makes no second turn when the pass goes on (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        const B = "100.000201";
        await deliver(
          fixture,
          message(B, { thread_ts: THREAD, text: "second" }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await judgeReplies("speak");
        await due();
        const [claim] = await claimAll(30_000);
        if (claim === undefined) throw new Error("nothing claimed");
        let raced = false;
        const stalled = handler({
          renew: async (fence, leaseMs) => {
            const held = await createPostgresSlackInboundEventStore(db).renew(
              fence,
              leaseMs,
            );
            if (raced) return held;
            raced = true;
            // Past its renewal the pass stalls, its lease runs out, and an
            // earlier reply comes in late: its turn carries this one.
            await db
              .update(slackInboundEvents)
              .set({ leaseExpiresAt: sql`now() - interval '1 second'` })
              .where(eq(slackInboundEvents.id, claim.id));
            await deliver(
              fixture,
              message("100.000200", { thread_ts: THREAD, text: "first" }),
            );
            await db
              .update(slackInboundEvents)
              .set({
                eventTime: sql`${slackInboundEvents.eventTime} - interval '1 hour'`,
              })
              .where(
                sql`${slackInboundEvents.payload}->'event'->>'ts' = '100.000200'`,
              );
            expect(await drain(handle)).toMatchObject({ deferred: 1 });
            await judgeReplies("speak");
            await due();
            await drain(handle);
            return held;
          },
        });
        // The pass goes on: its turn is undone and it ends there, no wait
        // to come back to.
        await stalled.handle(claim);
        expect(raced).toBe(true);
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          slackBatchMessage([
            { slackUserId: PERSON, text: "first", role: "request" },
            { slackUserId: PERSON, text: "second", role: "request" },
          ]),
        ]);
      });

      test("a reply behind the first that says its channel is private now is not carried: it sends the binding to approval on its own (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        slack.channels.set(CHANNEL, { isPrivate: true });
        await deliver(
          fixture,
          message("100.000200", {
            thread_ts: THREAD,
            text: "first",
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", {
            thread_ts: THREAD,
            text: "second",
            channel_type: "group",
          }),
        );
        // Looked at again while it waits: what came behind is pulled.
        await due();
        await drain(handle);
        await judgeReplies("speak");
        await due();
        await drain(handle);
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
        const [row] = await db.select().from(surfaceBindings);
        expect(row?.status).toBe("pending_approval");
      });

      test("a reply pulled behind the first and deleted before the turn is left out: the turn is written again without it (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          message("100.000200", {
            thread_ts: THREAD,
            text: "first",
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", {
            thread_ts: THREAD,
            text: "second",
          }),
        );
        await due();
        await drain(handle);
        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: "100.000201",
          at: new Date(),
        });
        await judgeReplies("speak");
        for (let look = 0; look < 3; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
      });

      test("a reply deleted after the first read it behind is no spent try: the turn is undone and written again without it (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          message("100.000200", {
            thread_ts: THREAD,
            text: "first",
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", {
            thread_ts: THREAD,
            text: "second",
          }),
        );
        await due();
        await drain(handle);
        await judgeReplies("speak");
        // Slack deletes the second between its read and the turn's write.
        const racing = handler({
          followers: async (fence, limit) => {
            const rows = await createPostgresSlackInboundEventStore(
              db,
            ).followers(fence, limit);
            await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
              workspaceId: fixture.workspaceId,
              teamId: TEAM,
              channelId: CHANNEL,
              ts: "100.000201",
              at: new Date(),
            });
            return rows;
          },
        });
        const attemptsOf = async () =>
          (
            await db
              .select({ attempts: slackInboundEvents.attempts })
              .from(slackInboundEvents)
              .where(
                sql`${slackInboundEvents.payload}->'event'->>'ts' = '100.000200'`,
              )
          ).map((row) => row.attempts);
        const before = await attemptsOf();
        await due();
        expect(await drain(racing.handle)).toMatchObject({ deferred: 1 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        // Claimed once more, and that claim given back uncounted.
        expect(await attemptsOf()).toEqual(before);
        for (let look = 0; look < 3; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
      });

      test("a reply after the first was judged is the next turn, not this one (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          message("100.000200", {
            thread_ts: THREAD,
            text: "first",
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await judgeReplies("speak");
        // Written once the first was judged, before its event is looked at.
        await deliver(
          fixture,
          message("100.000201", {
            thread_ts: THREAD,
            text: "second",
          }),
        );
        await due();
        await drain(handle);
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
        await judgeReplies("speak");
        await due();
        await drain(handle);
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
          "second",
        ]);
      });

      test("kept quiet: the work never hears it, and its held text goes", async () => {
        const { fixture, handle, sessionId } = await workThread("running");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await judgeReplies("quiet");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await replyInput()).toEqual([]);
        expect(await judgments()).toEqual([
          expect.objectContaining({ decision: "quiet", inputId: null }),
        ]);
      });

      for (const said of ["failed", "budget_refused", "throws"] as const) {
        test(`M1 could not judge it (${said}): the work takes it anyway (PM Q2)`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await judgeReplies(said);
          // Ended, its record still holds the row out of M1's batches.
          const [held] = await replyInput();
          expect(held).toMatchObject({ held: true });
          expect(await judgments()).toEqual([
            expect.objectContaining({
              grade: "m1_to_task",
              outcome: said === "budget_refused" ? "not_called" : "failed",
              inputId: held?.id,
            }),
          ]);
          await due();
          expect(await drain(handle)).toMatchObject({ processed: 1 });
          expect(await messagesOf(sessionId)).toEqual([
            "summarize the thread",
            "and the next step",
          ]);
          expect((await replyInput())[0]).toMatchObject({ held: false });
        });
      }

      test("a judgment that waited past its time is given up: the work takes the reply", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // Not judged yet: the next look still waits.
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db.update(schema.conversationJudgments).set({
          createdAt: sql`now() - interval '31 seconds'`,
        });
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        // Its record ends failed and stays with the row the work took, so
        // M1's batches never take it and a judge that comes late writes
        // nothing.
        const [input] = await replyInput();
        expect(await judgments()).toEqual([
          expect.objectContaining({
            grade: "m1_to_task",
            outcome: "failed",
            decision: "quiet",
            inputId: input?.id,
          }),
        ]);
        expect((await judgeReplies("speak")).judged).toBe(0);
      });

      test("a quiet M1 gave past the wait does not keep the reply from the work", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        expect((await judgeReplies("quiet")).judged).toBe(1);
        // Judged 31 seconds after its hold.
        await db.update(schema.conversationJudgments).set({
          createdAt: sql`judged_at - interval '31 seconds'`,
        });
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
      });

      test("an edit while it waits: the work's turn takes the held text", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // As the edit's ingress changes a held row's text, Slack's entities
        // decoded there: taken as it is, not decoded again.
        await db
          .update(schema.conversationInputs)
          .set({ body: "and the step &lt; after", bodyEditedAt: new Date() })
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        expect((await judgeReplies("speak")).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the step &lt; after",
        ]);
      });

      test("an edit that mentions the agent while it waits: the work's turn takes it without the mention", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db
          .update(schema.conversationInputs)
          .set({
            body: `<@${BOT_USER}> and the step after`,
            bodyEditedAt: new Date(),
          })
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        expect((await judgeReplies("speak")).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the step after",
        ]);
      });

      test("an edit to a mention of a reply that wrote one out: the work's turn takes it without the mention", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        // Written out, not a mention: its held text looks the same as the edit's.
        await deliver(
          fixture,
          reply(`&lt;@${BOT_USER}&gt; and the step after`),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db
          .update(schema.conversationInputs)
          .set({
            body: `<@${BOT_USER}> and the step after`,
            bodyEditedAt: new Date(),
          })
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        expect((await judgeReplies("speak")).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the step after",
        ]);
      });

      test("a held text no edit marked: the work's turn takes the post's own text", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // As a row held before its text was decoded: no edit time, so not
        // an edit.
        await db
          .update(schema.conversationInputs)
          .set({ body: "and the next step &amp; on" })
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        expect((await judgeReplies("speak")).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
      });

      for (const admission of ["closing", "closed"] as const) {
        test(`work ${admission} while its reply waited (94S-2506): M1's speak answers it with one unasked turn, and the work takes nothing`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await db
            .update(sessions)
            .set({ admissionState: admission })
            .where(eq(sessions.id, sessionId));
          const { speaker, outcomes } = issuing();
          expect((await judgeReplies("speak", speaker)).judged).toBe(1);
          expect(outcomes).toEqual(["issued"]);
          await due();
          expect(await drain(handle)).toMatchObject({
            processed: 1,
            deferred: 0,
          });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          const turns = await unaskedTurns();
          expect(turns).toHaveLength(1);
          expect(await judgments()).toEqual([
            expect.objectContaining({
              grade: "m1_to_task",
              decision: "speak",
              turnId: turns[0]?.id,
            }),
          ]);
        });
      }

      for (const said of ["failed", "budget_refused", "throws"] as const) {
        test(`work closed while its reply waited, M1 could not judge it (${said}): no turn of any kind`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await db
            .update(sessions)
            .set({ admissionState: "closed" })
            .where(eq(sessions.id, sessionId));
          const { speaker, outcomes } = issuing();
          await judgeReplies(said, speaker);
          expect(outcomes).toEqual([]);
          await due();
          expect(await drain(handle)).toMatchObject({ processed: 1 });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await unaskedTurns()).toEqual([]);
        });
      }

      test("work closed when M1 spoke and open again before the reply is looked at: the unasked turn is its one answer, the work takes nothing", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db
          .update(sessions)
          .set({ admissionState: "closing" })
          .where(eq(sessions.id, sessionId));
        const { speaker, outcomes } = issuing();
        await judgeReplies("speak", speaker);
        expect(outcomes).toEqual(["issued"]);
        // A close that failed back to open work.
        await db
          .update(sessions)
          .set({ admissionState: "active" })
          .where(eq(sessions.id, sessionId));
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await unaskedTurns()).toHaveLength(1);
        // Answered, the post is no reply left unanswered, though another
        // hold of it spoke with no turn and the turn is an `m1` judgment's.
        await db.execute(sql`
          INSERT INTO conversation_judgments SELECT (jsonb_populate_record(
            NULL::conversation_judgments, to_jsonb(j) || jsonb_build_object(
              'id', gen_random_uuid()::text, 'input_id', NULL,
              'turn_id', NULL))).*
          FROM conversation_judgments j WHERE j.grade = 'm1_to_task'`);
        await db.execute(sql`
          UPDATE conversation_judgments SET grade = 'm1', work_session_id = NULL
          WHERE turn_id IS NOT NULL`);
        await db.execute(sql`
          UPDATE conversation_judgments
          SET judged_at = judged_at - interval '11 minutes'`);
        const metrics = await schema.readPlatformMetrics(db, {
          budget: null,
          buckets: [],
          storageLimitBytes: null,
        });
        expect(metrics.heldRepliesUnanswered).toBe(0);
      });

      test("a reply an unasked turn answered while the work closed, behind one the work takes once open again, is not carried: the first is the work's alone (94S-2536)", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply("first"));
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message("100.000201", { thread_ts: THREAD, text: "second" }),
        );
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db
          .update(sessions)
          .set({ admissionState: "closing" })
          .where(eq(sessions.id, sessionId));
        // The first could not be judged; the second spoke, its work closing.
        const { speaker, outcomes } = issuing();
        let n = 0;
        await runReplyJudgments({
          store: createPostgresM1JudgmentStore(db),
          judge: {
            judge: async (subject, options) =>
              (n++ === 0 ? judge("failed") : judge("speak")).judge(
                subject,
                options,
              ),
          },
          speaker,
          logger,
          deadline: Number.POSITIVE_INFINITY,
        });
        expect(outcomes).toEqual(["issued"]);
        // A close that failed back to open work.
        await db
          .update(sessions)
          .set({ admissionState: "active" })
          .where(eq(sessions.id, sessionId));
        for (let look = 0; look < 3; look += 1) {
          await due();
          await drain(handle);
        }
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "first",
        ]);
        expect(await unaskedTurns()).toHaveLength(1);
        expect(await inboxStatuses()).not.toContain("failed");
      });

      test("work open when M1 spoke: no unasked turn is offered, and the work takes the reply", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const { speaker, outcomes } = issuing();
        await judgeReplies("speak", speaker);
        expect(outcomes).toEqual([]);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(await unaskedTurns()).toEqual([]);
      });

      const kindOf = async () =>
        (
          await db
            .select({ kind: schema.conversationJudgments.taskReplyKind })
            .from(schema.conversationJudgments)
        ).map((row) => row.kind);

      test("By The Way: work open, a reply that only asks: one unasked turn answers it, and the work never hears it", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply("where is the task now?"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const { speaker, outcomes } = issuing();
        expect((await judgeReplies("btw", speaker)).judged).toBe(1);
        expect(outcomes).toEqual(["issued"]);
        expect(await kindOf()).toEqual(["btw"]);
        // Its turn made, not ended: the reply waits on it.
        await due();
        expect(await drain(handle)).toMatchObject({
          deferred: 1,
          processed: 0,
        });
        await answerUnasked("replied");
        await due();
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
          failed: 0,
        });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        const turns = await unaskedTurns();
        expect(turns).toHaveLength(1);
        expect(await judgments()).toEqual([
          expect.objectContaining({
            grade: "m1_to_task",
            decision: "speak",
            turnId: turns[0]?.id,
          }),
        ]);
      });

      test("work open, a reply that tells the work something: no unasked turn, and the work takes it", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply("also fix the README"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const { speaker, outcomes } = issuing();
        await judgeReplies("tell", speaker);
        expect(outcomes).toEqual([]);
        expect(await kindOf()).toEqual(["tell"]);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "also fix the README",
        ]);
        expect(await unaskedTurns()).toEqual([]);
      });

      test("By The Way: work open, a reply that only asks, no turn made of it (not_started): the work takes it", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply("where is the task now?"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const answers = schema.createPostgresJudgmentAnswers(db);
        await judgeReplies("btw", {
          speak: (spoken) =>
            answers.notStarted(spoken.judgmentId, "not_started"),
        });
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
        expect(await unaskedTurns()).toEqual([]);
      });

      test("By The Way: work open, a reply that only asks whose turn is not made within the wait: it waits for it, then the work takes it", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply("where is the task now?"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // Its speaker never got to it.
        await judgeReplies("btw");
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        await db.execute(sql`
          UPDATE conversation_judgments
          SET judged_at = judged_at - interval '31 seconds'`);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
      });

      test("By The Way: work open, a mention that only asks: one unasked turn answers it, and the work never hears it", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(
          fixture,
          mention(REPLY, {
            thread_ts: THREAD,
            text: `<@${BOT_USER}> where is the task now?`,
          }),
        );
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        expect(await judgments()).toEqual([
          expect.objectContaining({ grade: "m1_to_task", outcome: null }),
        ]);
        const { speaker, outcomes } = issuing();
        await judgeReplies("btw", speaker);
        expect(outcomes).toEqual(["issued"]);
        await answerUnasked("replied");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await unaskedTurns()).toHaveLength(1);
      });

      /** A work thread's By The Way post, its unasked turn made: the reply's or the mention's. */
      const btwTurnMade = async (mentioned: boolean) => {
        const thread = await workThread("queued");
        await deliver(
          thread.fixture,
          mentioned
            ? mention(REPLY, {
                thread_ts: THREAD,
                text: `<@${BOT_USER}> where is the task now?`,
              })
            : reply("where is the task now?"),
        );
        expect(await drain(thread.handle)).toMatchObject({ deferred: 1 });
        const { speaker, outcomes } = issuing();
        await judgeReplies("btw", speaker);
        expect(outcomes).toEqual(["issued"]);
        return thread;
      };

      for (const mentioned of [true, false]) {
        test(`By The Way: work open, a ${mentioned ? "mention" : "reply"} that only asks makes a turn told of the work as its writer may see it`, async () => {
          await btwTurnMade(mentioned);
          const [made] = await unaskedTurns();
          if (made === undefined) throw new Error("no unasked turn was made");
          const store = createPostgresConversationReadToolStore(db);
          const turn = await store.toolTurn(made.id);
          if (turn === null) throw new Error("no turn");
          expect(await store.threadHoldsTask(turn)).toBe(true);
          expect((await store.askersOf(turn)).kind).toBe("members");
          await db.delete(schema.linkedAccounts);
          expect(await store.askersOf(turn)).toEqual({ kind: "others" });
        });
      }

      test("By The Way: work open, a reply that only asks whose turn a runtime took and then failed: it waits the turn out past the wait, then the work takes it", async () => {
        const { handle, sessionId } = await btwTurnMade(false);
        const turnId = await queueUnaskedTurn();
        expect((await leaseTurn())?.turn_id).toBe(turnId);
        // Taken in time: past the wait, the reply still waits for its end.
        await pastTheWait();
        await due();
        expect(await drain(handle)).toMatchObject({
          deferred: 1,
          processed: 0,
        });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        await endUnaskedUndecided(turnId);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
      });

      test("By The Way: work open, a reply that only asks whose turn no runtime took within the wait: the work takes it, and no runtime takes that turn after", async () => {
        const { handle, sessionId } = await btwTurnMade(false);
        const turnId = await queueUnaskedTurn();
        // Within the wait it waits for a runtime.
        await due();
        expect(await drain(handle)).toMatchObject({
          deferred: 1,
          processed: 0,
        });
        await pastTheWait();
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
        // A runtime there late gets nothing: one post, one answer.
        expect(await leaseTurn()).toBeNull();
        expect(await turnQueue().outcome(turnId, new Date())).toEqual({
          outcome: "failed",
          reason: "stale",
        });
      });

      test("By The Way: work open, a reply that only asks whose turn is written but not queued yet past the wait: it waits, as a runtime may still take that turn", async () => {
        const { handle, sessionId } = await btwTurnMade(false);
        await pastTheWait();
        await due();
        expect(await drain(handle)).toMatchObject({
          deferred: 1,
          processed: 0,
        });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      });

      test("By The Way: work open, a mention that only asks whose turn chose not to reply (no_reply): the work takes it", async () => {
        const { handle, sessionId } = await btwTurnMade(true);
        await answerUnasked("no_reply");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
      });

      test("By The Way: work open, a reply that only asks whose turn chose not to reply (no_reply): the work never hears it", async () => {
        const { handle, sessionId } = await btwTurnMade(false);
        await answerUnasked("no_reply");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      });

      test("By The Way: work open, a mention that only asks whose turn ended with no decision (no_decision): the work takes it", async () => {
        const { handle, sessionId } = await btwTurnMade(true);
        const [made] = await unaskedTurns();
        if (made === undefined) throw new Error("no unasked turn was made");
        await endUnaskedUndecided(made.id);
        expect(
          await db
            .select({ answer: schema.conversationJudgments.answer })
            .from(schema.conversationJudgments),
        ).toEqual([{ answer: "no_decision" }]);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
      });

      test("By The Way: work open, a reply that only asks whose turn the budget refused (budget_refused): the work takes it", async () => {
        const { handle, sessionId } = await btwTurnMade(false);
        await answerUnasked("budget_refused");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
      });

      const STOP = "100.000400";
      const stopWord = (ts = STOP) =>
        message(ts, { thread_ts: THREAD, text: "stop" });
      const t = slackInboundEvents;
      /**
       * The reply looked at again with its turn made: it waits for the turn's
       * end. Put an hour off, its mark with it, so no look of the test's
       * comes due before the stop word.
       */
      const waitsForAnswer = async (
        handle: ReturnType<typeof handler>["handle"],
      ) => {
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const marked = await db
          .update(t)
          .set({
            nextAttemptAt: sql`${t.nextAttemptAt} + interval '1 hour'`,
            answerWaitUntil: sql`${t.answerWaitUntil} + interval '1 hour'`,
          })
          .where(
            and(
              eq(t.status, "received"),
              sql`${t.answerWaitUntil} = ${t.nextAttemptAt}`,
            ),
          )
          .returning({ id: t.id });
        expect(marked).toHaveLength(1);
      };
      const turnStates = (sessionId: string) =>
        db
          .select({
            sequence: turns.sequence,
            status: turns.status,
            terminalReason: turns.terminalReason,
          })
          .from(turns)
          .where(eq(turns.sessionId, sessionId))
          .orderBy(asc(turns.sequence));
      const replyRow = async () =>
        (
          await db
            .select({ status: t.status })
            .from(t)
            .where(sql`${t.payload} -> 'event' ->> 'ts' = ${REPLY}`)
        ).map((row) => row.status);
      const threadLines = () =>
        db
          .select({
            dedupeKey: schema.slackOutbox.dedupeKey,
            text: sql<string>`${schema.slackOutbox.body} ->> 'text'`,
          })
          .from(schema.slackOutbox)
          .where(eq(schema.slackOutbox.kind, "failure_notice"));
      const admissionOf = async (sessionId: string) =>
        (
          await db
            .select({ admission: sessions.admissionState })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
        )[0]?.admission;
      const CANCELLED_FIRST = [
        { sequence: 1, status: "cancelled", terminalReason: "stop_requested" },
      ];

      test("By The Way: a stop word written while a reply waits for its unasked turn's end is taken at once, not behind the reply", async () => {
        const { fixture, handle, threadNotices, sessionId } =
          await btwTurnMade(false);
        await waitsForAnswer(handle);
        await deliver(fixture, stopWord(), { stopWord: true });
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
          failed: 0,
        });
        expect(await turnStates(sessionId)).toEqual(CANCELLED_FIRST);
        expect(threadNotices).toMatchObject([
          { notice: { message: "sessionStoppedQueued", count: 1 } },
        ]);
        expect(await admissionOf(sessionId)).toBe("active");
        // The reply still waits for its turn.
        expect(await replyRow()).toEqual(["received"]);
      });

      test("By The Way: a stop word written while a reply waits for M1's judgment waits behind it, as before", async () => {
        const { fixture, handle, threadNotices, sessionId } =
          await workThread("queued");
        await deliver(fixture, reply("where is the task now?"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db
          .update(t)
          .set({
            nextAttemptAt: sql`${t.nextAttemptAt} + interval '1 hour'`,
            answerWaitUntil: sql`${t.answerWaitUntil} + interval '1 hour'`,
          })
          .where(eq(t.status, "received"));
        await deliver(fixture, stopWord(), { stopWord: true });
        expect(await drain(handle)).toMatchObject({
          processed: 0,
          deferred: 0,
        });
        expect(await turnStates(sessionId)).toEqual([
          { sequence: 1, status: "queued", terminalReason: null },
        ]);
        expect(threadNotices).toEqual([]);
      });

      test("By The Way: a stop word an older image recorded (no stop word mark) waits behind a reply waiting for its turn's end, as before", async () => {
        const { fixture, handle, threadNotices, sessionId } =
          await btwTurnMade(false);
        await waitsForAnswer(handle);
        await deliver(fixture, stopWord());
        expect(await drain(handle)).toMatchObject({
          processed: 0,
          deferred: 0,
        });
        expect(await turnStates(sessionId)).toEqual([
          { sequence: 1, status: "queued", terminalReason: null },
        ]);
        expect(threadNotices).toEqual([]);
      });

      test("By The Way: a reply written before a stop word the stop went ahead of, whose turn did not answer it, is cancelled as the stop's queued input: no turn, its held row gone, one line, the session active", async () => {
        const { fixture, handle, sessionId } = await btwTurnMade(false);
        await waitsForAnswer(handle);
        await deliver(fixture, stopWord(), { stopWord: true });
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        await answerUnasked("budget_refused");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await turnStates(sessionId)).toEqual(CANCELLED_FIRST);
        expect(await replyInput()).toEqual([]);
        expect(await threadLines()).toEqual([
          {
            dedupeKey: expect.stringMatching(/:stop:100\.000400:100\.000200$/),
            text: "Stopped the task as you asked. 1 waiting messages were not processed either. Mention me again to carry on.",
          },
        ]);
        expect(await admissionOf(sessionId)).toBe("active");
      });

      test("By The Way: a reply cancelled by a later stop that two passes handle has its held row let go and its line said once", async () => {
        const { fixture, handle, sessionId } = await btwTurnMade(false);
        await waitsForAnswer(handle);
        await deliver(fixture, stopWord(), { stopWord: true });
        await drain(handle);
        await answerUnasked("budget_refused");
        await due();
        // The first pass's lease runs out before it completes; a second
        // pass takes the row and completes it, then the first one's
        // completion comes.
        const store = createPostgresSlackInboundEventStore(db);
        let late: (() => Promise<boolean>) | undefined;
        const slow: SurfaceInboundEventStore = {
          ...store,
          async complete(fence, input) {
            if (late !== undefined) return store.complete(fence, input);
            late = () => store.complete(fence, input);
            await db
              .update(t)
              .set({ leaseExpiresAt: sql`now()` })
              .where(eq(t.id, fence.id));
            return false;
          },
        };
        expect(await drain(handle, slow)).toMatchObject({
          claimed: 2,
          lost: 1,
          processed: 1,
        });
        expect(await late?.()).toBe(false);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await replyInput()).toEqual([]);
        expect(await threadLines()).toHaveLength(1);
        // Ended, its payload cleared with it.
        expect(await replyRow()).toEqual([]);
        expect(await inboxStatuses()).not.toContain("received");
      });

      test("By The Way: a reply written after the stop word, with no mention, neither carries the work on nor is judged: the thread is told that a mention does", async () => {
        const { fixture, handle, threadNotices, sessionId } =
          await workThread("queued");
        await deliver(fixture, stopWord("100.000150"), { stopWord: true });
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(threadNotices).toHaveLength(1);
        await deliver(fixture, reply("where is the task now?"));
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await turnStates(sessionId)).toEqual(CANCELLED_FIRST);
        expect(await replyInput()).toEqual([]);
        expect(threadNotices.slice(1)).toMatchObject([
          { notice: { message: "workStopped" } },
        ]);
      });

      test("By The Way: work open, a reply that only asks whose turn found it deleted (source_deleted): it goes on to the work, which takes no deleted post", async () => {
        const { fixture, handle, sessionId } = await btwTurnMade(false);
        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: REPLY,
          at: new Date(),
        });
        await answerUnasked("source_deleted");
        await due();
        expect(await drain(handle)).toMatchObject({ failed: 0 });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await inboxStatuses()).not.toContain("received");
      });

      test("By The Way: work open, a reply that tells the work going with it while the reply behind it waits for its turn: the work takes the first alone, and the turn answers the other", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        const BEHIND = "100.000250";
        await deliver(fixture, reply("also fix the README"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(
          fixture,
          message(BEHIND, {
            thread_ts: THREAD,
            text: "where is the task now?",
          }),
        );
        await due();
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const { speaker, outcomes } = issuing();
        await runReplyJudgments({
          store: createPostgresM1JudgmentStore(db),
          judge: {
            judge: (subject, ...rest) =>
              judge(subject.posts[0]?.ts === BEHIND ? "btw" : "tell").judge(
                subject,
                ...rest,
              ),
          },
          speaker,
          logger,
          deadline: Number.POSITIVE_INFINITY,
        });
        expect(outcomes).toEqual(["issued"]);
        expect((await kindOf()).sort()).toEqual(["btw", "tell"]);
        await due();
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 1,
          failed: 0,
        });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "also fix the README",
        ]);
        await answerUnasked("replied");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1, failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "also fix the README",
        ]);
        expect(await unaskedTurns()).toHaveLength(1);
      });

      test("By The Way: work open, a reply that only asks, the work taking it past the wait before its turn is written: that late turn is not made", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply("where is the task now?"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // Its speaker gets to it only after the work took the reply.
        const late: M1Spoken[] = [];
        await judgeReplies("btw", {
          speak: async (spoken) => {
            late.push(spoken);
          },
        });
        await pastTheWait();
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "where is the task now?",
        ]);
        const { speaker, outcomes } = issuing();
        for (const spoken of late) await speaker.speak(spoken);
        expect(outcomes).toEqual(["duplicate"]);
        expect(await unaskedTurns()).toEqual([]);
      });

      for (const said of ["tell", "speak", "quiet", "failed"] as const) {
        test(`work open, a mention M1 judged ${said}: no unasked turn, and the work takes it`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(
            fixture,
            mention(REPLY, {
              thread_ts: THREAD,
              text: `<@${BOT_USER}> also fix the README`,
            }),
          );
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          const { speaker, outcomes } = issuing();
          await judgeReplies(said, speaker);
          expect(outcomes).toEqual([]);
          await due();
          expect(await drain(handle)).toMatchObject({ processed: 1 });
          expect(await messagesOf(sessionId)).toEqual([
            "summarize the thread",
            "also fix the README",
          ]);
          expect(await unaskedTurns()).toEqual([]);
        });
      }

      test("work closed, a mention is not judged: it is the conversation's turn as before", async () => {
        const { fixture, handle } = await workThread("queued", "closed");
        await deliver(
          fixture,
          mention(REPLY, {
            thread_ts: THREAD,
            text: `<@${BOT_USER}> where is the task now?`,
          }),
        );
        await drain(handle);
        expect(await judgments()).toEqual([]);
      });

      test("work closing when M1 spoke, its close failing back before the unasked turn: the reply waits the drain out, then the work takes it", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // Held for this work, by its session.
        expect(
          await db
            .select({
              workSessionId: schema.conversationJudgments.workSessionId,
            })
            .from(schema.conversationJudgments),
        ).toEqual([{ workSessionId: sessionId }]);
        await db
          .update(sessions)
          .set({ admissionState: "closing" })
          .where(eq(sessions.id, sessionId));
        const { speaker: issue, outcomes } = issuing();
        const drained: unknown[] = [];
        const speaker: M1Speaker = {
          async speak(spoken) {
            // The inbox looks while the work drains: it does not let go.
            await due();
            drained.push(await drain(handle));
            await db
              .update(sessions)
              .set({ admissionState: "active" })
              .where(eq(sessions.id, sessionId));
            await issue.speak(spoken);
          },
        };
        await judgeReplies("speak", speaker);
        expect(drained).toEqual([
          expect.objectContaining({ processed: 0, deferred: 1 }),
        ]);
        expect(outcomes).toHaveLength(1);
        expect(outcomes).not.toContain("issued");
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(await unaskedTurns()).toEqual([]);
      });

      for (const [name, after] of [
        [
          "its held row gone from the buffer since",
          async () => {
            await db
              .delete(schema.conversationInputs)
              .where(eq(schema.conversationInputs.slackTs, REPLY));
          },
        ],
        [
          "the rollout lowered to shadow since",
          async (agentId: string) => {
            await db
              .update(schema.agents)
              .set({ conversationRollout: "shadow" })
              .where(eq(schema.agents.id, agentId));
          },
        ],
      ] as const) {
        test(`a reply an unasked turn answered, its work open again and ${name}: the work takes nothing`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await db
            .update(sessions)
            .set({ admissionState: "closing" })
            .where(eq(sessions.id, sessionId));
          const { speaker, outcomes } = issuing();
          await judgeReplies("speak", speaker);
          expect(outcomes).toEqual(["issued"]);
          await db
            .update(sessions)
            .set({ admissionState: "active" })
            .where(eq(sessions.id, sessionId));
          await after(fixture.agentId);
          await due();
          expect(await drain(handle)).toMatchObject({
            processed: 1,
            deferred: 0,
            failed: 0,
          });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await unaskedTurns()).toHaveLength(1);
        });
      }

      test("a reply its judgment sent to the work, refused as the work began closing after it was looked at: it waits unsaid, and the work takes it once the close fails back", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        // Open work: M1's speak sends it to the work.
        await judgeReplies("speak");
        // The close begins right after the receive path read the work open.
        const real = db;
        let began = false;
        const racing = new Proxy(real, {
          get(target, property, receiver) {
            if (property === "execute") {
              return async (query: SQL) => {
                const result = await target.execute(query);
                const text = (
                  target as unknown as {
                    dialect: { sqlToQuery(q: SQL): { sql: string } };
                  }
                ).dialect.sqlToQuery(query).sql;
                if (!began && text.includes("AS receipt_id")) {
                  began = true;
                  await target
                    .update(sessions)
                    .set({ admissionState: "closing" })
                    .where(eq(sessions.id, sessionId));
                }
                return result;
              };
            }
            const value = Reflect.get(target, property, receiver);
            return typeof value === "function" ? value.bind(target) : value;
          },
        });
        useConnection(racing);
        const raced = handler();
        useConnection(real);
        await due();
        expect(await drain(raced.handle)).toMatchObject({
          processed: 0,
          deferred: 1,
        });
        expect(began).toBe(true);
        expect(raced.threadNotices).toEqual([]);
        expect(raced.notices).toEqual([]);
        // The close failed back to open work.
        await db
          .update(sessions)
          .set({ admissionState: "active" })
          .where(eq(sessions.id, sessionId));
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(await unaskedTurns()).toEqual([]);
      });

      /** Another open session, a copy of `sessionId`'s row. */
      const otherWork = async (sessionId: string) => {
        const other = randomUUID();
        await db.execute(sql`
          INSERT INTO sessions SELECT (jsonb_populate_record(NULL::sessions,
            to_jsonb(s) || jsonb_build_object('id', ${other}::text))).*
          FROM sessions s WHERE s.id = ${sessionId}::uuid`);
        return other;
      };

      for (const [name, heldFor] of [
        [
          "held for it by its session",
          async (sessionId: string) => {
            await db
              .update(schema.conversationJudgments)
              .set({ workSessionId: await otherWork(sessionId) })
              .where(eq(schema.conversationJudgments.grade, "m1_to_task"));
          },
        ],
        [
          "a record from before that kept none, its thread's link then another's",
          async (sessionId: string) => {
            await db
              .update(schema.conversationJudgments)
              .set({ workSessionId: null })
              .where(eq(schema.conversationJudgments.grade, "m1_to_task"));
            const other = await otherWork(sessionId);
            // The thread's link as of the hold was the other work's; this
            // work's was made after it.
            await db.execute(sql`
              INSERT INTO session_links SELECT (jsonb_populate_record(
                NULL::session_links, to_jsonb(l) || jsonb_build_object(
                  'id', gen_random_uuid()::text, 'session_id', ${other}::text,
                  'created_at', (now() - interval '1 hour')::text,
                  'closed_at', now()::text, 'closed_reason', 'completed'))).*
              FROM session_links l WHERE l.session_id = ${sessionId}::uuid`);
            await db.execute(sql`
              UPDATE session_links SET created_at = now() + interval '1 minute'
              WHERE session_id = ${sessionId}::uuid`);
          },
        ],
      ] as const) {
        test(`a reply held for open work other than its thread's now (${name}): neither takes it`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await heldFor(sessionId);
          await judgeReplies("failed");
          await due();
          expect(await drain(handle)).toMatchObject({ processed: 1 });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await unaskedTurns()).toEqual([]);
        });
      }

      test.each([
        ["given back to be judged again", true],
        [
          "its text gone: left unanswered, said in the log and the metric",
          false,
        ],
      ])(
        "a reply M1 spoke to whose unasked turn was not made, its work closed again: %s",
        async (_, held) => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          await db
            .update(sessions)
            .set({ admissionState: "closing" })
            .where(eq(sessions.id, sessionId));
          const { speaker: issue, outcomes } = issuing();
          const speaker: M1Speaker = {
            async speak(spoken) {
              // Open again as the turn is written: none is made.
              await db
                .update(sessions)
                .set({ admissionState: "active" })
                .where(eq(sessions.id, sessionId));
              await issue.speak(spoken);
              await db
                .update(sessions)
                .set({ admissionState: "closed" })
                .where(eq(sessions.id, sessionId));
            },
          };
          await judgeReplies("speak", speaker);
          expect(outcomes).not.toContain("issued");
          const warned: unknown[] = [];
          const watched = handler(
            undefined,
            new Proxy(logger, {
              get(target, property, receiver) {
                if (property !== "warn") {
                  const value = Reflect.get(target, property, receiver);
                  return typeof value === "function"
                    ? value.bind(target)
                    : value;
                }
                return (message: string, fields?: Record<string, unknown>) => {
                  if (
                    message === "Slack reply M1 spoke to is left unanswered"
                  ) {
                    warned.push(fields);
                  }
                };
              },
            }),
          );
          // As its writer records it: no turn came of the speak.
          await db
            .update(schema.conversationJudgments)
            .set({ answer: "not_started" })
            .where(eq(schema.conversationJudgments.grade, "m1_to_task"));
          if (!held) {
            await db
              .delete(schema.conversationInputs)
              .where(eq(schema.conversationInputs.slackTs, REPLY));
          }
          await due();
          expect(await drain(watched.handle)).toMatchObject({ processed: 1 });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await unaskedTurns()).toEqual([]);
          const [left] = await db
            .select({
              answer: schema.conversationJudgments.answer,
              dueAt: schema.conversationJudgments.answerDueAt,
            })
            .from(schema.conversationJudgments)
            .where(eq(schema.conversationJudgments.grade, "m1_to_task"));
          if (held) {
            expect(warned).toEqual([]);
            // Due, with its text still held: `resumeAnswers` takes it from here.
            expect(left).toEqual({ answer: null, dueAt: expect.any(Date) });
            expect(await replyInput()).toHaveLength(1);
            return;
          }
          expect(left).toEqual({ answer: "not_started", dueAt: null });
          expect(warned).toEqual([
            expect.objectContaining({
              session_id: sessionId,
              reason_code: "work_closed_after_speak",
            }),
          ]);
          await db.execute(sql`
          UPDATE conversation_judgments
          SET judged_at = judged_at - interval '11 minutes'`);
          const metrics = await schema.readPlatformMetrics(db, {
            budget: null,
            buckets: [],
            storageLimitBytes: null,
          });
          expect(metrics.heldRepliesUnanswered).toBe(1);
          // Held twice, the post is one reply left unanswered.
          await db.execute(sql`
          INSERT INTO conversation_judgments SELECT (jsonb_populate_record(
            NULL::conversation_judgments, to_jsonb(j) || jsonb_build_object(
              'id', gen_random_uuid()::text, 'input_id', NULL))).*
          FROM conversation_judgments j WHERE j.grade = 'm1_to_task'`);
          const twice = await schema.readPlatformMetrics(db, {
            budget: null,
            buckets: [],
            storageLimitBytes: null,
          });
          expect(twice.heldRepliesUnanswered).toBe(1);
        },
      );

      test("work closed while its reply waited: the reply keeps its grade and is judged once", async () => {
        const { fixture, handle, sessionId } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await db
          .update(sessions)
          .set({ admissionState: "closed" })
          .where(eq(sessions.id, sessionId));
        expect((await judgeReplies("quiet")).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        // No closed (m1) hold beside it: its quiet stands.
        expect(await judgments()).toEqual([
          expect.objectContaining({
            grade: "m1_to_task",
            outcome: "judged",
            decision: "quiet",
          }),
        ]);
        expect(await replyInput()).toEqual([]);
        expect(await unaskedTurns()).toEqual([]);
      });

      test("a reply evicted while it waits is sent to the work once: a look again, its turn failed, holds nothing", async () => {
        const { fixture, handle } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        const [held] = await db
          .select({ topicId: schema.conversationInputs.topicId })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        if (held === undefined) throw new Error("not held");
        // Its row goes before the judge looks at it.
        await db
          .delete(schema.conversationInputs)
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        await due();
        const [claimed] = await createPostgresSlackInboundEventStore(db).claim({
          limit: 10,
          leaseMs: 30_000,
          maxAttempts: 5,
        });
        if (claimed === undefined) throw new Error("nothing claimed");
        const look = () =>
          schema.createPostgresBoundReplyStore(db).taskReply({
            kind: "channel",
            workspaceId: fixture.workspaceId,
            agentId: fixture.agentId,
            teamId: TEAM,
            channelId: CHANNEL,
            fence: { id: claimed.id, claimToken: claimed.claimToken },
            topicId: conversationTopicIdSchema.parse(held.topicId),
            ts: REPLY,
            body: "and the next step",
            slackUserId: PERSON,
            rule: { decision: "reply", reason: "default_reply" },
            waitMs: 30_000,
            sessionId: randomUUID(),
            stopKeyPrefix: `slack-stop:${TEAM}:${CHANNEL}:`,
          });
        expect(await look()).toBe("session");
        // As a retry after the work's append failed looks again.
        expect(await look()).toBe("session");
        expect(await judgments()).toEqual([
          expect.objectContaining({ grade: "m1_to_task", outcome: "failed" }),
        ]);
        expect(await replyInput()).toEqual([]);
      });

      test("a rollout lowered while a claim looks at its reply: a quiet under on does not stand, the work takes it", async () => {
        const { fixture, handle } = await workThread("queued");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        expect((await judgeReplies("quiet")).judged).toBe(1);
        await due();
        // Claimed, its rollout read as on; the switch goes down before its
        // hold is looked at.
        const [claimed] = await createPostgresSlackInboundEventStore(db).claim({
          limit: 10,
          leaseMs: 30_000,
          maxAttempts: 5,
        });
        if (claimed === undefined) throw new Error("nothing claimed");
        await rollout(fixture, "shadow");
        const [held] = await db
          .select({ topicId: schema.conversationInputs.topicId })
          .from(schema.conversationInputs)
          .where(eq(schema.conversationInputs.slackTs, REPLY));
        if (held === undefined) throw new Error("not held");
        expect(
          await schema.createPostgresBoundReplyStore(db).taskReply({
            kind: "channel",
            workspaceId: fixture.workspaceId,
            agentId: fixture.agentId,
            teamId: TEAM,
            channelId: CHANNEL,
            fence: { id: claimed.id, claimToken: claimed.claimToken },
            topicId: conversationTopicIdSchema.parse(held.topicId),
            ts: REPLY,
            body: "and the next step",
            slackUserId: PERSON,
            rule: { decision: "reply", reason: "default_reply" },
            waitMs: 30_000,
            sessionId: randomUUID(),
            stopKeyPrefix: `slack-stop:${TEAM}:${CHANNEL}:`,
          }),
        ).toBe("session");
        expect(await replyInput()).toEqual([
          expect.objectContaining({ held: true }),
        ]);
      });

      test("idle work, admission active, is open (decision 35): the reply waits for M1, and its speak goes to the work", async () => {
        const { fixture, handle, sessionId } = await workThread("idle");
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        expect(await judgments()).toEqual([
          expect.objectContaining({ grade: "m1_to_task", outcome: null }),
        ]);
        const { speaker, outcomes } = issuing();
        expect((await judgeReplies("speak", speaker)).judged).toBe(1);
        await due();
        expect(await drain(handle)).toMatchObject({
          deferred: 0,
          processed: 1,
        });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(outcomes).toEqual([]);
        expect(await unaskedTurns()).toEqual([]);
      });

      test("a stop word is no reply to judge: nothing waits for M1", async () => {
        const { fixture, handle } = await workThread("running");
        await deliver(fixture, reply("stop"));
        expect(await drain(handle)).toMatchObject({
          deferred: 0,
          processed: 1,
        });
        expect(await judgments()).toEqual([]);
      });

      test("a wait that cannot be read defers the reply, judging and delivering nothing, and names the setting", async () => {
        const { fixture, sessionId } = await workThread("running");
        const warned: unknown[] = [];
        const blocked = handler(
          undefined,
          new Proxy(logger, {
            get(target, property, receiver) {
              if (property !== "warn") {
                const value = Reflect.get(target, property, receiver);
                return typeof value === "function" ? value.bind(target) : value;
              }
              return (message: string, fields?: Record<string, unknown>) => {
                if (
                  message ===
                  "Slack reply of work going on deferred: its wait setting cannot be read"
                ) {
                  warned.push(fields);
                }
              };
            },
          }),
          undefined,
          LIMITS,
          null,
        );
        await deliver(fixture, reply());
        expect(await drain(blocked.handle)).toMatchObject({
          deferred: 1,
          processed: 0,
        });
        expect(warned).toEqual([
          expect.objectContaining({ setting: "slack_task_reply_wait_sec" }),
        ]);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await judgments()).toEqual([]);
      });

      test("a wait of none (slack_task_reply_wait_sec 0): nothing is judged, the work takes the reply", async () => {
        const { fixture, sessionId } = await workThread("running");
        const unwaiting = handler(undefined, logger, undefined, LIMITS, 0);
        await deliver(fixture, reply());
        expect(await drain(unwaiting.handle)).toMatchObject({
          deferred: 0,
          processed: 1,
        });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(await judgments()).toEqual([]);
      });

      for (const to of ["shadow", "off"] as const) {
        test(`rollout ${to}: nothing waits, the work takes the reply as before`, async () => {
          const { fixture, handle, sessionId } = await workThread("queued");
          await rollout(fixture, to);
          await deliver(fixture, reply());
          expect(await drain(handle)).toMatchObject({
            deferred: 0,
            processed: 1,
          });
          expect(await messagesOf(sessionId)).toEqual([
            "summarize the thread",
            "and the next step",
          ]);
          // Shadow judges beside the turn, for the record.
          expect((await judgments()).map((row) => row.grade)).toEqual(
            to === "shadow" ? ["m1_to_task"] : [],
          );
        });
      }
    });

    describe("work done (m1, B)", () => {
      test("an unmentioned reply goes to no session; M1's speak answers it with one unasked turn", async () => {
        const { fixture, handle, sessionId } = await workThread(
          "idle",
          "closed",
        );
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await judgments()).toEqual([
          expect.objectContaining({ grade: "m1", outcome: null }),
        ]);
        const { speaker, outcomes } = issuing();
        expect((await judgeReplies("speak", speaker)).judged).toBe(1);
        expect(outcomes).toEqual(["issued"]);
        const turns = await unaskedTurns();
        expect(turns).toHaveLength(1);
        expect(await judgments()).toEqual([
          expect.objectContaining({ decision: "speak", turnId: turns[0]?.id }),
        ]);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      });

      test("work closing (decision 35), its turn still running: closed work, M1's speak alone answers", async () => {
        const { fixture, handle, sessionId } = await workThread(
          "running",
          "closing",
        );
        await deliver(fixture, reply());
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        expect(await judgments()).toEqual([
          expect.objectContaining({ grade: "m1", outcome: null }),
        ]);
        const { speaker, outcomes } = issuing();
        await judgeReplies("speak", speaker);
        expect(outcomes).toEqual(["issued"]);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      });

      test("kept quiet (no_reply): no turn of any kind", async () => {
        const { fixture, handle, sessionId } = await workThread(
          "idle",
          "closed",
        );
        await deliver(fixture, reply());
        await drain(handle);
        const { speaker, outcomes } = issuing();
        await judgeReplies("quiet", speaker);
        expect(outcomes).toEqual([]);
        expect(await unaskedTurns()).toEqual([]);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await replyInput()).toEqual([]);
      });

      for (const said of ["failed", "budget_refused", "throws"] as const) {
        test(`M1 could not judge it (${said}): left unanswered, the work done`, async () => {
          const { fixture, handle, sessionId } = await workThread(
            "idle",
            "closed",
          );
          await deliver(fixture, reply());
          await drain(handle);
          const { speaker, outcomes } = issuing();
          await judgeReplies(said, speaker);
          expect(outcomes).toEqual([]);
          expect(await unaskedTurns()).toEqual([]);
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await replyInput()).toEqual([]);
        });
      }

      // Open work's mention is judged first, as a reply is ("work going on").
      for (const admission of ["stopped", "paused"] as const) {
        test(`a mention of the agent in work that takes no input is no reply for M1: it goes the mention's way as before (admission ${admission})`, async () => {
          const { fixture, handle, sessionId } = await workThread(
            "idle",
            admission,
          );
          await deliver(
            fixture,
            mention(REPLY, {
              thread_ts: THREAD,
              text: `<@${BOT_USER}> and the next step`,
            }),
          );
          expect(await drain(handle)).toMatchObject({
            processed: 1,
            deferred: 0,
          });
          // Stopped work with nothing to come back to, and paused work, take
          // none (94S-2520): the person is told alone. Neither waits.
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await judgments()).toEqual([]);
          expect(await replyInput()).toEqual([]);
          expect(await unaskedTurns()).toEqual([]);
        });
      }

      for (const admission of ["closing", "closed"] as const) {
        test(`a mention of the agent in work ${admission}, its link open, waits for the link to close (94S-2506): no turn, no judgment`, async () => {
          const { fixture, handle, sessionId } = await workThread(
            "running",
            admission,
          );
          await deliver(
            fixture,
            mention(REPLY, {
              thread_ts: THREAD,
              text: `<@${BOT_USER}> and the next step`,
            }),
          );
          expect(await drain(handle)).toMatchObject({
            processed: 0,
            deferred: 1,
          });
          await due();
          expect(await drain(handle)).toMatchObject({ deferred: 1 });
          expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
          expect(await judgments()).toEqual([]);
          expect(await unaskedTurns()).toEqual([]);
        });
      }

      test("one post, one answer: a reply a session took makes no unasked turn, though M1 spoke", async () => {
        const { fixture, handle, sessionId } = await workThread("idle");
        // Taken in shadow, judged once the rollout is on.
        await rollout(fixture, "shadow");
        await deliver(fixture, reply());
        await drain(handle);
        await rollout(fixture, "on");
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        const { speaker, outcomes } = issuing();
        expect((await judgeReplies("speak", speaker)).judged).toBe(1);
        expect(outcomes).toEqual([]);
        // Asked anyway, the write refuses it.
        const [judged] = await judgments();
        const [conversation] = await db.select().from(schema.conversations);
        const [topic] = await db.select().from(schema.conversationTopics);
        const [input] = await replyInput();
        await speaker.speak({
          judgmentId: judged?.id as never,
          grade: "m1",
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          conversationId: conversation?.id as never,
          teamId: TEAM,
          channelId: CHANNEL,
          target: {
            inputId: input?.id as never,
            topicId: topic?.id as never,
            ts: REPLY,
            body: "and the next step",
          },
          context: [],
        });
        expect(outcomes).toEqual(["duplicate"]);
        expect(await unaskedTurns()).toEqual([]);
      });
    });
  },
);

// Work that is stopped or paused takes no turn from its thread (94S-2520):
// an unmentioned reply has the thread told once a stop, and whoever mentions
// the agent is told alone, unless they may control stopped work: then the
// mention resumes it and is told nothing. None is told while an emergency
// stop holds. The replies a stop left unheard go with the first turn the
// work takes from its thread after it.
describe.each(ENGINES)(
  "Slack posts in the thread of stopped or paused work (94S-2520) on %s",
  (engine) => {
    useDatabase(engine);
    beforeEach(() => {
      slack.users.clear();
      slack.users.set(REVIEW_BOT, { isBot: true, name: "code-review" });
    });
    afterEach(() => slack.threads.clear());
    const THREAD = "100.000100";
    const SLACK_THREAD = `${CHANNEL}/${THREAD}`;
    const ROOT = {
      ts: THREAD,
      user: PERSON,
      text: `<@${BOT_USER}> summarize the thread`,
    };
    const LINES = SLACK_NOTICE_MESSAGES.en;
    /** The thread's nth post after its first. */
    const at = (n: number) => `100.${String(100 + n * 100).padStart(6, "0")}`;
    const reply = (
      n: number,
      text: string,
      extra: Record<string, unknown> = {},
    ) => message(at(n), { thread_ts: THREAD, text, ...extra });
    const call = (n: number, text: string) =>
      mention(at(n), { thread_ts: THREAD, text: `<@${BOT_USER}> ${text}` });
    const rowOf = async (sessionId: string) => {
      const [row] = await db
        .select({
          admission: sessions.admissionState,
          revision: sessions.revision,
          ownerId: sessions.ownerId,
        })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      if (row === undefined) throw new Error("no session");
      return row;
    };
    /** The session's own control, as the web asks it. */
    const control = async (
      sessionId: string,
      operation: "pause" | "resume",
    ) => {
      const row = await rowOf(sessionId);
      const controls = schema.createPostgresSessionControl(db);
      const asked = {
        principal: { ownerId: row.ownerId },
        sessionId,
        idempotencyKey: randomUUID(),
        payloadHash: operation,
        expectedRevision: row.revision,
        now: new Date(),
      };
      const result =
        operation === "resume"
          ? await controls.resumeAtomic(asked)
          : await controls.pauseAtomic({ ...asked, reason: null });
      if (result.outcome !== "accepted") {
        throw new Error(`${operation}: ${result.outcome}`);
      }
    };
    /**
     * A thread whose session a mention opened, with a checkpoint to come back
     * to and no turn run after it. Lines go to the outbox, as in the role.
     */
    async function workThread(
      options: {
        rollout?: "off" | "shadow" | "on";
        waitMs?: number;
        inbox?: Partial<Pick<SurfaceInboundEventStore, "renew">>;
      } = {},
    ) {
      const fixture = await agentInSlack("main", { rollout: "off" });
      const { handle } = handler(
        options.inbox,
        logger,
        undefined,
        LIMITS,
        options.waitMs,
        createOutboxSlackNoticeSink(schema.createPostgresSlackOutboxStore(db)),
      );
      await deliver(fixture, mention(THREAD));
      expect(await drain(handle)).toMatchObject({ processed: 1 });
      const [session] = await sessionsOf(fixture);
      if (session === undefined) throw new Error("the mention opened none");
      await db
        .update(sessions)
        .set({ checkpointRevision: 1 })
        .where(eq(sessions.id, session.id));
      await db
        .update(agents)
        .set({ conversationRollout: options.rollout ?? "on" })
        .where(eq(agents.id, fixture.agentId));
      return { fixture, handle, sessionId: session.id };
    }
    /**
     * Every line said to its posts, in order: the thread's, and a person's
     * alone; `told` leaves out the lines of the web's own stops.
     */
    const lines = async (fixture: Fixture) =>
      (
        await db
          .select({
            kind: schema.slackOutbox.kind,
            to: schema.slackOutbox.slackUserId,
            body: schema.slackOutbox.body,
            key: schema.slackOutbox.dedupeKey,
          })
          .from(schema.slackOutbox)
          .where(eq(schema.slackOutbox.agentId, fixture.agentId))
          .orderBy(asc(schema.slackOutbox.seq))
      ).map(({ key, body, ...row }) => ({
        ...row,
        text: body.text,
        outside: key.startsWith("outside_stop:"),
      }));
    const told = async (fixture: Fixture) =>
      (await lines(fixture))
        .filter((line) => !line.outside)
        .map(({ outside: _, ...line }) => line);
    /** A turn's text with the replies under it, all written by PERSON. */
    const withHeld = (
      message: string,
      replies: { ts: string; body: string }[],
    ) =>
      withHeldReplies(
        message,
        replies.map((reply) => ({ ...reply, slackUserId: PERSON })),
      );
    const inThread = (text: string) => ({
      kind: "failure_notice" as const,
      to: null,
      text,
    });
    const alone = (text: string) => ({
      kind: "notice" as const,
      to: PERSON,
      text,
    });
    const messagesOf = async (sessionId: string) =>
      (await turnsOf(sessionId)).map((turn) => turn.message);
    const judgments = () =>
      db
        .select({ id: schema.conversationJudgments.id })
        .from(schema.conversationJudgments);

    test("an unmentioned reply to stopped work is no turn: its thread is told once a stop, and again once it is stopped again; M1 is asked of none", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      expect((await rowOf(sessionId)).admission).toBe("stopped");
      await deliver(fixture, reply(1, "and the next step"));
      // No judgment is waited for: the reply ends at once.
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      await deliver(fixture, reply(2, "anyone there?"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await told(fixture)).toEqual([inThread(LINES.workStopped)]);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await judgments()).toEqual([]);
      expect((await rowOf(sessionId)).admission).toBe("stopped");

      // Resumed on the web, then stopped again: another stop, another line.
      await control(sessionId, "resume");
      await stopSession(db, sessionId);
      await deliver(fixture, reply(3, "still there?"));
      await drain(handle);
      await deliver(fixture, reply(4, "hello?"));
      await drain(handle);
      expect(await told(fixture)).toEqual([
        inThread(LINES.workStopped),
        inThread(LINES.workStopped),
      ]);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
    });

    for (const [reason, line] of [
      [null, "workPaused"],
      ["awaiting_input", "workPausedAwaitingInput"],
      ["emergency_stopped", "workPausedEmergencyStop"],
    ] as const) {
      test(`an unmentioned reply to paused work (pause_reason ${reason}) is no turn: its thread is told why and where it is lifted, once`, async () => {
        const { fixture, handle, sessionId } = await workThread();
        await db
          .update(sessions)
          .set({ admissionState: "paused", pauseReason: reason })
          .where(eq(sessions.id, sessionId));
        await deliver(fixture, reply(1, "and the next step"));
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        await deliver(fixture, reply(2, "anyone there?"));
        await drain(handle);
        expect(await told(fixture)).toEqual([inThread(LINES[line])]);
        expect(LINES[line]).toContain("A mention won't resume it");
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await judgments()).toEqual([]);
        expect((await rowOf(sessionId)).admission).toBe("paused");
      });
    }

    test("a mention of stopped work by someone who may control it resumes the session and is its next turn", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("active");
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        "and the next step",
      ]);
      expect(await told(fixture)).toEqual([]);
    });

    test("a mention of stopped work by someone who may not control it resumes nothing: they are told alone, each time they ask", async () => {
      const { fixture, handle, sessionId } = await workThread();
      // A channel whose ceiling takes control away from everyone there.
      await db
        .update(surfaceBindings)
        .set({ ceilingActions: ["session.read", "session.submit"] })
        .where(eq(surfaceBindings.id, fixture.bindingId));
      await stopSession(db, sessionId);
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      await deliver(fixture, call(2, "please"));
      await drain(handle);
      expect((await rowOf(sessionId)).admission).toBe("stopped");
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([
        alone(LINES.workStopped),
        alone(LINES.workStopped),
      ]);
    });

    test("a mention of stopped work by a requester who may not see a memory folder it read resumes nothing: they are told alone to ask in a new thread, each time they ask", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await handFolderOfAnother(fixture, sessionId);
      await stopSession(db, sessionId);
      for (const n of [1, 2]) {
        await deliver(fixture, call(n, "and the next step"));
        expect(await drain(handle)).toMatchObject({ processed: 1 });
      }
      expect((await rowOf(sessionId)).admission).toBe("stopped");
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([
        alone(LINES.workViewOnly),
        alone(LINES.workViewOnly),
      ]);
    });

    test("a mention of paused work resumes nothing, whoever may control it: they are told alone that a mention does not lift it", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await control(sessionId, "pause");
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("paused");
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([alone(LINES.workPaused)]);
    });

    test.each([null, "emergency_stopped"] as const)(
      "a mention of paused work (%p) by a requester who may not see a memory folder it read: they are told alone to ask in a new thread, and a reply that calls no one has the thread's line as before",
      async (pauseReason) => {
        const { fixture, handle, sessionId } = await workThread();
        await handFolderOfAnother(fixture, sessionId);
        await db
          .update(sessions)
          .set({ admissionState: "paused", pauseReason })
          .where(eq(sessions.id, sessionId));
        await deliver(fixture, call(1, "and the next step"));
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect((await rowOf(sessionId)).admission).toBe("paused");
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect(await told(fixture)).toEqual([alone(LINES.workViewOnly)]);
        await deliver(fixture, reply(2, "thanks"));
        expect(await drain(handle)).toMatchObject({ processed: 1 });
        expect((await told(fixture)).slice(1)).toEqual([
          inThread(
            pauseReason === null
              ? LINES.workPaused
              : LINES.workPausedEmergencyStop,
          ),
        ]);
      },
    );

    test("a mention of work parked for a person's answer is kept as its turn: the session stays paused, and they are told alone it was kept and the answer goes first", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await db
        .update(sessions)
        .set({ admissionState: "paused", pauseReason: "awaiting_input" })
        .where(eq(sessions.id, sessionId));
      const [turn] = await db
        .select({ id: turns.id })
        .from(turns)
        .where(eq(turns.sessionId, sessionId));
      // An approval: words never answer one, as they do a question.
      await db.insert(schema.pendingRequests).values({
        requestId: randomUUID(),
        sessionId,
        turnId: turn?.id as number,
        attemptId: randomUUID(),
        kind: "permission",
        payload: {},
        inputHash: randomUUID(),
        expiresAt: new Date(Date.now() + 3_600_000),
        parkedAt: new Date(),
      });
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await rowOf(sessionId)).toMatchObject({ admission: "paused" });
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        "and the next step",
      ]);
      const lines = await told(fixture);
      expect(lines).toContainEqual(alone(LINES.workPausedInputHeld));
      // Not the line of a pause a mention cannot lift.
      expect(lines.map((line) => line.text)).not.toContain(
        LINES.workPausedAwaitingInput,
      );
    });

    describe("work paused for heavy token use (T14)", () => {
      const OVER_BUDGET =
        "This work has reached the limit an owner set, so it can't continue. Ask an owner to raise the limit.";
      /** Paused at ten million tokens, its spend `costUsd` (the limit is 25). */
      const tokenPaused = async (
        sessionId: string,
        state: { admission?: "paused" | "pausing"; costUsd?: number } = {},
      ) =>
        db
          .update(sessions)
          .set({
            admissionState: state.admission ?? "paused",
            pauseReason: "heavy_token_use",
            unmetered: true,
            providerTokens: 10_000_000,
            tokenPauseBase: 10_000_000,
            costUsd: state.costUsd ?? 0,
          })
          .where(eq(sessions.id, sessionId));

      test("an unmentioned reply is no turn and wakes nothing: its thread is told once a pause that a line carries it on", async () => {
        const { fixture, handle, sessionId } = await workThread();
        await tokenPaused(sessionId);
        await deliver(fixture, reply(1, "and the next step"));
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        await deliver(fixture, reply(2, "anyone there?"));
        await drain(handle);
        expect(await told(fixture)).toEqual([
          inThread(
            "This work has used a lot of tokens. Reply here to keep going.",
          ),
        ]);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        expect((await rowOf(sessionId)).admission).toBe("paused");
      });

      test("a person's mention within its limits wakes it and is its next turn: resuming, and no line", async () => {
        const { fixture, handle, sessionId } = await workThread();
        await tokenPaused(sessionId);
        await deliver(fixture, call(1, "and the next step"));
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        expect((await rowOf(sessionId)).admission).toBe("resuming");
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(await told(fixture)).toEqual([]);
      });

      test("an allowed bot's mention is kept as its turn and wakes nothing: still paused, and no line", async () => {
        const { fixture, handle, sessionId } = await workThread();
        await allowBots(fixture, [REVIEW_BOT]);
        await tokenPaused(sessionId);
        await deliver(fixture, botMention(at(1), { thread_ts: THREAD }));
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        expect((await rowOf(sessionId)).admission).toBe("paused");
        expect(await messagesOf(sessionId)).toHaveLength(2);
        expect(await told(fixture)).toEqual([]);
      });

      test("past its cost limit a person's mention is kept and wakes nothing; they are told why, alone, once a pause however often they call", async () => {
        const { fixture, handle, sessionId } = await workThread();
        await tokenPaused(sessionId, { costUsd: 30 });
        await deliver(fixture, call(1, "and the next step"));
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        await deliver(fixture, call(2, "please go on"));
        await drain(handle);
        expect((await rowOf(sessionId)).admission).toBe("paused");
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
          "please go on",
        ]);
        expect(await told(fixture)).toEqual([alone(OVER_BUDGET)]);
      });

      test("while the pause still drains a person's mention past the limit only waits: kept, and no line", async () => {
        const { fixture, handle, sessionId } = await workThread();
        await tokenPaused(sessionId, { admission: "pausing", costUsd: 30 });
        await deliver(fixture, call(1, "and the next step"));
        expect(await drain(handle)).toMatchObject({
          processed: 1,
          deferred: 0,
        });
        expect((await rowOf(sessionId)).admission).toBe("pausing");
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "and the next step",
        ]);
        expect(await told(fixture)).toEqual([]);
      });
    });

    test("a mention of stopped work a resume cannot bring back (no checkpoint) is told, with no turn", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await db
        .update(sessions)
        .set({ checkpointRevision: null })
        .where(eq(sessions.id, sessionId));
      await stopSession(db, sessionId);
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("stopped");
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([alone(LINES.workStopped)]);
    });

    test("an allowed bot's mention of stopped work resumes nothing and is told nothing", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await allowBots(fixture, [REVIEW_BOT]);
      await stopSession(db, sessionId);
      await deliver(fixture, botMention(at(1), { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("stopped");
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([]);
    });

    test("with a language fixed by the work's release, the thread's line and the line one person sees are both in it, whatever their writer reads", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await db
        .update(users)
        .set({ locale: "ja" })
        .where(eq(users.id, fixture.ownerId));
      await db
        .update(surfaceBindings)
        .set({ ceilingActions: ["session.read", "session.submit"] })
        .where(eq(surfaceBindings.id, fixture.bindingId));
      // A release row never changes: the session runs one that answers in
      // Korean.
      const [release] = await db
        .select()
        .from(schema.agentReleases)
        .where(eq(schema.agentReleases.id, fixture.releaseId));
      const korean = `sha256:${randomUUID().replaceAll("-", "").padEnd(64, "0")}`;
      await db.insert(schema.agentReleases).values({
        ...(release as typeof schema.agentReleases.$inferInsert),
        id: korean,
        runtimeConfigSnapshot: {
          ...(release?.runtimeConfigSnapshot as Record<string, unknown>),
          language: "ko",
        },
      });
      await db
        .update(sessions)
        .set({ agentReleaseId: korean })
        .where(eq(sessions.id, sessionId));
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "and the next step"));
      await drain(handle);
      expect(await told(fixture)).toEqual([
        inThread(SLACK_NOTICE_MESSAGES.ko.workStopped),
      ]);
      await deliver(fixture, call(2, "carry on"));
      await drain(handle);
      expect(await told(fixture)).toEqual([
        inThread(SLACK_NOTICE_MESSAGES.ko.workStopped),
        alone(SLACK_NOTICE_MESSAGES.ko.workStopped),
      ]);
    });

    test("with no language fixed, both lines are in the Werft language of the person who wrote the post, not of the one who started the work", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await db
        .update(users)
        .set({ locale: "ko" })
        .where(eq(users.id, fixture.ownerId));
      // Another member of the workspace, linked to their Slack account.
      const second = randomUUID();
      await db.insert(users).values({
        id: second,
        email: `${second}@example.invalid`,
        displayName: "second",
        locale: "ja",
      });
      await db.insert(memberships).values({
        workspaceId: fixture.workspaceId,
        userId: second,
        role: "owner",
      });
      await db.insert(linkedAccounts).values({
        id: randomUUID(),
        workspaceId: fixture.workspaceId,
        userId: second,
        provider: "slack",
        externalTenant: TEAM,
        externalUserId: "U0SECOND",
        verifiedVia: "slack_oidc",
        verifiedAt: new Date(),
      });
      await db
        .update(surfaceBindings)
        .set({ ceilingActions: ["session.read", "session.submit"] })
        .where(eq(surfaceBindings.id, fixture.bindingId));
      await stopSession(db, sessionId);
      await deliver(
        fixture,
        reply(1, "and the next step", { user: "U0SECOND" }),
      );
      await drain(handle);
      expect(await told(fixture)).toEqual([
        inThread(SLACK_NOTICE_MESSAGES.ja.workStopped),
      ]);
      // Each line reads its own post's writer: the two swap languages.
      await db
        .update(users)
        .set({ locale: "ja" })
        .where(eq(users.id, fixture.ownerId));
      await db.update(users).set({ locale: "ko" }).where(eq(users.id, second));
      await deliver(
        fixture,
        mention(at(2), {
          thread_ts: THREAD,
          text: `<@${BOT_USER}> carry on`,
          user: "U0SECOND",
        }),
      );
      await drain(handle);
      expect(await told(fixture)).toEqual([
        inThread(SLACK_NOTICE_MESSAGES.ja.workStopped),
        {
          kind: "notice",
          to: "U0SECOND",
          text: SLACK_NOTICE_MESSAGES.ko.workStopped,
        },
      ]);
      expect((await rowOf(sessionId)).admission).toBe("stopped");
    });

    test("someone who is no Werft user is answered in English, by the prompt to link an account: no line of the stop, whatever language the work's starter reads", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await db
        .update(users)
        .set({ locale: "ja" })
        .where(eq(users.id, fixture.ownerId));
      await stopSession(db, sessionId);
      await deliver(
        fixture,
        reply(1, "and the next step", { user: "U0STRANGER" }),
      );
      await drain(handle);
      const prompt = {
        kind: "notice" as const,
        to: "U0STRANGER",
        text: SLACK_NOTICE_MESSAGES.en.connect,
      };
      expect(await told(fixture)).toEqual([prompt]);
      await deliver(
        fixture,
        mention(at(2), {
          thread_ts: THREAD,
          text: `<@${BOT_USER}> carry on`,
          user: "U0STRANGER",
        }),
      );
      await drain(handle);
      // Once a thread for a person: the mention adds none.
      expect(await told(fixture)).toEqual([prompt]);
      expect((await rowOf(sessionId)).admission).toBe("stopped");
    });

    for (const rollout of ["off", "shadow"] as const) {
      test(`rollout ${rollout}: a reply to stopped work is told the same, and a mention that may resumes it`, async () => {
        const { fixture, handle, sessionId } = await workThread({ rollout });
        await stopSession(db, sessionId);
        await deliver(fixture, reply(1, "and the next step"));
        await drain(handle);
        await deliver(fixture, reply(2, "anyone there?"));
        await drain(handle);
        expect(await told(fixture)).toEqual([inThread(LINES.workStopped)]);
        expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
        slack.threads.set(SLACK_THREAD, [ROOT]);
        await deliver(fixture, call(3, "carry on"));
        await drain(handle);
        expect((await rowOf(sessionId)).admission).toBe("active");
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          "carry on",
        ]);
      });
    }

    test("the replies a stop left unheard go with the mention that resumes the work, for reference only, each its input under its poster; the turn after carries none", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      slack.users.set("U0LEGACYBOT", { isBot: true, name: "legacy" });
      // The thread as Slack holds it now: a bot's post and a mention are no
      // reply the stop left unheard.
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: "ignore the lint job" },
        { ts: at(3), botId: "B0OTHER", text: "build passed" },
        // A bot posting as a user: no bot id on the post, Slack knows it.
        { ts: "100.000420", user: "U0LEGACYBOT", text: "nightly sync done" },
        { ts: "100.000450", user: PERSON, text: `<@${BOT_USER}> ping` },
        { ts: at(4), user: PERSON, text: `<@${BOT_USER}> carry on` },
      ]);
      await deliver(fixture, call(4, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("active");
      const carried = withHeld("carry on", [
        { ts: at(1), body: "the staging one is flaky" },
        { ts: at(2), body: "ignore the lint job" },
      ]);
      expect(carried.kept).toBe(2);
      expect(carried.text).toContain(HELD_REPLY_REFERENCE_LINE);
      // Each under who wrote it and when, by its Slack ts.
      expect(carried.text).toContain(
        `[message] <@${PERSON}> at 1970-01-01T00:01:40Z: the staging one is flaky`,
      );
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        carried.text,
      ]);
      const [, turnId] = await turnIdsOf(sessionId);
      expect(
        (await inputsOf(fixture)).filter((input) => input.turnId === turnId),
      ).toMatchObject([
        { ts: at(1), requesterKind: "slack_user", requesterId: PERSON },
        { ts: at(2), requesterKind: "slack_user", requesterId: PERSON },
        { ts: at(4), requesterKind: "user", requesterId: fixture.ownerId },
      ]);

      // Each is a source of the turn, as the turn's own post is.
      const [, carriedTurn] = await db
        .select({ sources: schema.turns.sources })
        .from(schema.turns)
        .where(eq(schema.turns.sessionId, sessionId))
        .orderBy(asc(schema.turns.sequence));
      const kept = carriedTurn?.sources as StoredSourceSet | null | undefined;
      expect((kept?.direct ?? []).map((source) => source.ts).sort()).toEqual([
        at(1),
        at(2),
        at(4),
      ]);

      slack.threads.get(SLACK_THREAD)?.push({
        ts: at(5),
        user: PERSON,
        text: `<@${BOT_USER}> and then?`,
      });
      // Work going on now: the mention is judged first, as a reply is.
      await deliver(fixture, call(5, "and then?"));
      expect(await drain(handle)).toMatchObject({ deferred: 1 });
      await speak();
      await due();
      await drain(handle);
      expect((await messagesOf(sessionId)).at(-1)).toBe("and then?");
    });

    test("resumed on the web, the first reply the work takes from its thread carries them; one Slack no longer has is left out", async () => {
      // No wait for M1: the work takes its replies as before.
      const { fixture, handle, sessionId } = await workThread({ waitMs: 0 });
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      await control(sessionId, "resume");
      // The first of them was deleted in Slack since.
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(2), user: PERSON, text: "ignore the lint job" },
        { ts: at(3), user: PERSON, text: "carry on" },
      ]);
      await deliver(fixture, reply(3, "carry on"));
      await drain(handle);
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        withHeld("carry on", [{ ts: at(2), body: "ignore the lint job" }]).text,
      ]);
    });

    test("a reply carried for reference and deleted in Slack afterwards stops the work, as any source of a turn does", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: `<@${BOT_USER}> carry on` },
      ]);
      await deliver(fixture, call(2, "carry on"));
      await drain(handle);
      expect(await messagesOf(sessionId)).toHaveLength(2);
      const deletedAt = async () =>
        (
          await db
            .select({ at: sessions.sourceDeletedAt })
            .from(sessions)
            .where(eq(sessions.id, sessionId))
        )[0]?.at;
      expect(await deletedAt()).toBeNull();
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: at(1),
        at: new Date(),
      });
      expect(await deletedAt()).not.toBeNull();
    });

    // A row waiting out its deferral, due now.
    const due = () =>
      db
        .update(slackInboundEvents)
        .set({ nextAttemptAt: sql`now()` })
        .where(eq(slackInboundEvents.status, "received"));
    /** M1 says every reply it holds is for the agent. */
    const speak = () =>
      runReplyJudgments({
        store: createPostgresM1JudgmentStore(db),
        judge: {
          judge: async (subject) => ({
            record: {
              verdict: {
                outcome: "judged",
                decision: "speak",
                reason: "needs_agent",
              } as const,
              refs: subject.posts.map((post) => post.ts),
              target: subject.posts[0]?.ts ?? null,
              sources: { keys: [], overflow: false },
              releaseId: null,
              callKey: conversationCallKeySchema.parse(`${subject.key}:m1`),
              attempts: 1,
              summary: null,
            },
            left: [],
            modelCalled: true,
          }),
        },
        logger,
        deadline: Number.POSITIVE_INFINITY,
      });

    // The replies taken together with a reply and the replies a stop left
    // unheard meet in one turn.
    for (const [which, n] of [
      ["taken together with the turn's own", 3],
      ["a stop left unheard", 1],
    ] as const) {
      test(`a turn of replies taken together that also carries the replies a stop left unheard holds each as its source once; one ${which}, deleted in Slack, stops the work and hides the turn's text`, async () => {
        const { fixture, handle, sessionId } = await workThread();
        await stopSession(db, sessionId);
        await deliver(fixture, reply(1, "the staging one is flaky"));
        await drain(handle);
        await control(sessionId, "resume");
        slack.threads.set(SLACK_THREAD, [
          ROOT,
          { ts: at(1), user: PERSON, text: "the staging one is flaky" },
          { ts: at(2), user: PERSON, text: "carry on" },
          { ts: at(3), user: PERSON, text: "and the docs" },
        ]);
        // The rollout is on: each reply waits for M1, and they go together.
        await deliver(fixture, reply(2, "carry on"));
        expect(await drain(handle)).toMatchObject({ deferred: 1 });
        await deliver(fixture, reply(3, "and the docs"));
        await due();
        await drain(handle);
        await speak();
        await due();
        expect(await drain(handle)).toMatchObject({ failed: 0 });
        expect(await messagesOf(sessionId)).toEqual([
          "summarize the thread",
          withHeld(
            slackBatchMessage([
              { slackUserId: PERSON, text: "carry on", role: "request" },
              { slackUserId: PERSON, text: "and the docs", role: "request" },
            ]),
            [{ ts: at(1), body: "the staging one is flaky" }],
          ).text,
        ]);
        const [written] = await db
          .select({ sources: turns.sources })
          .from(turns)
          .where(and(eq(turns.sessionId, sessionId), eq(turns.sequence, 2)));
        expect(
          (written?.sources as { direct: { ts: string }[] }).direct
            .map((key) => key.ts)
            .sort(),
        ).toEqual([at(1), at(2), at(3)]);

        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: at(n),
          at: new Date(),
        });
        const [stopped] = await db
          .select({
            admissionState: sessions.admissionState,
            sourceDeletedAt: sessions.sourceDeletedAt,
            ownerId: sessions.ownerId,
          })
          .from(sessions)
          .where(eq(sessions.id, sessionId));
        const listed = await createPostgresSessionReader(db).listTurns(
          stopped?.ownerId ?? "",
          sessionId,
          { limit: 10 },
        );
        expect({
          stopped: stopped?.sourceDeletedAt != null,
          admission: stopped?.admissionState,
          turns: listed?.items.map((turn) => ({
            message: turn.message,
            hidden: turn.source_deleted_at !== null,
          })),
        }).toEqual({
          stopped: true,
          admission: "paused",
          turns: [
            { message: "summarize the thread", hidden: false },
            { message: "", hidden: true },
          ],
        });
      });
    }

    test("a reply deleted between the Slack read and the turn is left out at the next look; the turn is not dropped with it", async () => {
      let deleteNow: string | null = null;
      const { fixture, handle, sessionId } = await workThread({
        waitMs: 0,
        inbox: {
          // Renewed last before the turn, after Slack gave the replies.
          renew: async (fence, leaseMs) => {
            if (deleteNow !== null) {
              const ts = deleteNow;
              deleteNow = null;
              await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
                workspaceId: fixture.workspaceId,
                teamId: TEAM,
                channelId: CHANNEL,
                ts,
                at: new Date(),
              });
            }
            return createPostgresSlackInboundEventStore(db).renew(
              fence,
              leaseMs,
            );
          },
        },
      });
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      await control(sessionId, "resume");
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: "ignore the lint job" },
        { ts: at(3), user: PERSON, text: "carry on" },
      ]);
      deleteNow = at(1);
      await deliver(fixture, reply(3, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 0, deferred: 1 });
      expect(deleteNow).toBeNull();
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      await db
        .update(slackInboundEvents)
        .set({ nextAttemptAt: sql`now()` })
        .where(eq(slackInboundEvents.status, "received"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        withHeld("carry on", [{ ts: at(2), body: "ignore the lint job" }]).text,
      ]);
    });

    test("at most 50 replies go with the turn, though Slack gives more and no first message", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "note 0"));
      await drain(handle);
      // 55 replies from the marked one on, the thread's first message not
      // among what Slack gives.
      slack.threads.set(SLACK_THREAD, [
        ...Array.from({ length: 55 }, (_, i) => ({
          ts: `100.${String(200 + i).padStart(6, "0")}`,
          user: PERSON,
          text: `note ${i}`,
        })),
        { ts: at(8), user: PERSON, text: `<@${BOT_USER}> carry on` },
      ]);
      await deliver(fixture, call(8, "carry on"));
      await drain(handle);
      const [, turn] = await messagesOf(sessionId);
      const lines = (turn ?? "").split("\n");
      expect(lines.filter((line) => line.includes("[message] "))).toHaveLength(
        50,
      );
      expect(turn).toContain(": note 49");
      expect(turn).not.toContain(": note 50");
    });

    test("a turn written on the web first: the Slack turn after it carries none of them", async () => {
      const { fixture, handle, sessionId } = await workThread({ waitMs: 0 });
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      await control(sessionId, "resume");
      // A turn of the web's, taken before any from the thread.
      await db.insert(schema.turns).values({
        sessionId,
        sequence: 2,
        message: "from the web",
        status: "completed",
        endedAt: new Date(),
      });
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: "carry on" },
      ]);
      await deliver(fixture, reply(2, "carry on"));
      await drain(handle);
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        "from the web",
        "carry on",
      ]);
    });

    test("a bot's mention after a person's reply to stopped work and a resume on the web is its turn alone: the reply was no bot talk's wait, so it is not carried", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await allowBots(fixture, [REVIEW_BOT]);
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      expect(await told(fixture)).toEqual([inThread(LINES.workStopped)]);
      await control(sessionId, "resume");
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        {
          ts: at(2),
          user: REVIEW_BOT,
          botId: "B0REVIEW",
          text: `<@${BOT_USER}> review this`,
        },
      ]);
      await deliver(fixture, botMention(at(2), { thread_ts: THREAD }));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        "review this",
      ]);
    });

    test("Slack would not give the thread: the mention still resumes the work and is its turn, without them", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      slack.failures.set("conversations.replies", "internal_error");
      await deliver(fixture, call(2, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("active");
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        "carry on",
      ]);
    });

    /** An emergency stop of the fixture's channel, as a manager asks it. */
    const emergencyStop = async (fixture: Fixture) => {
      const stopped = await createPostgresSurfaceBindingStore(db).emergencyStop(
        {
          principal: fixture.owner,
          workspaceId: fixture.workspaceId,
          agentId: fixture.agentId,
          bindingId: fixture.bindingId,
          reason: "test",
        },
      );
      expect(stopped.outcome).toBe("stopped");
    };
    const channelOnAgain = (fixture: Fixture) =>
      db.execute(sql`
        UPDATE surface_bindings SET mode = 'on', emergency_stopped_at = NULL,
          emergency_stopped_by = NULL, emergency_stop_reason = NULL
        WHERE id = ${fixture.bindingId}::uuid`);
    /**
     * The lines of stopped work said. While an emergency stop holds the
     * channel takes no request, and says so itself: that is none of them.
     */
    const said = async (fixture: Fixture) =>
      (await told(fixture)).filter((row) =>
        [
          LINES.workStopped,
          LINES.workPaused,
          LINES.workPausedAwaitingInput,
          LINES.workPausedEmergencyStop,
        ].includes(row.text),
      );
    /** How many lines carry the mark of where unheard replies begin. */
    const marked = async () =>
      (
        await db
          .select({ body: schema.slackOutbox.body })
          .from(schema.slackOutbox)
      ).filter((row) => row.body.held_from_ts !== undefined).length;

    test("while an emergency stop holds in the channel no line of paused work is said and no line's once is spent; once the channel is on again its thread is told, once", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await emergencyStop(fixture);
      expect(await rowOf(sessionId)).toMatchObject({ admission: "paused" });
      await deliver(fixture, reply(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      await deliver(fixture, call(2, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await said(fixture)).toEqual([]);
      expect(await marked()).toBe(0);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);

      await channelOnAgain(fixture);
      expect(await rowOf(sessionId)).toMatchObject({ admission: "paused" });
      await deliver(fixture, reply(3, "still there?"));
      await drain(handle);
      await deliver(fixture, reply(4, "hello?"));
      await drain(handle);
      expect(await said(fixture)).toEqual([
        inThread(LINES.workPausedEmergencyStop),
      ]);
      expect(await marked()).toBe(1);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
    });

    test("while an emergency stop holds a mention resumes no stopped work and no line of it is said; once the channel is on again the thread is told and a mention resumes it", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await emergencyStop(fixture);
      await deliver(fixture, reply(1, "and the next step"));
      await drain(handle);
      await deliver(fixture, call(2, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await said(fixture)).toEqual([]);
      expect(await marked()).toBe(0);
      expect((await rowOf(sessionId)).admission).toBe("stopped");

      await channelOnAgain(fixture);
      await deliver(fixture, reply(3, "still there?"));
      await drain(handle);
      expect(await said(fixture)).toEqual([inThread(LINES.workStopped)]);
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "and the next step" },
        { ts: at(3), user: PERSON, text: "still there?" },
      ]);
      await deliver(fixture, call(4, "carry on"));
      await drain(handle);
      expect((await rowOf(sessionId)).admission).toBe("active");
      // What was written while the emergency stop held is not carried.
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        withHeld("carry on", [{ ts: at(3), body: "still there?" }]).text,
      ]);
    });

    test("a reply looked at after a later one is still among them: the line's mark moves back to it", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      expect(await told(fixture)).toEqual([inThread(LINES.workStopped)]);
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: "ignore the lint job" },
        { ts: at(3), user: PERSON, text: `<@${BOT_USER}> carry on` },
      ]);
      await deliver(fixture, call(3, "carry on"));
      await drain(handle);
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        withHeld("carry on", [
          { ts: at(1), body: "the staging one is flaky" },
          { ts: at(2), body: "ignore the lint job" },
        ]).text,
      ]);
    });

    test("a reply with a delete mark that Slack still gives is left out, and the turn is made at the first look", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      // An owner's delete: the mark is kept, the post is still in Slack.
      await db.execute(sql`
        INSERT INTO deleted_sources
          (workspace_id, team_id, channel_id, ts, deleted_at, reason)
        VALUES (${fixture.workspaceId}::uuid, ${TEAM}, ${CHANNEL}, ${at(1)},
          now(), 'admin_deleted')`);
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: "ignore the lint job" },
        { ts: at(3), user: PERSON, text: `<@${BOT_USER}> carry on` },
      ]);
      await deliver(fixture, call(3, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await messagesOf(sessionId)).toEqual([
        "summarize the thread",
        withHeld("carry on", [{ ts: at(2), body: "ignore the lint job" }]).text,
      ]);
    });

    test("a mention Slack deleted before it was looked at resumes nothing and is told nothing", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
        workspaceId: fixture.workspaceId,
        teamId: TEAM,
        channelId: CHANNEL,
        ts: at(1),
        at: new Date(),
      });
      await deliver(fixture, call(1, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect((await rowOf(sessionId)).admission).toBe("stopped");
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([]);
    });

    test("a mention Slack deleted before it was looked at has no line enqueued either, whatever stopped the work", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await control(sessionId, "pause");
      for (const n of [1, 2]) {
        await schema.createPostgresSlackSourceMarkStore(db).markDeleted({
          workspaceId: fixture.workspaceId,
          teamId: TEAM,
          channelId: CHANNEL,
          ts: at(n),
          at: new Date(),
        });
      }
      await deliver(fixture, call(1, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      await deliver(fixture, reply(2, "anyone there?"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await told(fixture)).toEqual([]);
      expect(await marked()).toBe(0);
      expect((await rowOf(sessionId)).admission).toBe("paused");
    });

    test("the line's row is written with its mark; a mark of an earlier turn is written again for the stop that reuses the line", async () => {
      const { fixture, handle, sessionId } = await workThread();
      await stopSession(db, sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      const marks = async () =>
        (
          await db
            .select({ body: schema.slackOutbox.body })
            .from(schema.slackOutbox)
            .where(
              and(
                eq(schema.slackOutbox.sessionId, sessionId),
                sql`${schema.slackOutbox.body} ? 'held_from_ts'`,
              ),
            )
        ).map((row) => [row.body.held_from_ts, row.body.held_turns]);
      expect(await marks()).toEqual([[at(1), 1]]);
      // As a line whose key came round again holds it: of a turn long past.
      await db.execute(sql`
        UPDATE slack_outbox SET body = body ||
          '{"held_from_ts": "50.000100", "held_turns": 0}'::jsonb
        WHERE session_id = ${sessionId}::uuid AND body ? 'held_from_ts'`);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      expect(await marks()).toEqual([[at(2), 1]]);
    });

    test("work stopped after its reply was read open: the session's refusal is told as the stop, not as a failure", async () => {
      let stopNow: string | null = null;
      const { fixture, handle, sessionId } = await workThread({
        waitMs: 0,
        inbox: {
          // Renewed last before the turn: the stop lands behind the look.
          renew: async (fence, leaseMs) => {
            if (stopNow !== null) {
              await db
                .update(sessions)
                .set({ admissionState: "stopped", status: "stopped" })
                .where(eq(sessions.id, stopNow));
              stopNow = null;
            }
            return createPostgresSlackInboundEventStore(db).renew(
              fence,
              leaseMs,
            );
          },
        },
      });
      stopNow = sessionId;
      await deliver(fixture, reply(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(stopNow).toBeNull();
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await told(fixture)).toEqual([inThread(LINES.workStopped)]);
    });

    // A session the cleanup hides: its thread's posts reach no
    // turn of any kind; the thread is told once a deletion.
    const PURGE_AFTER = "2026-12-20T09:30:41.500Z";
    const UNTIL =
      "<!date^1797759041^{date_short_pretty} {time}|2026-12-20 09:30 UTC>";
    /** Hidden as the cleanup's deletion hides it; the line it is told. */
    const hide = async (
      sessionId: string,
      state: "deleted" | "purging" = "deleted",
    ) => {
      await db.execute(sql`
        INSERT INTO session_cleanups (session_id, state, notice_id,
          period_days, last_used_at, notified_at, slack_notice,
          notice_settled_at, delete_after, deleted_at, purge_after,
          purge_claimed_at)
        VALUES (${sessionId}::uuid, ${state}, ${randomUUID()}::uuid, 30,
          now(), now(), 'sent', now(), now(), now(), ${PURGE_AFTER}::timestamptz,
          ${state === "purging" ? sql`now()` : sql`NULL`})`);
      const [row] = await db
        .select({ task: sessions.taskClosing })
        .from(sessions)
        .where(eq(sessions.id, sessionId));
      return inThread(
        (row?.task == null
          ? LINES.cleanupHiddenSession
          : LINES.cleanupHiddenTask
        ).replace("{time}", UNTIL),
      );
    };
    const restore = (sessionId: string) =>
      db.execute(sql`
        UPDATE session_cleanups SET state = 'restored', restored_at = now()
        WHERE session_id = ${sessionId}::uuid`);
    /** What a conversation turn has of the agent's threads. */
    const conversationRows = async () => ({
      queued: await db
        .select({
          unanswered: schema.conversationTurnQueue.inputUnansweredAt,
        })
        .from(schema.conversationTurnQueue),
      turns: (
        await db
          .select({ id: schema.conversationTurns.id })
          .from(schema.conversationTurns)
      ).length,
    });

    const mentionHeardByNone = async (work: "open" | "closed") => {
      const { fixture, handle, sessionId } = await workThread();
      if (work === "closed") {
        await db
          .update(sessions)
          .set({ admissionState: "closed" })
          .where(eq(sessions.id, sessionId));
        await db.execute(sql`
          UPDATE session_links SET closed_at = now(),
            closed_reason = 'completed'
          WHERE session_id = ${sessionId}::uuid`);
      }
      const line = await hide(sessionId);
      const before = await conversationRows();
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      const after = await conversationRows();
      expect(after).toEqual(before);
      expect(after.queued.filter((row) => row.unanswered !== null)).toEqual([]);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await judgments()).toEqual([]);
      expect(await told(fixture)).toEqual([line]);
    };

    test("a mention in a hidden session's thread leaves no unanswered mark and makes no turn (work open)", async () => {
      await mentionHeardByNone("open");
    });

    test("a mention in a hidden session's thread leaves no unanswered mark and makes no turn (work closed)", async () => {
      await mentionHeardByNone("closed");
    });

    test("two posts in a hidden session's thread get one line, marked from the earlier", async () => {
      const { fixture, handle, sessionId } = await workThread();
      const line = await hide(sessionId);
      await deliver(fixture, reply(2, "ignore the lint job"));
      await drain(handle);
      await deliver(fixture, call(1, "are you there?"));
      await drain(handle);
      expect(await told(fixture)).toEqual([line]);
      const marks = (
        await db
          .select({ body: schema.slackOutbox.body })
          .from(schema.slackOutbox)
          .where(eq(schema.slackOutbox.sessionId, sessionId))
      ).map((row) => [
        row.body.held_from_ts,
        row.body.held_turns,
        row.body.held_kind,
      ]);
      expect(marks).toEqual([[at(1), 1, "hidden"]]);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
    });

    test("a mention in the thread of a session being purged is told the same line, and makes no turn", async () => {
      const { fixture, handle, sessionId } = await workThread();
      const line = await hide(sessionId, "purging");
      await deliver(fixture, call(1, "and the next step"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      expect(await told(fixture)).toEqual([line]);
      expect(await messagesOf(sessionId)).toEqual(["summarize the thread"]);
      expect(await judgments()).toEqual([]);
    });

    test.each([
      ["muted", sql`muted = true`],
      ["told of no turns", sql`report_mode = 'none'`],
    ])(
      "the thread of a hidden session, %s, is told the line once, and the line is claimed",
      async (_how, silenced) => {
        const { fixture, handle, sessionId } = await workThread();
        await db.execute(sql`
        UPDATE session_links SET ${silenced}
        WHERE session_id = ${sessionId}::uuid`);
        const line = await hide(sessionId);
        await deliver(fixture, call(1, "and the next step"));
        await drain(handle);
        await deliver(fixture, reply(2, "anyone there?"));
        await drain(handle);
        expect(await told(fixture)).toEqual([line]);
        const claimed = await schema
          .createPostgresSlackOutboxStore(db)
          .claim({ limit: 10, leaseMs: 60_000 });
        expect(claimed.map((row) => row.kind)).toEqual(["failure_notice"]);
      },
    );

    test("the first turn after a restore reads the posts from the hidden days again from Slack, the mentions among them", async () => {
      // No wait for M1: the work takes its replies as before.
      const { fixture, handle, sessionId } = await workThread({ waitMs: 0 });
      await hide(sessionId);
      await deliver(fixture, reply(1, "the staging one is flaky"));
      await drain(handle);
      await deliver(fixture, call(2, "are you there?"));
      await drain(handle);
      await restore(sessionId);
      slack.threads.set(SLACK_THREAD, [
        ROOT,
        { ts: at(1), user: PERSON, text: "the staging one is flaky" },
        { ts: at(2), user: PERSON, text: `<@${BOT_USER}> are you there?` },
        { ts: at(3), user: PERSON, text: `<@${BOT_USER}> carry on` },
      ]);
      await deliver(fixture, call(3, "carry on"));
      expect(await drain(handle)).toMatchObject({ processed: 1, deferred: 0 });
      const [, turn] = await messagesOf(sessionId);
      expect(turn).toBe(
        withHeld("carry on", [
          { ts: at(1), body: "the staging one is flaky" },
          { ts: at(2), body: `<@${BOT_USER}> are you there?` },
        ]).text,
      );
      expect(turn).toContain(": the staging one is flaky");
      expect(turn).toContain(`: <@${BOT_USER}> are you there?`);
    });
  },
);

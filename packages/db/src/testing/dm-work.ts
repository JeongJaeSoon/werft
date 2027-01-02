// Test fixtures only: the work a DM's web messages ask for, opened and gone on
// with by the real start and acceptance.
import { createHash } from "node:crypto";
import {
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  scopesForRole,
  type WebSessionId,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  callerFor,
  createDmRequester,
  routeWebTurn,
  type SessionService,
  SessionServiceError,
  spawnWebTask,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createDatabaseAgentAuthority } from "../access-control/agent-authority.ts";
import { findLiveRole } from "../access-control/identity-reader.ts";
import { createPostgresTopicTurnContexts } from "../conversations/context-fragments.ts";
import { createPostgresConversationReadToolStore } from "../conversations/conversation-read-tools.ts";
import { createPostgresTalkFoldStore } from "../conversations/topic-summaries.ts";
import { updatesToldTo, worksReadBy } from "../conversations/work-reads.ts";
import {
  createPostgresSessionUnitOfWork,
  createPostgresTalkToldStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { surfaceBindings } from "../schema.ts";
import {
  attachMessageFiles,
  createPostgresMessageFiles,
} from "../sessions/message-files.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresEarlierWork } from "../surface/earlier-work.ts";
import { createPostgresSlackSourceMarkStore } from "../surface/slack-source-marks.ts";
import { createPostgresWebTasks } from "../surface/web-tasks.ts";
import type { dmTalkWorld } from "./dm-talk.ts";
import { TEST_MODEL } from "./spec-pins.ts";

type World = Awaited<ReturnType<typeof dmTalkWorld>>;
type Dm =
  | Awaited<ReturnType<World["person"]>>
  | Awaited<ReturnType<World["inTeamTalk"]>>;

/** No turn read another channel. */
export const NOTHING_READ = {
  standing: async () => ({
    open: true,
    elsewhere: false,
    channels: [],
    found: null,
  }),
};

/** No turn read another channel, and what each was told of others' work. */
const worksRead = (db: Database) => ({
  standing: async (turnId: ConversationTurnId) => {
    const works = await worksReadBy(db, turnId);
    const updates = await updatesToldTo(db, turnId);
    const channels =
      works?.channels === null || updates?.channels === null
        ? null
        : [
            ...new Set([
              ...(works?.channels ?? []),
              ...(updates?.channels ?? []),
            ]),
          ];
    return {
      open: true,
      elsewhere: updates !== null || channels?.length !== 0,
      channels,
      found: null,
    };
  },
});

/** What a new thread is told of its DM's talk. */
export function talkReadsOf(
  db: Database,
  postTexts?: Parameters<typeof createPostgresTopicTurnContexts>[2],
) {
  const { talkBefore, ownWordsBefore } = createPostgresTopicTurnContexts(
    db,
    async () => null,
    postTexts,
  );
  return { talkBefore, ownWordsBefore };
}

export function dmWork(db: Database, world: World) {
  const acceptance = createPostgresSessionUnitOfWork(db, world.secretKey);
  /** The session a start makes, by the real acceptance. */
  const createSession: SessionService["createSession"] = async (
    caller,
    { body, idempotencyKey, ...given },
  ) => {
    const taken = await acceptance.acceptInputAtomic({
      principal: caller,
      callerSubject: caller.subject,
      idempotencyKey,
      payloadHash: idempotencyKey,
      repository: "none",
      agentReleaseId: world.releaseId,
      model: TEST_MODEL,
      message: body.message,
      channel: "web",
      limits: { storageLimitBytes: 1e15 },
      ...given,
    } as Parameters<
      ReturnType<typeof createPostgresSessionUnitOfWork>["acceptInputAtomic"]
    >[0]);
    if (taken.outcome === "source_deleted") {
      throw new SessionServiceError("SOURCE_DELETED", "deleted");
    }
    if (taken.outcome === "conflict") {
      throw new SessionServiceError("IDEMPOTENCY_CONFLICT", "conflict");
    }
    if (taken.outcome === "talk_closed" || taken.outcome === "actor_inactive") {
      throw new SessionServiceError("FORBIDDEN", taken.outcome, undefined, {
        reason_code: taken.outcome,
      });
    }
    if (!("response" in taken)) throw new Error(taken.outcome);
    return taken.response;
  };

  /** A message in a session, by the real acceptance: of a turn, or its own. */
  const appendMessage: SessionService["appendMessage"] = async (
    caller,
    sessionId,
    { body, ...given },
  ) => {
    const taken = await acceptance.appendInputAtomic({
      principal: caller,
      callerSubject: caller.subject,
      sessionId,
      payloadHash: `${given.idempotencyKey}:${body.message}`,
      message: body.message,
      channel: "web",
      limits: { storageLimitBytes: 1e15 },
      ...given,
    } as unknown as Parameters<
      ReturnType<typeof createPostgresSessionUnitOfWork>["appendInputAtomic"]
    >[0]);
    if (!("response" in taken)) throw new Error(taken.outcome);
    return taken.response;
  };

  const authorization = {
    authorize: async () =>
      ({ outcome: "allow", reason_code: "allowed" }) as never,
  };

  function effects(
    dm: Dm,
    over: {
      allowed?: boolean;
      signIn?: WebSessionId;
      /** What happens beside the work once it is about to be written. */
      meanwhile?: () => Promise<unknown>;
    } = {},
  ) {
    const beside =
      <A extends unknown[], R>(write: (...given: A) => Promise<R>) =>
      async (...given: A) => {
        await over.meanwhile?.();
        return write(...given);
      };
    const caller: Caller = callerFor(
      {
        kind: "user",
        id: dm.userId,
        workspace_id: world.workspaceId,
        role: "member",
        scopes: [...scopesForRole("member")],
      },
      { kind: "web" },
      crypto.randomUUID(),
      undefined,
      over.signIn ?? webSessionIdSchema.parse(crypto.randomUUID()),
    );
    const deps: Parameters<typeof spawnWebTask>[0] = {
      store: createPostgresWebTasks(db, world.secretKey),
      sessions: {
        createSession: beside(createSession),
        appendMessage: beside(appendMessage),
      },
      authorization,
      requester:
        over.allowed === false
          ? async () => "requester_not_allowed"
          : createDmRequester({
              authorization: authorization as never,
              agents: {
                get: async () => ({ agent: { dm_enabled: true } }) as never,
              },
              usage: createDatabaseAgentAuthority(db),
              roleOf: (userId, workspaceId) =>
                findLiveRole(db, userId, workspaceId),
            }),
      repositoriesOf: async () => null,
      channelReads: worksRead(db),
      ...talkReadsOf(db),
      earlier: createPostgresEarlierWork(db),
      talk: createPostgresTalkToldStore(db),
      carriedAuthors: async () => [],
      logger: { info() {}, warn() {} },
    };
    return {
      caller,
      spawn: (turnId: ConversationTurnId) => spawnWebTask(deps, turnId),
      route: (turnId: ConversationTurnId) => routeWebTurn(deps, turnId),
    };
  }

  /** Where each of the DM's messages went, with the thread's work and place. */
  const threadsOf = async (dm: Dm) =>
    rowsOf<{
      message_id: ConversationInputId;
      topic_id: ConversationTopicId;
      session_id: string;
      slack_thread_ts: string | null;
      link_thread: string | null;
    }>(
      await db.execute(sql`
        SELECT mt.message_id, th.id AS topic_id, th.session_id,
          th.slack_thread_ts, l.thread_id AS link_thread
        FROM conversation_message_threads mt
        JOIN conversation_topics th ON th.id = mt.topic_id
        LEFT JOIN session_links l ON l.session_id = th.session_id
        WHERE th.conversation_id = ${dm.conversationId}::uuid
        ORDER BY mt.placed_at`),
    );

  return {
    createSession,
    appendMessage,
    effects,
    threadsOf,

    /** A file the person uploaded and sent with no message yet. */
    async uploaded(dm: Dm, name: string, text: Uint8Array) {
      const id = crypto.randomUUID().replaceAll("-", "");
      await createPostgresMessageFiles(db).add({
        id,
        workspaceId: world.workspaceId,
        userId: dm.userId,
        name,
        bytes: text.length,
        sha256: createHash("sha256").update(text).digest("hex"),
      });
      return id;
    },

    /** A web message, sent with `files`, whose work a thread of its own does. */
    async askedFor(dm: Dm, text: string, files: readonly string[] = []) {
      const { receipt, turnId } = await dm.writeOnWeb(text);
      await attachMessageFiles(db, files, { inputId: receipt.inputId });
      await dm.askedForWork(turnId);
      await effects(dm).spawn(turnId);
      const thread = (await threadsOf(dm)).find(
        (each) => each.message_id === receipt.inputId,
      );
      if (thread === undefined) throw new Error("no thread");
      return {
        messageId: receipt.inputId,
        turnId,
        topicId: thread.topic_id,
        sessionId: thread.session_id,
      };
    },

    /**
     * A thread of the Slack DM whose work only its link names, as a thread
     * from before a thread noted its own work is.
     */
    async linkedThread(dm: Dm, text: string) {
      const threadTs = world.nextTs();
      const { topicId } = await dm.writeInSlack(text, threadTs);
      const { session_id: sessionId } = await createSession(
        effects(dm).caller,
        {
          idempotencyKey: crypto.randomUUID(),
          body: { agent_release_id: world.releaseId, message: text },
          shareScope: "private",
          parentConversationId: dm.conversationId,
        },
      );
      // An install has one of all its DMs.
      await db
        .insert(surfaceBindings)
        .values({
          id: crypto.randomUUID(),
          workspaceId: world.workspaceId,
          agentId: world.agentId,
          surface: "slack",
          installationId: world.installationId,
          surfaceKind: "dm",
          mode: "on",
          ceilingActions: [],
          ceilingDisclosure: "summary",
        })
        .onConflictDoNothing();
      await db.execute(sql`
        INSERT INTO session_links (id, workspace_id, owner_id, session_id,
          installation_id, surface_binding_id, surface_ref, channel_id,
          thread_id, opened_by_ts, agent_id, release_id)
        VALUES (${crypto.randomUUID()}::uuid, ${world.workspaceId}::uuid,
          ${world.workspaceId}, ${sessionId}::uuid,
          ${world.installationId}::uuid, (SELECT id FROM surface_bindings
            WHERE installation_id = ${world.installationId}::uuid
              AND surface_kind = 'dm'),
          ${`${dm.channelId}:${threadTs}`}, ${dm.channelId}, ${threadTs},
          ${threadTs}, ${world.agentId}::uuid, ${world.releaseId})`);
      return { topicId, sessionId };
    },

    /**
     * The work's turn came to its end, its words as the engine's events have
     * them and its result as the worker stores one, with `answer` as what it
     * said last. It was handed no folder of memory.
     */
    async ended(
      sessionId: string,
      turn: number,
      answer: string | null,
      status = "completed",
    ) {
      const attempt = `att-${sessionId}-${turn}`;
      const call = { id: "call-1", name: "Read", input: {} };
      await db.execute(sql`
        UPDATE turns SET status = ${status}, started_at = now(),
          ended_at = now(), memory_folder_ids = '{}', attempt_id = ${attempt},
          result_json = ${JSON.stringify({ result: { subtype: "success", is_error: false } })}::jsonb
        WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
      for (const [at, [type, neutral]] of [
        ["assistant", { text: "Let me look." }] as const,
        ["tool_use", { tool_call: call }] as const,
        ...(answer === null ? [] : [["assistant", { text: answer }] as const]),
      ].entries()) {
        await db.execute(sql`
          INSERT INTO events (session_id, type, payload, neutral, turn_id,
            attempt_id, source_sequence)
          SELECT t.session_id, ${type}, '{}'::jsonb,
            ${JSON.stringify(neutral)}::jsonb, t.id, t.attempt_id, ${at}
          FROM turns t
          WHERE t.session_id = ${sessionId}::uuid AND t.sequence = ${turn}`);
      }
      await db.execute(sql`
        UPDATE sessions SET status = 'idle' WHERE id = ${sessionId}::uuid`);
    },

    /** What the engine said on its own after the turn `ended`; null: nothing. */
    async saidAfter(
      sessionId: string,
      turn: number,
      words: string | null,
      background?: { running: boolean; failed: boolean },
    ) {
      const result = JSON.stringify(background ? { background } : {});
      for (const [type, neutral] of [
        ...(words === null ? [] : [["assistant", { text: words }] as const]),
        ["result", {}] as const,
      ]) {
        await db.execute(sql`
          INSERT INTO events (session_id, type, payload, neutral, turn_id,
            attempt_id, source_sequence)
          SELECT t.session_id, ${type},
            ${type === "result" ? result : "{}"}::jsonb,
            ${JSON.stringify({ ...neutral, after_turn: true })}::jsonb, t.id,
            t.attempt_id, (SELECT max(e.source_sequence) + 1 FROM events e
              WHERE e.attempt_id = t.attempt_id)
          FROM turns t
          WHERE t.session_id = ${sessionId}::uuid AND t.sequence = ${turn}`);
      }
    },

    /**
     * The talk's last answer, `words`, was given from the agent's notes of it,
     * and the notes are gone since: the post they rested on was deleted.
     */
    async answeredFromNotes(dm: Dm, words: string, { notesKept = false } = {}) {
      const post = {
        teamId: world.teamId,
        channelId: "C0ELSEWHERE",
        ts: world.nextTs(),
      };
      const first = await dm.writeOnWeb("what is new?");
      await createPostgresConversationReadToolStore(db).addDirectSources(
        first.turnId,
        [{ inputId: null, place: post }],
        [],
      );
      await dm.decided(first.turnId, "read of it elsewhere");
      const { topicId } = first.receipt;
      const folds = createPostgresTalkFoldStore(db);
      const { messages, readAt } = await folds.read(topicId, 50);
      if (!(await folds.add(topicId, { text: "notes", messages, readAt }))) {
        throw new Error("no notes");
      }
      const again = await dm.writeOnWeb("say it again?");
      await dm.decided(again.turnId, words);
      if (notesKept) return;
      await createPostgresSlackSourceMarkStore(db).markDeleted({
        ...post,
        workspaceId: world.workspaceId,
        at: new Date(),
      });
      if ((await folds.read(topicId, 50)).stretches.length > 0) {
        throw new Error("the notes are still there");
      }
    },

    /** A message written inside the thread's work itself. */
    saidInThread: (dm: Dm, sessionId: string, message: string) =>
      appendMessage(effects(dm).caller, sessionId, {
        idempotencyKey: crypto.randomUUID(),
        body: { message, mode: "enqueue" },
      }),
  };
}

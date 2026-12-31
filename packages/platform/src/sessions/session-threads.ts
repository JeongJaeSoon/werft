import type {
  ContinueSessionRequest,
  ContinueSessionResponse,
  PostSessionMessageRequest,
  PostSessionMessageResponse,
  ReadSessionConversationResponse,
  SessionId,
  ThreadRefusal,
} from "@werft-ai/contracts";
import {
  agentPrivateError,
  type Caller,
  NOT_FOUND,
  SessionServiceError,
  wouldAllow,
} from "../access-control/index.ts";
import { handedWorkError } from "./handed-work.ts";
import type { SessionThreadPlace } from "./ports/session-threads.ts";
import type { AcceptSessionInput } from "./ports/session-unit-of-work.ts";
import { carriedReads, carriedWords } from "./session-carry.ts";
import type { sessionReads } from "./session-reads.ts";
import { agentDeletedError } from "./session-refusals.ts";
import type { SessionServiceDeps } from "./session-service-deps.ts";
import { type sessionStart, ThreadContinued } from "./session-start.ts";
import { viewerFor } from "./session-viewer.ts";
import { sessionWorkClosed } from "./session-work.ts";

/** An ended thread and what was said in it, for the one that goes on from it. */
export type ThreadGoneOn = NonNullable<AcceptSessionInput["carry"]> & {
  thread: unknown;
};

type Refused = { reason: ThreadRefusal; giver?: SessionId };

const REFUSED_WORDS: Record<Exclude<ThreadRefusal, "handed_work">, string> = {
  no_conversation:
    "This session is no thread of a conversation you may write in; start a new session, or carry it on",
  slack_thread:
    "This session is a thread of a Slack channel; say more in that thread",
  preview:
    "A preview session is not gone on with; start a session of the agent",
};

const threadRefused = ({ reason, giver }: Refused) =>
  reason === "handed_work"
    ? handedWorkError().withDetails(giver ? { giver_session_id: giver } : {})
    : new SessionServiceError("FORBIDDEN", REFUSED_WORDS[reason], undefined, {
        reason_code: reason,
      });

/** A session as a thread of its conversation, and the threads next to it. */
export function sessionThreads(
  { reader, authorization, threads }: SessionServiceDeps,
  reads: ReturnType<typeof sessionReads>,
  { createSession }: ReturnType<typeof sessionStart>,
  appendMessage: (
    actor: Caller,
    sessionId: string,
    input: {
      idempotencyKey: string;
      body: PostSessionMessageRequest;
      traceContext?: string;
      timeZone?: string;
    },
  ) => Promise<PostSessionMessageResponse>,
) {
  const { turnsOf, answersIn } = carriedReads(reads);

  async function read(actor: Caller, sessionId: string) {
    const found = await reader.getSession(actor.ownerId, sessionId);
    if (found === null) throw NOT_FOUND();
    return found;
  }

  /** The conversation, as the caller sees it now; null for none they see. */
  async function placeFor(actor: Caller, sessionId: string) {
    const place = await threads?.placeOf(actor.ownerId, sessionId);
    return place &&
      (await wouldAllow(authorization, actor, "conversation.view", {
        kind: "conversation",
        id: place.conversationId,
      }))
      ? place
      : null;
  }

  async function refusedOf(
    actor: Caller,
    session: { id: string; preview: boolean },
    place: SessionThreadPlace | null,
  ): Promise<Refused | null> {
    const handed = await threads?.handedOf(session.id);
    if (handed) {
      return {
        reason: "handed_work",
        ...(handed.giver !== null && { giver: handed.giver }),
      };
    }
    if (session.preview) return { reason: "preview" };
    if (place?.kind === "channel") return { reason: "slack_thread" };
    return place !== null &&
      (await wouldAllow(authorization, actor, "conversation.post", {
        kind: "conversation",
        id: place.conversationId,
      }))
      ? null
      : { reason: "no_conversation" };
  }

  /**
   * What `error` leaves to do of a message `sessionId` did not take: go on in
   * a new thread where the session's work is closed, else refuse as it says.
   */
  async function goesOnFrom(actor: Caller, sessionId: string, error: unknown) {
    if (
      !(error instanceof SessionServiceError) ||
      error.code === "IDEMPOTENCY_CONFLICT" ||
      error.code === "BACKEND_UNAVAILABLE"
    ) {
      throw error;
    }
    const session = await read(actor, sessionId);
    const closed = sessionWorkClosed(session.admission_state);
    const place = await placeFor(actor, sessionId);
    const refused = await refusedOf(actor, session, place);
    if (refused !== null && (closed || refused.reason === "handed_work")) {
      throw threadRefused(refused);
    }
    if (!closed || place === null) throw error;
    if (session.agent === null) throw agentPrivateError();
    if (session.agent.archived) throw agentDeletedError();
    return { agentId: session.agent.id, place };
  }

  /** The ended `sessionId` as the next thread, asked for in `askedOf`, takes it. */
  async function goingOn(actor: Caller, sessionId: string, askedOf: string) {
    const { viewer } = await viewerFor(authorization, actor);
    const turns = await turnsOf(actor, sessionId);
    return {
      sessionId,
      turns: carriedWords(turns, await answersIn(actor, sessionId)),
      thread: { askedOf, viewer },
    };
  }

  return {
    /**
     * What the next session of a Slack thread starts with, as
     * `ThreadOpening.goesOnFrom`: `sessionId` is the thread's last one. Null
     * while its work is open, where nothing goes on from it, and for one the
     * caller may not see: the thread then starts anew, with nothing of it.
     */
    async endedInSlack(
      actor: Caller,
      sessionId: string,
    ): Promise<ThreadGoneOn | null> {
      try {
        const session = await reads
          .listTurns(actor, sessionId, { limit: 1 })
          .then(() => read(actor, sessionId));
        return !sessionWorkClosed(session.admission_state) ||
          session.preview ||
          (await threads?.handedOf(sessionId))
          ? null
          : await goingOn(actor, sessionId, sessionId);
      } catch (error) {
        if (error instanceof SessionServiceError && error.code === "NOT_FOUND")
          return null;
        throw error;
      }
    },

    /**
     * Says something in the thread a session is, whether or not its work
     * ended: the session takes it, or the thread that goes on from it does,
     * started here when the caller sees none. A later thread they may not see
     * takes nothing of theirs, and nothing answered says there is one.
     */
    async continueThread(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: ContinueSessionRequest;
        traceContext?: string;
        /** As `AppendMessageInput.timeZone`. */
        timeZone?: string;
      },
    ): Promise<ContinueSessionResponse> {
      let current = sessionId;
      for (;;) {
        // Whoever reads the session goes on from it.
        await reads.listTurns(actor, current, { limit: 1 });
        try {
          const taken = await appendMessage(actor, current, {
            ...input,
            body: { ...input.body, mode: "enqueue" },
          });
          return {
            session_id: current,
            turn_id: taken.turn_id,
            receipt_id: taken.receipt_id,
            created: false,
            not_carried: null,
          };
        } catch (error) {
          const { agentId, place } = await goesOnFrom(actor, current, error);
          const carry = await goingOn(actor, current, sessionId);
          try {
            const created = await createSession(actor, {
              ...input,
              body: {
                ...input.body,
                agent_id: agentId,
                remember_share_scope: false,
              },
              carry,
              talkId: place.conversationId,
              ...(place.kind === "dm" && {
                shareScope: "private" as const,
                parentConversationId: place.conversationId,
              }),
            });
            const links = await threads?.linksOf(
              created.session_id,
              carry.thread.viewer,
            );
            return {
              session_id: created.session_id,
              turn_id: created.turn_id,
              receipt_id: created.receipt_id,
              created: true,
              not_carried: links?.from?.notCarried ?? null,
            };
          } catch (failed) {
            // Someone else went on from it first.
            if (!(failed instanceof ThreadContinued)) throw failed;
            current = failed.sessionId;
          }
        }
      }
    },

    /**
     * The conversation a session is a thread of. For one the caller may not
     * see, the answer is that of a session no conversation asked for.
     */
    async readConversation(
      actor: Caller,
      sessionId: string,
    ): Promise<ReadSessionConversationResponse> {
      await reads.listTurns(actor, sessionId, { limit: 1 });
      const session = await read(actor, sessionId);
      const place = await placeFor(actor, sessionId);
      const { viewer } = await viewerFor(authorization, actor);
      const links =
        place === null ? null : await threads?.linksOf(sessionId, viewer);
      const refused = await refusedOf(actor, session, place);
      const stays =
        refused !== null || place === null || place.kind === "channel"
          ? true
          : await threads?.wordsStay(sessionId, place.kind);
      return {
        conversation: place && {
          id: place.conversationId,
          kind: place.kind,
          agent_id: place.agentId,
          topic_id: place.topicId,
          team: place.team,
          channel: place.channel,
        },
        continues: links?.from
          ? {
              session_id: links.from.sessionId,
              not_carried: links.from.notCarried,
            }
          : null,
        continued_by: links?.next ?? null,
        going_on: {
          refused: refused?.reason ?? null,
          giver_session_id: refused?.giver ?? null,
          not_carried: stays === false ? "audience" : null,
        },
      };
    },
  };
}

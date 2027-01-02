import {
  type ConversationId,
  type ConversationInputId,
  type ConversationTopicId,
  type ConversationTurnId,
  DEFAULT_USER_LOCALE,
  type MoveDmMessageRequest,
  type MoveDmMessageResponse,
  parseSessionId,
  type SessionId,
  type UserId,
  type UserLocale,
} from "@werft-ai/contracts";
import {
  type AuthorizationPolicy,
  type Caller,
  NOT_FOUND,
  requirePermitted,
  SessionServiceError,
} from "../access-control/index.ts";
import type { InterruptService, SessionService } from "../sessions/index.ts";
import type { SessionStops } from "../sessions/ports/session-stops.ts";
import type { InputFiles } from "../sessions/ports/session-unit-of-work.ts";
import type { ChannelReadGate } from "./channel-read-gate.ts";
import {
  REQUEST_DONE_WHEN,
  RETRYABLE_SESSION_CODES,
  taskTerms,
} from "./conversation-tasks.ts";
import type { EarlierWorkStore } from "./earlier-work.ts";
import type {
  DmTalkMessage,
  DmTalkReadStore,
} from "./ports/dm-talk-read-store.ts";
import type { ThreadPostTexts } from "./ports/thread-post-texts.ts";
import {
  EMPTY_SOURCE_SET,
  type SourcePlace,
  type StoredSourceSet,
  storedSourceSet,
} from "./source-sets.ts";
import { type TalkBefore, toldTalkBefore } from "./talk-before.ts";
import { type TalkToldStore, talkReading } from "./talk-told.ts";
import type { CarriedAuthors, ReadBefore } from "./text-authors.ts";

/** Where a message of the talk goes, and where it was. */
export type DmMove = {
  message: DmTalkMessage & { turnId: ConversationTurnId };
  messageId: ConversationInputId;
  /** Its post in Slack; null for one that is on the web alone. */
  post: SourcePlace | null;
  from: { topicId: ConversationTopicId; undoTurn: string | null } | null;
  /** The work that took it and the turn it became there; null for the talk. */
  to: { sessionId: SessionId; turn: string; opened: boolean } | null;
};

export interface DmMoveStore {
  /** The session a move opened under `key`; null for none. */
  madeSession(workspaceId: string, key: string): Promise<string | null>;
  /** The turn was cancelled before anything of it ran. */
  neverRan(sessionId: string, turn: string): Promise<boolean>;
  /** The turn already asked under `key` to undo a message; null for none. */
  undoAsked(asked: {
    workspaceId: string;
    sessionId: string;
    key: string;
  }): Promise<string | null>;
  /**
   * Whether the session's work stays stopped until a person speaks, who took
   * out what they had said since or not.
   */
  rests(sessionId: string): Promise<boolean>;
  /** The language the person reads in; null when they chose none. */
  localeOf(userId: UserId): Promise<UserLocale | null>;
  /**
   * Notes where the message is now: the thread's topic, or null for the talk.
   * `moved` once it is no longer as `message` says; nothing is noted then.
   */
  record(move: DmMove): Promise<ConversationTopicId | null | "moved">;
}

const QUOTED_CHARS = 200;

// Sent as the person's own message in the thread, which Slack shows too.
const UNDO: Record<
  UserLocale,
  {
    named: (words: string) => string;
    unnamed: string;
    ask: string;
    /** What of the rest of the work: it goes on, or it was stopped. */
    goOn: string;
    stayStopped: string;
  }
> = {
  ko: {
    named: (words) => `이 말은 이 스레드의 일이 아니라서 뺐습니다.\n> ${words}`,
    unnamed: "방금 이 스레드로 온 말 하나는 이 일이 아니라서 뺐습니다.",
    ask: "그 말 때문에 한 일이 있으면 되돌리고, 되돌리지 못하는 것은 무엇이 남는지 알려 주세요.",
    goOn: "나머지 일은 그대로 이어 가 주세요.",
    stayStopped: "나머지 일은 제가 다시 말할 때까지 멈춰 두세요.",
  },
  en: {
    named: (words) =>
      `I took this message out of the thread. It is not about this work.\n> ${words}`,
    unnamed:
      "I took one message out of this thread. It is not about this work.",
    ask: "Undo anything you did because of it, and tell me what is left if something cannot be undone.",
    goOn: "Go on with the rest as before.",
    stayStopped: "Leave the rest of the work stopped until I write again.",
  },
  ja: {
    named: (words) =>
      `このメッセージはこのスレッドの仕事ではないので外しました。\n> ${words}`,
    unnamed:
      "このスレッドに届いたメッセージを一つ、この仕事ではないので外しました。",
    ask: "そのために行ったことがあれば元に戻し、戻せないものは何が残るか教えてください。",
    goOn: "残りの仕事はそのまま続けてください。",
    stayStopped: "残りの仕事は、私がまた書き込むまで止めておいてください。",
  },
};

function undoRequest(
  locale: UserLocale | null,
  words: string | null,
  rests: boolean,
): string {
  const copy = UNDO[locale ?? DEFAULT_USER_LOCALE];
  const line = words?.replace(/\s+/gu, " ").trim() ?? "";
  const chars = [...line];
  const quoted =
    chars.length > QUOTED_CHARS
      ? `${chars.slice(0, QUOTED_CHARS).join("")}…`
      : line;
  const rest = rests ? copy.stayStopped : copy.goOn;
  return `${quoted === "" ? copy.unnamed : copy.named(quoted)}\n\n${copy.ask} ${rest}`;
}

const refused = (reason: string, message: string) =>
  new SessionServiceError("REVISION_CONFLICT", message, undefined, {
    reason_code: reason,
  });

/**
 * Moves a person's message of their DM between its threads and the talk. The
 * thread it goes to is given the words as they wrote them. In the one it
 * leaves, a turn that has not started is cancelled; one that has is stopped,
 * and the agent is asked to undo what it did for the message, and no more than
 * that where the work was stopped: it stays so until a person writes there.
 * Every step is
 * keyed by the message as it stood, so a move cut off half way is finished by
 * asking again.
 */
export function createDmMoves(deps: {
  authorization: AuthorizationPolicy;
  store: DmMoveStore;
  talks: Pick<DmTalkReadStore, "message" | "workOf">;
  postTexts: ThreadPostTexts;
  sessions: Pick<SessionService, "createSession" | "appendMessage">;
  stops: Pick<SessionStops, "cancelQueued">;
  interrupts: Pick<InterruptService, "interrupt">;
  talkBefore: TalkBefore;
  ownWordsBefore?: TalkBefore;
  earlier?: EarlierWorkStore;
  talk: TalkToldStore;
  channelReads: Pick<ChannelReadGate, "standing">;
  carriedAuthors: CarriedAuthors;
  /** `messageFilesAgain`; absent where the install keeps no files. */
  filesAgain?: (
    owner: { workspaceId: string; userId: UserId },
    ids: readonly string[],
  ) => Promise<string[]>;
}) {
  const { store, sessions, talks } = deps;

  async function filesOf(
    { workspaceId, userId }: { workspaceId: string; userId: UserId },
    { files = [] }: DmTalkMessage["message"],
  ): Promise<{ files?: InputFiles }> {
    if (files.length === 0 || deps.filesAgain === undefined) return {};
    const ids = await deps.filesAgain(
      { workspaceId, userId },
      files.map(({ id }) => id),
    );
    return ids.length === 0 ? {} : { files: { ids, ofInputs: true } };
  }

  async function wordsOf(
    workspaceId: string,
    { message, place }: DmTalkMessage,
  ): Promise<string | null> {
    if (message.source === "web") return message.body;
    if (message.slack === null || place.thread === null) return null;
    const { ts } = message.slack;
    const read = await deps.postTexts.texts({
      workspaceId,
      agentId: place.agentId,
      thread: place.thread,
      dm: place.dm,
      posts: [{ ts, sentAt: message.sent_at }],
    });
    const text = read.get(ts);
    return text?.state === "read" ? text.text : null;
  }

  /**
   * Takes the message's input back; the turn asked to undo it, if any was
   * needed, or `not_asked` where the work took no such message.
   */
  async function takeOut(
    caller: Caller,
    given: {
      workspaceId: string;
      sessionId: SessionId;
      turn: string;
      key: string;
      words: string | null;
      userId: UserId;
      readBefore: ReadBefore;
    },
  ): Promise<string | null | "not_asked"> {
    const { workspaceId, sessionId, turn, key } = given;
    const stopped = await deps.stops.cancelQueued({
      principal: caller,
      sessionId,
      idempotencyKey: key,
      turn,
    });
    if (stopped.outcome !== "cancelled") return null;
    if (await store.neverRan(sessionId, turn)) return null;
    try {
      if (stopped.runningTurnId !== null) {
        await deps.interrupts.interrupt(caller, sessionId, {
          idempotencyKey: key,
          body: { target_turn_id: stopped.runningTurnId },
          ofMessage: true,
        });
      }
      // What it says may differ by now: what was asked stands.
      const before = await store.undoAsked({ workspaceId, sessionId, key });
      if (before !== null) return before;
      const asked = await sessions.appendMessage(caller, sessionId, {
        idempotencyKey: key,
        body: {
          message: undoRequest(
            await store.localeOf(given.userId),
            given.words,
            await store.rests(sessionId),
          ),
          mode: "enqueue",
        },
        undoes: Number(turn),
        readBefore: given.readBefore,
      });
      return asked.turn_id;
    } catch (error) {
      // Work that takes no more input keeps what it did.
      if (
        !(error instanceof SessionServiceError) ||
        RETRYABLE_SESSION_CODES.has(error.code)
      ) {
        throw error;
      }
      return "not_asked";
    }
  }

  return {
    async move(
      caller: Caller,
      dm: {
        workspaceId: string;
        agentId: string;
        conversationId: ConversationId;
        userId: UserId;
        /** The agent's settings in use; null for one with none. */
        releaseId: string | null;
      },
      messageId: ConversationInputId,
      request: MoveDmMessageRequest,
    ): Promise<MoveDmMessageResponse> {
      const { workspaceId, conversationId } = dm;
      const own = { workspaceId, conversationId };
      const { from_topic_id: fromTopic, to } = request;
      const standing = await talks.message({ ...own, messageId });
      if (standing === null) throw NOT_FOUND();
      const { threads, turnId } = standing;
      const from = threads.find(({ topicId }) => topicId === fromTopic);
      if (fromTopic === null ? threads.length > 0 : from === undefined) {
        const there =
          to.kind === "thread" &&
          threads.some(({ topicId }) => topicId === to.topic_id);
        // Asked again after it was moved: what it asked for is so.
        if (there) return { topic_id: to.topic_id };
        if (to.kind === "talk" && threads.length === 0) {
          return { topic_id: null };
        }
        throw refused(
          "message_moved",
          "This message is no longer where it was moved from",
        );
      }
      if (turnId === null) {
        throw refused(
          "message_not_settled",
          "The agent has not settled yet where this message goes",
        );
      }
      const slack = standing.message.slack;
      const thread = standing.place.thread;
      const post =
        slack === null || thread === null ? null : { ...thread, ts: slack.ts };
      const words = await wordsOf(workspaceId, standing);
      const key = `dm-move:${messageId}:${standing.version}`;
      const sources = storedSourceSet({
        ...EMPTY_SOURCE_SET,
        direct: [
          standing.message.source === "web"
            ? { inputId: messageId, place: post }
            : { inputId: null, place: post },
        ],
      }) ?? { direct: [], inherited: [] };
      const asked = { inputId: messageId, topicId: standing.topicId };
      const readBefore = async (
        from: StoredSourceSet,
      ): Promise<ReadBefore> => ({
        sources: from,
        restsOn: from,
        standings: await deps.carriedAuthors(dm, from),
        asked,
      });

      const destination = async (): Promise<DmMove["to"]> => {
        if (to.kind === "talk") return null;
        if (words === null || words.trim() === "") {
          throw refused(
            "message_unreadable",
            "The text of this message could not be read",
          );
        }
        if (to.kind === "thread") {
          const sessionId = await talks.workOf({
            ...own,
            topicId: to.topic_id,
          });
          if (sessionId === null) throw NOT_FOUND();
          const taken = await sessions.appendMessage(caller, sessionId, {
            idempotencyKey: `${key}:${to.topic_id}`,
            body: { message: words, mode: "enqueue" },
            ...(await filesOf(dm, standing.message)),
            readBefore: await readBefore(sources),
          });
          return { sessionId, turn: taken.turn_id, opened: false };
        }
        const newKey = `${key}:new`;
        const made = await store.madeSession(workspaceId, newKey);
        if (made !== null) {
          return { sessionId: parseSessionId(made), turn: "1", opened: true };
        }
        await requirePermitted(deps.authorization, caller, "task.spawn", {
          kind: "conversation",
          id: conversationId,
        });
        if (dm.releaseId === null) {
          throw new SessionServiceError(
            "AGENT_NOT_RUNNABLE",
            "This agent has no settings in use",
            undefined,
            { reason_code: "no_active_settings" },
          );
        }
        const ask = { ...dm, topicId: standing.topicId, turnId };
        const { reads, ...known } = await talkReading(deps, {
          ...ask,
          requesterUserId: dm.userId,
          sources,
        });
        const { files } = await filesOf(dm, standing.message);
        const {
          talkBefore,
          sources: from,
          ...told
        } = await toldTalkBefore(deps, {
          ...ask,
          ...known,
          requesterUserId: dm.userId,
          reads,
          team: false,
          fileCount: files?.ids.length ?? 0,
        });
        const ids = [...(files?.ids ?? []), ...told.fileIds];
        const created = await sessions.createSession(caller, {
          idempotencyKey: newKey,
          body: { agent_release_id: dm.releaseId, message: words },
          task: taskTerms(words, {
            goal: words,
            doneWhen: REQUEST_DONE_WHEN,
            repository: null,
          }),
          shareScope: "private",
          parentConversationId: conversationId,
          ...(ids.length > 0 && { files: { ids, ofInputs: true } }),
          ...(told.staysPrivate && { staysPrivate: true }),
          ...(reads.elsewhere && {
            closedToGuests: { channels: reads.open ? reads.channels : [] },
          }),
          ...(told.closedToGuests && { closedToGuests: told.closedToGuests }),
          ...(reads.open && reads.found && { foundBySearch: reads.found }),
          ...(told.foundBySearch && { foundBySearch: told.foundBySearch }),
          readBefore: {
            ...(await readBefore(from ?? sources)),
            ...(talkBefore && { talkBefore }),
          },
        });
        return {
          sessionId: parseSessionId(created.session_id),
          turn: created.turn_id,
          opened: true,
        };
      };

      const goesTo = await destination();
      const undo =
        from === undefined || from.sessionId === null || from.turn === null
          ? null
          : await takeOut(caller, {
              workspaceId,
              sessionId: from.sessionId,
              turn: from.turn,
              key,
              words,
              userId: dm.userId,
              readBefore: await readBefore(sources),
            });
      const topic = await store.record({
        message: { ...standing, turnId },
        messageId,
        post,
        from:
          from === undefined
            ? null
            : {
                topicId: from.topicId,
                undoTurn: undo === "not_asked" ? null : undo,
              },
        to: goesTo,
      });
      if (topic === "moved") {
        throw refused(
          "message_moved",
          "This message was moved somewhere else meanwhile",
        );
      }
      return {
        topic_id: topic,
        ...(undo === "not_asked" && { undo_not_asked: true as const }),
      };
    },
  };
}

export type DmMoves = ReturnType<typeof createDmMoves>;

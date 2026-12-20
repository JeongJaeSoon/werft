import { createHash } from "node:crypto";
import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  type ConversationRuntimeTurn,
  type ConversationTopicId,
  type ConversationTurnId,
} from "@werft-ai/contracts";
import type { TopicRef, TopicTurnContexts } from "./context-assembler.ts";
import type { ConversationReadToolStore } from "./ports/conversation-read-tool-store.ts";
import { mergeSources, type SourceKey } from "./source-sets.ts";

type Seen = {
  topic: TopicRef;
  /** The topic's turn this process last handed out. */
  turnId: ConversationTurnId;
  /** The conversation's last admin delete when the turn was handed out; NaN when unread. */
  recordsDeletedAt: number | null;
  handedOutAt: number;
  /** Every source the topic's live session may hold, as far as it is known. */
  keys: SourceKey[];
  /** More than the set holds: what the session holds is not known whole. */
  overflow: boolean;
  /** Null while a turn of the topic is out. */
  endedAt: number | null;
  /**
   * What the turn's agent could read of its repositories when the turn was
   * handed out; "" for a turn given no repository read tool, null when that
   * could not be told.
   */
  repositoryReads: string | null;
  /**
   * SHA-256 of the instructions the topic's session was started from; null
   * when they could not be read or did not reach it.
   */
  instructions: string | null;
};

/** Logged when a new session starts without its agent's instructions. */
export const INSTRUCTIONS_LEFT_OUT_EVENT =
  "Conversation turn started without its agent's instructions";

const digestOf = (text: string) =>
  createHash("sha256").update(text).digest("hex");

/**
 * The control host's half of a topic session's lifetime, in this process's
 * memory: for each topic, what its live session may have read. When a
 * runtime takes a turn, the turn gets the context a new session would start
 * from, assembled then, and `keep` only when the topic's last turn ended
 * within the idle time, as the last of the topic's turns, and none of what
 * its session read was deleted since; what that turn's tools read is in its
 * row, as another API process may have served them. A turn given repository
 * read tools goes on only while its agent may read what it could when the
 * topic's last turn was handed out: a session that read a repository since
 * taken from the agent is not gone on in. Nor is one started from other
 * instructions than the agent has now, which is how an edit reaches an open
 * topic from its next turn. Whatever cannot be told is `drop`. A runtime
 * that holds no session of the topic starts anew either way, so this errs
 * only towards a new session.
 */
export function createTopicSessionChecks(deps: {
  contexts: Pick<
    TopicTurnContexts,
    "assemble" | "recordsDeletedAt" | "anyDeleted"
  >;
  turns: Pick<ConversationReadToolStore, "previousTurn">;
  /** The agent's instructions now; "" for none. */
  instructions?: (turn: ConversationRuntimeTurn) => Promise<string>;
  /**
   * What the agent of a turn given repository read tools may read now, as
   * one string. Absent, such a turn always starts anew.
   */
  repositoryReads?: (turn: ConversationRuntimeTurn) => Promise<string>;
  logger?: {
    warn(message: string, fields?: Record<string, unknown>): void;
  };
  now?: () => number;
  idleMs?: number;
}) {
  const now = deps.now ?? Date.now;
  const idleMs = deps.idleMs ?? CONVERSATION_TOPIC_SESSION_IDLE_MS;
  const seen = new Map<ConversationTopicId, Seen>();
  // The turn each topic has out, by the turn's id.
  const out = new Map<ConversationTurnId, ConversationTopicId>();

  // A turn that never reported is swept from when it was handed out.
  function sweep(at: number): void {
    for (const [topicId, entry] of seen) {
      if (at - (entry.endedAt ?? entry.handedOutAt) >= idleMs) {
        seen.delete(topicId);
        for (const [turnId, topic] of out)
          if (topic === topicId) out.delete(turnId);
      }
    }
  }

  // What the topic's live session holds, when it may go on; null when not.
  async function goesOnWith(
    entry: Seen | undefined,
    turnId: ConversationTurnId,
    recordsDeletedAt: number | null,
    repositoryReads: string | null,
    instructions: string | null,
  ): Promise<SourceKey[] | null> {
    // A turn still out is one that never reported: its session is gone.
    if (entry === undefined || entry.endedAt === null || entry.overflow) {
      return null;
    }
    // Null, unread either time, is equal to nothing.
    if (repositoryReads === null || repositoryReads !== entry.repositoryReads) {
      return null;
    }
    if (instructions === null || instructions !== entry.instructions) {
      return null;
    }
    // NaN, unread either time, is equal to nothing.
    if (recordsDeletedAt !== entry.recordsDeletedAt) return null;
    try {
      const before = await deps.turns.previousTurn({
        workspaceId: entry.topic.workspaceId,
        topicId: entry.topic.topicId,
        turnId,
      });
      // Another process handed out a later turn, which this one never saw.
      if (
        before === null ||
        before.turnId !== entry.turnId ||
        !before.ended ||
        before.overflow
      ) {
        return null;
      }
      const merged = mergeSources([entry.keys, before.sources]);
      if (merged.overflow) return null;
      const deleted = await deps.contexts.anyDeleted(
        entry.topic.workspaceId,
        merged.keys,
      );
      return deleted ? null : merged.keys;
    } catch {
      return null;
    }
  }

  return {
    /** The turn as the runtime is handed it, its topic's session checked now. */
    async handOut(
      turn: ConversationRuntimeTurn,
    ): Promise<ConversationRuntimeTurn> {
      const at = now();
      sweep(at);
      const topicId = turn.scope.topic_id;
      const topic: TopicRef = {
        workspaceId: turn.scope.workspace_id,
        agentId: turn.scope.agent_id,
        conversationId: turn.scope.conversation_id,
        topicId,
      };
      const entry = seen.get(topicId);
      const recordsDeletedAt = await deps.contexts
        .recordsDeletedAt(topic)
        .catch(() => Number.NaN);
      const repositoryReads =
        turn.repository_read_tools === undefined
          ? ""
          : await (deps.repositoryReads?.(turn) ?? Promise.resolve(null)).catch(
              () => null,
            );
      // Null when they could not be read.
      const instructions = await (
        deps.instructions?.(turn) ?? Promise.resolve("")
      ).catch(() => null);
      const digest = instructions === null ? null : digestOf(instructions);
      const held = await goesOnWith(
        entry,
        turn.turn_id,
        recordsDeletedAt,
        repositoryReads,
        digest,
      );
      const keep = held !== null;
      for (const [turnId, topic] of out)
        if (topic === topicId) out.delete(turnId);
      out.set(turn.turn_id, topicId);
      const assembled = await deps.contexts
        .assemble(topic, {
          instructions: instructions ?? "",
          current: {
            inputId: null,
            body: turn.input.text,
            sources: [],
            receivedAt: new Date(at),
          },
        })
        .catch(() => null);
      const fallback = assembled === null || assembled.outcome !== "assembled";
      if (instructions === null || (fallback && instructions !== "")) {
        deps.logger?.warn(INSTRUCTIONS_LEFT_OUT_EVENT, {
          workspace_id: topic.workspaceId,
          agent_id: topic.agentId,
          turn_id: turn.turn_id,
          reason:
            instructions === null
              ? "unread"
              : (assembled?.outcome ?? "context_unread"),
        });
      }
      if (fallback) {
        // Nothing read now is safe to start from but the turn's own input.
        seen.set(topicId, {
          topic,
          turnId: turn.turn_id,
          recordsDeletedAt,
          handedOutAt: at,
          keys: [],
          overflow: false,
          endedAt: null,
          repositoryReads,
          // A session started without them is not gone on in.
          instructions: instructions === "" ? digest : null,
        });
        return {
          ...turn,
          fresh_input: { ...turn.fresh_input, text: turn.input.text },
          topic_session: "drop",
        };
      }
      const merged = mergeSources([held ?? [], assembled.sources.keys]);
      const overflow = merged.overflow || assembled.sources.overflow;
      seen.set(topicId, {
        topic,
        turnId: turn.turn_id,
        recordsDeletedAt,
        handedOutAt: at,
        keys: merged.keys,
        overflow,
        endedAt: null,
        repositoryReads,
        instructions: digest,
      });
      return {
        ...turn,
        fresh_input: { ...turn.fresh_input, text: assembled.text },
        topic_session: keep && !overflow ? "keep" : "drop",
      };
    },

    /** How a turn handed out ended: a failed one leaves no session to go on in. */
    ended(turnId: ConversationTurnId, completed: boolean): void {
      const topicId = out.get(turnId);
      out.delete(turnId);
      const entry = topicId === undefined ? undefined : seen.get(topicId);
      if (topicId === undefined || entry === undefined) return;
      if (completed) entry.endedAt = now();
      else seen.delete(topicId);
    },

    /** Topics whose session may be alive, for a test or a gauge. */
    get size(): number {
      sweep(now());
      return seen.size;
    },
  };
}
export type TopicSessionChecks = ReturnType<typeof createTopicSessionChecks>;

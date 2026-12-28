import { createHash } from "node:crypto";
import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationRuntimeId,
  type ConversationRuntimeTurn,
  type ConversationTopicId,
  type ConversationTurnId,
  conversationFreshTextExcess,
  conversationInstructions,
  conversationInstructionsRoom,
} from "@werft-ai/contracts";
import type { TopicRef, TopicTurnContexts } from "./context-assembler.ts";
import { THREAD_ALONE, type TurnProgress } from "./conversation-read-tools.ts";
import type { ConversationReadToolStore } from "./ports/conversation-read-tool-store.ts";
import { mergeSources, type SourceKey } from "./source-sets.ts";
import { TALK_GOES_ON_WITH_SOURCES, type TalkTold } from "./talk-told.ts";

type Seen = {
  topic: TopicRef;
  /** The topic's turn this process last handed out. */
  turnId: ConversationTurnId;
  runtimeId: ConversationRuntimeId;
  /** The conversation's last admin delete when the turn was handed out; NaN when unread. */
  recordsDeletedAt: number | null;
  handedOutAt: number;
  /** Every source the topic's live session may hold, as far as it is known. */
  keys: SourceKey[];
  /** More than the set holds: what the session holds is not known whole. */
  overflow: boolean;
  /** The session holds the agent's notes of its DM, which list no sources. */
  notes: boolean;
  /** Null while a turn of the topic is out. */
  endedAt: number | null;
  /**
   * What the turn's agent could read of its repositories when the turn was
   * handed out; "" for a turn given no repository read tool, null when that
   * could not be told.
   */
  repositoryReads: string | null;
  /**
   * The digest of the instructions the topic's session holds; "" for none.
   * Unsure when the session may be one its runtime started anew without them.
   */
  instructions: { digest: string; sure: boolean };
  /** The session may hold what only an internal channel's turn is given. */
  internal: boolean;
  /** The `key` of the memory folders the session was started with; "" for none. */
  memory: string;
  /** The session may hold answers of its agent that its thread was not shown. */
  unposted: boolean;
  /** The tasks no turn of the session could read; it may hold any other. */
  unseen: TurnProgress["unseen"];
  /** When the session's first turn was handed out. */
  since: number;
};

/** How far the database's clock may be from this process's. */
const CLOCKS_APART_MS = 60_000;

/**
 * Whether everyone the turn answers may see each task the session may hold.
 * One made after the session's last turn ended is in none of it.
 */
function mayBeTold(
  entry: Seen & { endedAt: number },
  unseen: TurnProgress["unseen"],
): boolean {
  if (entry.unseen === "all") return true;
  if (unseen === "all") return false;
  const unread = new Set(entry.unseen.map(({ sessionId }) => sessionId));
  const madeSince = entry.endedAt + CLOCKS_APART_MS;
  return unseen.every(
    ({ sessionId, createdAt }) =>
      unread.has(sessionId) || createdAt.getTime() > madeSince,
  );
}

/** Logged when a new session could not be given its agent's instructions. */
export const INSTRUCTIONS_LEFT_OUT_EVENT =
  "Conversation turn started without its agent's instructions";

/**
 * Logged when a session goes on, but one its runtime started anew instead,
 * for its size, would be without its agent's instructions.
 */
export const INSTRUCTIONS_UNSURE_EVENT =
  "Conversation turn has no room for its agent's instructions if its session starts anew";

const digestOf = (instructions: string) =>
  instructions === ""
    ? ""
    : createHash("sha256").update(instructions).digest("hex");

/**
 * What a session that was `told` instructions is told of the ones now;
 * undefined for nothing. One that may not hold them is told them again.
 */
function instructionsNotice(
  told: Seen["instructions"],
  instructions: string,
): string | undefined {
  const same = told.digest === digestOf(instructions);
  if (same && told.sure) return undefined;
  if (instructions === "") {
    return "Your instructions as this agent were removed. Disregard the ones you were given before.";
  }
  return same || told.digest === ""
    ? conversationInstructions(instructions)
    : `Your instructions as this agent changed. These replace the ones you were given before:\n\n${instructions}`;
}

/**
 * The control host's half of a topic session's lifetime, in this process's
 * memory: for each topic, what its live session may have read. When a
 * runtime takes a turn, the turn gets the context a new session would start
 * from, assembled then, and `keep` only when the topic's last turn went to
 * the same runtime, ended within the idle time, and none of what its session
 * read was deleted since. What that turn's tools read is in its
 * row, as another API process may have served them. A turn given repository
 * read tools goes on only while its agent may read what it could when the
 * topic's last turn was handed out: a session that read a repository since
 * taken from the agent is not gone on in, nor is one of an internal channel
 * once the channel is no longer known to be, nor one of a turn handed other
 * folders of the agent's memory, nor one that may hold a task by a turn that
 * answers someone who may not see it. A session whose agent's
 * instructions changed since is told the new ones in the turn; it starts
 * anew only for a runtime that takes no such notice, or for one too long to
 * carry. Whatever cannot be told is `drop`. A runtime that holds no session of the
 * topic starts anew either way, so this errs only towards a new session.
 */
export function createTopicSessionChecks(deps: {
  contexts: Pick<
    TopicTurnContexts,
    "assemble" | "recordsDeletedAt" | "anyDeleted"
  >;
  turns: Pick<ConversationReadToolStore, "previousTurn">;
  /** The agent's instructions now; "" when it has none. */
  instructions: (turn: ConversationRuntimeTurn) => Promise<string>;
  /**
   * Lets each request of the turn be this large, before any is made. Absent,
   * instructions add nothing to a turn's bounds.
   */
  allowRequestBytes?: (
    turnId: ConversationTurnId,
    bytes: number,
  ) => Promise<unknown>;
  logger?: { warn(message: string, fields: Record<string, unknown>): void };
  /**
   * What the agent of a turn given repository read tools may read now, as
   * one string. Absent, such a turn always starts anew.
   */
  repositoryReads?: (turn: ConversationRuntimeTurn) => Promise<string>;
  /** What of its tasks the turn is told; unread, no more than its thread shows. */
  progress: (turnId: ConversationTurnId, since: Date) => Promise<TurnProgress>;
  /** What the turn is told of the time now. Absent, or unread, nothing. */
  clockNote?: (turnId: ConversationTurnId) => Promise<string>;
  /** Keeps what a DM's turn holds as it is handed out (`TalkToldStore.told`). */
  keepTold?: (
    turnId: ConversationTurnId,
    told: Pick<TalkTold, "sources" | "notes">,
  ) => Promise<void>;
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
    runtimeId: ConversationRuntimeId,
    recordsDeletedAt: number | null,
    repositoryReads: string | null,
    memory: string,
  ): Promise<SourceKey[] | null> {
    // A turn still out is one that never reported: its session is gone.
    if (entry === undefined || entry.endedAt === null || entry.overflow) {
      return null;
    }
    if (entry.runtimeId !== runtimeId) return null;
    if (entry.memory !== memory) return null;
    // Null, unread either time, is equal to nothing.
    if (repositoryReads === null || repositoryReads !== entry.repositoryReads) {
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
      // The channel may have been judged internal only while that turn ran.
      entry.internal ||= before.readInternal;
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
    /**
     * The turn as the runtime is handed it, its topic's session checked now.
     * It carries its memory folder already, if it is handed one.
     */
    async handOut(
      leased: ConversationRuntimeTurn,
      runtimeId: ConversationRuntimeId,
      /** The runtime reads `instructions_notice` in a turn. */
      takesInstructionsNotice: boolean,
      /** The runtime reads `instructions_bytes` in a turn. */
      takesInstructionsBytes = false,
    ): Promise<ConversationRuntimeTurn> {
      const at = now();
      sweep(at);
      const since = seen.get(leased.scope.topic_id)?.since ?? at;
      const { threadOnly, leftOut, unseen } = await deps
        .progress(leased.turn_id, new Date(since - CLOCKS_APART_MS))
        .catch(() => THREAD_ALONE);
      const turn: ConversationRuntimeTurn = {
        ...leased,
        ...(leftOut.length === 0 ? {} : { left_out_tools: [...leftOut] }),
      };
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
      const memory = turn.memory_folders?.key ?? "";
      const held = await goesOnWith(
        entry,
        turn.turn_id,
        runtimeId,
        recordsDeletedAt,
        repositoryReads,
        memory,
      );
      // Measured on the text read here, never on what the runtime says. A
      // permit that cannot be raised for them leaves them unread.
      let room = 0;
      const instructions = await deps
        .instructions(turn)
        .then(async (text) => {
          const adds = conversationInstructionsRoom(text);
          if (takesInstructionsBytes && deps.allowRequestBytes && adds > 0) {
            await deps.allowRequestBytes(
              turn.turn_id,
              CONVERSATION_TOPIC_SESSION_MAX_BYTES + adds,
            );
            room = adds;
          }
          return text;
        })
        .catch(() => null);
      const notice =
        instructions === null || entry === undefined
          ? undefined
          : instructionsNotice(entry.instructions, instructions);
      for (const [turnId, topic] of out)
        if (topic === topicId) out.delete(turnId);
      out.set(turn.turn_id, topicId);
      const clock = await deps.clockNote?.(turn.turn_id).catch(() => undefined);
      // Told in the turn's own words' place, which is bounded: words that
      // leave no room for it start a session anew, whose text has some.
      const timed =
        clock === undefined
          ? turn.input.text
          : `${clock}\n\n${turn.input.text}`;
      const timedFits = timed.length <= CONVERSATION_TURN_TEXT_MAX;
      const input = timedFits ? { ...turn.input, text: timed } : turn.input;
      const assembled = await deps.contexts
        .assemble(topic, {
          instructions: instructions ?? "",
          turnId: turn.turn_id,
          threadOnly,
          room,
          ...(clock === undefined ? {} : { clock }),
          current: {
            inputId: null,
            body: turn.input.text,
            sources: [],
            receivedAt: new Date(at),
          },
        })
        .catch(() => null);
      const internal = assembled?.outcome === "assembled" && assembled.internal;
      const maySeeWhatItHolds =
        entry !== undefined &&
        entry.endedAt !== null &&
        mayBeTold({ ...entry, endedAt: entry.endedAt }, unseen);
      const dm = assembled?.outcome === "assembled" ? assembled.dm : null;
      const mergedWith = (keys: SourceKey[]) =>
        assembled?.outcome === "assembled"
          ? mergeSources([keys, assembled.sources.keys])
          : null;
      const goingOn = held === null ? null : mergedWith(held);
      const keep =
        held !== null &&
        // Started anew before work opened from it could not be told of it all.
        (dm === null ||
          (goingOn?.keys.length ?? 0) <= TALK_GOES_ON_WITH_SOURCES) &&
        instructions !== null &&
        timedFits &&
        (notice === undefined ||
          (takesInstructionsNotice &&
            conversationFreshTextExcess(notice, room) <= 0)) &&
        (internal || entry?.internal !== true) &&
        !(threadOnly && entry?.unposted === true) &&
        maySeeWhatItHolds;
      const merged = keep ? goingOn : mergedWith([]);
      const overflow =
        merged?.overflow === true ||
        (assembled?.outcome === "assembled" && assembled.sources.overflow);
      const goesOn = keep && merged !== null && !overflow;
      const without =
        instructions === null
          ? "unread"
          : instructions === ""
            ? null
            : conversationFreshTextExcess(
                  conversationInstructions(instructions),
                  room,
                ) > 0
              ? "too_long"
              : assembled?.outcome !== "assembled"
                ? "no_context"
                : assembled.instructionsLeftOut
                  ? "no_room"
                  : null;
      // Ones too long for any turn were logged as the session started.
      if (without !== null && !(goesOn && without === "too_long")) {
        deps.logger?.warn(
          goesOn ? INSTRUCTIONS_UNSURE_EVENT : INSTRUCTIONS_LEFT_OUT_EVENT,
          {
            workspace_id: topic.workspaceId,
            agent_id: topic.agentId,
            conversation_turn_id: turn.turn_id,
            reason: without,
          },
        );
      }
      if (merged === null || assembled?.outcome !== "assembled") {
        // Nothing read now is safe to start from but the turn's own input.
        seen.set(topicId, {
          topic,
          turnId: turn.turn_id,
          runtimeId,
          recordsDeletedAt,
          handedOutAt: at,
          keys: [],
          overflow: false,
          notes: false,
          endedAt: null,
          repositoryReads,
          instructions: { digest: "", sure: true },
          // Not told here, and its tools may still read as in an internal one.
          internal: true,
          memory,
          unposted: !threadOnly,
          unseen,
          since: at,
        });
        return {
          ...turn,
          input,
          fresh_input: { ...turn.fresh_input, text: timed },
          topic_session: "drop",
        };
      }
      const notes = dm?.notes === true || (goesOn && entry?.notes === true);
      if (dm !== null) {
        // Not kept, the turn is taken to have held anything.
        await deps
          .keepTold?.(turn.turn_id, {
            sources: { direct: [], inherited: merged.keys, overflow },
            notes,
          })
          .catch(() => undefined);
      }
      seen.set(topicId, {
        topic,
        turnId: turn.turn_id,
        runtimeId,
        recordsDeletedAt,
        handedOutAt: at,
        keys: merged.keys,
        overflow,
        notes,
        endedAt: null,
        repositoryReads,
        // Left out for this turn's input alone, they are told in the next
        // turn; too long for any turn, they never are. A session that goes on
        // holds them, unless its runtime starts one anew for its size.
        instructions:
          instructions === null || (without === "no_room" && !goesOn)
            ? { digest: "", sure: true }
            : { digest: digestOf(instructions), sure: without !== "no_room" },
        internal,
        memory,
        // One gone on with by a turn told less held no more itself.
        unposted: !threadOnly,
        unseen,
        since: goesOn ? since : at,
      });
      return {
        ...turn,
        input,
        fresh_input: { ...turn.fresh_input, text: assembled.text },
        topic_session: goesOn ? "keep" : "drop",
        ...(room > 0 ? { instructions_bytes: room } : {}),
        ...(goesOn && notice !== undefined
          ? { instructions_notice: notice }
          : {}),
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

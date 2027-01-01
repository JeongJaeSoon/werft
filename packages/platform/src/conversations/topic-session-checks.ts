import { createHash } from "node:crypto";
import {
  CONVERSATION_TOPIC_SESSION_IDLE_MS,
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  CONVERSATION_TURN_TEXT_MAX,
  type ConversationRuntimeId,
  type ConversationRuntimeTurn,
  type ConversationTurnId,
  conversationFreshTextExcess,
  conversationInstructions,
  conversationInstructionsRoom,
} from "@werft-ai/contracts";
import { saidInTeamTalk, teamTalkInstructions } from "./agent-words.ts";
import type { TopicRef, TopicTurnContexts } from "./context-assembler.ts";
import { THREAD_ALONE, type TurnProgress } from "./conversation-read-tools.ts";
import { createMemoryTopicSessionLedger } from "./memory-topic-session-ledger.ts";
import type { ConversationReadToolStore } from "./ports/conversation-read-tool-store.ts";
import type {
  TopicSessionEntry,
  TopicSessionLedger,
} from "./ports/topic-session-ledger.ts";
import { mergeSources, type SourceKey } from "./source-sets.ts";
import {
  TALK_GOES_ON_WITH_SOURCES,
  type TalkHeld,
  tellsMoreThan,
} from "./talk-told.ts";

/** How far the database's clock may be from this process's. */
const CLOCKS_APART_MS = 60_000;

/**
 * Whether everyone the turn answers may see each task the session may hold.
 * One made after the session's last turn ended is in none of it.
 */
function mayBeTold(
  held: Pick<TopicSessionEntry, "unseen"> & { endedAt: Date },
  unseen: TurnProgress["unseen"],
): boolean {
  if (held.unseen === "all") return true;
  if (unseen === "all") return false;
  const unread = new Set(held.unseen.map(({ sessionId }) => sessionId));
  const madeSince = held.endedAt.getTime() + CLOCKS_APART_MS;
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

/**
 * Logged when a topic's session could not be read or kept in its ledger: the
 * topic's next turn starts anew.
 */
export const TOPIC_SESSION_LEDGER_FAILED_EVENT =
  "Conversation topic session ledger failed";

const digestOf = (text: string) =>
  text === "" ? "" : createHash("sha256").update(text).digest("hex");

/**
 * What a session that was `told` instructions is told of the ones now;
 * undefined for nothing. One that may not hold them is told them again.
 */
function instructionsNotice(
  told: TopicSessionEntry["instructions"],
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
 * The control host's half of a topic session's lifetime: for each topic, what
 * its live session may have read, in a ledger every API process shares. When a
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
 * answers someone who may not see it, nor one told of the agent's other work
 * where someone from outside the company reads now. A session whose agent's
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
  /** Absent, one in this process's memory. */
  ledger?: TopicSessionLedger;
  /**
   * Told of each turn that starts anew because another runtime than the one
   * that took it holds the topic's session.
   */
  moved?: () => void;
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
  /**
   * Whether someone from outside the company may read what the turn answers;
   * true when that cannot be told.
   */
  outsidersRead: (turnId: ConversationTurnId) => Promise<boolean>;
  /** What the turn is told of the time now. Absent, or unread, nothing. */
  clockNote?: (turnId: ConversationTurnId) => Promise<string>;
  /** Who wrote what the turn answers, in a team's talk; null for any other turn. */
  teamTalk?: (
    turnId: ConversationTurnId,
  ) => Promise<{ writer: string | null } | null>;
  /** Keeps what a DM's turn holds as it is handed out (`TalkToldStore.told`). */
  keepTold?: (turnId: ConversationTurnId, held: TalkHeld) => Promise<void>;
  now?: () => number;
  idleMs?: number;
}) {
  const now = deps.now ?? Date.now;
  const idleMs = deps.idleMs ?? CONVERSATION_TOPIC_SESSION_IDLE_MS;
  const ledger = deps.ledger ?? createMemoryTopicSessionLedger();

  // What the topic's live session holds, when it may go on; null when not.
  async function goesOnWith(
    entry: Awaited<ReturnType<TopicSessionLedger["read"]>>,
    workspaceId: string,
    turnId: ConversationTurnId,
    runtimeId: ConversationRuntimeId,
    basis: string | null,
    at: number,
  ): Promise<
    | (TopicSessionEntry & {
        keys: SourceKey[];
        endedAt: Date;
        /** The session holds the agent's notes of its DM, which list no sources. */
        notes: boolean;
      })
    | null
  > {
    // A turn never reported, or that failed, leaves no session to go on in.
    if (entry === null || entry.endedAt === null) return null;
    if (at - entry.endedAt.getTime() >= idleMs) return null;
    if (entry.runtimeId !== runtimeId) {
      deps.moved?.();
      return null;
    }
    // Null, unread now, is equal to nothing.
    if (basis !== entry.basis) return null;
    try {
      const before = await deps.turns.previousTurn({
        workspaceId,
        topicId: entry.topicId,
        turnId,
      });
      // A later turn was handed out and is not in the ledger.
      if (
        before === null ||
        before.turnId !== entry.turnId ||
        !before.ended ||
        before.overflow
      ) {
        return null;
      }
      const toldWork = entry.toldWork || before.toldWork;
      if (toldWork && (await deps.outsidersRead(turnId))) return null;
      const merged = mergeSources([entry.keys, before.sources]);
      if (merged.overflow) return null;
      const deleted = await deps.contexts.anyDeleted(workspaceId, merged.keys);
      // The channel may have been judged internal only while that turn ran.
      const internal = entry.internal || before.readInternal;
      return deleted
        ? null
        : {
            ...entry,
            endedAt: entry.endedAt,
            keys: merged.keys,
            internal,
            notes: before.toldNotes,
            toldWork,
          };
    } catch {
      return null;
    }
  }

  // Whatever fails here, the topic's next turn finds no entry of its last
  // turn, and starts anew.
  const failed = (topic: TopicRef, error: unknown) => {
    deps.logger?.warn(TOPIC_SESSION_LEDGER_FAILED_EVENT, {
      workspace_id: topic.workspaceId,
      agent_id: topic.agentId,
      topic_id: topic.topicId,
      error,
    });
    return null;
  };
  const keepEntry = (
    topic: TopicRef,
    entry: Omit<TopicSessionEntry, "topicId" | "basis"> & {
      basis: string | null;
    },
    /** What the session holds is known whole. */
    whole: boolean,
  ) => {
    const { basis } = entry;
    return (
      whole && basis !== null
        ? ledger.write({ ...entry, topicId: topic.topicId, basis })
        : ledger.forget(topic.topicId)
    ).catch((error) => failed(topic, error));
  };

  return {
    /**
     * The turn as the runtime is handed it, its topic's session checked now.
     * It carries its memory folder already, if it is handed one.
     */
    async handOut(
      turn: ConversationRuntimeTurn,
      runtimeId: ConversationRuntimeId,
      /** The runtime reads `instructions_notice` in a turn. */
      takesInstructionsNotice: boolean,
      /** The runtime reads `instructions_bytes` in a turn. */
      takesInstructionsBytes = false,
    ): Promise<ConversationRuntimeTurn> {
      const at = now();
      const topicId = turn.scope.topic_id;
      const topic: TopicRef = {
        workspaceId: turn.scope.workspace_id,
        agentId: turn.scope.agent_id,
        conversationId: turn.scope.conversation_id,
        topicId,
      };
      const entry = await ledger
        .read(topicId)
        .catch((error) => failed(topic, error));
      const since = entry?.since ?? new Date(at);
      const { threadOnly, unseen } = await deps
        .progress(turn.turn_id, new Date(since.getTime() - CLOCKS_APART_MS))
        .catch(() => THREAD_ALONE);
      const recordsDeletedAt = await deps.contexts
        .recordsDeletedAt(topic)
        .catch(() => Number.NaN);
      const repositoryReads =
        turn.repository_read_tools === undefined
          ? ""
          : await (deps.repositoryReads?.(turn) ?? Promise.resolve(null)).catch(
              () => null,
            );
      // A session goes on only while the conversation's last owner delete,
      // what its agent may read of its repositories and its memory folders
      // stay as they were. Null when one cannot be told: equal to nothing.
      const basis =
        Number.isNaN(recordsDeletedAt) || repositoryReads === null
          ? null
          : digestOf(
              JSON.stringify([
                recordsDeletedAt,
                repositoryReads,
                turn.memory_folders?.key ?? "",
              ]),
            );
      const held = await goesOnWith(
        entry,
        topic.workspaceId,
        turn.turn_id,
        runtimeId,
        basis,
        at,
      );
      // Measured on the text read here, never on what the runtime says. A
      // permit that cannot be raised for them leaves them unread.
      let room = 0;
      // Not known, the words go as they were written.
      const inTeam =
        (await deps.teamTalk?.(turn.turn_id).catch(() => null)) ?? null;
      const said =
        inTeam === null
          ? turn.input.text
          : saidInTeamTalk(inTeam.writer, turn.input.text);
      const instructions = await deps
        .instructions(turn)
        .then((text) => (inTeam === null ? text : teamTalkInstructions(text)))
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
        instructions === null || entry === null
          ? undefined
          : instructionsNotice(entry.instructions, instructions);
      const clock = await deps.clockNote?.(turn.turn_id).catch(() => undefined);
      // Told in the turn's own words' place, which is bounded: words that
      // leave no room for it start a session anew, whose text has some.
      const timed = clock === undefined ? said : `${clock}\n\n${said}`;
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
            body: said,
            sources: [],
            receivedAt: new Date(at),
          },
        })
        .catch(() => null);
      const internal = assembled?.outcome === "assembled" && assembled.internal;
      const talk = assembled?.outcome === "assembled" ? assembled.talk : null;
      const mergedWith = (keys: SourceKey[]) =>
        assembled?.outcome === "assembled"
          ? mergeSources([keys, assembled.sources.keys])
          : null;
      const goingOn = held === null ? null : mergedWith(held.keys);
      const keep =
        held !== null &&
        // Started anew before work opened from it could not be told of it all.
        (talk === null ||
          (goingOn?.keys.length ?? 0) <= TALK_GOES_ON_WITH_SOURCES) &&
        instructions !== null &&
        timedFits &&
        (notice === undefined ||
          (takesInstructionsNotice &&
            conversationFreshTextExcess(notice, room) <= 0)) &&
        (internal || !held.internal) &&
        !(threadOnly && held.unposted) &&
        mayBeTold(held, unseen);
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
        await keepEntry(
          topic,
          {
            turnId: turn.turn_id,
            runtimeId,
            handedOutAt: new Date(at),
            keys: [],
            basis,
            instructions: { digest: "", sure: true },
            // Not told here, and its tools may still read as in an internal one.
            internal: true,
            toldWork: false,
            unposted: !threadOnly,
            unseen,
            since: new Date(at),
          },
          true,
        );
        return {
          ...turn,
          input,
          fresh_input: { ...turn.fresh_input, text: timed },
          topic_session: "drop",
        };
      }
      if (talk !== null) {
        // Not kept, the turn is taken to have held anything.
        await deps
          .keepTold?.(turn.turn_id, {
            sources: { direct: [], inherited: merged.keys, overflow },
            notes:
              talk.notes ||
              tellsMoreThan(merged.keys, talk.said) ||
              (goesOn && held?.notes === true),
            work: talk.work,
          })
          .catch(() => undefined);
      }
      await keepEntry(
        topic,
        {
          turnId: turn.turn_id,
          runtimeId,
          handedOutAt: new Date(at),
          keys: merged.keys,
          basis,
          // Left out for this turn's input alone, they are told in the next
          // turn; too long for any turn, they never are. A session that goes on
          // holds them, unless its runtime starts one anew for its size.
          instructions:
            instructions === null || (without === "no_room" && !goesOn)
              ? { digest: "", sure: true }
              : { digest: digestOf(instructions), sure: without !== "no_room" },
          internal,
          toldWork: goesOn && held.toldWork,
          // One gone on with by a turn told less held no more itself.
          unposted: !threadOnly,
          unseen,
          since: goesOn ? since : new Date(at),
        },
        !overflow,
      );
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
      ledger.ended?.(turnId, completed, new Date(now()));
    },
  };
}
export type TopicSessionChecks = ReturnType<typeof createTopicSessionChecks>;

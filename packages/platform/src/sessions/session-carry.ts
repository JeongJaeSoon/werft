import {
  addEventText,
  type CarrySessionRequest,
  type CreateSessionResponse,
  eventText,
  type ListCarriedTurnsResponse,
  PAGE_LIMIT_MAX,
  type SseEvent,
  type TurnSummary,
} from "@werft-ai/contracts";
import {
  agentPrivateError,
  type Caller,
  NOT_FOUND,
  reasonCodeOf,
  SessionServiceError,
} from "../access-control/index.ts";
import type { CarriedTurn } from "./ports/session-unit-of-work.ts";
import type { sessionReads } from "./session-reads.ts";
import { agentDeletedError } from "./session-refusals.ts";
import type { SessionServiceDeps } from "./session-service-deps.ts";
import type { sessionStart } from "./session-start.ts";
import { viewerFor } from "./session-viewer.ts";

const EVENT_PAGE_BYTES = 4 * 1024 * 1024;

/** What a person wrote of the turn; null where the platform or an agent did. */
function askedIn(turn: TurnSummary): string | null {
  const { requester } = turn;
  if (
    turn.routine !== null ||
    requester?.carried === true ||
    requester?.by_agent === true ||
    requester?.kind === "agent" ||
    // One from before a requester was recorded tells by its surface alone.
    (requester === null && turn.channel === null)
  ) {
    return null;
  }
  const text =
    turn.person_message === undefined ? turn.message : turn.person_message;
  return text?.trim() ? text : null;
}

/** The turns an event says may have lost some of their own; none for others. */
function lostTurns(data: unknown): readonly string[] {
  const { subtype, turn_ids } = (data ?? {}) as {
    subtype?: unknown;
    turn_ids?: readonly string[];
  };
  return subtype === "archived_events_lost" ? (turn_ids ?? []) : [];
}

/**
 * The words of a session that one carrying it on takes, oldest first: what
 * people wrote and the agent answered, as `turns` and `events` show them to
 * whoever carries it on. Left out are tool calls and what they returned, a
 * subagent's words, what the platform wrote, input nobody has begun on, and a
 * turn whose message was deleted. A turn whose answer may have been in a lost
 * file says so: it is not one the agent left without an answer.
 */
export function carriedWords(
  turns: readonly TurnSummary[],
  events: Iterable<SseEvent>,
): CarriedTurn[] {
  const answers = new Map<string, string[]>();
  const lost = new Set<string>();
  for (const { event, data } of events) {
    for (const id of lostTurns(data.data)) lost.add(id);
    if (event !== "assistant" || data.turn_id == null) continue;
    const own = data.data as { parent_tool_use_id?: unknown } | null;
    if (own?.parent_tool_use_id != null) continue;
    if (!eventText(data.data)?.trim()) continue;
    const said = answers.get(data.turn_id) ?? [];
    addEventText(said, data.data);
    answers.set(data.turn_id, said);
  }
  return turns
    .filter((turn) => turn.source_deleted_at === null && turn.started_at)
    .map((turn) => ({
      turn: Number(turn.turn_id),
      asked: askedIn(turn),
      askedBy: turn.created_by?.display_name ?? turn.requester?.name ?? null,
      answered: answers.get(turn.turn_id)?.join("\n\n") ?? null,
      answerLost: lost.has(turn.turn_id),
    }))
    .filter(
      ({ asked, answered, answerLost }) =>
        asked !== null || answered !== null || answerLost,
    );
}

/** What `carriedWords` is made of, as whoever carries the session on reads it. */
export function carriedReads({
  listTurns,
  readEvents,
}: Pick<ReturnType<typeof sessionReads>, "listTurns" | "readEvents">) {
  async function turnsOf(actor: Caller, sessionId: string) {
    const turns: TurnSummary[] = [];
    let cursor: string | null | undefined;
    do {
      const page = await listTurns(actor, sessionId, {
        limit: PAGE_LIMIT_MAX,
        ...(cursor ? { cursor } : {}),
      });
      turns.push(...page.items);
      cursor = page.next_cursor;
    } while (cursor);
    return turns;
  }

  async function answersIn(actor: Caller, sessionId: string) {
    const answers: SseEvent[] = [];
    let after: string | undefined;
    for (;;) {
      const page = await readEvents(actor, sessionId, {
        limit: PAGE_LIMIT_MAX,
        maxBytes: EVENT_PAGE_BYTES,
        ...(after === undefined ? {} : { after }),
      });
      answers.push(
        ...page.items.filter(
          ({ event, data }) =>
            event === "assistant" || lostTurns(data.data).length > 0,
        ),
      );
      after = page.items.at(-1)?.id;
      if (!page.more || after === undefined) return answers;
    }
  }

  return { turnsOf, answersIn };
}

/** Carrying a session on in a new one: its words go along and nothing else. */
export function sessionCarry(
  {
    authorization,
    reader,
  }: Pick<SessionServiceDeps, "authorization" | "reader">,
  reads: ReturnType<typeof sessionReads>,
  { createSession }: ReturnType<typeof sessionStart>,
) {
  const { listTurns } = reads;
  const { turnsOf, answersIn } = carriedReads(reads);

  /** The refusal, saying no more of where the session came from than a read. */
  async function refusalTold(
    actor: Caller,
    sessionId: string,
    refusal: unknown,
  ): Promise<unknown> {
    if (
      !(refusal instanceof SessionServiceError) ||
      reasonCodeOf(refusal.details) !== "private_channel"
    ) {
      return refusal;
    }
    const { viewer } = await viewerFor(authorization, actor);
    const read = await reader.getSession(actor.ownerId, sessionId, viewer);
    return read?.carry_on
      ? refusal
      : new SessionServiceError(
          "FORBIDDEN",
          "This session is not carried on elsewhere",
        );
  }

  return {
    async carrySession(
      actor: Caller,
      sessionId: string,
      input: {
        idempotencyKey: string;
        body: CarrySessionRequest;
        traceContext?: string;
        /** As `AppendMessageInput.timeZone`. */
        timeZone?: string;
      },
    ): Promise<CreateSessionResponse> {
      const turns = await turnsOf(actor, sessionId);
      const source = await reader.getSession(actor.ownerId, sessionId);
      if (source === null) throw NOT_FOUND();
      if (source.agent === null) throw agentPrivateError();
      if (source.agent.archived) throw agentDeletedError();
      return createSession(actor, {
        ...input,
        carry: {
          sessionId: source.id,
          turns: carriedWords(turns, await answersIn(actor, sessionId)),
        },
        body: {
          agent_id: source.agent.id,
          message: input.body.message,
          share_scope: input.body.share_scope ?? "private",
          remember_share_scope: false,
        },
      }).catch(async (refusal: unknown) => {
        throw await refusalTold(actor, sessionId, refusal);
      });
    },

    /** What `carrySession` would take along now, as it would be read there. */
    async previewCarry(
      actor: Caller,
      sessionId: string,
    ): Promise<ListCarriedTurnsResponse> {
      const turns = await turnsOf(actor, sessionId);
      const said = carriedWords(turns, await answersIn(actor, sessionId));
      return {
        items: await reader.carriedTurns(actor.ownerId, sessionId, said),
      };
    },

    async listCarriedTurns(
      actor: Caller,
      sessionId: string,
    ): Promise<ListCarriedTurnsResponse> {
      // Whoever may read the session's turns reads what it carries on.
      await listTurns(actor, sessionId, { limit: 1 });
      return { items: await reader.carriedTurns(actor.ownerId, sessionId) };
    },
  };
}

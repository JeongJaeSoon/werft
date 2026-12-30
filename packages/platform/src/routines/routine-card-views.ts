import type {
  ListRoutineCardsQuery,
  ListRoutineCardsResponse,
  PressRoutineCardResponse,
  RoutineCardView,
} from "@werft-ai/contracts";
import {
  type Caller,
  NOT_FOUND,
  SessionServiceError,
} from "../access-control/index.ts";
import {
  type RoutineCard,
  type RoutineCardStore,
  type RoutineWords,
  routineCardAfter,
} from "./ports/routine-card-store.ts";
import type { RoutineCards } from "./routine-cards.ts";

const wordsView = (words: RoutineWords): RoutineCardView["after"] => ({
  name: words.name,
  instructions: words.instructions,
  schedule: words.schedule as RoutineCardView["after"]["schedule"],
  time_zone: words.timeZone,
});

const notFound = (error: unknown) =>
  error instanceof SessionServiceError && error.code === "NOT_FOUND";

/**
 * The cards of a session or a conversation, for whoever reads it in the
 * console: they are listed there, and pressed there, by nobody else.
 */
export function createRoutineCardViews(deps: {
  cards: Pick<RoutineCardStore, "find" | "listOf">;
  press: RoutineCards["press"];
  /** Rejects with NOT_FOUND where the caller may not read the place. */
  readable(
    caller: Caller,
    place: { sessionId: string } | { topicId: string; agentId: string },
  ): Promise<void>;
  /** The channel as the caller may be told it now; null when they may not. */
  channelNamed(
    caller: Caller,
    agentId: string,
    channelId: string,
  ): Promise<{ name: string } | null>;
}) {
  const viewOf = async (
    caller: Caller,
    card: RoutineCard,
  ): Promise<RoutineCardView> => {
    const channel = await deps.channelNamed(
      caller,
      card.agentId,
      card.channelId,
    );
    return {
      id: card.id,
      agent_id: card.agentId,
      act: card.act,
      routine_id: card.routineId,
      version: card.version,
      state: card.state,
      before: card.before && wordsView(card.before),
      after: wordsView(routineCardAfter(card)),
      channel_id: channel === null ? null : card.channelId,
      channel_name: channel?.name ?? null,
      in_thread: card.threadTs !== null,
      asked_in:
        "sessionId" in card.place
          ? { turn_sequence: card.place.turnSequence }
          : { turn_id: card.place.turnId },
      decided_by_user_id: card.decidedByUserId,
      decided_at: card.decidedAt?.toISOString() ?? null,
    };
  };

  const readableCard = (caller: Caller, { place, agentId }: RoutineCard) =>
    deps.readable(
      caller,
      "sessionId" in place
        ? { sessionId: place.sessionId }
        : { topicId: place.topicId, agentId },
    );

  return {
    async list(
      caller: Caller,
      query: ListRoutineCardsQuery,
    ): Promise<ListRoutineCardsResponse> {
      const { session_id: sessionId, topic_id: topicId } = query;
      if (sessionId !== undefined) await deps.readable(caller, { sessionId });
      const cards = await deps.cards.listOf(
        caller.ownerId,
        sessionId === undefined ? { topicId: topicId ?? "" } : { sessionId },
      );
      const [first] = cards;
      if (first === undefined) return { items: [] };
      if (sessionId === undefined) {
        try {
          await readableCard(caller, first);
        } catch (error) {
          // The same answer as for a conversation with no card.
          if (notFound(error)) return { items: [] };
          throw error;
        }
      }
      return {
        items: await Promise.all(cards.map((card) => viewOf(caller, card))),
      };
    },

    /**
     * Presses it as the caller. Refused, it says so as the console's own
     * routine page would, and the card stays.
     */
    async press(
      caller: Caller,
      cardId: string,
      version: number,
    ): Promise<PressRoutineCardResponse> {
      const card = await deps.cards.find(caller.ownerId, cardId);
      if (card === null) throw NOT_FOUND();
      await readableCard(caller, card);
      try {
        const pressed = await deps.press(caller, cardId, version);
        return {
          outcome: pressed.outcome,
          card: await viewOf(caller, pressed.card),
        };
      } catch (error) {
        // They read the card, so it is no secret that there is one: what they
        // may not see is its routine's agent.
        if (notFound(error)) {
          throw new SessionServiceError(
            "FORBIDDEN",
            "You may not do this to the routine",
          );
        }
        throw error;
      }
    },
  };
}

export type RoutineCardViews = ReturnType<typeof createRoutineCardViews>;

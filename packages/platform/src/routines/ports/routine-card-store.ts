import type { RoutineCardAct } from "@werft-ai/contracts";
import { CodedError } from "@werft-ai/runtime-core";
import type { RoutineRecord, RoutineStore } from "./routine-store.ts";

/** What a card shows of a routine, and what its press saves. */
export type RoutineWords = Pick<
  RoutineRecord,
  "name" | "instructions" | "schedule" | "timeZone"
>;

/** Where a card was asked for: a session's turn, or a conversation's. */
export type RoutineCardPlace =
  | { sessionId: string; turnSequence: number }
  | { topicId: string; turnId: string };

/** The same without the turn: the cards of one place. */
export type RoutineCardsOf = { sessionId: string } | { topicId: string };

/** Where a routine made from a card has its results: a channel, or a talk. */
export type RoutineCardTarget = { runTokenMax: number | null } & (
  | { bindingId: string; channelId: string; threadTs: string | null }
  | { talkTeamId: string }
);

/** What a card changes; `talkTeamId`: the results go to that team's talk. */
export type RoutineCardChanges = Partial<RoutineWords> & {
  talkTeamId?: string;
};

export type RoutineCard = {
  id: string;
  workspaceId: string;
  agentId: string;
  act: RoutineCardAct;
  /** Null on a `make` nobody pressed yet. */
  routineId: string | null;
  place: RoutineCardPlace;
  /** Counts what the card has shown: a press names the one it was made on. */
  version: number;
  state: "open" | "done";
  /** The routine as the card shows it; null on a `make`. */
  before: RoutineWords | null;
  /** The routine's `revision` it was read at; null on a `make`. */
  revision: number | null;
  /** What a `change` changes, or all of a `make`. */
  changes: RoutineCardChanges;
  /** Only of a `make`. */
  target: RoutineCardTarget | null;
  /** Where the results go once it is pressed: a channel, or a team's talk. */
  channelId: string | null;
  threadTs: string | null;
  talkTeamId: string | null;
  /** No guest is to know of its routine. */
  closedToGuests: boolean;
  decidedByUserId: string | null;
  decidedAt: Date | null;
};

/** One a turn asks for. */
export type RoutineCardAsk = Pick<
  RoutineCard,
  "workspaceId" | "agentId" | "place"
> &
  (
    | { act: "make"; words: RoutineWords; target: RoutineCardTarget }
    | { act: "change"; routine: RoutineRecord; changes: RoutineCardChanges }
    | { act: "stop" | "run_now" | "resume"; routine: RoutineRecord }
  );

/** How a person had an agent do something to a routine, for its receipt. */
export type RoutineAsked = {
  /** They said so and it was done, or they pressed a card's button. */
  how: "said" | "button";
  agentId: string;
  place: RoutineCardPlace;
  cardId?: string;
};

/** The card was settled, or shows something else, since it was pressed. */
export class RoutineCardMovedError extends CodedError {
  constructor(readonly now: "over" | "changed") {
    super("ROUTINE_TRANSITION_REFUSED", `routine card: ${now}`);
  }
}

export interface RoutineCardStore {
  /** Whether the turn, or session, was told what a package update says. */
  holdsUpdate(place: RoutineCardPlace): Promise<boolean>;
  /**
   * Puts the card up where it was asked for. One the place has open for the
   * same routine is changed instead of another going up (`edited`): a further
   * `change` adds to what it changes, any other act takes its place.
   */
  put(ask: RoutineCardAsk): Promise<{ card: RoutineCard; edited: boolean }>;
  find(workspaceId: string, cardId: string): Promise<RoutineCard | null>;
  /** The place's latest cards, the oldest first. */
  listOf(workspaceId: string, of: RoutineCardsOf): Promise<RoutineCard[]>;
  /** An open card as its routine stands now, under a new version. */
  refresh(card: RoutineCard, routine: RoutineRecord): Promise<RoutineCard>;
  /**
   * The routines as `asked` changes them: each receipt says how it was asked
   * for, with what changed before and after. With a `press`, whatever is done
   * settles the card in the same transaction, and nothing is done, with
   * `RoutineCardMovedError`, when the card is no longer the one pressed or its
   * routine no longer the one shown.
   */
  routinesAsked(
    asked: RoutineAsked,
    press?: { card: RoutineCard; userId: string },
  ): RoutineStore;
}

/** The routine as it is once the card is pressed. */
export const routineCardAfter = ({
  before,
  changes,
}: Pick<RoutineCard, "before" | "changes">): RoutineWords => {
  const after = { ...before, ...changes };
  if (
    after.name === undefined ||
    after.instructions === undefined ||
    after.schedule === undefined ||
    after.timeZone === undefined
  ) {
    throw new Error("routine card: a routine with no words");
  }
  return { ...after } as RoutineWords;
};

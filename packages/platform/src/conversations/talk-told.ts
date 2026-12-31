import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
  SessionId,
} from "@werft-ai/contracts";
import type {
  ChannelReadGate,
  ChannelReadStanding,
} from "./channel-read-gate.ts";
import type { AnswerHeld } from "./ports/talk-fold-store.ts";
import {
  EMPTY_SOURCE_SET,
  mergeSources,
  type SourceKey,
  type SourceSet,
  type StoredSourceSet,
  sameSource,
  sourceSetOf,
  storedSourceSet,
} from "./source-sets.ts";
import type { AuthorStanding, CarriedAuthors } from "./text-authors.ts";
import { type WebTaskDrafted, webTaskCarried } from "./web-task-drafts.ts";

/** What a DM's turn held, beside its own message. */
export type TalkTold = {
  /** Where all of it came from but what `notes` tells of. */
  sources: SourceSet;
  /**
   * The agent's notes of the older part were among it, or something that may
   * say them, or a source `sources` does not name, again.
   */
  notes: boolean;
  /** The conversation's turns whose reads of other channels were among it. */
  readIn: ConversationTurnId[];
};

/** What is kept of a DM's turn as it is handed out. */
export type TalkHeld = Pick<TalkTold, "sources" | "notes"> & {
  /** The sessions whose work it was told of. */
  work: readonly SessionId[];
};

/** A DM's turn that opens a thread. */
export type TalkAsk = {
  turnId: ConversationTurnId;
  workspaceId: string;
  agentId: string;
  conversationId: ConversationId;
  topicId: ConversationTopicId;
  requesterUserId: string;
  sources: StoredSourceSet | null;
};

export interface TalkToldStore {
  /** Null when it was not kept: the turn is taken to have held anything. */
  told(turnId: ConversationTurnId): Promise<TalkTold | null>;
  /**
   * Whether a session the turn opens reads for itself all the agent's memory
   * that what the turn held may be made of.
   */
  readsItsMemory(
    ask: Omit<TalkAsk, "sources">,
    sources: StoredSourceSet,
    standings: readonly AuthorStanding[],
  ): Promise<boolean>;
}

// Each step leaves room for what the next adds: a new session of the talk
// starts from this many sources, goes on to this many, and what its turn reads
// itself still fits in what a thread starts with. Past `SOURCE_SET_LIMIT` a
// thread's session loses its tools, and each later message adds its own.
export const TALK_STARTS_WITH_SOURCES = 128;
export const TALK_GOES_ON_WITH_SOURCES = 160;
export const THREAD_SOURCES = 224;

/**
 * Whether what was `said` before may tell more than `known` names: the
 * agent's notes, or a source that is gone from what is told now.
 */
export const tellsMoreThan = (
  known: readonly SourceKey[],
  said: readonly AnswerHeld[],
): boolean =>
  said.some(
    ({ sources, notes }) =>
      notes ||
      sources.some((source) => !known.some((key) => sameSource(key, source))),
  );

/** `own` with `more` as inherited ones; null for more than a thread starts with. */
export function restingOn(
  own: StoredSourceSet | null,
  more: readonly SourceKey[],
): StoredSourceSet | null {
  const set = own === null ? EMPTY_SOURCE_SET : sourceSetOf(own);
  const { keys, overflow } = mergeSources([set.inherited, more]);
  const inherited = keys.filter(
    (key) => !set.direct.some((direct) => sameSource(direct, key)),
  );
  if (
    set.overflow ||
    overflow ||
    set.direct.length + inherited.length > THREAD_SOURCES
  ) {
    return null;
  }
  return (
    storedSourceSet({ ...set, inherited }) ?? { direct: [], inherited: [] }
  );
}

/** What a thread opened from a DM's turn may be given of what the turn knew. */
export type TalkReading = {
  /** Closed: the thread is given the person's own words alone. */
  reads: ChannelReadStanding;
  sources: StoredSourceSet | null;
  /** What the thread says stays its person's, whatever they do with it. */
  staysPrivate: boolean;
};

/**
 * The one judgment of it, on the web and in Slack: every source of what the
 * turn held is known and few enough to go along, none of it may no longer be
 * told, and the thread reads the memory it may be made of itself.
 */
export async function talkReading(
  deps: {
    talk: TalkToldStore;
    channelReads: Pick<ChannelReadGate, "standing">;
    carriedAuthors: CarriedAuthors;
  },
  ask: TalkAsk,
): Promise<TalkReading> {
  const own = await deps.channelReads.standing(ask.turnId);
  const alone: TalkReading = {
    reads: { ...own, open: false },
    sources: ask.sources,
    staysPrivate: false,
  };
  const told = await deps.talk.told(ask.turnId);
  if (told === null || told.sources.overflow) return alone;
  const sources = restingOn(ask.sources, [
    ...told.sources.inherited,
    ...told.sources.direct,
  ]);
  if (sources === null) return alone;
  const carried = await webTaskCarried(
    deps,
    ask,
    { shown: null, sources, readIn: [ask.turnId, ...told.readIn] },
    (standings) => deps.talk.readsItsMemory(ask, sources, standings),
  );
  if (carried === null) return alone;
  const { closedToGuests, foundBySearch } = carried;
  return {
    reads: {
      open: true,
      elsewhere: closedToGuests !== undefined,
      channels:
        closedToGuests === undefined
          ? []
          : closedToGuests.channels && [...closedToGuests.channels],
      found: foundBySearch ?? null,
    },
    sources,
    // The notes keep no list of what they were made of.
    staysPrivate: told.notes,
  };
}

/**
 * The same of a draft the turn made: all it may be made of, with what the turn
 * held. Where that is not known or too much to go along, or the notes were
 * among it, what is started from the draft stays its person's: accepting it
 * lets no one else read it.
 */
export async function draftReading(
  deps: { talk: Pick<TalkToldStore, "told"> },
  turnId: ConversationTurnId,
  drafted: WebTaskDrafted,
): Promise<{ drafted: WebTaskDrafted; staysPrivate: boolean }> {
  const told = await deps.talk.told(turnId);
  const sources =
    told === null || told.sources.overflow
      ? null
      : restingOn(drafted.sources, [
          ...told.sources.inherited,
          ...told.sources.direct,
        ]);
  if (told === null || sources === null) return { drafted, staysPrivate: true };
  return {
    drafted: {
      ...drafted,
      sources,
      readIn: [...new Set([...drafted.readIn, ...told.readIn])],
    },
    staysPrivate: told.notes,
  };
}

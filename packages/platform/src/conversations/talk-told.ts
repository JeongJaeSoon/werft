import type {
  ConversationId,
  ConversationTopicId,
  ConversationTurnId,
} from "@werft-ai/contracts";
import type {
  ChannelReadGate,
  ChannelReadStanding,
} from "./channel-read-gate.ts";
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
import { webTaskCarried } from "./web-task-drafts.ts";

/** What a DM's turn held when it was handed out, beside its own message. */
export type TalkTold = {
  /** Where all of it came from but the agent's notes of the older part. */
  sources: SourceSet;
  /** Those notes were among it. */
  notes: boolean;
  /** The conversation's turns whose reads of other channels were among it. */
  readIn: ConversationTurnId[];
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

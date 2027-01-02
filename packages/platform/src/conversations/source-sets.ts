import {
  type ConversationInputId,
  conversationInputIdSchema,
  slackScopeSegmentSchema,
  slackTsSchema,
} from "@werft-ai/contracts";
import { z } from "zod";

/**
 * Most keys one source set lists. Past it the set keeps its first keys and
 * says `overflow`. Most keys a turn inherits are direct keys of an earlier turn
 * of its session; one handed on to the session is not.
 */
export const SOURCE_SET_LIMIT = 256;

/** Told a conversation turn whose reads overflowed: no task starts from it. */
export const TURN_READ_TOO_MUCH =
  "You have now read more messages than one answer can be traced back to. You can still answer, but no task can start or be proposed from here. If one is needed, say that this is why, and ask to be asked again about fewer channels or a shorter time.";

/** Told a session opened from reads that overflowed (`textAuthorsFor`). */
export const SESSION_READ_TOO_MUCH =
  "More messages were read for this work than their writers can be confirmed for, so your GitHub tools, your workspace MCP servers and your memory are off. If you need them, say that this is why, and that a member of the workspace can ask you to go on.";

/** Where a Slack message is: what a delete mark names. */
export type SourcePlace = { teamId: string; channelId: string; ts: string };

/**
 * One input something came from: its Slack place, which the delete and edit
 * marks match, and its input row once that is known. Never its text.
 */
export type SourceKey = {
  inputId: ConversationInputId | null;
  place: SourcePlace | null;
  /** Of a direct key: a tool read it, so the turn was not asked by it. */
  read?: true;
};

/**
 * What a turn or an outbox row came from. `direct`: the turn's own input
 * and what its tools read; `inherited`: everything earlier turns of its
 * session came from, which the engine's context still holds.
 */
export type SourceSet = {
  direct: SourceKey[];
  inherited: SourceKey[];
  overflow: boolean;
};

export const EMPTY_SOURCE_SET: SourceSet = {
  direct: [],
  inherited: [],
  overflow: false,
};

const storedKeySchema = z
  .object({
    input_id: conversationInputIdSchema.optional(),
    team_id: slackScopeSegmentSchema.optional(),
    channel_id: slackScopeSegmentSchema.optional(),
    ts: slackTsSchema.optional(),
  })
  .strict()
  .refine(
    (key) =>
      (key.team_id === undefined) === (key.channel_id === undefined) &&
      (key.team_id === undefined) === (key.ts === undefined) &&
      (key.input_id !== undefined || key.ts !== undefined),
  );

const storedSetSchema = z
  .object({
    direct: z.array(storedKeySchema),
    inherited: z.array(storedKeySchema),
    overflow: z.literal(true).optional(),
  })
  .strict();

/**
 * The stored shape: a jsonb `sources` column, snake_case like slack_message.
 * A direct key that was only read is listed as inherited too, which no other
 * is: a release that does not tell the two apart reads the set as before.
 */
export type StoredSourceSet = z.infer<typeof storedSetSchema>;

export function isStoredSourceSet(value: unknown): value is StoredSourceSet {
  return storedSetSchema.safeParse(value).success;
}

function storedKey(key: SourceKey): StoredSourceSet["direct"][number] {
  return {
    ...(key.inputId === null ? {} : { input_id: key.inputId }),
    ...(key.place === null
      ? {}
      : {
          team_id: key.place.teamId,
          channel_id: key.place.channelId,
          ts: key.place.ts,
        }),
  };
}

/**
 * Null for a set with nothing in it. One that names nothing and overflowed,
 * as a purged turn's does, came from something no longer listed: it stays.
 */
export function storedSourceSet(set: SourceSet): StoredSourceSet | null {
  if (set.direct.length + set.inherited.length === 0 && !set.overflow) {
    return null;
  }
  return {
    direct: set.direct.map(storedKey),
    inherited: [...set.inherited, ...set.direct.filter(({ read }) => read)].map(
      storedKey,
    ),
    ...(set.overflow ? { overflow: true as const } : {}),
  };
}

/** What two keys of one input share (`sameSource`). */
const namesOf = ({ inputId, place }: SourceKey): string[] => [
  ...(inputId === null ? [] : [inputId]),
  ...(place === null ? [] : [`${place.teamId}/${place.channelId}/${place.ts}`]),
];

/**
 * Reads a stored column back.Null, and a value of no shape this reads, is
 * the empty set: a row from before 0324, or from a turn with no source.
 */
export function sourceSetOf(stored: unknown): SourceSet {
  const parsed = storedSetSchema.safeParse(stored);
  if (!parsed.success) return EMPTY_SOURCE_SET;
  const keyOf = (key: StoredSourceSet["direct"][number]): SourceKey => ({
    inputId: key.input_id ?? null,
    place:
      key.ts === undefined
        ? null
        : {
            teamId: key.team_id as string,
            channelId: key.channel_id as string,
            ts: key.ts,
          },
  });
  const direct = parsed.data.direct.map(keyOf);
  const inherited = parsed.data.inherited.map(keyOf);
  const again = new Set(inherited.flatMap(namesOf));
  const read = readSources(
    direct.filter((key) => namesOf(key).some((name) => again.has(name))),
  );
  const names = new Set(read.flatMap(namesOf));
  const isRead = (key: SourceKey) =>
    namesOf(key).some((name) => names.has(name));
  return {
    direct: direct.map((key) => (isRead(key) ? { ...key, read: true } : key)),
    inherited: inherited.filter((key) => !isRead(key)),
    overflow: parsed.data.overflow === true,
  };
}

/**
 * What a turn was asked by alone, without what its tools read and what earlier
 * turns came from: where the asker's own words go on, and nothing else does.
 */
export const askedSources = (stored: unknown): StoredSourceSet | null =>
  storedSourceSet({
    direct: sourceSetOf(stored).direct.filter(({ read }) => !read),
    inherited: [],
    overflow: false,
  });

function samePlace(a: SourcePlace | null, b: SourcePlace | null): boolean {
  return (
    a !== null &&
    b !== null &&
    a.teamId === b.teamId &&
    a.channelId === b.channelId &&
    a.ts === b.ts
  );
}

/** One input: the same input row, or the same Slack place. */
export function sameSource(a: SourceKey, b: SourceKey): boolean {
  return (
    (a.inputId !== null && a.inputId === b.inputId) ||
    samePlace(a.place, b.place)
  );
}

/**
 * The union of what read pieces came from, each input once, in the order it
 * first appears; a key one list knows the input row or place of fills the
 * other's gap. Past `limit` it keeps the first keys and says `overflow`.
 */
export function mergeSources(
  lists: readonly (readonly SourceKey[])[],
  limit: number = SOURCE_SET_LIMIT,
): { keys: SourceKey[]; overflow: boolean } {
  const keys: SourceKey[] = [];
  let overflow = false;
  for (const list of lists) {
    for (const key of list) {
      const matches = keys.flatMap((kept, i) =>
        sameSource(kept, key) ? [i] : [],
      );
      if (matches.length > 0) {
        // A key with both parts can join one kept by row and one by place.
        const [first, ...rest] = matches as [number, ...number[]];
        let joined = key;
        for (const i of matches) {
          const kept = keys[i] as SourceKey;
          joined = {
            inputId: kept.inputId ?? joined.inputId,
            place: kept.place ?? joined.place,
            // One the turn was asked by stays so, read again or not.
            ...(kept.read && joined.read && { read: true as const }),
          };
        }
        keys[first] = joined;
        for (const i of rest.reverse()) keys.splice(i, 1);
      } else if (keys.length < limit) {
        keys.push(key);
      } else {
        overflow = true;
      }
    }
  }
  return { keys, overflow };
}

/**
 * Two sets as one: direct keys with direct, inherited with inherited, `a`'s
 * first. Null when either set or either union says `overflow`.
 */
export function unionSourceSets(a: SourceSet, b: SourceSet): SourceSet | null {
  const direct = mergeSources([a.direct, b.direct]);
  const inherited = mergeSources([a.inherited, b.inherited]);
  if (a.overflow || b.overflow || direct.overflow || inherited.overflow) {
    return null;
  }
  return { direct: direct.keys, inherited: inherited.keys, overflow: false };
}

/**
 * A new turn's sources: its own input, and everything its session's earlier
 * turns came from. A key in `direct` is not inherited again.
 */
export function turnSources(input: {
  direct: readonly SourceKey[];
  earlier: readonly SourceSet[];
  limit?: number;
}): SourceSet {
  const limit = input.limit ?? SOURCE_SET_LIMIT;
  const direct = mergeSources([input.direct], limit);
  const inherited = mergeSources(
    // Inherited keys came before a set's direct ones.
    input.earlier.flatMap((set) => [set.inherited, set.direct]),
    limit,
  );
  const kept = inherited.keys.filter(
    (key) => !direct.keys.some((own) => sameSource(own, key)),
  );
  const room = Math.max(0, limit - direct.keys.length);
  return {
    direct: direct.keys,
    inherited: kept.slice(0, room),
    overflow:
      direct.overflow ||
      inherited.overflow ||
      kept.length > room ||
      input.earlier.some((set) => set.overflow),
  };
}

/**
 * A turn's sources with `keys` added to its direct ones, as its read tools
 * add what they read: a key it inherited becomes direct, and past `limit`
 * the inherited ones go first and the set says `overflow`.
 */
export function withDirectSources(
  set: SourceSet,
  keys: readonly SourceKey[],
  limit: number = SOURCE_SET_LIMIT,
): SourceSet {
  const direct = mergeSources([set.direct, keys], limit);
  const kept = set.inherited.filter(
    (key) => !direct.keys.some((own) => sameSource(own, key)),
  );
  const room = Math.max(0, limit - direct.keys.length);
  return {
    direct: direct.keys,
    inherited: kept.slice(0, room),
    overflow: set.overflow || direct.overflow || kept.length > room,
  };
}

/** The keys as a turn's tools read them. */
export const readSources = (keys: readonly SourceKey[]): SourceKey[] =>
  keys.map((key) => ({ ...key, read: true }));

/** Every source the works list; `cut` when one came from more than it lists. */
export function sourcesOfWorks(
  works: readonly { sources: readonly unknown[] }[],
): { keys: SourceKey[]; cut: boolean } {
  const sets = works.flatMap(({ sources }) => sources.map(sourceSetOf));
  return {
    keys: sets.flatMap(({ direct, inherited }) => [...direct, ...inherited]),
    cut: sets.some(({ overflow }) => overflow),
  };
}

/** A Slack message's key before its input row is known. */
export function placeSource(place: SourcePlace): SourceKey {
  return { inputId: null, place: place };
}

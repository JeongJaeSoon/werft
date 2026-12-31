import type { LookAroundSource } from "@werft-ai/contracts";
import {
  mergeSources,
  placeSource,
  readSources,
  SOURCE_SET_LIMIT,
  type SourceKey,
  type StoredSourceSet,
  storedSourceSet,
} from "../conversations/index.ts";
import type { LookAroundChannel } from "./ports/look-around-channel-store.ts";

export type WatchedChannelSource = Extract<
  LookAroundSource,
  { kind: "channel" }
>;

/** The channels among a look-around routine's places, in their order. */
export const watchedChannels = (
  sources: readonly LookAroundSource[] | null,
): WatchedChannelSource[] =>
  (sources ?? []).filter((source) => source.kind === "channel");

/** Whether a look-around has no place to look at: an owner is yet to choose. */
export const watchesNothing = ({
  sources,
}: {
  sources: readonly LookAroundSource[] | null;
}): boolean => sources?.length === 0;

/**
 * Most posts a run rests on: one source set's, less the place of the reply
 * that may start a task of it.
 */
export const HANDED_POSTS_LIMIT = SOURCE_SET_LIMIT - 1;

/** What a run's session is given of its channels, and what that rests on. */
export type HandedFindings = {
  channels: LookAroundChannel[];
  /** Every post the findings given rest on; null for none. */
  restsOn: StoredSourceSet | null;
  /** How many findings were not given, by their channel's `sourceId`. */
  leftOut: ReadonlyMap<string, number>;
};

/**
 * The findings a run's session may be given: in order, those whose posts
 * still fit `HANDED_POSTS_LIMIT`, so the session keeps the place of each.
 */
export function handedFindings(
  channels: readonly LookAroundChannel[],
  teamId: string,
): HandedFindings {
  let posts: SourceKey[] = [];
  const leftOut = new Map<string, number>();
  const handed = channels.map((channel) => ({
    ...channel,
    findings: channel.findings.filter((finding) => {
      const own = finding.posts.map((ts) =>
        placeSource({ teamId, channelId: channel.channelId, ts }),
      );
      const merged = mergeSources([posts, own], HANDED_POSTS_LIMIT);
      if (merged.overflow) {
        leftOut.set(channel.sourceId, (leftOut.get(channel.sourceId) ?? 0) + 1);
        return false;
      }
      posts = merged.keys;
      return true;
    }),
  }));
  return {
    channels: handed,
    restsOn: storedSourceSet({
      direct: readSources(posts),
      inherited: [],
      overflow: false,
    }),
    leftOut,
  };
}

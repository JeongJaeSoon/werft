import type {
  LookAroundSource,
  Routine,
  RoutineDetail,
} from "@werft-ai/contracts";
import { NOT_FOUND } from "../access-control/index.ts";
import type { OwnWords, WordsShown } from "./hidden-words.ts";
import type { RoutineRecord, RoutineRunRead } from "./ports/routine-store.ts";

// A routine and its runs as the console's API gives them.

export const iso = (ms: number) => new Date(ms).toISOString();

/** Whether the caller is told of a channel, by its id or its name. */
export type ToldChannel = (channelId: string) => boolean;

/** What says whom a routine's name is shown to as it was written. */
export type NamedBy = Pick<
  RoutineRecord,
  "namedByUserId" | "nameHiddenFromWriter"
>;

/** Whether every part of the routine's name is this person's own. */
export const named = (
  userId: string | null,
  { namedByUserId, nameHiddenFromWriter }: NamedBy,
) => userId !== null && userId === namedByUserId && !nameHiddenFromWriter;

/** Which of the routine's words are this person's own, every part of them. */
export const wrote = (
  userId: string | null,
  routine: NamedBy &
    Pick<RoutineRecord, "writtenByUserId" | "hiddenFromWriter">,
): OwnWords => ({
  name: named(userId, routine),
  instructions:
    userId !== null &&
    userId === routine.writtenByUserId &&
    !routine.hiddenFromWriter,
});

const sourceView = (
  source: LookAroundSource,
  told: ToldChannel,
): NonNullable<Routine["sources"]>[number] => {
  switch (source.kind) {
    case "code":
    case "issues":
    case "ci":
      return {
        id: source.id,
        kind: source.kind,
        repository_id: source.repositoryId,
      };
    case "connector":
      return { id: source.id, kind: source.kind, server_id: source.serverId };
    case "past_tasks":
      return { id: source.id, kind: source.kind };
    case "channel":
      return {
        id: source.id,
        kind: source.kind,
        channel_id: told(source.channelId) ? source.channelId : null,
      };
  }
};

/** A run over before a channel was read left it unread. */
export const runChannels = (
  { state, channels }: Pick<RoutineRunRead, "state" | "channels">,
  told: ToldChannel,
): NonNullable<RoutineDetail["runs"][number]["channels"]> =>
  channels.map(({ channelId, name, ...channel }) => ({
    ...(told(channelId)
      ? { channel_id: channelId, name }
      : { channel_id: null, name: null, is_private: true }),
    posts: channel.posts,
    ...(channel.state === "read"
      ? { state: channel.state, reason: null }
      : channel.state === "skipped" || state !== "open"
        ? { state: "skipped", reason: channel.reason ?? "unavailable" }
        : { state: "waiting", reason: null }),
  }));

/**
 * `words`: as the caller reads them. `readable`: the caller may read the agent; a start-only caller gets
 * no instructions and no places. `guest`: a Slack guest, who is not told of the channels among its
 * places.
 */
export function routineView(
  routine: RoutineRecord,
  words: WordsShown,
  {
    readable,
    guest,
    told,
  }: {
    readable: boolean;
    guest: boolean;
    told: ToldChannel;
  },
): Routine {
  if (routine.state === "deleted") throw NOT_FOUND();
  const found = readable && !guest ? routine.foundBySearch : null;
  const toldOf = <Channel extends { id: string }>(channel: Channel) =>
    told(channel.id)
      ? channel
      : { ...channel, id: null, name: null, is_private: true };
  return {
    id: routine.id,
    agent_id: routine.agentId,
    ...(readable ? words : { name: words.name, instructions: null }),
    found_by_search: found && {
      ...found,
      history: found.history.map(toldOf),
      search: found.search.map(toldOf),
    },
    schedule: routine.schedule as Routine["schedule"],
    time_zone: routine.timeZone,
    channel_id: told(routine.channelId) ? routine.channelId : null,
    thread_ts: routine.threadTs,
    run_token_max: routine.runTokenMax,
    kind: routine.kind,
    sources:
      readable && routine.sources !== null
        ? routine.sources
            .filter((source) => !guest || source.kind !== "channel")
            .map((source) => sourceView(source, told))
        : null,
    updates_repository_id: readable ? routine.updatesRepositoryId : null,
    state: routine.state,
    paused_reason: routine.pausedReason,
    // A paused routine keeps its next time for resuming, but will not run then.
    next_run_at:
      routine.state === "paused" || routine.nextRunAt === null
        ? null
        : iso(routine.nextRunAt),
    consecutive_misses: routine.consecutiveMisses,
    created_by_user_id: routine.createdByUserId,
    created_at: iso(routine.createdAt),
    revision: routine.revision,
  };
}

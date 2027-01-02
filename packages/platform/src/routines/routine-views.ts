import type {
  LookAroundSource,
  Routine,
  RoutineDetail,
} from "@werft-ai/contracts";
import { NOT_FOUND } from "../access-control/index.ts";
import type { RoutineRecord, RoutineRunRead } from "./ports/routine-store.ts";
import type { TalkTeam } from "./talk-routine-rules.ts";

// A routine and its runs as the console shows them to one caller.

export const iso = (ms: number) => new Date(ms).toISOString();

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

/** Whether the caller is told of a channel, by its id or its name. */
export type ToldChannel = (channelId: string) => boolean;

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
 * `readable`: the caller may read the agent; a start-only caller gets no
 * instructions or places. `guest`: a Slack guest, who is not told of the
 * channels among its places. `talkTeam`: the team whose open talk with the
 * agent the caller is in; null for one in none, who is told of no other's.
 */
export function routineView(
  routine: RoutineRecord,
  {
    readable: agentReadable,
    guest,
    told,
    talkTeam,
  }: {
    readable: boolean;
    guest: boolean;
    told: ToldChannel;
    talkTeam: TalkTeam | null;
  },
): Routine {
  if (routine.state === "deleted") throw NOT_FOUND();
  const { talk } = routine;
  const readable = agentReadable && (talk === null || talkTeam !== null);
  const found = readable && !guest ? routine.foundBySearch : null;
  const toldOf = <Channel extends { id: string }>(channel: Channel) =>
    told(channel.id)
      ? channel
      : { ...channel, id: null, name: null, is_private: true };
  return {
    id: routine.id,
    agent_id: routine.agentId,
    name: routine.name,
    instructions: readable ? routine.instructions : null,
    found_by_search: found && {
      ...found,
      history: found.history.map(toldOf),
      search: found.search.map(toldOf),
    },
    schedule: routine.schedule as Routine["schedule"],
    time_zone: routine.timeZone,
    channel_id:
      routine.channelId !== null && told(routine.channelId)
        ? routine.channelId
        : null,
    talk:
      talk === null
        ? null
        : { team: talkTeam?.id === talk.teamId ? talkTeam : null },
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

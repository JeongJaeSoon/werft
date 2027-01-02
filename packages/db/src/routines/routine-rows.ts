import type {
  AnswerChannelsRead,
  LookAroundSource,
  RoutineKind,
  RoutineSchedule,
  RoutineSkipReason,
  RoutineTimeZone,
} from "@werft-ai/contracts";
import type {
  LookAroundRunMark,
  RoutinePlace,
  RoutineRecord,
  RoutineRunRecord,
  RoutineRunState,
  RoutineState,
  RoutineToldUpdate,
  UpdateUnderWay,
} from "@werft-ai/platform";
import { pausedReasonOf, type StoredPause } from "./shared-channel-routines.ts";

export type Instant = Date | string;
// node-postgres reads bigint as text.
export type Big = number | string;

export type RoutineRow = StoredPause & {
  id: string;
  workspace_id: string;
  agent_id: string;
  created_by_user_id: string | null;
  name: string;
  instructions: string;
  found_by_search: AnswerChannelsRead | null;
  told_updates: RoutineToldUpdate[] | null;
  schedule: RoutineSchedule;
  time_zone: RoutineTimeZone;
  installation_id: string | null;
  channel_id: string | null;
  thread_ts: string | null;
  talk_team_id: string | null;
  talk_by_user_id: string | null;
  talk_next_run_at: Instant | null;
  run_token_max: Big | null;
  kind: RoutineKind;
  sources: LookAroundSource[] | null;
  updates_repository_id: string | null;
  includes_dependabot_alerts: boolean;
  state: RoutineState;
  next_run_at: Instant | null;
  consecutive_misses: number;
  maker_checked: boolean;
  revision: number;
  created_at: Instant;
  deleted_at: Instant | null;
};

export type RunRow = {
  id: string;
  routine_id: string;
  scheduled_at: Instant;
  manual: boolean;
  state: RoutineRunState;
  reason: RoutineSkipReason | null;
  missed_count: number;
  notice_ts: string | null;
  session_id: string | null;
  turn_sequence: number | null;
  session_tokens_at_start: Big | null;
  session_tokens_at_end: Big | null;
  ended_at: Instant | null;
  marks: LookAroundRunMark[] | null;
  update_under_way: UpdateUnderWay | null;
};

export const ms = (at: Instant) => new Date(at).getTime();
export const msOrNull = (at: Instant | null) => (at === null ? null : ms(at));
export const numberOrNull = (value: Big | null) =>
  value === null ? null : Number(value);
export const jsonOrNull = (value: object | undefined) =>
  value === undefined ? null : JSON.stringify(value);
export const instant = (at: number | null) =>
  at === null ? null : new Date(at).toISOString();

/** Where its runs go, as the row's check keeps it one of the two. */
function placeOf(row: RoutineRow): RoutinePlace {
  if (row.talk_team_id !== null && row.talk_by_user_id !== null) {
    return {
      installationId: null,
      channelId: null,
      threadTs: null,
      talk: { teamId: row.talk_team_id, byUserId: row.talk_by_user_id },
    };
  }
  if (row.installation_id === null || row.channel_id === null) {
    throw new Error("routine store: a routine with no place");
  }
  return {
    installationId: row.installation_id,
    channelId: row.channel_id,
    threadTs: row.thread_ts,
    talk: null,
  };
}

/** When it runs next; in a talk the time has a column of its own. */
export const nextRunOf = (
  row: Pick<RoutineRow, "next_run_at" | "talk_next_run_at">,
) => msOrNull(row.next_run_at ?? row.talk_next_run_at);

export function routineOf(row: RoutineRow): RoutineRecord {
  return {
    id: row.id,
    workspaceId: row.workspace_id,
    agentId: row.agent_id,
    createdByUserId: row.created_by_user_id,
    name: row.name,
    instructions: row.instructions,
    foundBySearch: row.found_by_search,
    closedToGuests: row.told_updates !== null,
    schedule: row.schedule,
    timeZone: row.time_zone,
    ...placeOf(row),
    runTokenMax: numberOrNull(row.run_token_max),
    kind: row.kind,
    sources: row.sources,
    updatesRepositoryId: row.updates_repository_id,
    includesDependabotAlerts: row.includes_dependabot_alerts,
    state: row.state,
    pausedReason: pausedReasonOf(row),
    nextRunAt: nextRunOf(row),
    consecutiveMisses: row.consecutive_misses,
    makerChecked: row.maker_checked,
    revision: row.revision,
    createdAt: ms(row.created_at),
    deletedAt: msOrNull(row.deleted_at),
  };
}

export function runOf(row: RunRow): RoutineRunRecord {
  return {
    id: row.id,
    routineId: row.routine_id,
    scheduledAt: ms(row.scheduled_at),
    manual: row.manual,
    state: row.state,
    reason: row.reason,
    missedCount: row.missed_count,
    noticeTs: row.notice_ts,
    sessionId: row.session_id,
    turnSequence: row.turn_sequence,
    sessionTokensAtStart: numberOrNull(row.session_tokens_at_start),
    sessionTokensAtEnd: numberOrNull(row.session_tokens_at_end),
    endedAt: msOrNull(row.ended_at),
  };
}

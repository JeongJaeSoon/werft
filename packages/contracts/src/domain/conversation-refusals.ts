import {
  CONVERSATION_REPOSITORY_READ_TOOL_VALUES,
  type ConversationRepositoryReadRefusal,
} from "../conversations/repository-reads.ts";
import {
  type AgentError,
  type AgentPlace,
  agentError,
} from "../shared/agent-error.ts";
import type {
  ConversationDecisionToolRefusal,
  ConversationReadToolRefusal,
  ConversationReadToolResponse,
  ScheduledWorkRefusal,
} from "../worker-protocol/conversation-runtime.ts";
import { CHANNEL_READ_TOOL_VALUES } from "./channel-reads.ts";
import type { ConversationWaitRefusal } from "./conversation-waits.ts";
import type { FollowUpSetRefusal } from "./follow-ups.ts";

type Facts = {
  /** The latest and the earliest time a reminder can be set for now. */
  latest_at?: string | undefined;
  earliest_local?: string | undefined;
};
type Teller = (at: AgentPlace, facts: Facts) => AgentError;

type ReadRefusal = Extract<
  ConversationReadToolResponse,
  { outcome: "refused" }
>["reason"];
/** What the other reads do not refuse for, and what a channel's says otherwise. */
type ChannelRefusal =
  | Exclude<
      ReadRefusal,
      ConversationReadToolRefusal | ConversationRepositoryReadRefusal
    >
  | "external_shared_channel"
  | "not_found"
  | "unavailable";

const ofTurn = {
  tool_call_limit: () => agentError("TOOL_CALLS_USED"),
  tool_not_allowed: () => agentError("TOOL_NOT_IN_TURN"),
} satisfies Record<string, Teller>;

const outside = {
  external_shared_channel: () => agentError("SHARED_CHANNEL"),
  audience_unconfirmed: () => agentError("AUDIENCE_UNCONFIRMED"),
  guest_author: () => agentError("REQUESTER_OUTSIDE"),
  external_author: () => agentError("REQUESTER_OUTSIDE"),
} satisfies Record<string, Teller>;

const read: Record<ConversationReadToolRefusal | "tool_not_allowed", Teller> = {
  ...ofTurn,
  thread_read_limit: () => agentError("THREAD_READS_USED"),
  not_channel_member: () => agentError("CHANNEL_MEMBER_UNCONFIRMED"),
  external_shared_channel: () => agentError("SHARED_CHANNEL"),
  unavailable: () => agentError("THREAD_NOT_READ"),
};

const repository: Record<
  ConversationRepositoryReadRefusal | "tool_call_limit",
  Teller
> = {
  ...ofTurn,
  external_shared_channel: () => agentError("SHARED_CHANNEL"),
  audience_unconfirmed: () => agentError("AUDIENCE_UNCONFIRMED"),
  channel_not_bound: () => agentError("AGENT_NOT_IN_CHANNEL"),
  private_repository: () => agentError("REPOSITORY_NOT_PUBLIC"),
  blocked_path: () => agentError("FILE_PATH_BLOCKED"),
  repository_not_allowed: (place) =>
    agentError("REPOSITORY_NOT_ALLOWED", { place }),
  github_disabled: (place) => agentError("GITHUB_DISABLED", { place }),
  ci_read_disabled: (place) => agentError("WORKFLOWS_OFF", { place }),
  not_found: () =>
    agentError("NOT_FOUND", {
      fill: { what: "file, folder, pull request, commit or run of that name" },
    }),
  unavailable: () => agentError("GITHUB_NOT_READ"),
};

const channel: Record<ChannelRefusal, Teller> = {
  external_shared_channel: () => agentError("CHANNEL_SHARED"),
  unavailable: () => agentError("CHANNEL_NOT_READ"),
  not_found: () => agentError("CHANNEL_NOT_FOUND"),
  private_elsewhere: () => agentError("CHANNEL_PRIVATE_ELSEWHERE"),
  not_in_channel: () => agentError("AGENT_NOT_IN_CHANNEL"),
  outsiders_here: () => agentError("OUTSIDERS_HERE"),
  channel_off: () => agentError("CHANNEL_OFF"),
  sharing_unconfirmed: () => agentError("AUDIENCE_UNCONFIRMED"),
  search_off: () => agentError("SEARCH_NOT_OPEN"),
  search_call_again: () => agentError("SEARCH_NEEDS_CALL"),
  search_rate_limited: () => agentError("SEARCH_LIMITED"),
};

const decision: Record<ConversationDecisionToolRefusal, Teller> = {
  ...ofTurn,
  unknown_task: () => agentError("TASK_NOT_OPEN"),
  not_channel_member: () => agentError("CHANNEL_MEMBER_UNCONFIRMED"),
  bad_schedule: () => agentError("SCHEDULE_UNCLEAR"),
  unknown_repository: () => agentError("REPOSITORY_UNKNOWN"),
  unknown_server: () => agentError("MCP_SERVER_UNKNOWN"),
  look_around_not_here: () => agentError("LOOK_AROUND_NOT_HERE"),
  sharing_unconfirmed: () => agentError("AUDIENCE_UNCONFIRMED"),
  results_in_thread: () =>
    agentError("RESULTS_IN_UNSAID", {
      fill: { place: "this thread", value: "thread" },
    }),
  results_in_channel: () =>
    agentError("RESULTS_IN_UNSAID", {
      fill: {
        place: "a new thread in this channel for each run, not to this thread",
        value: "channel",
      },
    }),
};

const followUp: Record<FollowUpSetRefusal | "tool_call_limit", Teller> = {
  ...ofTurn,
  ...outside,
  dm_not_supported: () =>
    agentError("DM_NOT_SUPPORTED", {
      fill: { instead: "It works in a thread of a channel." },
    }),
  budget_refused: (place) =>
    agentError("BUDGET_FOR_OWN_WORK", {
      place,
      fill: {
        why: "it stops at 80% of that budget, which is reached, or no budget is set",
      },
    }),
  waits_for_person: () =>
    agentError("NEEDS_A_PERSON_FIRST", {
      fill: {
        why: "this agent came back here several times with no answer from a person",
      },
    }),
  thread_quiet: () =>
    agentError("NEEDS_A_PERSON_FIRST", {
      fill: { why: "no person has written in this thread for a week" },
    }),
  cancelled_by_person: () =>
    agentError("PERSON_TURNED_OFF", { fill: { what: "reminder" } }),
  set_by_another: () => agentError("REMINDER_OF_ANOTHER"),
  too_far: (_at, { latest_at: latest }) =>
    agentError("TIME_NOT_TAKEN", {
      fill: {
        problem: `the time is too far ahead.${latest === undefined ? "" : ` The latest it can be set for now is ${latest}.`}`,
      },
    }),
  too_soon: (_at, { earliest_local: earliest }) =>
    agentError("TIME_NOT_TAKEN", {
      fill: {
        problem: `a turn that a reminder started sets the next one an hour from now or later (\`after_minutes\` 60 or more).${earliest === undefined ? "" : ` The earliest it can be set for now is ${earliest}.`} Something again and again is a routine, which propose_routine drafts.`,
      },
    }),
};

const wait: Record<ConversationWaitRefusal | "tool_call_limit", Teller> = {
  ...ofTurn,
  ...outside,
  dm_not_supported: () =>
    agentError("DM_NOT_SUPPORTED", {
      fill: { instead: "A task can wait: it goes on by itself afterwards." },
    }),
  account_not_linked: () => agentError("ACCOUNT_NOT_LINKED"),
  budget_refused: (place) =>
    agentError("BUDGET_FOR_OWN_WORK", {
      place,
      fill: { why: "there is none left, or none is set" },
    }),
  repository_unclear: () => agentError("REPOSITORY_UNCLEAR"),
  not_readable: () =>
    agentError("NOT_FOUND", {
      fill: { what: "pull request of that number and repository" },
    }),
  other_thread: () => agentError("THREAD_ELSEWHERE"),
  ci_read_disabled: (place) => agentError("WORKFLOWS_OFF", { place }),
  task_follows_reviews: () => agentError("REVIEWS_FOLLOWED"),
  unavailable: () => agentError("GITHUB_NOT_READ"),
  cancelled_by_person: () =>
    agentError("PERSON_TURNED_OFF", { fill: { what: "wait" } }),
  past_end: () =>
    agentError("TIME_NOT_TAKEN", {
      next: "stop",
      fill: { problem: "the time to stop waiting has passed." },
    }),
};

const scheduledWork: Record<ScheduledWorkRefusal, Teller> = {
  ...ofTurn,
  not_channel_member: () => agentError("CHANNEL_MEMBER_UNCONFIRMED"),
  person_unconfirmed: () => agentError("REQUESTER_UNCONFIRMED"),
  shared_channel: () => agentError("SCHEDULE_NOT_TOLD_HERE"),
  not_found: () =>
    agentError("NOT_FOUND", {
      fill: { what: "routine or reminder of that id" },
    }),
  account_not_linked: () => agentError("ACCOUNT_NOT_LINKED"),
  no_right: () => agentError("SCHEDULE_NOT_THEIRS"),
  out_of_sight: () => agentError("REMINDER_OUT_OF_SIGHT"),
  already_stopped: () =>
    agentError("STATE_ALREADY_SO", { fill: { state: "stopped" } }),
  already_on: () => agentError("STATE_ALREADY_SO", { fill: { state: "on" } }),
  no_run_left: () =>
    agentError("TIME_NOT_TAKEN", {
      next: "stop",
      fill: { problem: "its one run is past, so it never runs again." },
    }),
  bad_time: () =>
    agentError("TIME_NOT_TAKEN", {
      fill: {
        problem:
          "the time zone is not one there is, or the schedule never runs from now on.",
      },
    }),
  nothing_to_change: () =>
    agentError("STATE_ALREADY_SO", { fill: { state: "as asked" } }),
  running: () => agentError("STATE_ALREADY_SO", { fill: { state: "running" } }),
  not_runnable: () => agentError("ROUTINE_NOT_RUN"),
  holds_update: () => agentError("ROUTINE_HOLDS_UPDATE"),
  unavailable: () => agentError("SCHEDULE_NOT_CHANGED"),
};

const TOLD = {
  read,
  repository,
  channel: { ...read, ...channel },
  decision,
  follow_up: followUp,
  wait,
  scheduled_work: scheduledWork,
  handoff: ofTurn,
} satisfies Record<string, Readonly<Record<string, Teller>>>;

/** The kinds of a conversation's tools, by whose reasons a refusal gives. */
export type ConversationToolKind = keyof typeof TOLD;

export function conversationReadKind(tool: string): ConversationToolKind {
  const among = (tools: readonly string[]) => tools.includes(tool);
  if (among(CHANNEL_READ_TOOL_VALUES)) return "channel";
  return among(CONVERSATION_REPOSITORY_READ_TOOL_VALUES)
    ? "repository"
    : "read";
}

/**
 * What the agent is told of a conversation tool's refusal. The control host
 * sends it beside `reason`; a runtime asks here itself for an answer that
 * brought none.
 */
export function conversationRefusalError(
  kind: ConversationToolKind,
  refused: { reason: string } & Facts,
  place: AgentPlace = { consoleOrigin: null },
): AgentError {
  const { reason } = refused;
  if (reason === "turn_not_held") return agentError("TURN_OVER");
  const tellers: Readonly<Record<string, Teller>> = TOLD[kind];
  const teller = Object.hasOwn(tellers, reason) ? tellers[reason] : undefined;
  return teller?.(place, refused) ?? agentError("FORBIDDEN");
}

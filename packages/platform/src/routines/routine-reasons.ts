import type { RoutineRunReason, RoutineSkipReason } from "@werft-ai/contracts";

/** Why a scheduled time did not run, in the words a run's agent is told. */
export const SKIP_WORDS = {
  previous_run_open: "the run before was still open",
  server_down: "the server was down",
  failed: "the run could not start",
  agent_stopped: "the agent was stopped",
  no_agent_admin: "the agent had no manager",
  place_unreachable: "the channel could not be reached",
  membership_unconfirmed: "Slack could not say who was in the channel",
  guest_instructions: "a guest wrote its instructions",
  writer_unconfirmed:
    "whoever wrote its instructions could not be told to be a member",
  channel_shared:
    "another organization shared the channel, or was invited to it, and runs there are not allowed",
  sharing_unconfirmed:
    "Slack could not say whether another organization shared the channel",
  channel_guests:
    "the channel had a guest or someone of another organization, or whether it did could not be told",
  thread_work_stopped: "the work in the thread was stopped",
  budget_refused: "the agent's budget for the month took no more work",
  budget_zero: "the agent had no budget",
  provider_refused: "the model provider refused the agent's connection",
  unchanged: "nothing it watches had changed",
  source_unreadable: "a place it watches could not be read",
  awaited_input: "the run waited for a person",
} as const satisfies Record<RoutineSkipReason, string>;

/** The same for a run that is over, as its record is read. */
export const RUN_REASON_WORDS: Readonly<Record<RoutineRunReason, string>> = {
  ...SKIP_WORDS,
  source_deleted: "a message it rests on was deleted",
};

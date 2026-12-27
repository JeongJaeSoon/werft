import type { TurnSummary } from "@werft-ai/contracts";

/**
 * A turn as a record of what ran, when and for whom, its instruction empty.
 * Fields are named one by one: one added to the turn later stays out until
 * it is named here.
 */
export const turnRecordFields = (turn: TurnSummary): TurnSummary => ({
  turn_id: turn.turn_id,
  session_id: turn.session_id,
  status: turn.status,
  message: "",
  channel: turn.channel,
  created_by: turn.created_by,
  requester: turn.requester,
  routine: turn.routine,
  slack_permalink: turn.slack_permalink,
  slack_channel: turn.slack_channel,
  source_deleted_at: turn.source_deleted_at,
  terminal_reason: turn.terminal_reason,
  error_code: turn.error_code,
  prepended_turn_id: turn.prepended_turn_id,
  checkpoint_revision: turn.checkpoint_revision,
  created_at: turn.created_at,
  started_at: turn.started_at,
  ended_at: turn.ended_at,
  context: turn.context,
  timing: turn.timing,
  ...(turn.workspace_tools_skipped !== undefined && {
    workspace_tools_skipped: turn.workspace_tools_skipped,
  }),
});

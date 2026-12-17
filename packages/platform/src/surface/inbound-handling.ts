import type {
  BindingListen,
  BindingMode,
  ConversationRollout,
} from "@werft-ai/contracts";

// The conversation layer's handling table: what becomes of one input, by the
// channel's listen setting, the place, the thread's work and the input's kind.
// Pure; the receive path asks it and does the work.

/** The lifecycle stops, checked before anything else. */
export const LIFECYCLE_STOP_VALUES = [
  "channel_archived",
  "bot_removed",
  "pending_approval",
  "agent_inactive",
  // An emergency stop of the agent's whole workspace.
  "workspace_stopped",
] as const;
export type LifecycleStop = (typeof LIFECYCLE_STOP_VALUES)[number];

/**
 * `mention`: a mention of the agent, top-level or in a thread. `top_level`
 * and `reply`: a person's unmentioned message. `web_write`: a write to the
 * channel from the web or the Conversation API. `direct_instruction`: a turn
 * sent to a session itself. `stop_request`: the requester's "stop" alone in
 * the work's thread. `command`: a person's `!` command alone, mentioning the
 * agent (or in a DM). `report` is outgoing: the work reporting to its thread.
 * `routine_run`: a routine's scheduled time, which no one wrote in the channel.
 */
export const INBOUND_INPUT_VALUES = [
  "mention",
  "top_level",
  "reply",
  "web_write",
  "direct_instruction",
  "stop_request",
  "command",
  "start_button",
  "allowed_bot_mention",
  "other_bot",
  "report",
  "routine_run",
] as const;
export type InboundInput = (typeof INBOUND_INPUT_VALUES)[number];

/**
 * A binding not in use is one the bot is out of, as far as the handling
 * table goes: left, gone, or never finished.
 */
export function lifecycleStopOf(
  place: {
    agentActive: boolean;
    channelState: string;
    workspaceStopped?: boolean;
  },
  live: { status: string },
): LifecycleStop | null {
  if (place.workspaceStopped === true) return "workspace_stopped";
  if (!place.agentActive) return "agent_inactive";
  if (place.channelState !== "active") return "channel_archived";
  if (live.status === "pending_approval") return "pending_approval";
  return live.status !== "ready" ? "bot_removed" : null;
}

export type InboundCase = {
  place: "channel" | "dm";
  /** The work bound to the input's thread: none, open, or closed. */
  work: "none" | "open" | "closed";
  /** The agent answered in the thread or was mentioned there. */
  engaged: boolean;
  input: InboundInput;
};

export type InboundContext = InboundCase & {
  rollout: ConversationRollout;
  mode: BindingMode;
  listen: BindingListen;
  lifecycleStop: LifecycleStop | null;
};

/**
 * `m2`: answer as a new message. `m1`: judge whether to step in. `buffer_m1`:
 * hold in the buffer for that judgment. `to_task`: a turn of the bound work.
 * `m1_to_task`: judged, then the work's turn or silence. `run_command`: the
 * command is done for its writer, never judged and never a turn.
 */
export const TABLE_HANDLING_VALUES = [
  "not_received",
  "lifecycle_stopped",
  "m2",
  "m1",
  "buffer_m1",
  "to_task",
  "m1_to_task",
  "drop",
  "drop_with_off_notice",
  "reject_write",
  "reject_closed_session",
  "stop_session",
  "run_command",
  "start_task",
  "expire_start",
  "outside_layer",
  "post_report",
] as const;
export type TableHandling = (typeof TABLE_HANDLING_VALUES)[number];

/**
 * `current_path`: the receive path as it was before the layer. In `shadow`
 * it carries the table's answer, for the record only.
 */
export type InboundHandling =
  | { kind: "table"; handling: TableHandling }
  | { kind: "current_path"; shadow: TableHandling | null };

// Slack input is what the binding's mode admits; a turn sent to a session and
// the work's own reports never came through it.
const NOT_SLACK_INPUT: ReadonlySet<InboundInput> = new Set([
  "web_write",
  "direct_instruction",
  "report",
]);

export function inboundHandling(context: InboundContext): InboundHandling {
  if (context.mode === "off" && !NOT_SLACK_INPUT.has(context.input)) {
    return { kind: "table", handling: "not_received" };
  }
  // A command is heard whatever the agent's switch: the current path has no
  // commands to fall back on. So is a routine's run: a person turned the
  // routine on, and nothing of it was heard in the channel.
  if (context.input === "command" || context.input === "routine_run") {
    return { kind: "table", handling: tableHandling(context) };
  }
  if (context.rollout === "off") return { kind: "current_path", shadow: null };
  const handling = tableHandling(context);
  return context.rollout === "shadow"
    ? { kind: "current_path", shadow: handling }
    : { kind: "table", handling };
}

// Under `free` a reply in a thread the agent is not part of goes to the buffer
// too. Checked in order: lifecycle, direct instruction, stop and command, bound
// thread, listen setting.
export function tableHandling(
  context: Omit<InboundContext, "rollout" | "mode">,
): TableHandling {
  const { place, work, engaged, input, listen, lifecycleStop } = context;
  if (lifecycleStop !== null) return "lifecycle_stopped";

  switch (input) {
    case "direct_instruction":
      return work === "open" ? "to_task" : "reject_closed_session";
    case "stop_request": // with no open work it is a plain reply
      if (work === "open") return "stop_session";
      break;
    case "command": // whatever the thread's work and the listen setting
      return "run_command";
    case "report":
      return "post_report";
    case "allowed_bot_mention":
      return "outside_layer";
    case "other_bot":
      return "drop";
    case "start_button":
      return listen === "off" ? "expire_start" : "start_task";
    case "routine_run": // whatever the listen setting
      return work === "open" ? "to_task" : "start_task";
  }

  // A DM has no listen setting.
  if (place === "dm") return work === "open" ? "to_task" : "m2";

  const off = listen === "off";
  if (input === "web_write") {
    // As a mention, refused where the channel listens to nothing.
    if (off) return "reject_write";
    return work === "open" ? "to_task" : "m2";
  }
  if (input === "mention") {
    // Judged first, as a reply is: a By The Way one is answered apart from
    // the work. Where the channel listens to nothing, the work hears it.
    if (work === "open") return off ? "to_task" : "m1_to_task";
    return off ? "drop_with_off_notice" : "m2";
  }
  if (input === "top_level") {
    return listen === "free" ? "buffer_m1" : "drop";
  }
  // An unmentioned reply.
  if (off) return "drop";
  if (work === "open") return "m1_to_task";
  if (work === "closed" || engaged) return "m1";
  return listen === "free" ? "buffer_m1" : "drop";
}

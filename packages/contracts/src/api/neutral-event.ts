import { TURN_EMERGENCY_STOPPED_REASON } from "../worker-protocol/turn-reasons.ts";
import type {
  EngineEvent,
  EngineEventCategory,
  ToolCall,
  ToolResult,
  TurnEnd,
  WakeupDropReason,
} from "./event.ts";

/*
 * Reads the engine-neutral fields of an event's data (event.ts), the only
 * fields a reader outside the runtime adapters may read. Each takes any
 * value, parsed or not, and returns null for a field that is absent or
 * malformed. Free of zod for the same reason as present-turn-event.
 */

// The field the control plane stores beside an event (`events.neutral`) when
// the event came from an attempt with no turn open and was put on the turn
// that attempt ended last: engine output between turns continues that turn.
// Read merged into the event's data, like every neutral field.
export const AFTER_TURN_FIELD = "after_turn";
/** The `message` of an `error` event that says only that the engine's request failed. */
export const ENGINE_REQUEST_FAILED = "Agent SDK assistant request failed";
export const BACKGROUND_TASKS_STOPPED_SUBTYPE = "background_tasks_stopped";
// The `reason` of a background_tasks_stopped event whose work was stopped
// early to give the slot to a person waiting for one. Absent: the idle grace
// ran out.
export const SEAT_HANDOVER_REASON = "seat_handover";
// The same, stopped so that a new worker takes the session's next turn.
export const WORKER_CHANGE_REASON = "worker_change";
// The same, stopped with the turn that was interrupted, open or ended.
export const TURN_INTERRUPT_REASON = "turn_interrupted";
// The same, gone with a worker that said nothing of it: the control plane
// writes the event, with no command to name.
export const WORKER_GONE_REASON = "worker_gone";
// The same, stopped while another person's turn ran on: whoever asked for it
// may not ask any more. It says nothing of other work the worker runs.
export const ASKER_GONE_REASON = "asker_gone";
// The same, stopped with the session, which was paused.
export const SESSION_PAUSE_REASON = "session_paused";
// The field the control plane stores beside such an event (`events.neutral`)
// whose reason is not for its readers: whoever asked for the work may not ask
// any more, or the pause its worker was told of ends the session.
export const STOP_UNEXPLAINED_FIELD = "stop_unexplained";
// The field the control plane stores beside such an event (`events.neutral`)
// when a person had stopped the work and the worker, of a release that is not
// told so, gave a seat handover as its reason.
export const STOPPED_BY_PERSON_FIELD = "stopped_by_person";
/** A stopped subagent among its `commands`: it runs none that names it. */
export const STOPPED_SUBAGENT = "subagent";
const STOPPED_BACKGROUND_COMMAND = /^[A-Za-z0-9._+-]{1,32}$/;
const MAX_STOPPED_BACKGROUND_COMMANDS = 16;

export const WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE =
  "workspace_paths_not_restored";
/** At most this many names travel; the rest are only counted. */
export const MAX_UNRESTORED_PATHS = 20;
/**
 * A workspace path as it may be shown in a thread or handed to an engine: a
 * file name the session itself chose, so only names of this shape, with no
 * markup or line breaks, ever leave the worker.
 */
export const UNRESTORED_PATH_PATTERN =
  /^[A-Za-z0-9._@+-][A-Za-z0-9._@+/-]{0,127}$/;

/**
 * What a restore left behind, from a `workspace_paths_not_restored` event:
 * paths the checkpoint does not keep (.gitignore, untracked links), and how
 * many there were in all. Null for anything else.
 */
export function unrestoredPathsOf(
  data: unknown,
): { paths: string[]; count: number } | null {
  const record = asRecord(data);
  if (
    record === null ||
    record.type !== "system" ||
    record.subtype !== WORKSPACE_PATHS_NOT_RESTORED_SUBTYPE ||
    !Array.isArray(record.paths)
  ) {
    return null;
  }
  const paths = record.paths
    .filter(
      (path): path is string =>
        typeof path === "string" && UNRESTORED_PATH_PATTERN.test(path),
    )
    .slice(0, MAX_UNRESTORED_PATHS);
  const count =
    typeof record.count === "number" && Number.isSafeInteger(record.count)
      ? Math.max(record.count, paths.length)
      : paths.length;
  return { paths, count };
}

export const WORKSPACE_STASH_NOT_RESTORED_SUBTYPE =
  "workspace_stash_not_restored";

export const WORKSPACE_BASE_MISSING_SUBTYPE = "workspace_base_missing";

export const WORKSPACE_STARTED_OVER_SUBTYPE = "workspace_started_over";

/**
 * What merging a checkpoint onto a branch that moved on could not settle or
 * carry, when the commit the checkpoint stood on was gone.
 */
export type ReplacedBase = {
  /** Conflicts left marked in files. */
  conflicts: number;
  /** Files kept as the branch has them. */
  kept: number;
  /** Files whose staged-only content is beside them. */
  staged: number;
  /** Commits that could not be moved, whose changes are uncommitted now. */
  commits: number;
  /** Other local branches with commits that could not be moved. */
  branches: number;
  /** Stash entries that could not be moved. */
  stashes: number;
  /** Others' branches the session had merged, gone from the remote. */
  lost?: LostBranches | undefined;
};

export const MAX_LOST_BRANCHES = 3;

/** `branches` are the names that may be shown, `count` all there were. */
export type LostBranches = { branches: string[]; count: number };

function lostBranchesOf(value: unknown): LostBranches | undefined {
  const record = asRecord(value);
  if (record === null) return undefined;
  const branches = (Array.isArray(record.branches) ? record.branches : [])
    .filter(
      (name): name is string =>
        typeof name === "string" && UNRESTORED_PATH_PATTERN.test(name),
    )
    .slice(0, MAX_LOST_BRANCHES);
  const count = Number.isSafeInteger(record.count)
    ? Math.max(record.count as number, branches.length)
    : branches.length;
  return count > 0 ? { branches, count } : undefined;
}

/** What a `workspace_base_missing` event says; null for anything else. */
export function replacedBaseOf(data: unknown): ReplacedBase | null {
  const record = asRecord(data);
  if (
    record === null ||
    record.type !== "system" ||
    record.subtype !== WORKSPACE_BASE_MISSING_SUBTYPE
  ) {
    return null;
  }
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? value
      : 0;
  const lost = lostBranchesOf(record.lost);
  return {
    conflicts: count(record.conflicts),
    kept: count(record.kept),
    staged: count(record.staged),
    commits: count(record.commits),
    branches: count(record.branches),
    stashes: count(record.stashes),
    ...(lost === undefined ? {} : { lost }),
  };
}

/** Why stash entries a checkpoint did not carry are not in the workspace. */
export type StashLeftOut = {
  /** Held files .gitignore leaves out, so the checkpoint never took them. */
  ignored: number;
  /** Left out to keep the checkpoint under its size limit. */
  overLimit: number;
  /** Carried, but git would not put them back. */
  skipped: number;
};

/**
 * What a `workspace_stash_not_restored` event says: how many stash entries
 * were left out for each reason. Null for anything else, or when none were.
 */
export function stashLeftOutOf(data: unknown): StashLeftOut | null {
  const record = asRecord(data);
  if (
    record === null ||
    record.type !== "system" ||
    record.subtype !== WORKSPACE_STASH_NOT_RESTORED_SUBTYPE
  ) {
    return null;
  }
  const count = (value: unknown) =>
    typeof value === "number" && Number.isSafeInteger(value) && value > 0
      ? value
      : 0;
  const left = {
    ignored: count(record.ignored),
    overLimit: count(record.over_limit),
    skipped: count(record.skipped),
  };
  return left.ignored + left.overLimit + left.skipped === 0 ? null : left;
}

export const UNSAVED_WORK_DROPPED_SUBTYPE = "unsaved_work_dropped";

/**
 * Why a worker went without what it could not save: its saves kept failing
 * while it was idle, its session reached its cost or token limit, its model
 * was taken off its connection, it was asked to go for another, or the server
 * it ran on was shut down.
 */
export const UNSAVED_LEFT_FOR = [
  "saves_failing",
  "session_limit",
  "model_removed",
  "worker_replaced",
  "server_stopped",
] as const;
export type UnsavedLeftFor = (typeof UNSAVED_LEFT_FOR)[number];

/** Or an emergency stop cut the session off before it was saved. */
const UNSAVED_FOR = [
  ...UNSAVED_LEFT_FOR,
  TURN_EMERGENCY_STOPPED_REASON,
] as const;
export type UnsavedFor = (typeof UNSAVED_FOR)[number];

/**
 * What an `unsaved_work_dropped` event says: when the checkpoint the session
 * goes on from was saved, null for a session never saved, and why it was not
 * saved again; an event older than `left_for` is of saves that kept failing.
 * `repository` is whether the session had one to commit and push to: one that
 * had none says so, and an event older than the field reads as one that had.
 * Null for anything else.
 */
export function unsavedWorkOf(data: unknown): {
  savedAt: string | null;
  leftFor: UnsavedFor;
  repository: boolean;
} | null {
  const record = asRecord(data);
  if (
    record === null ||
    record.type !== "system" ||
    record.subtype !== UNSAVED_WORK_DROPPED_SUBTYPE
  ) {
    return null;
  }
  return {
    savedAt: typeof record.saved_at === "string" ? record.saved_at : null,
    leftFor:
      UNSAVED_FOR.find((why) => why === record.left_for) ?? "saves_failing",
    repository: record.repository !== false,
  };
}

export const PULL_REQUEST_FOUND_SUBTYPE = "pull_request_found";

/**
 * The pull request a `pull_request_found` event names: a call opened it and
 * its answer never came. Null for anything else.
 */
export function pullRequestFoundOf(
  data: unknown,
): { number: number; url: string } | null {
  const record = asRecord(data);
  return record !== null &&
    record.type === "system" &&
    record.subtype === PULL_REQUEST_FOUND_SUBTYPE &&
    typeof record.number === "number" &&
    typeof record.url === "string"
    ? { number: record.number, url: record.url }
    : null;
}

export const MCP_SERVER_LEFT_OUT_SUBTYPE = "mcp_server_left_out";

/**
 * Why a turn runs without an MCP server's tools: the server did not say which
 * it has, the account it is used with must be connected again, or Werft does
 * not let this session reach it.
 */
export const MCP_SERVER_LEFT_OUT_FOR = [
  "no_answer",
  "account",
  "not_allowed",
] as const;
export type McpServerLeftOutFor = (typeof MCP_SERVER_LEFT_OUT_FOR)[number];

/** What an `mcp_server_left_out` event says; null for anything else. */
export function mcpServerLeftOutOf(
  data: unknown,
): { server: string; why: McpServerLeftOutFor } | null {
  const record = asRecord(data);
  const why = MCP_SERVER_LEFT_OUT_FOR.find((known) => known === record?.reason);
  return record !== null &&
    record.type === "system" &&
    record.subtype === MCP_SERVER_LEFT_OUT_SUBTYPE &&
    typeof record.server === "string" &&
    why !== undefined
    ? { server: record.server, why }
    : null;
}

export const CONTINUED_FROM_SAVE_SUBTYPE = "continued_from_save";

/**
 * When the save a session went on from was made and the last turn it went on
 * without, of a `continued_from_save` event. Null for anything else.
 */
export function continuedFromSaveOf(
  data: unknown,
): { savedAt: string; afterTurnId: string } | null {
  const record = asRecord(data);
  return record !== null &&
    record.type === "system" &&
    record.subtype === CONTINUED_FROM_SAVE_SUBTYPE &&
    typeof record.saved_at === "string" &&
    typeof record.after_turn_id === "string"
    ? { savedAt: record.saved_at, afterTurnId: record.after_turn_id }
    : null;
}

/**
 * The command names of a `background_tasks_stopped` event, or null for
 * anything else. The event arrives from a worker, so only names of that shape
 * are ever shown or handed to an engine.
 */
export function stoppedBackgroundCommands(data: unknown): string[] | null {
  const record = asRecord(data);
  if (
    record === null ||
    record.type !== "system" ||
    record.subtype !== BACKGROUND_TASKS_STOPPED_SUBTYPE ||
    !Array.isArray(record.commands)
  ) {
    return null;
  }
  return record.commands
    .filter(
      (name): name is string =>
        typeof name === "string" && STOPPED_BACKGROUND_COMMAND.test(name),
    )
    .slice(0, MAX_STOPPED_BACKGROUND_COMMANDS);
}

/**
 * Whether a `background_tasks_stopped` event stopped its work to hand the
 * slot to a waiting person. Any other value is read as the idle grace's stop.
 */
export function stoppedForSeatHandover(data: unknown): boolean {
  return asRecord(data)?.reason === SEAT_HANDOVER_REASON;
}

/** Whether it stopped its work so that a new worker takes the next turn. */
export function stoppedForWorkerChange(data: unknown): boolean {
  return asRecord(data)?.reason === WORKER_CHANGE_REASON;
}

/** Whether it stopped its work as the session was paused. */
export function stoppedForPause(data: unknown): boolean {
  return asRecord(data)?.reason === SESSION_PAUSE_REASON;
}

/** Whether its readers are told that the work stopped, and not why. */
export function stoppedUnexplained(data: unknown): boolean {
  const record = asRecord(data);
  return (
    record?.reason === ASKER_GONE_REASON ||
    record?.[STOP_UNEXPLAINED_FIELD] === true
  );
}

/** Whether the work is only said to have stopped early, with no command named. */
export function stoppedEarly(data: unknown): boolean {
  const reason = asRecord(data)?.reason;
  const commands = stoppedBackgroundCommands(data);
  return (
    commands !== null &&
    (reason === WORKER_GONE_REASON ||
      (reason === ASKER_GONE_REASON && commands.length === 0))
  );
}

/** Whether it stopped its work with the turn that was interrupted. */
export function stoppedWithTurn(data: unknown): boolean {
  const record = asRecord(data);
  return (
    record?.reason === TURN_INTERRUPT_REASON ||
    record?.[STOPPED_BY_PERSON_FIELD] === true
  );
}

const WAKEUP_DROP_REASONS: Readonly<Record<WakeupDropReason, true>> = {
  idle_exit: true,
  drained: true,
  parked: true,
  turn_stopped: true,
  budget: true,
  repeated: true,
  turned_off: true,
  paused: true,
  failed: true,
};

export type WakeupNotice =
  | { readonly kind: "set"; readonly at: string }
  | { readonly kind: "fired"; readonly at: string }
  | {
      readonly kind: "dropped";
      readonly at: string;
      readonly reason: WakeupDropReason;
    };

/**
 * A worker's wakeup notice (wakeupSetEventDataSchema and its two siblings),
 * or null for anything else: an engine's event of the same name, a reason
 * this build does not know, or a time it cannot read.
 */
export function wakeupNoticeOf(data: unknown): WakeupNotice | null {
  const record = asRecord(data);
  if (
    record === null ||
    record.type !== "system" ||
    eventEngineEvent(record) !== null ||
    typeof record.at !== "string" ||
    Number.isNaN(Date.parse(record.at))
  ) {
    return null;
  }
  const { subtype, at, reason } = record;
  if (subtype === "wakeup_set") return { kind: "set", at };
  if (subtype === "wakeup_fired") return { kind: "fired", at };
  // Own keys only: "toString" names nothing a worker sends.
  if (
    subtype === "wakeup_dropped" &&
    typeof reason === "string" &&
    Object.hasOwn(WAKEUP_DROP_REASONS, reason)
  ) {
    return { kind: "dropped", at, reason: reason as WakeupDropReason };
  }
  return null;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * The data with the neutral fields stored beside it (`events.neutral`) that
 * it lacks: a key the data holds itself is kept as it is.
 */
export function withStoredNeutralFields(
  data: unknown,
  neutral: unknown,
): unknown {
  const record = asRecord(data);
  const fields = asRecord(neutral);
  if (record === null || fields === null) return data;
  // The mark of an event that came after its turn is the control plane's
  // alone: there the stored field wins.
  const added = Object.entries(fields).filter(
    ([key]) => key === AFTER_TURN_FIELD || !(key in record),
  );
  return added.length === 0
    ? data
    : { ...record, ...Object.fromEntries(added) };
}

const CATEGORIES = new Set<string>([
  "started",
  "thinking",
  "workspace",
  "internal",
  "other",
] satisfies EngineEventCategory[]);

export function eventToolCall(data: unknown): ToolCall | null {
  const call = asRecord(asRecord(data)?.tool_call);
  if (
    typeof call?.id !== "string" ||
    call.id === "" ||
    typeof call.name !== "string" ||
    call.input === undefined
  ) {
    return null;
  }
  return { id: call.id, name: call.name, input: call.input };
}

export function eventText(data: unknown): string | null {
  const text = asRecord(data)?.text;
  return typeof text === "string" ? text : null;
}

/** Whether the event's text goes straight on from the one before it. */
export function continuesText(data: unknown): boolean {
  return asRecord(data)?.continues === true && eventText(data) !== null;
}

/**
 * Adds an event's text to `texts`, a long answer's parts as one text. A part
 * whose start is not there stands as it is.
 */
export function addEventText(texts: string[], data: unknown): void {
  const text = eventText(data);
  if (text === null) return;
  if (continuesText(data) && texts.length > 0) {
    texts[texts.length - 1] += text;
  } else texts.push(text);
}

/**
 * The text the model wrote after its last tool call, of a turn's events in
 * their order: what it said once the work was done. Read whole, unlike
 * presentTurnEvent's clipped summary.
 */
export function finalReplyText(
  events: readonly { payload: unknown }[],
): string {
  let parts: string[] = [];
  for (const { payload } of events) {
    if (eventToolCall(payload) !== null) parts = [];
    else addEventText(parts, payload);
  }
  return parts.join("\n\n").trim();
}

export function eventThinking(data: unknown): string | null {
  const thinking = asRecord(data)?.thinking;
  return typeof thinking === "string" ? thinking : null;
}

export function eventToolResult(data: unknown): ToolResult | null {
  const result = asRecord(asRecord(data)?.tool_result);
  if (
    typeof result?.tool_call_id !== "string" ||
    result.tool_call_id === "" ||
    typeof result.text !== "string" ||
    !(typeof result.is_error === "boolean" || result.is_error === null)
  ) {
    return null;
  }
  return {
    tool_call_id: result.tool_call_id,
    is_error: result.is_error,
    text: result.text,
    ...(result.not_run === true ? { not_run: true } : {}),
  };
}

export function eventEngineEvent(data: unknown): EngineEvent | null {
  const engine = asRecord(asRecord(data)?.engine_event);
  if (
    typeof engine?.name !== "string" ||
    typeof engine.category !== "string" ||
    !CATEGORIES.has(engine.category)
  ) {
    return null;
  }
  return {
    name: engine.name,
    category: engine.category as EngineEventCategory,
  };
}

export function eventTurnEnd(data: unknown): TurnEnd | null {
  const turn = asRecord(asRecord(data)?.turn);
  if (
    typeof turn?.outcome !== "string" ||
    turn.outcome === "" ||
    typeof turn.is_error !== "boolean" ||
    !(typeof turn.terminal_reason === "string" || turn.terminal_reason === null)
  ) {
    return null;
  }
  const tokens = typeof turn.tokens === "number" ? turn.tokens : null;
  return {
    outcome: turn.outcome,
    is_error: turn.is_error,
    terminal_reason: turn.terminal_reason,
    tokens,
  };
}

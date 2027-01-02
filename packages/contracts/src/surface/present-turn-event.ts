import {
  type GitHubFailureWhy,
  githubFailureWhy,
} from "../action/github-failures.ts";
import {
  type ToolOutcome,
  type ToolSkipped,
  type ToolUnavailable,
  toolOutcomesOf,
} from "../agents/tool-outcome.ts";
import type { WerftConfigFailureReason } from "../agents/werft-config.ts";
import type {
  ApprovalCheckpointFailure,
  GitHubActionFailure,
  StatusEventPhase,
} from "../api/event.ts";
import {
  continuedFromSaveOf,
  eventEngineEvent,
  eventText,
  eventThinking,
  eventToolCall,
  eventToolResult,
  eventTurnEnd,
  type LostBranches,
  type McpServerLeftOutFor,
  mcpServerLeftOutOf,
  pullRequestFoundOf,
  replacedBaseOf,
  stashLeftOutOf,
  stoppedBackgroundCommands,
  stoppedEarly,
  stoppedForPause,
  stoppedForSeatHandover,
  stoppedForWorkerChange,
  stoppedUnexplained,
  stoppedWithTurn,
  type UnsavedFor,
  unrestoredPathsOf,
  unsavedWorkOf,
  WORKSPACE_STARTED_OVER_SUBTYPE,
} from "../api/neutral-event.ts";
import type { SessionStatus } from "../api/session.ts";
import type { BudgetOwnerKind } from "../domain/budget.ts";
import { costUsdSchema, noticeUsd } from "../domain/cost.ts";
import type { SessionState } from "../domain/session-state.ts";
import { TURN_WORKER_GONE_REASON } from "../worker-protocol/turn-reasons.ts";

/*
 * Says in words what one session event is, for every surface that shows a
 * turn (the web timeline, Slack). It returns message keys and parameters, not
 * text: each surface owns its wording. It reads only the fields it knows,
 * of an engine's events only the engine-neutral ones (neutral-event.ts), and
 * never throws, so it takes any event-shaped value, parsed or not.
 *
 * Kept free of zod (type imports only) so a browser bundle that calls it does
 * not carry the schemas.
 */

export type TurnEventMessageKey =
  | `sessions.status.${SessionState}`
  | "session.event.phase.interrupting"
  | "session.event.phase.engine_stopped"
  | "session.event.kind.status"
  | "session.event.kind.system"
  | "session.event.kind.internal"
  | "session.event.kind.thinking"
  | "session.event.kind.assistant"
  | "session.event.kind.toolUse"
  | "session.event.kind.toolResult"
  | "session.event.kind.permission"
  | "session.event.kind.question"
  | "session.event.kind.result"
  | "session.event.kind.error"
  | "session.event.error.modelNotAllowed"
  | "session.event.error.modelRemoved"
  | "session.event.error.modelConnectionRemoved"
  | "session.event.error.budgetAccountUser"
  | "session.event.error.budgetAccountTeam"
  | "session.event.error.budgetAccountAgent"
  | "session.event.error.budgetAccountUserZoned"
  | "session.event.error.budgetAccountTeamZoned"
  | "session.event.error.budgetAccountAgentZoned"
  | "session.event.error.budgetAccountUserDated"
  | "session.event.error.budgetAccountTeamDated"
  | "session.event.error.budgetAccountAgentDated"
  | "session.event.error.agentBudgetZero"
  | "session.event.error.budgetReserve"
  | "session.event.error.budgetShort"
  | "session.event.error.budgetShortZoned"
  | "session.event.error.budgetShortDated"
  | "session.event.error.budgetHeld"
  | "session.event.error.sessionSpend"
  | "session.event.error.sessionUnknownPriceTokens"
  | "session.event.noCapacity"
  | "session.event.noCapacityPaused"
  | "session.event.workerOwnershipLost"
  | "session.event.workerGone"
  | "session.event.cutTurnRetrying"
  | "session.event.cutTurnGaveUp"
  | "session.event.answeredUnsaved"
  | "session.event.drainHeld"
  | "session.event.modelMigrated"
  | "session.event.agentSettingsChanged"
  | "session.event.agentSettingsChangedModel"
  | "session.event.mcpToolsChanged"
  | "session.event.workerImageReplaced"
  | "session.event.isolationLowered"
  | "session.event.configPrevious"
  | "session.event.configDefault"
  | "session.event.configBlocked"
  | "session.event.configUnavailable"
  // Of sessions from before Werft installed the versions itself.
  | "session.event.configTools"
  | "session.event.toolUsed"
  | `session.event.toolKept.${ToolUnavailable}`
  | "session.event.toolImageRuns"
  | "session.event.toolNone"
  | `session.event.toolSkipped.${ToolSkipped}`
  | "session.event.toolMore"
  | "session.event.commandsGiven"
  | `session.event.commandResult.${WerftConfigFailureReason | "succeeded"}`
  | "session.event.commandResult.refused.reason"
  | "session.event.commandsStopped"
  | "session.event.checkpointRestoreFallback"
  | "session.event.archivedEventsLost"
  | "session.event.workspacePathsNotRestored"
  | "session.event.workspacePathsNotRestoredUnnamed"
  | "session.event.workspacePathsNotRestoredUnnamed.one"
  | "session.event.workspaceStashNotRestored"
  | "session.event.workspaceBaseMissing"
  | "session.event.mergedBranchesLost"
  | "session.event.mergedBranchesLost.more"
  | "session.event.mergedBranchesLost.unnamed"
  | "session.event.workspaceStartedOver"
  | "session.event.workspaceStartedOver.damaged"
  | "session.event.pullRequestFound"
  | "session.event.unsavedWorkDropped"
  | "session.event.unsavedWorkDropped.neverSaved"
  | "session.event.unsavedWorkDropped.sessionLimit"
  | "session.event.unsavedWorkDropped.sessionLimit.neverSaved"
  | "session.event.unsavedWorkDropped.modelRemoved"
  | "session.event.unsavedWorkDropped.modelRemoved.neverSaved"
  | "session.event.unsavedWorkDropped.workerReplaced"
  | "session.event.unsavedWorkDropped.workerReplaced.neverSaved"
  | "session.event.unsavedWorkDropped.noRepository"
  | "session.event.unsavedWorkDropped.neverSaved.noRepository"
  | "session.event.unsavedWorkDropped.sessionLimit.noRepository"
  | "session.event.unsavedWorkDropped.sessionLimit.neverSaved.noRepository"
  | "session.event.unsavedWorkDropped.modelRemoved.noRepository"
  | "session.event.unsavedWorkDropped.modelRemoved.neverSaved.noRepository"
  | "session.event.unsavedWorkDropped.workerReplaced.noRepository"
  | "session.event.unsavedWorkDropped.workerReplaced.neverSaved.noRepository"
  | "session.event.unsavedWorkDropped.serverStopped"
  | "session.event.unsavedWorkDropped.serverStopped.neverSaved"
  | "session.event.unsavedWorkDropped.serverStopped.noRepository"
  | "session.event.unsavedWorkDropped.serverStopped.neverSaved.noRepository"
  | "session.event.unsavedWorkDropped.emergencyStopped"
  | "session.event.unsavedWorkDropped.emergencyStopped.neverSaved"
  | "session.event.unsavedWorkDropped.emergencyStopped.noRepository"
  | "session.event.unsavedWorkDropped.emergencyStopped.neverSaved.noRepository"
  | "session.event.continuedFromSave"
  | `session.event.approvalCheckpointFailed.${ApprovalCheckpointFailure}`
  | "session.event.repositoryRestoreFailed"
  | "session.event.backgroundTasksStopped"
  | "session.event.backgroundTasksStopped.seatHandover"
  | "session.event.backgroundTasksStopped.sessionPause"
  | "session.event.backgroundTasksStopped.turnInterrupt"
  | "session.event.backgroundTasksStopped.unexplained"
  | "session.event.backgroundTasksStopped.workerChange"
  | "session.event.backgroundTasksStopped.workerGone"
  | "session.event.catalogMcpSkipped"
  | `session.event.mcpServerLeftOut.${McpServerLeftOutFor}`
  | "session.event.lookAroundInterjected"
  | "session.event.noApprover"
  | "session.event.noApproverChannel"
  | "session.event.unattendedRefusal"
  | "session.event.unattendedRefusal.tool"
  | "session.event.unattendedRefusal.toolWhy"
  | `session.event.githubFailed.${GitHubActionFailure}`
  | `session.githubFailure.${GitHubFailureWhy}`
  | "session.githubFailure.files"
  | "session.event.inputWaitParked"
  | "session.event.inputWaitExpired"
  | "session.event.inputWaitHeld"
  | "session.event.inputWaitEnded"
  | "session.event.inputWaitTeamChanged"
  | "session.event.inputWaitUnused"
  | "session.event.agentDeleted"
  | "session.event.conversationHidden"
  | "session.event.permissionRevoked"
  | "session.event.sourceDeleted"
  | "session.event.codeChannelArchived"
  | "session.event.turnStopped"
  | "session.event.turnCancelled"
  | "session.event.takenAlong"
  | "session.event.takenAlongUnwritten"
  | "session.event.heavyTokenUsePaused"
  | "session.event.threadPostsStopped"
  | "session.event.threadPostHeld.checking"
  | "session.event.threadPostHeld.not_in_channel"
  | "session.event.threadPostHeld.not_checked"
  | "session.event.startedOver"
  | "session.event.init"
  | "session.event.vcsChanged"
  | "session.event.thinkingTokens"
  | "session.event.thought"
  | "session.event.toolResult"
  | "session.event.toolResult.unknown"
  | "session.event.toolResult.ok"
  | "session.event.toolResult.error"
  | "session.event.toolResult.notRun"
  | "session.event.toolResult.lines"
  | "session.event.modelFailed.busy"
  | "session.event.modelFailed.error"
  | "session.event.modelFailed.interrupted"
  | "session.event.modelFailed.refused"
  | "session.event.modelFailed.unreached"
  | "session.event.result.success"
  | "session.event.result.failed"
  | "session.event.result.other"
  | "session.event.result.tokens";

export interface TurnEventMessage {
  readonly key: TurnEventMessageKey;
  readonly params?: Readonly<Record<string, string | number>>;
}

/** Event text shown as it came, such as a reply or a tool's first line. */
export interface TurnEventText {
  readonly text: string;
}

export type TurnEventPart = TurnEventMessage | TurnEventText;

export interface TurnEventPresentation {
  readonly label: TurnEventMessage;
  /** Shown joined by " · ". Empty: the event has nothing to show. */
  readonly summary: readonly TurnEventPart[];
  /** Longer text shown folded under the summary. */
  readonly detail?: string;
  /**
   * What the agent said, whole and trimmed: a surface that can show a reply
   * in full reads this; `summary` keeps its clipped start for one-line spots.
   * Markdown as the model wrote it.
   */
  readonly reply?: string;
  readonly error?: boolean;
  /**
   * `debug`: SDK bookkeeping, shown only when asked for. `thinking_tick`:
   * one batch of thinking tokens, which a reader folds into one line per
   * run with the run's count as `count`.
   */
  readonly fold?: "debug" | "thinking_tick";
}

export interface TurnEventContext {
  /** A tool result's call, when the reader paired them. */
  readonly toolName?: string | undefined;
}

// What a reader shows for an event it cannot read: the turn is still going.
const GENERIC: TurnEventPresentation = {
  label: { key: "sessions.status.running" },
  summary: [],
};

type BudgetLiftMessages = {
  plain: TurnEventMessageKey;
  zoned: TurnEventMessageKey;
  dated: TurnEventMessageKey;
};

/**
 * A budget account refusal's words per owner; `zoned` names the month's zone,
 * `dated` also the day it lifts on.
 */
export const BUDGET_ACCOUNT_EVENT_MESSAGES: Readonly<
  Record<BudgetOwnerKind, BudgetLiftMessages>
> = {
  user: {
    plain: "session.event.error.budgetAccountUser",
    zoned: "session.event.error.budgetAccountUserZoned",
    dated: "session.event.error.budgetAccountUserDated",
  },
  team: {
    plain: "session.event.error.budgetAccountTeam",
    zoned: "session.event.error.budgetAccountTeamZoned",
    dated: "session.event.error.budgetAccountTeamDated",
  },
  agent: {
    plain: "session.event.error.budgetAccountAgent",
    zoned: "session.event.error.budgetAccountAgentZoned",
    dated: "session.event.error.budgetAccountAgentDated",
  },
};

/** And of a call that costs more than is left, to who may not see amounts. */
export const BUDGET_SHORT_EVENT_MESSAGES: Readonly<BudgetLiftMessages> = {
  plain: "session.event.error.budgetShort",
  zoned: "session.event.error.budgetShortZoned",
  dated: "session.event.error.budgetShortDated",
};

const UNSAVED_WORK_KEYS = {
  saves_failing: {
    repository: {
      saved: "session.event.unsavedWorkDropped",
      neverSaved: "session.event.unsavedWorkDropped.neverSaved",
    },
    noRepository: {
      saved: "session.event.unsavedWorkDropped.noRepository",
      neverSaved: "session.event.unsavedWorkDropped.neverSaved.noRepository",
    },
  },
  session_limit: {
    repository: {
      saved: "session.event.unsavedWorkDropped.sessionLimit",
      neverSaved: "session.event.unsavedWorkDropped.sessionLimit.neverSaved",
    },
    noRepository: {
      saved: "session.event.unsavedWorkDropped.sessionLimit.noRepository",
      neverSaved:
        "session.event.unsavedWorkDropped.sessionLimit.neverSaved.noRepository",
    },
  },
  model_removed: {
    repository: {
      saved: "session.event.unsavedWorkDropped.modelRemoved",
      neverSaved: "session.event.unsavedWorkDropped.modelRemoved.neverSaved",
    },
    noRepository: {
      saved: "session.event.unsavedWorkDropped.modelRemoved.noRepository",
      neverSaved:
        "session.event.unsavedWorkDropped.modelRemoved.neverSaved.noRepository",
    },
  },
  worker_replaced: {
    repository: {
      saved: "session.event.unsavedWorkDropped.workerReplaced",
      neverSaved: "session.event.unsavedWorkDropped.workerReplaced.neverSaved",
    },
    noRepository: {
      saved: "session.event.unsavedWorkDropped.workerReplaced.noRepository",
      neverSaved:
        "session.event.unsavedWorkDropped.workerReplaced.neverSaved.noRepository",
    },
  },
  server_stopped: {
    repository: {
      saved: "session.event.unsavedWorkDropped.serverStopped",
      neverSaved: "session.event.unsavedWorkDropped.serverStopped.neverSaved",
    },
    noRepository: {
      saved: "session.event.unsavedWorkDropped.serverStopped.noRepository",
      neverSaved:
        "session.event.unsavedWorkDropped.serverStopped.neverSaved.noRepository",
    },
  },
  emergency_stopped: {
    repository: {
      saved: "session.event.unsavedWorkDropped.emergencyStopped",
      neverSaved:
        "session.event.unsavedWorkDropped.emergencyStopped.neverSaved",
    },
    noRepository: {
      saved: "session.event.unsavedWorkDropped.emergencyStopped.noRepository",
      neverSaved:
        "session.event.unsavedWorkDropped.emergencyStopped.neverSaved.noRepository",
    },
  },
} as const satisfies Record<
  UnsavedFor,
  Record<
    "repository" | "noRepository",
    Record<"saved" | "neverSaved", TurnEventMessageKey>
  >
>;

const SUMMARY_MAX = 200;
// Tool inputs can carry tokens or long scripts: a summary shows only a start.
const INPUT_MAX = 80;
const DETAIL_MAX = 2000;

const SESSION_STATUSES = new Set<string>([
  "queued",
  "running",
  "needs_input",
  "idle",
  "failed",
  "stopped",
] satisfies SessionStatus[]);
const CONTROL_PHASES = new Set<string>([
  "interrupting",
  "engine_stopped",
] satisfies Exclude<StatusEventPhase, SessionStatus>[]);

function phaseMessage(phase: unknown): TurnEventMessage | null {
  if (typeof phase !== "string") return null;
  if (SESSION_STATUSES.has(phase)) {
    const status = phase as SessionStatus;
    return {
      key: `sessions.status.${status === "failed" ? "needs_look" : status}`,
    };
  }
  if (CONTROL_PHASES.has(phase)) {
    return {
      key: `session.event.phase.${phase as "interrupting" | "engine_stopped"}`,
    };
  }
  return null;
}

function message(
  key: TurnEventMessageKey,
  params?: Record<string, string | number>,
): TurnEventMessage {
  return params ? { key, params } : { key };
}

function toolOutcomeMessages(one: ToolOutcome): TurnEventMessage[] {
  const tool = clip(one.tool);
  const words = {
    name: clip([one.tool, one.asked].filter((word) => word !== "").join(" ")),
    file: clip(one.file),
  };
  switch (one.kind) {
    case "used":
      return [
        message("session.event.toolUsed", {
          tool,
          version: clip(one.version),
          file: words.file,
        }),
      ];
    case "kept":
      return [
        message(`session.event.toolKept.${one.because}`, words),
        one.version === null
          ? message("session.event.toolNone", { tool })
          : message("session.event.toolImageRuns", {
              tool,
              version: clip(one.version),
            }),
      ];
    case "skipped":
      return [message(`session.event.toolSkipped.${one.because}`, words)];
  }
}

function lostBranchesMessage({
  branches,
  count,
}: LostBranches): TurnEventMessage {
  if (branches.length === 0) {
    return message("session.event.mergedBranchesLost.unnamed", { count });
  }
  const names = clip(branches.join(", "));
  const more = count - branches.length;
  return more > 0
    ? message("session.event.mergedBranchesLost.more", { names, more })
    : message("session.event.mergedBranchesLost", { names });
}

/** The words for a `background_tasks_stopped` event, by why the work stopped. */
export function backgroundTasksStoppedKey(
  data: unknown,
):
  | "session.event.backgroundTasksStopped"
  | "session.event.backgroundTasksStopped.seatHandover"
  | "session.event.backgroundTasksStopped.sessionPause"
  | "session.event.backgroundTasksStopped.turnInterrupt"
  | "session.event.backgroundTasksStopped.unexplained"
  | "session.event.backgroundTasksStopped.workerChange" {
  if (stoppedWithTurn(data)) {
    return "session.event.backgroundTasksStopped.turnInterrupt";
  }
  if (stoppedUnexplained(data)) {
    return "session.event.backgroundTasksStopped.unexplained";
  }
  if (stoppedForPause(data)) {
    return "session.event.backgroundTasksStopped.sessionPause";
  }
  if (stoppedForWorkerChange(data)) {
    return "session.event.backgroundTasksStopped.workerChange";
  }
  return stoppedForSeatHandover(data)
    ? "session.event.backgroundTasksStopped.seatHandover"
    : "session.event.backgroundTasksStopped";
}

function clip(text: string, max = SUMMARY_MAX) {
  return text.length > max ? `${text.slice(0, max)}…` : text;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

function firstLine(text: string) {
  return text.trim().split("\n")[0]?.trim() ?? "";
}

// The first of these an input has names what a call is about: Bash's
// description before its command, a file tool's path, a search's pattern.
const INPUT_KEYS = [
  "description",
  "command",
  "file_path",
  "notebook_path",
  "path",
  "pattern",
  "url",
  "query",
] as const;

function inputSummary(input: unknown) {
  const fields = asRecord(input);
  if (!fields) return null;
  for (const key of INPUT_KEYS) {
    const value = fields[key];
    if (typeof value === "string" && value.trim()) {
      return clip(firstLine(value), INPUT_MAX);
    }
  }
  return null;
}

function toolCall(name: string, input: unknown) {
  const about = inputSummary(input);
  return about ? `${name}: ${about}` : name;
}

function text(value: string): TurnEventPart[] {
  return value ? [{ text: value }] : [];
}

function question(data: Record<string, unknown>): TurnEventPresentation {
  const questions = asRecord(data.input)?.questions;
  const prompts = Array.isArray(questions)
    ? questions
        .flatMap((entry) => {
          const fields = asRecord(entry);
          // The worker sends `prompt`; `question` is the SDK's own input.
          const prompt = fields?.prompt ?? fields?.question;
          return typeof prompt === "string" ? [prompt] : [];
        })
        .join(" / ")
    : "";
  const tool = typeof data.tool === "string" ? data.tool : "";
  return {
    label: message(
      data.kind === "permission"
        ? "session.event.kind.permission"
        : "session.event.kind.question",
    ),
    summary: text(
      prompts
        ? clip(prompts)
        : tool
          ? toolCall(tool, data.input)
          : (inputSummary(data.input) ?? ""),
    ),
  };
}

function assistant(data: Record<string, unknown>): TurnEventPresentation {
  const reply = eventText(data)?.trim();
  if (reply) {
    return {
      label: message("session.event.kind.assistant"),
      summary: text(clip(reply)),
      reply,
    };
  }
  const call = eventToolCall(data);
  if (call) {
    return {
      label: message("session.event.kind.toolUse"),
      summary: text(toolCall(call.name, call.input)),
    };
  }
  const thinking = eventThinking(data);
  if (thinking !== null) {
    const thought = thinking.trim();
    return {
      label: message("session.event.kind.thinking"),
      summary: [message("session.event.thought")],
      ...(thought ? { detail: clip(thought, DETAIL_MAX) } : {}),
    };
  }
  return { label: message("session.event.kind.assistant"), summary: [] };
}

function toolResult(
  data: Record<string, unknown>,
  toolName: string | undefined,
): TurnEventPresentation {
  const tool = toolName ?? "";
  const result = eventToolResult(data);
  const notRun = result?.not_run === true;
  const failed = result?.is_error === true && !notRun;
  const body = (result?.text ?? "").trim();
  const lines = body ? body.split("\n").length : 0;
  return {
    label: message("session.event.kind.toolResult"),
    summary: [
      tool
        ? message("session.event.toolResult", { tool })
        : message("session.event.toolResult.unknown"),
      message(
        notRun
          ? "session.event.toolResult.notRun"
          : failed
            ? "session.event.toolResult.error"
            : "session.event.toolResult.ok",
      ),
      ...text(body ? clip(firstLine(body), INPUT_MAX) : ""),
      ...(lines > 1
        ? [message("session.event.toolResult.lines", { count: lines })]
        : []),
    ],
    error: failed,
  };
}

/**
 * The control plane's notice of a request refused because no one may answer
 * it, told apart by the fields only it writes: an engine's own system event
 * of the same name carries neither.
 */
/**
 * The stage of the control plane's record that a turn's requests parked or
 * lapsed unanswered (declined, held for an answer, or its turn's end) or were
 * cancelled as the agent's managing team changed, or that the calls they
 * allowed never ran, those a reader of the session is told of; null for
 * anything else, a lost wait included.
 */
export function inputWaitNoticeStage(
  data: Record<string, unknown>,
): "parked" | "expired" | "held" | "ended" | "team_changed" | "unused" | null {
  return data.subtype === "input_wait" &&
    eventEngineEvent(data) === null &&
    Array.isArray(data.request_ids) &&
    (data.stage === "parked" ||
      data.stage === "expired" ||
      data.stage === "held" ||
      data.stage === "ended" ||
      data.stage === "team_changed" ||
      data.stage === "unused")
    ? data.stage
    : null;
}

export function isNoApproverNotice(data: Record<string, unknown>): boolean {
  return (
    data.subtype === "no_approver" &&
    eventEngineEvent(data) === null &&
    typeof data.request_id === "string" &&
    typeof data.place === "string"
  );
}

/** A routine's work was refused it with nobody asked. */
export function isUnattendedRefusal(data: Record<string, unknown>): boolean {
  return (
    data.subtype === "unattended_refusal" &&
    eventEngineEvent(data) === null &&
    typeof data.request_id === "string"
  );
}

const GITHUB_ACTION_FAILURES: Record<GitHubActionFailure, true> = {
  push_failed: true,
  push_cancelled: true,
  pr_failed: true,
  pr_closed: true,
  pr_uncertain: true,
};

/** What did not happen and why, of a `github_action_failed` event. */
export function githubActionFailureOf(
  data: Record<string, unknown>,
): TurnEventMessage[] | null {
  const { subtype, result, repository, branch, reason } = data;
  if (
    subtype !== "github_action_failed" ||
    eventEngineEvent(data) !== null ||
    typeof result !== "string" ||
    !Object.hasOwn(GITHUB_ACTION_FAILURES, result) ||
    typeof repository !== "string" ||
    typeof branch !== "string"
  ) {
    return null;
  }
  const why = githubFailureWhy(typeof reason === "string" ? reason : null);
  const files = Array.isArray(data.files) ? data.files.join(", ") : "";
  return [
    message(`session.event.githubFailed.${result as GitHubActionFailure}`, {
      repository: clip(repository),
      branch: clip(branch),
    }),
    message(`session.githubFailure.${why}`),
    ...(files === ""
      ? []
      : [message("session.githubFailure.files", { files })]),
  ];
}

const MCP_SERVER_LEFT_OUT_KEY: Record<
  McpServerLeftOutFor,
  TurnEventMessageKey
> = {
  no_answer: "session.event.mcpServerLeftOut.no_answer",
  account: "session.event.mcpServerLeftOut.account",
  not_allowed: "session.event.mcpServerLeftOut.not_allowed",
};

function system(data: Record<string, unknown>): TurnEventPresentation {
  const label = message("session.event.kind.system");
  const engine = eventEngineEvent(data);
  // Without engine_event it is one the control plane wrote, named by its
  // own subtype.
  if (engine === null) {
    if (
      data.subtype === "model_migrated" &&
      typeof data.from === "string" &&
      typeof data.to === "string"
    ) {
      return {
        label,
        summary: [
          message("session.event.modelMigrated", {
            from: clip(data.from),
            to: clip(data.to),
          }),
        ],
      };
    }
    if (data.subtype === "turn_drain_held") {
      return { label, summary: [message("session.event.drainHeld")] };
    }
    if (data.subtype === WORKSPACE_STARTED_OVER_SUBTYPE) {
      return {
        label,
        summary: [
          message(
            data.checkpoint_damaged === true
              ? "session.event.workspaceStartedOver.damaged"
              : "session.event.workspaceStartedOver",
          ),
        ],
      };
    }
    // The settings ids it carries name nothing to a reader, and are null to one
    // who is not told of the agent; the models do, and an event from before
    // they were recorded has none.
    if (
      data.subtype === "agent_settings_changed" &&
      data.from !== undefined &&
      data.to !== undefined
    ) {
      return {
        label,
        summary: [
          typeof data.from_model === "string" &&
          typeof data.to_model === "string"
            ? message("session.event.agentSettingsChangedModel", {
                from: clip(data.from_model),
                to: clip(data.to_model),
              })
            : message(
                // No setting need have moved: another account's tools do.
                data.only === "mcp"
                  ? "session.event.mcpToolsChanged"
                  : "session.event.agentSettingsChanged",
              ),
        ],
      };
    }
    if (
      data.subtype === "worker_image_replaced" &&
      data.reason === "retracted" &&
      typeof data.from === "string" &&
      typeof data.to === "string"
    ) {
      return {
        label,
        summary: [
          message("session.event.workerImageReplaced", {
            from: clip(data.from),
            to: clip(data.to),
          }),
        ],
      };
    }
    if (
      data.subtype === "repository_environment" &&
      Array.isArray(data.repositories) &&
      data.repositories.every((id) => typeof id === "string")
    ) {
      const keys = {
        config_previous: "session.event.configPrevious",
        config_default: "session.event.configDefault",
        docker_blocked: "session.event.configBlocked",
        docker_unavailable: "session.event.configUnavailable",
        tool_image_unavailable: "session.event.configTools",
      } as const;
      if (typeof data.reason === "string" && Object.hasOwn(keys, data.reason)) {
        return {
          label,
          summary: [
            message(keys[data.reason as keyof typeof keys], {
              repositories: clip(data.repositories.join(", ")),
            }),
          ],
        };
      }
    }
    const tools = toolOutcomesOf(data);
    if (tools.length > 0) {
      const more =
        typeof data.more === "number" && data.more > 0
          ? [message("session.event.toolMore", { count: String(data.more) })]
          : [];
      return {
        label,
        summary: [...tools.flatMap(toolOutcomeMessages), ...more],
      };
    }
    if (
      data.subtype === "isolation_lowered" &&
      data.from === "highest" &&
      data.to === "standard" &&
      data.reason === "highest_unavailable"
    ) {
      return {
        label,
        summary: [message("session.event.isolationLowered")],
      };
    }
    // The server's own record that a restore went back to an earlier
    // checkpoint; an engine event of the same name carries engine_event.
    if (
      data.subtype === "checkpoint_restore_fallback" &&
      typeof data.restored_revision === "number"
    ) {
      return {
        label,
        summary: [message("session.event.checkpointRestoreFallback")],
      };
    }
    if (
      data.subtype === "archived_events_lost" &&
      typeof data.event_count === "number"
    ) {
      return {
        label,
        summary: [
          message("session.event.archivedEventsLost", {
            count: String(data.event_count),
          }),
        ],
      };
    }
    if (
      data.subtype === "approval_checkpoint_failed" &&
      (data.reason === "capture_failed" ||
        data.reason === "capture_timed_out" ||
        data.reason === "verification_failed")
    ) {
      return {
        label,
        summary: [
          message(`session.event.approvalCheckpointFailed.${data.reason}`),
        ],
      };
    }
    const unrestored = unrestoredPathsOf(data);
    if (unrestored !== null && unrestored.paths.length > 0) {
      return {
        label,
        summary: [
          message("session.event.workspacePathsNotRestored", {
            paths: clip(unrestored.paths.join(", ")),
            count: String(unrestored.count),
          }),
        ],
      };
    }
    if (unrestored !== null && unrestored.count > 0) {
      return {
        label,
        summary: [
          message(
            unrestored.count === 1
              ? "session.event.workspacePathsNotRestoredUnnamed.one"
              : "session.event.workspacePathsNotRestoredUnnamed",
            {
              count: String(unrestored.count),
            },
          ),
        ],
      };
    }
    const replaced = replacedBaseOf(data);
    if (replaced !== null) {
      return {
        label,
        summary: [
          message("session.event.workspaceBaseMissing", {
            conflicts: String(replaced.conflicts),
            kept: String(replaced.kept),
            commits: String(replaced.commits),
            branches: String(replaced.branches),
            stashes: String(replaced.stashes),
          }),
          ...(replaced.lost === undefined
            ? []
            : [lostBranchesMessage(replaced.lost)]),
        ],
      };
    }
    const stash = stashLeftOutOf(data);
    if (stash !== null) {
      return {
        label,
        summary: [
          message("session.event.workspaceStashNotRestored", {
            count: String(stash.ignored + stash.overLimit + stash.skipped),
            ignored: String(stash.ignored),
            overLimit: String(stash.overLimit),
            skipped: String(stash.skipped),
          }),
        ],
      };
    }
    const unsaved = unsavedWorkOf(data);
    if (unsaved !== null) {
      const { savedAt, leftFor, repository } = unsaved;
      const keys =
        UNSAVED_WORK_KEYS[leftFor][repository ? "repository" : "noRepository"];
      return {
        label,
        summary: [
          savedAt === null
            ? message(keys.neverSaved)
            : message(keys.saved, { savedAt }),
        ],
      };
    }
    const found = pullRequestFoundOf(data);
    if (found !== null) {
      return {
        label,
        summary: [
          message("session.event.pullRequestFound", {
            number: String(found.number),
          }),
        ],
      };
    }
    const wentOn = continuedFromSaveOf(data);
    if (wentOn !== null) {
      const { savedAt } = wentOn;
      return {
        label,
        summary: [message("session.event.continuedFromSave", { savedAt })],
      };
    }
    if (stoppedEarly(data)) {
      return {
        label,
        summary: [message("session.event.backgroundTasksStopped.workerGone")],
      };
    }
    const stopped = stoppedBackgroundCommands(data);
    if (stopped !== null && stopped.length > 0) {
      return {
        label,
        summary: [
          message(backgroundTasksStoppedKey(data), {
            commands: clip(stopped.join(", ")),
          }),
        ],
      };
    }
    if (typeof data.repository === "string") {
      const words = { repository: clip(data.repository) };
      if (data.subtype === "repository_commands") {
        return {
          label,
          summary: [message("session.event.commandsGiven", words)],
        };
      }
      const results = {
        succeeded: "session.event.commandResult.succeeded",
        refused: "session.event.commandResult.refused",
        command_failed: "session.event.commandResult.command_failed",
        no_result: "session.event.commandResult.no_result",
      } as const;
      if (
        data.subtype === "repository_command_result" &&
        typeof data.outcome === "string" &&
        Object.hasOwn(results, data.outcome)
      ) {
        const key = results[data.outcome as keyof typeof results];
        return {
          label,
          summary: [
            data.outcome === "refused" && typeof data.reason === "string"
              ? message("session.event.commandResult.refused.reason", {
                  ...words,
                  reason: clip(data.reason, 500),
                })
              : message(key, words),
          ],
        };
      }
      if (data.subtype === "repository_commands_stopped") {
        return {
          label,
          summary: [message("session.event.commandsStopped", words)],
        };
      }
    }
    if (
      data.subtype === "repository_restore_failed" &&
      typeof data.repository_id === "string" &&
      typeof data.commit === "string"
    ) {
      return {
        label,
        summary: [
          message("session.event.repositoryRestoreFailed", {
            repository: clip(data.repository_id),
            commit: data.commit.slice(0, 12),
          }),
        ],
      };
    }
    if (
      data.subtype === "catalog_mcp_skipped" &&
      typeof data.server === "string"
    ) {
      return {
        label,
        summary: [
          message("session.event.catalogMcpSkipped", {
            server: clip(data.server),
          }),
        ],
      };
    }
    const leftOut = mcpServerLeftOutOf(data);
    if (leftOut !== null) {
      return {
        label,
        summary: [
          message(MCP_SERVER_LEFT_OUT_KEY[leftOut.why], {
            server: clip(leftOut.server),
          }),
        ],
      };
    }
    if (data.subtype === "look_around_interjected") {
      return {
        label,
        summary: [message("session.event.lookAroundInterjected")],
      };
    }
    const waited = inputWaitNoticeStage(data);
    if (waited !== null) {
      return {
        label,
        summary: [
          message(
            (
              {
                parked: "session.event.inputWaitParked",
                expired: "session.event.inputWaitExpired",
                held: "session.event.inputWaitHeld",
                ended: "session.event.inputWaitEnded",
                team_changed: "session.event.inputWaitTeamChanged",
                unused: "session.event.inputWaitUnused",
              } as const
            )[waited],
          ),
        ],
      };
    }
    const failed = githubActionFailureOf(data);
    if (failed !== null) return { label, summary: failed, error: true };
    if (isNoApproverNotice(data)) {
      return {
        label,
        summary: [
          message(
            data.place === "private_channel"
              ? "session.event.noApproverChannel"
              : "session.event.noApprover",
          ),
        ],
        error: true,
      };
    }
    if (isUnattendedRefusal(data)) {
      const { tool, reason } = data;
      return {
        label,
        summary: [
          typeof tool !== "string"
            ? message("session.event.unattendedRefusal")
            : typeof reason !== "string"
              ? message("session.event.unattendedRefusal.tool", {
                  tool: clip(tool),
                })
              : message("session.event.unattendedRefusal.toolWhy", {
                  tool: clip(tool),
                  reason: clip(reason),
                }),
        ],
      };
    }
    return { label, summary: text(String(data.subtype ?? "")) };
  }
  switch (engine.category) {
    case "thinking":
      return {
        label: message("session.event.kind.thinking"),
        summary: [message("session.event.thinkingTokens", { count: 1 })],
        fold: "thinking_tick",
      };
    case "started":
      return { label, summary: [message("session.event.init")] };
    case "workspace":
      return { label, summary: [message("session.event.vcsChanged")] };
    case "internal":
      return {
        label: message("session.event.kind.internal"),
        summary: text(engine.name),
        fold: "debug",
      };
    default:
      return { label, summary: text(engine.name) };
  }
}

export function presentTurnEvent(
  event: { readonly event: string; readonly data?: unknown },
  context: TurnEventContext = {},
): TurnEventPresentation {
  // Event data is JSON from the worker: a field such as {"toString": null}
  // makes String() throw, and a reader must still get a line.
  try {
    return present(event, context);
  } catch {
    return GENERIC;
  }
}

function present(
  event: { readonly event: string; readonly data?: unknown },
  context: TurnEventContext,
): TurnEventPresentation {
  const data = asRecord(event.data);
  // A tool result's payload is whatever the tool returned, not always a record.
  if (event.event === "tool_result") {
    return toolResult(data ?? {}, context.toolName);
  }
  if (!data) return GENERIC;
  switch (event.event) {
    case "status": {
      // Kept as a literal: this file stays free of the zod-bearing error.ts.
      if (data.code === "NO_CAPACITY") {
        return {
          label: message("session.event.kind.status"),
          summary: [
            message(
              data.admission_state === "paused"
                ? "session.event.noCapacityPaused"
                : "session.event.noCapacity",
            ),
          ],
          error: true,
        };
      }
      if (data.code === "WORKER_OWNERSHIP_LOST") {
        // One code for both ends: the turn's reason says which. A status
        // from before the field names none, and reads as the lost lease.
        // Whether the input runs again by itself, or ran its last time, or the
        // turn had given its answer, says more than either.
        return {
          label: message("session.event.kind.status"),
          summary: [
            message(
              data.retry === "again"
                ? "session.event.cutTurnRetrying"
                : data.retry === "gave_up"
                  ? "session.event.cutTurnGaveUp"
                  : data.retry === "answered"
                    ? "session.event.answeredUnsaved"
                    : data.terminal_reason === TURN_WORKER_GONE_REASON
                      ? "session.event.workerGone"
                      : "session.event.workerOwnershipLost",
            ),
          ],
          error: true,
        };
      }
      // A status event names a code only for a failure: one this build no
      // longer words (a removed engine's) still reads as one, by its code.
      if (typeof data.code === "string" && data.code !== "") {
        return {
          label: message("session.event.kind.status"),
          summary: text(clip(data.code)),
          error: true,
        };
      }
      const phase = phaseMessage(data.phase);
      return phase
        ? { label: message("session.event.kind.status"), summary: [phase] }
        : GENERIC;
    }
    case "error":
      // Kept as a literal: this file stays free of the zod-bearing event.ts.
      if (data.code === "MODEL_NOT_ALLOWED" && typeof data.model === "string") {
        // A stop names its connection; a cut written before stops does not.
        if (
          data.cause !== "connection_removed" &&
          typeof data.connection_id === "string"
        ) {
          return {
            label: message("session.event.kind.error"),
            summary: [
              message("session.event.error.modelRemoved", {
                model: clip(data.model),
                connection: clip(data.connection_id),
              }),
            ],
            error: true,
          };
        }
        return {
          label: message("session.event.kind.error"),
          summary: [
            message(
              data.cause === "connection_removed"
                ? "session.event.error.modelConnectionRemoved"
                : "session.event.error.modelNotAllowed",
              { model: clip(data.model) },
            ),
          ],
          error: true,
        };
      }
      if (
        data.code === "BUDGET_EXCEEDED" &&
        typeof data.budget_owner === "string" &&
        Object.hasOwn(BUDGET_ACCOUNT_EVENT_MESSAGES, data.budget_owner)
      ) {
        if (data.budget_zero === "true") {
          return {
            label: message("session.event.kind.error"),
            summary: [message("session.event.error.agentBudgetZero")],
            error: true,
          };
        }
        // Other calls held what it needed: raising the budget is not what
        // lifts it, so no amount is told.
        if (data.budget_held === "true") {
          return {
            label: message("session.event.kind.error"),
            summary: [message("session.event.error.budgetHeld")],
            error: true,
          };
        }
        // Only the call's reserve took the account over the budget. A reader
        // who may not see the budget gets no amount, and an event an older
        // image wrote keeps the cost alone.
        const reserve = costUsdSchema.safeParse(data.reserve_cost_usd);
        const left = costUsdSchema.safeParse(data.budget_left_usd);
        if (reserve.success && left.success) {
          return {
            label: message("session.event.kind.error"),
            summary: [
              message("session.event.error.budgetReserve", {
                cost: noticeUsd(Number(reserve.data)),
                left: noticeUsd(Number(left.data)),
              }),
            ],
            error: true,
          };
        }
        // UTC, or none as an older image kept it, keeps the UTC words.
        const zone =
          typeof data.budget_time_zone === "string" &&
          data.budget_time_zone !== "UTC"
            ? clip(data.budget_time_zone)
            : null;
        // The day it lifts on there; none from an image older than it.
        const date =
          typeof data.budget_lifts_on === "string"
            ? clip(data.budget_lifts_on)
            : null;
        const words =
          reserve.success || data.budget_short === "true"
            ? BUDGET_SHORT_EVENT_MESSAGES
            : BUDGET_ACCOUNT_EVENT_MESSAGES[
                data.budget_owner as BudgetOwnerKind
              ];
        return {
          label: message("session.event.kind.error"),
          summary: [
            date !== null
              ? message(words.dated, { date, zone: zone ?? "UTC" })
              : zone === null
                ? message(words.plain)
                : message(words.zoned, { zone }),
          ],
          error: true,
        };
      }
      if (
        data.code === "BUDGET_EXCEEDED" &&
        (data.session_limit === "spend" ||
          data.session_limit === "unknown_price_tokens")
      ) {
        return {
          label: message("session.event.kind.error"),
          summary: [
            message(
              data.session_limit === "spend"
                ? "session.event.error.sessionSpend"
                : "session.event.error.sessionUnknownPriceTokens",
            ),
          ],
          error: true,
        };
      }
      return typeof data.message === "string"
        ? {
            label: message("session.event.kind.error"),
            summary: text(data.message),
            error: true,
          }
        : GENERIC;
    case "question":
      return question(data);
    case "result": {
      const turn = eventTurnEnd(data);
      if (turn === null) return GENERIC;
      return {
        label: message("session.event.kind.result"),
        summary: [
          // The engine ends a turn the model gave no answer as a success.
          turn.outcome === "success"
            ? message(
                turn.is_error
                  ? "session.event.result.failed"
                  : "session.event.result.success",
              )
            : message("session.event.result.other", { subtype: turn.outcome }),
          ...(turn.tokens === null
            ? []
            : [message("session.event.result.tokens", { count: turn.tokens })]),
        ],
        error: turn.is_error,
      };
    }
    case "assistant":
    case "tool_use":
      return assistant(data);
    case "system":
      return system(data);
    default:
      return GENERIC;
  }
}

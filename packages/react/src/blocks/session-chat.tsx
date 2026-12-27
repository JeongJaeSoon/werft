import {
  BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
  backgroundTasksStoppedKey,
  EGRESS_TURN_STOPPED_REASON,
  eventToolCall,
  eventToolResult,
  githubActionFailureOf,
  inputWaitNoticeStage,
  isCutOffTurnReason,
  isNoApproverNotice,
  presentTurnEvent,
  replacedBaseOf,
  type SessionDetail,
  stashLeftOutOf,
  stoppedBackgroundCommands,
  TURN_AGENT_DELETED_REASON,
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_WORKER_DRAINED_REASON,
  TURN_WORKER_GONE_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
  type TurnEventMessageKey,
  type TurnSummary,
  type UnconfirmedWork,
  unrestoredPathsOf,
  unsavedWorkOf,
  type WakeupDropReason,
  wakeupNoticeOf,
} from "@werft-ai/contracts";
import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import {
  Alert,
  Badge,
  Button,
  ChatList,
  ChatMessage,
  ChatToolGroup,
  ChatToolItem,
  CodeBlock,
  formatClockTime,
  formatTableDateTime,
  StatusDot,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import { ChevronRight, Clock } from "lucide-react";
import {
  type JSX,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import { Markdown, turnSummaryText } from "../components/index.ts";
import { inputText } from "../components/session/input-text.ts";
import type {
  EventStreamRest,
  EventStreamState,
  SessionEventFrame,
} from "../sessions.ts";
import { groupTools, withRestarts } from "./session-chat-lines.ts";
import { savesGoneOnFrom, WentOnLine } from "./session-from-save.tsx";
import {
  isByAgent,
  type SessionHandoffs,
  withHandoffs,
} from "./session-handoff-lines.ts";
import { HandedOn, HandoffMessage } from "./session-handoffs.tsx";
import { cutOffReasonWords, cutTurnNotes } from "./session-steps.ts";
import { UnconfirmedWorkLine } from "./session-stopped.tsx";
import type { SessionReminder, SessionWatching } from "./session-watching.ts";
import { SlackSource } from "./slack-message-link.tsx";
import { useBlockText } from "./text.ts";
import { toolLabel, toolTarget } from "./tool-line.ts";
import {
  BriefText,
  instructionOf,
  isProposed,
  UnreadFiles,
  UnsentFiles,
} from "./turn-words.tsx";

/** The words of a turn, started or not, that lost what it ran on. */
const TAKEN_BACK: Partial<Record<string, TurnEventMessageKey>> = {
  [TURN_AGENT_DELETED_REASON]: "session.event.agentDeleted",
  [TURN_CONVERSATION_HIDDEN_REASON]: "session.event.conversationHidden",
  [TURN_PERMISSION_REVOKED_REASON]: "session.event.permissionRevoked",
  [TURN_SOURCE_DELETED_REASON]: "session.event.sourceDeleted",
  [TURN_CODE_CHANNEL_ARCHIVED_REASON]: "session.event.codeChannelArchived",
};

/** An interrupted turn that goes on by itself, or that an event line tells of. */
const TOLD_ELSEWHERE: ReadonlySet<string | null> = new Set([
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_WORKER_DRAINED_REASON,
]);

/**
 * What an interrupted turn ends for when a person stopped it: the engine's own
 * words for being cut, or its calls refused for the stop. The platform's own
 * interrupts leave their reason instead, so any other is no person's.
 */
const PERSON_STOPPED: ReadonlySet<string | null> = new Set([
  "error_during_execution",
  "aborted_streaming",
  "aborted_tools",
  EGRESS_TURN_STOPPED_REASON,
]);

/** The words of a turn that ended without a result and did not fail. */
function stoppedTurnKey(turn: TurnSummary): TurnEventMessageKey | undefined {
  const taken = TAKEN_BACK[turn.terminal_reason ?? ""];
  if (taken) return taken;
  if (turn.status === "cancelled") return "session.event.turnCancelled";
  if (
    turn.status === "interrupted" &&
    !TOLD_ELSEWHERE.has(turn.terminal_reason)
  )
    return "session.event.turnStopped";
}

/** When the stream last said the session stopped or failed, else its last event. */
export function sessionEndedAt(
  session: SessionDetail,
  events: readonly SessionEventFrame[],
): string {
  const last = [...events]
    .reverse()
    .find(
      (frame) =>
        frame.payload.event === "status" &&
        ["stopped", "failed"].includes(
          String((frame.payload.data as { phase?: unknown }).phase),
        ),
    );
  return last?.occurredAt ?? session.last_event_at ?? session.updated_at;
}

/** One line of the chat, in the order it happened. */
export type ChatItem =
  | {
      readonly kind: "user";
      readonly id: string;
      readonly at: string;
      readonly turn: TurnSummary;
    }
  | {
      readonly kind: "reply";
      readonly id: string;
      readonly at: string;
      /** Markdown as the model wrote it, or the error's words. */
      readonly text: string;
      readonly error: boolean;
      /** The error is that the agent's monthly budget is 0. */
      readonly budgetZero?: true;
      /** The turn's instruction was deleted in Slack: its replies are held back. */
      readonly withheld?: true;
      /** The run stopped the turn for outgrowing its workspace; no event says so. */
      readonly workspaceQuotaExceeded?: true;
      /**
       * The id of the turn its worker's lost lease cut off: only a status
       * event says so, and the chat draws none.
       */
      readonly ownershipLost?: string;
      readonly emergencyStopped?: boolean;
      /** Its worker went away with no word: the notice gives no cause. */
      readonly workerGone?: boolean;
      /** It may have done something outside before it was cut off. */
      readonly reachedOutside?: true;
      /** The notice's words when the reason has its own (`cutOffReasonWords`). */
      readonly cutOffWords?: ReturnType<typeof cutOffReasonWords>;
      /**
       * The answer the engine gave when a wakeup it set came due, with no
       * input: headed as a reminder. Its cost is in the session's and the
       * next turn's, never shown here.
       */
      readonly reminder?: true;
    }
  | {
      /**
       * A wakeup the engine set for itself: `next` while it is still to come,
       * else why it went without firing; `ended` when its attempt ended with
       * it still set, which no event says.
       */
      readonly kind: "reminder";
      readonly id: string;
      readonly at: string;
      /** When the wakeup was due. */
      readonly due: string;
      readonly state: "next" | WakeupDropReason | "ended";
      readonly attemptId: string | null;
      /** The attempt's newest wakeup, still set: the one a person may turn off. */
      readonly live?: true;
    }
  | {
      readonly kind: "tool";
      readonly id: string;
      readonly at: string;
      readonly name: string;
      readonly input: unknown;
      readonly result: {
        readonly text: string;
        readonly error: boolean;
      } | null;
      readonly withheld?: true;
      /**
       * The call never ran (`tool_result.not_run`): it was refused before it
       * started, or its turn stopped before it, as one that goes on in a new
       * turn does. Its result is not a failure.
       */
      readonly notRun?: true;
      /**
       * A person stopped the turn while the call ran, which cut it: not a
       * failure, and no word on how far it got.
       */
      readonly stopped?: true;
    }
  | {
      /**
       * A line written into the session: background work the worker stopped,
       * a turn that parked or whose requests lapsed unanswered, a request
       * refused because no one may answer it, a destination the egress
       * proxy refused, or a pause for heavy token use.
       */
      readonly kind: "notice";
      readonly id: string;
      readonly at: string;
      readonly text: string;
      readonly noApprover?: true;
      /** Its reader does what it asks on their own accounts' page. */
      readonly signIn?: true;
    }
  | {
      /**
       * Under an answer given after its turn that was not posted to Slack,
       * a day having passed since (`slack_late_answers`).
       */
      readonly kind: "lateForSlack";
      readonly id: string;
      readonly at: string;
    }
  | {
      /** Under an answer whose files are not all in Slack (`unsent_files`). */
      readonly kind: "unsentFiles";
      readonly id: string;
      readonly at: string;
      readonly files: NonNullable<TurnSummary["unsent_files"]>;
    }
  | ({
      /** A reminder that went to the thread (`SessionWatching.reminders`). */
      readonly kind: "reminded";
    } & SessionReminder);

/**
 * The session as a chat: each turn's instruction as the person's message,
 * the agent's replies and errors as its messages, and each tool call as one
 * folded line holding its result. Status, thinking and engine bookkeeping
 * are left out; the head's status label says where the session stands. A
 * pause for heavy token use is the one status said, as a notice line.
 * A turn whose instruction was deleted in Slack shows a placeholder for its
 * instruction and one for its replies, and its tool calls by name alone,
 * whatever text an event streamed before the turn was read so.
 */
export function chatItems(
  events: readonly SessionEventFrame[],
  turns: readonly TurnSummary[] | undefined,
  formatMessage: Parameters<typeof turnSummaryText>[1],
  /** Lines no event carries, such as refused destinations, put in by time. */
  notices: readonly Extract<ChatItem, { kind: "notice" | "reminded" }>[] = [],
  /** The session has ended: no wakeup still set will fire. */
  ended = false,
): ChatItem[] {
  // A frame marked withheld withholds its whole turn, its instruction and
  // the frames streamed before the delete too, whatever turns were read.
  const withheldAt = new Map<string, string>([
    ...events.flatMap((frame) =>
      frame.sourceDeletedAt !== undefined && frame.turnId !== null
        ? [[frame.turnId, frame.sourceDeletedAt] as const]
        : [],
    ),
    ...(turns ?? []).flatMap((turn) =>
      turn.source_deleted_at
        ? [[turn.turn_id, turn.source_deleted_at] as const]
        : [],
    ),
  ]);
  const withheldTurns = new Set(withheldAt.keys());
  // A budget's refusal, an account's or the session's own limit, has its own
  // line; the engine reads the same 403 as an authentication failure, which
  // would read as a second fault with no cause.
  const budgetRefusedTurns = new Set(
    events.flatMap((frame) =>
      frame.turnId !== null &&
      frame.payload.event === "error" &&
      frame.payload.data.code === BUDGET_ACCOUNT_REFUSED_EVENT_CODE &&
      (typeof frame.payload.data.budget_owner === "string" ||
        typeof frame.payload.data.session_limit === "string")
        ? [frame.turnId]
        : [],
    ),
  );
  const items: ChatItem[] = (turns ?? []).map((turn) => {
    const deletedAt = withheldAt.get(turn.turn_id);
    return {
      kind: "user",
      id: `turn:${turn.turn_id}`,
      at: turn.created_at,
      turn:
        deletedAt === undefined || turn.source_deleted_at
          ? turn
          : {
              ...turn,
              message: "",
              person_message: undefined,
              brief: undefined,
              unread_files: undefined,
              source_deleted_at: deletedAt,
            },
    };
  });
  const lateForSlack = new Set(
    (turns ?? []).flatMap((turn) => turn.slack_late_answers ?? []),
  );
  // Taken by the first result of its turn, the answer they go under.
  const unsentFiles = new Map(
    (turns ?? []).map((turn) => [turn.turn_id, turn.unsent_files]),
  );
  const heldReplies = new Set<string>();
  const personStopped = new Set(
    (turns ?? []).flatMap((turn) =>
      turn.status === "interrupted" && PERSON_STOPPED.has(turn.terminal_reason)
        ? [turn.turn_id]
        : [],
    ),
  );
  // The turns whose stop had reached the worker by the frame being read.
  const stopping = new Set<string | null>();
  const tools = new Map<string, number>();
  const seen = new Set<string>();
  const stepsBack = new Set<string>();
  // By attempt: the line of its newest wakeup still set, and whether its
  // next reply is the one a wakeup woke for.
  const setWakeups = new Map<string | null, number>();
  const woken = new Set<string | null>();
  const endWakeup = (index: number, at: string) => {
    const line = items[index];
    if (line?.kind !== "reminder") return;
    items.push({ ...line, id: `ended:${line.id}`, at, state: "ended" });
  };
  let lastAt: string | undefined;
  for (const frame of events) {
    // A resumed stream may deliver a frame twice.
    if (seen.has(frame.id)) continue;
    seen.add(frame.id);
    const { payload } = frame;
    lastAt = frame.occurredAt;
    // One attempt runs at a time: another's frame means the earlier ended,
    // and the wakeups set in its engine went with it.
    if (frame.attemptId !== null) {
      for (const [attempt, index] of setWakeups) {
        if (attempt === null || attempt === frame.attemptId) continue;
        endWakeup(index, frame.occurredAt);
        setWakeups.delete(attempt);
      }
    }
    const withheld =
      frame.sourceDeletedAt !== undefined ||
      (frame.turnId !== null && withheldTurns.has(frame.turnId));
    if (payload.event === "tool_result") {
      const result = eventToolResult(payload.data);
      const index =
        result === null ? undefined : tools.get(result.tool_call_id);
      if (result === null || index === undefined) continue;
      const call = items[index];
      if (call?.kind !== "tool") continue;
      // The engine writes a refusal, and a call it cut, as an error result; a
      // call that never ran did not fail, nor did one a person's stop cut.
      const error = result.is_error === true && result.not_run !== true;
      const stopped =
        error &&
        frame.turnId !== null &&
        stopping.has(frame.turnId) &&
        personStopped.has(frame.turnId);
      items[index] = {
        ...call,
        result: {
          text: withheld ? "" : result.text,
          error: error && !stopped,
        },
        ...(result.not_run === true ? { notRun: true as const } : {}),
        ...(stopped ? { stopped: true as const } : {}),
      };
      continue;
    }
    if (
      payload.event === "status" &&
      (payload.data as { phase?: unknown }).phase === "interrupting"
    )
      stopping.add(frame.turnId);
    if (payload.event === "error" && withheld) {
      items.push({
        kind: "reply",
        id: frame.id,
        at: frame.occurredAt,
        text: "",
        error: true,
        withheld: true,
      });
      continue;
    }
    if (payload.event === "error") {
      if (
        payload.data.code === "authentication_failed" &&
        frame.turnId !== null &&
        budgetRefusedTurns.has(frame.turnId)
      ) {
        continue;
      }
      const presentation = presentTurnEvent(payload);
      const text = turnSummaryText(presentation.summary, formatMessage);
      if (text) {
        items.push({
          kind: "reply",
          id: frame.id,
          at: frame.occurredAt,
          text,
          error: true,
          ...(presentation.summary.some(
            (part) =>
              typeof part === "object" &&
              "key" in part &&
              part.key === "session.event.error.agentBudgetZero",
          )
            ? { budgetZero: true as const }
            : {}),
        });
      }
      continue;
    }
    const wakeup =
      payload.event === "system" ? wakeupNoticeOf(payload.data) : null;
    if (wakeup?.kind === "fired") {
      woken.add(frame.attemptId);
      setWakeups.delete(frame.attemptId);
      continue;
    }
    if (wakeup !== null) {
      if (wakeup.kind === "set") setWakeups.set(frame.attemptId, items.length);
      else setWakeups.delete(frame.attemptId);
      items.push({
        kind: "reminder",
        id: frame.id,
        at: frame.occurredAt,
        due: wakeup.at,
        state: wakeup.kind === "set" ? "next" : wakeup.reason,
        attemptId: frame.attemptId,
      });
      continue;
    }
    if (payload.event === "system") {
      const stopped = stoppedBackgroundCommands(payload.data);
      // Only the checked names go in: an engine_event beside them would
      // otherwise steer presentTurnEvent to its own summary.
      const text =
        stopped !== null && stopped.length > 0
          ? turnSummaryText(
              [
                {
                  key: backgroundTasksStoppedKey(payload.data),
                  params: { commands: stopped.join(", ") },
                },
              ],
              formatMessage,
            )
          : "";
      if (text) {
        items.push({
          kind: "notice",
          id: frame.id,
          at: frame.occurredAt,
          text,
        });
      } else if (
        unrestoredPathsOf(payload.data) !== null ||
        stashLeftOutOf(payload.data) !== null ||
        replacedBaseOf(payload.data) !== null ||
        unsavedWorkOf(payload.data) !== null
      ) {
        // What a restore left out or a save missed is gone from disk; the
        // person may be counting on it, so it is said in the conversation.
        items.push({
          kind: "notice",
          id: frame.id,
          at: frame.occurredAt,
          text: turnSummaryText(
            presentTurnEvent(payload).summary,
            formatMessage,
          ),
        });
      } else if (
        inputWaitNoticeStage(payload.data) !== null ||
        githubActionFailureOf(payload.data) !== null
      ) {
        // The open request says it itself, with the time to answer by.
        if (inputWaitNoticeStage(payload.data) === "parked") continue;
        items.push({
          kind: "notice",
          id: frame.id,
          at: frame.occurredAt,
          text: turnSummaryText(
            presentTurnEvent(payload).summary,
            formatMessage,
          ),
        });
      } else if (isNoApproverNotice(payload.data)) {
        items.push({
          kind: "notice",
          id: frame.id,
          at: frame.occurredAt,
          text: turnSummaryText(
            presentTurnEvent(payload).summary,
            formatMessage,
          ),
          noApprover: true,
        });
      } else {
        const presented = presentTurnEvent(payload).summary;
        // The turns from here on run other settings than the ones above it,
        // or without a repository's commands, or nothing runs until the reader
        // replies: said where it happened.
        if (
          presented.some(
            (part) =>
              "key" in part &&
              (part.key === "session.event.agentSettingsChanged" ||
                part.key === "session.event.agentSettingsChangedModel" ||
                part.key === "session.event.mcpToolsChanged" ||
                part.key === "session.event.drainHeld" ||
                part.key === "session.event.workspaceStartedOver" ||
                part.key === "session.event.workspaceStartedOver.damaged" ||
                part.key === "session.event.commandsStopped" ||
                part.key === "session.event.commandResult.command_failed" ||
                part.key === "session.event.commandResult.refused" ||
                part.key === "session.event.commandResult.refused.reason" ||
                part.key === "session.event.commandResult.no_result" ||
                part.key === "session.event.configPrevious" ||
                part.key === "session.event.configDefault" ||
                part.key === "session.event.configBlocked" ||
                part.key === "session.event.configUnavailable" ||
                part.key === "session.event.configTools"),
          )
        ) {
          items.push({
            kind: "notice",
            id: frame.id,
            at: frame.occurredAt,
            text: turnSummaryText(presented, formatMessage),
          });
          continue;
        }
        // Every attempt that goes back records it; the same step back is one
        // loss to the reader, as it is one post in the Slack thread.
        const step = `${payload.data.pointer_revision}:${payload.data.restored_revision}`;
        // Going back to an earlier checkpoint lost files and context the
        // person may be counting on, so it is said in the conversation.
        if (
          presented.some(
            (part) =>
              "key" in part &&
              part.key === "session.event.checkpointRestoreFallback",
          ) &&
          !stepsBack.has(step)
        ) {
          stepsBack.add(step);
          items.push({
            kind: "notice",
            id: frame.id,
            at: frame.occurredAt,
            text: turnSummaryText(presented, formatMessage),
          });
        }
      }
      continue;
    }
    if (
      payload.event === "status" &&
      payload.data.stopped_before_answer === true
    ) {
      items.push({
        kind: "notice",
        id: frame.id,
        at: frame.occurredAt,
        text: formatMessage({ key: "session.event.startedOver" }),
      });
      continue;
    }
    if (
      payload.event === "status" &&
      payload.data.pause_reason === "heavy_token_use"
    ) {
      items.push({
        kind: "notice",
        id: frame.id,
        at: frame.occurredAt,
        text: formatMessage({ key: "session.event.heavyTokenUsePaused" }),
      });
      continue;
    }
    if (payload.event === "result" && lateForSlack.has(frame.id) && !withheld) {
      items.push({
        kind: "lateForSlack",
        id: `late:${frame.id}`,
        at: frame.occurredAt,
      });
      continue;
    }
    if (payload.event === "result" && frame.turnId !== null && !withheld) {
      const files = unsentFiles.get(frame.turnId);
      unsentFiles.delete(frame.turnId);
      if (files !== undefined) {
        const id = `unsent:${frame.id}`;
        items.push({ kind: "unsentFiles", id, at: frame.occurredAt, files });
      }
      continue;
    }
    if (payload.event !== "assistant" && payload.event !== "tool_use") continue;
    const call = eventToolCall(payload.data);
    if (withheld) {
      const held = frame.turnId ?? frame.id;
      if (call === null && !heldReplies.has(held)) {
        heldReplies.add(held);
        items.push({
          kind: "reply",
          id: frame.id,
          at: frame.occurredAt,
          text: "",
          error: false,
          withheld: true,
        });
      }
      if (call !== null && !tools.has(call.id)) {
        tools.set(call.id, items.length);
        items.push({
          kind: "tool",
          id: `tool:${call.id}`,
          at: frame.occurredAt,
          name: call.name,
          input: {},
          result: null,
          withheld: true,
        });
      }
      continue;
    }
    const presentation = presentTurnEvent(payload);
    if (presentation.reply?.trim()) {
      const reminder = woken.delete(frame.attemptId);
      items.push({
        kind: "reply",
        id: frame.id,
        at: frame.occurredAt,
        text: presentation.reply as string,
        error: presentation.error === true,
        ...(reminder ? { reminder: true as const } : {}),
      });
    }
    if (call !== null && !tools.has(call.id)) {
      tools.set(call.id, items.length);
      items.push({
        kind: "tool",
        id: `tool:${call.id}`,
        at: frame.occurredAt,
        name: call.name,
        input: call.input,
        result: null,
      });
    }
  }
  for (const turn of turns ?? []) {
    const stopped = stoppedTurnKey(turn);
    if (stopped) {
      items.push({
        kind: "notice",
        id: `ended:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
        text: formatMessage({ key: stopped }),
      });
      continue;
    }
    if (turn.status !== "failed") continue;
    if (turn.terminal_reason === TURN_WORKSPACE_QUOTA_EXCEEDED_REASON) {
      items.push({
        kind: "reply",
        id: `quota:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
        text: "",
        error: true,
        workspaceQuotaExceeded: true,
      });
    }
    if (isCutOffTurnReason(turn.terminal_reason)) {
      items.push({
        kind: "reply",
        id: `lost:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
        text: "",
        error: true,
        ownershipLost: turn.turn_id,
        emergencyStopped:
          turn.terminal_reason === TURN_EMERGENCY_STOPPED_REASON,
        workerGone: turn.terminal_reason === TURN_WORKER_GONE_REASON,
        ...(turn.may_have_reached_outside ? { reachedOutside: true } : {}),
        cutOffWords: cutOffReasonWords(turn.terminal_reason),
      });
    }
  }
  for (const index of setWakeups.values()) {
    const line = items[index];
    if (line?.kind !== "reminder") continue;
    if (ended) endWakeup(index, lastAt ?? line.at);
    else items[index] = { ...line, live: true };
  }
  items.push(...notices);
  // Stable: a turn's message stays ahead of the events it started.
  return items
    .map((item, index) => ({ item, index }))
    .sort(
      (a, b) =>
        Date.parse(a.item.at) - Date.parse(b.item.at) || a.index - b.index,
    )
    .map(({ item }) => item);
}

/** A host and port as one address; an IPv6 host is bracketed, as in a URL. */
export function destinationOf(denial: {
  readonly host: string;
  readonly port: number;
}): string {
  return denial.host.includes(":")
    ? `[${denial.host}]:${denial.port}`
    : `${denial.host}:${denial.port}`;
}

export interface SessionChatProps {
  readonly events: readonly SessionEventFrame[];
  readonly state: EventStreamState;
  readonly turns?: readonly TurnSummary[] | undefined;
  /** Where the session was started over, each drawn by `restartLine`. */
  readonly restarts?: readonly SessionRestartItem[] | undefined;
  readonly restartLine?: (restart: SessionRestartItem) => ReactNode;
  /** The work the session was handed and handed on; undefined until read. */
  readonly handoffs?: SessionHandoffs | undefined;
  /** The agent's name over its messages; a generic word without one. */
  readonly agentName?: string | undefined;
  /** Whether a call with no result yet still runs (the session is working). */
  readonly working?: boolean;
  /** At the chat's end, full width: the requests waiting for an answer. */
  readonly after?: ReactNode;
  /** Reconnects in a row that did not open, from `useSessionEvents`. */
  readonly failedAttempts?: number;
  /** Opens a closed stream again; without it the notice says to reload. */
  readonly onReconnect?: () => void;
  /** Whether the server let the stream rest, from `useSessionEvents`. */
  readonly rest?: EventStreamRest;
  /** Opens a rested stream again: once its tab is seen or turned to. */
  readonly onWake?: () => void;
  /** Drawn under the notice of a lost turn: the way to go on from it. */
  readonly lostTurnAction?: (turnId: string) => ReactNode;
  /** Drawn after the notice of a request no one may answer: where to fix it. */
  readonly noApproverAction?: () => ReactNode;
  /** The cut-off turn the host says itself was cut off (`FromSaveNote`). */
  readonly cutTold?: string | undefined;
  /** When a closed session ended: its last line says so. */
  readonly finishedAt?: string | undefined;
  /** Under that line: what it was doing outside, its result not known. */
  readonly unconfirmed?: readonly UnconfirmedWork[] | undefined;
  /** Under that line: why it ended, and what is left of it. */
  readonly finishedNote?: ReactNode;
  /** What the session watches: its reminders, and what its turns went on from. */
  readonly watching?: SessionWatching | undefined;
  /**
   * The routine that opened the session, its name null when withheld: the
   * opening instruction is then a centred line naming it, opening to its words.
   */
  readonly routine?:
    | { readonly name: string | null; readonly deleted?: boolean }
    | undefined;
  /** The session has ended, so a wakeup still set will not fire. */
  readonly ended?: boolean;
  /** Turns off the wakeups of an attempt; without it no line offers to. */
  readonly onTurnOff?: (attemptId: string | null) => void;
  /**
   * The page already says that the agent's monthly budget is 0: a turn that
   * failed on it says only that it failed.
   */
  readonly budgetZeroSaid?: boolean;
}

// A drop or two passes unannounced: the stream is back before the reader
// would act on a notice.
const NOTICE_AFTER_FAILURES = 3;

/**
 * Grey and quiet: a resting tab looks as it did. The button is for a tab in
 * view, which nothing else wakes until the person turns to it.
 */
export function StreamRestMark({
  rest,
  onWake,
}: {
  readonly rest: EventStreamRest;
  readonly onWake?: (() => void) | undefined;
}) {
  const { t } = useBlockText();
  if (rest === "awake") return null;
  const dot = (
    <span
      aria-hidden={true}
      className="size-2 shrink-0 rounded-full bg-current"
    />
  );
  if (rest === "resuming") {
    return (
      <Text
        as="span"
        variant="meta"
        role="status"
        className="inline-flex items-center gap-1.5"
      >
        {dot}
        {t("session.events.resuming")}
      </Text>
    );
  }
  return (
    <span className="inline-flex flex-wrap items-center gap-x-3 gap-y-1">
      <Tooltip>
        <TooltipTrigger asChild={true}>
          <Text
            as="span"
            variant="meta"
            role="status"
            // Keyboard users reach the note only through focus.
            tabIndex={0}
            className="inline-flex items-center gap-1.5 rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
          >
            {dot}
            {t("session.events.resting")}
          </Text>
        </TooltipTrigger>
        <TooltipContent>{t("session.events.restingHint")}</TooltipContent>
      </Tooltip>
      {onWake ? (
        <Button type="button" variant="outline" size="sm" onClick={onWake}>
          {t("session.events.catchUp")}
        </Button>
      ) : null}
    </span>
  );
}

const REMINDER_PAUSED_MESSAGES = {
  idle_exit: "session.chat.reminder.paused.idle_exit",
  drained: "session.chat.reminder.paused.drained",
  parked: "session.chat.reminder.paused.parked",
  turn_stopped: "session.chat.reminder.paused.turn_stopped",
  budget: "session.chat.reminder.paused.budget",
  repeated: "session.chat.reminder.paused.repeated",
  turned_off: "session.chat.reminder.paused.turned_off",
  paused: "session.chat.reminder.paused.paused",
  failed: "session.chat.reminder.paused.failed",
  ended: "session.chat.reminder.paused.ended",
} as const;

/**
 * A wakeup's grey line: when it comes, with the way to turn it off on the
 * newest still set, or why it went without firing.
 */
function ReminderLine({
  item,
  onTurnOff,
}: {
  readonly item: Extract<ChatItem, { kind: "reminder" }>;
  readonly onTurnOff?: ((attemptId: string | null) => void) | undefined;
}) {
  const { t, locale } = useBlockText();
  const line = useRef<HTMLParagraphElement>(null);
  const [off, setOff] = useState(false);
  const due = formatClockTime(item.due, locale);
  if (item.state !== "next") {
    return (
      <Text variant="meta" className="text-center">
        {t("session.chat.reminder.paused")} ·{" "}
        {t(REMINDER_PAUSED_MESSAGES[item.state], { time: due })}
      </Text>
    );
  }
  return (
    <Text
      ref={line}
      tabIndex={-1}
      variant="meta"
      className="rounded-sm text-center focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
    >
      {t("session.chat.reminder.next", { time: due })}
      {item.live && onTurnOff && !off ? (
        <>
          {" · "}
          <Button
            type="button"
            variant="link"
            size="sm"
            className="h-auto px-0 text-caption"
            aria-label={t("session.chat.reminder.turnOffLabel", { time: due })}
            onClick={() => {
              onTurnOff(item.attemptId);
              setOff(true);
              // The button goes: focus stays on its line, not the page's top.
              line.current?.focus();
            }}
          >
            {t("session.chat.reminder.turnOff")}
          </Button>
        </>
      ) : null}
    </Text>
  );
}

/** "12월 15일 09:00 리마인드 …": a reminder that went to the thread. */
function RemindedLine({
  item,
  when,
}: {
  readonly item: SessionReminder;
  readonly when: ReactNode;
}) {
  const { t } = useBlockText();
  return (
    <div
      data-slot="session-reminded"
      className="flex w-[min(--spacing(170),100%)] min-w-0 flex-wrap items-center gap-x-2 gap-y-0.5 rounded-control bg-secondary px-3 py-1.5 text-control"
    >
      <Clock
        className="size-3.5 shrink-0 text-muted-foreground"
        strokeWidth={1.5}
        aria-hidden="true"
      />
      <span className="shrink-0 text-caption text-subtle-foreground tabular-nums">
        {when}
      </span>
      <span className="shrink-0 font-medium">{t("session.chat.reminded")}</span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{item.text}</span>
    </div>
  );
}

type Asker =
  | "person"
  | "api_key"
  | "slack_bot"
  | "routine"
  | "platform"
  | "unrecorded";

/**
 * Who put an instruction in the session, by what is recorded and never by
 * its words. A turn that carries another on keeps that turn's sender, so
 * `carried` is read before the person: they did not write this one.
 */
export function askerOf(
  turn: Pick<TurnSummary, "created_by" | "requester" | "routine">,
  opensForRoutine = false,
): Asker {
  const kind = turn.requester?.kind;
  if (turn.requester?.carried || kind === "agent" || isByAgent(turn))
    return "platform";
  if (turn.routine || kind === "routine") return "routine";
  if (turn.created_by || kind === "user") return "person";
  // A server from before a turn's own routine: the session's opened it.
  if (opensForRoutine) return "routine";
  return kind === "api_key" || kind === "slack_bot" ? kind : "unrecorded";
}

/** The button that goes on from a cut-off turn, and what to know of it. */
function CutTurnGoOn({
  workerGone,
  outside,
  action,
}: {
  readonly workerGone: boolean | undefined;
  readonly outside: boolean | undefined;
  readonly action: ReactNode;
}) {
  const { t, locale } = useBlockText();
  const goesOn = Boolean(action);
  const notes = cutTurnNotes({ workerGone, outside, goesOn }, t, locale);
  return (
    <>
      {action}
      {notes ? <span className="text-muted-foreground">{notes}</span> : null}
    </>
  );
}

const ROUTINE_STARTED = {
  named: "session.chat.routineStarted",
  withheld: "session.chat.routineStartedWithheld",
  deleted: "session.chat.routineStartedDeleted",
} as const;
const ROUTINE_SENT = {
  named: "session.chat.routineSent",
  withheld: "session.chat.routineSentWithheld",
  deleted: "session.chat.routineSentDeleted",
} as const;

/**
 * One instruction. Who asked is on the right in blue under their name,
 * whoever reads it; the left is the agent at work. What a routine or the
 * platform put in, or a proposal a person only started, is a centred line
 * that opens to its words.
 */
function Instruction({
  turn,
  opening,
  routine,
  continued,
  time,
}: {
  readonly turn: TurnSummary;
  /** It opened the session. */
  readonly opening: boolean;
  /** The routine that opened the session. */
  readonly routine: SessionChatProps["routine"];
  /** What the platform's own turn went on from, when the host knows. */
  readonly continued?: string | undefined;
  readonly time: ReactNode;
}) {
  const { t } = useBlockText();
  const opensFor = opening ? routine : undefined;
  const asker = askerOf(turn, opensFor !== undefined);
  // The bubble's own colour: muted text on it fails contrast.
  const words = turn.source_deleted_at ? (
    <span className="italic">{t("session.sourceDeleted")}</span>
  ) : (
    instructionOf(turn)
  );
  const proposed = !turn.source_deleted_at && isProposed(turn);
  if (asker === "routine" || asker === "platform" || proposed) {
    const name =
      turn.routine && "name" in turn.routine
        ? turn.routine.name
        : opensFor?.name;
    const deleted =
      (turn.routine && "deleted" in turn.routine) || opensFor?.deleted;
    const said = opening ? ROUTINE_STARTED : ROUTINE_SENT;
    return (
      <>
        <details
          data-slot="session-inserted"
          className="group/inserted min-w-0 text-caption text-muted-foreground"
        >
          <summary className="mx-auto w-fit max-w-full cursor-pointer list-none rounded-control text-center [overflow-wrap:anywhere] hover:text-foreground focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2 [&::-webkit-details-marker]:hidden">
            {proposed
              ? turn.created_by
                ? t("session.chat.proposalStarted", {
                    person: turn.created_by.display_name,
                  })
                : t("session.chat.proposalStartedUnnamed")
              : asker === "platform"
                ? (continued ?? t("session.chat.platformSent"))
                : deleted
                  ? t(said.deleted)
                  : name
                    ? t(said.named, { name })
                    : t(said.withheld)}{" "}
            · {time}
            <ChevronRight
              className="ms-1 inline-block size-4 align-middle transition-transform group-open/inserted:rotate-90 motion-reduce:transition-none"
              strokeWidth={1.5}
              aria-hidden="true"
            />
          </summary>
          <div className="mx-auto mt-2 w-fit max-w-full whitespace-pre-wrap rounded-card border px-3 py-2 text-control text-foreground [overflow-wrap:anywhere]">
            {proposed && turn.brief ? <BriefText brief={turn.brief} /> : words}
          </div>
        </details>
        <div className="mx-auto w-fit max-w-full">
          <UnreadFiles files={turn.unread_files} />
        </div>
      </>
    );
  }
  const bot = asker === "slack_bot" ? turn.requester?.name : undefined;
  return (
    <ChatMessage
      side={asker === "unrecorded" ? "other" : "self"}
      author={
        asker === "api_key" ? (
          t("session.chat.apiKey")
        ) : bot ? (
          // A bot may carry a person's name, so the mark is words, read too.
          <span className="inline-flex flex-wrap items-center gap-x-1.5">
            {bot} <Badge variant="gray">{t("session.chat.bot")}</Badge>
          </span>
        ) : asker === "slack_bot" ? (
          t("session.chat.slackBot")
        ) : (
          turn.created_by?.display_name || t("session.events.prompt")
        )
      }
      time={time}
      source={
        turn.channel === "slack" ? (
          <SlackSource
            channel={turn.slack_channel}
            permalink={turn.slack_permalink}
          />
        ) : turn.channel ? (
          <span className="text-muted-foreground">
            {t(`session.channel.${turn.channel}`)}
          </span>
        ) : null
      }
      footer={<UnreadFiles files={turn.unread_files} />}
    >
      {words}
    </ChatMessage>
  );
}

/** The session's conversation: who asks on the right, the agent on the left. */
export function SessionChat({
  events,
  state,
  turns,
  restarts = [],
  restartLine,
  handoffs,
  agentName,
  working = false,
  after,
  failedAttempts = 0,
  onReconnect,
  rest = "awake",
  onWake,
  lostTurnAction,
  noApproverAction,
  finishedAt,
  unconfirmed = [],
  finishedNote,
  watching,
  routine,
  ended = false,
  onTurnOff,
  budgetZeroSaid = false,
  cutTold,
}: SessionChatProps): JSX.Element {
  const { t, formatMessage, locale } = useBlockText();
  const root = useRef<HTMLDivElement>(null);
  // A hidden tab wakes once it comes into view. One already in view wakes
  // only when the person turns to it (its window gains focus, they type or
  // send), never by itself: the person's visible tabs would otherwise put
  // each other to rest in turn.
  useEffect(() => {
    const page = root.current?.ownerDocument;
    const view = page?.defaultView;
    if (rest !== "resting" || !onWake || !page || !view) return;
    const seen = () => {
      if (page.visibilityState === "visible") onWake();
    };
    page.addEventListener("visibilitychange", seen);
    view.addEventListener("focus", seen);
    page.addEventListener("input", seen, true);
    page.addEventListener("submit", seen, true);
    return () => {
      page.removeEventListener("visibilitychange", seen);
      view.removeEventListener("focus", seen);
      page.removeEventListener("input", seen, true);
      page.removeEventListener("submit", seen, true);
    };
  }, [rest, onWake]);
  const reminders = watching?.reminders;
  const items = useMemo(
    () =>
      // Refused destinations are the activity tab's log, not the chat's.
      chatItems(
        events,
        turns,
        formatMessage,
        (reminders ?? []).map((sent) => ({ kind: "reminded", ...sent })),
        ended,
      ),
    [events, turns, formatMessage, reminders, ended],
  );
  // A thread is looked at again after its session ended too: those lines
  // follow the one that says it did.
  const isLater = (item: ChatItem) =>
    finishedAt !== undefined &&
    item.kind === "reminded" &&
    Date.parse(item.at) > Date.parse(finishedAt);
  const later = items.filter(isLater);
  const saves = useMemo(() => savesGoneOnFrom(events), [events]);
  // That a turn was cut off is said once: by the line where the session went
  // on without it, or the note over the composer.
  const leftBehind = (item: ChatItem) =>
    item.kind === "reply" &&
    item.ownershipLost !== undefined &&
    (item.ownershipLost === cutTold ||
      saves.some(({ after }) => String(after) === item.ownershipLost));
  const lines = items.filter((item) => !isLater(item) && !leftBehind(item));
  const drawn = withRestarts(
    groupTools(withHandoffs(lines, handoffs)),
    restarts,
    saves,
  );
  // The chat draws no status lines; a screen reader still hears the latest.
  const lastStatus = [...events]
    .reverse()
    .find((frame) => frame.payload.event === "status");
  const status = lastStatus
    ? turnSummaryText(
        presentTurnEvent(lastStatus.payload).summary,
        formatMessage,
      )
    : null;
  const time = (at: string) => (
    <time dateTime={at}>{formatClockTime(at, locale)}</time>
  );
  // A line read away from its day names the day, as the design's do.
  const when = (at: string) => (
    <time dateTime={at}>
      {formatTableDateTime(at, locale, { now: Date.now() })}
    </time>
  );
  const agent = agentName || t("session.chat.agent");
  const opening = turns?.reduce<TurnSummary | undefined>(
    (first, turn) =>
      first === undefined || turn.created_at < first.created_at ? turn : first,
    undefined,
  );
  return (
    <div ref={root} className="flex min-w-0 flex-col gap-6">
      <output className="sr-only">{status}</output>
      {state === "closed" ? (
        // Stays at the top of the scrolled chat: the reader is usually at
        // its end, far from where the list starts.
        <div className="-top-2 sticky z-10 bg-background py-2">
          <Alert variant="red" className="items-center">
            <div className="flex flex-wrap items-center justify-between gap-x-4 gap-y-2">
              <Text role="status" className="text-foreground">
                {onReconnect
                  ? t("session.events.ended")
                  : t("session.events.closed")}
              </Text>
              {onReconnect ? (
                <Button
                  type="button"
                  variant="outline"
                  size="sm"
                  onClick={onReconnect}
                >
                  {t("session.events.reconnect")}
                </Button>
              ) : null}
            </div>
          </Alert>
        </div>
      ) : state === "connecting" && failedAttempts >= NOTICE_AFTER_FAILURES ? (
        <div className="-top-2 sticky z-10 bg-background py-2">
          <Alert variant="amber">
            <Text role="status" className="text-foreground">
              {t("session.events.reconnecting")}
            </Text>
          </Alert>
        </div>
      ) : state === "connecting" && events.length === 0 ? (
        <Text variant="meta" role="status" className="text-center">
          {t("session.events.connecting")}
        </Text>
      ) : null}
      {items.length === 0 && state === "open" ? (
        <Text variant="meta" className="text-center">
          {t("session.events.empty")}
        </Text>
      ) : null}
      <ChatList aria-label={t("session.events")}>
        {drawn.map((item) =>
          item.kind === "restart" ? (
            <li key={item.id}>{restartLine?.(item.restart)}</li>
          ) : item.kind === "wentOn" ? (
            <li key={item.id}>
              <WentOnLine savedAt={item.savedAt} />
            </li>
          ) : item.kind === "handed" ? (
            <li key={item.id}>
              <HandedOn handoffs={item.handoffs} />
            </li>
          ) : item.kind === "exchanged" ? (
            <li key={item.id}>
              {handoffs?.received ? (
                <HandoffMessage
                  handoff={handoffs.received}
                  message={item.message}
                />
              ) : null}
            </li>
          ) : item.kind === "tools" ? (
            <li key={item.id}>
              <ChatToolGroup
                summary={t("session.chat.tools", {
                  count: item.calls.length,
                })}
                status={
                  item.calls.some((call) => call.result?.error) ? (
                    <Badge variant="red">{t("session.chat.failed")}</Badge>
                  ) : working && item.calls.some((call) => !call.result) ? (
                    <span className="flex-none text-caption text-[var(--werft-tone-progress-fg)]">
                      {t("session.chat.running")}
                    </span>
                  ) : item.calls.some((call) => call.stopped) ? (
                    <Badge variant="gray">{t("sessions.status.stopped")}</Badge>
                  ) : null
                }
              >
                {item.calls.map((call) => (
                  <ChatToolItem
                    key={call.id}
                    name={toolLabel(call.name)}
                    target={toolTarget(call.input)}
                    failed={call.result?.error === true}
                    status={
                      call.result?.error ? (
                        <span className="sr-only">
                          {t("session.chat.failed")}
                        </span>
                      ) : call.notRun ? (
                        <Badge variant="gray">{t("session.chat.notRun")}</Badge>
                      ) : call.stopped ? (
                        <Badge variant="gray">
                          {t("sessions.status.stopped")}
                        </Badge>
                      ) : call.result === null && working ? (
                        <span className="flex-none text-caption text-[var(--werft-tone-progress-fg)]">
                          {t("session.chat.running")}
                        </span>
                      ) : null
                    }
                  >
                    {call.withheld ? (
                      <Text variant="meta">{t("session.sourceDeleted")}</Text>
                    ) : (
                      <>
                        <Text variant="meta">{t("session.chat.input")}</Text>
                        <CodeBlock className="max-h-60 overflow-y-auto">
                          {inputText(call.input)}
                        </CodeBlock>
                      </>
                    )}
                    {call.result === null || call.withheld ? null : (
                      <>
                        <Text variant="meta">{t("session.chat.result")}</Text>
                        <CodeBlock className="max-h-60 overflow-y-auto">
                          {call.result.text}
                        </CodeBlock>
                      </>
                    )}
                  </ChatToolItem>
                ))}
              </ChatToolGroup>
            </li>
          ) : (
            <li key={item.id}>
              {item.kind === "notice" ? (
                <Text variant="meta" className="text-center">
                  {time(item.at)} · {item.text}
                  {item.noApprover ? noApproverAction?.() : null}
                </Text>
              ) : item.kind === "lateForSlack" ? (
                <Text variant="meta" className="text-center">
                  {t("session.record.lateForSlack")}
                </Text>
              ) : item.kind === "unsentFiles" ? (
                <UnsentFiles files={item.files} />
              ) : item.kind === "reminded" ? (
                <RemindedLine item={item} when={when(item.at)} />
              ) : item.kind === "reminder" ? (
                <ReminderLine item={item} onTurnOff={onTurnOff} />
              ) : item.kind === "user" ? (
                <Instruction
                  turn={item.turn}
                  opening={item.turn.turn_id === opening?.turn_id}
                  routine={routine}
                  continued={watching?.continued.get(item.turn.turn_id)}
                  time={time(item.at)}
                />
              ) : item.error &&
                !item.withheld &&
                !item.workspaceQuotaExceeded &&
                item.ownershipLost === undefined ? (
                // A failed turn is said once, as a line of the record, not
                // as the agent's words.
                <Text
                  variant="meta"
                  data-slot="session-turn-failed"
                  className="text-center [overflow-wrap:anywhere]"
                >
                  <StatusDot
                    status="failed"
                    className="me-1.5 inline-block align-middle"
                  />
                  <span className="whitespace-pre-wrap">
                    {t("session.chat.turnFailed")}
                    {item.budgetZero && budgetZeroSaid ? "" : ` · ${item.text}`}{" "}
                    ({when(item.at)})
                  </span>
                </Text>
              ) : (
                <ChatMessage
                  side="other"
                  author={agent}
                  time={time(item.at)}
                  source={
                    item.reminder ? (
                      <span className="text-muted-foreground">
                        {t("session.chat.reminder")}
                      </span>
                    ) : null
                  }
                  tone={item.error ? "error" : "default"}
                >
                  {item.withheld ? (
                    <span className="text-muted-foreground">
                      {t("session.sourceDeleted")}
                    </span>
                  ) : item.workspaceQuotaExceeded ? (
                    t("session.chat.workspaceQuotaExceeded")
                  ) : item.ownershipLost !== undefined ? (
                    <div className="flex flex-col items-start gap-3">
                      <span>
                        {t(
                          item.emergencyStopped
                            ? "session.event.emergencyStopped"
                            : (item.cutOffWords ??
                                "session.event.workerOwnershipLost"),
                        )}
                      </span>
                      <CutTurnGoOn
                        workerGone={item.workerGone}
                        outside={item.reachedOutside}
                        action={lostTurnAction?.(item.ownershipLost)}
                      />
                    </div>
                  ) : (
                    <Markdown
                      text={item.text}
                      fold={{
                        more: t("session.events.more"),
                        less: t("session.events.less"),
                      }}
                      tableLabel={t("session.events.table")}
                      newTabLabel={t("session.events.newTab")}
                    />
                  )}
                </ChatMessage>
              )}
            </li>
          ),
        )}
        {finishedAt ? (
          <li>
            <Text
              variant="meta"
              data-slot="session-finished"
              className="flex items-center gap-3 text-center before:flex-1 before:border-t after:flex-1 after:border-t"
            >
              {/* One flex item, so the gap stays off its own spaces. */}
              <span>
                {t("session.chat.finished")} · {when(finishedAt)}
              </span>
            </Text>
            {finishedNote}
            {unconfirmed.map((work) => (
              <UnconfirmedWorkLine key={JSON.stringify(work)} work={work} />
            ))}
          </li>
        ) : null}
        {later.map((item) =>
          item.kind === "reminded" ? (
            <li key={item.id}>
              <RemindedLine item={item} when={when(item.at)} />
            </li>
          ) : null,
        )}
      </ChatList>
      {watching?.card}
      {after}
    </div>
  );
}

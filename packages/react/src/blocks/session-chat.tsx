import {
  addEventText,
  BUDGET_ACCOUNT_REFUSED_EVENT_CODE,
  backgroundTasksStoppedKey,
  continuesText,
  EGRESS_TURN_STOPPED_REASON,
  eventText,
  eventToolCall,
  eventToolResult,
  inputWaitNoticeStage,
  isCutOffTurnReason,
  isNoApproverNotice,
  presentTurnEvent,
  pullRequestFoundOf,
  type SessionDetail,
  type SettledRequest,
  stoppedBackgroundCommands,
  TURN_EMERGENCY_STOPPED_REASON,
  TURN_WORKSPACE_QUOTA_EXCEEDED_REASON,
  type TurnSummary,
  toolOutcomesOf,
  type UnconfirmedWork,
  type WakeupDropReason,
  wakeupNoticeOf,
} from "@werft-ai/contracts";
import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import {
  Alert,
  Button,
  CHAT_INDENT,
  ChatDay,
  ChatList,
  ChatMessage,
  ChatNotice,
  chatLooks,
  formatClockTime,
  formatDay,
  formatTableDateTime,
  Link,
  type SpokenLine,
  StatusDot,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import { Clock } from "lucide-react";
import {
  Fragment,
  type JSX,
  type ReactNode,
  useEffect,
  useMemo,
  useRef,
  useState,
} from "react";
import {
  AgentFace,
  HandedFileCards,
  Markdown,
  turnSummaryText,
} from "../components/index.ts";
import type {
  EventStreamRest,
  EventStreamState,
  SessionEventFrame,
} from "../sessions.ts";
import { OwnAccountLines } from "./own-account-lines.tsx";
import { type AddressAsk, addressAskOf } from "./session-address-ask.ts";
import {
  groupTools,
  isSaidInChat,
  stoppedTurnKey,
  withRestarts,
} from "./session-chat-lines.ts";
import { savesGoneOnFrom, WentOnLine } from "./session-from-save.tsx";
import {
  asks,
  type SessionHandoffs,
  withHandoffs,
} from "./session-handoff-lines.ts";
import { HandedOn, HandoffMessage } from "./session-handoffs.tsx";
import {
  Instruction,
  isInserted,
  isOwn,
  type OpeningRoutine,
  speakerOf,
} from "./session-instruction.tsx";
import { failedWords, modelFailures } from "./session-model-failures.ts";
import { CutTurnLine } from "./session-notices.tsx";
import { UnconfirmedWorkLine } from "./session-stopped.tsx";
import { ToolCalls } from "./session-tool-calls.tsx";
import type { SessionReminder, SessionWatching } from "./session-watching.ts";
import { SettledRequestLine } from "./settled-request.tsx";
import { FromTalk, type ThreadTalk } from "./talk-threads.tsx";
import { useBlockText } from "./text.ts";
import { UnsentFiles } from "./turn-words.tsx";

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

/**
 * The frames with a long answer's parts as one, under its first frame. A part
 * whose start the window has dropped stays as it is.
 */
function wholeAnswers(frames: readonly SessionEventFrame[]) {
  const whole: SessionEventFrame[] = [];
  const seen = new Set<string>();
  // The last answer: a part goes on from no other, whatever the server wrote
  // between the two.
  let last = -1;
  for (const frame of frames) {
    // A resumed stream may deliver a frame twice.
    if (seen.has(frame.id)) continue;
    seen.add(frame.id);
    const { payload } = frame;
    const before = whole[last];
    if (
      payload.event === "assistant" &&
      before?.payload.event === "assistant" &&
      before.turnId === frame.turnId &&
      before.attemptId === frame.attemptId &&
      continuesText(payload.data)
    ) {
      const texts = [eventText(before.payload.data) ?? ""];
      addEventText(texts, payload.data);
      whole[last] = {
        ...before,
        ...(frame.sourceDeletedAt === undefined
          ? {}
          : { sourceDeletedAt: frame.sourceDeletedAt }),
        payload: {
          event: "assistant",
          data: { ...before.payload.data, text: texts.join("") },
        },
      };
      continue;
    }
    if (payload.event === "assistant") last = whole.length;
    whole.push(frame);
  }
  return whole;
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
      /**
       * Where a turn was cut off: only a status event says so, and the chat
       * draws none.
       */
      readonly kind: "cut";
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
      /** `text` says all of why the model gave the turn no answer. */
      readonly modelFailed?: true;
      /** The turn's instruction was deleted in Slack: its replies are held back. */
      readonly withheld?: true;
      /**
       * The answer the engine gave when a wakeup it set came due, with no
       * input: headed as a reminder. Its cost is in the session's and the
       * next turn's, never shown here.
       */
      readonly reminder?: true;
      /** On an ended turn's last reply: what it did not use the asker's own account on. */
      readonly ownAccounts?: TurnSummary["own_accounts_unused"];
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
      /** `files`: the turn's files are, and what its tools said with them. */
      readonly withheld?: true | "files" | "emptied";
      /**
       * The call never ran (`tool_result.not_run`): it was refused before it
       * started, or its turn stopped before it, as one that goes on in a new
       * turn does. Its result is not a failure.
       */
      readonly notRun?: true;
      /**
       * A person stopped the turn while the call ran, or an emergency stop
       * did, which cut it: not a failure, and no word on how far it got.
       */
      readonly stopped?: true;
      /** When its result came, or an emergency stop ended its turn. */
      readonly endedAt?: string;
    }
  | {
      /**
       * A line written into the session: background work the worker stopped,
       * a turn that parked or whose requests lapsed unanswered, a request
       * refused because no one may answer it, a destination the egress
       * proxy refused, a pause for heavy token use, or a post to the thread
       * that an emergency stop kept from it.
       */
      readonly kind: "notice";
      readonly id: string;
      readonly at: string;
      readonly text: string;
      readonly noApprover?: true;
      /** Its reader does what it asks on their own accounts' page. */
      readonly signIn?: true;
      readonly href?: string | undefined;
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
      /** Where a turn stopped as its workspace outgrew the disk. */
      readonly kind: "overQuota";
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
  | {
      /** Under an answer that came with files to download (`sent_files`). */
      readonly kind: "handedFiles";
      readonly id: string;
      readonly at: string;
      readonly files: NonNullable<TurnSummary["sent_files"]>;
    }
  | ({
      /** A reminder that went to the thread (`SessionWatching.reminders`). */
      readonly kind: "reminded";
    } & SessionReminder)
  | {
      /** A request where it was decided (`ListPendingRequestsResponse.settled`). */
      readonly kind: "settled";
      readonly id: string;
      readonly at: string;
      readonly settled: SettledRequest;
    }
  | {
      readonly kind: "underAnswer";
      readonly id: string;
      readonly at: string;
      readonly children: ReactNode;
    };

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
  frames: readonly SessionEventFrame[],
  turns: readonly TurnSummary[] | undefined,
  formatMessage: Parameters<typeof turnSummaryText>[1],
  /** Lines no event carries, such as refused destinations, put in by time. */
  notices: readonly Extract<
    ChatItem,
    { kind: "notice" | "reminded" | "settled" }
  >[] = [],
  /** The session has ended: no wakeup still set will fire. */
  ended = false,
  underAnswers?: SessionChatProps["underAnswers"],
): ChatItem[] {
  const events = wholeAnswers(frames);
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
  const answerFiles = new Map(
    (turns ?? []).map((turn) => [
      turn.turn_id,
      { handed: turn.sent_files, unsent: turn.unsent_files },
    ]),
  );
  const heldReplies = new Set<string>();
  const personStopped = new Set(
    (turns ?? []).flatMap((turn) =>
      turn.status === "interrupted" && PERSON_STOPPED.has(turn.terminal_reason)
        ? [turn.turn_id]
        : [],
    ),
  );
  const modelFailed = modelFailures(turns ?? [], events, formatMessage);
  // The turns whose stop had reached the worker by the frame being read.
  const stopping = new Set<string | null>();
  const tools = new Map<string, number>();
  const toolTurns = new Map<number, string | null>();
  const lastReplies = new Map<string, number>();
  const stepsBack = new Set<string>();
  let toolsSaid = "";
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
        endedAt: frame.occurredAt,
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
      if (modelFailed.says(frame)) continue;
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
      } else if (isSaidInChat(payload.data)) {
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
          href: pullRequestFoundOf(payload.data)?.url,
        });
      } else if (toolOutcomesOf(payload.data).length > 0) {
        // Every worker of the session tells its own: the same again is no news.
        const text = turnSummaryText(
          presentTurnEvent(payload).summary,
          formatMessage,
        );
        if (text === toolsSaid) continue;
        toolsSaid = text;
        items.push({
          kind: "notice",
          id: frame.id,
          at: frame.occurredAt,
          text,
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
                part.key === "session.event.configTools" ||
                part.key === "session.event.archivedEventsLost"),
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
      const files = answerFiles.get(frame.turnId);
      answerFiles.delete(frame.turnId);
      if (files?.handed !== undefined)
        items.push({
          kind: "handedFiles",
          id: `handed:${frame.id}`,
          at: frame.occurredAt,
          files: files.handed,
        });
      if (files?.unsent !== undefined)
        items.push({
          kind: "unsentFiles",
          id: `unsent:${frame.id}`,
          at: frame.occurredAt,
          files: files.unsent,
        });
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
        toolTurns.set(items.length, frame.turnId);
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
      if (frame.turnId !== null && !reminder && !presentation.error) {
        lastReplies.set(frame.turnId, items.length);
      }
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
      toolTurns.set(items.length, frame.turnId);
      items.push({
        kind: "tool",
        id: `tool:${call.id}`,
        at: frame.occurredAt,
        name: call.name,
        input: call.input,
        result: null,
        ...(frame.filesWithheld === undefined
          ? {}
          : {
              withheld:
                frame.filesWithheld === "source_emptied" ? "emptied" : "files",
            }),
      });
    }
  }
  for (const turn of turns ?? []) {
    const answer = lastReplies.get(turn.turn_id);
    const reply = answer === undefined ? undefined : items[answer];
    if (
      answer !== undefined &&
      reply?.kind === "reply" &&
      turn.ended_at !== null &&
      turn.own_accounts_unused?.length
    ) {
      items[answer] = { ...reply, ownAccounts: turn.own_accounts_unused };
    }
    const under = underAnswers?.get(turn.turn_id);
    if (under !== undefined) {
      items.push({
        kind: "underAnswer",
        id: `under:${turn.turn_id}`,
        // The turn's end is told by another clock than its events.
        at: reply?.at ?? turn.ended_at ?? turn.created_at,
        children: under,
      });
    }
    if (turn.thread_posts_stopped && !withheldTurns.has(turn.turn_id)) {
      items.push({
        kind: "notice",
        id: `posts-stopped:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
        text: formatMessage({ key: "session.event.threadPostsStopped" }),
      });
    }
    const stopped = stoppedTurnKey(turn, turns, ended);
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
    items.push(...modelFailed.lineOf(turn));
    if (turn.terminal_reason === TURN_WORKSPACE_QUOTA_EXCEEDED_REASON) {
      items.push({
        kind: "overQuota",
        id: `quota:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
      });
    }
    if (turn.terminal_reason === TURN_EMERGENCY_STOPPED_REASON) {
      // Its worker went at once, so no result of what still ran ever comes.
      for (const [index, of] of toolTurns) {
        const call = items[index];
        if (of !== turn.turn_id || call?.kind !== "tool" || call.result) {
          continue;
        }
        items[index] = {
          ...call,
          endedAt: turn.ended_at ?? turn.created_at,
          stopped: true,
        };
      }
    }
    if (isCutOffTurnReason(turn.terminal_reason)) {
      items.push({
        kind: "cut",
        id: `lost:${turn.turn_id}`,
        at: turn.ended_at ?? turn.created_at,
        turn,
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

/** The phases of a status event that no session state names. */
const OWN_PHASES = new Set<unknown>(["interrupting", "engine_stopped"]);

export interface SessionChatProps {
  /** Where its files are downloaded from; without it none are. */
  readonly sessionId?: string | undefined;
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
  /** Finds the agent's face; by its name alone without it. */
  readonly agentId?: string | undefined;
  /** The reader, by user id: their own messages alone are on the right. */
  readonly viewerUserId?: string | undefined;
  /** At the chat's end, full width. */
  readonly after?: ReactNode;
  /** Reconnects in a row that did not open, from `useSessionEvents`. */
  readonly failedAttempts?: number;
  /** Opens a closed stream again; without it the notice says to reload. */
  readonly onReconnect?: () => void;
  /** Whether the server let the stream rest, from `useSessionEvents`. */
  readonly rest?: EventStreamRest;
  /** Opens a rested stream again: once its tab is seen or turned to. */
  readonly onWake?: () => void;
  /** Drawn after the notice of a request no one may answer: where to fix it. */
  readonly noApproverAction?: () => ReactNode;
  /** The card of a refused address the agent offers to ask for. */
  readonly addressAsk?: ((ask: AddressAsk) => ReactNode) | undefined;
  /** What the host puts under an answer, by the turn's id. */
  readonly underAnswers?: ReadonlyMap<string, ReactNode> | undefined;
  /** The cut-off turn the host says itself was cut off, over the message box. */
  readonly cutTold?: string | undefined;
  /** The state the host's own label names; unset, the latest event's words. */
  readonly standing?: string | undefined;
  /** When a closed session ended: its last line says so. */
  readonly finishedAt?: string | undefined;
  /** Under that line: what it was doing outside, its result not known. */
  readonly unconfirmed?: readonly UnconfirmedWork[] | undefined;
  /** Under that line: why it ended, and what is left of it. */
  readonly finishedNote?: ReactNode;
  /** What the session watches: its reminders, and what its turns went on from. */
  readonly watching?: SessionWatching | undefined;
  /** The requests decided in it, each told where it was. */
  readonly settled?: readonly SettledRequest[] | undefined;
  /**
   * The routine that opened the session, its name null when withheld: the
   * opening instruction is then a centred line naming it, opening to its words.
   */
  readonly routine?: OpeningRoutine | undefined;
  /** The session has ended, so a wakeup still set will not fire. */
  readonly ended?: boolean;
  /** Turns off the wakeups of an attempt; without it no line offers to. */
  readonly onTurnOff?: (attemptId: string | null) => void;
  /**
   * The page already says that the agent's monthly budget is 0: a turn that
   * failed on it says only that it failed.
   */
  readonly budgetZeroSaid?: boolean;
  /** The conversation this session's work was given from, for a thread of one. */
  readonly talk?: ThreadTalk | undefined;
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
        className="inline-flex items-center gap-2"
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
            className="inline-flex items-center gap-2 rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:outline-offset-2"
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
    <ChatNotice
      data-slot="session-reminded"
      mark={<Clock className="size-4" strokeWidth={1.75} aria-hidden="true" />}
      time={when}
      detail={item.text}
    >
      {t("session.chat.reminded")}
    </ChatNotice>
  );
}

/** What the agent did, drawn from where its words start. */
const BESIDE_WORDS: ReadonlySet<string> = new Set<
  ReturnType<typeof withRestarts>[number]["kind"]
>(["tools", "handedFiles", "unsentFiles", "settled", "underAnswer"]);

/** One line drawn, as `chatLooks` has to know it. */
function spokenLine(
  item: ReturnType<typeof withRestarts>[number],
  reader: string | undefined,
  opensForRoutine: (turn: TurnSummary) => boolean,
): SpokenLine {
  const { id } = item;
  if (item.kind === "tools") {
    const at = item.calls[0]?.at ?? "";
    const until = item.calls.map((call) => call.endedAt ?? call.at).sort();
    return {
      id,
      speaker: "agent",
      words: false,
      at,
      until: until.at(-1) ?? at,
    };
  }
  if (
    item.kind === "user" &&
    !isInserted(item.turn, opensForRoutine(item.turn))
  )
    return {
      id,
      speaker: speakerOf(item.turn),
      words: true,
      own: isOwn(item.turn, reader),
      at: item.at,
    };
  if (item.kind === "handedFiles" || item.kind === "underAnswer")
    return { id, speaker: "agent", words: false, at: item.at };
  if (item.kind === "reply" && !isTurnFailure(item))
    return { id, speaker: "agent", words: true, at: item.at };
  if (item.kind === "exchanged")
    return {
      id,
      speaker: asks(item.message) ? "giver" : "agent",
      words: true,
      at: item.at,
    };
  const at =
    item.kind === "restart"
      ? item.restart.at
      : item.kind === "wentOn"
        ? item.savedAt
        : item.at;
  return { id, speaker: null, words: false, at };
}

/** A turn's failure is said once, as a line of the record, not as the agent's words. */
const isTurnFailure = (item: Extract<ChatItem, { kind: "reply" }>): boolean =>
  item.error && !item.withheld;

/** The session's conversation: the reader on the right, everybody else on the left. */
export function SessionChat({
  sessionId,
  events,
  state,
  turns,
  restarts = [],
  restartLine,
  handoffs,
  agentName,
  agentId,
  viewerUserId,
  after,
  failedAttempts = 0,
  onReconnect,
  rest = "awake",
  onWake,
  noApproverAction,
  addressAsk,
  underAnswers,
  finishedAt,
  unconfirmed = [],
  finishedNote,
  watching,
  settled,
  routine,
  ended = false,
  onTurnOff,
  budgetZeroSaid = false,
  cutTold,
  standing,
  talk,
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
        [
          ...(reminders ?? []).map((sent) => ({
            kind: "reminded" as const,
            ...sent,
          })),
          ...(settled ?? []).map((one) => ({
            kind: "settled" as const,
            id: `settled:${one.request.request_id}`,
            at: one.decided_at,
            settled: one,
          })),
        ],
        ended,
        underAnswers,
      ),
    [events, turns, formatMessage, reminders, settled, ended, underAnswers],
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
    item.kind === "cut" &&
    (item.turn.turn_id === cutTold ||
      saves.some(({ after }) => String(after) === item.turn.turn_id));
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
  const told = lastStatus
    ? turnSummaryText(
        presentTurnEvent(lastStatus.payload).summary,
        formatMessage,
      )
    : null;
  // An event knows of a stop on its way before the session's state does. What
  // else it says is that state, as it was before what the host has read since.
  const status = OWN_PHASES.has(
    (lastStatus?.payload.data as { phase?: unknown } | undefined)?.phase,
  )
    ? told
    : (standing ?? told);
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
  const agentFace = (
    <AgentFace
      agent={{ ...(agentId ? { id: agentId } : {}), name: agent }}
      size="lg"
    />
  );
  const opening = turns?.reduce<TurnSummary | undefined>(
    (first, turn) =>
      first === undefined || turn.created_at < first.created_at ? turn : first,
    undefined,
  );
  const looks = chatLooks(
    drawn.map((item) =>
      item.kind === "user" && talk?.undoing.has(item.turn.turn_id)
        ? { id: item.id, speaker: null, at: item.at }
        : spokenLine(
            item,
            viewerUserId,
            (turn) =>
              routine !== undefined && turn.turn_id === opening?.turn_id,
          ),
    ),
  );
  /** A line of the chat, the day over it where that turned. */
  const line = (item: (typeof drawn)[number], children: ReactNode) => {
    const look = looks.get(item.id);
    return (
      <Fragment key={item.id}>
        {look?.day ? (
          <li>
            <ChatDay>
              <time dateTime={look.day}>{formatDay(look.day, locale)}</time>
            </ChatDay>
          </li>
        ) : null}
        <li
          data-gap={look?.gap}
          className={BESIDE_WORDS.has(item.kind) ? CHAT_INDENT : undefined}
        >
          {children}
        </li>
      </Fragment>
    );
  };
  const named = (id: string) => looks.get(id)?.named === true;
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
          line(
            item,
            item.kind === "restart" ? (
              restartLine?.(item.restart)
            ) : item.kind === "wentOn" ? (
              <WentOnLine savedAt={item.savedAt} />
            ) : item.kind === "handed" ? (
              <HandedOn handoffs={item.handoffs} />
            ) : item.kind === "exchanged" ? (
              handoffs?.received ? (
                <HandoffMessage
                  handoff={handoffs.received}
                  message={item.message}
                  named={named(item.id)}
                />
              ) : null
            ) : item.kind === "tools" ? (
              <>
                <ToolCalls calls={item.calls} />
                {item.calls.map((call) => {
                  const ask = addressAsk && addressAskOf(call);
                  return ask ? (
                    <Fragment key={call.id}>{addressAsk(ask)}</Fragment>
                  ) : null;
                })}
              </>
            ) : item.kind === "notice" ? (
              <ChatNotice time={time(item.at)}>
                {item.href === undefined ? (
                  item.text
                ) : (
                  <Link href={item.href} target="_blank" rel="noreferrer">
                    {item.text}
                  </Link>
                )}
                {item.noApprover ? noApproverAction?.() : null}
              </ChatNotice>
            ) : item.kind === "cut" ? (
              <CutTurnLine turn={item.turn} time={time(item.at)} />
            ) : item.kind === "overQuota" ? (
              <ChatNotice time={time(item.at)}>
                {t("session.chat.workspaceQuotaExceeded")}
              </ChatNotice>
            ) : item.kind === "lateForSlack" ? (
              <ChatNotice>{t("session.record.lateForSlack")}</ChatNotice>
            ) : item.kind === "handedFiles" ? (
              <HandedFileCards files={item.files} sessionId={sessionId} />
            ) : item.kind === "unsentFiles" ? (
              <UnsentFiles files={item.files} />
            ) : item.kind === "underAnswer" ? (
              item.children
            ) : item.kind === "reminded" ? (
              <RemindedLine item={item} when={when(item.at)} />
            ) : item.kind === "settled" ? (
              <SettledRequestLine settled={item.settled} when={when(item.at)} />
            ) : item.kind === "reminder" ? (
              <ReminderLine item={item} onTurnOff={onTurnOff} />
            ) : item.kind === "user" && talk?.undoing.has(item.turn.turn_id) ? (
              <ChatNotice time={time(item.at)}>{t("talk.undoing")}</ChatNotice>
            ) : item.kind === "user" ? (
              <FromTalk
                talk={talk}
                turnId={item.turn.turn_id}
                own={isOwn(item.turn, viewerUserId)}
              >
                <Instruction
                  sessionId={sessionId}
                  turn={item.turn}
                  opening={opening}
                  routine={routine}
                  continued={watching?.continued.get(item.turn.turn_id)}
                  own={isOwn(item.turn, viewerUserId)}
                  named={named(item.id)}
                  time={time(item.at)}
                />
              </FromTalk>
            ) : isTurnFailure(item) ? (
              <ChatNotice
                data-slot="session-turn-failed"
                mark={<StatusDot status="failed" />}
                time={time(item.at)}
              >
                {failedWords(item, t, budgetZeroSaid)}
              </ChatNotice>
            ) : (
              <ChatMessage
                side="other"
                author={agent}
                named={named(item.id)}
                face={agentFace}
                time={time(item.at)}
                place={item.reminder ? t("session.chat.reminder") : null}
                tone={item.error ? "error" : "default"}
                footer={
                  item.ownAccounts ? (
                    <OwnAccountLines unused={item.ownAccounts} />
                  ) : null
                }
              >
                {item.withheld ? (
                  <span className="text-muted-foreground">
                    {t("session.sourceDeleted")}
                  </span>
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
            ),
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

import {
  backgroundTasksStoppedKey,
  githubActionFailureOf,
  inputWaitNoticeStage,
  isUnattendedRefusal,
  mcpServerLeftOutOf,
  pullRequestFoundOf,
  replacedBaseOf,
  stashLeftOutOf,
  stoppedBackgroundCommands,
  stoppedEarly,
  TURN_AGENT_DELETED_REASON,
  TURN_CODE_CHANNEL_ARCHIVED_REASON,
  TURN_CONVERSATION_HIDDEN_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_PERMISSION_REVOKED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_REQUEST_DENIED_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_SOURCE_DELETED_REASON,
  TURN_TAKEN_ALONG_REASON,
  TURN_WORKER_DRAINED_REASON,
  type TurnEventMessageKey,
  type TurnEventPart,
  type TurnSummary,
  unrestoredPathsOf,
  unsavedWorkOf,
} from "@werft-ai/contracts";
import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import type { ChatItem } from "./session-chat.tsx";
import type { SaveGoneOnFrom } from "./session-from-save.tsx";
import { asks, type ChatLine, isByAgent } from "./session-handoff-lines.ts";

/**
 * Whether the conversation says a system event itself. What a restore left out
 * or a save missed is gone from disk, and the person may be counting on it.
 */
export const isSaidInChat = (data: Record<string, unknown>): boolean =>
  unrestoredPathsOf(data) !== null ||
  stashLeftOutOf(data) !== null ||
  replacedBaseOf(data) !== null ||
  unsavedWorkOf(data) !== null ||
  pullRequestFoundOf(data) !== null ||
  mcpServerLeftOutOf(data) !== null ||
  inputWaitNoticeStage(data) !== null ||
  githubActionFailureOf(data) !== null ||
  stoppedEarly(data) ||
  isUnattendedRefusal(data);

/**
 * The words that name the background commands Werft stopped, where it does.
 * Only the checked names go in: an engine_event beside them would otherwise
 * steer presentTurnEvent to its own summary.
 */
export function stoppedCommandsSummary(data: unknown): TurnEventPart[] | null {
  const commands = stoppedEarly(data) ? null : stoppedBackgroundCommands(data);
  if (commands === null || commands.length === 0) return null;
  return [
    {
      key: backgroundTasksStoppedKey(data),
      params: { commands: commands.join(", ") },
    },
  ];
}

/**
 * The words of a turn, started or not, that lost what it ran on, or never ran
 * as the work was stopped.
 */
const TAKEN_BACK: Partial<Record<string, TurnEventMessageKey>> = {
  [TURN_AGENT_DELETED_REASON]: "session.event.agentDeleted",
  [TURN_CONVERSATION_HIDDEN_REASON]: "session.event.conversationHidden",
  [TURN_PERMISSION_REVOKED_REASON]: "session.event.permissionRevoked",
  [TURN_SOURCE_DELETED_REASON]: "session.event.sourceDeleted",
  [TURN_CODE_CHANNEL_ARCHIVED_REASON]: "session.event.codeChannelArchived",
  [TURN_TAKEN_ALONG_REASON]: "session.event.takenAlong",
};

/**
 * An interrupted turn that goes on by itself, or that an event line or its
 * denied card tells of.
 */
const TOLD_ELSEWHERE: ReadonlySet<string | null> = new Set([
  TURN_REQUEST_DENIED_REASON,
  TURN_INPUT_WAIT_PARKED_REASON,
  TURN_INPUT_WAIT_EXPIRED_REASON,
  TURN_SLOT_YIELDED_REASON,
  TURN_RAN_LONG_REASON,
  TURN_WORKER_DRAINED_REASON,
]);

/**
 * The words of one of `turns` that ended without a result and did not fail. No
 * person writes to a session that has `ended`, or whose work another agent
 * handed over, so there nothing is said of their next message.
 */
export function stoppedTurnKey(
  turn: TurnSummary,
  turns: readonly TurnSummary[] = [],
  ended = false,
): TurnEventMessageKey | undefined {
  const [first] = turns;
  const unwritten = ended || (first !== undefined && isByAgent(first));
  if (turn.terminal_reason === TURN_TAKEN_ALONG_REASON && unwritten)
    return "session.event.takenAlongUnwritten";
  const taken = TAKEN_BACK[turn.terminal_reason ?? ""];
  if (taken) return taken;
  if (turn.status === "cancelled") return "session.event.turnCancelled";
  if (
    turn.status === "interrupted" &&
    !TOLD_ELSEWHERE.has(turn.terminal_reason)
  )
    return "session.event.turnStopped";
}

type ToolCallItem = Extract<ChatItem, { kind: "tool" }>;
type ToolRun = { kind: "tools"; id: string; calls: ToolCallItem[] };

/** The chat's lines with each run of tool calls drawn as one fold. */
export function groupTools<T extends ChatLine>(
  items: readonly T[],
): (Exclude<T, ToolCallItem> | ToolRun)[] {
  const out: (Exclude<T, ToolCallItem> | ToolRun)[] = [];
  let run: ToolRun | null = null;
  for (const item of items) {
    if (item.kind !== "tool") {
      out.push(item as Exclude<T, ToolCallItem>);
      run = null;
    } else if (run) run.calls.push(item);
    else {
      run = { kind: "tools", id: `tools:${item.id}`, calls: [item] };
      out.push(run);
    }
  }
  return out;
}

/**
 * The lines with a message its sender wrote once said once: a turn the
 * platform ran again has the message of the turn it repeats, when that one is
 * there to be read.
 */
export function withoutRepeats<
  Line extends { kind: string; turn?: TurnSummary },
>(lines: readonly Line[]): Line[] {
  const shown = new Set(
    lines.flatMap((line) =>
      line.kind === "user" && line.turn ? [line.turn.turn_id] : [],
    ),
  );
  return lines.filter(
    ({ kind, turn }) =>
      kind !== "user" ||
      turn?.runs_again_turn_id === undefined ||
      !shown.has(turn.runs_again_turn_id),
  );
}

/**
 * The lines with each restart after the turns it left behind, whose last
 * words may come after it: a turn it stopped ends a moment later. Over the
 * first message after turns the session went on without from its last save,
 * where that was; until there is one, the note over the composer says it.
 */
export function withRestarts(
  lines: ReturnType<typeof groupTools<ChatLine>>,
  restarts: readonly SessionRestartItem[],
  saves: readonly SaveGoneOnFrom[],
) {
  const out: (
    | (typeof lines)[number]
    | { kind: "restart"; id: string; restart: SessionRestartItem }
    | { kind: "wentOn"; id: string; savedAt: string }
  )[] = [];
  const goneOn = [...saves];
  const placeSave = (isBefore: (save: SaveGoneOnFrom) => boolean) => {
    let last: SaveGoneOnFrom | undefined;
    while (goneOn[0] && isBefore(goneOn[0])) last = goneOn.shift();
    if (last === undefined) return;
    const { after, savedAt } = last;
    out.push({ kind: "wentOn", id: `went_on:${after}`, savedAt });
  };
  const left = [...restarts].sort((a, b) => a.at.localeCompare(b.at));
  const place = (isBefore: (restart: SessionRestartItem) => boolean) => {
    while (left[0] && isBefore(left[0])) {
      const restart = left.shift() as SessionRestartItem;
      out.push({ kind: "restart", id: `restart:${restart.at}`, restart });
    }
  };
  for (const line of lines) {
    if (line.kind === "user") {
      const turnId = Number(line.turn.turn_id);
      placeSave(({ after }) => after < turnId);
      place((restart) => Number(restart.through_turn_id ?? 0) < turnId);
    } else if (line.kind === "exchanged" && asks(line.message)) {
      // It stands for the turn it started, which has no line of its own.
      placeSave(({ at }) => Date.parse(at) < Date.parse(line.at));
      place((restart) => Date.parse(restart.at) < Date.parse(line.at));
    }
    out.push(line);
  }
  place(() => true);
  return withoutRepeats(out);
}

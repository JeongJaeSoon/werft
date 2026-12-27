import type { TurnSummary } from "@werft-ai/contracts";
import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import type { ChatItem } from "./session-chat.tsx";
import type { SaveGoneOnFrom } from "./session-from-save.tsx";
import { asks, type ChatLine } from "./session-handoff-lines.ts";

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

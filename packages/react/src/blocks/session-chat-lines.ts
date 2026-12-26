import type { SessionRestartItem } from "@werft-ai/contracts/watches-api";
import type { ChatItem } from "./session-chat.tsx";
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
 * The lines with each restart after the turns it left behind, whose last
 * words may come after it: a turn it stopped ends a moment later.
 */
export function withRestarts(
  lines: ReturnType<typeof groupTools<ChatLine>>,
  restarts: readonly SessionRestartItem[],
) {
  const out: (
    | (typeof lines)[number]
    | { kind: "restart"; id: string; restart: SessionRestartItem }
  )[] = [];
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
      place((restart) => Number(restart.through_turn_id ?? 0) < turnId);
    } else if (line.kind === "exchanged" && asks(line.message)) {
      // It stands for the turn it started, which has no line of its own.
      place((restart) => Date.parse(restart.at) < Date.parse(line.at));
    }
    out.push(line);
  }
  place(() => true);
  return out;
}

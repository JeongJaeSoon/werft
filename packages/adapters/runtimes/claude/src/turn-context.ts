import type {
  TurnCompactionReport,
  TurnContextReport,
} from "@werft-ai/contracts";

import type { NativeSdkMessage } from "./driver.ts";

/** The model the engine names on its own stand-in for a reply. */
export const ENGINE_STAND_IN_MODEL = "<synthetic>";

function record(value: unknown): Record<string, unknown> | undefined {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : undefined;
}

function count(value: unknown): number | undefined {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0
    ? value
    : undefined;
}

/**
 * The size of the engine's own conversation after its last call of a turn,
 * read off the messages as they pass. A subagent's calls run in a context of
 * their own and are left out. A result reports it and starts the next count.
 */
export class TurnContext {
  private last: { tokens: number; model: string | null } | undefined;
  private compactedFrom: number | null = null;

  observe(native: NativeSdkMessage): void {
    if (native.type === "assistant") {
      if (typeof native.parent_tool_use_id === "string") return;
      const message = record(native.message);
      // The engine's own stand-in for a reply (an API error, a blocked
      // turn) made no call: its zero usage is not the context's size.
      if (message?.model === ENGINE_STAND_IN_MODEL) return;
      const usage = record(message?.usage);
      const input = count(usage?.input_tokens);
      if (input === undefined) return;
      // Anthropic's input_tokens leaves out what the cache read or wrote.
      const tokens =
        input +
        (count(usage?.cache_creation_input_tokens) ?? 0) +
        (count(usage?.cache_read_input_tokens) ?? 0) +
        (count(usage?.output_tokens) ?? 0);
      const model = message?.model;
      this.last = {
        tokens,
        model: typeof model === "string" && model.length > 0 ? model : null,
      };
      return;
    }
    if (native.type === "system" && native.subtype === "compact_boundary") {
      const before = count(record(native.compact_metadata)?.pre_tokens);
      if (before !== undefined) this.compactedFrom = before;
    }
  }

  /**
   * The turn's report at its result; none when it made no call of its own.
   * `compaction` is what the engine said of its own summarizing then.
   */
  settle(
    result: NativeSdkMessage,
    compaction?: TurnCompactionReport | null,
  ): TurnContextReport | undefined {
    const { last, compactedFrom } = this;
    this.last = undefined;
    this.compactedFrom = null;
    if (last === undefined) return undefined;
    return {
      tokens: last.tokens,
      window: windowOf(result.modelUsage, last.model),
      model: last.model,
      compacted_from_tokens: compactedFrom,
      compaction: compaction ?? null,
    };
  }
}

/**
 * Where the engine summarizes on its own, from its context usage answer:
 * its threshold when it names one, and the window it fills. Null when
 * auto-compaction is off or the engine gave no usable answer.
 */
export function compactionOf(
  usage:
    | {
        isAutoCompactEnabled: boolean;
        autoCompactThreshold?: number;
        maxTokens: number;
      }
    | undefined,
): TurnCompactionReport | null {
  if (usage === undefined || !usage.isAutoCompactEnabled) return null;
  const max = count(usage.maxTokens);
  if (max === undefined || max === 0) return null;
  const threshold = count(usage.autoCompactThreshold);
  return {
    threshold_tokens:
      threshold === undefined || threshold === 0 ? null : threshold,
    max_tokens: max,
  };
}

/**
 * The context window the result reports for the model: under its own name,
 * or the only one reported. With several and none named so, no guess.
 */
function windowOf(modelUsage: unknown, model: string | null): number | null {
  const byModel = record(modelUsage);
  if (byModel === undefined) return null;
  const named = model === null ? undefined : record(byModel[model]);
  const entries = Object.values(byModel);
  const entry =
    named ?? (entries.length === 1 ? record(entries[0]) : undefined);
  const window = count(entry?.contextWindow);
  return window === undefined || window === 0 ? null : window;
}

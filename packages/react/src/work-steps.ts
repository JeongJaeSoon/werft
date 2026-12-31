import {
  eventToolCall,
  eventToolResult,
  MCP_TOOL_PREFIX,
  WERFT_MCP_SERVER,
  WERFT_PROGRESS_TOOL,
} from "@werft-ai/contracts";
import type { SessionEventFrame } from "./sessions.ts";

/** One line of the to-do list an agent keeps for its own work. */
export interface WorkStep {
  /** The number the engine gave it; a list written whole gives none. */
  readonly id: string | null;
  readonly text: string;
  readonly state: "pending" | "in_progress" | "completed";
  /** The turn that wrote it, whose words may be withheld later. */
  readonly turnId: string | null;
}

/** The list as the events read so far leave it. */
export interface WorkStepsRead {
  readonly steps: readonly WorkStep[];
  /** Lines whose number comes with the call's result. */
  readonly adding: ReadonlyMap<string, WorkStep>;
  /** Lists of a progress note, which its call's result says was taken. */
  readonly noting: ReadonlyMap<string, readonly WorkStep[]>;
}

export const NO_WORK_STEPS: WorkStepsRead = {
  steps: [],
  adding: new Map(),
  noting: new Map(),
};

const PROGRESS_TOOL = `${MCP_TOOL_PREFIX}${WERFT_MCP_SERVER}__${WERFT_PROGRESS_TOOL}`;

const record = (value: unknown): Record<string, unknown> =>
  typeof value === "object" && value !== null
    ? (value as Record<string, unknown>)
    : {};

const words = (value: unknown): string | null =>
  typeof value === "string" && value.trim() !== "" ? value.trim() : null;

const stateOf = (value: unknown): WorkStep["state"] =>
  value === "completed" || value === "in_progress" ? value : "pending";

const NOTED_STATE: Readonly<Record<string, WorkStep["state"]>> = {
  done: "completed",
  now: "in_progress",
};

/** A list written whole, each line read by `line`. */
const wholeList = (
  list: readonly unknown[],
  turnId: string | null,
  line: (one: Record<string, unknown>) => {
    text: unknown;
    state: WorkStep["state"];
  },
): readonly WorkStep[] =>
  list.flatMap((one): WorkStep[] => {
    const { text: said, state } = line(record(one));
    const text = words(said);
    return text === null ? [] : [{ id: null, text, state, turnId }];
  });

const without = <K, V>(map: ReadonlyMap<K, V>, key: K) =>
  new Map([...map].filter(([one]) => one !== key));

/**
 * What an event makes of the list: the progress note has it whole, and the
 * engine's tools write it whole (`TodoWrite`) or a line at a time
 * (`TaskCreate`, `TaskUpdate`). A helper's list is its own, and a line this
 * has not read is left alone.
 */
export function workStepsAfter(
  read: WorkStepsRead,
  { payload, turnId, sourceDeletedAt }: SessionEventFrame,
): WorkStepsRead {
  if (sourceDeletedAt !== undefined) return read;
  if (payload.event === "tool_result") {
    const result = eventToolResult(payload.data);
    if (result === null) return read;
    const noted = read.noting.get(result.tool_call_id);
    if (noted !== undefined) {
      const noting = without(read.noting, result.tool_call_id);
      return result.is_error === true
        ? { ...read, noting }
        : { ...read, noting, steps: noted };
    }
    const step = read.adding.get(result.tool_call_id);
    if (step === undefined) return read;
    const adding = without(read.adding, result.tool_call_id);
    const id = /^Task #(\S+) created/.exec(result.text)?.[1];
    if (result.is_error === true || id === undefined)
      return { ...read, adding };
    // The first line after all were done begins another list.
    const kept = read.steps.some((one) => one.state !== "completed")
      ? read.steps
      : [];
    return { ...read, steps: [...kept, { ...step, id }], adding };
  }
  if (payload.event !== "tool_use" && payload.event !== "assistant")
    return read;
  if (payload.data.parent_tool_use_id) return read;
  const call = eventToolCall(payload.data);
  if (call === null) return read;
  const input = record(call.input);
  if (call.name === "TodoWrite") {
    if (!Array.isArray(input.todos)) return read;
    return {
      ...read,
      steps: wholeList(input.todos, turnId, ({ content, status }) => ({
        text: content,
        state: stateOf(status),
      })),
    };
  }
  if (call.name === PROGRESS_TOOL) {
    if (!Array.isArray(input.steps)) return read;
    const steps = wholeList(input.steps, turnId, ({ title, state }) => ({
      text: title,
      state: NOTED_STATE[String(state)] ?? "pending",
    }));
    return { ...read, noting: new Map([...read.noting, [call.id, steps]]) };
  }
  if (call.name === "TaskCreate") {
    const text = words(input.subject);
    if (text === null) return read;
    return {
      ...read,
      adding: new Map([
        ...read.adding,
        [call.id, { id: null, text, state: "pending", turnId }],
      ]),
    };
  }
  if (call.name === "TaskUpdate") {
    const { taskId, status } = input;
    const text = words(input.subject);
    return {
      ...read,
      steps: read.steps.flatMap((step) =>
        step.id === null || step.id !== taskId
          ? [step]
          : status === "deleted"
            ? []
            : [
                {
                  ...step,
                  ...(status === undefined ? {} : { state: stateOf(status) }),
                  ...(text === null ? {} : { text, turnId }),
                },
              ],
      ),
    };
  }
  return read;
}

import type {
  ModelCallResult,
  ModelCallSummaryResponse,
} from "@werft-ai/contracts";
import { MODEL_CALL_RESULT_VALUES } from "@werft-ai/contracts";

import {
  addCounts,
  CALL_WORKS,
  type CallConnection,
  type CallWork,
  FAILED_RESULTS,
  type ResultCounts,
  shortModel,
  worstFirst,
} from "./figures.ts";
import type { CallRange } from "./graph-views.ts";
import type { ModelCallsMessages } from "./messages.ts";

/** What is picked of each kind of value a call has. */
export interface CallChoices {
  readonly result: readonly ModelCallResult[];
  readonly model: readonly string[];
  readonly agent: readonly string[];
  readonly connection: readonly string[];
  readonly work: readonly CallWork[];
}
export type CallField = keyof CallChoices;
export const CALL_FIELDS: readonly CallField[] = [
  "result",
  "model",
  "agent",
  "connection",
  "work",
];

export interface CallPicks extends CallChoices {
  readonly slow: boolean;
  /** The search box's words, or a number a call is found by. */
  readonly text: string;
  readonly range?: CallRange | undefined;
  /** One session's or one conversation's calls. */
  readonly place?:
    | { readonly kind: "session" | "conversation"; readonly id: string }
    | undefined;
}

export const NO_PICKS: CallPicks = {
  result: [],
  model: [],
  agent: [],
  connection: [],
  work: [],
  slow: false,
  text: "",
};

export function toggled<Field extends CallField>(
  picks: CallPicks,
  field: Field,
  value: CallChoices[Field][number],
): CallPicks {
  const now: readonly string[] = picks[field];
  return {
    ...picks,
    [field]: now.includes(value)
      ? now.filter((one) => one !== value)
      : [...now, value],
  };
}

export type QuickPick = "all" | "succeeded" | "failed";
export const QUICK_RESULTS: Readonly<
  Record<QuickPick, readonly ModelCallResult[]>
> = { all: [], succeeded: ["succeeded"], failed: FAILED_RESULTS };

/** The quick pick the results are the same as; null for any other set. */
export function quickOf(result: readonly ModelCallResult[]): QuickPick | null {
  const quick = Object.entries(QUICK_RESULTS).find(
    ([, results]) =>
      results.length === result.length &&
      results.every((one) => result.includes(one)),
  );
  return quick === undefined ? null : (quick[0] as QuickPick);
}

export interface CallOption {
  readonly value: string;
  readonly label: string;
  readonly results: ResultCounts;
}

/** Every value a filter offers, under the others, in the order to show. */
export function optionsOf(
  field: CallField,
  filters: ModelCallSummaryResponse["filters"],
  connections: readonly CallConnection[],
  m: ModelCallsMessages,
): CallOption[] {
  if (field === "result") {
    return MODEL_CALL_RESULT_VALUES.map((result) => ({
      value: result,
      label: m.results[result],
      results: { [result]: filters.results[result] ?? 0 },
    }));
  }
  if (field === "work") {
    return (Object.keys(CALL_WORKS) as CallWork[]).map((work) => ({
      value: work,
      label: m.works[work],
      results: addCounts(
        filters.kinds
          .filter(({ key }) =>
            (CALL_WORKS[work] as readonly (string | null)[]).includes(key),
          )
          .map(({ results }) => results),
      ),
    }));
  }
  // A call with no value of a kind cannot be asked for by it.
  const known = <Choice extends { key: string | null }>(
    choices: readonly Choice[],
  ) =>
    choices.flatMap((choice) =>
      choice.key === null ? [] : [{ ...choice, key: choice.key }],
    );
  if (field === "agent") {
    return known(filters.agents).map(({ key, label, results }) => ({
      value: key,
      label: label ?? m.noAgent,
      results,
    }));
  }
  if (field === "model") {
    return known(filters.models).map(({ key, results }) => ({
      value: key,
      label: shortModel(key),
      results,
    }));
  }
  const order = worstFirst(connections).map(
    ({ connection_id }) => connection_id,
  );
  const place = (id: string) => {
    const at = order.indexOf(id);
    return at < 0 ? order.length : at;
  };
  return known(filters.connections)
    .map(({ key, results }) => ({ value: key, label: key, results }))
    .sort((a, b) => place(a.value) - place(b.value));
}

export interface CallChip {
  readonly key: string;
  readonly label: string;
  /** What is picked without it. */
  readonly without: CallPicks;
}

/** Everything that is picked, one by one, to be told and taken back. */
export function chipsOf(
  picks: CallPicks,
  filters: ModelCallSummaryResponse["filters"] | undefined,
  /** The place's name, where a listed call tells it. */
  placeLabel: string | null,
  rangeWords: (range: CallRange) => string,
  m: ModelCallsMessages,
): CallChip[] {
  const { range, place, text, slow } = picks;
  const chips: CallChip[] = [];
  const add = (key: string, label: string, without: Partial<CallPicks>) =>
    chips.push({ key, label, without: { ...picks, ...without } });
  if (range) add("range", rangeWords(range), { range: undefined });
  if (place?.kind === "session") {
    add(
      "place",
      placeLabel === null ? m.thisSession : m.sessionNamed(placeLabel),
      { place: undefined },
    );
  } else if (place) {
    add(
      "place",
      placeLabel === null ? m.thisConversation : m.channelNamed(placeLabel),
      { place: undefined },
    );
  }
  const quick = quickOf(picks.result);
  if (quick === "failed") add("result", m.failed, { result: [] });
  else {
    for (const result of picks.result) {
      add(
        `result ${result}`,
        m.results[result],
        toggled(picks, "result", result),
      );
    }
  }
  for (const model of picks.model) {
    add(`model ${model}`, shortModel(model), toggled(picks, "model", model));
  }
  for (const agent of picks.agent) {
    const known = filters?.agents.find(({ key }) => key === agent);
    add(
      `agent ${agent}`,
      known?.label ?? agent,
      toggled(picks, "agent", agent),
    );
  }
  for (const connection of picks.connection) {
    add(
      `connection ${connection}`,
      connection,
      toggled(picks, "connection", connection),
    );
  }
  for (const work of picks.work) {
    add(`work ${work}`, m.works[work], toggled(picks, "work", work));
  }
  if (slow) add("slow", m.slow, { slow: false });
  if (text) add("text", `“${text}”`, { text: "" });
  return chips;
}

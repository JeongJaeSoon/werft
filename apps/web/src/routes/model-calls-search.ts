import type {
  ModelCallPeriodName,
  ModelCallResult,
  UsageSummaryScope,
} from "@werft-ai/contracts";
import {
  CALL_WORKS,
  type CallPicks,
  type CallRange,
  type CallSort,
  type CallsView,
  type CallWork,
  MODEL_CALL_PERIODS,
  MODEL_CALL_RESULT_VALUES,
  MODEL_CALL_SORT_VALUES,
  pastedAs,
} from "@werft-ai/react/components";
import { operationsSearch } from "./operations-search.ts";

/**
 * What the model calls tab keeps in the address, so that a reload, a link and
 * going back show the same calls. `scope` is the other tabs' own. An admin's
 * `installation` is the workspace, and anyone else's the agents they manage.
 */
export interface ModelCallsSearch {
  readonly scope?: UsageSummaryScope;
  readonly period?: ModelCallPeriodName | undefined;
  readonly view?: CallsView | undefined;
  readonly sort?: CallSort | undefined;
  readonly q?: string | undefined;
  readonly result?: readonly ModelCallResult[] | undefined;
  readonly model?: readonly string[] | undefined;
  readonly agent?: readonly string[] | undefined;
  readonly connection?: readonly string[] | undefined;
  readonly work?: readonly CallWork[] | undefined;
  readonly slow?: true | undefined;
  /** A part of the period, as two times. */
  readonly from?: string | undefined;
  readonly to?: string | undefined;
  readonly session?: string | undefined;
  readonly conversation?: string | undefined;
  /** The call that is open. */
  readonly call?: string | undefined;
}

export const PERIOD_NAMES = Object.keys(
  MODEL_CALL_PERIODS,
) as ModelCallPeriodName[];
export const DEFAULT_PERIOD: ModelCallPeriodName = "24h";
const VIEWS: readonly CallsView[] = ["calls", "tokens", "speed"];
const WORKS = Object.keys(CALL_WORKS) as CallWork[];

/** As many of a filter's values, and as long a one, as the API takes. */
const VALUES_MAX = 50;
const VALUE_MAX = 200;
const UUID = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;

const text = (value: unknown) =>
  typeof value === "string" || typeof value === "number"
    ? String(value).trim().slice(0, VALUE_MAX) || undefined
    : undefined;
const uuid = (value: unknown) =>
  typeof value === "string" && UUID.test(value) ? value : undefined;
const oneOf = <Value extends string>(
  values: readonly Value[],
  value: unknown,
): Value | undefined => values.find((one) => one === value);

function someOf<Value>(
  value: unknown,
  read: (one: unknown) => Value | undefined,
): Value[] | undefined {
  const all: unknown[] = Array.isArray(value) ? value : [value];
  const known = all.flatMap((one) => read(one) ?? []);
  return known.length === 0
    ? undefined
    : [...new Set(known)].slice(0, VALUES_MAX);
}

/** Both times, or neither: a part no longer than the period. */
function rangeOf(
  { from, to }: Record<string, unknown>,
  period: ModelCallPeriodName,
): Pick<ModelCallsSearch, "from" | "to"> {
  const { buckets, seconds } = MODEL_CALL_PERIODS[period];
  const [start, end] = [from, to].map((at) =>
    typeof at === "string" ? Date.parse(at) : Number.NaN,
  ) as [number, number];
  return end > start && end - start <= buckets * seconds * 1_000
    ? {
        from: new Date(start).toISOString(),
        to: new Date(end).toISOString(),
      }
    : {};
}

export function modelCallsSearch(
  search: Record<string, unknown>,
): ModelCallsSearch {
  const { scope } = operationsSearch(search);
  const period = oneOf(PERIOD_NAMES, search.period);
  const kept: ModelCallsSearch = {
    ...(scope ? { scope } : {}),
    period,
    view: oneOf(VIEWS, search.view),
    sort: oneOf(MODEL_CALL_SORT_VALUES, search.sort),
    q: text(search.q),
    result: someOf(search.result, (one) =>
      oneOf(MODEL_CALL_RESULT_VALUES, one),
    ),
    model: someOf(search.model, text),
    agent: someOf(search.agent, uuid),
    connection: someOf(search.connection, text),
    work: someOf(search.work, (one) => oneOf(WORKS, one)),
    slow: search.slow === true || search.slow === "true" ? true : undefined,
    ...rangeOf(search, period ?? DEFAULT_PERIOD),
    session: uuid(search.session),
    conversation: uuid(search.conversation),
    call: text(search.call),
  };
  return Object.fromEntries(
    Object.entries(kept).filter(([, value]) => value !== undefined),
  );
}

/** The calls behind the cost tab's tokens: its period, or the longest there is. */
export const searchOfCost = (
  scope: UsageSummaryScope,
  days: number,
  agentId: string | undefined,
): ModelCallsSearch => ({
  scope,
  period: days <= 1 ? "24h" : days <= 7 ? "7d" : "30d",
  view: "tokens",
  ...(agentId === undefined ? {} : { agent: [agentId] }),
});

export function picksOf(search: ModelCallsSearch): CallPicks {
  const { session, conversation, from, to } = search;
  return {
    result: search.result ?? [],
    model: search.model ?? [],
    agent: search.agent ?? [],
    connection: search.connection ?? [],
    work: search.work ?? [],
    slow: search.slow === true,
    text: search.q ?? "",
    range:
      from === undefined || to === undefined
        ? undefined
        : { from: Date.parse(from), to: Date.parse(to) },
    place:
      session !== undefined
        ? { kind: "session", id: session }
        : conversation !== undefined
          ? { kind: "conversation", id: conversation }
          : undefined,
  };
}

const some = <Value>(values: readonly Value[]) =>
  values.length === 0 ? undefined : values;

/** The part of the address `picks` are; what is not picked is left out of it. */
export function searchOfPicks(picks: CallPicks) {
  const { range, place } = picks;
  return {
    result: some(picks.result),
    model: some(picks.model),
    agent: some(picks.agent),
    connection: some(picks.connection),
    work: some(picks.work),
    slow: picks.slow ? true : undefined,
    q: picks.text || undefined,
    from: range && new Date(range.from).toISOString(),
    to: range && new Date(range.to).toISOString(),
    session: place?.kind === "session" ? place.id : undefined,
    conversation: place?.kind === "conversation" ? place.id : undefined,
  } satisfies ModelCallsSearch;
}

/**
 * The picks as the API's filters. A number is looked for by a read of its
 * own, and a trace ID by none, so neither narrows the figures; only a text
 * looked for as `words` does.
 */
export function filtersOf(
  picks: CallPicks,
  words = pastedAs(picks.text) === "words",
) {
  const { place, text: q } = picks;
  return {
    ...(picks.result.length > 0 ? { result: [...picks.result] } : {}),
    ...(picks.model.length > 0 ? { model: [...picks.model] } : {}),
    ...(picks.agent.length > 0 ? { agent_id: [...picks.agent] } : {}),
    ...(picks.connection.length > 0
      ? { connection_id: [...picks.connection] }
      : {}),
    ...(picks.work.length > 0
      ? { kind: picks.work.flatMap((work) => [...CALL_WORKS[work]]) }
      : {}),
    ...(picks.slow ? { slow: "true" } : {}),
    ...(place?.kind === "session" ? { session_id: place.id } : {}),
    ...(place?.kind === "conversation" ? { conversation_id: place.id } : {}),
    ...(q && words ? { q } : {}),
  };
}

export const rangeQuery = (range: CallRange | undefined) =>
  range === undefined
    ? {}
    : {
        from: new Date(range.from).toISOString(),
        to: new Date(range.to).toISOString(),
      };

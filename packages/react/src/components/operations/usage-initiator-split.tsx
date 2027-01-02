import type {
  UsageBreakdownResponse,
  UsagePeopleResponse,
} from "@werft-ai/contracts";
import { cn, GridTable, GridTableCell, GridTableRow, Text } from "@werft-ai/ui";
import { type JSX, type ReactElement, type ReactNode, useId } from "react";
import { keepWithCount } from "./keep-with-count.tsx";
import type { UsageInitiatorSplitMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { UsageCard } from "./usage-card.tsx";
import { UsageMeter } from "./usage-meter.tsx";
import { useOperationsMessages } from "./use-messages.ts";

export interface UsageInitiatorSplitProps {
  /** GET /v1/usage/breakdown?by=agent `totals`; undefined while read. */
  readonly totals: UsageBreakdownResponse["totals"] | undefined;
  /** GET /v1/usage/people `people`, under the person part; none if absent. */
  readonly people?: UsagePeopleResponse["people"] | undefined;
  /** Links the task sessions' label to the session list. */
  readonly sessionsLink?: ((children: ReactNode) => ReactElement) | undefined;
  readonly messages?: Partial<UsageInitiatorSplitMessages> | undefined;
}

const KINDS = [
  ["turn", "turn_usd"],
  ["judgment", "judgment_usd"],
  ["summary", "summary_usd"],
  ["other", "other_usd"],
] as const;

/** Bars under one another, without a rule between them. */
const THIN = "min-h-7 border-b-0 py-0.5";

/**
 * The period's spend by who started it, sessions and conversation calls
 * alike: a person or the agent itself, the two adding up to the period's
 * cost. Under the person part, each person's conversation calls when the
 * reader may see them; below, the conversation cost by kind. An API from
 * before the sessions' split answers in three parts: a person's calls, the
 * agent's, and task sessions.
 */
export function UsageInitiatorSplit({
  totals,
  people,
  sessionsLink,
  messages: override,
}: UsageInitiatorSplitProps): JSX.Element {
  const { messages, format, unknownPrice } = useOperationsMessages(
    "usageInitiatorSplit",
    override,
  );
  const kindsId = useId();
  const loading = totals === undefined;
  const conversation = totals?.conversation;
  const split = conversation?.by_requester;
  const sessions = totals?.session_by_requester;
  // Only an answer without the sessions' split is drawn in three parts; while
  // it is read the card already has the two, as today's API answers.
  const threeParts = !loading && sessions === undefined;
  const plus = (a: string | undefined, b: string | undefined) =>
    String(Number(a ?? 0) + Number(b ?? 0));
  const parts = threeParts
    ? ([
        ["person", messages.person, split?.person_usd ?? "0"],
        ["agent", messages.agent, split?.agent_usd ?? "0"],
        ["session", messages.session, totals?.cost_usd ?? "0"],
      ] as const)
    : ([
        [
          "person",
          messages.personStarted,
          plus(sessions?.person_usd, split?.person_usd),
        ],
        [
          "agent",
          messages.agentItself,
          plus(sessions?.agent_usd, split?.agent_usd),
        ],
      ] as const);
  const total = parts.reduce((sum, [, , usd]) => sum + Number(usd), 0);
  // Calls of unknown price alone: a $0.00 would read as free.
  const unknownCalls = totals?.unknown_price?.call_count ?? 0;
  const sessionUnpriced =
    Number(totals?.cost_usd ?? 0) === 0 && unknownCalls > 0;
  const partsUnpriced = !threeParts && total === 0 && unknownCalls > 0;
  const shares = people ?? [];
  const callsOf = (person: (typeof shares)[number]) =>
    person.unknown_price_call_count ?? 0;
  // The conversation calls of unknown price by the same two splits as their
  // cost; an API from before the counts has the people's alone.
  const unknownTalk = conversation?.unknown_price_calls;
  const talkCallsOf = (key: "person" | "agent") =>
    unknownTalk?.by_requester[key] ??
    (key === "person"
      ? shares.reduce((sum, person) => sum + callsOf(person), 0)
      : 0);
  // Their own calls of unknown price are on their rows; a person part of
  // nothing else has no amount either.
  const unpriced = (key: string, usd: string, calls: number) =>
    key === "session"
      ? sessionUnpriced
      : (partsUnpriced && (key === "person" || key === "agent")) ||
        (calls > 0 && Number(usd) === 0);
  // As the cost table: the known amount, then its calls of unknown price.
  // Split by requester, they could be either part's, so they stand below.
  const unknownLine =
    unknownCalls === 0
      ? null
      : (threeParts ? sessionUnpriced : partsUnpriced)
        ? unknownPrice.calls(format.count(unknownCalls))
        : `+ ${unknownPrice.calls(format.count(unknownCalls))}`;
  const talkTotal = Number(conversation?.cost_usd ?? 0);
  const row = (
    key: string,
    label: ReactNode,
    share: string,
    usd: string,
    nested = false,
    whole = total,
    calls = 0,
  ) => {
    const noAmount = unpriced(key, usd, calls);
    const own = unknownPrice.calls(format.count(calls));
    const beside =
      key === "session"
        ? { line: unknownLine, count: unknownCalls }
        : calls > 0 && !(key === "person" && shares.length > 0)
          ? { line: noAmount ? own : `+ ${own}`, count: calls }
          : null;
    return (
      <GridTableRow key={key} className={THIN}>
        <GridTableCell className={cn(nested && "ps-4 text-subtle-foreground")}>
          {typeof label === "string" ? (
            <span className="truncate max-md:whitespace-normal" title={label}>
              {label}
            </span>
          ) : (
            label
          )}
        </GridTableCell>
        <GridTableCell hideNarrow>
          <UsageMeter
            value={loading ? undefined : Number(usd)}
            max={whole || 1}
            label={messages.share(share)}
          />
        </GridTableCell>
        <GridTableCell lines className="items-end tabular-nums">
          <Value loading={loading}>
            {noAmount ? unknownPrice.noAmount : format.usd(usd)}
          </Value>
          {!loading && beside?.line ? (
            <Text
              as="span"
              variant="meta"
              title={beside.line}
              className="whitespace-normal"
            >
              {keepWithCount(beside.line, format.count(beside.count))}
            </Text>
          ) : null}
        </GridTableCell>
        <GridTableCell className="text-subtle-foreground tabular-nums">
          <Value loading={loading}>
            {noAmount
              ? "—"
              : `${whole ? Math.round((100 * Number(usd)) / whole) : 0}%`}
          </Value>
        </GridTableCell>
      </GridTableRow>
    );
  };
  // Fixed figure columns, so the bars of the two tables start and end alike.
  const table = {
    columns: "minmax(0,15rem) minmax(48px,1fr) 5.5rem 2.5rem",
    narrowAt: 480,
    narrowColumns: "minmax(0,1fr) 5.5rem 2.5rem",
    align: ["start", "start", "end", "end"],
  } as const;
  return (
    <UsageCard
      card="initiator"
      title={messages.title}
      description={threeParts ? messages.descriptionThree : undefined}
    >
      <GridTable aria-label={messages.title} {...table}>
        {parts.flatMap(([key, label, usd]) => [
          row(
            key,
            key === "session" && sessionsLink ? sessionsLink(label) : label,
            label,
            usd,
            false,
            total,
            key === "session" ? 0 : talkCallsOf(key),
          ),
          // Each person's figure is their conversation calls alone: under
          // a part that holds sessions too, a line says so.
          ...(key === "person" && !threeParts && shares.length > 0
            ? [
                <GridTableRow key="people" className={THIN}>
                  <GridTableCell className="col-span-full ps-4">
                    <Text
                      as="span"
                      variant="meta"
                      className="truncate"
                      title={messages.peopleCaption}
                    >
                      {messages.peopleCaption}
                    </Text>
                  </GridTableCell>
                </GridTableRow>,
              ]
            : []),
          ...(key === "person"
            ? shares.map((person) => {
                const name = person.label ?? messages.noPerson;
                return row(
                  `person:${person.user_id ?? ""}`,
                  name,
                  name,
                  person.cost_usd,
                  true,
                  total,
                  callsOf(person),
                );
              })
            : []),
        ])}
      </GridTable>
      {!threeParts && !loading && unknownLine ? (
        <Text as="p" variant="meta" className="px-4">
          {unknownLine}
        </Text>
      ) : null}
      {/* A conversation call may cost nothing: three empty bars say nothing. */}
      {talkTotal > 0 || (unknownTalk?.call_count ?? 0) > 0 ? (
        <>
          <Text as="p" variant="meta" id={kindsId} className="px-4">
            {messages.kinds}
          </Text>
          <GridTable aria-labelledby={kindsId} {...table}>
            {KINDS.filter(
              ([kind, field]) =>
                kind !== "other" ||
                Number(conversation?.by_class[field] ?? 0) > 0 ||
                (unknownTalk?.by_class.other ?? 0) > 0,
            ).map(([kind, field]) =>
              row(
                `kind:${kind}`,
                messages[kind],
                messages[kind],
                conversation?.by_class[field] ?? "0",
                false,
                talkTotal,
                unknownTalk?.by_class[kind] ?? 0,
              ),
            )}
          </GridTable>
        </>
      ) : null}
    </UsageCard>
  );
}

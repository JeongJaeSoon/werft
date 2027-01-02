import type {
  UsageBreakdownBy,
  UsageBreakdownResponse,
} from "@werft-ai/contracts";
import {
  Button,
  cn,
  ModelMark,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
  Text,
  Tooltip,
  TooltipContent,
  TooltipTrigger,
} from "@werft-ai/ui";
import type { JSX, ReactNode, Ref } from "react";
import { useWerft } from "../../provider.tsx";
import { COST_CARDS_MESSAGES } from "./cost-cards-messages.ts";
import {
  OPERATIONS_MESSAGES,
  type UsageCostTableMessages,
} from "./messages.ts";
import { Rows } from "./placeholders.tsx";
import { USAGE_BREAKDOWN_MESSAGES } from "./usage-breakdown-messages.ts";
import { UsageMeter } from "./usage-meter.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Row = UsageBreakdownResponse["rows"][number];

/** The conversation calls of unknown price; none from an API before the count. */
export const unknownTalkCalls = (
  part: Pick<UsageBreakdownResponse["totals"], "conversation">,
): number => part.conversation?.unknown_price_calls?.call_count ?? 0;

/** The rows past the first ten, summed into one row. */
export interface UsageCostTableRest {
  readonly count: number;
  readonly sessionCount: number;
  readonly tokenCount: number;
  /** The conversation part included. */
  readonly costUsd: number;
  readonly conversationUsd: number;
  /** The sessions' calls of unknown price, which `costUsd` leaves out. */
  readonly unknownCalls: number;
  /** The conversations' the same. */
  readonly unknownConversationCalls: number;
  /** The whole period's cost the rest's share is of. */
  readonly totalUsd: number;
}

export interface UsageCostTableProps {
  /** Names the table: "에이전트 나눠 보기". */
  readonly label: string;
  /** Heads the first column: "에이전트". */
  readonly head: string;
  /** What the rows are; a model's name is set in mono. */
  readonly by: UsageBreakdownBy;
  /** GET /v1/usage/breakdown `rows`, largest cost first; undefined while read. */
  readonly rows: readonly Row[] | undefined;
  /** The summed row after `rows`, with what opens every row in its place. */
  readonly rest?: UsageCostTableRest | undefined;
  readonly onShowAll?: (() => void) | undefined;
  /**
   * Counts the conversation calls in each row's cost, and shows in a column
   * how much of it they are. Without it the cost is the sessions' alone.
   */
  readonly conversation?: boolean | undefined;
  /** The table, which then takes focus from script. */
  readonly tableRef?: Ref<HTMLTableElement> | undefined;
  readonly messages?: Partial<UsageCostTableMessages> | undefined;
}

/** A cost whose parts a pointer, the keyboard or a tap opens. */
function Cost({
  parts,
  children,
}: {
  readonly parts: readonly string[];
  readonly children: string;
}): ReactNode {
  if (parts.length === 0) return children;
  return (
    <Tooltip>
      <TooltipTrigger asChild={true}>
        <span
          // biome-ignore lint/a11y/noNoninteractiveTabindex: keyboard users reach the parts only through focus
          tabIndex={0}
          className="rounded-sm focus-visible:outline-2 focus-visible:outline-focus-ring focus-visible:-outline-offset-2"
        >
          {children}
        </span>
      </TooltipTrigger>
      <TooltipContent>{parts.join(" · ")}</TooltipContent>
    </Tooltip>
  );
}

/**
 * A line for each name: sessions, tokens, how much of the cost was
 * conversations when asked, the cost, and its bar against the largest. On a
 * phone a row is its name over one line of the same figures.
 */
export function UsageCostTable({
  label,
  head,
  by,
  rows,
  rest,
  onShowAll,
  conversation = false,
  tableRef,
  messages: override,
}: UsageCostTableProps): JSX.Element {
  const { locale } = useWerft();
  const split = USAGE_BREAKDOWN_MESSAGES[locale];
  const { atLeast } = COST_CARDS_MESSAGES[locale].topSessions;
  const { costSplit } = OPERATIONS_MESSAGES[locale].usageKpis;
  const { messages, format, unknownPrice } = useOperationsMessages(
    "usageCostTable",
    override,
  );
  const unnamed = {
    agent: messages.noAgent,
    model: messages.noModel,
    user: split.noPerson,
    team: split.noTeam,
  }[by];
  const empty = {
    agent: messages.emptyAgent,
    model: messages.emptyModel,
    user: split.emptyPerson,
    team: split.emptyTeam,
  }[by];
  const talkOf = (row: Row) =>
    conversation ? Number(row.conversation?.cost_usd ?? 0) : 0;
  const spent = (row: Row) => Number(row.cost_usd ?? 0) + talkOf(row);
  const max = Math.max(0, ...(rows ?? []).map(spent));
  const line = (cost: ReactNode, sessions: number, tokens: number) => (
    <>
      {messages.cost} {cost} · {messages.sessions} {format.count(sessions)} ·{" "}
      {messages.tokens} {format.tokens(tokens)}
    </>
  );
  // A null, or a 0 with calls of unknown price, is no amount: 0 would read as
  // free.
  const known = (usd: number | null, unknownCalls: number) =>
    usd === null || (usd === 0 && unknownCalls > 0)
      ? unknownPrice.noAmount
      : format.usd(usd);
  const atLeastKnown = (usd: number | null, unknownCalls: number) =>
    usd !== null && usd > 0 && unknownCalls > 0
      ? atLeast(format.usd(usd))
      : known(usd, unknownCalls);
  const callsLine = (unknownCalls: number) =>
    unknownCalls > 0 ? [unknownPrice.calls(format.count(unknownCalls))] : [];
  const costOf = (
    sessions: number | null,
    talk: number,
    unknownCalls: number,
    unknownTalk: number,
  ) => (
    <Cost
      parts={[
        ...(conversation
          ? [costSplit(known(sessions, unknownCalls), known(talk, unknownTalk))]
          : []),
        ...callsLine(unknownCalls + unknownTalk),
      ]}
    >
      {atLeastKnown(
        sessions === null && talk === 0 ? null : (sessions ?? 0) + talk,
        unknownCalls + unknownTalk,
      )}
    </Cost>
  );
  const talkCost = (talk: number, unknownTalk: number) => (
    <Cost parts={callsLine(unknownTalk)}>
      {atLeastKnown(talk, unknownTalk)}
    </Cost>
  );
  const restCost = rest
    ? costOf(
        rest.costUsd - rest.conversationUsd,
        rest.conversationUsd,
        rest.unknownCalls,
        rest.unknownConversationCalls,
      )
    : null;
  const restShare = rest
    ? split.ofAll(format.percent(rest.costUsd, rest.totalUsd))
    : "";
  return (
    <TableContainer label={label}>
      <Table
        ref={tableRef}
        tabIndex={tableRef ? -1 : undefined}
        compact
        stackOnPhone
        aria-label={label}
        aria-busy={rows === undefined || undefined}
      >
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1}>
              {head}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {messages.sessions}
            </TableHead>
            <TableHead scope="col" variant="numeric">
              {messages.tokens}
            </TableHead>
            {conversation ? (
              <TableHead scope="col" variant="numeric">
                {messages.conversation}
              </TableHead>
            ) : null}
            <TableHead scope="col" variant="numeric">
              {messages.cost}
            </TableHead>
            <TableHead scope="col" ratio={2}>
              <span className="sr-only">{messages.share}</span>
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>
          <Rows items={rows} columns={conversation ? 6 : 5} empty={empty}>
            {(row) => {
              const name = row.agent_hidden
                ? messages.hiddenAgent
                : (row.label ?? unnamed);
              const unknownTalk = conversation ? unknownTalkCalls(row) : 0;
              const cost = costOf(
                row.cost_usd === null ? null : Number(row.cost_usd),
                talkOf(row),
                row.unknown_price?.call_count ?? 0,
                unknownTalk,
              );
              return (
                <TableRow key={row.key ?? (row.agent_hidden ? "hidden" : "")}>
                  <TableCell
                    summary={line(cost, row.session_count, row.token_count)}
                    className={cn(by === "model" && row.label && "font-mono")}
                  >
                    {by === "model" && row.key ? (
                      <span className="flex min-w-0 items-center gap-2">
                        <ModelMark model={row.key} />
                        <span className="min-w-0 truncate">{name}</span>
                      </span>
                    ) : (
                      name
                    )}
                  </TableCell>
                  <TableCell variant="numeric">
                    {format.count(row.session_count)}
                  </TableCell>
                  <TableCell variant="numeric">
                    {format.tokens(row.token_count)}
                  </TableCell>
                  {conversation ? (
                    <TableCell variant="numeric">
                      {talkCost(talkOf(row), unknownTalk)}
                    </TableCell>
                  ) : null}
                  <TableCell variant="numeric">{cost}</TableCell>
                  <TableCell>
                    <UsageMeter
                      value={spent(row)}
                      max={max || 1}
                      label={messages.costShare(name)}
                    />
                  </TableCell>
                </TableRow>
              );
            }}
          </Rows>
          {rest && rows ? (
            <TableRow data-rest="">
              <TableCell
                summary={
                  <>
                    {line(restCost, rest.sessionCount, rest.tokenCount)} ·{" "}
                    {restShare}
                  </>
                }
              >
                <span className="inline-flex items-baseline gap-2">
                  {split.rest(format.count(rest.count))}
                  {onShowAll ? (
                    <Button
                      variant="link"
                      size="sm"
                      className="h-auto min-h-6 px-0"
                      onClick={onShowAll}
                    >
                      {split.showAll}
                    </Button>
                  ) : null}
                </span>
              </TableCell>
              <TableCell variant="numeric">
                {format.count(rest.sessionCount)}
              </TableCell>
              <TableCell variant="numeric">
                {format.tokens(rest.tokenCount)}
              </TableCell>
              {conversation ? (
                <TableCell variant="numeric">
                  {talkCost(
                    rest.conversationUsd,
                    rest.unknownConversationCalls,
                  )}
                </TableCell>
              ) : null}
              <TableCell variant="numeric">{restCost}</TableCell>
              <TableCell>
                <Text as="span" variant="meta">
                  {restShare}
                </Text>
              </TableCell>
            </TableRow>
          ) : null}
        </TableBody>
      </Table>
    </TableContainer>
  );
}

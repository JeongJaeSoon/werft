import type {
  UsageBreakdownBy,
  UsageBreakdownResponse,
} from "@werft-ai/contracts";
import {
  Button,
  Card,
  cn,
  EmptyState,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Text,
} from "@werft-ai/ui";
import type { JSX, ReactElement, ReactNode } from "react";
import { useWerft } from "../../provider.tsx";
import { keepWithCount } from "./keep-with-count.tsx";
import type { UsageCostTableMessages } from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { USAGE_BREAKDOWN_MESSAGES } from "./usage-breakdown-messages.ts";
import { UsageMeter } from "./usage-meter.tsx";
import { useOperationsMessages } from "./use-messages.ts";

type Row = UsageBreakdownResponse["rows"][number];

// Below 460px a row is its name over one line of its cost and sessions, as
// on a phone: the other cells, the bar and the header go. The rows are
// subgrids of the table, so the template changes on the table.
const PHONE_TABLE = "[@container(width<460px)]:grid-cols-[minmax(0,1fr)]";
const PHONE_HIDE = "[@container(width<460px)]:hidden";
const PHONE_ONLY = "hidden [@container(width<460px)]:block";
// With the conversation column a half-width table at 1280px (about 474px)
// would wrap an agent's name, so that table drops tokens below 560px.
const NARROW_TABLE_TALK =
  "[@container(460px<=width<560px)]:grid-cols-[minmax(5rem,1fr)_48px_96px_minmax(104px,max-content)]";
const TALK_HIDE = "[@container(width<560px)]:hidden";

/** The rows past the first ten, summed into one row. */
export interface UsageCostTableRest {
  readonly count: number;
  readonly sessionCount: number;
  readonly tokenCount: number;
  readonly costUsd: number;
  readonly conversationUsd: number;
  /** The whole period's cost the rest's share is of. */
  readonly totalUsd: number;
}

export interface UsageCostTableProps {
  /** Names the table and heads its first column: "모델별", "에이전트". */
  readonly label: string;
  readonly head: string;
  /** What the rows are; a model's name is set in mono. */
  readonly by: UsageBreakdownBy;
  /** GET /v1/usage/breakdown `rows`, largest cost first; undefined while read. */
  readonly rows: readonly Row[] | undefined;
  /** The summed row after `rows`, with what opens every row in its place. */
  readonly rest?: UsageCostTableRest | undefined;
  readonly onShowAll?: (() => void) | undefined;
  /** The token column, hidden below 560px beside the conversation column. */
  readonly tokens?: boolean | undefined;
  /**
   * The conversation column of the rows that carry one: a key's
   * conversation calls beside its sessions' cost, split under it by class.
   */
  readonly conversation?: boolean | undefined;
  /**
   * Links a row's judgment line to the agent's M1 judgment records; without
   * it the line is plain text.
   */
  readonly judgmentLink?:
    | ((agentId: string, children: ReactNode) => ReactElement)
    | undefined;
  /** How many rows hold their place while the rows are read. */
  readonly placeholderRows?: number | undefined;
  /** False inside a card that frames it already. */
  readonly framed?: boolean | undefined;
  readonly messages?: Partial<UsageCostTableMessages> | undefined;
}

type Conversation = NonNullable<Row["conversation"]>;

// Judgment, turn and summary always; other only when a call had no class.
function classLines(
  conversation: Conversation,
  messages: UsageCostTableMessages,
): [string, string][] {
  const { by_class: split } = conversation;
  return [
    [messages.judgment, split.judgment_usd],
    [messages.turn, split.turn_usd],
    [messages.summary, split.summary_usd],
    ...(Number(split.other_usd) === 0
      ? []
      : [[messages.other, split.other_usd] as [string, string]]),
  ];
}

/**
 * The row's calls of unknown price under its cost, which holds none of them.
 * An API from before the field answers without it.
 */
function UnknownCalls({ row }: { readonly row: Row }) {
  const { format, unknownPrice } = useOperationsMessages(
    "usageCostTable",
    undefined,
  );
  const calls = row.unknown_price?.call_count ?? 0;
  if (calls === 0) return null;
  const text = unknownPrice.calls(format.count(calls));
  const line = row.cost_usd === null ? text : `+ ${text}`;
  return (
    // An end cell does not wrap; this line may, so a narrow column keeps it.
    <Text as="span" variant="meta" title={line} className="whitespace-normal">
      {keepWithCount(line, format.count(calls))}
    </Text>
  );
}

/**
 * A name over its share of the cost, then sessions, tokens, the
 * conversation calls when asked, and the sessions' cost.
 */
export function UsageCostTable({
  label,
  head,
  by,
  rows,
  rest,
  onShowAll,
  tokens = true,
  conversation = false,
  judgmentLink,
  placeholderRows = 3,
  framed = true,
  messages: override,
}: UsageCostTableProps): JSX.Element {
  const { locale } = useWerft();
  const split = USAGE_BREAKDOWN_MESSAGES[locale];
  const { messages, format, unknownPrice } = useOperationsMessages(
    "usageCostTable",
    override,
  );
  if (rows?.length === 0 && rest === undefined) {
    const title = {
      agent: messages.emptyAgent,
      model: messages.emptyModel,
      user: split.emptyPerson,
      team: split.emptyTeam,
    }[by];
    const empty = <EmptyState title={title} />;
    return framed ? empty : <div className="px-4">{empty}</div>;
  }
  const unnamed = {
    agent: messages.noAgent,
    model: messages.noModel,
    user: split.noPerson,
    team: split.noTeam,
  }[by];
  const loading = rows === undefined;
  const spent = (r: Row) =>
    Number(r.cost_usd ?? 0) +
    (conversation ? Number(r.conversation?.cost_usd ?? 0) : 0);
  const max = Math.max(0, ...(rows ?? []).map(spent));
  const columns = [
    "minmax(0,1fr)",
    tokens ? "56px" : "64px",
    ...(tokens ? ["80px"] : []),
    ...(conversation ? ["104px"] : []),
    // Grows for a cost line whose count and words stay together.
    "minmax(112px,max-content)",
  ];
  const tokenHide = conversation ? TALK_HIDE : PHONE_HIDE;
  const phoneLine = (...parts: string[]) => (
    <Text as="span" variant="meta" className={PHONE_ONLY}>
      {parts.join(" · ")}
    </Text>
  );
  const restShare = rest
    ? split.ofAll(
        format.percent(rest.costUsd + rest.conversationUsd, rest.totalUsd),
      )
    : "";
  const shown = rows ?? Array.from({ length: placeholderRows }, () => null);
  const table = (
    <GridTable
      aria-label={label}
      aria-busy={loading || undefined}
      className={cn(PHONE_TABLE, conversation && NARROW_TABLE_TALK)}
      columns={columns.join(" ")}
      align={columns.map((_, i) => (i === 0 ? "start" : "end"))}
    >
      <GridTableHeader className={PHONE_HIDE}>
        <GridTableColumnHeader>{head}</GridTableColumnHeader>
        <GridTableColumnHeader>{messages.sessions}</GridTableColumnHeader>
        {tokens ? (
          <GridTableColumnHeader className={tokenHide}>
            {messages.tokens}
          </GridTableColumnHeader>
        ) : null}
        {conversation ? (
          <GridTableColumnHeader>{messages.conversation}</GridTableColumnHeader>
        ) : null}
        <GridTableColumnHeader>{messages.cost}</GridTableColumnHeader>
      </GridTableHeader>
      {shown.map((row, i) => {
        const name = row === null ? "" : (row.label ?? unnamed);
        const cost =
          row === null
            ? ""
            : row.cost_usd === null
              ? unknownPrice.noAmount
              : format.usd(row.cost_usd);
        const talk =
          row?.conversation && row.conversation.call_count > 0
            ? row.conversation
            : undefined;
        const judgment = (text: string) =>
          judgmentLink && row?.key && by === "agent"
            ? judgmentLink(row.key, text)
            : text;
        return (
          <GridTableRow key={row ? (row.key ?? "") : i}>
            <GridTableCell lines className="gap-1">
              {/* The whole name, wrapped anywhere: the cell truncates only
                    the lines after it. */}
              <Text
                as="span"
                className={cn(
                  "max-w-full [overflow-wrap:anywhere]",
                  by === "model" && row?.label && "font-mono text-control",
                )}
              >
                <Value loading={loading} width="8rem">
                  {name}
                </Value>
              </Text>
              <div className={cn("w-full", PHONE_HIDE)}>
                <UsageMeter
                  value={row === null ? undefined : spent(row)}
                  max={max || 1}
                  label={messages.costShare(name)}
                />
              </div>
              {row
                ? phoneLine(
                    `${messages.cost} ${cost}`,
                    `${messages.sessions} ${format.count(row.session_count)}`,
                  )
                : null}
              {talk ? (
                <Text as="span" variant="meta" className={PHONE_ONLY}>
                  {messages.conversation} {format.usd(talk.cost_usd)} ·{" "}
                  {judgment(
                    `${messages.judgment} ${format.usd(talk.by_class.judgment_usd)}`,
                  )}
                </Text>
              ) : null}
            </GridTableCell>
            <GridTableCell className={cn("tabular-nums", PHONE_HIDE)}>
              <Value loading={loading} width="1.5rem">
                {row ? format.count(row.session_count) : null}
              </Value>
            </GridTableCell>
            {tokens ? (
              <GridTableCell className={cn("tabular-nums", tokenHide)}>
                <Value loading={loading}>
                  {row ? format.tokens(row.token_count) : null}
                </Value>
              </GridTableCell>
            ) : null}
            {conversation ? (
              <GridTableCell
                lines
                className={cn("items-end tabular-nums", PHONE_HIDE)}
              >
                <Value loading={loading}>
                  {row ? format.usd(row.conversation?.cost_usd ?? 0) : null}
                </Value>
                {talk
                  ? classLines(talk, messages).map(([label, usd]) => {
                      const text = `${label} ${format.usd(usd)}`;
                      return (
                        <Text key={label} as="span" variant="meta" title={text}>
                          {label === messages.judgment ? judgment(text) : text}
                        </Text>
                      );
                    })
                  : null}
                {talk
                  ? (
                      [
                        [messages.person, talk.by_requester.person_usd],
                        [messages.agent, talk.by_requester.agent_usd],
                      ] as const
                    ).map(([label, usd]) => (
                      <Text
                        key={label}
                        as="span"
                        variant="meta"
                        title={`${label} ${format.usd(usd)}`}
                      >
                        {label} {format.usd(usd)}
                      </Text>
                    ))
                  : null}
              </GridTableCell>
            ) : null}
            <GridTableCell
              lines
              className={cn("items-end tabular-nums", PHONE_HIDE)}
            >
              <Value loading={loading}>{row ? cost : null}</Value>
              {row ? <UnknownCalls row={row} /> : null}
            </GridTableCell>
          </GridTableRow>
        );
      })}
      {rest && rows ? (
        <GridTableRow data-rest="">
          <GridTableCell lines className="gap-1">
            <span className="flex min-w-0 flex-wrap items-baseline gap-x-2">
              <Text as="span">{split.rest(format.count(rest.count))}</Text>
              {onShowAll ? (
                <Button
                  variant="link"
                  size="sm"
                  className="h-auto px-0"
                  onClick={onShowAll}
                >
                  {split.showAll}
                </Button>
              ) : null}
            </span>
            <Text as="span" variant="meta" className={PHONE_HIDE}>
              {restShare}
            </Text>
            {phoneLine(
              `${messages.cost} ${format.usd(rest.costUsd)}`,
              restShare,
            )}
          </GridTableCell>
          <GridTableCell className={cn("tabular-nums", PHONE_HIDE)}>
            {format.count(rest.sessionCount)}
          </GridTableCell>
          {tokens ? (
            <GridTableCell className={cn("tabular-nums", tokenHide)}>
              {format.tokens(rest.tokenCount)}
            </GridTableCell>
          ) : null}
          {conversation ? (
            <GridTableCell className={cn("tabular-nums", PHONE_HIDE)}>
              {format.usd(rest.conversationUsd)}
            </GridTableCell>
          ) : null}
          <GridTableCell className={cn("tabular-nums", PHONE_HIDE)}>
            {format.usd(rest.costUsd)}
          </GridTableCell>
        </GridTableRow>
      ) : null}
    </GridTable>
  );
  return framed ? <Card flush>{table}</Card> : table;
}

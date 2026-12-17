import type { UsageBreakdownResponse } from "@werft-ai/contracts";
import { SearchInput, Text } from "@werft-ai/ui";
import {
  type JSX,
  type ReactElement,
  type ReactNode,
  useEffect,
  useRef,
  useState,
} from "react";
import { useWerft } from "../../provider.tsx";
import { USAGE_BREAKDOWN_MESSAGES } from "./usage-breakdown-messages.ts";
import { UsageCard } from "./usage-card.tsx";
import {
  UsageCostTable,
  type UsageCostTableRest,
} from "./usage-cost-table.tsx";
import type { UsageSplit } from "./usage-filters.tsx";

/** Rows shown before the others fold into one. */
export const USAGE_BREAKDOWN_TOP = 10;
/** The rows to read: one past the top, so eleven still show whole. */
export const USAGE_BREAKDOWN_LIMIT = USAGE_BREAKDOWN_TOP + 1;
export const USAGE_BREAKDOWN_FIND_MS = 300;

type Row = UsageBreakdownResponse["rows"][number];

/**
 * The rows to show: every row up to eleven, else the first ten and the
 * others summed, the answer's own rest among them. `open` shows every row
 * the answer has.
 */
export function foldBreakdown(
  answer: UsageBreakdownResponse,
  conversation: boolean,
  open: boolean,
): { readonly rows: readonly Row[]; readonly rest?: UsageCostTableRest } {
  const total = answer.rows.length + (answer.rest?.row_count ?? 0);
  if (open || total <= USAGE_BREAKDOWN_LIMIT) return { rows: answer.rows };
  const folded = [
    ...answer.rows.slice(USAGE_BREAKDOWN_TOP),
    ...(answer.rest ? [answer.rest] : []),
  ];
  const sum = (pick: (part: (typeof folded)[number]) => number) =>
    folded.reduce((all, part) => all + pick(part), 0);
  const talk = (part: {
    readonly conversation?: { readonly cost_usd: string } | undefined;
  }) => (conversation ? Number(part.conversation?.cost_usd ?? 0) : 0);
  return {
    rows: answer.rows.slice(0, USAGE_BREAKDOWN_TOP),
    rest: {
      count: total - USAGE_BREAKDOWN_TOP,
      sessionCount: sum((part) => part.session_count),
      tokenCount: sum((part) => part.token_count),
      costUsd: sum((part) => Number(part.cost_usd ?? 0)),
      conversationUsd: sum(talk),
      totalUsd: Number(answer.totals.cost_usd) + talk(answer.totals),
    },
  };
}

export interface UsageBreakdownProps {
  readonly by: UsageSplit;
  /**
   * GET /v1/usage/breakdown with `limit` USAGE_BREAKDOWN_LIMIT, without it
   * once every row is asked for, or with `q`; undefined while read.
   */
  readonly answer: UsageBreakdownResponse | undefined;
  /** In place of the table when the read failed. */
  readonly error?: ReactNode | undefined;
  /** The name searched for, as last reported by `onFind`. */
  readonly find: string | undefined;
  readonly onFind: (q: string | undefined) => void;
  /** Every row was asked for: nothing folds. */
  readonly all: boolean;
  readonly onShowAll: () => void;
  readonly judgmentLink?:
    | ((agentId: string, children: ReactNode) => ReactElement)
    | undefined;
}

/**
 * The period's cost by the page's split, largest first: past eleven rows the
 * first ten, the rest summed in a row that opens them all, and a name search
 * that reaches the folded ones too.
 */
export function UsageBreakdown({
  by,
  answer,
  error,
  find,
  onFind,
  all,
  onShowAll,
  judgmentLink,
}: UsageBreakdownProps): JSX.Element {
  const { locale } = useWerft();
  const messages = USAGE_BREAKDOWN_MESSAGES[locale];
  const [text, setText] = useState(find ?? "");
  const report = useRef(onFind);
  report.current = onFind;
  const typed = useRef(false);
  useEffect(() => {
    if (!typed.current) return;
    const timer = setTimeout(
      () => report.current(text.trim() || undefined),
      USAGE_BREAKDOWN_FIND_MS,
    );
    return () => clearTimeout(timer);
  }, [text]);
  const conversation = by !== "model";
  const shown = answer
    ? foldBreakdown(answer, conversation, all || find !== undefined)
    : undefined;
  const findable =
    text !== "" ||
    find !== undefined ||
    (answer !== undefined &&
      answer.rows.length + (answer.rest?.row_count ?? 0) >
        USAGE_BREAKDOWN_LIMIT);
  const title = messages.title(by);
  return (
    <UsageCard card="split" title={title}>
      {findable ? (
        <div className="px-4">
          <SearchInput
            aria-label={messages.find}
            type="search"
            placeholder={messages.find}
            value={text}
            onChange={(event) => {
              typed.current = true;
              setText(event.currentTarget.value);
            }}
            wrapperClassName="max-w-none sm:w-60"
          />
        </div>
      ) : null}
      {error ? (
        <div className="px-4">{error}</div>
      ) : find !== undefined && shown?.rows.length === 0 ? (
        <Text as="p" variant="meta" className="m-0 px-4">
          {messages.noMatch}
        </Text>
      ) : (
        <UsageCostTable
          label={title}
          head={messages.head[by]}
          by={by}
          rows={shown?.rows}
          rest={shown?.rest}
          onShowAll={onShowAll}
          conversation={conversation}
          framed={false}
          judgmentLink={judgmentLink}
        />
      )}
    </UsageCard>
  );
}

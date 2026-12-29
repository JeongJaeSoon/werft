import type { UsageOutcomesResponse } from "@werft-ai/contracts";
import {
  EmptyState,
  GridTable,
  GridTableCell,
  GridTableColumnHeader,
  GridTableHeader,
  GridTableRow,
  Text,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import {
  costWithUnknownPrice,
  type UsageOutcomesMessages,
} from "./messages.ts";
import { Value } from "./placeholders.tsx";
import { HEAD_SLOT, ROW_SLOT, TABLE_SLOT, UsageCard } from "./usage-card.tsx";
import { useOperationsMessages } from "./use-messages.ts";

/** What counts as an outcome; each kind is one row, in this order. */
export const USAGE_OUTCOME_KINDS = ["merged_pr"] as const;
export type UsageOutcomeKind = (typeof USAGE_OUTCOME_KINDS)[number];

type FileChanges = NonNullable<UsageOutcomesResponse["merged_pr_file_changes"]>;

const FIGURES: Readonly<
  Record<
    UsageOutcomeKind,
    (data: UsageOutcomesResponse) => {
      readonly count: number;
      readonly costEachUsd: string | null;
      /** Null for a kind without files, or from an api that sends none. */
      readonly fileChanges: FileChanges | null;
    }
  >
> = {
  merged_pr: (data) => ({
    count: data.merged_pr_count,
    // With no counted session the figure is all preview spend over preview
    // pull requests: there is nothing the session count it is shown beside
    // could stand for.
    costEachUsd: data.session_count === 0 ? null : data.cost_per_merged_pr_usd,
    fileChanges: data.merged_pr_file_changes ?? null,
  }),
};

function fileChangesText(
  messages: UsageOutcomesMessages,
  format: (n: number) => string,
  count: number,
  changes: FileChanges,
): string {
  if (changes.recorded_pr_count === 0) return messages.fileChangesNone;
  const unrecorded = count - changes.recorded_pr_count;
  return messages.fileChanges(
    format(changes.added),
    format(changes.modified),
    format(changes.removed),
    unrecorded > 0 ? format(unrecorded) : null,
  );
}

export interface UsageOutcomesProps {
  /** GET /v1/usage/outcomes; undefined while read. */
  readonly data: UsageOutcomesResponse | undefined;
  /** Shown under the heading in place of the figures. */
  readonly error?: ReactNode;
  readonly messages?: Partial<UsageOutcomesMessages> | undefined;
}

/**
 * The period's task-session cost per outcome, as the API divides it: every
 * session's cost and its opening turn's over the outcomes those sessions
 * reached.
 */
export function UsageOutcomes({
  data,
  error,
  messages: override,
}: UsageOutcomesProps): JSX.Element | null {
  const { messages, ...words } = useOperationsMessages(
    "usageOutcomes",
    override,
  );
  const { format } = words;
  // A team that uses no repository never opens one; an older server says nothing.
  if (!error && data?.pull_requests_ever === false) return null;
  const loading = data === undefined;
  const unpriced = data?.unknown_price?.call_count ?? 0;
  const talkUnpriced = data?.conversation_unknown_price_call_count ?? 0;
  const rows = USAGE_OUTCOME_KINDS.map((kind) => ({
    kind,
    ...(data
      ? FIGURES[kind](data)
      : { count: 0, costEachUsd: null, fileChanges: null }),
  }));
  const none = !loading && rows.every((row) => row.count === 0);
  return (
    <UsageCard
      card="outcomes"
      title={messages.title}
      description={messages.description}
    >
      {error ? (
        <div className="px-4">{error}</div>
      ) : none ? (
        <div className="px-4">
          <EmptyState title={messages.empty} />
        </div>
      ) : (
        <div className="flex min-w-0 flex-col gap-2">
          <GridTable
            aria-label={messages.title}
            aria-busy={loading || undefined}
            columns="minmax(0,1fr) max-content max-content"
            align={["start", "end", "end"]}
            {...TABLE_SLOT}
          >
            <GridTableHeader>
              <GridTableColumnHeader {...HEAD_SLOT}>
                {messages.outcome}
              </GridTableColumnHeader>
              <GridTableColumnHeader {...HEAD_SLOT}>
                {messages.count}
              </GridTableColumnHeader>
              <GridTableColumnHeader {...HEAD_SLOT}>
                {messages.costEach}
              </GridTableColumnHeader>
            </GridTableHeader>
            {rows.map((row) => (
              <GridTableRow key={row.kind} {...ROW_SLOT}>
                <GridTableCell>
                  <span className="flex min-w-0 flex-col">
                    {messages.kind[row.kind]}
                    {row.fileChanges === null || row.count === 0 ? null : (
                      <Text
                        as="span"
                        className="text-caption text-subtle-foreground"
                      >
                        {fileChangesText(
                          messages,
                          format.count,
                          row.count,
                          row.fileChanges,
                        )}
                      </Text>
                    )}
                  </span>
                </GridTableCell>
                <GridTableCell className="tabular-nums">
                  <Value loading={loading} width="2rem">
                    {format.count(row.count)}
                  </Value>
                </GridTableCell>
                <GridTableCell className="tabular-nums">
                  <Value loading={loading}>
                    {row.costEachUsd === null
                      ? "—"
                      : costWithUnknownPrice(
                          words,
                          row.costEachUsd,
                          unpriced + talkUnpriced,
                        )}
                  </Value>
                </GridTableCell>
              </GridTableRow>
            ))}
          </GridTable>
          {data ? (
            <Text as="p" className="px-4 text-caption text-subtle-foreground">
              {messages.basis(
                format.count(data.session_count),
                costWithUnknownPrice(words, data.cost_usd, unpriced),
                // An older server may send no amount: "—", not $0.00.
                talkUnpriced === 0
                  ? format.usd(data.conversation_cost_usd)
                  : costWithUnknownPrice(
                      words,
                      data.conversation_cost_usd,
                      talkUnpriced,
                    ),
              )}
              {data.cost_complete && data.conversation_cost_complete
                ? null
                : ` ${messages.incomplete}`}
            </Text>
          ) : null}
        </div>
      )}
    </UsageCard>
  );
}

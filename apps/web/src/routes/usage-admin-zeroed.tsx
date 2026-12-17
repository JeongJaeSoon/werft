import { keepPreviousData, useQuery } from "@tanstack/react-query";
import type { UsageSummaryScope } from "@werft-ai/contracts";
import type { UsageNarrow } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import { OPERATIONS_MESSAGES, UsageCard } from "@werft-ai/react/components";
import {
  Code,
  Table,
  TableBody,
  TableCell,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@werft-ai/ui";
import { LoadFailure } from "../components/load-failure.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { usageSummaryQuery } from "./usage.tsx";

/**
 * The period's session calls on models an admin set to cost nothing, by the
 * model asked for, and their total: GET /v1/usage/summary `admin_zeroed` as
 * it is, so conversation calls (a Slack mention or DM) are not in it.
 * Nothing shows when there were none, or the API predates the field.
 */
export function UsageAdminZeroed({
  scope,
  since,
  until,
  narrow,
}: {
  readonly scope: UsageSummaryScope;
  readonly since: string;
  readonly until: string;
  readonly narrow: UsageNarrow;
}) {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  // The previous period's figures stay until the new one's answer.
  const summary = useQuery({
    ...usageSummaryQuery(client, scope, since, {
      until,
      ...(narrow.agent_id === undefined ? {} : { agentId: narrow.agent_id }),
      ...(narrow.team_id === undefined ? {} : { teamId: narrow.team_id }),
    }),
    placeholderData: keepPreviousData,
  });
  const { format } = OPERATIONS_MESSAGES[locale];
  const title = t("usage.adminZeroed.title");
  if (summary.isError)
    return (
      <UsageCard card="adminZeroed" title={title}>
        <div className="px-4">
          <LoadFailure
            error={summary.error}
            onRetry={() => void summary.refetch()}
          />
        </div>
      </UsageCard>
    );
  const zeroed = summary.data?.admin_zeroed;
  if (zeroed === undefined || zeroed.call_count === 0) return null;
  return (
    <UsageCard
      card="adminZeroed"
      title={title}
      description={t("usage.adminZeroed.note")}
    >
      <TableContainer label={title} className="rounded-none border-0">
        <Table>
          <TableHeader>
            <TableRow>
              <TableHead scope="col">{t("usage.adminZeroed.model")}</TableHead>
              <TableHead scope="col" variant="numeric">
                {t("usage.adminZeroed.calls")}
              </TableHead>
              <TableHead scope="col" variant="numeric">
                {t("usage.adminZeroed.tokens")}
              </TableHead>
            </TableRow>
          </TableHeader>
          <TableBody>
            {zeroed.models.map((row) => (
              <TableRow key={row.model}>
                <TableCell>
                  <Code className="wrap-anywhere">{row.model}</Code>
                </TableCell>
                <TableCell variant="numeric">
                  {format.count(row.call_count)}
                </TableCell>
                <TableCell variant="numeric">
                  {format.tokens(row.token_count)}
                </TableCell>
              </TableRow>
            ))}
            <TableRow>
              <TableHead scope="row">{t("usage.adminZeroed.total")}</TableHead>
              <TableCell variant="numeric">
                {format.count(zeroed.call_count)}
              </TableCell>
              <TableCell variant="numeric">
                {format.tokens(zeroed.token_count)}
              </TableCell>
            </TableRow>
          </TableBody>
        </Table>
      </TableContainer>
    </UsageCard>
  );
}

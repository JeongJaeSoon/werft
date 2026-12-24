import {
  Table,
  TableBody,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@werft-ai/ui";
import type { JSX, ReactNode } from "react";

import { useI18n } from "../i18n/i18n.tsx";

/**
 * A cell's email or team names. A long one asks for no more than 15rem when
 * the columns are fitted, so it is cut before the names are.
 */
export const LONG_CELL = "block truncate group-data-[measuring]/table:max-w-60";

/** Between the parts of a stacked row's line. */
export function SummaryDot(): JSX.Element {
  return (
    <span aria-hidden="true" className="mx-1.5">
      ·
    </span>
  );
}

/**
 * Every table in the members area. By default it holds the members table's
 * columns (name, status, email, teams, last visit, ⋯ menu); another table
 * passes its own `headers`. The rows are the caller's: TableRow children whose cells follow
 * the header's order. On a phone a row is its first cell, the line under it
 * (that cell's `summary`) and the `keepOnPhone` cells.
 */
export function MemberTableFrame({
  label,
  headers,
  framed = false,
  children,
}: {
  readonly label: string;
  /** A table inside a detail page's section has a border; a list page's has none. */
  readonly framed?: boolean;
  /** TableHead cells, in the columns' order. */
  readonly headers?: ReactNode;
  readonly children: ReactNode;
}): JSX.Element {
  const { t } = useI18n();
  return (
    <TableContainer label={label} framed={framed}>
      <Table stackOnPhone={true} aria-label={label}>
        <TableHeader>
          <TableRow>
            {headers ?? (
              <>
                <TableHead scope="col">{t("members.column.name")}</TableHead>
                <TableHead scope="col">{t("members.column.status")}</TableHead>
                <TableHead scope="col">{t("members.column.email")}</TableHead>
                <TableHead scope="col">{t("members.column.teams")}</TableHead>
                <TableHead scope="col">
                  {t("members.column.lastSeen")}
                </TableHead>
                <TableHead scope="col" variant="actions">
                  <span className="sr-only">{t("members.column.actions")}</span>
                </TableHead>
              </>
            )}
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </TableContainer>
  );
}

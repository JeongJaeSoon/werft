import {
  Table,
  TableBody,
  TableContainer,
  TableHead,
  TableHeader,
  TableRow,
} from "@werft-ai/ui";
import type { ReactNode } from "react";

import { useI18n } from "../i18n/i18n.tsx";

/** The frame and column heads of a followed repository's skills. */
export function RepositorySkillsTable({
  label,
  children,
}: {
  readonly label: string;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    <TableContainer label={label} framed>
      <Table aria-label={label} stackOnPhone>
        <TableHeader>
          <TableRow>
            <TableHead scope="col" ratio={1.2}>
              {t("skills.repos.skills.column.skill")}
            </TableHead>
            <TableHead scope="col" ratio={0.8}>
              {t("skills.repos.skills.column.content")}
            </TableHead>
            <TableHead scope="col" ratio={1.3}>
              {t("skills.repos.skills.column.status")}
            </TableHead>
            <TableHead scope="col" ratio={0} variant="switch">
              {t("skills.repos.skills.column.use")}
            </TableHead>
          </TableRow>
        </TableHeader>
        <TableBody>{children}</TableBody>
      </Table>
    </TableContainer>
  );
}

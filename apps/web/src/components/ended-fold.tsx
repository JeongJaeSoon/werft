import { FoldingRowGroup } from "@werft-ai/ui";
import type { ReactNode } from "react";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * "끝난 것 3", closed at first, under a list of what is still open. Its
 * children mount, and so read, only once it is opened.
 */
export function EndedFold({
  count,
  children,
}: {
  readonly count: number;
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  return (
    // The stack it stands in leaves 16 over it.
    <FoldingRowGroup
      as="h3"
      label={t("waits.ended")}
      count={count}
      folded
      className="not-first:mt-0"
    >
      {children}
    </FoldingRowGroup>
  );
}

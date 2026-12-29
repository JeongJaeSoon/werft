import type { SkillRepositoryPendingVersionView } from "@werft-ai/contracts";
import { Text } from "@werft-ai/ui";
import { useI18n } from "../i18n/i18n.tsx";
import { noticeFindingText } from "./skill-repositories-data.ts";

/** What the automatic check found in what changed, as the manager reads it. */
export function ApprovalFindings({
  pending,
}: {
  readonly pending: SkillRepositoryPendingVersionView;
}) {
  const { t } = useI18n();
  const findings = [...pending.notices, ...pending.warnings];
  if (findings.length === 0)
    return (
      <Text as="span" variant="meta">
        {t("skills.repos.approval.noFindings")}
      </Text>
    );
  return (
    <ul className="m-0 flex list-none flex-col gap-[var(--werft-row-line-gap)] p-0">
      {findings.map((finding, index) => (
        <li key={`${finding.rule}-${index}`}>
          <Text as="span" variant="meta" className="wrap-anywhere">
            {noticeFindingText(t, finding)}
          </Text>
        </li>
      ))}
    </ul>
  );
}

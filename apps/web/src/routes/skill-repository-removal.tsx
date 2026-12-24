import { useQuery } from "@tanstack/react-query";
import { useWerft } from "@werft-ai/react";
import type { ReactNode } from "react";
import { losingText } from "../components/using-agents.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import type { SkillRepositoryId } from "./skill-repositories-data.ts";
import { agentsOfRepository, skillsQuery } from "./skills-data.ts";

/** What removing a skill repository takes away, in its confirmation. */
export function RemovalConsequence({
  repositoryId,
  enabled,
  children,
}: {
  readonly repositoryId: SkillRepositoryId;
  readonly enabled: number;
  /** How many agents and sessions use it. */
  readonly children: ReactNode;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const library = useQuery(skillsQuery(client));
  // A failed read may name agents that no longer use it.
  const losing =
    library.data && !library.isError
      ? agentsOfRepository(library.data.items, repositoryId)
      : undefined;
  return (
    <>
      {t("skills.repos.remove.consequence", { count: enabled })}
      <span className="mt-2 block">{children}</span>
      {losing ? (
        <span className="mt-2 block wrap-anywhere">
          {losingText(t, losing)}
        </span>
      ) : null}
    </>
  );
}

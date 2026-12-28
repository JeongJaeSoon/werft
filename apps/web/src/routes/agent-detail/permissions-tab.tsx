import type { AgentDetail } from "@werft-ai/contracts";
import { Fold, RowList, SettingsSection, Text } from "@werft-ai/ui";
import { AgentAdmins } from "../../components/agent-admins.tsx";
import { ManagingTeamRow } from "../../components/managing-team.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { useToast } from "../../components/toast.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import type { AgentTab } from "./navigation.ts";
import {
  type Place,
  type Placed,
  PlacedOutcome,
  TabSection,
} from "./placement.tsx";
import { TeamReview } from "./team-review.tsx";
import { UsableByRows, useAgentUsage } from "./usable-by.tsx";

/**
 * Whose the agent is, who may use it and who manages it. A done change is
 * said in one toast the sections share; the page keeps a refusal. Its own
 * component, so the toast timer does not redraw the whole detail.
 */
export function PermissionsTab({
  detail,
  manages,
  placed,
  onOpenTab,
  outcomeAt,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly placed: Placed | null;
  readonly onOpenTab: (tab: AgentTab) => void;
  readonly outcomeAt: (at: Place) => (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { notify, toast } = useToast(t("common.dismiss"));
  const { agent } = detail;
  const usage = useAgentUsage(agent.id, manages);
  const title = t(usage ? "managingTeam.andUsers" : "managingTeam.title");
  return (
    <>
      <TabSection anchor="acc-people">
        {manages ? (
          <TeamReview agentId={agent.id} onOpenTab={onOpenTab} />
        ) : null}
        <SettingsSection title={title}>
          <RowList variant="joined" aria-label={title}>
            <ManagingTeamRow agent={agent} manages={manages} notify={notify} />
            {usage ? (
              <UsableByRows agentId={agent.id} read={usage} notify={notify} />
            ) : null}
          </RowList>
          {manages ? (
            <div>
              <Text variant="meta">{t("managingTeam.audience")}</Text>
              <Fold label={t("managingTeam.audience.fold")}>
                {t("managingTeam.audience.more")}
              </Fold>
            </div>
          ) : null}
        </SettingsSection>
      </TabSection>
      <TabSection anchor="acc-admins">
        <AgentAdmins
          agentId={agent.id}
          notify={notify}
          onOutcome={outcomeAt("admins")}
        />
        <PlacedOutcome placed={placed} at="admins" />
        {toast}
      </TabSection>
    </>
  );
}

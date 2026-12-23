import type { AgentDetail } from "@werft-ai/contracts";
import { AgentAdmins } from "../../components/agent-admins.tsx";
import { ManagingTeam } from "../../components/managing-team.tsx";
import type { Outcome } from "../../components/outcome.tsx";
import { useToast } from "../../components/toast.tsx";
import { useI18n } from "../../i18n/i18n.tsx";
import { AgentEgress } from "./egress.tsx";
import {
  type Place,
  type Placed,
  PlacedOutcome,
  TabSection,
} from "./placement.tsx";
import { UsableBy } from "./usable-by.tsx";
import { AgentWebSearch } from "./web-search.tsx";

/**
 * Its people say a done change in one toast shared by both sections, and
 * keep the page for a refusal. Its own component, so the toast timer does
 * not redraw the whole detail.
 */
export function PermissionsTab({
  detail,
  manages,
  placed,
  outcomeAt,
}: {
  readonly detail: AgentDetail;
  readonly manages: boolean;
  readonly placed: Placed | null;
  readonly outcomeAt: (at: Place) => (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { notify, toast } = useToast(t("common.dismiss"));
  const { agent } = detail;
  return (
    <>
      <TabSection anchor="acc-people">
        <ManagingTeam
          agent={agent}
          manages={manages}
          notify={notify}
          onOutcome={outcomeAt("admins")}
        />
        <UsableBy agentId={agent.id} manages={manages} notify={notify} />
        <AgentAdmins
          agentId={agent.id}
          managingTeamId={agent.managing_team_id}
          notify={notify}
          onOutcome={outcomeAt("admins")}
        />
        <PlacedOutcome placed={placed} at="admins" />
        {toast}
      </TabSection>
      <AgentEgress agentId={agent.id} />
      <AgentWebSearch agentId={agent.id} />
    </>
  );
}

import { useQuery } from "@tanstack/react-query";
import { Link as RouterLink } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import {
  Alert,
  AlertDescription,
  RowAction,
  SettingsSection,
  Text,
  Link as TextLink,
} from "@werft-ai/ui";
import { useRef, useState } from "react";
import { myTeamsQuery, teamQuery, teamsQuery } from "../api/queries.ts";
import { useHasPermission } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { ChangeManagingTeam } from "./change-managing-team.tsx";
import { LoadFailure } from "./load-failure.tsx";
import type { Notify } from "./toast.tsx";

export interface TeamChoice {
  readonly id: string;
  readonly name: string;
}

export function useTeamChoices() {
  const { client } = useWerft();
  const everywhere = useHasPermission("team.manage");
  const all = useQuery({ ...teamsQuery(client), enabled: everywhere });
  const mine = useQuery({ ...myTeamsQuery(client), enabled: !everywhere });
  const read = everywhere ? all : mine;
  return {
    everywhere,
    choices: read.data?.items.map(
      (team): TeamChoice => ({ id: team.id, name: team.name }),
    ),
    error: read.error,
    refetch: () => void read.refetch(),
  };
}

export function ManagingTeam({
  agent,
  manages,
  notify,
}: {
  readonly agent: Agent;
  readonly manages: boolean;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  return (
    <SettingsSection
      title={t("managingTeam.title")}
      description={t("managingTeam.intro")}
    >
      <div className="flex flex-wrap items-center gap-x-3 gap-y-2">
        <TextLink asChild className="[overflow-wrap:anywhere]">
          <RouterLink
            to="/members/teams/$teamId"
            params={{ teamId: agent.managing_team_id }}
          >
            {agent.managing_team_name}
          </RouterLink>
        </TextLink>
        {manages ? <ChangeTeam agent={agent} notify={notify} /> : null}
      </div>
      <NoActiveMemberNotice teamId={agent.managing_team_id} />
      {manages ? (
        <Text variant="meta">{t("managingTeam.audience")}</Text>
      ) : null}
    </SettingsSection>
  );
}

function NoActiveMemberNotice({ teamId }: { readonly teamId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const everywhere = useHasPermission("team.manage");
  const mine = useQuery({ ...myTeamsQuery(client), enabled: !everywhere });
  const readable =
    everywhere ||
    (mine.data?.items.some((team) => team.id === teamId) ?? false);
  const team = useQuery({ ...teamQuery(client, teamId), enabled: readable });
  if (!team.data || team.data.members.some((m) => m.disabled_at === null))
    return null;
  return (
    <Alert variant="amber">
      <AlertDescription>{t("managingTeam.noActiveMember")}</AlertDescription>
    </Alert>
  );
}

/** Opens the dialog that says what the change does before it is made. */
function ChangeTeam({
  agent,
  notify,
}: {
  readonly agent: Agent;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { choices, error, refetch } = useTeamChoices();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const others = choices?.filter((team) => team.id !== agent.managing_team_id);

  if (error) return <LoadFailure error={error} onRetry={refetch} />;
  if (others === undefined) return null;
  if (others.length === 0)
    return <Text variant="meta">{t("managingTeam.noChoices")}</Text>;
  return (
    <>
      <RowAction ref={button} onClick={() => setOpen(true)}>
        {t("managingTeam.change")}
      </RowAction>
      <ChangeManagingTeam
        agent={agent}
        choices={others}
        open={open}
        opener={button}
        onClose={() => setOpen(false)}
        notify={notify}
      />
    </>
  );
}

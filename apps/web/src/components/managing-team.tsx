import { useQuery } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import type { Agent } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { RowAction, SettingRow } from "@werft-ai/ui";
import { useRef, useState } from "react";
import { myTeamsQuery, teamsQuery } from "../api/queries.ts";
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

export function ManagingTeamRow({
  agent,
  manages,
  notify,
}: {
  readonly agent: Agent;
  readonly manages: boolean;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { choices, error, refetch } = useTeamChoices();
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const others = manages
    ? choices?.filter((team) => team.id !== agent.managing_team_id)
    : undefined;
  return (
    <>
      <SettingRow
        title={t("managingTeam.title")}
        description={t("managingTeam.intro")}
        meta={others?.length === 0 ? t("managingTeam.noChoices") : undefined}
        status={agent.managing_team_name}
        result={
          manages && error ? (
            <LoadFailure error={error} onRetry={refetch} />
          ) : undefined
        }
        actions={
          <>
            <RowAction asChild once={false}>
              <Link
                to="/teams/$teamId"
                params={{ teamId: agent.managing_team_id }}
              >
                {t("managingTeam.open")}
              </Link>
            </RowAction>
            {others?.length ? (
              <RowAction ref={button} onClick={() => setOpen(true)}>
                {t("managingTeam.change")}
              </RowAction>
            ) : null}
          </>
        }
      />
      {/* It says what the change does before it is made. */}
      {others ? (
        <ChangeManagingTeam
          agent={agent}
          choices={others}
          open={open}
          opener={button}
          onClose={() => setOpen(false)}
          notify={notify}
        />
      ) : null}
    </>
  );
}

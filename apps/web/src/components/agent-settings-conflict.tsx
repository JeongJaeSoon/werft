import { useQueryClient } from "@tanstack/react-query";
import type { ApiError } from "@werft-ai/client";
import type { AgentDetail } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { agentQuery } from "../api/queries.ts";
import { useRole } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { agentRefusal } from "./agent-refusal.ts";
import { reasonCode } from "./refusal.ts";
import { SettingsConflict } from "./settings-conflict.tsx";

/** What a save of the agent's settings says it was made to. */
export const revisionsOf = (detail: AgentDetail) => ({
  behavior_revision: detail.behavior_revision,
  activation_revision: detail.agent.activation_revision,
});

export const settingsChanged = (error: ApiError) =>
  reasonCode(error) === "settings_changed";

export function AgentSettingsConflict({
  agentId,
  onReloaded,
}: {
  readonly agentId: string;
  readonly onReloaded: (latest: AgentDetail) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const role = useRole();
  return (
    <SettingsConflict
      read={() =>
        queryClient.fetchQuery({ ...agentQuery(client, agentId), staleTime: 0 })
      }
      refusal={(error) => agentRefusal(t, error, role)}
      onReloaded={onReloaded}
    />
  );
}

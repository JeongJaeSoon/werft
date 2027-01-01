import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { SettingRow, Switch } from "@werft-ai/ui";
import { queryKeys } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * Whether an agent made from now on starts with the public registries open, a
 * row on the screen only the workspace's owners open.
 */
export function NewAgentPackages({
  onOutcome,
}: {
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspace = useMe()?.workspace;
  const role = useRole();
  const on = workspace?.settings.new_agent_packages ?? false;
  const save = useMutation<unknown, ApiError, boolean>({
    mutationFn: (next) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/new-agent-packages", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { new_agent_packages: next },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async (_, next) => {
      onOutcome({
        kind: "notice",
        text: t(
          next ? "newAgentPackages.savedOn" : "newAgentPackages.savedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });
  return (
    <SettingRow
      id="new_agent_packages"
      title={t("setting.new_agent_packages.name")}
      description={t("newAgentPackages.note")}
      control={
        <Switch
          checked={on}
          aria-disabled={save.isPending || undefined}
          disabled={workspace === undefined}
          onCheckedChange={(next) => {
            if (!save.isPending) save.mutate(next);
          }}
        />
      }
    />
  );
}

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { SettingRow, Switch, Text } from "@werft-ai/ui";
import { useId } from "react";
import { queryKeys } from "../api/queries.ts";
import { refusalText, useMe, useRole } from "../auth/guard.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * Whether an agent made from now on starts with the public registries open, a
 * row on the screen only the workspace's admins open.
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
  const noteId = useId();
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
  const label = t("newAgentPackages.label");
  return (
    <SettingRow
      title={label}
      meta={
        <Text as="p" variant="meta" className="m-0" id={noteId}>
          {t("newAgentPackages.note")}
        </Text>
      }
      status={
        <Text as="span" variant="sub" aria-hidden="true">
          {t(on ? "workspace.switchOn" : "workspace.switchOff")}
        </Text>
      }
      control={
        <Switch
          checked={on}
          aria-label={label}
          aria-describedby={noteId}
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

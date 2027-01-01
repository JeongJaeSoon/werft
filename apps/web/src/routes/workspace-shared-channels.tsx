import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { SharedChannelsSetting } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { SettingRow, SettingsSection, Switch } from "@werft-ai/ui";
import { queryKeys } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./section-target.ts";
import type { OnOutcome } from "./workspace-settings.tsx";

const USES = [
  { setting: "shared_channel_calls", hint: "sharedChannels.callsHint" },
  { setting: "shared_channel_tools", hint: "sharedChannels.toolsHint" },
  { setting: "shared_channel_files", hint: "sharedChannels.filesHint" },
] as const;

/** What agents may do in Slack channels shared with another organization. */
export function SharedChannels({
  onOutcome,
}: {
  readonly onOutcome: OnOutcome;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspace = useMe()?.workspace;
  const role = useRole();
  const reason = useHasPermission("workspace.manage")
    ? undefined
    : permissionReason(t, "workspace.manage", role);
  const stored: SharedChannelsSetting = {
    shared_channel_calls: workspace?.settings.shared_channel_calls ?? true,
    shared_channel_tools: workspace?.settings.shared_channel_tools ?? false,
    shared_channel_files: workspace?.settings.shared_channel_files ?? false,
  };
  const save = useMutation<unknown, ApiError, Partial<SharedChannelsSetting>>({
    mutationFn: (body) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/shared-channels", {
          params: { path: { id: workspace?.id ?? "" } },
          body,
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async () => {
      onOutcome({ kind: "notice", text: t("sharedChannels.saved") });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
  });
  return (
    <SettingsSection
      {...sectionTarget("slack-shared")}
      titleAs="h3"
      title={t("sharedChannels.title")}
      description={t("sharedChannels.hint")}
      rows={USES.map(({ setting, hint }) => {
        // Neither of the others holds while agents cannot be called.
        const waits =
          setting !== "shared_channel_calls" && !stored.shared_channel_calls;
        return (
          <SettingRow
            key={setting}
            id={setting}
            title={t(`setting.${setting}.name`)}
            description={t(waits ? "sharedChannels.needsCalls" : hint)}
            locked={reason}
            control={
              <Switch
                checked={stored[setting] && !waits}
                aria-disabled={save.isPending || undefined}
                disabled={workspace === undefined || waits}
                onCheckedChange={(next) => save.mutate({ [setting]: next })}
              />
            }
          />
        );
      })}
    />
  );
}

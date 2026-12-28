import { useMutation, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import type { SharedChannelsSetting } from "@werft-ai/contracts";
import { useWerft } from "@werft-ai/react";
import { SettingRow, SettingsSection, Switch, Text } from "@werft-ai/ui";
import { useId } from "react";
import { queryKeys } from "../api/queries.ts";
import {
  permissionReason,
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { sectionTarget } from "./integration-sections.tsx";
import type { OnOutcome } from "./workspace-settings.tsx";

const USES = [
  {
    setting: "shared_channel_calls",
    title: "sharedChannels.calls",
    hint: "sharedChannels.callsHint",
  },
  {
    setting: "shared_channel_tools",
    title: "sharedChannels.tools",
    hint: "sharedChannels.toolsHint",
  },
  {
    setting: "shared_channel_files",
    title: "sharedChannels.files",
    hint: "sharedChannels.filesHint",
  },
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
  const reasonId = useId();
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
    mutationFn: (changed) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/shared-channels", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { ...stored, ...changed },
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
      title={t("sharedChannels.title")}
      description={
        <>
          <p className="m-0">{t("sharedChannels.hint")}</p>
          {reason ? (
            <p className="m-0" id={reasonId}>
              {reason}
            </p>
          ) : null}
        </>
      }
      rows={USES.map(({ setting, title, hint }) => {
        // Neither of the others holds while agents cannot be called.
        const locked =
          setting !== "shared_channel_calls" && !stored.shared_channel_calls;
        const on = stored[setting] && !locked;
        return (
          <SettingRow
            key={setting}
            title={t(title)}
            description={t(locked ? "sharedChannels.needsCalls" : hint)}
            status={
              <Text as="div" variant="meta" aria-hidden="true">
                {t(on ? "workspace.switchOn" : "workspace.switchOff")}
              </Text>
            }
            control={
              <Switch
                checked={on}
                aria-describedby={reason ? reasonId : undefined}
                aria-disabled={save.isPending || undefined}
                disabled={
                  reason !== undefined || workspace === undefined || locked
                }
                onCheckedChange={(next) => save.mutate({ [setting]: next })}
              />
            }
          />
        );
      })}
    />
  );
}

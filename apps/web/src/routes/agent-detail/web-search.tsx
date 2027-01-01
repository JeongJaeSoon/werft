import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { DoneNotice } from "@werft-ai/react/components";
import { RefusalNote, SettingRow, Switch } from "@werft-ai/ui";
import { useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

/**
 * Whether this agent may use WebSearch, for whoever manages it. Only the
 * workspace's owners get a switch, and only while the workspace has it on.
 */
export function AgentWebSearch({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const queryClient = useQueryClient();
  const admin = useHasPermission("workspace.manage");
  const [notice, setNotice] = useState("");
  const key = scopedKey(client, "agent-web-search", agentId);
  const read = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/web-search", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
  const save = useMutation<unknown, ApiError, boolean>({
    onMutate: () => setNotice(""),
    mutationFn: (off) =>
      unwrap(
        client.PUT("/v1/agents/{id}/web-search", {
          params: { path: { id: agentId } },
          body: { web_search_off: off },
        }),
      ),
    onSuccess: async (_, off) => {
      await queryClient.invalidateQueries({ queryKey: key });
      setNotice(t(off ? "agentWebSearch.savedOff" : "agentWebSearch.savedOn"));
    },
  });
  if (read.isPending) return <SettingRow title={t("agentWebSearch.label")} />;
  if (read.isError)
    return (
      <SettingRow
        title={t("agentWebSearch.label")}
        result={
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        }
      />
    );
  const { web_search_off, workspace_web_search } = read.data;
  const on = workspace_web_search && !web_search_off;
  return (
    <SettingRow
      title={t("agentWebSearch.label")}
      description={t("workspace.webSearchNote")}
      locked={
        !workspace_web_search
          ? t("agentWebSearch.workspaceOff")
          : admin
            ? undefined
            : t("agentWebSearch.adminOnly")
      }
      result={
        save.error ? (
          <RefusalNote>
            {refusalText(t, save.error, "workspace.manage", role)}
          </RefusalNote>
        ) : (
          <DoneNotice>{notice}</DoneNotice>
        )
      }
      control={
        <Switch
          checked={on}
          aria-disabled={save.isPending || undefined}
          onCheckedChange={(next) => {
            if (!save.isPending) save.mutate(!next);
          }}
        />
      }
    />
  );
}

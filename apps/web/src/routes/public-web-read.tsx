import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { DoneNotice } from "@werft-ai/react/components";
import { ConfirmDialog, RefusalNote, SettingRow, Switch } from "@werft-ai/ui";
import { useState } from "react";
import { queryKeys, scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** Turning it on is confirmed with what that opens; turning it off is not. */
function ConfirmOn({
  open,
  busy,
  onClose,
  onConfirm,
}: {
  readonly open: boolean;
  readonly busy: boolean;
  readonly onClose: () => void;
  readonly onConfirm: () => void;
}) {
  const { t } = useI18n();
  return (
    <ConfirmDialog
      open={open}
      onOpenChange={(next) => (next ? null : onClose())}
      title={t("publicWebRead.confirm.title")}
      consequence={
        <ul className="m-0 flex list-disc flex-col gap-2 pl-5">
          <li>{t("publicWebRead.confirm.exfiltration")}</li>
          <li>{t("publicWebRead.confirm.certificate")}</li>
          <li>{t("publicWebRead.confirm.shell")}</li>
        </ul>
      }
      busy={busy}
      confirmLabel={t("publicWebRead.confirm.submit")}
      cancelLabel={t("common.cancel")}
      onConfirm={onConfirm}
    />
  );
}

/** The workspace's switch, a row on the screen only its owners open. */
export function WorkspacePublicWebRead({
  onOutcome,
}: {
  readonly onOutcome: (outcome: Outcome | null) => void;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const queryClient = useQueryClient();
  const workspace = useMe()?.workspace;
  const role = useRole();
  const on = workspace?.settings.public_web_read ?? false;
  const [confirming, setConfirming] = useState(false);
  const save = useMutation<unknown, ApiError, boolean>({
    mutationFn: (next) =>
      unwrap(
        client.POST("/v1/workspaces/{id}/public-web-read", {
          params: { path: { id: workspace?.id ?? "" } },
          body: { public_web_read: next },
        }),
      ),
    onMutate: () => onOutcome(null),
    onSuccess: async (_, next) => {
      onOutcome({
        kind: "notice",
        text: t(
          next
            ? "publicWebRead.workspace.savedOn"
            : "publicWebRead.workspace.savedOff",
        ),
      });
      await queryClient.invalidateQueries({ queryKey: queryKeys.me });
    },
    onError: (error) =>
      onOutcome({
        kind: "error",
        text: refusalText(t, error, "workspace.manage", role),
      }),
    onSettled: () => setConfirming(false),
  });
  return (
    <>
      <SettingRow
        id="public_web_read"
        title={t("setting.public_web_read.name")}
        description={`${t("publicWebRead.note")} ${t("publicWebRead.ipNote")}`}
        control={
          <Switch
            checked={on}
            aria-disabled={save.isPending || undefined}
            disabled={workspace === undefined}
            onCheckedChange={(next) =>
              next ? setConfirming(true) : save.mutate(false)
            }
          />
        }
      />
      <ConfirmOn
        open={confirming}
        busy={save.isPending}
        onClose={() => setConfirming(false)}
        onConfirm={() => save.mutate(true)}
      />
    </>
  );
}

/**
 * One agent's switch. Only the workspace's owners may change it, and while
 * the workspace has it on there is nothing for it to change.
 */
export function AgentPublicWebRead({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const queryClient = useQueryClient();
  const admin = useHasPermission("workspace.manage");
  const [notice, setNotice] = useState("");
  const [confirming, setConfirming] = useState(false);
  const key = scopedKey(client, "agent-public-web-read", agentId);
  const read = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/public-web-read", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
  const save = useMutation<unknown, ApiError, boolean>({
    onMutate: () => setNotice(""),
    mutationFn: (next) =>
      unwrap(
        client.PUT("/v1/agents/{id}/public-web-read", {
          params: { path: { id: agentId } },
          body: { public_web_read: next },
        }),
      ),
    onSuccess: async (_, next) => {
      await queryClient.invalidateQueries({ queryKey: key });
      setNotice(
        t(
          next ? "publicWebRead.agent.savedOn" : "publicWebRead.agent.savedOff",
        ),
      );
    },
    onSettled: () => setConfirming(false),
  });
  const label = t("publicWebRead.agent.label");
  if (read.isPending) return <SettingRow title={label} />;
  if (read.isError)
    return (
      <SettingRow
        title={label}
        result={
          <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
        }
      />
    );
  const { public_web_read, workspace_public_web_read } = read.data;
  const on = workspace_public_web_read || public_web_read;
  const why = workspace_public_web_read
    ? t("publicWebRead.agent.workspaceOn")
    : admin
      ? null
      : t("publicWebRead.agent.adminOnly");
  return (
    <>
      <SettingRow
        title={label}
        description={`${t("publicWebRead.note")} ${t("publicWebRead.ipNote")}`}
        locked={why}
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
            onCheckedChange={(next) =>
              next ? setConfirming(true) : save.mutate(false)
            }
          />
        }
      />
      <ConfirmOn
        open={confirming}
        busy={save.isPending}
        onClose={() => setConfirming(false)}
        onConfirm={() => save.mutate(true)}
      />
    </>
  );
}

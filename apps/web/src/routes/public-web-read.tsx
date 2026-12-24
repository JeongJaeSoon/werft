import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  ConfirmDialog,
  FieldError,
  RowList,
  Section,
  SettingRow,
  SettingsSection,
  StatusText,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { queryKeys, scopedKey } from "../api/queries.ts";
import {
  refusalText,
  useHasPermission,
  useMe,
  useRole,
} from "../auth/guard.tsx";
import { LoadFailure } from "../components/load-failure.tsx";
import type { Outcome } from "../components/outcome.tsx";
import { SECTION_BODY } from "../components/section-body.ts";
import { StatusScreen } from "../components/status-screen.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/** What the switch opens and what it leaves alone. */
function Notes({ id }: { readonly id: string }) {
  const { t } = useI18n();
  return (
    <div id={id} className="flex flex-col gap-1">
      <Text as="p" variant="meta" className="m-0">
        {t("publicWebRead.note")}
      </Text>
      <Text as="p" variant="meta" className="m-0">
        {t("publicWebRead.ipNote")}
      </Text>
    </div>
  );
}

function State({ on }: { readonly on: boolean }) {
  const { t } = useI18n();
  return (
    <StatusText status={on ? "done" : "idle"} aria-hidden="true">
      {t(on ? "workspace.switchOn" : "workspace.switchOff")}
    </StatusText>
  );
}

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
          <li>{t("publicWebRead.confirm.packageAge")}</li>
        </ul>
      }
      busy={busy}
      confirmLabel={t("publicWebRead.confirm.submit")}
      cancelLabel={t("common.cancel")}
      onConfirm={onConfirm}
    />
  );
}

/** The workspace's switch, on the screen only its admins open. */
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
  const notesId = useId();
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
  const label = t("publicWebRead.workspace.label");
  return (
    <SettingsSection
      title={t("publicWebRead.title")}
      rows={
        <>
          <SettingRow
            title={label}
            meta={<Notes id={notesId} />}
            status={<State on={on} />}
            control={
              <Switch
                checked={on}
                aria-label={label}
                aria-describedby={notesId}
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
      }
    />
  );
}

/**
 * One agent's switch. Only the workspace's admins may change it, and while
 * the workspace has it on there is nothing for it to change.
 */
export function AgentPublicWebRead({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const queryClient = useQueryClient();
  const admin = useHasPermission("workspace.manage");
  const notesId = useId();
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
  const title = t("publicWebRead.title");
  const label = t("publicWebRead.agent.label");
  const body = (() => {
    if (read.isPending) return <StatusScreen kind="loading" />;
    if (read.isError)
      return (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      );
    const { public_web_read, workspace_public_web_read } = read.data;
    const on = workspace_public_web_read || public_web_read;
    const why = workspace_public_web_read
      ? t("publicWebRead.agent.workspaceOn")
      : admin
        ? null
        : t("publicWebRead.agent.adminOnly");
    return (
      <RowList variant="joined" aria-label={title}>
        <SettingRow
          title={label}
          status={<State on={on} />}
          meta={
            <>
              {why === null ? null : (
                <Text as="span" variant="meta" id={`${notesId}-why`}>
                  {why}
                </Text>
              )}
              <Notes id={notesId} />
              {save.error ? (
                <FieldError>
                  {refusalText(t, save.error, "workspace.manage", role)}
                </FieldError>
              ) : null}
              <output
                aria-live="polite"
                className={notice ? "text-control" : "sr-only"}
              >
                {notice}
              </output>
            </>
          }
          control={
            <Switch
              checked={on}
              aria-label={label}
              aria-describedby={`${why === null ? "" : `${notesId}-why `}${notesId}`}
              aria-disabled={save.isPending || undefined}
              disabled={!admin || workspace_public_web_read}
              onCheckedChange={(next) =>
                next ? setConfirming(true) : save.mutate(false)
              }
            />
          }
        />
      </RowList>
    );
  })();
  return (
    <Section title={title}>
      <div className={SECTION_BODY}>{body}</div>
      <ConfirmOn
        open={confirming}
        busy={save.isPending}
        onClose={() => setConfirming(false)}
        onConfirm={() => save.mutate(true)}
      />
    </Section>
  );
}

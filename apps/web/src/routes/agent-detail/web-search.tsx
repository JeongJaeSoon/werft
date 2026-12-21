import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import {
  FieldError,
  RowList,
  Section,
  SettingRow,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useId, useState } from "react";
import { scopedKey } from "../../api/queries.ts";
import { refusalText, useHasPermission, useRole } from "../../auth/guard.tsx";
import { useManagesAgent } from "../../components/agent-access.tsx";
import { LoadFailure } from "../../components/load-failure.tsx";
import { SECTION_BODY } from "../../components/section-body.ts";
import { StatusScreen } from "../../components/status-screen.tsx";
import { useI18n } from "../../i18n/i18n.tsx";

const NOTES = [
  "workspace.webSearchQuery",
  "workspace.webSearchPages",
  "workspace.webSearchSeparate",
] as const;

/**
 * Whether this agent may use WebSearch, for whoever manages it. Only the
 * workspace's admins get a switch, and only while the workspace has it on.
 */
export function AgentWebSearch({ agentId }: { readonly agentId: string }) {
  if (!useManagesAgent()) return null;
  return <WebSearchSection agentId={agentId} />;
}

function WebSearchSection({ agentId }: { readonly agentId: string }) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const queryClient = useQueryClient();
  const admin = useHasPermission("workspace.manage");
  const notesId = useId();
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
  const title = t("agentWebSearch.title");
  const body = (() => {
    if (read.isPending) return <StatusScreen kind="loading" />;
    if (read.isError)
      return (
        <LoadFailure error={read.error} onRetry={() => void read.refetch()} />
      );
    const { web_search_off, workspace_web_search } = read.data;
    const on = workspace_web_search && !web_search_off;
    const why = !workspace_web_search
      ? t("agentWebSearch.workspaceOff")
      : admin
        ? null
        : t("agentWebSearch.adminOnly");
    return (
      <RowList variant="joined" aria-label={title}>
        <SettingRow
          title={t("agentWebSearch.label")}
          description={t("agentWebSearch.hint")}
          status={
            <Text as="span" variant="sub">
              {t(on ? "workspace.guestOn" : "workspace.guestOff")}
            </Text>
          }
          meta={
            <>
              <ul
                id={notesId}
                className="m-0 flex list-none flex-col gap-1 p-0"
              >
                {why === null ? null : (
                  <li>
                    <Text as="span" variant="meta">
                      {why}
                    </Text>
                  </li>
                )}
                {NOTES.map((note) => (
                  <li key={note}>
                    <Text as="span" variant="meta">
                      {t(note)}
                    </Text>
                  </li>
                ))}
              </ul>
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
              aria-label={t("agentWebSearch.label")}
              aria-describedby={notesId}
              aria-disabled={save.isPending || undefined}
              disabled={!admin || !workspace_web_search}
              onCheckedChange={(next) => save.mutate(!next)}
            />
          }
        />
      </RowList>
    );
  })();
  return (
    <Section title={title}>
      <div className={SECTION_BODY}>{body}</div>
    </Section>
  );
}

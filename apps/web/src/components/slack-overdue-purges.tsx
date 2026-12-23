import { useQuery } from "@tanstack/react-query";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Text } from "@werft-ai/ui";
import { scopedKey } from "../api/queries.ts";
import { useHasPermission, useMe } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";

/**
 * One line per removed Slack install whose records are not all deleted past
 * the deadline, for workspace admins. A line goes once its deletion finishes.
 */
export function useSlackOverduePurges() {
  const { t, locale } = useI18n();
  const { client } = useWerft();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const canManage = useHasPermission("workspace.manage");
  const read = useQuery({
    queryKey: scopedKey(client, "workspace", workspaceId, "slack-overdue"),
    queryFn: () =>
      unwrap(
        client.GET("/v1/workspaces/{id}/slack/overdue-purges", {
          params: { path: { id: workspaceId } },
        }),
      ),
    enabled: workspaceId !== "" && canManage,
    retry: false,
  });
  const day = new Intl.DateTimeFormat(locale, { dateStyle: "long" });
  const lines = (read.data?.items ?? []).map((item) => ({
    id: item.installation_id,
    title: t("workspace.slackOverdue.title"),
    note: t("workspace.slackOverdue.note", {
      install:
        item.agent_name === null
          ? t("workspace.slackOverdue.team", { team: item.team_id })
          : t("workspace.slackOverdue.agent", {
              agent: item.agent_name,
              team: item.team_id,
            }),
      date: day.format(new Date(item.due_at)),
    }),
  }));
  return { read, lines };
}

export function SlackOverduePurges() {
  const { lines } = useSlackOverduePurges();
  const { t } = useI18n();
  if (lines.length === 0) return null;
  return (
    <ul
      aria-label={t("workspace.slackOverdue.title")}
      className="m-0 grid list-none gap-3 p-0"
    >
      {lines.map((line) => (
        <li key={line.id} className="grid min-w-0 gap-1">
          <Text weight="medium">{line.title}</Text>
          <Text variant="sub" className="[overflow-wrap:anywhere]">
            {line.note}
          </Text>
        </li>
      ))}
    </ul>
  );
}

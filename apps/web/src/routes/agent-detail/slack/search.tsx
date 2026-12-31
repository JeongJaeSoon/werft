import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  MoreLink,
  RefusalNote,
  SettingRow,
  Skeleton,
  Switch,
  Text,
} from "@werft-ai/ui";
import { useId } from "react";
import {
  refusalText,
  useHasPermission,
  useRole,
} from "../../../auth/guard.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey } from "./queries.ts";
import { SECTION, SECTION_TARGET } from "./shared.ts";

/**
 * Whether this agent may search the public channels it is not in, for whoever
 * manages it. Only the workspace's owners get a switch, and only while the
 * workspace has it on; an app not approved for it yet searches nothing.
 */
export function SlackSearchRow({
  agentId,
  unapproved,
  notify,
}: {
  readonly agentId: string;
  /** The app's install does not hold the search scope yet. */
  readonly unapproved: boolean;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const { client } = useWerft();
  const role = useRole();
  const cache = useQueryClient();
  const admin = useHasPermission("workspace.manage");
  const whyId = useId();
  const key = [...slackKey(client, agentId), "channel-search"];
  const read = useQuery({
    queryKey: key,
    queryFn: () =>
      unwrap(
        client.GET("/v1/agents/{id}/channel-search", {
          params: { path: { id: agentId } },
        }),
      ),
    retry: false,
  });
  const save = useMutation<unknown, ApiError, boolean>({
    mutationFn: (off) =>
      unwrap(
        client.PUT("/v1/agents/{id}/channel-search", {
          params: { path: { id: agentId } },
          body: { channel_search_off: off },
        }),
      ),
    onSuccess: (_, off) =>
      notify(
        t(off ? "agentChannelSearch.savedOff" : "agentChannelSearch.savedOn"),
      ),
    // What its app is asked to hold follows the switch, on the lists of apps
    // to approve too.
    onSettled: () =>
      cache.invalidateQueries({ queryKey: queryKeysOf(client).agents }),
  });
  const workspaceOn = read.data?.workspace_channel_search === true;
  const on = workspaceOn && !read.data?.channel_search_off;
  const why = [
    workspaceOn ? null : t("agentChannelSearch.workspaceOff"),
    on && unapproved ? t("agentChannelSearch.unapproved") : null,
    workspaceOn && !on ? t("agentChannelSearch.approvalAfter") : null,
  ].filter((line) => line !== null);
  const title = t("agentChannelSearch.label");
  if (read.data === undefined)
    return (
      <SettingRow
        title={title}
        meta={
          read.error ? (
            <LoadFailure
              error={read.error}
              kept={false}
              onRetry={() => void read.refetch()}
            />
          ) : (
            <Skeleton className="h-4 w-48" label={t("status.loading.title")} />
          )
        }
      />
    );
  return (
    <SettingRow
      id={SECTION.search}
      className={SECTION_TARGET}
      title={title}
      description={t("agentChannelSearch.hint")}
      status={
        <Text as="span" variant="sub">
          {t(on ? "workspace.switchOn" : "workspace.switchOff")}
        </Text>
      }
      meta={
        <>
          {why.length > 0 ? (
            <div id={whyId} className="flex flex-col gap-1">
              {why.map((line) => (
                <Text key={line} variant="meta">
                  {line}
                </Text>
              ))}
            </div>
          ) : null}
          {admin && !workspaceOn ? (
            <MoreLink asChild>
              <Link
                to="/settings/workspace/integrations/slack"
                hash="slack-search"
              >
                {t("agentChannelSearch.settings")}
              </Link>
            </MoreLink>
          ) : null}
          {save.error ? (
            <RefusalNote>
              {refusalText(t, save.error, "workspace.manage", role)}
            </RefusalNote>
          ) : null}
        </>
      }
      control={
        <Switch
          checked={on}
          aria-label={title}
          aria-describedby={why.length > 0 ? whyId : undefined}
          aria-disabled={save.isPending || undefined}
          disabled={!admin || !workspaceOn}
          onCheckedChange={(next) => save.mutate(!next)}
        />
      }
    />
  );
}

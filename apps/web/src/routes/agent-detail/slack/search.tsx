import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import { queryKeysOf } from "@werft-ai/core";
import { useWerft } from "@werft-ai/react";
import {
  Badge,
  MoreLink,
  RefusalNote,
  SettingRow,
  Skeleton,
  Switch,
} from "@werft-ai/ui";
import {
  refusalText,
  useRole,
  useWithheldReason,
} from "../../../auth/guard.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import { SeeLink } from "../../../components/see-link.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { slackKey } from "./queries.ts";
import { SECTION } from "./shared.ts";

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
  const withheld = useWithheldReason("workspace.manage");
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
  const waits = on && unapproved;
  const title = t("agentChannelSearch.label");
  if (read.data === undefined)
    return (
      <SettingRow
        title={title}
        result={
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
      title={title}
      description={t("agentChannelSearch.hint")}
      badge={
        waits ? (
          <Badge variant="amber">{t("isolationChecks.warning")}</Badge>
        ) : undefined
      }
      details={
        waits
          ? t("agentChannelSearch.unapproved")
          : workspaceOn && !on
            ? t("agentChannelSearch.approvalAfter")
            : undefined
      }
      locked={
        workspaceOn ? (
          withheld
        ) : (
          <>
            {t("agentChannelSearch.workspaceOff")}{" "}
            {withheld ? null : (
              <SeeLink>
                <MoreLink asChild>
                  <Link
                    to="/settings/workspace/integrations/slack"
                    hash="channel_search"
                  >
                    {t("agentChannelSearch.settings")}
                  </Link>
                </MoreLink>
              </SeeLink>
            )}
          </>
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
      result={
        save.error ? (
          <RefusalNote>
            {refusalText(t, save.error, "workspace.manage", role)}
          </RefusalNote>
        ) : undefined
      }
    />
  );
}

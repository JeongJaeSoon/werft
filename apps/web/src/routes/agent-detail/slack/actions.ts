import { useMutation, useQueryClient } from "@tanstack/react-query";
import { useLocation, useNavigate } from "@tanstack/react-router";
import { unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { useEffect, useState } from "react";
import { useMe } from "../../../auth/guard.tsx";
import { useSlackApprovalStart } from "../../../components/slack-approvals.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import { useAppServices } from "../../../services.tsx";
import { useSlackState } from "./queries.ts";

/** Says once that the install its page came back from is done. */
export function useInstalledNotice(notify: Notify) {
  const { t } = useI18n();
  const navigate = useNavigate();
  const justInstalled = useLocation({
    select: (location) => location.state.slackInstalled === true,
  });
  useEffect(() => {
    if (!justInstalled) return;
    notify(t("slack.installed"));
    // A reload or Back must not repeat the notice.
    void navigate({
      to: ".",
      search: true,
      replace: true,
      state: ({ slackInstalled: _, ...rest }) => rest,
    });
  }, [justInstalled, notify, navigate, t]);
}

/**
 * The agent's Slack app and what can be done to it: make and install,
 * re-check the Request URL, disconnect and delete. The new-agent flow and the
 * Slack tab both drive the app through this.
 */
export function useSlackApp(agentId: string) {
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const me = useMe();
  const { leave } = useAppServices();
  const { app, identities, key } = useSlackState(agentId);
  // The last action's outcome, read out in the section of its button.
  const [outcome, setOutcome] = useState<{
    readonly text: string;
    readonly at: SlackActionSite;
  } | null>(null);
  const setNotice = (text: string, at: SlackActionSite = "app") =>
    setOutcome(text ? { text, at } : null);
  const identity = identities.data?.items.find(
    (item) => item.provider === "slack_bot" && item.status === "active",
  );
  const record = app.data?.slack_app;
  const refresh = () => cache.invalidateQueries({ queryKey: key });
  const connect = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: async () => {
      if (!record || record.uncertain)
        await unwrap(
          client.POST("/v1/agents/{id}/slack/app", {
            params: { path: { id: agentId } },
            body: { replace_uncertain: record?.uncertain === true },
          }),
        );
      await refresh();
      return unwrap(
        client.POST("/v1/agents/{id}/slack/install/start", {
          params: { path: { id: agentId } },
        }),
      );
    },
    onSuccess: ({ authorize_url }) => {
      leave(authorize_url);
    },
    // A creation cut short leaves an app record behind, which the screen shows.
    onError: () => void refresh(),
  });
  const remove = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: async () => {
      if (!record || !me?.workspace) return null;
      return unwrap(
        client.DELETE("/v1/workspaces/{id}/slack/apps/{app_id}", {
          params: { path: { id: me.workspace.id, app_id: record.id } },
        }),
      );
    },
    onSuccess: async (deleted) => {
      const cleanup = deleted?.slack_cleanup;
      setNotice(
        t(
          cleanup?.bot_token_unreadable
            ? "slack.deletedTokenUnreadable"
            : cleanup?.retrying
              ? "slack.deletedStillCleaning"
              : cleanup?.outcome === "failed"
                ? "slack.deletedCleanupFailed"
                : "slack.deleted",
        ),
      );
      await refresh();
    },
  });
  const revoke = useMutation({
    onMutate: () => setNotice(""),
    mutationFn: async () => {
      if (!identity) return;
      await unwrap(
        client.DELETE("/v1/agents/{id}/identities/{identity_id}", {
          params: { path: { id: agentId, identity_id: identity.id } },
        }),
      );
    },
    onSuccess: async () => {
      setNotice(t("slack.revoked"));
      await refresh();
    },
  });
  const recheck = useMutation({
    onMutate: () => setNotice(""),
    // The site is where the button was, so the outcome is read out there.
    mutationFn: (_site: SlackActionSite) =>
      unwrap(
        client.POST("/v1/agents/{id}/slack/app/events/recheck", {
          params: { path: { id: agentId } },
        }),
      ),
    onSuccess: async (read, site) => {
      setNotice(
        t(
          read.reinstall_required
            ? "slack.eventsUrl.reinstall"
            : read.events.state === "verified"
              ? "slack.eventsUrl.done"
              : "slack.eventsUrl.sent",
        ),
        site,
      );
      await refresh();
    },
  });
  const approval = useSlackApprovalStart("agent");
  const busy =
    connect.isPending ||
    remove.isPending ||
    revoke.isPending ||
    recheck.isPending ||
    approval.held;
  return {
    app,
    identities,
    identity,
    record,
    refresh,
    connect,
    remove,
    revoke,
    recheck,
    /** What is off until the installed app is approved again; empty for none. */
    missingFeatures: identity
      ? // An older API does not say.
        (app.data?.missing_features ?? [])
      : [],
    approve: () => {
      setNotice("");
      approval.start.mutate(agentId);
    },
    approveError: approval.start.error,
    busy,
    /** The outcome for the wizard's one section, wherever it came from. */
    notice: outcome?.text ?? "",
    /** The outcome to read out in a section of the tab, if it is that one's. */
    noticeAt: (site: SlackActionSite) =>
      outcome?.at === site ? outcome.text : "",
    /** Whether there is an app to disconnect or delete. */
    removable: record != null && !record.uncertain,
    /** A record in flight cannot be installed or re-checked. */
    pending: record?.state === "creating" || record?.state === "deleting",
    readError: app.error ?? identities.error,
    saveError: connect.error ?? remove.error ?? revoke.error ?? recheck.error,
  };
}

export type SlackApp = ReturnType<typeof useSlackApp>;
/** The tab section whose button an action is; Recheck sits in both. */
export type SlackActionSite = "app" | "channels";

import { useMutation, useQueryClient } from "@tanstack/react-query";
import { Link, useNavigate, useSearch } from "@tanstack/react-router";
import { type ApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button, Page } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { scopedKey } from "../api/queries.ts";
import { useMe } from "../auth/guard.tsx";
import { useI18n } from "../i18n/i18n.tsx";
import { slackCallbackValid } from "./agent-detail/slack-install-callback.tsx";
import { slackSystemFailure } from "./workspace-slack-system.tsx";

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The Slack settings announce the finished install once. */
    readonly slackSystemInstalled?: boolean;
  }
}

const FROM = "/authed/settings/workspace/integrations/slack/callback";

/** Where Slack sends the admin back after they approve the Werft app. */
export function SlackSystemCallback() {
  const arrived = useSearch({ from: FROM });
  // As it arrived: the effect below clears the address, and the search read
  // from then on is empty.
  const [search] = useState(arrived);
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const workspaceId = useMe()?.workspace?.id ?? "";
  const started = useRef(false);
  const complete = useMutation<unknown, ApiError>({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/workspaces/{id}/slack/system-app/install/complete", {
          params: { path: { id: workspaceId } },
          body: {
            state: search.state,
            ...(search.code === undefined ? {} : { code: search.code }),
            ...(search.error === undefined ? {} : { error: search.error }),
          },
        }),
      ),
    onSuccess: async () => {
      await cache.invalidateQueries({
        queryKey: scopedKey(client, "workspace", workspaceId),
      });
      await navigate({
        to: "/settings/workspace/integrations/slack",
        state: (previous) => ({ ...previous, slackSystemInstalled: true }),
        replace: true,
      });
    },
  });
  // A cut or hand-edited redirect is spent before any request: start again.
  const valid = slackCallbackValid(search);
  useEffect(() => {
    if (started.current) return;
    started.current = true;
    if (valid) complete.mutate();
    window.history.replaceState(
      window.history.state,
      "",
      window.location.pathname,
    );
  }, [complete.mutate, valid]);
  const failed = !valid || complete.isError;
  return (
    <Page title={t("slackSystem.title")}>
      <output aria-live="polite">
        {!valid
          ? t("slackSystem.error.expired")
          : complete.error
            ? slackSystemFailure(complete.error, t)
            : t("slack.working")}
      </output>
      {failed ? (
        <Button asChild variant="outline">
          <Link to="/settings/workspace/integrations/slack">
            {t("slackSystem.back")}
          </Link>
        </Button>
      ) : null}
    </Page>
  );
}

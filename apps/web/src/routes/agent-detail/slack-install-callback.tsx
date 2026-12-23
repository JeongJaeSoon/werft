import { useMutation, useQueryClient } from "@tanstack/react-query";
import {
  Link,
  useNavigate,
  useParams,
  useSearch,
} from "@tanstack/react-router";
import { type components, isApiError, unwrap } from "@werft-ai/client";
import { useWerft } from "@werft-ai/react";
import { Button, Page } from "@werft-ai/ui";
import { useEffect, useRef, useState } from "react";
import { queryKeysOf } from "../../api/queries.ts";
import { SLACK_INSTALL_CALLBACK } from "../../auth/limits.ts";
import { SLACK_APPROVALS_PATH } from "../../components/slack-approvals.tsx";
import { useToast } from "../../components/toast.tsx";
import { type MessageKey, useI18n } from "../../i18n/i18n.tsx";
import { slackFailure } from "./slack/shared.ts";
import type { slackInstallSearch } from "./slack-install-search.ts";

type CompleteSlackInstallResponse =
  components["schemas"]["CompleteSlackInstallResponse"];
type WarningCode = CompleteSlackInstallResponse["warnings"][number]["code"];

/** What an install left for a person, the one to do first first. */
const LEFT_OVER: readonly (readonly [WarningCode, MessageKey])[] = [
  ["reinstall_required", "slack.state.reinstall"],
  ["events_url_unset", "slack.installLeft.eventsUrl"],
  ["finalize_failed", "slack.installLeft.finalize"],
  ["config_error", "slack.installLeft.configError"],
  ["join_failed", "slack.installLeft.joinFailed"],
];

declare module "@tanstack/react-router" {
  interface HistoryState {
    /** The Slack tab announces a finished install once. */
    readonly slackInstalled?: boolean;
  }
}

/** A redirect the server would take: exactly one of code and error. */
export function slackCallbackValid({
  state,
  code,
  error,
}: ReturnType<typeof slackInstallSearch>): boolean {
  return (
    SLACK_INSTALL_CALLBACK.state.test(state) &&
    (code === undefined) !== (error === undefined) &&
    (code === undefined || SLACK_INSTALL_CALLBACK.code.test(code)) &&
    (error === undefined || SLACK_INSTALL_CALLBACK.error.test(error))
  );
}

export function SlackInstallCallback() {
  const { id } = useParams({ from: "/authed/agents/$id/slack/callback" });
  const arrived = useSearch({ from: "/authed/agents/$id/slack/callback" });
  // The redirect as it arrived: the effect below clears the address, the
  // router hears that, and the search it reads from then on is empty.
  const [search] = useState(arrived);
  const { t } = useI18n();
  const { client } = useWerft();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const started = useRef(false);
  const { notify: show, toast } = useToast();
  // The page's own output already reads the outcome out.
  const notify = (text: string) => show(text, { silent: true });
  // A channel waiting for `/invite` is not left over here: the Slack tab's
  // channel list asks for it. The first warning in LEFT_OVER order is said.
  const unfinished = (result: CompleteSlackInstallResponse) => {
    const codes = new Set(result.warnings.map((warning) => warning.code));
    const left = LEFT_OVER.find(([code]) => codes.has(code));
    return left
      ? t(left[1])
      : result.finalized
        ? null
        : t("slack.installLeft.finalize");
  };
  const complete = useMutation({
    mutationFn: () =>
      unwrap(
        client.POST("/v1/slack/install/complete", {
          body: {
            agent_id: id,
            state: search.state,
            ...(search.code === undefined ? {} : { code: search.code }),
            ...(search.error === undefined ? {} : { error: search.error }),
          },
        }),
      ),
    onSuccess: async (result) => {
      // The agent's Slack tab and the approvals both read what changed.
      await cache.invalidateQueries({ queryKey: queryKeysOf(client).agents });
      const left = unfinished(result);
      if (left) notify(left);
      else if (result.return_to === "approvals")
        await navigate({
          to: SLACK_APPROVALS_PATH,
          state: (previous) => ({ ...previous, slackApproved: id }),
          replace: true,
        });
      else
        await navigate({
          to: "/agents/$id",
          params: { id },
          search: { tab: "slack" },
          state: (previous) => ({ ...previous, slackInstalled: true }),
          replace: true,
        });
    },
    onError: (failure) => notify(slackFailure(failure, t)),
  });
  // A cut or hand-edited redirect is spent before any request: start again.
  const valid = slackCallbackValid(search);
  const returnTo =
    complete.data?.return_to ??
    (isApiError(complete.error)
      ? (complete.error.details as { return_to?: unknown } | undefined)
          ?.return_to
      : undefined);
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
  return (
    <Page title={t("slack.install")}>
      <output aria-live="polite">
        {!valid
          ? t("slack.error.expired")
          : complete.error
            ? slackFailure(complete.error, t)
            : ((complete.data && unfinished(complete.data)) ??
              t("slack.working"))}
      </output>
      {!valid || complete.error || complete.data ? (
        <div className="flex flex-wrap gap-2">
          {returnTo === "approvals" ? (
            <Button asChild>
              <Link to={SLACK_APPROVALS_PATH}>{t("slackApprovals.nav")}</Link>
            </Button>
          ) : null}
          <Button asChild variant="outline">
            <Link to="/agents/$id" params={{ id }} search={{ tab: "slack" }}>
              {t("slack.app")}
            </Link>
          </Button>
        </div>
      ) : null}
      {toast}
    </Page>
  );
}

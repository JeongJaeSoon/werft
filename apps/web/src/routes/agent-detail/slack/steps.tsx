import { Link as RouterLink } from "@tanstack/react-router";
import {
  Button,
  Link,
  RefusalNote,
  StepActions,
  Steps,
  type StepsItem,
} from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import { useHasPermission } from "../../../auth/guard.tsx";
import type { Notify } from "../../../components/toast.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import type { SlackApp } from "./actions.ts";
import { eventUrl, Outcome, RecheckResult } from "./app.tsx";
import { SlackChannels } from "./channels.tsx";
import { SlackAppCutShort } from "./parts.tsx";
import { unverifiedApp } from "./queries.ts";
import { eventSubscriptionsUrl, slackFailure } from "./shared.ts";

/**
 * The way from no Slack app to an agent that hears its home channel. The
 * server knows every one of these, so each is checked as soon as it is done.
 */
export function SlackSteps({
  agentId,
  slack,
  name,
  active,
  invite,
  notify,
}: {
  readonly agentId: string;
  readonly slack: SlackApp;
  readonly name: string;
  readonly active: boolean;
  readonly invite: string;
  readonly notify: Notify;
}) {
  const { t } = useI18n();
  const owner = useHasPermission("workspace.manage");
  const { app, identity, record, connect, recheck, busy, pending } = slack;
  const tokenState = app.data?.config_token;
  // The token and the switch are for making the app, not for installing it.
  const made = Boolean(record);
  const installed = Boolean(identity);
  const events = app.data?.events;
  const unverified = unverifiedApp(app.data);
  const address = eventUrl(slack);
  const checked =
    installed &&
    unverified === null &&
    (address === null || events?.state === "verified");
  // Said where the check was asked for, and by the next step once it is done.
  const rechecked = <Outcome slack={slack} at="channels" />;
  const all: (StepsItem & {
    readonly finished: boolean;
    /** What a finished step came to. */
    readonly value?: string | undefined;
    /** Can be done before the steps above it are. */
    readonly early?: boolean;
  })[] = [
    {
      id: "token",
      title: t("slack.steps.token"),
      finished:
        made || (tokenState !== "unset" && tokenState !== "needs_reentry"),
      value: tokenState === "active" ? t("workspace.tokenActive") : undefined,
      description:
        tokenState === "needs_reentry"
          ? t("slack.configToken.needs_reentry")
          : t("slack.steps.tokenBody"),
      body: owner ? (
        <StepActions>
          <Button asChild>
            <RouterLink
              to="/settings/workspace/integrations/slack"
              aria-label={t("slack.steps.tokenOpen")}
            >
              {t("steps.open")}
            </RouterLink>
          </Button>
        </StepActions>
      ) : (
        <span className="text-control">{t("slack.configToken.askAdmin")}</span>
      ),
    },
    // Only for an agent that is off; nearly all are on by now.
    ...(active || made
      ? []
      : [
          {
            id: "on",
            title: t("slack.steps.on"),
            finished: false,
            description: t("slack.steps.onBody"),
            body: (
              <StepActions>
                <Button asChild>
                  <RouterLink
                    to="/agents/$id"
                    params={{ id: agentId }}
                    search={{}}
                    aria-label={t("slack.steps.onOpen")}
                  >
                    {t("steps.open")}
                  </RouterLink>
                </Button>
              </StepActions>
            ),
          },
        ]),
    {
      id: "install",
      title: t("slack.steps.install"),
      finished: installed,
      value: t("slack.appName", { name }),
      description: t("slack.installHint"),
      body: record?.uncertain ? (
        <SlackAppCutShort slack={slack} name={name} />
      ) : (
        <>
          <StepActions>
            <Button
              type="button"
              disabled={busy || pending || Boolean(slack.readError)}
              once={true}
              busy={connect.isPending && t("slack.working")}
              aria-label={
                connect.isPending
                  ? undefined
                  : t(record ? "slack.install" : "slack.createInstall")
              }
              onClick={() => connect.mutate()}
            >
              {t("steps.install")}
              <ExternalLink aria-hidden="true" className="size-3.5" />
            </Button>
          </StepActions>
          {connect.error ? (
            <RefusalNote>{slackFailure(connect.error, t)}</RefusalNote>
          ) : null}
        </>
      ),
    },
    {
      id: "events",
      title: t("slack.steps.events"),
      finished: checked,
      value: t("workspace.tokenActive"),
      description:
        events?.state === "failed" ? (
          <span className="text-(color:--werft-tone-danger-fg)">
            {t("slack.steps.eventsFailed")}
          </span>
        ) : (
          t("slack.steps.eventsWait")
        ),
      body: (
        <>
          {/* A server that cannot compute the address has none to send. */}
          {address === null ? null : (
            <StepActions>
              <Button
                type="button"
                variant="outline"
                disabled={busy || pending}
                busy={recheck.isPending && t("slack.working")}
                // The app's row below rechecks too, and says its own result.
                onClick={() => recheck.mutate("channels")}
              >
                {t("slack.eventsUrl.recheck")}
              </Button>
            </StepActions>
          )}
          {unverified === null ? null : (
            <div className="text-description text-muted-foreground">
              {t(
                address === null
                  ? "slack.channelsLocked.body"
                  : "slack.channelsLocked.bodyRecheck",
              )}{" "}
              <Link
                href={eventSubscriptionsUrl(unverified)}
                target="_blank"
                newTabLabel={t("slack.newTab")}
                underline="always"
              >
                {t("slack.channelsLocked.open")}
              </Link>
            </div>
          )}
          <RecheckResult slack={slack} site="channels" />
          {rechecked}
        </>
      ),
    },
    {
      id: "home",
      title: t("slack.steps.homeTitle"),
      finished: false,
      // No channel hears the bot while Slack has yet to check the address; a
      // check that failed stops nobody from picking one.
      early: installed && unverified === null,
      description: t("slack.steps.home"),
      body: (
        <>
          {checked ? rechecked : null}
          <SlackChannels
            agentId={agentId}
            invite={invite}
            notify={notify}
            homeStep
            slack={slack}
            asStep
          />
        </>
      ),
    },
  ];
  const now = all.findIndex((step) => !step.finished);
  return (
    <div>
      {/* An app that is there has a row below, which says this. */}
      {record ? null : <Outcome slack={slack} at="app" />}
      <Steps
        completedLabel={t("common.done")}
        nowLabel={t("steps.now")}
        items={all.map(({ finished, value, early, ...step }, at) =>
          at === now || (early && !finished)
            ? { ...step, state: at === now ? "now" : "open" }
            : {
                id: step.id,
                title: step.title,
                state: finished ? "done" : "todo",
                description: finished ? value : undefined,
              },
        )}
      />
    </div>
  );
}

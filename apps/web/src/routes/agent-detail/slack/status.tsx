import { Link as RouterLink } from "@tanstack/react-router";
import {
  Button,
  Code,
  FieldError,
  IntegrationHeader,
  Link,
  MoreLink,
  Skeleton,
  StatusText,
} from "@werft-ai/ui";
import { ExternalLink } from "lucide-react";
import { type ReactNode, useId } from "react";
import { SlackMark } from "../../../components/brand-marks.tsx";
import { LoadFailure } from "../../../components/load-failure.tsx";
import {
  SLACK_APPROVALS_PATH,
  SlackApprovalBanner,
  slackFeatureNames,
} from "../../../components/slack-approvals.tsx";
import { useI18n } from "../../../i18n/i18n.tsx";
import type { SlackApp } from "./actions.ts";
import { SlackWarnings } from "./parts.tsx";
import {
  useSlackBindings,
  useSlackChannelNames,
  useSlackChannels,
  useSlackHome,
} from "./queries.ts";
import {
  SECTION,
  SECTION_TARGET,
  STATE_DOT,
  slackFailure,
  slackReason,
  slackState,
} from "./shared.ts";

/**
 * The tab's Slack card, as on App integrations > Slack: the mark, then this
 * agent's state, bot, home channel and one-to-one conversations at a glance,
 * then what stops it from working.
 */
export function SlackHeader({
  agentId,
  slack,
  manages,
  connected,
  dmEnabled,
}: {
  readonly agentId: string;
  readonly slack: SlackApp;
  readonly manages: boolean;
  /** Installed, now or earlier in this visit: the home and DM mean something. */
  readonly connected: boolean;
  readonly dmEnabled: boolean;
}) {
  const { t } = useI18n();
  const titleId = useId();
  const { app, identities, identity, record } = slack;
  const bindings = useSlackBindings(agentId);
  const home = bindings.data?.items.find((row) => row.home);
  // The app's whole list is its managers' to read; anyone else has the one
  // name alone, from the same read as `homeInfo`.
  const channels = useSlackChannels(agentId, "", connected && manages);
  const named = useSlackChannelNames(
    agentId,
    home?.external_surface_id ? [home.external_surface_id] : [],
    connected,
  );
  const homeInfo = useSlackHome(agentId, home, connected);
  const homeName =
    channels.data?.pages
      .flatMap((page) => page.items)
      .find((channel) => channel.id === home?.external_surface_id)?.name ??
    (homeInfo?.state === "known" ? homeInfo.name : undefined);
  // The home may be one of the private channels this reader is only counted.
  const homeUntold = !home && (bindings.data?.hidden_private_channels ?? 0) > 0;
  const bindingsLost = bindings.isError && !bindings.data;
  // Only the first placeholder in reading order says it is loading.
  const placeholder = (spoken: boolean) => (
    <Skeleton
      className="h-4 w-20"
      {...(spoken
        ? { label: t("status.loading.title") }
        : { decorative: true })}
    />
  );
  const reads = connected ? [app, identities, bindings] : [app, identities];
  const failed = reads.filter((read) => read.isError);
  const error = failed[0]?.error ?? null;
  const retry = () => {
    for (const read of failed) void read.refetch();
  };
  const state = slackState(error, identity, record);
  // At most one reason sessions would fail, after any token issuer change.
  const warnings = manages ? (app.data?.warnings ?? []) : [];
  // GitHub's summary line: "label value" pairs between middle dots.
  const item = (label: string, value: ReactNode, first = false) => (
    <span className="inline-flex items-center gap-1.5">
      {first ? null : <span aria-hidden="true">·</span>}
      <span className="whitespace-nowrap">{label}</span>
      <span>{value}</span>
    </span>
  );
  const summary = (
    <span className="flex flex-wrap items-center gap-x-1.5">
      {item(
        t("slack.botId"),
        <Code>{identity?.bot_user_id ?? "—"}</Code>,
        true,
      )}
      {connected
        ? item(
            t("slack.homeChannel"),
            bindings.isPending ||
              (home && (manages ? channels : named).isPending)
              ? placeholder(!app.isPending)
              : bindingsLost || homeUntold
                ? "—"
                : homeName
                  ? homeInfo?.archived
                    ? t("slack.archivedChannel", { name: homeName })
                    : `#${homeName}`
                  : home?.external_surface_id
                    ? t(
                        home.surface_kind === "private_channel"
                          ? "slack.privateChannel"
                          : "slack.channelId",
                        { id: home.external_surface_id },
                      )
                    : t("slack.homeUnset"),
          )
        : null}
      {connected ? (
        <span className="inline-flex items-center gap-1.5">
          <span aria-hidden="true">·</span>
          <Link asChild variant="table">
            <RouterLink
              to="/agents/$id"
              params={{ id: agentId }}
              search={{ tab: "settings" }}
              hash="set-basic"
              replace
            >
              {t("agent.conversations.dm.title")}{" "}
              {t(
                dmEnabled !== false
                  ? "agent.conversations.dm.on"
                  : "agent.conversations.dm.off",
              )}
            </RouterLink>
          </Link>
        </span>
      ) : null}
    </span>
  );
  return (
    <section
      id={SECTION.slack}
      tabIndex={-1}
      aria-labelledby={titleId}
      className={SECTION_TARGET}
    >
      <IntegrationHeader
        icon={SlackMark}
        title="Slack"
        titleId={titleId}
        status={
          app.isPending ? (
            placeholder(true)
          ) : (
            <StatusText status={STATE_DOT[state]}>
              {t(`slack.state.${state}`)}
            </StatusText>
          )
        }
        summary={summary}
      >
        {error ? (
          <LoadFailure
            error={error}
            guidance={slackReason(error, t)}
            kept={failed.every((read) => read.data !== undefined)}
            onRetry={retry}
          />
        ) : null}
        <SlackWarnings warnings={warnings} />
        {manages && slack.missingFeatures.length > 0 ? (
          <SlackApprovalBanner
            status="wait"
            label={t("slackApprovals.state.needs_approval")}
            actions={
              <>
                <MoreLink asChild size="control" arrow>
                  <RouterLink to={SLACK_APPROVALS_PATH}>
                    {t("slackApprovals.seeAll")}
                  </RouterLink>
                </MoreLink>
                <Button
                  type="button"
                  size="sm"
                  once={true}
                  disabled={slack.busy}
                  onClick={slack.approve}
                >
                  {t("slackApprovals.approve")}
                  <ExternalLink aria-hidden="true" />
                </Button>
              </>
            }
          >
            {t("slackApprovals.agentNote", {
              features: slackFeatureNames(t, slack.missingFeatures),
            })}
          </SlackApprovalBanner>
        ) : null}
        {slack.approveError ? (
          <FieldError>{slackFailure(slack.approveError, t)}</FieldError>
        ) : null}
      </IntegrationHeader>
    </section>
  );
}

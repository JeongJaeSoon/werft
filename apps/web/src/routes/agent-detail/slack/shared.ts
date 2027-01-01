import type { components } from "@werft-ai/client";
import type { SlackApp } from "@werft-ai/contracts";
import {
  errorKey,
  type MessageKey,
  type Translate,
} from "../../../i18n/i18n.tsx";
import { reasonCodeOf, storeOff } from "../../workspace-slack.tsx";
import type { SharedUse } from "./channel-settings.tsx";
import type { BindingEdit } from "./save-binding.ts";

/** What a delete of an app came to in Slack, in words. */
export const appDeletedKey = (
  cleanup:
    | components["schemas"]["DeleteSlackAppResponse"]["slack_cleanup"]
    | undefined,
): MessageKey =>
  cleanup?.bot_token_unreadable
    ? "slack.deletedTokenUnreadable"
    : cleanup?.retrying
      ? "slack.deletedStillCleaning"
      : cleanup?.outcome === "failed"
        ? "slack.deletedCleanupFailed"
        : "slack.deleted";

/** The two Slack workspaces a line on `token_team_changed` names. */
export const teamsOf = (
  change: NonNullable<SlackApp["token_team_changed"]>,
) => ({ from: change.made_in_team_id, to: change.token_team_id });

/** The same, from an install that was refused for it. */
export function refusedTeams(error: unknown) {
  if (reasonCodeOf(error) !== "token_team_changed") return null;
  const { details } = error as { details: Parameters<typeof teamsOf>[0] };
  return teamsOf(details);
}

export type Binding =
  components["schemas"]["ListSlackBindingsResponse"]["items"][number];
export type BindingChange =
  | {
      /** The picker's: a channel taken into use, or made the home. */
      readonly kind: "home" | "connect";
      readonly channelId: string;
      readonly row?: undefined;
    }
  | {
      readonly kind:
        | "reaction"
        | "report"
        | "listen"
        | "account"
        | "no_home"
        | SharedUse;
      /** Only what the control changed. */
      readonly edit: BindingEdit;
      /** On a change made in a row: the row and its name, to say which one was refused. */
      readonly row?: { readonly id: string; readonly name: string };
    };

export const isLive = (row: Binding) =>
  row.status !== "left" && row.status !== "gone";

export const SECTION = {
  slack: "slack-overview",
  features: "slack-mode",
  channels: "slack-channels",
  search: "slack-search",
  judgments: "slack-judgments",
  app: "slack-app",
  danger: "slack-danger",
  /** The new-agent flow's one section. */
  advanced: "slack-advanced",
} as const;
export const SLACK_WARNING_KEY = {
  config_token_issuer_changed: {
    title: "slack.issuerChanged.title",
    body: "slack.issuerChanged.body",
  },
  repository_required: {
    title: "slack.repositoryRequired.title",
    body: "slack.repositoryRequired.body",
  },
  settings_unavailable: {
    title: "slack.settingsUnavailable.title",
    body: "slack.settingsUnavailable.body",
  },
  no_active_settings: {
    title: "slack.noActiveSettings.title",
    body: "slack.noActiveSettings.body",
  },
} as const satisfies Record<
  components["schemas"]["GetSlackAppResponse"]["warnings"][number]["code"],
  { title: MessageKey; body: MessageKey }
>;
export const SECTION_BOX =
  "flex scroll-mt-4 flex-col gap-[var(--werft-space-block)] outline-none";
/** A section the side list jumps to, clear of the sticky header. */
export const SECTION_TARGET = "scroll-mt-4 outline-none";
export const UNVERIFIED_POLL_MS = 3_000;
/** Where Slack shows, and re-checks, an app's Request URL. */
export const eventSubscriptionsUrl = (appId: string) =>
  `https://api.slack.com/apps/${encodeURIComponent(appId)}/event-subscriptions`;
/** The tone of each `slackState`, in the card and the app's row alike. */
export const STATE_DOT = {
  connected: "done",
  error: "failed",
  reinstall: "wait",
  uncertain: "wait",
  pending: "idle",
  none: "idle",
} as const satisfies Record<ReturnType<typeof slackState>, string>;
export const EVENTS_BADGE = {
  verified: "green",
  pending: "amber",
  failed: "red",
} as const;

/** Slack's own words for a failure, where the generic ones say too little. */
export function slackReason(error: unknown, t: Translate): string | undefined {
  const code = (error as { code?: string } | null)?.code ?? "INTERNAL_ERROR";
  if (code === "CONFIG_TOKEN_INVALID" || code === "SLACK_LINK_NOT_CONFIGURED")
    return t("slack.error.config");
  if (code === "SLACK_APP_CREATING") return t("slack.error.creating");
  if (code === "SLACK_APP_GONE") return t("slack.error.gone");
  if (code === "AGENT_NOT_ACTIVE") return t("slack.activateFirst");
  if (code === "SLACK_NOT_INSTALLED") return t("slack.error.notInstalled");
  if (code === "SLACK_INSTALL_DENIED") return t("slack.error.denied");
  if (code === "SLACK_INSTALL_STATE_INVALID") return t("slack.error.expired");
  const teams = refusedTeams(error);
  if (teams) return t("slack.error.teamChanged", teams);
  if (code === "SLACK_INSTALL_REJECTED" || code === "SLACK_INSTALL_CONFLICT")
    return t("slack.error.rejected");
  if (code === "CURSOR_EXPIRED") return t("slack.error.cursor");
  if (code === "BAD_REQUEST") {
    const reason = reasonCodeOf(error);
    if (reason === "slack_bot_own") return t("slack.error.botOwn");
    if (reason === "slack_bot_werft_agent")
      return t("slack.error.botWerftAgent");
    if (reason === "slack_bot_other_team") return t("slack.error.botOtherTeam");
    if (reason === "slack_bot_unknown") return t("slack.error.botUnknown");
    if (reason === "external_shared_channel")
      return t("agentSlack.listen.sharedOnly");
    if (reason === "channel_not_shared") return t("sharedChannels.notShared");
    if (reason === "sharing_unknown")
      return t("slack.agentAccount.sharingUnknown");
    if (reason === "workspace_off") return t("sharedChannels.workspaceOff");
  }
  if (
    code === "REVISION_CONFLICT" &&
    reasonCodeOf(error) === "conversation_runtime_missing"
  )
    return t("slack.proactive.unavailable");
  if (storeOff(error)) return t("workspace.tokenStoreUnavailable");
  if (code === "BACKEND_UNAVAILABLE") {
    const reason = reasonCodeOf(error);
    if (reason === "slack_refused") {
      const slack = (error as { details?: { slack_error?: unknown } }).details
        ?.slack_error;
      return t("slack.error.refused", {
        code: typeof slack === "string" ? slack : "unknown",
      });
    }
    if (reason === "console_origin_unset")
      return t("slack.error.consoleOrigin");
    if (reason === "events_url_unset") return t("slack.error.eventsUrl");
    if (reason === "slack_no_answer") return t("slack.error.noAnswer");
    // A cause this screen has no words for: a retry cannot help, so name the
    // code instead of "try again shortly".
    if ((error as { retryable?: unknown }).retryable === false)
      return t("slack.error.unknown", { code: reason ?? code });
  }
  return undefined;
}

export function slackFailure(error: unknown, t: Translate): string {
  const code = (error as { code?: string } | null)?.code ?? "INTERNAL_ERROR";
  return slackReason(error, t) ?? t(errorKey(code));
}

export function slackState(
  error: unknown,
  identity: object | undefined,
  record:
    | {
        readonly uncertain?: boolean | undefined;
        readonly secrets: { readonly slack_bot_token: { configured: boolean } };
      }
    | null
    | undefined,
) {
  return error
    ? "error"
    : identity
      ? "connected"
      : record?.secrets.slack_bot_token.configured
        ? "reinstall"
        : record?.uncertain
          ? "uncertain"
          : record
            ? "pending"
            : "none";
}

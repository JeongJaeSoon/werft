import type { UserLocale } from "../access-control/auth.ts";
import type {
  AuthorizationDecision,
  AuthorizationReason,
} from "../access-control/authorization-requests.ts";
import type { SlackSurfaceAction } from "../agents/surfaces.ts";
import { LINE_PARTS } from "../notices/parts.ts";
import {
  SLACK_MESSAGE_NAMES,
  type SlackNoticeMessage,
  slackLineWords,
} from "../notices/slack-lines.ts";
import {
  type NamedAdmins,
  namedAdminsText,
  withNamedAdmins,
} from "./budget.ts";
import { SESSION_STATE_WORDS, type SessionState } from "./session-state.ts";

export type SlackNoticeWord = SlackNoticeMessage | keyof typeof LINE_PARTS;

const messagesIn = (locale: UserLocale) =>
  Object.fromEntries([
    ...SLACK_MESSAGE_NAMES.map((name) => [name, slackLineWords(name)[locale]]),
    ...Object.entries(LINE_PARTS).map(([name, text]) => [name, text[locale]]),
  ]) as Readonly<Record<SlackNoticeWord, string>>;

/** The words of each line and part that has one wording (`SLACK_LINES`). */
export const SLACK_NOTICE_MESSAGES: Readonly<
  Record<UserLocale, Readonly<Record<SlackNoticeWord, string>>>
> = { ko: messagesIn("ko"), en: messagesIn("en"), ja: messagesIn("ja") };

// Every refusal has a notice, so a new reason code cannot reach Slack as
// silence. A missing right reads differently for whoever pressed approve.
const NOTICE_FOR: Record<
  Exclude<AuthorizationReason, "ok">,
  SlackNoticeMessage | "noRight"
> = {
  unlinked: "connect",
  // Linking again is what clears a link that went stale.
  stale_link: "connect",
  role: "noRight",
  restricted_by_policy: "restrictedByAdmin",
  surface_ceiling: "noRight",
  surface_mismatch: "pressMismatch",
  shared_channel_off: "sharedChannelOff",
  agent_ceiling: "noRight",
  agent_private: "noRight",
  caller_limited: "noRight",
  disabled: "noRight",
  guest_disabled: "guestDisabled",
  // Slack's own events name the kind, so these are never told there.
  slack_account_unconfirmed: "noRight",
  slack_account_unreadable: "noRight",
  member_approval_only: "memberApprovalOnly",
  lasting_choice: "lastingChoice",
  code_channel_only: "codeChannelOnly",
  external_user: "membersOnly",
  not_found: "outOfShare",
  // Slack has no field for a reason, so a reason-gated action is out of reach.
  justification_required: "noRight",
  // No decision gives it any more; a stored one is told as any failure.
  credential_unbound: "failed",
  self_approval: "noRight",
  // A key's refusal: no key acts on Slack, and it reads as not_found.
  private_channel_key: "outOfShare",
  cleaned_up: "outOfShare",
  share_view_only: "workViewOnly",
  conversation_hidden: "outOfShare",
  // Member and key rules: decided on the web, never for a Slack action.
  self_protected: "noRight",
  primary_owner: "noRight",
  last_owner: "noRight",
  last_admin: "noRight",
  emergency_admin: "noRight",
  emergency_login: "noRight",
  scope_not_grantable: "noRight",
  // A skill version's review: decided on the web only.
  self_review: "noRight",
  // Conversation posts: judged on the web only until Slack opens them.
  conversation_archived: "noRight",
  listening_off: "noRight",
  // A member's turn-on of a stopped channel: decided on the web only.
  not_private_channel: "noRight",
  not_channel_member: "noRight",
  channel_member_unconfirmed: "noRight",
  // Access decisions: a person whose basis is missing or no longer valid
  // gets it back by linking again; the rest read as a missing right, and a
  // policy or membership that could not be read as a passing failure.
  requester_unresolved: "connect",
  requester_revoked: "connect",
  access_policy_denied: "noRight",
  personal_scope_unavailable: "noRight",
  personal_connection_unavailable: "noRight",
  delivery_audience_outside: "noRight",
  access_policy_unavailable: "failed",
  membership_stale: "failed",
  no_requester: "failed",
  error: "failed",
};

/** A notice before its reader is known: the words come in their language. */
export type SlackNotice = {
  message: SlackNoticeMessage;
  /** What the session is at, said before the message in the console's word. */
  state?: SessionState;
  /** What a message's `{count}` stands for. */
  count?: number;
  /** What a message's `{time}` stands for, as a Slack date. */
  time?: Date;
  /** What a message's `{admins}` stands for. */
  admins?: NamedAdmins;
  /** The Slack channel a message's `{channel}` names, by its id. */
  channel?: string;
  /** A console page the line points to: where the person links their Slack account, or the agent list. */
  link_url?: string;
};

/** Words said after a notice's own. */
export type SlackNoticePart = Omit<SlackNotice, "message"> & {
  message: SlackNoticeWord;
};

// A name is its owner's own words: it must not read as a mention or a link.
export const slackEscaped = (text: string) =>
  text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");

/** A Slack date each reader sees in their own time zone, UTC where Slack cannot. */
export function slackDateTime(at: Date): string {
  const seconds = Math.floor(at.getTime() / 1000);
  const fallback = `${at.toISOString().slice(0, 16).replace("T", " ")} UTC`;
  return `<!date^${seconds}^{date_short_pretty} {time}|${fallback}>`;
}

/** A notice's words in one language, its `{count}`, `{time}`, `{channel}` and `{admins}` filled in. */
export function slackNoticeText(
  locale: UserLocale,
  notice: SlackNoticePart,
): string {
  let text = withNamedAdmins(
    SLACK_NOTICE_MESSAGES[locale][notice.message],
    slackEscaped(namedAdminsText(locale, notice.admins)),
  );
  if (notice.count !== undefined) {
    text = text.replaceAll("{count}", String(notice.count));
  }
  if (notice.channel !== undefined) {
    text = text.replaceAll("{channel}", `<#${notice.channel}>`);
  }
  if (notice.time !== undefined) {
    if (Number.isNaN(notice.time.getTime())) {
      throw new RangeError("time must be a valid date");
    }
    text = text.replaceAll("{time}", slackDateTime(notice.time));
  }
  return notice.state === undefined
    ? text
    : `*${SESSION_STATE_WORDS[locale][notice.state]}* · ${text}`;
}

/**
 * The notice for a decision, or null when there is nothing to tell: an
 * allow, or a redact, whose summary and web link the channel shows instead.
 */
export function slackNoticeFor(
  decision: Pick<AuthorizationDecision, "outcome" | "reason_code">,
  action: SlackSurfaceAction,
  /** `dm`: it was asked in a DM, where no channel is to be spoken of. */
  links: { connectUrl: string; dm?: boolean },
): SlackNotice | null {
  if (decision.outcome !== "deny" || decision.reason_code === "ok") {
    return null;
  }
  const key = NOTICE_FOR[decision.reason_code];
  if (key === "connect") {
    return { message: "connect", link_url: links.connectUrl };
  }
  if (key === "noRight") {
    return {
      message:
        action === "session.approve"
          ? "noApproveRight"
          : links.dm
            ? "noUseRight"
            : "noRequestRight",
    };
  }
  return { message: key };
}
const CALLER_LIMITED_NOTICE = {
  repository: "callerLimitedRepository",
  credential: "callerLimitedCredential",
  mcp_server: "callerLimitedMcpServer",
  tool: "callerLimitedTool",
} as const;

/** The line of a session refused by a limit on whoever asked for it. */
export function callerLimitedMessage(details: unknown) {
  const dimension = (details as { dimension?: unknown } | null)?.dimension;
  return CALLER_LIMITED_NOTICE[
    typeof dimension === "string" && dimension in CALLER_LIMITED_NOTICE
      ? (dimension as keyof typeof CALLER_LIMITED_NOTICE)
      : "tool"
  ];
}

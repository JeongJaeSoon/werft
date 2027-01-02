import type { UserLocale } from "../access-control/auth.ts";
import type {
  AuthorizationDecision,
  AuthorizationReason,
} from "../access-control/authorization-requests.ts";
import type { SlackSurfaceAction } from "../agents/surfaces.ts";
import {
  type NamedAdmins,
  namedAdminsText,
  withNamedAdmins,
} from "./budget.ts";
import { SESSION_STATE_WORDS, type SessionState } from "./session-state.ts";
import { SLACK_ACCOUNT_ASK_NOTICES } from "./slack-account-ask-notices.ts";
import { SLACK_ADDRESS_ASK_NOTICES } from "./slack-address-ask-notices.ts";
import { SLACK_APPROVAL_NOTICES } from "./slack-approval-notices.ts";
import { AGENT_BUDGET_NOTICE_MESSAGES } from "./slack-budget-notices.ts";
import { SLACK_CHANNEL_STATE_NOTICES } from "./slack-channel-state-notices.ts";
import { SLACK_CLEANUP_NOTICES } from "./slack-cleanup-notices.ts";
import { SLACK_CODE_CHANNEL_NOTICES } from "./slack-code-channel-notices.ts";
import { SLACK_CUT_TURN_NOTICES } from "./slack-cut-turn-notices.ts";
import { SLACK_DOCKER_BLOCK_NOTICES } from "./slack-docker-block-notices.ts";
import { SLACK_FOLLOW_UP_NOTICES } from "./slack-follow-up-notices.ts";
import { SLACK_LISTEN_NOTICES } from "./slack-listen-notices.ts";
import { SLACK_MENTION_NOTICES } from "./slack-mention-notices.ts";
import type { SlackNoticeMessage } from "./slack-notice-kinds.ts";
import { SLACK_PROPOSAL_NOTICES } from "./slack-proposal-notices.ts";
import { SLACK_REFUSAL_NOTICES } from "./slack-refusal-notices.ts";
import { SLACK_ROUTINE_CARD_NOTICES } from "./slack-routine-card-notices.ts";
import { SLACK_ROUTINE_STATE_NOTICES } from "./slack-routine-state-notices.ts";
import { SLACK_SHARED_CHANNEL_NOTICES } from "./slack-shared-channel-notices.ts";
import { SLACK_START_NOTICES } from "./slack-start-notices.ts";
import { SLACK_TASK_NOTICES } from "./slack-task-notices.ts";
import { SLACK_THREAD_NOTICES } from "./slack-thread-notices.ts";
import { SLACK_TOOL_ACCESS_NOTICES } from "./slack-tool-access-notices.ts";
import { SLACK_WORK_STATE_NOTICES } from "./slack-work-state-notices.ts";

// Product copy: plain words, no internal module names. A notice goes in the
// file of its feature, in all three languages, never here.
const SLACK_NOTICE_MESSAGES_KO = {
  ...AGENT_BUDGET_NOTICE_MESSAGES.ko,
  ...SLACK_ACCOUNT_ASK_NOTICES.ko,
  ...SLACK_ADDRESS_ASK_NOTICES.ko,
  ...SLACK_APPROVAL_NOTICES.ko,
  ...SLACK_CHANNEL_STATE_NOTICES.ko,
  ...SLACK_CLEANUP_NOTICES.ko,
  ...SLACK_CODE_CHANNEL_NOTICES.ko,
  ...SLACK_CUT_TURN_NOTICES.ko,
  ...SLACK_DOCKER_BLOCK_NOTICES.ko,
  ...SLACK_FOLLOW_UP_NOTICES.ko,
  ...SLACK_LISTEN_NOTICES.ko,
  ...SLACK_MENTION_NOTICES.ko,
  ...SLACK_PROPOSAL_NOTICES.ko,
  ...SLACK_REFUSAL_NOTICES.ko,
  ...SLACK_ROUTINE_CARD_NOTICES.ko,
  ...SLACK_ROUTINE_STATE_NOTICES.ko,
  ...SLACK_SHARED_CHANNEL_NOTICES.ko,
  ...SLACK_START_NOTICES.ko,
  ...SLACK_TASK_NOTICES.ko,
  ...SLACK_THREAD_NOTICES.ko,
  ...SLACK_TOOL_ACCESS_NOTICES.ko,
  ...SLACK_WORK_STATE_NOTICES.ko,
};

export type SlackNoticeWord = keyof typeof SLACK_NOTICE_MESSAGES_KO;

export const SLACK_NOTICE_MESSAGES: Readonly<
  Record<UserLocale, Readonly<Record<SlackNoticeWord, string>>>
> = {
  ko: SLACK_NOTICE_MESSAGES_KO,
  ja: {
    ...AGENT_BUDGET_NOTICE_MESSAGES.ja,
    ...SLACK_ACCOUNT_ASK_NOTICES.ja,
    ...SLACK_ADDRESS_ASK_NOTICES.ja,
    ...SLACK_APPROVAL_NOTICES.ja,
    ...SLACK_CHANNEL_STATE_NOTICES.ja,
    ...SLACK_CLEANUP_NOTICES.ja,
    ...SLACK_CODE_CHANNEL_NOTICES.ja,
    ...SLACK_CUT_TURN_NOTICES.ja,
    ...SLACK_DOCKER_BLOCK_NOTICES.ja,
    ...SLACK_FOLLOW_UP_NOTICES.ja,
    ...SLACK_LISTEN_NOTICES.ja,
    ...SLACK_MENTION_NOTICES.ja,
    ...SLACK_PROPOSAL_NOTICES.ja,
    ...SLACK_REFUSAL_NOTICES.ja,
    ...SLACK_ROUTINE_CARD_NOTICES.ja,
    ...SLACK_ROUTINE_STATE_NOTICES.ja,
    ...SLACK_SHARED_CHANNEL_NOTICES.ja,
    ...SLACK_START_NOTICES.ja,
    ...SLACK_TASK_NOTICES.ja,
    ...SLACK_THREAD_NOTICES.ja,
    ...SLACK_TOOL_ACCESS_NOTICES.ja,
    ...SLACK_WORK_STATE_NOTICES.ja,
  },
  en: {
    ...AGENT_BUDGET_NOTICE_MESSAGES.en,
    ...SLACK_ACCOUNT_ASK_NOTICES.en,
    ...SLACK_ADDRESS_ASK_NOTICES.en,
    ...SLACK_APPROVAL_NOTICES.en,
    ...SLACK_CHANNEL_STATE_NOTICES.en,
    ...SLACK_CLEANUP_NOTICES.en,
    ...SLACK_CODE_CHANNEL_NOTICES.en,
    ...SLACK_CUT_TURN_NOTICES.en,
    ...SLACK_DOCKER_BLOCK_NOTICES.en,
    ...SLACK_FOLLOW_UP_NOTICES.en,
    ...SLACK_LISTEN_NOTICES.en,
    ...SLACK_MENTION_NOTICES.en,
    ...SLACK_PROPOSAL_NOTICES.en,
    ...SLACK_REFUSAL_NOTICES.en,
    ...SLACK_ROUTINE_CARD_NOTICES.en,
    ...SLACK_ROUTINE_STATE_NOTICES.en,
    ...SLACK_SHARED_CHANNEL_NOTICES.en,
    ...SLACK_START_NOTICES.en,
    ...SLACK_TASK_NOTICES.en,
    ...SLACK_THREAD_NOTICES.en,
    ...SLACK_TOOL_ACCESS_NOTICES.en,
    ...SLACK_WORK_STATE_NOTICES.en,
  },
};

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
  credential_unbound: "credentialUnbound",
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
  if (key === "workViewOnly" && action === "session.approve") {
    return { message: "answerViewOnly" };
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

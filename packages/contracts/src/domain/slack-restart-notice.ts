import type { UserLocale } from "../access-control/auth.ts";
import { slackLineText } from "../notices/slack-lines.ts";
import type { RearmBlock, RearmType } from "../waits/wait-words.ts";
import type { SlackSaid } from "./slack-notice-kinds.ts";
import {
  namingTarget,
  slackDate,
  type WaitNoticeSubject,
} from "./slack-wait-notice.ts";

/** One thing a restart ended, as the thread's line of it lists it. */
export type SlackRestartedItem = {
  id: string;
  type: RearmType;
  /** The end date of a wait, the time of a follow-up or of a wait for one. */
  until: Date;
  block: RearmBlock | null;
  /** Null for a follow-up. */
  target: Omit<WaitNoticeSubject, "expiresAt"> | null;
};

/** What came of a press of [Wait again]. */
export type SlackRearmResult =
  | "armed"
  | RearmBlock
  | "closed"
  | "unlinked"
  | "refused"
  | "unavailable";

export const SLACK_RESTART_MESSAGES: Readonly<
  Record<
    UserLocale,
    {
      wait: Readonly<Record<WaitNoticeSubject["kind"], string>>;
      followUp: string;
      again: string;
    }
  >
> = {
  ko: {
    wait: {
      pr_checks: "{pr} · CI가 끝나면 · {until}까지",
      pr_review: "{pr} · 리뷰가 달리면 · {until}까지",
      pr_merged: "{pr} · 병합되면 · {until}까지",
      slack_reply: "스레드에 답글이 오면 · {until}까지",
      time: "한 번 다시 보기 · {until}",
    },
    followUp: "스레드 다시 확인 · {until}",
    again: "다시 걸기",
  },
  ja: {
    wait: {
      pr_checks: "{pr} · CIが終わったら · {until}まで",
      pr_review: "{pr} · レビューが付いたら · {until}まで",
      pr_merged: "{pr} · マージされたら · {until}まで",
      slack_reply: "スレッドに返信が来たら · {until}まで",
      time: "一度だけの見直し · {until}",
    },
    followUp: "スレッドをもう一度確認 · {until}",
    again: "もう一度待つ",
  },
  en: {
    wait: {
      pr_checks: "{pr} · when CI finishes · until {until}",
      pr_review: "{pr} · when a review comes in · until {until}",
      pr_merged: "{pr} · when it merges · until {until}",
      slack_reply: "When someone replies in the thread · until {until}",
      time: "One-time follow-up · {until}",
    },
    followUp: "Check the thread again · {until}",
    again: "Wait again",
  },
};

/**
 * Why an item was not armed again, as the presser alone is told it and as the
 * end of its line; null for one that was, whose line shows that it waits.
 */
export function slackRearmSaid(
  locale: UserLocale,
  result: Exclude<SlackRearmResult, "armed">,
): SlackSaid;
export function slackRearmSaid(
  locale: UserLocale,
  result: SlackRearmResult,
): SlackSaid | null;
export function slackRearmSaid(
  locale: UserLocale,
  result: SlackRearmResult,
): SlackSaid | null {
  switch (result) {
    case "armed":
      return null;
    case "taken":
    case "rearmed": {
      const tells = "restart.under_way";
      return { tells, text: slackLineText(locale, tells, {}, result) };
    }
    case "unlinked": {
      const tells = "restart.link_first";
      return { tells, text: slackLineText(locale, tells, {}) };
    }
    default: {
      const tells = "restart.not_put_back";
      return { tells, text: slackLineText(locale, tells, {}, result) };
    }
  }
}

/** The item's own words, before any reason it cannot be armed again. */
export function slackRestartedItemText(
  locale: UserLocale,
  { target, until }: Pick<SlackRestartedItem, "target" | "until">,
): string {
  const messages = SLACK_RESTART_MESSAGES[locale];
  return target === null
    ? messages.followUp.replaceAll("{until}", slackDate(until, "time"))
    : namingTarget(locale, target, messages.wait[target.kind]).replaceAll(
        "{until}",
        slackDate(until, target.kind === "time" ? "time" : undefined),
      );
}

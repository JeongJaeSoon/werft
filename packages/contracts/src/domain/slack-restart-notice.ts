import type { UserLocale } from "../access-control/auth.ts";
import type { RearmBlock, RearmType } from "../waits/wait-words.ts";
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
      /** What the presser alone is told; a block's also ends its line. */
      told: Readonly<Record<SlackRearmResult, string>>;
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
    told: {
      armed: "다시 걸었어요.",
      rearmed: "다시 걸었어요.",
      past: "기한이 지나 다시 걸 수 없어요.",
      pull_request_closed: "이미 병합되거나 닫힌 PR이라 다시 걸 수 없어요.",
      taken: "같은 것을 이미 기다리고 있어요.",
      note_deleted: "이어서 할 일을 적은 메모가 지워져 다시 걸 수 없어요.",
      closed: "작업이 닫혀 다시 걸 수 없어요.",
      unlinked:
        "Slack 계정을 연결한 사람만 다시 걸 수 있어요. 계정을 연결한 뒤 다시 눌러 주세요",
      refused: "이 작업에 글을 쓸 수 있는 사람만 다시 걸 수 있어요.",
      unavailable: "지금은 다시 걸지 못했어요. 잠시 뒤 다시 눌러 주세요",
    },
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
    told: {
      armed: "もう一度待ちます。",
      rearmed: "もう一度待っています。",
      past: "期限が過ぎたため、もう一度待つことはできません。",
      pull_request_closed:
        "すでにマージまたはクローズされたPRのため、もう一度待つことはできません。",
      taken: "同じものをすでに待っています。",
      note_deleted:
        "続きの作業を書いたメモが削除されたため、もう一度待つことはできません。",
      closed: "作業が閉じているため、もう一度待つことはできません。",
      unlinked:
        "Slackアカウントを連携した人だけが押せます。アカウントを連携してからもう一度押してください",
      refused: "この作業に書き込める人だけが押せます。",
      unavailable:
        "今はもう一度待つことができませんでした。しばらくしてからもう一度押してください",
    },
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
    told: {
      armed: "Waiting for it again.",
      rearmed: "Waiting for it again.",
      past: "Its time has passed, so it can't be waited for again.",
      pull_request_closed:
        "The pull request is already merged or closed, so there is nothing to wait for.",
      taken: "The same thing is being waited for already.",
      note_deleted:
        "The note of what to do next was deleted, so it can't be waited for again.",
      closed: "The task is closed, so it can't wait for anything.",
      unlinked:
        "Only people with a linked Slack account can do this. Link your account, then press it again",
      refused: "Only people who can write to this task can do this.",
      unavailable: "This didn't work right now. Press it again in a moment",
    },
  },
};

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

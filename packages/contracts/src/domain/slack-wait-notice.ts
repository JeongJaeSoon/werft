import type { UserLocale } from "../access-control/auth.ts";
import type { WaitHeldReason, WaitTargetKind } from "../waits/wait-words.ts";

/** The wait a line is about: a pull request's, and until when it waits. */
export type WaitNoticeSubject = {
  kind: Exclude<WaitTargetKind, "slack_reply">;
  /** Null while the session's own pull request is still to be opened. */
  pullRequestNumber: number | null;
  expiresAt: Date;
};

/**
 * A line Werft posts about a wait in the thread it was armed in: `armed`,
 * which carries [Turn off]; `held`, it stopped; `resumed`, the budget it was
 * held for opened; `expired`, its end date passed, `while` it still waited,
 * for its pull request to open or for what comes after, was held for the
 * budget, had something it had not carried on from, or could not carry on
 * from as the provider refuses its model connection, which members alone may
 * read; and `asker_gone`, the person it was for may no longer give the agent
 * work.
 */
export type WaitNotice =
  | { is: "armed" }
  | { is: "held"; reason: WaitHeldReason }
  | { is: "resumed"; heldAt: Date; now: Date }
  | {
      is: "expired";
      while: "waiting" | "not_opened" | "unfinished" | "connection";
    }
  | { is: "expired"; while: "budget"; heldAt: Date }
  | { is: "asker_gone" };

/** What came of a press of [Turn off]. */
export type WaitTurnOffResult =
  | "turned_off"
  | "already_ended"
  | "unlinked"
  | "refused"
  | "unavailable";

type ByTarget = Readonly<Record<WaitNoticeSubject["kind"], string>>;

export const SLACK_WAIT_MESSAGES: Readonly<
  Record<
    UserLocale,
    {
      armed: ByTarget;
      held: Readonly<Record<WaitHeldReason, string>>;
      resumed: string;
      /** A pull request with no number yet, where the others name one. */
      newPullRequest: string;
      expired: {
        waiting: ByTarget;
        not_opened: string;
        budget: string;
        unfinished: string;
        connection: string;
      };
      askerGone: string;
      turnOff: string;
      /** What the presser of [Turn off] alone is told. */
      told: Readonly<Record<WaitTurnOffResult, string>>;
    }
  >
> = {
  ko: {
    armed: {
      pr_checks: "{pr}의 CI가 끝나면 이어서 할게요. {until}까지 기다려요.",
      pr_review: "{pr}의 리뷰가 오면 이어서 할게요. {until}까지 기다려요.",
      pr_merged: "{pr}의 머지가 끝나면 이어서 할게요. {until}까지 기다려요.",
    },
    held: {
      same_failure:
        "같은 실패가 세 번 이어져 {pr} 일을 멈췄어요. 이 스레드에 글을 쓰면 {until}까지 이어서 해요.",
      budget:
        "이번 달 에이전트 예산이 부족해 {pr} 일을 멈췄어요. 예산이 다시 열리면 {until}까지 이어서 해요. 워크스페이스 어드민에게 월 예산을 올려 달라고 해 주세요.",
      work_stopped:
        "작업이 멈춰 있어 {pr} 일을 이어서 하지 못했어요. 작업이 다시 이어지면 {until}까지 이어서 해요.",
    },
    newPullRequest: "새 PR",
    resumed: "{held} 예산 부족으로 멈췄다가 {now} 예산이 열려 이어서 해요.",
    expired: {
      waiting: {
        pr_checks:
          "{until}까지 {pr}의 CI가 끝나지 않아서 그만 기다려요. 더 기다리려면 말해 주세요.",
        pr_review:
          "{until}까지 {pr}의 리뷰가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
        pr_merged:
          "{until}까지 {pr}의 머지가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
      },
      not_opened:
        "{until}까지 PR이 열리지 않아 그만 기다려요. 더 기다리려면 말해 주세요.",
      budget:
        "{held}부터 예산이 없어 멈춰 있다가 {until} 끝나는 날이 지나 {pr} 일을 그만 기다려요. 이어 가려면 워크스페이스 어드민에게 월 예산을 올려 달라고 한 뒤 말해 주세요.",
      unfinished:
        "{until} 끝나는 날이 지나 {pr} 일을 이어서 하지 않아요. 이어 가려면 말해 주세요.",
      connection:
        "모델 연결에 문제가 있어 {pr} 일을 이어서 하지 못했고, {until} 끝나는 날이 지나 그만 기다려요. 이어 가려면 워크스페이스 어드민에게 알린 뒤 말해 주세요.",
    },
    askerGone:
      "요청한 사람이 이제 이 에이전트에 일을 맡길 수 없어 {pr} 일을 이어서 하지 않아요.",
    turnOff: "끄기",
    told: {
      turned_off: "껐어요. 이제 기다리지 않아요",
      already_ended: "이미 끝난 기다리기예요",
      refused:
        "여기서는 요청한 사람만 끌 수 있어요. 에이전트 관리자는 웹 콘솔에서 끌 수 있어요",
      unlinked:
        "Slack 계정을 연결한 사람만 끌 수 있어요. 웹 콘솔에서 Slack 계정을 연결해 주세요",
      unavailable: "지금은 끄지 못했어요. 잠시 뒤 다시 눌러 주세요",
    },
  },
  ja: {
    armed: {
      pr_checks: "{pr} の CI が終わったら続けます。{until} まで待ちます。",
      pr_review: "{pr} のレビューが届いたら続けます。{until} まで待ちます。",
      pr_merged: "{pr} のマージが終わったら続けます。{until} まで待ちます。",
    },
    held: {
      same_failure:
        "同じ失敗が3回続いたため、{pr} の対応を止めました。このスレッドに書き込むと、{until} まで続けます。",
      budget:
        "今月のエージェント予算が足りないため、{pr} の対応を止めました。予算が使えるようになれば、{until} まで続けます。ワークスペースの管理者に月間予算を上げてもらってください。",
      work_stopped:
        "タスクが止まっているため、{pr} の対応を続けられませんでした。タスクが再開すれば、{until} まで続けます。",
    },
    newPullRequest: "新しい PR",
    resumed:
      "{held} に予算不足で止まりましたが、{now} に予算が使えるようになったため続けます。",
    expired: {
      waiting: {
        pr_checks:
          "{until} までに {pr} の CI が終わらなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        pr_review:
          "{until} までに {pr} のレビューがなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        pr_merged:
          "{until} までに {pr} がマージされなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
      },
      not_opened:
        "{until} までに PR が作成されなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
      budget:
        "{held} から予算がなく止まっていましたが、{until} の期限を過ぎたため、{pr} を待つのをやめます。続ける場合は、ワークスペースの管理者に月間予算を上げてもらってから知らせてください。",
      unfinished:
        "{until} の期限を過ぎたため、{pr} の対応を続けません。続ける場合は知らせてください。",
      connection:
        "モデル接続に問題があり {pr} の対応を続けられないまま {until} の期限を過ぎたため、待つのをやめます。続ける場合は、ワークスペース管理者に知らせてから声をかけてください。",
    },
    askerGone:
      "依頼した人がこのエージェントに仕事を頼めなくなったため、{pr} の対応を続けません。",
    turnOff: "オフにする",
    told: {
      turned_off: "オフにしました。もう待ちません",
      already_ended: "この待機はすでに終わっています",
      refused:
        "ここでオフにできるのは依頼した人だけです。エージェント管理者はWebコンソールでオフにできます",
      unlinked:
        "オフにできるのは Slack アカウントを連携した人だけです。Webコンソールで Slack アカウントを連携してください",
      unavailable:
        "今はオフにできませんでした。しばらくしてからもう一度押してください",
    },
  },
  en: {
    armed: {
      pr_checks:
        "I'll carry on once CI finishes on {pr}. I'll wait until {until}.",
      pr_review:
        "I'll carry on once {pr} gets a review. I'll wait until {until}.",
      pr_merged: "I'll carry on once {pr} is merged. I'll wait until {until}.",
    },
    held: {
      same_failure:
        "The same failure came three times in a row, so work on {pr} has stopped. Write in this thread and it carries on, until {until}.",
      budget:
        "The agent's budget for this month ran short, so work on {pr} has stopped. It carries on if the budget opens again before {until}. Ask a workspace admin to raise its monthly budget.",
      work_stopped:
        "The task is stopped, so work on {pr} could not carry on. It does once the task goes on again, until {until}.",
    },
    newPullRequest: "the new PR",
    resumed:
      "This stopped on {held} for lack of budget. The budget opened again on {now}, so work carries on.",
    expired: {
      waiting: {
        pr_checks:
          "CI did not finish on {pr} by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        pr_review:
          "{pr} got no review by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        pr_merged:
          "{pr} was not merged by {until}, so I've stopped waiting. Tell me if I should wait longer.",
      },
      not_opened:
        "The pull request was not opened by {until}, so I've stopped waiting. Tell me if I should wait longer.",
      budget:
        "Work had been stopped since {held} for lack of budget, and the end date, {until}, has passed, so I've stopped waiting on {pr}. If you still need it, ask a workspace admin to raise its monthly budget, then tell me to carry on.",
      unfinished:
        "The end date, {until}, has passed, so work on {pr} won't carry on. Tell me to carry on if you still need it.",
      connection:
        "Work on {pr} could not carry on because of a problem with the model connection, and the end date, {until}, has passed, so I've stopped waiting. If you still need it, let a workspace admin know, then tell me to carry on.",
    },
    askerGone:
      "The person who asked can no longer give this agent work, so work on {pr} won't carry on.",
    turnOff: "Turn off",
    told: {
      turned_off: "Turned off. The agent no longer waits for this",
      already_ended: "This wait has already ended",
      refused:
        "Only the person who asked can turn this off here. The agent's admins can in the web console",
      unlinked:
        "Only people with a linked Slack account can turn this off. Link yours in the web console",
      unavailable:
        "This could not be turned off right now. Press it again in a moment",
    },
  },
};

/** A Slack date, the day alone, each reader sees in their own time zone. */
function slackDate(at: Date): string {
  const seconds = Math.floor(at.getTime() / 1000);
  return `<!date^${seconds}^{date_short}|${at.toISOString().slice(0, 10)} UTC>`;
}

function messageOf(
  locale: UserLocale,
  kind: WaitNoticeSubject["kind"],
  notice: WaitNotice,
): string {
  const messages = SLACK_WAIT_MESSAGES[locale];
  switch (notice.is) {
    case "armed":
      return messages.armed[kind];
    case "held":
      return messages.held[notice.reason];
    case "resumed":
      return messages.resumed;
    case "expired":
      return notice.while === "waiting"
        ? messages.expired.waiting[kind]
        : messages.expired[notice.while];
    case "asker_gone":
      return messages.askerGone;
  }
}

/** The line's words in one language. */
export function waitNoticeText(
  locale: UserLocale,
  subject: WaitNoticeSubject,
  notice: WaitNotice,
): string {
  let text = messageOf(locale, subject.kind, notice);
  if ("heldAt" in notice) {
    text = text.replaceAll("{held}", slackDate(notice.heldAt));
  }
  if ("now" in notice) text = text.replaceAll("{now}", slackDate(notice.now));
  const { pullRequestNumber: number } = subject;
  const pr =
    number === null
      ? SLACK_WAIT_MESSAGES[locale].newPullRequest
      : `PR #${number}`;
  return text
    .replaceAll("{pr}", pr)
    .replaceAll("{until}", slackDate(subject.expiresAt));
}

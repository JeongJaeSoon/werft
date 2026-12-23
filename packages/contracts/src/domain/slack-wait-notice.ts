import type { UserLocale } from "../access-control/auth.ts";
import type { WaitHeldReason, WaitTargetKind } from "../waits/wait-words.ts";

/** The wait a line is about: a pull request's, and until when it waits. */
export type WaitNoticeSubject = {
  kind: Exclude<WaitTargetKind, "slack_reply">;
  pullRequestNumber: number;
  expiresAt: Date;
};

/**
 * A line Werft posts about a wait in the thread it was armed in: `armed`,
 * which carries [Turn off]; `held`, it stopped; `resumed`, the budget it was
 * held for opened; `expired`, its end date passed, `while` it still waited,
 * was held for the budget, or had something it had not carried on from; and
 * `asker_gone`, the person it was for may no longer give the agent work.
 */
export type WaitNotice =
  | { is: "armed" }
  | { is: "held"; reason: WaitHeldReason }
  | { is: "resumed"; heldAt: Date; now: Date }
  | { is: "expired"; while: "waiting" | "unfinished" }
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
      expired: { waiting: ByTarget; budget: string; unfinished: string };
      askerGone: string;
      turnOff: string;
      /** What the presser of [Turn off] alone is told. */
      told: Readonly<Record<WaitTurnOffResult, string>>;
    }
  >
> = {
  ko: {
    armed: {
      pr_checks:
        "PR #{number}의 CI가 끝나면 이어서 할게요. {until}까지 기다려요.",
      pr_review:
        "PR #{number}의 리뷰가 오면 이어서 할게요. {until}까지 기다려요.",
      pr_merged:
        "PR #{number}의 머지가 끝나면 이어서 할게요. {until}까지 기다려요.",
    },
    held: {
      same_failure:
        "같은 실패가 세 번 이어져 PR #{number} 일을 멈췄어요. 이 스레드에 글을 쓰면 {until}까지 이어서 해요.",
      budget:
        "이번 달 에이전트 예산이 부족해 PR #{number} 일을 멈췄어요. 예산이 다시 열리면 {until}까지 이어서 해요. 에이전트 관리자에게 월 예산을 올려 달라고 해 주세요.",
      work_stopped:
        "작업이 멈춰 있어 PR #{number} 일을 이어서 하지 못했어요. 작업이 다시 이어지면 {until}까지 이어서 해요.",
    },
    resumed: "{held} 예산 부족으로 멈췄다가 {now} 예산이 열려 이어서 해요.",
    expired: {
      waiting: {
        pr_checks:
          "{until}까지 PR #{number}의 CI가 끝나지 않아서 그만 기다려요. 더 기다리려면 말해 주세요.",
        pr_review:
          "{until}까지 PR #{number}의 리뷰가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
        pr_merged:
          "{until}까지 PR #{number}의 머지가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
      },
      budget:
        "{held}부터 예산이 없어 멈춰 있다가 {until} 끝나는 날이 지나 PR #{number} 일을 그만 기다려요. 이어 가려면 에이전트 관리자에게 월 예산을 올려 달라고 한 뒤 말해 주세요.",
      unfinished:
        "{until} 끝나는 날이 지나 PR #{number} 일을 이어서 하지 않아요. 이어 가려면 말해 주세요.",
    },
    askerGone:
      "요청한 사람이 이제 이 에이전트에 일을 맡길 수 없어 PR #{number} 일을 이어서 하지 않아요.",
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
      pr_checks:
        "PR #{number} の CI が終わったら続けます。{until} まで待ちます。",
      pr_review:
        "PR #{number} のレビューが届いたら続けます。{until} まで待ちます。",
      pr_merged:
        "PR #{number} のマージが終わったら続けます。{until} まで待ちます。",
    },
    held: {
      same_failure:
        "同じ失敗が3回続いたため、PR #{number} の対応を止めました。このスレッドに書き込むと、{until} まで続けます。",
      budget:
        "今月のエージェント予算が足りないため、PR #{number} の対応を止めました。予算が使えるようになれば、{until} まで続けます。エージェントの管理者に月間予算を上げてもらってください。",
      work_stopped:
        "タスクが止まっているため、PR #{number} の対応を続けられませんでした。タスクが再開すれば、{until} まで続けます。",
    },
    resumed:
      "{held} に予算不足で止まりましたが、{now} に予算が使えるようになったため続けます。",
    expired: {
      waiting: {
        pr_checks:
          "{until} までに PR #{number} の CI が終わらなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        pr_review:
          "{until} までに PR #{number} のレビューがなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        pr_merged:
          "{until} までに PR #{number} がマージされなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
      },
      budget:
        "{held} から予算がなく止まっていましたが、{until} の期限を過ぎたため、PR #{number} を待つのをやめます。続ける場合は、エージェントの管理者に月間予算を上げてもらってから知らせてください。",
      unfinished:
        "{until} の期限を過ぎたため、PR #{number} の対応を続けません。続ける場合は知らせてください。",
    },
    askerGone:
      "依頼した人がこのエージェントに仕事を頼めなくなったため、PR #{number} の対応を続けません。",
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
        "I'll carry on once CI finishes on PR #{number}. I'll wait until {until}.",
      pr_review:
        "I'll carry on once PR #{number} gets a review. I'll wait until {until}.",
      pr_merged:
        "I'll carry on once PR #{number} is merged. I'll wait until {until}.",
    },
    held: {
      same_failure:
        "The same failure came three times in a row, so work on PR #{number} has stopped. Write in this thread and it carries on, until {until}.",
      budget:
        "The agent's budget for this month ran short, so work on PR #{number} has stopped. It carries on if the budget opens again before {until}. Ask the agent's admin to raise its monthly budget.",
      work_stopped:
        "The task is stopped, so work on PR #{number} could not carry on. It does once the task goes on again, until {until}.",
    },
    resumed:
      "This stopped on {held} for lack of budget. The budget opened again on {now}, so work carries on.",
    expired: {
      waiting: {
        pr_checks:
          "CI did not finish on PR #{number} by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        pr_review:
          "PR #{number} got no review by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        pr_merged:
          "PR #{number} was not merged by {until}, so I've stopped waiting. Tell me if I should wait longer.",
      },
      budget:
        "Work had been stopped since {held} for lack of budget, and the end date, {until}, has passed, so I've stopped waiting on PR #{number}. If you still need it, ask the agent's admin to raise its monthly budget, then tell me to carry on.",
      unfinished:
        "The end date, {until}, has passed, so work on PR #{number} won't carry on. Tell me to carry on if you still need it.",
    },
    askerGone:
      "The person who asked can no longer give this agent work, so work on PR #{number} won't carry on.",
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
  return text
    .replaceAll("{number}", String(subject.pullRequestNumber))
    .replaceAll("{until}", slackDate(subject.expiresAt));
}

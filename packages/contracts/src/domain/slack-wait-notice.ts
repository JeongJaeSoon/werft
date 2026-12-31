import type { UserLocale } from "../access-control/auth.ts";
import type {
  WaitHeldCause,
  WaitHeldReason,
  WaitTargetKind,
} from "../waits/wait-words.ts";
import { budgetReserveNotice } from "./slack-budget-notices.ts";
import type { SlackNoticeName } from "./slack-notice-kinds.ts";
import { SLACK_NOTICE_MESSAGES } from "./slack-notices.ts";

/** The wait a line is about, and until when it waits. */
export type WaitNoticeSubject = {
  kind: WaitTargetKind;
  /**
   * Null where the commit has none, or it is still to be opened, and for a
   * reply and a time.
   */
  pullRequestNumber: number | null;
  /** The commit whose checks it waits for. */
  commitSha?: string | null | undefined;
  /** The time it was set for; only for `time`. */
  dueAt?: Date | undefined;
  expiresAt: Date;
};

/**
 * A line Werft posts about a wait in the thread it was armed in: `armed`,
 * which carries [Turn off]; `held`, it stopped, for its turns being refused
 * the model where `cause` says of what, which outsiders are not told
 * (`withheld`); `resumed`, the budget or limit it was
 * held for opened; `expired`, its end date passed, `while` it still waited,
 * for its pull request to open or for what comes after, was held for the
 * budget or limit, had something it had not carried on from, or could not carry on
 * from as the provider refuses its model connection, which members alone may
 * read; `asker_gone`, the person it was for may no longer give the agent
 * work or go on in its session; `channel_shared`, another organization may read its thread, so the
 * line names nothing; `repository_gone`, the agent may no longer read its
 * repository; `needs_person`, what it waited for came (`seen`) and the
 * agent goes on only once a person writes; `ci_stopped`, fixes of failed
 * checks failed too often in a row, so no more is made till a person writes,
 * `asked` where a person had asked for something once checks pass; and
 * `checks_over`, checks of one commit they had asked so of kept failing.
 * `followed`: it is armed for all that is new on a session's pull request.
 */
export type WaitNotice =
  | { is: "armed"; followed?: boolean }
  | { is: "ci_stopped"; asked?: boolean }
  | { is: "checks_over" }
  | {
      is: "held";
      reason: WaitHeldReason;
      cause?: WaitHeldCause | "withheld" | null;
    }
  | { is: "resumed"; from: "budget" | "session_limit"; heldAt: Date; now: Date }
  | {
      is: "expired";
      while: "waiting" | "not_opened" | "unfinished" | "connection";
    }
  | { is: "expired"; while: "budget" | "session_limit"; heldAt: Date }
  | { is: "asker_gone" | "channel_shared" | "repository_gone" }
  | { is: "needs_person"; seen: WaitSeen };

/** What came, as far as its line says it. */
export type WaitSeen =
  | "checks"
  | "review"
  | "merged"
  | "closed"
  | "push_failed"
  | "time";

/**
 * What came of a press of [Turn off]; `turned_off_at_work`: a turn the wait
 * had started goes on to its end.
 */
export type WaitTurnOffResult =
  | "turned_off"
  | "turned_off_at_work"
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
      /** Instead of `armed.pr_review`, for a session's own pull request. */
      followed: string;
      ciStopped: string;
      /** The same where a person had asked for something once checks pass. */
      ciStoppedAsked: string;
      checksOver: string;
      held: Readonly<Record<WaitHeldReason, string>>;
      /** Instead of `held.same_failure`. */
      refused: Readonly<Record<WaitHeldCause, string>>;
      resumed: Readonly<Record<"budget" | "session_limit", string>>;
      /** A pull request with no number yet, where the others name one. */
      newPullRequest: string;
      /** For a wait for a reply, where the others name a pull request. */
      reply: string;
      /** The same for one for a time. */
      time: string;
      expired: {
        waiting: ByTarget;
        not_opened: string;
        budget: string;
        session_limit: string;
        unfinished: string;
        connection: string;
      };
      askerGone: string;
      channelShared: string;
      repositoryGone: string;
      needsPerson: Readonly<Record<WaitSeen, string>>;
      /** Of one for a time, in place of `armed`, while its work is stopped. */
      heldForWords: string;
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
      pr_merged: "{pr}의 병합이 끝나면 이어서 할게요. {until}까지 기다려요.",
      slack_reply:
        "이 스레드에 답글이 오면 이어서 할게요. {until}까지 기다려요.",
      time: "{due}에 다시 볼게요.",
    },
    followed:
      "{pr}에 리뷰가 오거나 CI가 실패하면 이어서 할게요. {until}까지 기다려요.",
    ciStopped:
      "고쳐 올려도 {pr}의 CI가 세 번 이어 실패해서 CI 고치기를 멈췄어요. 실패한 체크는 PR에 적어 둘게요. 여기에 글을 쓰면 다시 고쳐 볼게요.",
    ciStoppedAsked:
      "고쳐 올려도 {pr}의 CI가 세 번 이어 실패해서 CI 고치기를 멈췄어요. 실패한 체크는 PR에 적어 둘게요. 여기에 글을 쓰면 다시 고쳐 볼게요. CI가 통과하면 하기로 한 일(병합 등)은 더 기다리지 않아요. 고친 뒤 다시 말해 주세요.",
    checksOver:
      "{pr}의 같은 커밋에서 CI가 거듭 실패했어요. CI가 통과하면 하기로 한 일(병합 등)은 더 기다리지 않아요. 고친 뒤 다시 말해 주세요.",
    held: {
      same_failure:
        "같은 실패가 세 번 이어져 {pr} 일을 멈췄어요. 이 스레드에 글을 쓰면 {until}까지 이어서 해요.",
      budget:
        "이번 달 에이전트 예산이 부족해 {pr} 일을 멈췄어요. 예산이 다시 열리면 {until}까지 이어서 해요. 워크스페이스 오너에게 월 예산을 올려 달라고 해 주세요.",
      session_limit:
        "세션 한도에 닿아 {pr} 일을 멈췄어요. 세션 한도가 오르면 {until}까지 이어서 해요. 워크스페이스 오너에게 세션 한도를 올려 달라고 해 주세요.",
      work_stopped:
        "작업이 멈춰 있어 {pr} 일을 이어서 하지 못했어요. 작업이 다시 이어지면 {until}까지 이어서 해요.",
      emergency_stopped:
        "긴급 정지로 {pr} 일을 멈췄어요. 정지가 풀린 뒤 이 스레드에서 다시 부르면 {until}까지 이어서 해요.",
    },
    refused: {
      budget:
        "이번 달 에이전트 예산이 모자라 {pr} 일을 이어 가지 못해 멈췄어요. 워크스페이스 오너가 월 예산을 올린 뒤 이 스레드에서 다시 부르면 {until}까지 이어서 해요.",
      session_limit:
        "세션 한도에 닿아 {pr} 일을 이어 가지 못해 멈췄어요. 세션 한도를 올린 뒤 이 스레드에서 다시 부르면 {until}까지 이어서 해요.",
      unknown_price:
        "모델의 단가를 알 수 없어 {pr} 일을 이어 가지 못해 멈췄어요. 워크스페이스 오너에게 알려 주세요. 고친 뒤 이 스레드에서 다시 부르면 {until}까지 이어서 해요.",
      limits:
        "예산이나 한도에 닿아 {pr} 일을 이어 가지 못해 멈췄어요. 예산이나 한도를 올린 뒤 이 스레드에서 다시 부르면 {until}까지 이어서 해요.",
      mixed:
        "{pr} 일을 이어 가지 못해 멈췄어요. 예산이나 한도에 닿은 때도 있고, 다른 까닭으로 실패한 때도 있어요. 예산이나 한도를 확인한 뒤 이 스레드에서 다시 부르면 {until}까지 이어서 해요.",
    },
    newPullRequest: "새 PR",
    reply: "답글 뒤의",
    time: "다시 보기로 한",
    resumed: {
      budget: "{held} 예산 부족으로 멈췄다가 {now} 예산이 열려 이어서 해요.",
      session_limit:
        "{held} 세션 한도에 닿아 멈췄다가 {now} 한도가 올라 이어서 해요.",
    },
    expired: {
      waiting: {
        pr_checks:
          "{until}까지 {pr}의 CI가 끝나지 않아서 그만 기다려요. 더 기다리려면 말해 주세요.",
        pr_review:
          "{until}까지 {pr}의 리뷰가 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
        pr_merged:
          "{until}까지 {pr}의 병합이 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
        slack_reply:
          "{until}까지 이 스레드에 답글이 없어서 그만 기다려요. 더 기다리려면 말해 주세요.",
        time: "{due}에 다시 보기로 했는데 보지 못했어요. 지금 보려면 말해 주세요.",
      },
      not_opened:
        "{until}까지 PR이 열리지 않아 그만 기다려요. 더 기다리려면 말해 주세요.",
      budget:
        "{held}부터 예산이 없어 멈춰 있다가 {until} 끝나는 날이 지나 {pr} 일을 그만 기다려요. 이어 가려면 워크스페이스 오너에게 월 예산을 올려 달라고 한 뒤 말해 주세요.",
      session_limit:
        "{held}부터 세션 한도에 닿아 멈춰 있다가 {until} 끝나는 날이 지나 {pr} 일을 그만 기다려요. 이어 가려면 워크스페이스 오너에게 세션 한도를 올려 달라고 한 뒤 말해 주세요.",
      unfinished:
        "{until} 끝나는 날이 지나 {pr} 일을 이어서 하지 않아요. 이어 가려면 말해 주세요.",
      connection:
        "모델 연결에 문제가 있어 {pr} 일을 이어서 하지 못했고, {until} 끝나는 날이 지나 그만 기다려요. 이어 가려면 워크스페이스 오너에게 알린 뒤 말해 주세요.",
    },
    askerGone:
      "요청한 사람이 이 에이전트나 세션을 더 쓸 수 없어 {pr} 일을 이어서 하지 않아요.",
    channelShared:
      "이 채널을 다른 조직과 함께 쓰게 되어 여기서 기다리던 일을 끝냈어요. 우리 조직만 쓰는 채널에서 다시 말해 주세요.",
    repositoryGone:
      "저장소를 더는 읽을 수 없어 {pr} 일을 그만 기다려요. 에이전트 관리자에게 저장소 설정을 확인해 달라고 해 주세요.",
    needsPerson: {
      checks: "{pr}의 CI가 끝났어요. 여기에 글을 쓰면 이어서 해요.",
      review: "{pr}에 리뷰가 왔어요. 여기에 글을 쓰면 이어서 해요.",
      merged: "{pr}의 병합이 끝났어요. 여기에 글을 쓰면 이어서 해요.",
      closed: "{pr}: 병합하지 않고 닫혔어요. 여기에 글을 쓰면 이어서 해요.",
      push_failed:
        "{pr} 일의 push가 됐는지 알 수 없어요. 여기에 글을 쓰면 이어서 해요.",
      time: "다시 보기로 한 때가 됐어요. 여기에 글을 쓰면 이어서 해요.",
    },
    heldForWords:
      "{due} 리마인드는 멈춰 있어요. 다시 말하면 그 말과 함께 전해요.",
    turnOff: "끄기",
    told: {
      turned_off: "껐어요. 이제 기다리지 않아요",
      turned_off_at_work:
        "껐어요. 이제 기다리지 않아요. 지금 하던 일은 끝까지 해요",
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
      slack_reply: "このスレッドに返信が来たら続けます。{until} まで待ちます。",
      time: "{due} にもう一度確認します。",
    },
    followed:
      "{pr} にレビューが届くか CI が失敗したら続けます。{until} まで待ちます。",
    ciStopped:
      "直してプッシュしても {pr} の CI が3回続けて失敗したため、CI の修正を止めました。失敗したチェックは PR に書いておきます。ここに書き込むと、もう一度直してみます。",
    ciStoppedAsked:
      "直してプッシュしても {pr} の CI が3回続けて失敗したため、CI の修正を止めました。失敗したチェックは PR に書いておきます。ここに書き込むと、もう一度直してみます。CI が通ったら行う予定だったこと（マージなど）は、もう待ちません。直したあとに、もう一度知らせてください。",
    checksOver:
      "{pr} の同じコミットで CI が繰り返し失敗しました。CI が通ったら行う予定だったこと（マージなど）は、もう待ちません。直したあとに、もう一度知らせてください。",
    held: {
      same_failure:
        "同じ失敗が3回続いたため、{pr} の対応を止めました。このスレッドに書き込むと、{until} まで続けます。",
      budget:
        "今月のエージェント予算が足りないため、{pr} の対応を止めました。予算が使えるようになれば、{until} まで続けます。ワークスペースオーナーに月間予算を上げてもらってください。",
      session_limit:
        "セッションの上限に達したため、{pr} の対応を止めました。セッションの上限が上がれば、{until} まで続けます。ワークスペースオーナーにセッションの上限を上げてもらってください。",
      work_stopped:
        "タスクが止まっているため、{pr} の対応を続けられませんでした。タスクが再開すれば、{until} まで続けます。",
      emergency_stopped:
        "緊急停止により {pr} の対応を止めました。停止が解除されたあと、このスレッドでもう一度呼び出すと、{until} まで続けます。",
    },
    refused: {
      budget:
        "今月のエージェント予算が足りず、{pr} の対応を続けられなかったため止めました。ワークスペースオーナーが月間予算を上げたあと、このスレッドでもう一度呼び出すと、{until} まで続けます。",
      session_limit:
        "セッションの上限に達し、{pr} の対応を続けられなかったため止めました。セッションの上限を上げたあと、このスレッドでもう一度呼び出すと、{until} まで続けます。",
      unknown_price:
        "モデルの単価がわからず、{pr} の対応を続けられなかったため止めました。ワークスペースオーナーに知らせてください。直したあと、このスレッドでもう一度呼び出すと、{until} まで続けます。",
      limits:
        "予算または上限に達し、{pr} の対応を続けられなかったため止めました。予算または上限を上げたあと、このスレッドでもう一度呼び出すと、{until} まで続けます。",
      mixed:
        "{pr} の対応を続けられなかったため止めました。予算または上限に達した回と、別の理由で失敗した回があります。予算または上限を確認したあと、このスレッドでもう一度呼び出すと、{until} まで続けます。",
    },
    newPullRequest: "新しい PR",
    reply: "返信",
    time: "一度だけの見直し",
    resumed: {
      budget:
        "{held} に予算不足で止まりましたが、{now} に予算が使えるようになったため続けます。",
      session_limit:
        "{held} にセッションの上限に達して止まりましたが、{now} に上限が上がったため続けます。",
    },
    expired: {
      waiting: {
        pr_checks:
          "{until} までに {pr} の CI が終わらなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        pr_review:
          "{until} までに {pr} のレビューがなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        pr_merged:
          "{until} までに {pr} がマージされなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        slack_reply:
          "{until} までにこのスレッドに返信がなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
        time: "{due} にもう一度確認する予定でしたが、できませんでした。今確認する場合は知らせてください。",
      },
      not_opened:
        "{until} までに PR が作成されなかったため、待つのをやめます。さらに待つ場合は知らせてください。",
      budget:
        "{held} から予算がなく止まっていましたが、{until} の期限を過ぎたため、{pr} を待つのをやめます。続ける場合は、ワークスペースオーナーに月間予算を上げてもらってから知らせてください。",
      session_limit:
        "{held} からセッションの上限に達して止まっていましたが、{until} の期限を過ぎたため、{pr} を待つのをやめます。続ける場合は、ワークスペースオーナーにセッションの上限を上げてもらってから知らせてください。",
      unfinished:
        "{until} の期限を過ぎたため、{pr} の対応を続けません。続ける場合は知らせてください。",
      connection:
        "モデル接続に問題があり {pr} の対応を続けられないまま {until} の期限を過ぎたため、待つのをやめます。続ける場合は、ワークスペースオーナーに知らせてから声をかけてください。",
    },
    askerGone:
      "依頼した人がこのエージェントまたはセッションを使えなくなったため、{pr} の対応を続けません。",
    channelShared:
      "このチャンネルを他の組織と共有するようになったため、ここで待っていた対応を終えました。自分の組織だけが使うチャンネルで、もう一度知らせてください。",
    repositoryGone:
      "リポジトリを読めなくなったため、{pr} を待つのをやめます。エージェント管理者にリポジトリの設定を確認してもらってください。",
    needsPerson: {
      checks: "{pr} の CI が終わりました。ここに書き込むと続けます。",
      review: "{pr} にレビューが届きました。ここに書き込むと続けます。",
      merged: "{pr} がマージされました。ここに書き込むと続けます。",
      closed: "{pr} はマージされずに閉じられました。ここに書き込むと続けます。",
      push_failed:
        "{pr} のプッシュができたかどうか分かりません。ここに書き込むと続けます。",
      time: "もう一度確認する時刻になりました。ここに書き込むと続けます。",
    },
    heldForWords:
      "{due} のリマインドは停止しています。次にメッセージを送ると、一緒にエージェントへ伝えます。",
    turnOff: "オフにする",
    told: {
      turned_off: "オフにしました。もう待ちません",
      turned_off_at_work:
        "オフにしました。もう待ちません。進行中の作業は最後まで行います",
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
      slack_reply:
        "I'll carry on once someone replies in this thread. I'll wait until {until}.",
      time: "I'll look at this again on {due}.",
    },
    followed:
      "I'll carry on when {pr} gets a review or its CI fails. I'll wait until {until}.",
    ciStopped:
      "CI on {pr} failed three times in a row after my fixes, so I've stopped fixing it. I'll note the failed checks on the pull request. Write here and I'll try again.",
    ciStoppedAsked:
      "CI on {pr} failed three times in a row after my fixes, so I've stopped fixing it. I'll note the failed checks on the pull request. Write here and I'll try again. I no longer wait to do what was to follow once CI passes, such as merging. Tell me again after it is fixed.",
    checksOver:
      "CI kept failing on the same commit of {pr}. I no longer wait to do what was to follow once CI passes, such as merging. Tell me again after it is fixed.",
    held: {
      same_failure:
        "The same failure came three times in a row, so work on {pr} has stopped. Write in this thread and it carries on, until {until}.",
      budget:
        "The agent's budget for this month ran short, so work on {pr} has stopped. It carries on if the budget opens again before {until}. Ask a workspace owner to raise its monthly budget.",
      session_limit:
        "The session reached its limit, so work on {pr} has stopped. It carries on if the limit is raised before {until}. Ask a workspace owner to raise the session limit.",
      work_stopped:
        "The task is stopped, so work on {pr} could not carry on. It does once the task goes on again, until {until}.",
      emergency_stopped:
        "An emergency stop has stopped work on {pr}. Once the stop is lifted, call me again in this thread and it carries on, until {until}.",
    },
    refused: {
      budget:
        "The agent's budget for this month ran short, so work on {pr} could not carry on and has stopped. Once a workspace owner raises its monthly budget, call me again in this thread and it carries on, until {until}.",
      session_limit:
        "The session's limit was reached, so work on {pr} could not carry on and has stopped. Once the session's limit is raised, call me again in this thread and it carries on, until {until}.",
      unknown_price:
        "The model's price is not known, so work on {pr} could not carry on and has stopped. Let a workspace owner know. Once that is fixed, call me again in this thread and it carries on, until {until}.",
      limits:
        "A budget or limit was reached, so work on {pr} could not carry on and has stopped. Once the budget or limit is raised, call me again in this thread and it carries on, until {until}.",
      mixed:
        "Work on {pr} could not carry on and has stopped. At times a budget or limit was reached, and at times it failed for another reason. Check the budget or limit, then call me again in this thread and it carries on, until {until}.",
    },
    newPullRequest: "the new PR",
    reply: "the reply",
    time: "the follow-up",
    resumed: {
      budget:
        "This stopped on {held} for lack of budget. The budget opened again on {now}, so work carries on.",
      session_limit:
        "This stopped on {held} when the session reached its limit. The limit was raised on {now}, so work carries on.",
    },
    expired: {
      waiting: {
        pr_checks:
          "CI did not finish on {pr} by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        pr_review:
          "{pr} got no review by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        pr_merged:
          "{pr} was not merged by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        slack_reply:
          "No one replied in this thread by {until}, so I've stopped waiting. Tell me if I should wait longer.",
        time: "I was to look at this again on {due}, but could not. Tell me if I should look now.",
      },
      not_opened:
        "The pull request was not opened by {until}, so I've stopped waiting. Tell me if I should wait longer.",
      budget:
        "Work had been stopped since {held} for lack of budget, and the end date, {until}, has passed, so I've stopped waiting on {pr}. If you still need it, ask a workspace owner to raise its monthly budget, then tell me to carry on.",
      session_limit:
        "Work had been stopped since {held} as the session reached its limit, and the end date, {until}, has passed, so I've stopped waiting on {pr}. If you still need it, ask a workspace owner to raise the session limit, then tell me to carry on.",
      unfinished:
        "The end date, {until}, has passed, so work on {pr} won't carry on. Tell me to carry on if you still need it.",
      connection:
        "Work on {pr} could not carry on because of a problem with the model connection, and the end date, {until}, has passed, so I've stopped waiting. If you still need it, let a workspace owner know, then tell me to carry on.",
    },
    askerGone:
      "The person who asked can no longer use this agent or session, so work on {pr} won't carry on.",
    channelShared:
      "This channel is now shared with another organization, so I've stopped waiting here. Ask again in a channel only your organization uses.",
    repositoryGone:
      "I can no longer read the repository, so I've stopped waiting on {pr}. Ask an agent manager to check the repository settings.",
    needsPerson: {
      checks: "CI has finished on {pr}. Write here and I'll carry on.",
      review: "{pr} got a review. Write here and I'll carry on.",
      merged: "{pr} was merged. Write here and I'll carry on.",
      closed:
        "{pr} was closed without being merged. Write here and I'll carry on.",
      push_failed:
        "I can't tell whether the push for {pr} went through. Write here and I'll carry on.",
      time: "It's time to look at this again. Write here and I'll carry on.",
    },
    heldForWords:
      "The reminder for {due} is paused. Write again, and it goes to the agent with your message.",
    turnOff: "Turn off",
    told: {
      turned_off: "Turned off. The agent no longer waits for this",
      turned_off_at_work:
        "Turned off. The agent no longer waits for this, but finishes the work it is on",
      already_ended: "This wait has already ended",
      refused:
        "Only the person who asked can turn this off here. The agent's managers can in the web console",
      unlinked:
        "Only people with a linked Slack account can turn this off. Link yours in the web console",
      unavailable:
        "This could not be turned off right now. Press it again in a moment",
    },
  },
};

/**
 * A Slack date each reader sees in their own time zone: the day alone, or
 * with its `time`.
 */
export function slackDate(at: Date, shows?: "time"): string {
  const seconds = Math.floor(at.getTime() / 1000);
  const iso = at.toISOString();
  return shows === "time"
    ? `<!date^${seconds}^{date_short} {time}|${iso.slice(0, 16).replace("T", " ")} UTC>`
    : `<!date^${seconds}^{date_short}|${iso.slice(0, 10)} UTC>`;
}

function messageOf(
  locale: UserLocale,
  kind: WaitNoticeSubject["kind"],
  notice: WaitNotice,
): string {
  const messages = SLACK_WAIT_MESSAGES[locale];
  switch (notice.is) {
    case "armed":
      return notice.followed ? messages.followed : messages.armed[kind];
    case "ci_stopped":
      return notice.asked ? messages.ciStoppedAsked : messages.ciStopped;
    case "checks_over":
      return messages.checksOver;
    case "held":
      if (notice.cause === "withheld") {
        return SLACK_NOTICE_MESSAGES[locale][budgetReserveNotice(false)];
      }
      return notice.reason === "same_failure" && notice.cause
        ? messages.refused[notice.cause]
        : messages.held[notice.reason];
    case "resumed":
      return messages.resumed[notice.from];
    case "expired":
      return notice.while === "waiting"
        ? messages.expired.waiting[kind]
        : messages.expired[notice.while];
    case "asker_gone":
      return messages.askerGone;
    case "channel_shared":
      return messages.channelShared;
    case "repository_gone":
      return messages.repositoryGone;
    case "needs_person":
      return messages.needsPerson[notice.seen];
  }
}

/** `text` with what the wait is on in the place of `{pr}`. */
export function namingTarget(
  locale: UserLocale,
  { kind, pullRequestNumber, commitSha }: Omit<WaitNoticeSubject, "expiresAt">,
  text: string,
): string {
  const { reply, time, newPullRequest } = SLACK_WAIT_MESSAGES[locale];
  if (kind === "slack_reply" || kind === "time") {
    // Japanese spaces off a Latin name alone.
    return text.replaceAll(
      locale === "ja" ? "{pr} " : "{pr}",
      kind === "time" ? time : reply,
    );
  }
  const named =
    pullRequestNumber !== null
      ? `PR #${pullRequestNumber}`
      : commitSha
        ? `commit ${commitSha.slice(0, 7)}`
        : newPullRequest;
  return text.replaceAll("{pr}", named);
}

export function waitNoticeName(notice: WaitNotice): SlackNoticeName {
  switch (notice.is) {
    case "armed":
      return "wait.armed";
    case "ci_stopped":
      return "wait.fixes_stopped";
    case "held":
      return notice.reason === "same_failure" &&
        notice.cause &&
        notice.cause !== "withheld"
        ? "wait.refused"
        : "wait.held";
    case "resumed":
      return "wait.resumed";
    case "expired":
      return "wait.expired";
    case "asker_gone":
    case "channel_shared":
    case "repository_gone":
    case "checks_over":
      return "wait.ended";
    case "needs_person":
      return "wait.needs_person";
  }
}

/** What the line of a wait for `dueAt` says while it goes with the next words. */
export const waitHeldForWordsText = (locale: UserLocale, dueAt: Date): string =>
  SLACK_WAIT_MESSAGES[locale].heldForWords.replaceAll("{due}", () =>
    slackDate(dueAt, "time"),
  );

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
  if (subject.dueAt) {
    text = text.replaceAll("{due}", slackDate(subject.dueAt, "time"));
  }
  return namingTarget(locale, subject, text).replaceAll(
    "{until}",
    slackDate(subject.expiresAt),
  );
}

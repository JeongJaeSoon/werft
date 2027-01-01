import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  pendingApproval:
    "이 채널은 승인을 기다리고 있어요. 이 에이전트의 관리자가 웹 콘솔의 Slack 화면에서 승인하면 답해요.",
  // Once per request no one may answer where it was asked: in a private
  // channel no one in it may, elsewhere the agent has no one to.
  noApprover:
    "이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자를 지정해 주세요.",
  noApproverChannel:
    "이 요청을 승인할 수 있는 사람이 이 채널에 없어 진행하지 않았습니다. 에이전트 관리자가 이 채널에 참여하고 Slack 계정을 연결하게 해 주세요.",
  // Once per change of the agent's managing team that cancelled what the
  // thread's session was waiting on.
  requestsCancelledTeamChanged:
    "에이전트의 담당 팀이 바뀌어, 답을 기다리던 요청을 취소했습니다. 아직 필요하면 다시 요청해 주세요.",
  // A parked turn's approval wait: the line when it parks, the reminders
  // its approvers get later and the one the day before it lapses, with
  // where the work goes on after it (approvalWaitText). None names the
  // agent or the product.
  approvalWaitParked:
    "승인을 기다리다 작업을 일시 정지했어요. 요청에 답하면 이어져요. {time}까지 답이 없어도 작업은 멈춘 채로 기다려요. 그 뒤에도 답하면 이어지고, {continue}",
  approvalWaitReminder:
    "이 작업이 승인을 기다리며 멈춰 있어요. 요청에 답하면 이어져요. {time}까지 답이 없어도 멈춘 채로 답을 기다려요.",
  approvalWaitLastDay:
    "이 작업이 승인을 기다리며 멈춰 있어요. 내일 {time}에 요청이 만료돼도 작업은 멈춘 채로 기다려요. 그 뒤에도 답하면 이어지고, {continue}",
  approvalWaitContinueThread:
    "같은 스레드에서 이어 말하면 요청을 거절로 보고 이어 가요.",
  approvalWaitContinueWeb:
    "웹의 세션에서 이어 말하면 요청을 거절로 보고 이어 가요.",
  // Its group lapsed unanswered: the session stays paused on it, and an
  // answer or a person's input carries it on.
  approvalWaitExpired:
    "승인 요청의 기한이 지나 작업을 일시 정지했어요. 지금 요청에 답하면 이어지고, {continue}",
  // One that could not pause on it ended there, taking no answer any more.
  approvalWaitEnded:
    "답이 없이 요청의 기한이 지나 작업을 멈췄어요. 세션에서 이어 말하면 다시 이어 가요.",
  // The same, when it cut off work outside that nobody could confirm.
  approvalWaitCut:
    "답을 기다리던 요청이 만료되어 하던 일이 끊겼어요. 하던 일이 밖에 이미 반영됐을 수 있어요. 끝났는지는 확인하지 못했어요. 세션에서 이어 말하면 다시 이어 가요.",
  // Calling people to a request: what its line adds of those not in the
  // channel, and the direct message, which says nothing of the work.
  approvalCallAbsent: "{names} 님은 이 채널에 없어서 DM으로 알렸어요.",
  approvalCallInvite:
    "답할 수 있는 {names} 님이 이 채널에 없어요. 채널에 초대해 주세요.",
  approvalCallDm:
    "에이전트의 일이 답을 기다리고 있어요. 요청은 {time}에 만료돼요.",
  approvalCallOver: "이 요청에는 이제 답하지 않아도 돼요.",
} as const;

export const SLACK_APPROVAL_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    pendingApproval:
      "このチャンネルは承認を待っています。このエージェントの管理者がWebコンソールのSlack画面で承認すると応答します。",
    noApprover:
      "このリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者を指定してください。",
    noApproverChannel:
      "このチャンネルにはこのリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者にこのチャンネルへの参加とSlackアカウントの連携を依頼してください。",
    requestsCancelledTeamChanged:
      "エージェントの担当チームが変わったため、回答を待っていたリクエストを取り消しました。まだ必要な場合は、もう一度依頼してください。",
    approvalWaitParked:
      "承認を待ったまま作業を一時停止しました。リクエストに答えると続きます。{time}までに回答がなくても、作業は停止したまま待ちます。その後に答えても続き、{continue}",
    approvalWaitReminder:
      "この作業は承認を待って停止しています。リクエストに答えると続きます。{time}までに回答がなくても、停止したまま回答を待ちます。",
    approvalWaitLastDay:
      "この作業は承認を待って停止しています。明日の{time}にリクエストの期限が切れても、作業は停止したまま待ちます。その後に答えても続き、{continue}",
    approvalWaitContinueThread:
      "同じスレッドで続けて話すと、リクエストを拒否として扱って再開します。",
    approvalWaitContinueWeb:
      "Webのセッションで続けて話すと、リクエストを拒否として扱って再開します。",
    approvalWaitExpired:
      "承認リクエストの期限が切れたため、作業を一時停止しました。今リクエストに答えると続き、{continue}",
    approvalWaitEnded:
      "回答がないままリクエストの期限が切れたため、作業を止めました。セッションで続けて話すと再開します。",
    approvalWaitCut:
      "回答を待っていたリクエストの期限が切れたため、作業が途中で止まりました。進行中の作業がすでに外部に反映されている可能性があります。終わったかどうかは確認できませんでした。セッションで続けて話すと再開します。",
    approvalCallAbsent:
      "{names}さんはこのチャンネルにいないため、DMで知らせました。",
    approvalCallInvite:
      "回答できる{names}さんがこのチャンネルにいません。チャンネルに招待してください。",
    approvalCallDm:
      "エージェントの作業が回答を待っています。リクエストは{time}に期限が切れます。",
    approvalCallOver: "このリクエストには、もう回答しなくて大丈夫です。",
  },
  en: {
    pendingApproval:
      "This channel is waiting for approval. The agent replies once one of its managers approves the channel on the agent's Slack page in the web console.",
    noApprover:
      "No one can approve this request, so it was not carried out. Please assign a manager to this agent.",
    noApproverChannel:
      "No one in this channel can approve this request, so it was not carried out. Ask an agent manager to join this channel and connect their Slack account.",
    requestsCancelledTeamChanged:
      "The agent's responsible team changed, so the request waiting for an answer was cancelled. If you still need it, please ask again.",
    approvalWaitParked:
      "This task paused while waiting for approval. It continues once the request is answered. With no answer by {time}, it stays paused and waiting: an answer still carries it on, and {continue}",
    approvalWaitReminder:
      "This task is paused, waiting for approval. It continues once the request is answered. With no answer by {time}, it stays paused, still waiting for one.",
    approvalWaitLastDay:
      "This task is paused, waiting for approval. When the request expires tomorrow, {time}, the task stays paused: an answer still carries it on, and {continue}",
    approvalWaitContinueThread:
      "writing in the same thread carries it on with the request declined.",
    approvalWaitContinueWeb:
      "writing in its session on the web carries it on with the request declined.",
    approvalWaitExpired:
      "The approval request expired, so this task is paused. Answering it now carries the task on, and {continue}",
    approvalWaitEnded:
      "Nobody answered the request before it expired, so this task stopped. Writing in its session carries it on.",
    approvalWaitCut:
      "A request expired with no answer, which cut off the work in progress. It may already have taken effect outside. I could not confirm whether it finished. Writing in its session carries it on.",
    approvalCallAbsent:
      "Not in this channel, so told in a direct message: {names}.",
    approvalCallInvite:
      "Able to answer, but not in this channel: {names}. Please invite them.",
    approvalCallDm:
      "An agent's work is waiting for an answer. The request expires {time}.",
    approvalCallOver: "You no longer need to answer this request.",
  },
};

import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  taskCloseNotPermitted: "이 작업을 닫을 권한이 없어요",
  // A task a conversation turn would start. The three refusals
  // go to the requester alone and name no permission; the rest are the
  // thread's.
  taskConnect: "작업을 시작하려면 웹 콘솔에서 Slack 계정을 연결해 주세요.",
  taskChannel: "이 채널에서는 작업을 시작할 수 없어요",
  taskNoRight: "이 요청으로는 작업을 시작할 권한이 없어요",
  taskFailed: "작업을 시작하지 못했어요.",
  // A mention in a task's thread while the task wraps up (closing): taken
  // up once it is done, said once per closing.
  taskClosingWait: "작업을 마무리하고 있어요. 끝나면 이 글에 이어서 답할게요.",
  taskRepository:
    "고른 저장소는 이 에이전트가 쓸 수 없어서 작업을 시작하지 않았어요",
  // A message a conversation turn hands to an open task. The two
  // refusals go to the requester alone and name no permission; the failure
  // and the pointer to the task's thread are the thread's.
  routeConnect:
    "작업에 이어서 맡기려면 웹 콘솔에서 Slack 계정을 연결해 주세요.",
  routeNoRight: "이 작업에 이어서 맡길 권한이 없어요",
  routeFailed: "작업에 넘기지 못했어요.",
  // A task asked for that an emergency stop met before it started, in the
  // words a request's card closes with: of the agent, of its workspace, or of
  // the agent in the channel.
  taskAgentStopped: "에이전트가 긴급 정지되어 취소됨",
  taskWorkspaceStopped: "워크스페이스가 긴급 정지되어 취소됨",
  taskChannelStopped: "이 채널에서 에이전트가 긴급 정지되어 취소됨",
  // The same line sent once every one of those stops has ended.
  taskStopOver:
    "에이전트가 잠시 멈춰 있어서 이 부탁을 끝내지 못했어요. 지금은 다시 쓸 수 있으니, 필요하면 다시 말해 주세요.",
  routeMirror: "원래 스레드에서 이어서 할게요 ↗",
  // A DM's message handed to its person's standalone session.
  routeStandalone: "작업으로 시작했어요",
} as const;

export const SLACK_TASK_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    taskCloseNotPermitted: "この作業を閉じる権限がありません",
    taskConnect:
      "作業を始めるには、Webコンソールで Slack アカウントを連携してください。",
    taskChannel: "このチャンネルでは作業を始められません",
    taskNoRight: "このリクエストでは作業を始める権限がありません",
    taskFailed: "作業を始められませんでした。",
    taskClosingWait:
      "作業をまとめています。終わったら、この投稿に続けて返信します。",
    taskRepository:
      "選ばれたリポジトリはこのエージェントでは使えないため、作業を始めませんでした",
    routeConnect:
      "作業に続けて任せるには、Webコンソールで Slack アカウントを連携してください。",
    routeNoRight: "この作業に続けて任せる権限がありません",
    routeFailed: "作業に引き継げませんでした。",
    taskAgentStopped: "エージェントが緊急停止されたため取り消し",
    taskWorkspaceStopped: "ワークスペースが緊急停止されたため取り消し",
    taskChannelStopped:
      "このチャンネルでエージェントが緊急停止されたため取り消し",
    taskStopOver:
      "エージェントが一時停止していたため、このご依頼を完了できませんでした。現在は再び利用できます。必要であれば、もう一度お声がけください。",
    routeMirror: "元のスレッドで続けます ↗",
    routeStandalone: "作業として始めました",
  },
  en: {
    taskCloseNotPermitted: "You don't have permission to close this task",
    taskConnect: "To start a task, link your Slack account in the web console.",
    taskChannel: "Tasks can't be started in this channel",
    taskNoRight: "This request doesn't have permission to start a task",
    taskFailed: "The task couldn't be started.",
    taskClosingWait:
      "I'm wrapping up the task. Once it's done, I'll reply to this message.",
    taskRepository:
      "The chosen repository isn't one this agent can use, so the task wasn't started",
    routeConnect:
      "To hand this to the task, link your Slack account in the web console.",
    routeNoRight: "This request doesn't have permission to add to that task",
    routeFailed: "This couldn't be handed to the task.",
    taskAgentStopped: "Cancelled: the agent was emergency-stopped",
    taskWorkspaceStopped: "Cancelled: the workspace was emergency-stopped",
    taskChannelStopped:
      "Cancelled: the agent was emergency-stopped in this channel",
    taskStopOver:
      "The agent was stopped for a while, so it didn't finish this request. It's available again now. If you still need this, just ask again.",
    routeMirror: "Continuing in the original thread ↗",
    routeStandalone: "Started this as a task",
  },
};

import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A person needed where no card asks: a request the thread
  // shows no card for, and a recovery decision.
  needsPersonInput: "답이 필요한 요청이 있어요. 세션에서 답해 주세요",
  needsPersonRecovery:
    "작업을 이어 가려면 사람의 결정이 필요해요. 세션에서 정해 주세요",
  // A DM thread whose next message opens another session: with the session
  // before it, for who may read that one, and without.
  threadMovedOn:
    "이 대화는 새 세션에서 이어 가요. 앞 대화는 웹의 이전 세션에 있어요.",
  threadMovedOnAlone: "이 대화는 새 세션에서 이어 가요.",
  // A channel thread whose work goes on without it. Said to all: it tells
  // neither why nor who.
  threadEndedHere:
    "이 대화는 여기서 끝났어요. 다시 부르면 새 세션으로 시작해요.",
  // A thread that does not show all its work says. Said to all, as above.
  continuesOnWeb: "이 작업은 웹에서 이어서 볼 수 있어요.",
  // Replies that waited too long on a task still opening. {people} are their
  // writers' mentions.
  replyUndelivered: "{people} 메시지를 전달하지 못했어요. 다시 보내 주세요.",
  // A mention in the thread of work that ended by itself, where the
  // installation keeps ended work's threads.
  workEnded: "이 스레드의 작업은 끝났습니다. 새 스레드에서 불러 주세요",
  // A post in the thread of work that is stopped or paused (admission): no
  // turn is made of it. Said in the thread once a stop for an unmentioned
  // reply, and to whoever mentioned the agent alone when the mention does
  // not resume the work. A pause says why and where it is lifted, by its
  // pause_reason. None is said while an emergency stop holds in the channel,
  // so the emergency stop's line is read once the channel is on again; none
  // is said for a post already deleted either.
  workStopped:
    "이 작업은 멈춰 있어요. 이어서 하려면 저를 멘션하거나 웹에서 다시 시작하세요.",
  workPausing:
    "이 작업은 멈추는 중이에요. 멈춘 뒤에 웹의 세션에서 다시 시작해야 이어져요. 멘션으로는 풀리지 않아요.",
  workPaused:
    "이 작업은 일시 정지되어 있어요. 웹의 세션에서 다시 시작해야 이어져요. 멘션으로는 풀리지 않아요.",
  workPausedAwaitingInput:
    "이 작업은 답을 기다리다 일시 정지됐어요. 웹의 세션에서 요청에 답하면 이어져요. 멘션으로는 풀리지 않아요.",
  workPausedInputHeld:
    "이 메시지를 받아 뒀어요. 이 작업은 답을 기다리다 일시 정지돼 있어요. 웹의 세션에서 요청에 답하면 그 답부터 반영하고, 이 메시지를 이어서 처리해요.",
  // The same while it waits and is not paused yet.
  workWaitsInputHeld:
    "이 작업은 지금 승인이나 답을 기다리고 있어요. 이 메시지는 받아 뒀고, 그 요청에 답하면 이어서 처리해요.",
  workPausedEmergencyStop:
    "에이전트 관리자나 오너가 이 채널의 에이전트를 멈췄을 때 이 작업도 일시 정지됐어요. 웹의 세션에서 다시 시작해야 이어져요. 멘션으로는 풀리지 않아요.",
  // Paused for heavy token use: a person's mention carries it on, unless its
  // spend is past the session's limits; then whoever mentioned it first in
  // that pause is told why, alone.
  workPausedHeavyTokenUse: "토큰을 많이 썼어요. 계속하려면 한 줄 남겨 주세요",
  workPausedOverBudget:
    "오너가 정한 이 작업의 한도에 닿아 이어 갈 수 없어요. 오너에게 한도를 올려 달라고 해 주세요.",
  // To whoever asked for a turn, once: the workspace's MCP servers were not
  // used where another organization or a guest takes part.
  workspaceToolsSharedChannel:
    "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스에 연결된 도구를 쓰지 않았어요",
  workspaceToolsRequester:
    "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스에 연결된 도구를 쓰지 않았어요",
  // Slack could not tell whether the place is shared, or who asked.
  workspaceToolsUnconfirmed:
    "Slack에서 이 채널의 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스에 연결된 도구를 쓰지 않았어요",
  // Such a person asked for another turn of the same work; never says who.
  workspaceToolsEarlierRequester:
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 연결된 도구를 잠시 쓸 수 없어요. 잠시 뒤 다시 부르거나 새 작업으로 시작하세요",
  // Once in a thread that is hidden or deleted, to whoever writes there next:
  // why is not said, since all in the thread read it.
  writeInNewThread: "새 스레드에서 말해 주세요.",
} as const;

export const SLACK_WORK_STATE_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    needsPersonInput:
      "回答が必要なリクエストがあります。セッションで回答してください",
    needsPersonRecovery:
      "作業を続けるには人の判断が必要です。セッションで決めてください",
    threadMovedOn:
      "この会話は新しいセッションで続けます。これまでの会話はWebの前のセッションにあります。",
    threadMovedOnAlone: "この会話は新しいセッションで続けます。",
    threadEndedHere:
      "この会話はここで終わりました。もう一度呼びかけると、新しいセッションで始めます。",
    continuesOnWeb: "この作業の続きはWebで見られます。",
    replyUndelivered:
      "{people} メッセージをお届けできませんでした。もう一度送ってください。",
    workEnded:
      "このスレッドの作業は終了しました。新しいスレッドで呼んでください",
    workStopped:
      "この作業は停止しています。続けるには、私をメンションするか、Webで再開してください。",
    workPausing:
      "この作業は停止中です。停止した後に、Webのセッションで再開すると続きます。メンションでは再開できません。",
    workPaused:
      "この作業は一時停止しています。Webのセッションで再開すると続きます。メンションでは再開できません。",
    workPausedAwaitingInput:
      "この作業は回答を待ったまま一時停止しました。Webのセッションでリクエストに答えると続きます。メンションでは再開できません。",
    workPausedInputHeld:
      "このメッセージを受け取りました。この作業は回答を待ったまま一時停止しています。Webのセッションでリクエストに答えると、その回答を先に反映してから、このメッセージを処理します。",
    workWaitsInputHeld:
      "この作業は今、承認か回答を待っています。このメッセージは受け取りました。そのリクエストに答えると、続けて処理します。",
    workPausedEmergencyStop:
      "エージェント管理者かオーナーがこのチャンネルのエージェントを停止したときに、この作業も一時停止しました。Webのセッションで再開すると続きます。メンションでは再開できません。",
    workPausedHeavyTokenUse:
      "トークンを多く使いました。続けるには一言残してください。",
    workPausedOverBudget:
      "オーナーが設定したこの作業の上限に達したため、続けられません。オーナーに上限を上げるよう依頼してください。",
    workspaceToolsSharedChannel:
      "他の組織と共有中、または招待中のチャンネルのため、ワークスペースに接続されたツールは使いませんでした",
    workspaceToolsRequester:
      "ゲストまたは他の組織の人が加わった依頼のため、ワークスペースに接続されたツールは使いませんでした",
    workspaceToolsUnconfirmed:
      "Slackでこのチャンネルの共有状況または依頼した人を確認できなかったため、ワークスペースに接続されたツールは使いませんでした",
    workspaceToolsEarlierRequester:
      "この作業にゲストまたは確認できない人が参加したため、接続されたツールを一時的に使えません。しばらくしてからもう一度呼び出すか、新しい作業として始めてください",
    writeInNewThread: "新しいスレッドで話しかけてください。",
  },
  en: {
    needsPersonInput:
      "A request is waiting for your answer. Answer it in the session",
    needsPersonRecovery:
      "This task needs a person's decision to go on. Decide in the session",
    threadMovedOn:
      "This conversation continues in a new session. The earlier conversation is in the previous session on the web.",
    threadMovedOnAlone: "This conversation continues in a new session.",
    threadEndedHere:
      "This conversation ended here. Mention me again to start a new session.",
    continuesOnWeb: "You can keep following this work on the web.",
    replyUndelivered:
      "{people} Your message couldn't be delivered. Please send it again.",
    workEnded: "The task in this thread has ended. Call me in a new thread",
    workStopped:
      "This task is stopped. To continue, mention me or resume it on the web.",
    workPausing:
      "This task is stopping. Once it has stopped, it continues when it's resumed from its session on the web. A mention won't resume it.",
    workPaused:
      "This task is paused. It continues once it's resumed from its session on the web. A mention won't resume it.",
    workPausedAwaitingInput:
      "This task paused while waiting for an answer. It continues once the request is answered in its session on the web. A mention won't resume it.",
    workPausedInputHeld:
      "I've kept this message. This task is paused while it waits for an answer. Once the request is answered in its session on the web, I apply the answer first and then take this message.",
    workWaitsInputHeld:
      "This task is waiting for someone to approve or answer its request. I've kept this message and take it once they do.",
    workPausedEmergencyStop:
      "This task was paused when an agent manager or an owner stopped the agent in this channel. It continues once it's resumed from its session on the web. A mention won't resume it.",
    workPausedHeavyTokenUse:
      "This work has used a lot of tokens. Reply here to keep going.",
    workPausedOverBudget:
      "This work has reached the limit an owner set, so it can't continue. Ask an owner to raise the limit.",
    workspaceToolsSharedChannel:
      "This channel is shared with another organization or has a pending invitation to one, so tools connected to the workspace were not used",
    workspaceToolsRequester:
      "A guest or someone from another organization took part in this request, so tools connected to the workspace were not used",
    workspaceToolsUnconfirmed:
      "Slack could not confirm whether this channel is shared or who made this request, so tools connected to the workspace were not used",
    workspaceToolsEarlierRequester:
      "A guest or someone who could not be confirmed took part in this work, so connected tools cannot be used for now. Ask again later, or start this as new work",
    writeInNewThread: "Please write to me in a new thread.",
  },
};

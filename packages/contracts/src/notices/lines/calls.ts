import { CONSOLE_NAMES } from "../../shared/console-menu.ts";
import { say } from "../definition.ts";
import { answer, ask, going, result, unknown, withheld } from "../line.ts";

const LIMITS = CONSOLE_NAMES.limits;

const OWNER_RAISES = say(
  "다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다.",
  "It lifts on the 1st of next month (UTC), or sooner when a workspace owner raises the budget.",
  "来月1日（UTC）に解除され、それより前でもワークスペースオーナーが予算を上げると使えます。",
);
const ALERT_RAISES = say(
  "다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다.",
  "It starts again on the 1st of next month, or sooner when a workspace owner raises the budget.",
  "来月1日に再開し、それより前でもワークスペースオーナーが予算を上げると再開します。",
);
const MENTION_AGAIN = say(
  "다시 멘션해 주세요.",
  "Please mention me again.",
  "もう一度メンションしてください。",
);
const MENTION_LATER = say(
  "잠시 뒤 다시 멘션해 주세요.",
  "Please mention me again in a moment.",
  "しばらくしてからもう一度メンションしてください。",
);
const CONNECTED_THEN_MENTION = say(
  "워크스페이스 오너나 에이전트 관리자가 연결한 뒤 다시 멘션해 주세요.",
  "Mention me again once a workspace owner or an agent manager has connected it.",
  "ワークスペースオーナーかエージェント管理者が接続してから、もう一度メンションしてください。",
);
const LINK_SLACK = say(
  "웹 콘솔에서 연결해 주세요.",
  "Link it in the web console.",
  "Webコンソールで連携してください。",
);
const LATE = {
  doing: say(
    "답이 늦어지고 있습니다.",
    "My reply is delayed.",
    "回答が遅れています。",
  ),
  lasts: say(
    "차례가 되면 이 스레드에 답하겠습니다.",
    "I'll post it in this thread.",
    "順番が来たら、このスレッドで回答します。",
  ),
} as const;
const UNCOUNTED = say(
  "비용을 셀 수 없어 모델을 부르지 않았습니다.",
  "The cost can't be counted, so the model was not called.",
  "費用を数えられないため、モデルを呼び出しませんでした。",
);
const NO_BUDGET = say(
  "월 예산이 $0이라 움직이지 않습니다.",
  "The monthly budget is $0, so this agent does not run.",
  "月間予算が$0のため、動きません。",
);

/** A call to the agent: what it is told when it is late, refused or unanswered. */
export const CALL_LINES = {
  late: going({
    on: "call.late",
    sign: "waiting",
    to: "thread",
    until: "mention_over",
    says: {
      startLate: { ...LATE, until: "start_over" },
      mentionLate: LATE,
    },
  }),

  unanswered: result({
    on: "call.unanswered",
    sign: "not_done",
    to: "thread",
    emptied: "unanswered",
    says: {
      mentionFailed: {
        reason: say(
          "오류로 답하지 못했습니다.",
          "I couldn't answer because of an error.",
          "エラーのため回答できませんでした。",
        ),
        next: MENTION_LATER,
      },
      mentionCutOff: {
        reason: say(
          "답이 중간에 끊겼습니다.",
          "My answer was cut off partway.",
          "回答が途中で途切れました。",
        ),
        next: say(
          "이미 된 일이 있는지 확인한 뒤 다시 멘션해 주세요.",
          "Check what was already done, then mention me again.",
          "すでに行われたことがないか確認してから、もう一度メンションしてください。",
        ),
      },
      mentionTooLarge: {
        reason: say(
          "요청이 모델의 한도보다 커서 답하지 못했습니다.",
          "This request is larger than the model's limit, so I couldn't answer.",
          "リクエストがモデルの上限より大きいため、回答できませんでした。",
        ),
        next: say(
          "나눠서 다시 멘션해 주세요.",
          "Split it up and mention me again.",
          "分けてから、もう一度メンションしてください。",
        ),
      },
      mentionOutputBlocked: {
        reason: say(
          "모델 제공자의 내용 필터가 이 요청의 답을 막았습니다.",
          "The model provider's content filter stopped the answer to this request.",
          "モデル提供元のコンテンツフィルターが、この依頼への回答を止めました。",
        ),
        next: say(
          "요청을 바꿔 다시 멘션해 주세요.",
          "Please change the request and mention me again.",
          "内容を変えて、もう一度メンションしてください。",
        ),
      },
      mentionProviderRefused: {
        reason: say(
          "모델 연결에 문제가 있어 답하지 못했습니다.",
          "I couldn't answer because of a problem with the model connection.",
          "モデル接続に問題があり、回答できませんでした。",
        ),
        next: say(
          "워크스페이스 오너에게 알려 주세요.",
          "Please let a workspace owner know.",
          "ワークスペースオーナーに知らせてください。",
        ),
      },
      mentionExpired: {
        reason: say(
          "답을 실행할 서버가 없어 답하지 못했습니다.",
          "No server was there to run my answer.",
          "回答を実行するサーバーがなく、回答できませんでした。",
        ),
        next: say(
          "다시 멘션하고, 계속되면 워크스페이스 오너에게 알려 주세요.",
          "Mention me again, and tell a workspace owner if this keeps happening.",
          "もう一度メンションし、続く場合はワークスペースオーナーに知らせてください。",
        ),
      },
      mentionExpiredShort: {
        reason: withheld(
          say(
            "지금은 답할 수 없습니다.",
            "I can't answer right now.",
            "今は回答できません。",
          ),
          "People from outside the workspace may read it.",
        ),
        next: MENTION_LATER,
      },
      mentionUnfinished: {
        reason: say(
          "오류로 답을 마치지 못했습니다.",
          "I couldn't finish my answer because of an error.",
          "エラーのため回答を終えられませんでした。",
        ),
        next: MENTION_AGAIN,
      },
    },
  }),

  // Everyone may read it: a stop is of the agent, not of who asked.
  "call.stopped": result({
    on: "call.stopped",
    sign: "stopped",
    to: "thread",
    emptied: "requestUnanswered",
    says: {
      agentInactive: {
        reason: say(
          "에이전트가 멈춰 있어 답하지 못합니다.",
          "This agent is stopped, so it can't answer.",
          "エージェントが停止しているため、回答できません。",
        ),
        next: say(
          "에이전트 관리자에게 문의하고, 정지가 풀린 뒤 다시 멘션해 주세요.",
          "Contact an agent manager, and mention it again once the stop is lifted.",
          "エージェント管理者に問い合わせ、停止が解除されてからもう一度メンションしてください。",
        ),
      },
      workspaceStopped: {
        reason: say(
          "워크스페이스가 긴급 정지되어 요청을 받지 않습니다.",
          "This workspace is under an emergency stop and takes no requests.",
          "ワークスペースが緊急停止中のため、リクエストを受け付けません。",
        ),
        next: say(
          "워크스페이스 오너에게 문의해 주세요.",
          "Contact a workspace owner.",
          "ワークスペースオーナーに問い合わせてください。",
        ),
      },
    },
  }),

  "call.refused": answer({
    on: "call.refused",
    sign: "not_done",
    to: "one",
    says: {
      releaseUnavailable: {
        reason: say(
          "에이전트의 모델 연결이 꺼졌거나 모델이 목록에서 빠져 시작하지 못했습니다.",
          "The agent's model connection is off or its model left the list, so it couldn't start.",
          "エージェントのモデル接続がオフか、モデルが一覧から外れているため、開始できませんでした。",
        ),
        next: say(
          "에이전트 관리자가 웹 콘솔에서 연결과 모델을 다시 골라야 합니다.",
          "An agent manager needs to choose a connection and model again in the web console.",
          "エージェント管理者がWebコンソールで接続とモデルを選び直す必要があります。",
        ),
      },
      releaseUnreadable: {
        reason: say(
          "에이전트의 지금 설정을 읽지 못해 시작하지 못했습니다.",
          "The agent's current settings can't be read, so it couldn't start.",
          "エージェントの現在の設定を読み取れず、開始できませんでした。",
        ),
        next: say(
          "워크스페이스 오너가 새 버전으로 올리거나, 에이전트 관리자가 변경 이력에서 다른 설정을 써야 합니다.",
          "A workspace owner needs to upgrade, or an agent manager needs to use other settings from the change history.",
          "ワークスペースオーナーが新しいバージョンに上げるか、エージェント管理者が変更履歴から別の設定を使う必要があります。",
        ),
      },
      agentDeleted: {
        sign: "stopped",
        reason: say(
          "삭제된 에이전트라 이 작업은 시작할 수 없습니다.",
          "This agent was deleted, so this task can't be started.",
          "削除されたエージェントのため、この作業は開始できません。",
        ),
      },
      repositoryRequired: {
        reason: say(
          "쓸 수 있는 저장소가 없거나 GitHub 설정을 읽지 못해 시작하지 못했습니다.",
          "It has no repository it can use or its GitHub settings can't be read, so it couldn't start.",
          "使えるリポジトリがないか、GitHub設定を読み取れないため、開始できませんでした。",
        ),
        next: say(
          "에이전트 관리자에게 웹 콘솔의 GitHub 설정을 확인해 달라고 해 주세요.",
          "Ask an agent manager to check the GitHub settings in the web console.",
          "エージェント管理者に、WebコンソールのGitHub設定の確認を依頼してください。",
        ),
      },
      taskRepository: {
        reason: say(
          "고른 저장소를 이 에이전트가 쓸 수 없어 작업을 시작하지 않았습니다.",
          "This agent can't use the chosen repository, so the task was not started.",
          "選ばれたリポジトリをこのエージェントは使えないため、作業を始めませんでした。",
        ),
      },
      noRequestRight: {
        reason: say(
          "이 채널에서 이 에이전트에게 요청할 권한이 없습니다.",
          "You don't have permission to ask this agent in this channel.",
          "このチャンネルでこのエージェントに依頼する権限がありません。",
        ),
      },
      noUseRight: {
        reason: say(
          "이 에이전트를 쓸 권한이 없습니다.",
          "You don't have permission to use this agent.",
          "このエージェントを使う権限がありません。",
        ),
        next: say(
          "에이전트 관리자에게 문의해 주세요.",
          "Contact an agent manager.",
          "エージェント管理者に問い合わせてください。",
        ),
      },
      restrictedByAdmin: {
        reason: say(
          "워크스페이스 오너가 제한해 이 일을 할 수 없습니다.",
          "A workspace owner restricted this, so you can't do it.",
          "ワークスペースオーナーが制限しているため、この操作はできません。",
        ),
        next: say(
          "필요하면 워크스페이스 오너에게 문의해 주세요.",
          "Contact a workspace owner if you need it.",
          "必要な場合はワークスペースオーナーに問い合わせてください。",
        ),
      },
      callerLimitedRepository: {
        reason: say(
          "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없습니다.",
          "A limit on the people who use this agent doesn't allow this repository.",
          "このエージェントを使う人への制限のため、このリポジトリでは開始できません。",
        ),
      },
      callerLimitedCredential: {
        reason: say(
          "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 에이전트의 자격 설정을 쓸 수 없습니다.",
          "A limit on the people who use this agent doesn't allow its credential settings.",
          "このエージェントを使う人への制限のため、認証情報の設定は使えません。",
        ),
      },
      callerLimitedMcpServer: {
        reason: say(
          "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없습니다.",
          "A limit on the people who use this agent doesn't allow this session's MCP server.",
          "このエージェントを使う人への制限のため、このセッションのMCPサーバーは使えません。",
        ),
      },
      callerLimitedTool: {
        reason: say(
          "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 도구를 쓸 수 없습니다.",
          "A limit on the people who use this agent doesn't allow a tool this session uses.",
          "このエージェントを使う人への制限のため、このセッションのツールは使えません。",
        ),
      },
      taskChannel: {
        reason: say(
          "이 채널에서는 작업을 시작할 수 없습니다.",
          "Tasks can't be started in this channel.",
          "このチャンネルでは作業を始められません。",
        ),
      },
      taskNoRight: {
        reason: say(
          "작업을 시작할 권한이 없습니다.",
          "You don't have permission to start a task.",
          "作業を始める権限がありません。",
        ),
      },
      routeNoRight: {
        reason: say(
          "이 작업에 이어서 맡길 권한이 없습니다.",
          "You don't have permission to add to that task.",
          "この作業に続けて任せる権限がありません。",
        ),
      },
      guestDisabled: {
        reason: say(
          "이 워크스페이스는 게스트의 에이전트 사용을 허용하지 않습니다.",
          "This workspace doesn't allow guests to use agents.",
          "このワークスペースでは、ゲストはエージェントを使えません。",
        ),
      },
      membersOnly: {
        reason: say(
          "이 워크스페이스 멤버만 쓸 수 있는 에이전트입니다.",
          "Only members of this workspace can use this agent.",
          "このエージェントは、このワークスペースのメンバーだけが使えます。",
        ),
      },
      outOfShare: {
        reason: say(
          "공유 범위 밖의 세션이라 요청할 수 없습니다.",
          "This session isn't shared with you, so you can't ask in it.",
          "共有範囲外のセッションのため、依頼できません。",
        ),
        next: say(
          "세션을 시작한 사람에게 공유를 요청해 주세요.",
          "Ask the person who started it to share it.",
          "セッションを始めた人に共有を依頼してください。",
        ),
      },
      channelOff: {
        reason: say(
          "이 채널에서는 에이전트가 꺼져 있습니다.",
          "This agent is turned off in this channel.",
          "このチャンネルではエージェントがオフになっています。",
        ),
      },
      dmOff: {
        reason: say(
          "지금은 개인 대화를 받지 않는 에이전트입니다.",
          "This agent takes no one-to-one conversations right now.",
          "このエージェントは現在、1対1の会話を受け付けていません。",
        ),
      },
      channelUnbound: {
        reason: say(
          "이 채널은 에이전트에 연결되지 않았습니다.",
          "This channel isn't connected to this agent.",
          "このチャンネルはエージェントに接続されていません。",
        ),
        next: say(
          "에이전트 관리자나 워크스페이스 오너에게 연결을 요청해 주세요.",
          "Ask an agent manager or a workspace owner to connect it.",
          "エージェント管理者かワークスペースオーナーに接続を依頼してください。",
        ),
      },
      pendingApproval: {
        reason: say(
          "이 채널은 승인 대기 중입니다.",
          "This channel is waiting for approval.",
          "このチャンネルは承認待ちです。",
        ),
        next: say(
          "에이전트 관리자가 웹 콘솔에서 승인하면 답합니다.",
          "The agent answers once an agent manager approves it in the web console.",
          "エージェント管理者がWebコンソールで承認すると回答します。",
        ),
      },
      noActiveRelease: {
        reason: say(
          "아직 게시되지 않은 에이전트입니다.",
          "This agent is not published yet.",
          "このエージェントはまだ公開されていません。",
        ),
        next: say(
          "웹 콘솔에서 써 본 뒤 게시하면 Slack에서 쓸 수 있습니다.",
          "Try it in the web console and publish it to use it in Slack.",
          "Webコンソールで試してから公開すると、Slackで使えます。",
        ),
      },
      sharedChannelOff: {
        reason: say(
          "이 채널에서는 답하지 않도록 설정되어 있습니다.",
          "I'm set not to answer in this channel.",
          "このチャンネルでは回答しない設定です。",
        ),
        next: say(
          "1:1 대화에서 말해 주세요.",
          "Please send me a direct message.",
          "1対1の会話で話しかけてください。",
        ),
      },
      workViewOnly: {
        reason: say(
          "이 스레드의 작업은 보기만 할 수 있습니다.",
          "You can only view this thread's work.",
          "このスレッドの作業は閲覧だけできます。",
        ),
        next: say(
          "새 스레드에서 멘션해 주세요.",
          "Mention me in a new thread.",
          "新しいスレッドでメンションしてください。",
        ),
      },
      workEnded: {
        sign: "note",
        reason: say(
          "이 스레드의 작업은 끝났습니다.",
          "The task in this thread has ended.",
          "このスレッドの作業は終わりました。",
        ),
        next: say(
          "새 스레드에서 멘션해 주세요.",
          "Mention me in a new thread.",
          "新しいスレッドでメンションしてください。",
        ),
      },
      codeChannelOver: {
        sign: "note",
        reason: say(
          "이 채널의 작업은 끝났습니다.",
          "The work in this channel is over.",
          "このチャンネルの作業は終わりました。",
        ),
        next: say(
          "더 맡기려면 원래 스레드에서 멘션해 주세요.",
          "To ask for more, mention me in the original thread.",
          "続きを頼むには、元のスレッドでメンションしてください。",
        ),
      },
    },
  }),

  linkFirst: answer({
    on: "call.unlinked",
    sign: "your_turn",
    to: "one",
    says: {
      connect: {
        reason: say(
          "Slack 계정 연결이 확인되지 않아 요청을 받지 못했습니다.",
          "Your Slack account isn't linked, so your request was not taken.",
          "Slackアカウントの連携を確認できず、リクエストを受け付けられませんでした。",
        ),
        next: say(
          "웹에서 연결해 주세요.",
          "Link it on the web.",
          "Webで連携してください。",
        ),
      },
      taskConnect: {
        reason: say(
          "Slack 계정 연결이 확인되지 않아 작업을 시작하지 못했습니다.",
          "Your Slack account isn't linked, so the task was not started.",
          "Slackアカウントの連携を確認できず、作業を始められませんでした。",
        ),
        next: LINK_SLACK,
      },
      routeConnect: {
        reason: say(
          "Slack 계정 연결이 확인되지 않아 작업에 맡기지 못했습니다.",
          "Your Slack account isn't linked, so this was not handed to the task.",
          "Slackアカウントの連携を確認できず、作業に任せられませんでした。",
        ),
        next: LINK_SLACK,
      },
      "restart.link_first": {
        reason: say(
          "Slack 계정을 연결한 사람만 다시 걸 수 있습니다.",
          "Only people with a linked Slack account can do this.",
          "Slackアカウントを連携した人だけが押せます。",
        ),
        next: say(
          "연결한 뒤 다시 눌러 주세요.",
          "Link yours, then press it again.",
          "連携してから、もう一度押してください。",
        ),
      },
      routineCardUnlinked: {
        reason: say(
          "Slack 계정을 연결한 사람만 누를 수 있습니다.",
          "Only people with a linked Slack account can press this.",
          "Slackアカウントを連携した人だけが押せます。",
        ),
        next: LINK_SLACK,
      },
      routinePauseUnlinked: {
        reason: say(
          "여기서는 Slack 계정을 연결한 사람만 멈출 수 있습니다.",
          "Only someone who linked their Slack account can pause it here.",
          "ここではSlackアカウントを連携した人だけが停止できます。",
        ),
        next: say(
          "웹 콘솔에서 연결해 주세요.",
          "Link yours in the web console.",
          "WebコンソールでSlackアカウントを連携してください。",
        ),
      },
      routineResumeUnlinked: {
        reason: say(
          "Slack 계정을 연결한 사람만 다시 켤 수 있습니다.",
          "Only people with a linked Slack account can turn it back on.",
          "Slackアカウントを連携した人だけが再開できます。",
        ),
        next: LINK_SLACK,
      },
      followUpStopUnlinked: {
        reason: say(
          "Slack 계정을 연결한 사람만 끌 수 있습니다.",
          "Only people with a linked Slack account can turn it off.",
          "Slackアカウントを連携した人だけがオフにできます。",
        ),
        next: LINK_SLACK,
      },
      "wait.unlinked": {
        reason: say(
          "Slack 계정을 연결한 사람만 끌 수 있습니다.",
          "Only people with a linked Slack account can turn it off.",
          "Slackアカウントを連携した人だけがオフにできます。",
        ),
        next: LINK_SLACK,
      },
    },
  }),

  authorUnconfirmed: answer({
    on: "call.unidentified",
    sign: "not_done",
    to: "one",
    // Its person may be out of reach of a direct message too.
    unseen: "thread",
    says: {
      authorUnconfirmed: {
        reason: say(
          "Slack에서 보낸 사람을 확인하지 못해 처리하지 못했습니다.",
          "Slack could not confirm who sent this, so it was not handled.",
          "Slackで送信した人を確認できず、処理できませんでした。",
        ),
        next: MENTION_LATER,
      },
    },
  }),

  storageLimit: answer({
    on: "call.unstored",
    sign: "not_done",
    to: "one",
    says: {
      storageLimit: {
        everyone: "everyone.taskNotStarted",
        reason: say(
          "저장 한도가 모자라 요청을 받지 못했습니다.",
          "The storage limit has too little room left, so your request was not taken.",
          "保存容量の上限に空きが足りず、リクエストを受け付けられませんでした。",
        ),
        next: say(
          "워크스페이스 오너에게 '받은 메시지 보관 용량'을 늘려 달라고 요청해 주세요.",
          "Ask a workspace owner to raise “Message storage”.",
          "ワークスペースオーナーに「メッセージの保存容量」を増やすよう依頼してください。",
        ),
      },
    },
  }),

  "budget.refused": result({
    on: "call.over_budget",
    sign: "not_done",
    to: "thread",
    emptied: "notDone",
    says: {
      budgetAccountTeam: {
        reason: say(
          "팀의 이번 달 예산을 다 써서 답하지 못했습니다.",
          "The agent team's budget for this month is used up, so I couldn't answer.",
          "チームの今月の予算を使い切ったため、回答できませんでした。",
        ),
        next: OWNER_RAISES,
      },
      budgetAccountAgent: {
        reason: say(
          "에이전트의 이번 달 예산을 다 써서 답하지 못했습니다.",
          "The agent's budget for this month is used up, so I couldn't answer.",
          "エージェントの今月の予算を使い切ったため、回答できませんでした。",
        ),
        next: OWNER_RAISES,
      },
      budgetAccountAgentAndUnknownPrice: {
        reason: say(
          "에이전트의 이번 달 예산을 다 썼고 비용을 셀 수 없는 호출이나 모델도 있어 답하지 못했습니다.",
          "The agent's budget for this month is used up, and a call or model has a cost that can't be counted, so I couldn't answer.",
          "エージェントの今月の予算を使い切り、費用を数えられない呼び出しかモデルもあるため、回答できませんでした。",
        ),
        next: say(
          "워크스페이스 오너에게 예산과 모델을 확인해 달라고 해 주세요.",
          "Ask a workspace owner to check the budget and the model.",
          "ワークスペースオーナーに予算とモデルの確認を依頼してください。",
        ),
      },
      budgetReserve: {
        reason: say(
          "남은 예산이 한 번 부르기에 모자라 답하지 못했습니다.",
          "The budget left is too little for one call, so I couldn't answer.",
          "残りの予算が1回の呼び出しに足りず、回答できませんでした。",
        ),
        next: OWNER_RAISES,
      },
      budgetHeld: {
        reason: say(
          "다른 일이 남은 예산을 잡고 있어 답하지 못했습니다.",
          "Other work is holding the budget that is left, so I couldn't answer.",
          "ほかの作業が残りの予算を確保しているため、回答できませんでした。",
        ),
        next: say(
          "그 일이 끝난 뒤 다시 멘션해 주세요.",
          "Mention me again once that work ends.",
          "その作業が終わってから、もう一度メンションしてください。",
        ),
      },
      budgetReserveUnasked: {
        emptied: "unanswered",
        reason: say(
          "남은 예산이 한 번 부르기에 모자라 스스로 답하지 않았습니다.",
          "The budget left is too little for one call, so I did not answer on my own.",
          "残りの予算が1回の呼び出しに足りず、自分からは回答しませんでした。",
        ),
        next: OWNER_RAISES,
      },
      budgetHeldUnasked: {
        emptied: "unanswered",
        reason: say(
          "다른 일이 남은 예산을 잡고 있어 스스로 답하지 않았습니다.",
          "Other work is holding the budget that is left, so I did not answer on my own.",
          "ほかの作業が残りの予算を確保しているため、自分からは回答しませんでした。",
        ),
        next: say(
          "그 일이 끝난 뒤 멘션해 주세요.",
          "Mention me once that work ends.",
          "その作業が終わってから、メンションしてください。",
        ),
      },
    },
  }),

  "call.budget": answer({
    on: "call.unpaid",
    sign: "not_done",
    to: "one",
    says: {
      budgetAccountUser: {
        everyone: "everyone.requestUnanswered",
        reason: say(
          "내 이번 달 예산을 다 써서 답하지 못했습니다.",
          "Your budget for this month is used up, so I couldn't answer.",
          "あなたの今月の予算を使い切ったため、回答できませんでした。",
        ),
        next: say(
          "다음 달 1일(UTC)에 풀립니다.",
          "It lifts on the 1st of next month (UTC).",
          "来月1日（UTC）に解除されます。",
        ),
      },
      agentBudgetZeroAdmin: {
        everyone: "everyone.requestUnanswered",
        reason: NO_BUDGET,
        next: say(
          "예산을 정하면 바로 움직입니다.",
          "It runs as soon as you set one.",
          "予算を設定するとすぐに動きます。",
        ),
      },
      agentBudgetZeroAgentAdmin: {
        everyone: "everyone.requestUnanswered",
        reason: NO_BUDGET,
        next: say(
          "워크스페이스 오너({admins})가 예산을 정하면 움직입니다.",
          "It runs once a workspace owner ({admins}) sets one.",
          "ワークスペースオーナー（{admins}）が予算を設定すると動きます。",
        ),
      },
      agentBudgetZeroMember: {
        everyone: "everyone.requestUnanswered",
        reason: say(
          "월 예산이 없어 지금은 움직이지 않습니다.",
          "It has no monthly budget, so it does not run now.",
          "月間予算がないため、今は動きません。",
        ),
        next: say(
          "워크스페이스 오너({admins})가 예산을 정하면 쓸 수 있습니다.",
          "You can use it once a workspace owner ({admins}) sets one.",
          "ワークスペースオーナー（{admins}）が予算を設定すると使えます。",
        ),
      },
      agentUnavailable: {
        reason: withheld(
          say(
            "지금은 쓸 수 없습니다.",
            "Not available right now.",
            "現在は使えません。",
          ),
          "The reader is from outside the workspace.",
        ),
      },
      budgetUntold: {
        reason: withheld(
          say(
            "지금은 답할 수 없습니다.",
            "I can't answer right now.",
            "今は回答できません。",
          ),
          "The reader is from outside the workspace.",
        ),
        next: say(
          "이 에이전트를 관리하는 사람에게 알려 주세요.",
          "Please tell whoever manages this agent.",
          "このエージェントを管理している人に知らせてください。",
        ),
      },
    },
  }),

  "price.unknown": result({
    on: "call.unpriced",
    sign: "not_done",
    to: "thread",
    emptied: "notDone",
    says: {
      sessionLimitUnknownPrice: {
        reason: UNCOUNTED,
        next: say(
          "단가를 아는 모델로 새 작업을 맡기거나 워크스페이스 오너에게 문의해 주세요.",
          "Start a new task on a model with a known price, or ask a workspace owner.",
          "単価が分かるモデルで新しい作業を頼むか、ワークスペースオーナーに問い合わせてください。",
        ),
      },
      unknownPriceTokens: {
        reason: UNCOUNTED,
        next: say(
          "단가를 아는 모델로 바꾸거나, 이번 달 호출 때문이면 다음 달 1일(UTC)까지 기다려 주세요.",
          "Switch to a model with a known price, or if a call this month is the reason, wait until the 1st of next month (UTC).",
          "単価が分かるモデルに替えるか、今月の呼び出しが原因なら来月1日（UTC）まで待ってください。",
        ),
      },
    },
  }),

  "session.limit": ask({
    on: "session.over_limit",
    sign: "stopped",
    to: "thread",
    act: { by: "owner" },
    until: "work_goes_on",
    emptied: "notDone",
    says: {
      sessionLimitSpend: {
        decide: say(
          "이 세션의 비용이나 토큰 한도에 닿아 이어 가지 못했습니다.",
          "This session reached its cost or token limit, so it can't go on.",
          "このセッションの費用かトークンの上限に達したため、続けられませんでした。",
        ),
        effect: say(
          `워크스페이스 오너가 ${LIMITS.ko}에서 '세션당 최대 비용'과 '세션당 최대 토큰' 가운데 닿은 한도를 모두 올리면 풀립니다.`,
          `It lifts when a workspace owner raises every limit reached, “Max cost per session” or “Max tokens per session”, under ${LIMITS.en}.`,
          `ワークスペースオーナーが「${LIMITS.ja}」で、「セッションあたりの最大コスト」と「セッションあたりの最大トークン数」のうち達した上限をすべて上げると解除されます。`,
        ),
      },
    },
  }),
  "session.limitAsked": answer({
    on: "session.limit_asked",
    sign: "stopped",
    to: "one",
    says: {
      workPausedOverBudget: {
        reason: say(
          "이 작업이 정해진 한도에 닿아 이어 갈 수 없습니다.",
          "This task reached the limit set for it, so it can't go on.",
          "この作業は決められた上限に達したため、続けられません。",
        ),
        next: say(
          "워크스페이스 오너에게 한도를 올려 달라고 해 주세요.",
          "Ask a workspace owner to raise the limit.",
          "ワークスペースオーナーに上限を上げるよう依頼してください。",
        ),
      },
    },
  }),

  "budget.line": result({
    on: "budget.crossed",
    sign: "stopped",
    to: "thread",
    emptied: "own",
    says: {
      budgetAlert80: {
        done: say(
          "이번 달 예산의 80%를 썼습니다.",
          "80% of this month's budget is used.",
          "今月の予算の80%を使いました。",
        ),
        next: say(
          "다 쓰면 모든 일을 멈추고 다음 달 1일에 다시 시작하며, 워크스페이스 오너가 예산을 올릴 수 있습니다.",
          "Once it is all used, all work stops until the 1st of next month; a workspace owner can raise the budget.",
          "使い切るとすべての作業を停止し来月1日に再開しますが、ワークスペースオーナーが予算を上げられます。",
        ),
      },
      budgetAlert100: {
        reason: say(
          "이번 달 예산을 다 써서 모든 일을 멈췄습니다.",
          "This month's budget is used up, so all work has stopped.",
          "今月の予算を使い切ったため、すべての作業を停止しました。",
        ),
        next: ALERT_RAISES,
      },
      budgetAlert100Short: {
        reason: say(
          "남은 예산이 한 번 부르기에 모자라 모든 일을 멈췄습니다.",
          "The budget left is too little for one call, so all work has stopped.",
          "残りの予算が1回の呼び出しに足りず、すべての作業を停止しました。",
        ),
        next: ALERT_RAISES,
      },
    },
  }),

  "github.missing": result({
    on: "start.not_connected",
    sign: "not_done",
    to: "thread",
    emptied: "notStarted",
    says: {
      githubRepositoryNotChosen: {
        reason: say(
          "쓸 저장소가 골라지지 않아 시작하지 못했습니다.",
          "No repository has been chosen for this agent, so it couldn't start.",
          "使うリポジトリが選ばれていないため、開始できませんでした。",
        ),
        next: say(
          "에이전트 관리자가 저장소를 고른 뒤 다시 멘션해 주세요.",
          "Mention me again once an agent manager has chosen one.",
          "エージェント管理者がリポジトリを選んでから、もう一度メンションしてください。",
        ),
      },
      githubSetupUnknown: {
        reason: say(
          "쓸 수 있는 저장소가 없거나 GitHub 설정을 읽지 못해 시작하지 못했습니다.",
          "It has no repository it can use or its GitHub settings can't be read, so it couldn't start.",
          "使えるリポジトリがないか、GitHub設定を読み取れないため、開始できませんでした。",
        ),
        next: CONNECTED_THEN_MENTION,
      },
      githubAppMissing: {
        emptied: "notDone",
        reason: say(
          "이 저장소에 GitHub App이 없어 시작하지 못했습니다.",
          "This repository doesn't have the GitHub App, so it couldn't start.",
          "このリポジトリにGitHub Appがないため、開始できませんでした。",
        ),
        next: say(
          "워크스페이스 오너가 연결한 뒤 다시 멘션해 주세요.",
          "Mention me again once a workspace owner has connected it.",
          "ワークスペースオーナーが接続してから、もう一度メンションしてください。",
        ),
      },
    },
  }),

  "task.notStarted": result({
    on: "start.refused",
    sign: "not_done",
    to: "thread",
    emptied: "own",
    says: {
      rolloutLowered: {
        emptied: "requestUnanswered",
        reason: say(
          "에이전트가 꺼져 있어 요청을 처리하지 못했습니다.",
          "This agent is turned off, so your request could not be handled.",
          "エージェントがオフになっているため、リクエストを処理できませんでした。",
        ),
        next: "none",
      },
      taskFailed: {
        reason: withheld(
          say(
            "작업을 시작하지 못했습니다.",
            "The task couldn't be started.",
            "作業を始められませんでした。",
          ),
          "Its person alone is told of a refusal.",
        ),
        next: "none",
      },
      taskLate: {
        emptied: "notStarted",
        reason: say(
          "시작하기로 한 지 24시간이 지나 시작하지 않았습니다.",
          "More than 24 hours passed since this was taken on, so it was not started.",
          "始めると決めてから24時間が過ぎたため、始めませんでした。",
        ),
        next: say(
          "아직 필요하면 다시 부탁해 주세요.",
          "If you still need it, please ask again.",
          "まだ必要な場合は、もう一度頼んでください。",
        ),
      },
      routeFailed: {
        reason: withheld(
          say(
            "작업에 넘기지 못했습니다.",
            "This couldn't be handed to the task.",
            "作業に引き継げませんでした。",
          ),
          "Its person alone is told of a refusal.",
        ),
        next: "none",
      },
      reminderTaskPaused: {
        emptied: "notDone",
        reason: say(
          "작업이 일시 정지되어 있어 리마인드를 전하지 못했습니다.",
          "The task is paused, so its reminder couldn't be passed on.",
          "作業が一時停止しているため、リマインドを伝えられませんでした。",
        ),
        next: say(
          "웹에서 작업을 다시 시작한 뒤 저를 멘션해 다시 부탁해 주세요.",
          "Resume the task on the web, then mention me to ask again.",
          "Webで作業を再開してから、私をメンションしてもう一度依頼してください。",
        ),
      },
      reminderNotPassedOn: {
        emptied: "notDone",
        reason: unknown(
          say(
            "리마인드를 작업에 전하지 못했습니다.",
            "The reminder couldn't be passed on to the task.",
            "リマインドを作業に伝えられませんでした。",
          ),
          "Its person alone is told of a refusal.",
        ),
        next: say(
          "아직 필요하면 저를 멘션해 다시 부탁해 주세요.",
          "If you still need it, mention me to ask again.",
          "まだ必要な場合は、私をメンションしてもう一度依頼してください。",
        ),
      },
      taskAgentStopped: {
        sign: "stopped",
        reason: say(
          "에이전트가 긴급 정지되어 작업을 취소했습니다.",
          "The agent was emergency-stopped, so the task was cancelled.",
          "エージェントが緊急停止されたため、作業を取り消しました。",
        ),
        next: "none",
      },
      taskWorkspaceStopped: {
        sign: "stopped",
        reason: say(
          "워크스페이스가 긴급 정지되어 작업을 취소했습니다.",
          "The workspace was emergency-stopped, so the task was cancelled.",
          "ワークスペースが緊急停止されたため、作業を取り消しました。",
        ),
        next: "none",
      },
      taskChannelStopped: {
        sign: "stopped",
        reason: say(
          "이 채널에서 에이전트가 긴급 정지되어 작업을 취소했습니다.",
          "The agent was emergency-stopped in this channel, so the task was cancelled.",
          "このチャンネルでエージェントが緊急停止されたため、作業を取り消しました。",
        ),
        next: "none",
      },
      taskStopOver: {
        sign: "stopped",
        emptied: "notDone",
        reason: say(
          "에이전트가 잠시 멈춰 이 부탁을 끝내지 못했습니다.",
          "The agent was stopped for a while, so it didn't finish this request.",
          "エージェントが一時停止していたため、この依頼を完了できませんでした。",
        ),
        next: say(
          "지금은 쓸 수 있으니 필요하면 다시 부탁해 주세요.",
          "It is available again, so ask again if you still need this.",
          "今は使えるので、必要な場合はもう一度頼んでください。",
        ),
      },
    },
  }),

  "turn.failed": result({
    on: "turn.failed",
    sign: "not_done",
    to: "thread",
    emptied: "notDone",
    says: {
      failed: {
        reason: unknown(
          say(
            "오류로 요청을 처리하지 못했습니다.",
            "Your request couldn't be handled because of an error.",
            "エラーのためリクエストを処理できませんでした。",
          ),
          "Every refusal without words of its own ends here.",
        ),
        next: say(
          "잠시 뒤 다시 시도해 주세요.",
          "Try again in a moment.",
          "しばらくしてからもう一度お試しください。",
        ),
      },
    },
  }),

  // What everyone in the thread is told where one person is told the reason.
  "everyone.requestUnanswered": result({
    on: "call.over_budget",
    beside: "call.budget",
    sign: "not_done",
    to: "thread",
    emptied: "own",
    says: {
      "everyone.requestUnanswered": {
        reason: withheld(
          say(
            "이 부탁에는 답하지 못했습니다.",
            "This request could not be answered.",
            "この依頼には回答できませんでした。",
          ),
          "Who asked is told of the budget alone.",
        ),
        next: "none",
      },
    },
  }),
  "everyone.taskNotStarted": result({
    on: "start.refused",
    beside: "storageLimit",
    sign: "not_done",
    to: "thread",
    emptied: "own",
    says: {
      "everyone.taskNotStarted": {
        reason: withheld(
          say(
            "작업을 시작하지 못했습니다.",
            "The task could not be started.",
            "作業を始められませんでした。",
          ),
          "Who asked is told of the limit alone.",
        ),
        next: "none",
      },
    },
  }),
} as const;

import { say } from "../definition.ts";
import { answer, ask, result, withheld } from "../line.ts";

const WAITS_FOR_APPROVAL = say(
  "이 작업이 승인이나 답을 기다리며 멈춰 있습니다.",
  "This task is paused, waiting for an approval or an answer.",
  "この作業は承認か回答を待って停止しています。",
);
const ASK_MANAGER_TO_RECONNECT = say(
  "에이전트 관리자에게 다시 연결해 달라고 해 주세요.",
  "Ask an agent manager to connect it again.",
  "エージェント管理者に再接続を依頼してください。",
);
const CONNECTION_ENDED = say(
  "{server} 연결이 풀려 쓰지 못했습니다.",
  "The {server} connection has ended, so it couldn't be used.",
  "{server}の接続が切れているため、使えませんでした。",
);
const NOT_CONNECTED = say(
  "{server} 계정이 연결되어 있지 않아 쓰지 못했습니다.",
  "Your {server} account isn't connected, so it couldn't be used.",
  "{server}のアカウントが連携されていないため、使えませんでした。",
);
const ACCOUNT_REFUSED = say(
  "{server}에서 이 계정으로는 할 수 없다고 했습니다.",
  "{server} said this account can't do that.",
  "{server}から、このアカウントではできないと返答がありました。",
);
const PASSED = say(
  "그 사이 다른 이야기를 해서 앞의 일은 이어서 하지 않았으니, 필요하면 다시 부탁해 주세요.",
  "We had moved on to something else, so ask me again if you still need the earlier task.",
  "その間に別の話をしていて前の作業は続けていないため、必要な場合はもう一度依頼してください。",
);

const SEE_RESULT = say(
  "[웹에서 결과 보기]",
  "[View the result on the web]",
  "[Webで結果を見る]",
);

/** What a person is asked to allow, answer, connect or sign in to. */
export const REQUEST_LINES = {
  "request.permission": ask({
    on: "request.opened",
    sign: "your_turn",
    to: "thread",
    act: "button",
    until: "request_settled",
    emptied: "gone",
    says: {
      "request.permission": {
        decide: say(
          "도구 사용 허용이 필요합니다.",
          "A tool needs your permission.",
          "ツールの使用許可が必要です。",
        ),
        effect: "on_button",
      },
    },
    becomes: {
      "request.granted": {
        sign: "done",
        emptied: "allowed",
        done: say("허용했습니다.", "Allowed.", "許可しました。"),
      },
      // A card whose end is not for its reader: granted, refused and expired
      // read alike.
      "request.overUntold": {
        sign: "note",
        emptied: "over",
        done: say(
          "이 요청은 끝났습니다.",
          "This request has ended.",
          "この依頼は終了しました。",
        ),
      },
      "request.refused": {
        sign: "not_done",
        emptied: "refused",
        done: say(
          "거절되어 실행하지 않습니다.",
          "Denied, so it isn't run.",
          "拒否されたため、実行しません。",
        ),
      },
      "request.over": {
        sign: "stopped",
        emptied: "over",
        reason: say(
          "아무도 답하지 않아 요청이 만료됐습니다.",
          "The request expired with no answer.",
          "回答がないままリクエストの期限が切れました。",
        ),
        next: "none",
      },
      requestsCancelledTeamChanged: {
        sign: "stopped",
        emptied: "requestCancelled",
        reason: say(
          "담당 팀이 바뀌어 기다리던 요청을 취소했습니다.",
          "The agent's responsible team changed, so the waiting request was cancelled.",
          "エージェントの担当チームが変わったため、待っていたリクエストを取り消しました。",
        ),
        next: say(
          "아직 필요하면 다시 요청해 주세요.",
          "If you still need it, please ask again.",
          "まだ必要な場合は、もう一度依頼してください。",
        ),
      },
    },
  }),

  "approval.reminder": ask({
    on: "request.parked",
    sign: "your_turn",
    to: "thread",
    act: "request",
    until: "request_settled",
    emptied: "gone",
    says: {
      approvalWaitParked: {
        decide: WAITS_FOR_APPROVAL,
        effect: say(
          "{time}까지 위 요청에 답하면 이어집니다.",
          "It goes on once the request above is answered by {time}.",
          "{time}までに上のリクエストに答えると続きます。",
        ),
      },
      approvalWaitReminder: {
        decide: WAITS_FOR_APPROVAL,
        effect: say(
          "{time}까지 위 요청에 답하면 이어집니다.",
          "It goes on once the request above is answered by {time}.",
          "{time}までに上のリクエストに答えると続きます。",
        ),
      },
      approvalWaitLastDay: {
        decide: WAITS_FOR_APPROVAL,
        effect: say(
          "요청은 내일 {time}에 만료되니 그 전에 답해 주세요.",
          "The request expires tomorrow, {time}, so please answer before then.",
          "リクエストは明日の{time}に期限が切れるため、それまでに答えてください。",
        ),
      },
    },
  }),

  "approval.expired": ask({
    on: "request.expired",
    sign: "stopped",
    to: "thread",
    act: "request",
    until: "work_goes_on",
    emptied: "expired",
    says: {
      approvalWaitExpired: {
        decide: say(
          "요청의 기한이 지나 작업을 멈췄습니다.",
          "The request expired, so this task is paused.",
          "リクエストの期限が切れたため、作業を一時停止しました。",
        ),
        effect: say(
          "위 요청에 답하면 이어집니다.",
          "It goes on once the request above is answered.",
          "上のリクエストに答えると続きます。",
        ),
      },
      approvalWaitEnded: {
        act: "write",
        decide: say(
          "답이 없이 요청의 기한이 지나 작업을 멈췄습니다.",
          "The request expired with no answer, so this task stopped.",
          "回答がないままリクエストの期限が切れたため、作業を止めました。",
        ),
        effect: say(
          "세션에 이어서 말하면 다시 합니다.",
          "Write in its session and it goes on.",
          "セッションで続けて話すと再開します。",
        ),
      },
      approvalWaitCut: {
        act: "write",
        decide: say(
          "요청의 기한이 지나 작업이 끊겼고, 바깥에 이미 반영됐을 수 있습니다.",
          "A request expired and cut off the work, which may already have taken effect outside.",
          "リクエストの期限が切れて作業が途切れ、すでに外部に反映されている可能性があります。",
        ),
        effect: say(
          "확인한 뒤 세션에 이어서 말하면 다시 합니다.",
          "Check it, then write in its session and it goes on.",
          "確認してからセッションで続けて話すと再開します。",
        ),
      },
    },
  }),

  "allow.unused": result({
    on: "request.unused",
    sign: "not_done",
    to: "thread",
    emptied: "notDone",
    says: {
      "allow.unused": {
        reason: say(
          "허용한 일이 실행되지 않은 채 작업이 끝났습니다.",
          "The work ended without running what was allowed.",
          "許可された操作が実行されないまま作業が終わりました。",
        ),
        next: say(
          "아직 필요하면 다시 요청해 주세요.",
          "If you still need it, please ask again.",
          "まだ必要な場合は、もう一度依頼してください。",
        ),
      },
    },
  }),

  noApprover: result({
    on: "request.no_one",
    sign: "not_done",
    to: "thread",
    emptied: "over",
    says: {
      noApprover: {
        reason: say(
          "승인할 수 있는 사람이 없어 진행하지 않았습니다.",
          "No one can approve this request, so it was not carried out.",
          "承認できる人がいないため、実行しませんでした。",
        ),
        next: say(
          "에이전트 관리자를 지정해 주세요.",
          "Please assign a manager to this agent.",
          "エージェントの管理者を指定してください。",
        ),
      },
      noApproverChannel: {
        reason: say(
          "이 채널에 승인할 수 있는 사람이 없어 진행하지 않았습니다.",
          "No one in this channel can approve this request, so it was not carried out.",
          "このチャンネルに承認できる人がいないため、実行しませんでした。",
        ),
        next: say(
          "에이전트 관리자가 채널에 참여하고 Slack 계정을 연결하게 해 주세요.",
          "Ask an agent manager to join this channel and link their Slack account.",
          "エージェント管理者に、このチャンネルへの参加とSlackアカウントの連携を依頼してください。",
        ),
      },
    },
  }),

  // `{place}`: "thread" or "channel", as the code channel has no thread.
  "account.ask": ask({
    on: "account.asked",
    sign: "your_turn",
    to: "one",
    act: "button",
    until: "account_settled",
    emptied: "gone",
    says: {
      "account.ask": {
        everyone: "account.asked",
        decide: say(
          "이 {place}에서 내 {server} 계정을 쓸까요?",
          "Use your {server} account in this {place}?",
          "この{place}で自分の{server}アカウントを使いますか？",
        ),
        effect: say(
          "답은 올리기 전에 먼저 보여 드립니다.",
          "You see each answer before it is posted.",
          "回答は投稿する前にお見せします。",
        ),
      },
      "account.connect": {
        everyone: "account.asked",
        act: "open",
        decide: say(
          "이 일에는 {server} 계정이 필요합니다.",
          "This needs your {server} account.",
          "この作業には{server}アカウントが必要です。",
        ),
        effect: say(
          "웹에서 연결하면 이 {place}에서 쓸지 묻겠습니다.",
          "Connect it on the web, and I'll ask whether to use it in this {place}.",
          "Webで連携すると、この{place}で使うかどうかをお聞きします。",
        ),
      },
    },
    becomes: {
      "account.chosen": {
        of: {
          taken: {
            sign: "done",
            done: say(
              "이 {place}에서 내 {server} 계정을 씁니다.",
              "Your {server} account is used in this {place}.",
              "この{place}で自分の{server}アカウントを使います。",
            ),
            next: say(
              "답은 올리기 전에 먼저 보여 드립니다.",
              "You see each answer before it is posted.",
              "回答は投稿する前にお見せします。",
            ),
          },
          declined: {
            sign: "done",
            done: say(
              "이 스레드에서는 내 {server} 계정을 쓰지 않습니다.",
              "Your {server} account is not used in this thread.",
              "このスレッドでは自分の{server}アカウントを使いません。",
            ),
            next: say(
              "쓰려면 채널에 새 글로 부탁해 주세요.",
              "To use it, ask in a new message in the channel.",
              "使う場合は、チャンネルに新しいメッセージで依頼してください。",
            ),
          },
          declined_in_channel: {
            sign: "done",
            done: say(
              "이 채널에서는 내 {server} 계정을 쓰지 않습니다.",
              "Your {server} account is not used in this channel.",
              "このチャンネルでは自分の{server}アカウントを使いません。",
            ),
            next: say(
              "쓰려면 다른 채널에 새 글로 부탁해 주세요.",
              "To use it, ask in a new message in another channel.",
              "使う場合は、別のチャンネルに新しいメッセージで依頼してください。",
            ),
          },
        },
      },
    },
  }),

  "account.asked": result({
    on: "account.waits",
    sign: "waiting",
    to: "answer",
    emptied: "gone",
    until: "account_asked_over",
    goes: true,
    says: {
      "account.asked": {
        reason: say(
          "{name} 님의 확인을 기다립니다.",
          "Waiting for {name} to decide.",
          "{name}さんの確認を待っています。",
        ),
        next: "waits",
      },
    },
  }),

  "account.hold": ask({
    on: "account.answer_held",
    sign: "your_turn",
    to: "one",
    act: "button",
    until: "request_settled",
    emptied: "gone",
    says: {
      "account.hold": {
        everyone: "account.asked",
        decide: say(
          "이 답을 {place}에 올릴까요?",
          "Post this answer to the {place}?",
          "この回答を{place}に投稿しますか？",
        ),
        effect: say(
          "올리면 채널 사람과, 웹에서 이 에이전트를 쓸 수 있는 사람이 모두 봅니다.",
          "Once posted, everyone in the channel can see it, and so can people who can use this agent on the web.",
          "投稿すると、チャンネルの全員と、Webでこのエージェントを使える人が見られます。",
        ),
      },
    },
  }),

  "account.used": result({
    on: "turn.answered",
    sign: "note",
    to: "answer",
    emptied: "gone",
    says: {
      "account.used": {
        of: {
          named: {
            done: say(
              "{name} 님의 {server} 계정을 썼습니다.",
              "Used {name}'s {server} account.",
              "{name}さんの{server}アカウントを使いました。",
            ),
          },
          // Where someone from outside reads it, no service is named.
          unnamed: {
            done: say(
              "{name} 님의 계정을 썼습니다.",
              "Used {name}'s account.",
              "{name}さんのアカウントを使いました。",
            ),
          },
        },
      },
    },
  }),

  // A post to a private channel takes its person being in it. By direct
  // message: Slack shows them nothing in a channel they left.
  "account.place": result({
    on: "account.post_held",
    sign: "waiting",
    to: "dm",
    emptied: "gone",
    says: {
      "account.checking": {
        reason: say(
          "결과를 올리기 전에 그 비공개 채널에 있는지 Slack에서 확인하고 있습니다.",
          "Before the result is posted, Slack is being asked whether you are in that private channel.",
          "結果を投稿する前に、その非公開チャンネルに参加しているかをSlackで確認しています。",
        ),
        next: say(
          "확인되면 올리겠습니다.",
          "It is posted once Slack confirms.",
          "確認できたら投稿します。",
        ),
      },
      "account.notInChannel": {
        sign: "not_passed_on",
        emptied: "notPosted",
        reason: say(
          "그 비공개 채널에 없어 결과를 올리지 않았습니다.",
          "The result wasn't posted because you aren't in that private channel.",
          "その非公開チャンネルに参加していないため、結果は投稿していません。",
        ),
        next: "none",
        link: SEE_RESULT,
      },
      "account.notChecked": {
        sign: "not_passed_on",
        emptied: "notPosted",
        reason: say(
          "그 비공개 채널에 있는지 확인하지 못해 결과를 올리지 않았습니다.",
          "The result wasn't posted because it couldn't be confirmed that you are in that private channel.",
          "その非公開チャンネルに参加しているか確認できなかったため、結果は投稿していません。",
        ),
        next: "none",
        link: SEE_RESULT,
      },
    },
  }),

  "account.stopped": result({
    on: "account.stopped",
    sign: "stopped",
    to: "thread",
    emptied: "stopped",
    says: {
      "account.stopped": {
        reason: withheld(
          say(
            "이 일은 여기서 멈췄습니다.",
            "This task stopped here.",
            "この作業はここで止まりました。",
          ),
          "What its person chose is theirs to tell.",
        ),
        next: "none",
      },
    },
  }),

  "account.declined": answer({
    on: "account.refused",
    sign: "not_done",
    to: "one",
    says: {
      "account.declined": {
        of: {
          thread: {
            everyone: "account.stopped",
            reason: say(
              "이 스레드에서는 {server} 계정을 쓰지 않기로 했습니다.",
              "You chose not to use your {server} account in this thread.",
              "このスレッドでは{server}アカウントを使わないことになっています。",
            ),
            next: say(
              "채널에 새 글로 부탁하면 다시 묻겠습니다.",
              "Ask in a new message in the channel and I'll ask you again.",
              "チャンネルに新しいメッセージで依頼すると、もう一度お聞きします。",
            ),
          },
          channel: {
            everyone: "account.stopped",
            reason: say(
              "이 채널에서는 {server} 계정을 쓰지 않기로 했습니다.",
              "You chose not to use your {server} account in this channel.",
              "このチャンネルでは{server}アカウントを使わないことになっています。",
            ),
            next: say(
              "다른 채널에 새 글로 부탁하면 다시 묻겠습니다.",
              "Ask in a new message in another channel and I'll ask you again.",
              "別のチャンネルに新しいメッセージで依頼すると、もう一度お聞きします。",
            ),
          },
        },
      },
    },
  }),

  "account.notPosted": answer({
    on: "account.settled",
    sign: "not_done",
    to: "one",
    says: {
      "account.dropped": {
        of: {
          chosen: {
            everyone: "account.stopped",
            done: say(
              "답을 {place}에 올리지 않았습니다.",
              "The answer was not posted to the {place}.",
              "回答を{place}に投稿しませんでした。",
            ),
            next: say(
              "웹에서 볼 수 있습니다.",
              "You can see it on the web.",
              "Webで見られます。",
            ),
          },
          failed: {
            everyone: "account.stopped",
            reason: say(
              "Slack이 받지 않아 답을 {place}에 올리지 못했습니다.",
              "Slack didn't take the answer, so it was not posted to the {place}.",
              "Slackが受け付けず、回答を{place}に投稿できませんでした。",
            ),
            next: say(
              "웹에서 볼 수 있습니다.",
              "You can see it on the web.",
              "Webで見られます。",
            ),
          },
        },
      },
      "account.changed": {
        everyone: "account.stopped",
        reason: say(
          "올리는 방식이 바뀌어 이번 답은 올리지 않았습니다.",
          "How answers are posted has changed, so this one was not posted.",
          "投稿の方法が変わったため、今回の回答は投稿しませんでした。",
        ),
        next: say(
          "다시 부탁하면 먼저 보여 드립니다.",
          "Ask again and I'll show it to you first.",
          "もう一度依頼すると、先にお見せします。",
        ),
      },
      "account.silent": {
        sign: "done",
        done: say(
          "일은 끝났지만 {place}에 올린 글은 없습니다.",
          "The work has ended, but nothing was posted to the {place}.",
          "作業は終わりましたが、{place}には何も投稿していません。",
        ),
        next: say(
          "한 일은 웹에서 볼 수 있습니다.",
          "You can see what was done on the web.",
          "何をしたかはWebで見られます。",
        ),
      },
    },
  }),

  ownAccountSignIn: answer({
    on: "account.sign_in",
    sign: "your_turn",
    to: "one",
    says: {
      ownAccountSignIn: {
        everyone: "everyone.confirmationSkipped",
        reason: say(
          "{servers}에 다시 로그인해야 합니다.",
          "You need to sign in again to {servers}.",
          "{servers}に再ログインが必要です。",
        ),
        next: say(
          "웹 콘솔의 {account}에서 로그인하면 다음 메시지부터 쓸 수 있습니다.",
          "Do so under {account} in the web console, and it works from your next message.",
          "Webコンソールの{account}からログインすると、次のメッセージから使えます。",
        ),
      },
    },
  }),
  "account.otherUsed": answer({
    on: "account.other",
    sign: "note",
    to: "one",
    says: {
      ownAccountSignInAgent: {
        everyone: "everyone.agentAccountUsed",
        done: say(
          "{servers}: 내 계정에 다시 로그인해야 해서 에이전트 계정으로 했습니다.",
          "{servers}: your own account needs signing in to again, so this was done on the agent's account.",
          "{servers}: 自分のアカウントに再ログインが必要なため、エージェントのアカウントで行いました。",
        ),
        next: say(
          "웹 콘솔의 {account}에서 다시 로그인할 수 있습니다.",
          "Sign in again under {account} in the web console.",
          "Webコンソールの{account}から再ログインできます。",
        ),
      },
      ownAccountSignInWorkspace: {
        everyone: "everyone.workspaceAccountUsed",
        done: say(
          "{servers}: 내 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했습니다.",
          "{servers}: your own account needs signing in to again, so this was done on the workspace's account.",
          "{servers}: 自分のアカウントに再ログインが必要なため、ワークスペースのアカウントで行いました。",
        ),
        next: say(
          "웹 콘솔의 {account}에서 다시 로그인할 수 있습니다.",
          "Sign in again under {account} in the web console.",
          "Webコンソールの{account}から再ログインできます。",
        ),
      },
    },
  }),

  "tool.connect": ask({
    on: "tool.unconnected",
    sign: "your_turn",
    to: "one",
    act: "open",
    until: "account_settled",
    emptied: "gone",
    says: {
      "tool.reconnect_own": {
        of: {
          goes_on: {
            everyone: "account.asked",
            decide: CONNECTION_ENDED,
            effect: say(
              "다시 연결하면 이 일을 이어서 합니다.",
              "Connect it again and I'll go on with this.",
              "再接続すると、この作業を続けます。",
            ),
          },
          ask_again: {
            everyone: "account.asked",
            decide: CONNECTION_ENDED,
            effect: say(
              "웹에서 다시 연결한 뒤 한 번 더 부탁해 주세요.",
              "Connect it again on the web, then ask me again.",
              "Webで連携し直してから、もう一度依頼してください。",
            ),
          },
        },
      },
      "tool.connect_own": {
        of: {
          goes_on: {
            everyone: "account.asked",
            decide: NOT_CONNECTED,
            effect: say(
              "연결하면 이 일을 이어서 합니다.",
              "Connect it and I'll go on with this.",
              "連携すると、この作業を続けます。",
            ),
          },
          ask_again: {
            everyone: "account.asked",
            decide: NOT_CONNECTED,
            effect: say(
              "웹에서 연결한 뒤 다시 부탁해 주세요.",
              "Connect it on the web, then ask me again.",
              "Webで連携してから、もう一度依頼してください。",
            ),
          },
        },
      },
      "tool.reconnect": {
        of: {
          agent: {
            everyone: "everyone.serverReconnect",
            act: { by: "agent_manager" },
            decide: CONNECTION_ENDED,
            effect: ASK_MANAGER_TO_RECONNECT,
          },
          workspace: {
            everyone: "everyone.serverReconnect",
            act: { by: "owner" },
            decide: CONNECTION_ENDED,
            effect: say(
              "워크스페이스 오너에게 다시 연결해 달라고 해 주세요.",
              "Ask a workspace owner to connect it again.",
              "ワークスペースオーナーに再接続を依頼してください。",
            ),
          },
        },
      },
      "tool.unconnected": {
        everyone: "everyone.serverUnconnected",
        act: { by: "agent_manager" },
        decide: say(
          "{server}에 연결된 계정이 없어 쓰지 못했습니다.",
          "No account is connected to {server}, so it couldn't be used.",
          "{server}に接続されたアカウントがないため、使えませんでした。",
        ),
        effect: say(
          "에이전트 관리자에게 연결해 달라고 해 주세요.",
          "Ask an agent manager to connect one.",
          "エージェント管理者に接続を依頼してください。",
        ),
      },
    },
  }),
  "tool.refused": answer({
    on: "tool.refused",
    sign: "not_done",
    to: "one",
    says: {
      "tool.refused_own": {
        everyone: "everyone.confirmationSkipped",
        reason: ACCOUNT_REFUSED,
        next: say(
          "{server}에서 계정의 권한을 확인해 주세요.",
          "Check the account's permissions in {server}.",
          "{server}でアカウントの権限を確認してください。",
        ),
      },
      "tool.refused": {
        of: {
          agent: {
            everyone: "everyone.serverRefused",
            reason: ACCOUNT_REFUSED,
            next: say(
              "에이전트 관리자에게 계정의 권한을 확인해 달라고 해 주세요.",
              "Ask an agent manager to check the account's permissions.",
              "エージェント管理者に、アカウントの権限の確認を依頼してください。",
            ),
          },
          workspace: {
            everyone: "everyone.serverRefused",
            reason: ACCOUNT_REFUSED,
            next: say(
              "워크스페이스 오너에게 계정의 권한을 확인해 달라고 해 주세요.",
              "Ask a workspace owner to check the account's permissions.",
              "ワークスペースオーナーに、アカウントの権限の確認を依頼してください。",
            ),
          },
        },
      },
    },
  }),
  "tool.off": result({
    on: "tool.off",
    sign: "not_done",
    to: "thread",
    emptied: "toolUnused",
    says: {
      "tool.off": {
        of: {
          new_session: {
            reason: say(
              "이 작업에서는 에이전트의 {server} 계정을 쓸 수 없습니다.",
              "The agent's {server} account can't be used in this task.",
              "この作業では、エージェントの{server}アカウントを使えません。",
            ),
            next: say(
              "새 작업을 직접 시작해 다시 부탁해 주세요.",
              "Start a new task yourself and ask me again there.",
              "ご自身で新しい作業を始めて、もう一度依頼してください。",
            ),
          },
          new_key: {
            reason: say(
              "이 API 키로는 에이전트의 {server} 계정을 쓸 수 없습니다.",
              "The agent's {server} account can't be used with this API key.",
              "このAPIキーでは、エージェントの{server}アカウントを使えません。",
            ),
            next: say(
              "에이전트의 팀 사람이나 에이전트 관리자가 만든 새 키로 새 세션을 시작해 주세요.",
              "Start a new session with a key made by someone on the agent's team or an agent manager.",
              "エージェントのチームの人かエージェント管理者が作った新しいキーで、新しいセッションを始めてください。",
            ),
          },
          blocked: {
            reason: say(
              "{server}의 이 도구는 쓰지 못하게 설정되어 있습니다.",
              "This {server} tool is set not to be used.",
              "{server}のこのツールは、使わないように設定されています。",
            ),
            next: say(
              "필요하면 에이전트 관리자에게 물어봐 주세요.",
              "If you need it, ask an agent manager.",
              "必要な場合は、エージェント管理者に相談してください。",
            ),
          },
          unavailable: {
            reason: say(
              "지금은 {server} 서버를 쓸 수 없습니다.",
              "{server} can't be used right now.",
              "今は{server}を使えません。",
            ),
            next: say(
              "워크스페이스 오너에게 확인해 달라고 해 주세요.",
              "Ask a workspace owner to check it.",
              "ワークスペースオーナーに確認を依頼してください。",
            ),
          },
        },
      },
    },
  }),
  "tool.passed": answer({
    on: "tool.passed",
    sign: "not_done",
    to: "one",
    says: {
      "tool.passed": {
        of: {
          again: {
            done: say(
              "{server}에 다시 연결됐습니다.",
              "{server} is connected again.",
              "{server}に再接続されました。",
            ),
            next: PASSED,
          },
          first: {
            done: say(
              "{server}에 연결됐습니다.",
              "{server} is connected.",
              "{server}に接続されました。",
            ),
            next: PASSED,
          },
        },
      },
    },
  }),

  "tools.unused": answer({
    on: "call.went_without",
    sign: "not_done",
    to: "one",
    says: {
      workspaceToolsSharedChannel: {
        everyone: "everyone.toolsUnused",
        reason: say(
          "다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스 도구를 쓰지 않았습니다.",
          "This channel is shared with another organization or has an invitation pending, so workspace tools were not used.",
          "他の組織と共有中か招待中のチャンネルのため、ワークスペースのツールは使いませんでした。",
        ),
      },
      workspaceToolsRequester: {
        everyone: "everyone.toolsUnused",
        reason: say(
          "게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스 도구를 쓰지 않았습니다.",
          "A guest or someone from another organization took part in this request, so workspace tools were not used.",
          "ゲストか他の組織の人が加わった依頼のため、ワークスペースのツールは使いませんでした。",
        ),
      },
      workspaceToolsUnconfirmed: {
        everyone: "everyone.toolsUnused",
        reason: say(
          "Slack에서 채널 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스 도구를 쓰지 않았습니다.",
          "Slack couldn't confirm whether this channel is shared or who asked, so workspace tools were not used.",
          "Slackでチャンネルの共有状況か依頼した人を確認できなかったため、ワークスペースのツールは使いませんでした。",
        ),
      },
      workspaceToolsEarlierRequester: {
        everyone: "everyone.toolsUnused",
        reason: say(
          "게스트이거나 확인되지 않은 사람이 참여한 작업이라 연결된 도구를 쓰지 못했습니다.",
          "A guest or someone who couldn't be confirmed took part in this task, so connected tools were not used.",
          "ゲストか確認できない人が参加した作業のため、接続されたツールを使えませんでした。",
        ),
        next: say(
          "잠시 뒤 다시 멘션하거나 새 작업으로 시작해 주세요.",
          "Mention me again in a moment, or start a new task.",
          "しばらくしてからもう一度メンションするか、新しい作業として始めてください。",
        ),
      },
      githubRefused: {
        everyone: "everyone.githubUnused",
        reason: say(
          "게스트이거나 확인되지 않은 사람이 참여해 GitHub 도구를 쓰지 않았습니다.",
          "A guest or someone who couldn't be confirmed took part in this task, so GitHub tools were not used.",
          "ゲストか確認できない人が参加したため、GitHubのツールは使いませんでした。",
        ),
        next: say(
          "워크스페이스 멤버가 이어서 요청하면 쓸 수 있습니다.",
          "They work when a workspace member asks next.",
          "ワークスペースのメンバーが続けて依頼すれば使えます。",
        ),
      },
    },
  }),

  "egress.blocked": answer({
    on: "address.blocked",
    sign: "not_done",
    to: "one",
    says: {
      egressDenied: {
        everyone: "everyone.addressesUnopened",
        reason: say(
          "허용되지 않은 주소라 막혔습니다: {hosts}.",
          "These addresses are not allowed, so they were blocked: {hosts}.",
          "許可されていない宛先のため、ブロックされました: {hosts}。",
        ),
        next: say(
          "워크스페이스 오너만 열 수 있고, 일을 시킨 멤버와 에이전트 관리자는 웹에서 허용을 요청할 수 있습니다.",
          "Only a workspace owner can open them; the member who asked and an agent manager can request it on the web.",
          "開けるのはワークスペースオーナーだけで、作業を頼んだメンバーとエージェント管理者はWebで許可を依頼できます。",
        ),
      },
      egressDeniedWithheld: {
        everyone: "everyone.addressesUnopened",
        reason: say(
          "허용되지 않은 바깥 주소가 막혔습니다.",
          "Some outside addresses are not allowed and were blocked.",
          "許可されていない外部の宛先がブロックされました。",
        ),
        next: say(
          "주소는 에이전트 관리자가 콘솔의 접속 기록에서 볼 수 있습니다.",
          "An agent manager can see them in the console under Access log.",
          "宛先は、エージェント管理者がコンソールの「アクセス記録」で確認できます。",
        ),
      },
    },
  }),

  addressAsk: ask({
    on: "address.asked",
    sign: "your_turn",
    to: "one",
    act: "button",
    until: "address_settled",
    emptied: "gone",
    says: {
      addressAsk: {
        decide: say(
          "{address}이(가) 막혀 있습니다.",
          "{address} is blocked.",
          "{address}がブロックされています。",
        ),
        effect: say(
          "누르면 워크스페이스 오너에게 허용 요청이 갑니다.",
          "Press to ask the workspace owners to allow it.",
          "押すと、ワークスペースオーナーに許可の依頼が届きます。",
        ),
      },
    },
    becomes: {
      addressAsked: {
        sign: "done",
        done: say(
          "{address}의 허용을 요청했습니다.",
          "Asked to allow {address}.",
          "{address}の許可を依頼しました。",
        ),
        next: say(
          "워크스페이스 오너가 허용하면 열립니다.",
          "It opens once a workspace owner allows it.",
          "ワークスペースオーナーが許可すると開きます。",
        ),
      },
      addressAskedBefore: {
        sign: "note",
        done: say(
          "{address}의 허용은 이미 요청되어 있습니다.",
          "{address} was asked for already.",
          "{address}の許可はすでに依頼されています。",
        ),
        next: say(
          "워크스페이스 오너가 허용하면 열립니다.",
          "It opens once a workspace owner allows it.",
          "ワークスペースオーナーが許可すると開きます。",
        ),
      },
      addressAskOpen: {
        sign: "note",
        done: say(
          "{address}은(는) 이미 허용되어 있습니다.",
          "{address} is already allowed.",
          "{address}はすでに許可されています。",
        ),
      },
      addressAskShut: {
        sign: "not_done",
        reason: say(
          "{address}은(는) 워크스페이스 오너가 막아 둔 주소라 요청할 수 없습니다.",
          "A workspace owner has blocked {address}, so it can't be asked for.",
          "{address}はワークスペースオーナーがブロックした宛先のため、依頼できません。",
        ),
      },
    },
  }),

  // What everyone in the thread is told where one person is told the reason.
  "everyone.toolsUnused": result({
    on: "turn.answered",
    beside: "tools.unused",
    sign: "not_done",
    to: "answer",
    emptied: "own",
    says: {
      "everyone.toolsUnused": {
        reason: withheld(
          say(
            "연결된 도구는 쓰지 않았습니다.",
            "The connected tools were not used.",
            "接続されたツールは使いませんでした。",
          ),
          "It is of who asked, who is told of it alone.",
        ),
        next: "none",
      },
      "everyone.githubUnused": {
        reason: withheld(
          say(
            "GitHub 도구는 쓰지 않았습니다.",
            "The GitHub tools were not used.",
            "GitHubのツールは使いませんでした。",
          ),
          "It is of who asked, who is told of it alone.",
        ),
        next: "none",
      },
    },
  }),
  "everyone.addressesUnopened": result({
    on: "turn.answered",
    beside: "egress.blocked",
    sign: "not_done",
    to: "answer",
    emptied: "own",
    says: {
      "everyone.addressesUnopened": {
        reason: say(
          "허용되지 않은 주소가 있어 열지 못했습니다.",
          "An address that is not allowed could not be opened.",
          "許可されていないアドレスがあり、開けませんでした。",
        ),
        next: "none",
      },
    },
  }),
  "everyone.confirmationSkipped": result({
    on: "turn.answered",
    beside: "ownAccountSignIn",
    sign: "not_done",
    to: "answer",
    emptied: "partNotDone",
    says: {
      "everyone.confirmationSkipped": {
        reason: say(
          "{name} 님의 확인이 필요한 부분은 하지 못했습니다.",
          "The part that needs {name} to confirm was not done.",
          "{name}さんの確認が必要な部分はできませんでした。",
        ),
        next: "none",
      },
    },
  }),
  "everyone.serverUnused": result({
    on: "turn.answered",
    beside: "tool.connect",
    sign: "not_done",
    to: "answer",
    emptied: "toolUnused",
    says: {
      "everyone.serverReconnect": {
        reason: say(
          "{server} 연결이 풀려 있어 쓰지 못했습니다.",
          "The {server} connection had ended, so it was not used.",
          "{server}の接続が切れていたため、使えませんでした。",
        ),
        next: "none",
      },
      "everyone.serverUnconnected": {
        reason: say(
          "{server} 연결이 없어 쓰지 못했습니다.",
          "{server} is not connected, so it was not used.",
          "{server}の接続がないため、使えませんでした。",
        ),
        next: "none",
      },
      "everyone.serverRefused": {
        reason: say(
          "{server}에서 이 일을 거절했습니다.",
          "{server} refused this.",
          "{server}がこの作業を拒否しました。",
        ),
        next: "none",
      },
      "everyone.serverUnnamed": {
        emptied: "own",
        reason: withheld(
          say(
            "연결된 도구 하나를 쓰지 못했습니다.",
            "One connected tool could not be used.",
            "接続されたツールを1つ使えませんでした。",
          ),
          "People from outside the workspace may read it.",
        ),
        next: "none",
      },
      "everyone.keyNotInside": {
        reason: withheld(
          say(
            "이 API 키로는 에이전트에 연결된 서비스를 쓸 수 없습니다.",
            "The services connected to the agent can't be used with this API key.",
            "このAPIキーでは、エージェントに接続されたサービスを使えません。",
          ),
          "Who made the key is not inside the agent: neither the service nor whose account it is is theirs to know.",
        ),
        next: say(
          "에이전트의 팀 사람이나 에이전트 관리자가 만든 새 키로 다시 부탁해 주세요.",
          "Ask again with a new key made by someone on the agent's team or an agent manager.",
          "エージェントのチームの人かエージェント管理者が作った新しいキーで、もう一度依頼してください。",
        ),
      },
    },
  }),
  "everyone.accountUsed": result({
    on: "turn.answered",
    beside: "account.otherUsed",
    sign: "note",
    to: "answer",
    emptied: "own",
    says: {
      "everyone.agentAccountUsed": {
        emptied: "agentAccountUsed",
        done: say(
          "{server}: 에이전트 계정으로 했습니다.",
          "{server}: done on the agent's account.",
          "{server}: エージェントのアカウントで行いました。",
        ),
      },
      "everyone.workspaceAccountUsed": {
        emptied: "workspaceAccountUsed",
        done: say(
          "{server}: 워크스페이스 계정으로 했습니다.",
          "{server}: done on the workspace's account.",
          "{server}: ワークスペースのアカウントで行いました。",
        ),
      },
    },
  }),
} as const;

import { type NoticeText, say } from "../definition.ts";
import { answer, ask, result, unknown, withheld } from "../line.ts";

const PRESS_AGAIN = say(
  "잠시 뒤 다시 눌러 주세요.",
  "Press it again in a moment.",
  "しばらくしてからもう一度押してください。",
);
const MENTION_TO_ASK = say(
  "저를 멘션해 다시 요청해 주세요.",
  "Mention me to ask again.",
  "私をメンションして、もう一度依頼してください。",
);
const WRITE_IT_ANEW = say(
  "필요한 내용을 새로 적어 주세요.",
  "Write what you need as a new message.",
  "必要な内容を新しく書いてください。",
);
const WRITE_AND_MENTION = say(
  "부탁할 내용을 직접 적어 멘션해 주세요.",
  "Write what you need and mention the agent.",
  "依頼の内容を書いてメンションしてください。",
);
const SEE_RUNS = say(
  "결과는 콘솔의 회차 기록에서 봐 주세요.",
  "See its runs in the console.",
  "結果はコンソールの実行記録で確認してください。",
);

/** A press that did nothing for now, and why is not known. */
const notNow = (said: NoticeText) => ({
  reason: unknown(said, "The press failed on the way and nothing says why."),
  next: PRESS_AGAIN,
});

/** What who pressed a button, or wrote a command, is told alone. */
export const PRESS_LINES = {
  "press.over": answer({
    on: "press.over",
    sign: "not_done",
    to: "one",
    says: {
      // Said of a routine nobody is told is there, too: it names no cause.
      pressOver: {
        reason: say(
          "이 버튼은 이제 쓸 수 없습니다.",
          "This button no longer works.",
          "このボタンはもう使えません。",
        ),
      },
      proposalOver: {
        reason: say(
          "이 제안은 이제 시작할 수 없습니다.",
          "This proposal can no longer be started.",
          "この提案はもう開始できません。",
        ),
        next: say(
          "필요하면 저를 멘션해 다시 요청해 주세요.",
          "Mention me to ask again if you still need it.",
          "必要なら私をメンションしてもう一度依頼してください。",
        ),
      },
      listenUndoElsewhere: {
        reason: say(
          "여기서는 되돌릴 수 없습니다.",
          "This can't be undone here.",
          "ここでは元に戻せません。",
        ),
        next: say(
          "웹 콘솔에서 바꿔 주세요.",
          "Change it in the web console.",
          "Webコンソールで変更してください。",
        ),
      },
      routineProposalShared: {
        reason: say(
          "다른 조직과 공유한 채널에서는 루틴을 만들 수 없습니다.",
          "Routines can't be made in a channel shared with another organization.",
          "他の組織と共有しているチャンネルではルーティンを作成できません。",
        ),
        next: say(
          "공유하지 않은 채널에서 요청해 주세요.",
          "Ask in a channel that isn't shared.",
          "共有していないチャンネルで依頼してください。",
        ),
      },
      // One line for what is not there and for what its reader may not see.
      "handoff.notHere": {
        reason: say(
          "여기서는 볼 수 없습니다.",
          "You can't see this here.",
          "ここでは表示できません。",
        ),
      },
      addressAskNotDenied: {
        reason: say(
          "이 주소가 막힌 기록이 없어 요청할 수 없습니다.",
          "There is no record of this address being blocked, so it can't be requested.",
          "このアドレスがブロックされた記録がないため、依頼できません。",
        ),
        next: say(
          "다시 막히면 그때 요청해 주세요.",
          "If it is blocked again, ask then.",
          "もう一度ブロックされたら、そのときに依頼してください。",
        ),
      },
      addressAskNotAllowable: {
        reason: say(
          "허용할 수 없는 주소라 요청할 수 없습니다.",
          "This address can't be allowed, so it can't be requested.",
          "許可できないアドレスのため、依頼できません。",
        ),
      },
      startFreshPressed: {
        sign: "note",
        reason: say(
          "이 버튼은 이제 쓰지 않습니다.",
          "This button is no longer used.",
          "このボタンは今は使いません。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 새로 시작합니다.",
          "Write in this thread and I'll start again.",
          "このスレッドに続けて書くと、新しく始めます。",
        ),
      },
      startFreshEnded: {
        sign: "note",
        reason: say(
          "이 작업은 이미 끝났습니다.",
          "This task has already ended.",
          "この作業はすでに終わっています。",
        ),
      },
      continueEdited: {
        reason: say(
          "원래 글이 바뀌어 이어서 할 수 없습니다.",
          "The original message was edited, so it can't be continued.",
          "元のメッセージが編集されたため、続けられません。",
        ),
        next: WRITE_IT_ANEW,
      },
      continueDeleted: {
        reason: say(
          "원래 글이 지워져 이어서 할 수 없습니다.",
          "The original message was deleted, so it can't be continued.",
          "元のメッセージが削除されたため、続けられません。",
        ),
        next: WRITE_IT_ANEW,
      },
      sharedAnswerOnWeb: {
        reason: say(
          "이 세션은 다른 사람도 볼 수 있어 DM에서는 답을 받지 않습니다.",
          "Others can see this session, so it takes no answers from a DM.",
          "このセッションは他の人も見られるため、DMでは回答を受け付けません。",
        ),
        next: say(
          "웹에서 답해 주세요.",
          "Please answer on the web.",
          "Webで回答してください。",
        ),
      },
      noteRetired: {
        reason: say(
          "지시와 함께 허용은 더는 제공하지 않습니다.",
          "Allow with instruction is no longer offered.",
          "「指示を付けて許可」は提供を終了しました。",
        ),
        next: say(
          "카드의 허용이나 거절을 눌러 주세요.",
          "Press Allow or Deny on the card.",
          "カードの「許可」か「拒否」を押してください。",
        ),
      },
      pressMismatch: {
        reason: say(
          "누른 글과 요청이 맞지 않아 처리할 수 없습니다.",
          "The request doesn't match this message, so it can't be done.",
          "押したメッセージとリクエストが合わないため、処理できません。",
        ),
      },
      pressEarlierCard: {
        reason: say(
          "예전에 올린 카드라 여기서는 처리할 수 없습니다.",
          "This is an earlier card and can no longer be handled here.",
          "以前のカードのため、ここでは処理できません。",
        ),
        next: say(
          "웹에서 답하거나 새 요청을 기다려 주세요.",
          "Answer on the web or wait for a new request.",
          "Webで回答するか、新しいリクエストをお待ちください。",
        ),
      },
      "request.unavailable": {
        reason: say(
          "이 창에는 이 요청을 담을 수 없습니다.",
          "This window can't hold this request.",
          "このウィンドウにはこのリクエストを表示できません。",
        ),
        next: say(
          "스레드의 안내를 확인해 주세요.",
          "See the message in the thread.",
          "スレッドの案内を確認してください。",
        ),
      },
      mcpAskExpired: {
        reason: say(
          "이 물음은 기한이 지나 닫혔습니다.",
          "This question has closed because its time ran out.",
          "この質問は期限が過ぎたため閉じました。",
        ),
        next: say(
          "필요하면 다시 요청해 주세요.",
          "Ask again if it is still needed.",
          "必要な場合は、もう一度依頼してください。",
        ),
      },
      mcpAskChanged: {
        reason: say(
          "버튼 내용이 저장된 물음과 맞지 않습니다.",
          "This button doesn't match the question that was saved.",
          "ボタンの内容が保存された質問と合いません。",
        ),
        next: say(
          "다시 요청해 주세요.",
          "Please ask again.",
          "もう一度依頼してください。",
        ),
      },
      mcpAskPostNotFound: {
        reason: say(
          "직접 쓴 요청 글을 찾지 못해 시작하지 못했습니다.",
          "No request you wrote yourself was found, so this couldn't start.",
          "ご自身が書いた依頼が見つからず、始められませんでした。",
        ),
        next: say(
          "필요한 내용을 이 스레드에 새로 적어 주세요.",
          "Write what you need in this thread.",
          "必要な内容をこのスレッドに新しく書いてください。",
        ),
      },
      listenUndoShared: {
        reason: say(
          "다른 조직에 공유했거나 초대 중인 채널이라 여기서는 되돌릴 수 없습니다.",
          "This channel is shared with another organization or has an invitation pending, so it can't be changed back here.",
          "他の組織と共有中か招待中のチャンネルのため、ここでは元に戻せません。",
        ),
      },
      proposalExpired: {
        reason: say(
          "이 제안은 기한이 지나 닫혔습니다.",
          "This proposal expired and is closed.",
          "この提案は期限が切れたため閉じました。",
        ),
        next: say(
          "필요하면 저를 멘션해 다시 요청해 주세요.",
          "Mention me to ask again if you still need it.",
          "必要な場合は、私をメンションしてもう一度依頼してください。",
        ),
      },
      proposalThreadTaken: {
        reason: say(
          "이 스레드에는 이미 다른 작업이 열려 있습니다.",
          "Another task is already open in this thread.",
          "このスレッドでは別の作業がすでに開いています。",
        ),
        next: say(
          "새 스레드에서 저를 멘션해 다시 요청해 주세요.",
          "Mention me in a new thread to ask again.",
          "新しいスレッドで私をメンションして、もう一度依頼してください。",
        ),
      },
      proposalTooMuchText: {
        reason: say(
          "제안에 담긴 글이 너무 많아 시작할 수 없습니다.",
          "This proposal holds too much text to start.",
          "この提案に含まれる内容が多すぎて開始できません。",
        ),
        next: MENTION_TO_ASK,
      },
      proposalRecordsGone: {
        reason: say(
          "제안을 만든 기록이 정리되어 시작할 수 없습니다.",
          "The records this proposal came from were cleaned up, so it can't start.",
          "この提案の元になった記録が整理されたため、開始できません。",
        ),
        next: MENTION_TO_ASK,
      },
      proposalNotStarted: {
        reason: unknown(
          say(
            "작업을 시작하지 못했습니다.",
            "The task couldn't be started.",
            "作業を始められませんでした。",
          ),
          "It was refused for what no line has words for.",
        ),
        next: say(
          "에이전트 관리자에게 문의해 주세요.",
          "Contact an agent manager.",
          "エージェント管理者に問い合わせてください。",
        ),
      },
      proposalTargetGone: {
        reason: say(
          "원본이 없어져 시작하지 않았습니다.",
          "The original is gone, so it didn't start.",
          "元の項目がなくなったため、開始しませんでした。",
        ),
      },
      proposalTargetClosed: {
        reason: say(
          "그사이 닫혀 시작하지 않았습니다.",
          "It was closed in the meantime, so it didn't start.",
          "その間に閉じられたため、開始しませんでした。",
        ),
      },
      noAgentHere: {
        reason: say(
          "지금 이 채널에는 부를 수 있는 에이전트가 없습니다.",
          "There is no agent to call in this channel right now.",
          "今このチャンネルで呼べるエージェントはいません。",
        ),
      },
      emojiPostUnread: {
        reason: say(
          "게스트나 다른 회사 사람이 쓴 글은 에이전트가 읽지 않습니다.",
          "The agent doesn't read messages from guests or people of another company.",
          "ゲストや他社の人が書いたメッセージを、エージェントは読みません。",
        ),
        next: WRITE_AND_MENTION,
      },
      menuPostByApp: {
        reason: say(
          "앱이 올린 글은 맡길 수 없습니다.",
          "A message an app posted can't be handed to the agent.",
          "アプリが投稿したメッセージは、エージェントに任せられません。",
        ),
        next: WRITE_AND_MENTION,
      },
      restartClosed: {
        sign: "note",
        reason: say(
          "이 작업은 닫혔습니다.",
          "This task is closed.",
          "この作業は閉じています。",
        ),
        next: say(
          "새로 맡기려면 저를 멘션해 주세요.",
          "Mention me to ask for a new one.",
          "新しく依頼するには、私をメンションしてください。",
        ),
      },
      "restart.not_put_back": {
        of: {
          past: {
            reason: say(
              "기한이 지나 다시 걸 수 없습니다.",
              "Its time has passed, so it can't be waited for again.",
              "期限が過ぎたため、もう一度待つことはできません。",
            ),
          },
          pull_request_closed: {
            reason: say(
              "이미 병합되거나 닫힌 PR이라 다시 걸 수 없습니다.",
              "The pull request is already merged or closed, so there is nothing to wait for.",
              "すでにマージかクローズされたPRのため、もう一度待つことはできません。",
            ),
          },
          note_deleted: {
            reason: say(
              "이어서 할 일을 적은 메모가 지워져 다시 걸 수 없습니다.",
              "The note of what to do next was deleted, so it can't be waited for again.",
              "続きの作業を書いたメモが削除されたため、もう一度待つことはできません。",
            ),
          },
          closed: {
            reason: say(
              "작업이 닫혀 다시 걸 수 없습니다.",
              "The task is closed, so it can't wait for anything.",
              "作業が閉じているため、もう一度待つことはできません。",
            ),
          },
          refused: {
            reason: say(
              "이 작업에 글을 쓸 수 있는 사람만 다시 걸 수 있습니다.",
              "Only people who can write to this task can do this.",
              "この作業に書き込める人だけが押せます。",
            ),
          },
          unavailable: notNow(
            say(
              "지금은 다시 걸지 못했습니다.",
              "This didn't work right now.",
              "今はもう一度待つことができませんでした。",
            ),
          ),
        },
      },
      routineCardChanged: {
        reason: say(
          "루틴이 바뀌어 아무것도 하지 않았습니다.",
          "The routine changed after this card went up, so nothing was done.",
          "カードの表示後にルーティンが変わったため、何もしていません。",
        ),
        next: say(
          "고친 카드를 보고 다시 눌러 주세요.",
          "Check the updated card and press again.",
          "直したカードを確認して、もう一度押してください。",
        ),
      },
      routineCardTimePast: {
        reason: say(
          "정한 때가 지나 이대로는 할 수 없습니다.",
          "The time it was set for has passed, so this can't be done as it is.",
          "決めた日時が過ぎているため、このままではできません。",
        ),
        next: say(
          "새 때를 정해 다시 부탁해 주세요.",
          "Ask again with a new time.",
          "新しい日時でもう一度依頼してください。",
        ),
      },
      "routine.not_continued": {
        of: {
          unlinked: {
            reason: say(
              "Slack 계정이 연결되어 있지 않아 이어서 시키지 못했습니다.",
              "Your Slack account isn't linked, so nothing was started.",
              "Slackアカウントが連携されていないため、続きを依頼できませんでした。",
            ),
            next: say(
              "연결한 뒤 다시 눌러 주세요.",
              "Link it, then press again.",
              "連携してから、もう一度押してください。",
            ),
          },
          refused: {
            reason: say(
              "이 에이전트에게 일을 시킬 권한이 없어 이어서 시키지 못했습니다.",
              "You don't have permission to ask this agent, so nothing was started.",
              "このエージェントに依頼する権限がないため、続きを依頼できませんでした。",
            ),
          },
          unavailable: notNow(
            say(
              "이어서 시키지 못했습니다.",
              "Nothing was started.",
              "続きを依頼できませんでした。",
            ),
          ),
          over: {
            reason: say(
              "세션이 끝나 이어서 시킬 수 없습니다.",
              "The session has ended, so it can't go on.",
              "セッションが終わったため、続きを依頼できません。",
            ),
            next: say(
              "새 스레드에서 시켜 주세요.",
              "Ask in a new thread.",
              "新しいスレッドで依頼してください。",
            ),
          },
          moved: {
            reason: say(
              "이 작업은 코드 채널로 옮겨 여기서는 이어서 시키지 못했습니다.",
              "This task moved to a code channel, so it can't be continued here.",
              "この作業はコードチャンネルに移ったため、ここでは続きを依頼できません。",
            ),
            next: say(
              "코드 채널에 직접 써 주세요.",
              "Write in the code channel.",
              "コードチャンネルに直接書いてください。",
            ),
          },
        },
      },
      routineDeleted: {
        sign: "note",
        reason: say(
          "이 루틴은 삭제됐습니다.",
          "This routine was deleted.",
          "このルーティンは削除されています。",
        ),
      },
    },
  }),

  "press.noRight": answer({
    on: "press.no_right",
    sign: "not_done",
    to: "one",
    says: {
      noApproveRight: {
        reason: say(
          "이 요청을 승인할 권한이 없습니다.",
          "You don't have permission to approve this request.",
          "このリクエストを承認する権限がありません。",
        ),
        next: say(
          "에이전트 관리자나 워크스페이스 오너에게 부탁해 주세요.",
          "Ask an agent manager or a workspace owner.",
          "エージェント管理者かワークスペースオーナーに依頼してください。",
        ),
      },
      memberApprovalOnly: {
        reason: say(
          "이 요청은 멤버만 승인할 수 있습니다.",
          "Only a member can approve this request.",
          "このリクエストはメンバーだけが承認できます。",
        ),
        next: say(
          "멤버에게 부탁해 주세요.",
          "Ask a member to approve it.",
          "メンバーに依頼してください。",
        ),
      },
      lastingChoice: {
        reason: say(
          "늘 허용은 이 계정을 관리하는 사람만 할 수 있습니다.",
          "Only whoever manages this account can always allow.",
          "常に許可できるのは、このアカウントを管理する人だけです。",
        ),
      },
      taskCloseNotPermitted: {
        reason: say(
          "이 작업을 닫을 권한이 없습니다.",
          "You don't have permission to close this task.",
          "この作業を閉じる権限がありません。",
        ),
      },
      mcpAskNotYours: {
        reason: say(
          "요청한 사람만 답할 수 있습니다.",
          "Only the person who asked can answer this.",
          "依頼した人だけが答えられます。",
        ),
      },
      "wait.not_turned_off": {
        of: {
          refused: {
            reason: say(
              "여기서는 요청한 사람만 끌 수 있습니다.",
              "Only the person who asked can turn this off here.",
              "ここでオフにできるのは依頼した人だけです。",
            ),
            next: say(
              "에이전트 관리자는 웹 콘솔에서 끌 수 있습니다.",
              "An agent manager can in the web console.",
              "エージェント管理者はWebコンソールでオフにできます。",
            ),
          },
          unavailable: notNow(
            say(
              "지금은 끄지 못했습니다.",
              "This couldn't be turned off right now.",
              "今はオフにできませんでした。",
            ),
          ),
        },
      },
      listenNoRight: {
        reason: say(
          "에이전트 관리자나 워크스페이스 오너만 바꿀 수 있습니다.",
          "Only an agent manager or a workspace owner can change this.",
          "エージェント管理者かワークスペースオーナーだけが変えられます。",
        ),
      },
      proposalMembersOnly: {
        reason: say(
          "이 제안은 워크스페이스 멤버만 시작할 수 있습니다.",
          "Only members of the workspace can start this proposal.",
          "この提案を開始できるのは、ワークスペースのメンバーだけです。",
        ),
      },
      stopNotPermitted: {
        reason: say(
          "멈출 권한이 없어 작업은 계속됩니다.",
          "You don't have permission to stop this task, so it goes on.",
          "停止する権限がないため、作業は続きます。",
        ),
      },
      statusNoRead: {
        reason: say(
          "이 작업의 상태를 볼 권한이 없습니다.",
          "You don't have permission to see this task's status.",
          "この作業の状態を見る権限がありません。",
        ),
      },
      muteNotPermitted: {
        reason: say(
          "이 스레드의 음소거를 바꿀 권한이 없습니다.",
          "You don't have permission to mute this thread.",
          "このスレッドのミュートを変える権限がありません。",
        ),
      },
      restartNotPermitted: {
        reason: say(
          "작업을 맡긴 사람만 새로 시작할 수 있습니다.",
          "Only the person who asked for this task can start it over.",
          "作業を依頼した人だけが最初からやり直せます。",
        ),
      },
      routineCardNoRight: {
        reason: say(
          "루틴을 만든 사람, 에이전트 관리자, 담당 팀, 워크스페이스 오너만 누를 수 있습니다.",
          "Only whoever made the routine, an agent manager, the responsible team or a workspace owner can press this.",
          "ルーティンを作成した人、エージェント管理者、担当チーム、ワークスペースオーナーだけが押せます。",
        ),
        next: say(
          "그중 한 명에게 부탁해 주세요.",
          "Ask one of them.",
          "いずれかの人に依頼してください。",
        ),
      },
      routineCardNotInChannel: {
        reason: say(
          "결과가 비공개 채널에 올라가는 루틴이라 그 채널에 있는 사람만 누를 수 있습니다.",
          "This routine posts to a private channel, so only people in that channel can press this.",
          "結果が非公開チャンネルに投稿されるルーティンのため、そのチャンネルにいる人だけが押せます。",
        ),
      },
      routinePauseNoRight: {
        reason: say(
          "이 루틴을 멈출 권한이 없습니다.",
          "You don't have permission to pause this routine.",
          "このルーティンを停止する権限がありません。",
        ),
        next: say(
          "만든 사람이나 에이전트 관리자에게 부탁해 주세요.",
          "Ask whoever made it or an agent manager.",
          "作成した人かエージェント管理者に依頼してください。",
        ),
      },
      routineProposalNoRight: {
        reason: say(
          "이 채널에서 루틴을 켤 권한이 없습니다.",
          "You don't have permission to turn on a routine in this channel.",
          "このチャンネルでルーティンを開始する権限がありません。",
        ),
        next: say(
          "담당 팀에 켜 달라고 부탁해 주세요.",
          "Ask the agent's responsible team to turn it on.",
          "エージェントの担当チームに開始を依頼してください。",
        ),
      },
      routineResumeNoRight: {
        reason: say(
          "이 루틴을 다시 켤 권한이 없습니다.",
          "You don't have permission to turn this routine back on.",
          "このルーティンを再開する権限がありません。",
        ),
        next: say(
          "만든 사람이나 에이전트 관리자에게 부탁해 주세요.",
          "Ask whoever made it or an agent manager.",
          "作成した人かエージェント管理者に依頼してください。",
        ),
      },
      routineResumeInactive: {
        reason: say(
          "계정이나 그 연결이 비활성이라 다시 켤 수 없습니다.",
          "Your account or its link is inactive, so you can't turn it back on.",
          "アカウントかその連携が無効なため、再開できません。",
        ),
      },
      followUpStopRefused: {
        reason: say(
          "권한이 없거나 이미 끝난 리마인드라 끄지 못했습니다.",
          "The reminder is over or you don't have permission, so it wasn't turned off.",
          "権限がないか、すでに終わったリマインドのため、オフにできませんでした。",
        ),
      },
      codeChannelOnly: {
        reason: say(
          "이 작업의 코드 채널에 있는 것이 확인되지 않았습니다.",
          "I couldn't confirm that you are in this task's code channel.",
          "この作業のコードチャンネルに参加していることを確認できませんでした。",
        ),
        next: say(
          "초대를 받거나, 이미 있다면 잠시 뒤 다시 눌러 주세요.",
          "Ask to be invited, or if you are already in it, press again in a moment.",
          "招待してもらうか、すでに参加している場合はしばらくしてからもう一度押してください。",
        ),
      },
      dockerBlockNoRight: {
        reason: say(
          "이 에이전트의 Docker를 막을 권한이 없습니다.",
          "You don't have permission to block Docker for this agent.",
          "このエージェントのDockerをブロックする権限がありません。",
        ),
        next: say(
          "에이전트 관리자에게 부탁해 주세요.",
          "Ask an agent manager.",
          "エージェント管理者に依頼してください。",
        ),
      },
      addressAskNoRight: {
        reason: say(
          "일을 시킨 멤버, 에이전트 관리자, 워크스페이스 오너만 허용을 요청할 수 있습니다.",
          "Only the member who asked for this work, an agent manager or a workspace owner can ask for an address.",
          "許可を依頼できるのは、この作業を頼んだメンバー、エージェント管理者、ワークスペースオーナーだけです。",
        ),
      },
    },
  }),

  "press.already": answer({
    on: "press.already",
    sign: "note",
    to: "one",
    says: {
      startFreshGoneOn: {
        reason: say(
          "이 작업은 이미 이어졌습니다.",
          "This task has already gone on.",
          "この作業はすでに続いています。",
        ),
      },
      "request.already": {
        of: {
          allowed: {
            reason: say(
              "이미 허용된 요청입니다.",
              "This request was already allowed.",
              "すでに許可されたリクエストです。",
            ),
          },
          allowedSession: {
            reason: say(
              "이미 이 세션 동안 허용된 요청입니다.",
              "This request was already allowed for this session.",
              "すでにこのセッションの間許可されたリクエストです。",
            ),
          },
          denied: {
            reason: say(
              "이미 거절된 요청입니다.",
              "This request was already denied.",
              "すでに拒否されたリクエストです。",
            ),
          },
          answered: {
            reason: say(
              "이미 답한 요청입니다.",
              "This request was already answered.",
              "すでに回答済みのリクエストです。",
            ),
          },
          expired: {
            reason: say(
              "만료된 요청입니다.",
              "This request has expired.",
              "期限が切れたリクエストです。",
            ),
          },
          waitEnded: {
            reason: say(
              "함께 기다리던 요청이 만료되어 취소된 요청입니다.",
              "This request was cancelled because one waiting with it expired.",
              "一緒に待っていたリクエストの期限が切れたため、取り消されたリクエストです。",
            ),
          },
          besideDenied: {
            reason: say(
              "함께 기다리던 요청이 거절되어 취소된 요청입니다.",
              "This request was cancelled because one waiting with it was denied.",
              "一緒に待っていたリクエストが拒否されたため、取り消されたリクエストです。",
            ),
          },
          closed: {
            reason: say(
              "만료됐거나 더 이상 답할 수 없는 요청입니다.",
              "This request has expired or can no longer be answered.",
              "期限が切れたか、もう回答できないリクエストです。",
            ),
          },
          paused: {
            reason: say(
              "멈춘 세션의 요청입니다.",
              "This request belongs to a paused session.",
              "停止したセッションのリクエストです。",
            ),
            next: say(
              "세션을 다시 시작하면 답할 수 있습니다.",
              "You can answer it once the session is resumed.",
              "セッションを再開すると回答できます。",
            ),
          },
          stopped: {
            reason: say(
              "에이전트가 긴급 정지되어 취소된 요청입니다.",
              "This request was cancelled because the agent was emergency-stopped.",
              "エージェントが緊急停止されたため、取り消されたリクエストです。",
            ),
          },
          workspaceStopped: {
            reason: say(
              "워크스페이스가 긴급 정지되어 취소된 요청입니다.",
              "This request was cancelled because the workspace was emergency-stopped.",
              "ワークスペースが緊急停止されたため、取り消されたリクエストです。",
            ),
          },
          teamChanged: {
            reason: say(
              "담당 팀이 바뀌어 취소된 요청입니다.",
              "This request was cancelled because the agent's responsible team changed.",
              "エージェントの担当チームが変わったため、取り消されたリクエストです。",
            ),
          },
        },
      },
      mcpAskAlreadyChosen: {
        sign: "not_done",
        reason: say(
          "이 물음에는 이미 답했습니다.",
          "This question has already been answered.",
          "この質問にはすでに答えています。",
        ),
      },
      "wait.already_ended": {
        reason: say(
          "이미 끝난 기다리기입니다.",
          "This wait has already ended.",
          "この待機はすでに終わっています。",
        ),
      },
      listenAlready: {
        reason: say(
          "이 채널에서는 이미 먼저 제안하지 않습니다.",
          "I already don't suggest things first in this channel.",
          "このチャンネルでは、すでに先に提案しない設定です。",
        ),
      },
      listenUndoAlready: {
        reason: say(
          "이 채널 설정이 이미 바뀌어 있어 되돌릴 것이 없습니다.",
          "This channel's setting has already changed, so there is nothing to undo.",
          "このチャンネルの設定はすでに変わっているため、元に戻すものがありません。",
        ),
      },
      proposalAlreadyStarted: {
        reason: say(
          "이 제안은 이미 시작됐습니다.",
          "This proposal has already started.",
          "この提案はすでに始まっています。",
        ),
        next: say(
          "스레드의 진행 글을 봐 주세요.",
          "See the progress message in the thread.",
          "スレッドの進行メッセージをご覧ください。",
        ),
      },
      nothingToStop: {
        reason: say(
          "지금 멈출 작업이 없습니다.",
          "There is nothing to stop right now.",
          "今止める作業はありません。",
        ),
      },
      nothingToStopOthersWait: {
        reason: say(
          "지금 도는 작업이 없어 멈춘 것은 없습니다.",
          "Nothing is running right now, so nothing was stopped.",
          "今は実行中の作業がないため、止めたものはありません。",
        ),
        next: say(
          "기다리던 다른 요청으로 이어 갑니다.",
          "The task goes on with the other requests that were waiting.",
          "待っていた別の依頼で作業を続けます。",
        ),
      },
      muteAlready: {
        reason: say(
          "이미 조용히 있습니다.",
          "I'm already quiet here.",
          "すでに静かにしています。",
        ),
      },
      unmuteAlready: {
        reason: say(
          "지금도 답하고 있습니다.",
          "I'm already answering here.",
          "今も答えています。",
        ),
      },
      muteNothing: {
        reason: say(
          "이 스레드에는 아직 조용히 할 글이 없습니다.",
          "There is nothing to keep quiet in this thread yet.",
          "このスレッドには、まだ静かにするメッセージがありません。",
        ),
      },
      restartNothing: {
        reason: say(
          "이 스레드에는 새로 시작할 작업이 없습니다.",
          "There is no task to start over in this thread.",
          "このスレッドには、最初からやり直す作業がありません。",
        ),
      },
      "restart.under_way": {
        of: {
          taken: {
            sign: "waiting",
            reason: say(
              "같은 것을 이미 기다리고 있습니다.",
              "The same thing is being waited for already.",
              "同じものをすでに待っています。",
            ),
          },
          rearmed: {
            sign: "waiting",
            reason: say(
              "이미 다시 걸었습니다.",
              "This is already being waited for again.",
              "すでにもう一度待っています。",
            ),
          },
        },
      },
      routineCardOver: {
        reason: say(
          "이미 처리한 카드입니다.",
          "This card was already handled.",
          "すでに処理済みのカードです。",
        ),
      },
      routineAlreadyPaused: {
        reason: say(
          "이 루틴은 이미 멈춰 있습니다.",
          "This routine is already paused.",
          "このルーティンはすでに停止しています。",
        ),
      },
      routinePauseRunOver: {
        reason: say(
          "이미 끝난 회차입니다.",
          "This run is already over.",
          "この回はすでに終わっています。",
        ),
      },
      routineProposalAlreadyStarted: {
        reason: say(
          "이 루틴은 이미 켜졌습니다.",
          "This routine is already on.",
          "このルーティンはすでに開始されています。",
        ),
      },
      routineAlreadyOn: {
        reason: say(
          "이 루틴은 이미 켜져 있습니다.",
          "This routine is already on.",
          "このルーティンはすでに動いています。",
        ),
      },
      codeChannelThere: {
        reason: say(
          "이 작업은 이미 코드 채널에서 하고 있습니다.",
          "This task is already in a code channel.",
          "この作業はすでにコードチャンネルで進めています。",
        ),
      },
      dockerBlockAlready: {
        reason: say(
          "Docker는 이미 막혀 있습니다.",
          "Docker is already blocked.",
          "Dockerはすでにブロックされています。",
        ),
      },
    },
  }),

  "press.later": answer({
    on: "press.later",
    sign: "not_done",
    to: "one",
    says: {
      continueNotNow: {
        sign: "not_passed_on",
        reason: withheld(
          say(
            "지금은 이어서 할 수 없습니다.",
            "This can't continue right now.",
            "今は続けられません。",
          ),
          "The session shows why to those who may read it.",
        ),
        link: say(
          "[웹에서 이유 보기]",
          "[See why on the web]",
          "[Webで理由を見る]",
        ),
      },
      listenUnavailable: notNow(
        say(
          "지금은 채널 설정을 바꾸지 못했습니다.",
          "This channel's setting couldn't be changed right now.",
          "今はチャンネルの設定を変更できませんでした。",
        ),
      ),
      proposalUnavailable: notNow(
        say(
          "지금은 이 제안을 시작할 수 없습니다.",
          "This proposal can't start right now.",
          "今はこの提案を開始できません。",
        ),
      ),
      proposalStartUnfinished: {
        reason: unknown(
          say(
            "지금은 시작을 마치지 못했습니다.",
            "Starting didn't finish right now.",
            "今は開始を完了できませんでした。",
          ),
          "The press failed on the way and nothing says why.",
        ),
        next: say(
          "잠시 뒤 다시 누르면 이어서 엽니다.",
          "Press it again in a moment to carry on.",
          "しばらくしてからもう一度押すと、続きから開きます。",
        ),
      },
      proposalTargetUnread: {
        reason: say(
          "제안의 대상을 지금 읽지 못해 시작하지 못했습니다.",
          "What the proposal is about couldn't be read right now, so it didn't start.",
          "提案の対象を今は読めないため、開始できませんでした。",
        ),
        next: PRESS_AGAIN,
      },
      routineCardRunning: {
        reason: say(
          "앞 회차가 아직 끝나지 않아 지금은 돌리지 못했습니다.",
          "Its last run hasn't finished, so it can't run now.",
          "前の回がまだ終わっていないため、今は実行できませんでした。",
        ),
        next: say(
          "끝난 뒤 다시 눌러 주세요.",
          "Press again once it has.",
          "終わってからもう一度押してください。",
        ),
      },
      routineCardUnavailable: notNow(
        say(
          "지금은 처리하지 못했습니다.",
          "This couldn't be done right now.",
          "今は処理できませんでした。",
        ),
      ),
      // `reason` is the console's word on why no run opens.
      routineRunNotOpened: {
        reason: say(
          "회차를 열지 않았습니다: {reason}.",
          "No run was opened: {reason}.",
          "実行を開きませんでした: {reason}。",
        ),
      },
      routinePauseUnavailable: notNow(
        say(
          "지금은 루틴을 멈추지 못했습니다.",
          "The routine couldn't be paused right now.",
          "今はルーティンを停止できませんでした。",
        ),
      ),
      routineProposalSharingUnconfirmed: {
        reason: say(
          "채널이 다른 조직과 공유됐는지 확인하지 못해 시작하지 않았습니다.",
          "I couldn't check whether another organization shares this channel, so it didn't start.",
          "チャンネルが他の組織と共有されているか確認できず、開始しませんでした。",
        ),
        next: PRESS_AGAIN,
      },
      // [Pause] and [Turn off] end here too, so it does not say which.
      routineResumeUnavailable: notNow(
        say(
          "지금은 처리하지 못했습니다.",
          "This couldn't be done right now.",
          "今は処理できませんでした。",
        ),
      ),
      followUpStopUnavailable: notNow(
        say(
          "지금은 리마인드를 끄지 못했습니다.",
          "The reminder couldn't be turned off right now.",
          "今はリマインドをオフにできませんでした。",
        ),
      ),
      "handoff.unavailable": notNow(
        say(
          "지금은 불러오지 못했습니다.",
          "This couldn't be loaded right now.",
          "今は読み込めませんでした。",
        ),
      ),
      dockerBlockUnavailable: notNow(
        say(
          "지금은 Docker를 막지 못했습니다.",
          "Docker couldn't be blocked right now.",
          "今はDockerをブロックできませんでした。",
        ),
      ),
      addressAskUnavailable: notNow(
        say(
          "지금은 허용을 요청하지 못했습니다.",
          "The request couldn't be sent right now.",
          "今は許可を依頼できませんでした。",
        ),
      ),
    },
  }),

  "press.done": answer({
    on: "press.done",
    sign: "done",
    to: "one",
    says: {
      routinePaused: {
        done: say(
          "루틴을 멈췄습니다.",
          "The routine is paused.",
          "ルーティンを停止しました。",
        ),
        next: say(
          "웹 콘솔에서 다시 켤 수 있습니다.",
          "You can turn it back on in the web console.",
          "Webコンソールで再開できます。",
        ),
      },
      routineProposalStartedUnposted: {
        done: say(
          "루틴을 켰고, 이 채널에는 올리지 않습니다.",
          "The routine is on and posts nothing in this channel.",
          "ルーティンを開始しましたが、このチャンネルには投稿しません。",
        ),
        next: SEE_RUNS,
      },
      routineProposalStartedHome: {
        done: say(
          "루틴을 켰습니다.",
          "The routine is on.",
          "ルーティンを開始しました。",
        ),
        next: say(
          "할 일을 찾으면 에이전트의 홈 채널에 제안하고, 올리지 못하면 콘솔의 회차 기록에 남깁니다.",
          "It proposes what it finds in the agent's home channel, or leaves it in its runs in the console.",
          "作業を見つけるとエージェントのホームチャンネルに提案し、投稿できないときはコンソールの実行記録に残します。",
        ),
      },
      routineResumed: {
        done: say(
          "루틴을 다시 켰습니다.",
          "The routine is back on.",
          "ルーティンを再開しました。",
        ),
      },
      routineResumedUnposted: {
        done: say(
          "루틴을 다시 켰고, 루틴의 채널에는 올리지 않습니다.",
          "The routine is back on and posts nothing in its channel.",
          "ルーティンを再開しましたが、ルーティンのチャンネルには投稿しません。",
        ),
        next: SEE_RUNS,
      },
      codeChannelOpening: {
        sign: "note",
        done: say(
          "코드 채널을 여는 중입니다.",
          "The code channel is being opened.",
          "コードチャンネルを開いています。",
        ),
      },
    },
  }),

  "emoji.pick": ask({
    on: "emoji.called",
    sign: "your_turn",
    to: "one",
    act: "button",
    until: "account_asked_over",
    emptied: "gone",
    goes: true,
    says: {
      "emoji.pick": {
        decide: say(
          "어느 에이전트에게 부탁할까요?",
          "Which agent should take this?",
          "どのエージェントに依頼しますか？",
        ),
        effect: "on_button",
      },
    },
  }),

  "proposal.startedWithout": answer({
    on: "proposal.words_unread",
    sign: "note",
    to: "one",
    says: {
      proposalStartWordsUnread: {
        done: say(
          "처음 답에 쓴 말을 다시 읽지 못해 초안만으로 작업을 열었습니다.",
          "Your first reply couldn't be read again, so the task opened with the draft alone.",
          "最初の返信をもう一度読めなかったため、下書きだけで作業を開きました。",
        ),
      },
      proposalLaterPostsUnread: {
        done: say(
          "카드 뒤의 말을 읽지 못해 제안 내용만으로 시작했습니다.",
          "What was said after the card couldn't be read, so this started from the proposal alone.",
          "カードの後に書かれた内容を読めなかったため、提案の内容だけで始めました。",
        ),
        next: say(
          "바뀐 것이 있으면 이 스레드에서 멘션해 주세요.",
          "If anything changed, mention me in this thread.",
          "変わったことがあれば、このスレッドでメンションしてください。",
        ),
      },
      proposalLaterPostsNotRead: {
        done: say(
          "이 채널에서는 스레드의 말을 읽지 않아 제안 내용만으로 시작했습니다.",
          "What people say in threads isn't read in this channel, so this started from the proposal alone.",
          "このチャンネルではスレッドの内容を読まないため、提案の内容だけで始めました。",
        ),
        next: say(
          "더할 것이 있으면 이 스레드에서 멘션해 주세요.",
          "If there is anything to add, mention me in this thread.",
          "付け加えることがあれば、このスレッドでメンションしてください。",
        ),
      },
    },
  }),

  mute: result({
    on: "channel.muted",
    sign: "note",
    to: "thread",
    emptied: "own",
    says: {
      mentionMuted: {
        emptied: "muted",
        done: say(
          "음소거해 진행 안내를 멈췄습니다.",
          "Progress updates are off because this thread is muted.",
          "ミュートしたため、進み具合のお知らせを止めました。",
        ),
        next: say(
          "지금 상태는 `!status`로 볼 수 있습니다.",
          "Use `!status` to see where things stand.",
          "今の状態は`!status`で確認できます。",
        ),
      },
      muteOn: {
        done: say(
          "이 스레드에는 작업이 실패하거나 취소되거나 답이 필요할 때만 알리겠습니다.",
          "I'll only post here if the work fails, is cancelled or needs your answer.",
          "このスレッドには、作業が失敗したとき、取り消されたとき、回答が必要なときだけお知らせします。",
        ),
      },
      muteOff: {
        done: say(
          "다시 답하겠습니다.",
          "I'll answer here again.",
          "また回答します。",
        ),
      },
    },
  }),
} as const;

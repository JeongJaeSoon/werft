import { type NoticeText, say } from "../definition.ts";
import { anchor, answer, ask, result, unknown, withheld } from "../line.ts";

const IN_THIS_THREAD = say(
  "이 스레드에서 이어서 합니다.",
  "I go on in this thread.",
  "このスレッドで続けます。",
);
const ONLY_SAME_PEOPLE = say(
  "코드 채널의 사람이 모두 이 채널에 있는 것은 아니라",
  "Not everyone in the code channel is in this channel",
  "コードチャンネルの全員がこのチャンネルにいるわけではないため",
);
const WRITE_IN_CODE_CHANNEL = say(
  "필요하면 코드 채널에 직접 써 주세요.",
  "If it is still needed, please write it in the code channel.",
  "必要な場合は、コードチャンネルに直接書いてください。",
);

const notOpened = (reason: NoticeText, next = IN_THIS_THREAD) => ({
  reason,
  next,
});

/** A channel, the threads in it, and the code channel a task moves to. */
/** The heading of the card that tells it. */
const PUBLISHED = say(
  "새 에이전트가 게시됐습니다: {name}",
  "A new agent is published: {name}",
  "新しいエージェントを公開しました: {name}",
);

export const CHANNEL_LINES = {
  "call.routed": anchor({
    on: "call.routed",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      routeMirror: {
        what: say(
          "이 부탁은 원래 스레드에서 이어서 합니다.",
          "This request goes on in the original thread.",
          "この依頼は元のスレッドで続けます。",
        ),
        where: "link",
      },
      codeChannelRouted: {
        what: say(
          "이 부탁은 코드 채널에서 이어서 합니다.",
          "This request goes on in the code channel.",
          "この依頼はコードチャンネルで続けます。",
        ),
        where: "link",
      },
    },
  }),
  lookAroundStartPost: anchor({
    on: "work.proposed",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      lookAroundStartPost: {
        what: say(
          "둘러보기 제안에서 작업을 시작했습니다.",
          "Started a task from a look-around proposal.",
          "見回りの提案から作業を始めました。",
        ),
        where: say(
          "이 스레드에서 진행합니다.",
          "It goes on in this thread.",
          "このスレッドで進めます。",
        ),
      },
    },
  }),
  // For a thread no message of a person's opened: one that did has the emoji.
  workStarted: anchor({
    on: "work.started",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      workStarted: {
        what: say(
          "작업을 시작했습니다.",
          "Started this task.",
          "作業を始めました。",
        ),
        where: say(
          "끝나면 이 스레드에 결과를 올립니다.",
          "The result comes in this thread.",
          "終わったら、このスレッドに結果を投稿します。",
        ),
      },
    },
  }),
  threadMovedOn: anchor({
    on: "thread.moved",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      threadMovedOn: {
        what: say(
          "이 대화는 새 세션에서 이어 갑니다.",
          "This conversation goes on in a new session.",
          "この会話は新しいセッションで続けます。",
        ),
        where: say(
          "앞 대화는 웹의 이전 세션에 있습니다.",
          "The earlier conversation is in the previous session on the web.",
          "これまでの会話はWebの前のセッションにあります。",
        ),
      },
      threadMovedOnAlone: {
        what: say(
          "이 대화는 새 세션에서 이어 갑니다.",
          "This conversation goes on in a new session.",
          "この会話は新しいセッションで続けます。",
        ),
        where: "here",
      },
    },
  }),
  continuesOnWeb: anchor({
    on: "thread.on_web",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      continuesOnWeb: {
        what: say(
          "이 작업은 웹에서 이어서 볼 수 있습니다.",
          "You can keep following this task on the web.",
          "この作業の続きはWebで見られます。",
        ),
        where: "link",
      },
    },
  }),
  threadEndedHere: result({
    on: "thread.ended",
    sign: "done",
    to: "thread",
    emptied: "conversationEnded",
    says: {
      threadEndedHere: {
        done: say(
          "이 대화는 여기서 끝났습니다.",
          "This conversation ended here.",
          "この会話はここで終わりました。",
        ),
        next: say(
          "다시 멘션하면 새 세션으로 시작합니다.",
          "Mention me again to start a new session.",
          "もう一度メンションすると、新しいセッションで始めます。",
        ),
      },
    },
  }),
  writeInNewThread: answer({
    on: "thread.hidden",
    sign: "note",
    to: "one",
    says: {
      writeInNewThread: {
        reason: withheld(
          say(
            "이 대화에는 더 답하지 않습니다.",
            "I no longer answer in this conversation.",
            "この会話ではこれ以上回答しません。",
          ),
          "That a conversation is hidden is for who can see it.",
        ),
        next: say(
          "새 스레드에서 말해 주세요.",
          "Please write to me in a new thread.",
          "新しいスレッドで話しかけてください。",
        ),
      },
    },
  }),
  hideInConsole: answer({
    on: "command.hide",
    sign: "note",
    to: "one",
    says: {
      hideInConsole: {
        reason: say(
          "대화 숨기기는 콘솔의 대화 메뉴에서 합니다.",
          "Conversations are hidden from their menu in the console.",
          "会話はコンソールの会話メニューから非表示にします。",
        ),
        next: say(
          "다른 대화를 숨기거나 삭제하려면 워크스페이스 오너에게 이 스레드의 링크를 보내 주세요(Slack의 글은 남습니다).",
          "To have another one hidden or deleted, send a workspace owner the link to this thread (the Slack messages stay).",
          "ほかの会話を非表示にするか削除するには、ワークスペースオーナーにこのスレッドのリンクを送ってください（Slackのメッセージは残ります）。",
        ),
      },
    },
  }),
  taskChannelShared: answer({
    on: "thread.shared",
    sign: "note",
    to: "one",
    says: {
      taskChannelShared: {
        reason: say(
          "이 채널에 다른 조직이 들어오거나 초대되어 이 작업은 웹에서 이어 갑니다.",
          "Another organization joined this channel or was invited to it, so this task goes on on the web.",
          "このチャンネルに他の組織が参加したか招待されたため、この作業はWebで続けます。",
        ),
        next: say(
          "여기서 새로 시작하려면 저를 다시 멘션해 주세요.",
          "To start a new one here, mention me again.",
          "ここで新しく始めるには、もう一度メンションしてください。",
        ),
      },
    },
  }),
  replyUndelivered: ask({
    on: "thread.undelivered",
    sign: "not_done",
    to: "thread",
    act: "write",
    until: "work_goes_on",
    emptied: "gone",
    says: {
      replyUndelivered: {
        decide: say(
          "{people} 작업이 10분 넘게 열리지 않아 메시지를 전달하지 못했습니다.",
          "{people} The task didn't open for over 10 minutes, so your message wasn't delivered.",
          "{people} 作業が10分以上開かず、メッセージをお届けできませんでした。",
        ),
        effect: say(
          "다시 보내 주세요.",
          "Please send it again.",
          "もう一度送ってください。",
        ),
      },
    },
  }),
  returnsBudget: result({
    on: "thread.returns_held",
    sign: "not_done",
    to: "thread",
    until: "returns_told",
    emptied: "gone",
    says: {
      returnsBudget: {
        reason: say(
          "예산이 모자라 맡긴 일의 답을 아직 전하지 못했습니다.",
          "The budget is too short to pass on the answer to the work I handed on.",
          "予算が足りず、任せた作業の返事をまだお伝えできていません。",
        ),
        next: say(
          "예산이 풀리면 여기에 전하겠습니다.",
          "I'll post it here once the budget has room.",
          "予算が使えるようになったら、ここでお伝えします。",
        ),
      },
    },
  }),
  // In the place of the line that said they wait for the budget.
  returnsGaveUp: result({
    on: "thread.returns_given_up",
    sign: "not_passed_on",
    to: "thread",
    emptied: "gone",
    says: {
      returnsGaveUp: {
        reason: say(
          "맡긴 일의 답을 전하지 못했습니다.",
          "The answer to the handed-off work couldn't be passed on.",
          "任せた作業の回答を伝えられませんでした。",
        ),
        next: "none",
        link: say(
          "[웹에서 볼 수 있습니다].",
          "[See it on the web].",
          "[Webで確認できます]。",
        ),
      },
    },
  }),
  returnsUnconfirmed: result({
    on: "thread.returns_unconfirmed",
    sign: "not_done",
    to: "thread",
    emptied: "notPosted",
    says: {
      returnsUnconfirmed: {
        reason: say(
          "채널을 다른 조직과 함께 쓰는지 확인하지 못해 맡긴 일의 결과를 올리지 못했습니다.",
          "I couldn't confirm whether this channel is shared with another organization, so I didn't post what came back.",
          "このチャンネルを他の組織と共有しているか確認できず、任せた作業の結果を投稿できませんでした。",
        ),
        next: say(
          "새 스레드에서 이어 가 주세요.",
          "Please continue in a new thread.",
          "新しいスレッドで続けてください。",
        ),
      },
    },
  }),

  "handoff.under_way": anchor({
    on: "handoff.opened",
    sign: "waiting",
    to: "thread",
    emptied: "gone",
    until: "handed_work_over",
    says: {
      "handoff.under_way": {
        of: {
          handed: {
            what: say(
              "{agents}에게 일을 맡겼습니다.",
              "I handed work to {agents}.",
              "{agents}に作業を任せました。",
            ),
            where: "link",
          },
          receiver: {
            what: say(
              "{agents}의 답을 기다리고 있습니다.",
              "Waiting for {agents}.",
              "{agents}の回答を待っています。",
            ),
            where: "link",
          },
          giver: {
            what: say(
              "{agents}의 답을 기다리고 있습니다.",
              "Waiting for {agents}.",
              "{agents}の回答を待っています。",
            ),
            where: "link",
          },
          asker: {
            what: say(
              "{person} 님의 답을 기다리고 있습니다.",
              "Waiting for {person}.",
              "{person}さんの回答を待っています。",
            ),
            where: "link",
          },
          approval: {
            what: say(
              "{agents}에게 맡긴 일이 사람의 답을 기다리고 있습니다.",
              "The work handed to {agents} waits for a person.",
              "{agents}に任せた作業が人の回答を待っています。",
            ),
            where: "link",
          },
          asked: {
            what: say(
              "{agents}에게 맡긴 일에 질문이 돌아왔습니다.",
              "{agents} asked a question about the work.",
              "{agents}から質問がありました。",
            ),
            where: "link",
          },
          unconfirmed: {
            what: say(
              "{agents}에게 맡긴 일이 끝났는지 확인하고 있습니다.",
              "Checking whether the work handed to {agents} finished.",
              "{agents}に任せた作業が終わったか確認しています。",
            ),
            where: "link",
          },
        },
      },
    },
    becomes: {
      "handoff.done": {
        of: {
          done: {
            sign: "done",
            done: say(
              "{agents}에게 맡긴 일이 끝났습니다.",
              "{agents} finished the work.",
              "{agents}に任せた作業が終わりました。",
            ),
          },
          partly: {
            sign: "done",
            done: say(
              "{agents}에게 맡긴 일이 끝났고, {count}개는 하지 못했습니다.",
              "The work handed to {agents} is over; {count} not done.",
              "{agents}に任せた作業が終わり、{count}件はできませんでした。",
            ),
          },
        },
      },
      "handoff.not_done": {
        sign: "not_done",
        reason: say(
          "{agents}에게 맡긴 일을 하지 못했습니다.",
          "{agents} couldn't do the work.",
          "{agents}に任せた作業はできませんでした。",
        ),
        next: "none",
      },
      "handoff.untold": {
        sign: "not_passed_on",
        reason: say(
          "{agents}에게 맡긴 일은 끝났지만 결과를 전하지 못했습니다.",
          "{agents} finished the work, but the result couldn't be passed on.",
          "{agents}に任せた作業は終わりましたが、結果を伝えられませんでした。",
        ),
        next: "none",
      },
      "handoff.stopped": {
        sign: "stopped",
        reason: say(
          "{agents}에게 맡긴 일이 멈췄습니다.",
          "The work handed to {agents} stopped.",
          "{agents}に任せた作業が止まりました。",
        ),
        next: "none",
      },
    },
  }),

  listenChanged: result({
    on: "channel.listening",
    sign: "note",
    to: "thread",
    emptied: "listenChanged",
    until: "listening_changed",
    says: {
      listenChanged: {
        done: say(
          "{person} 님이 이 채널을 '부를 때만 답'으로 바꿨습니다.",
          '{person} set this channel to "only when mentioned".',
          "{person}さんがこのチャンネルを「呼ばれた時だけ答える」に変えました。",
        ),
        next: say(
          "{bot}을(를) 멘션하면 그대로 답합니다.",
          "Mention {bot} and I'll answer as before.",
          "{bot}をメンションすると、これまでどおり答えます。",
        ),
      },
    },
  }),
  listenUndone: result({
    on: "channel.listening_undone",
    sign: "note",
    to: "thread",
    emptied: "listenUndone",
    says: {
      listenUndone: {
        done: say(
          "{person} 님이 되돌려, 이 채널에서 다시 먼저 제안합니다.",
          "{person} changed it back, so I'll suggest things here again.",
          "{person}さんが元に戻したため、このチャンネルでまた先に提案します。",
        ),
      },
      listenUndoneAgentOff: {
        done: say(
          "{person} 님이 되돌렸지만, 에이전트의 먼저 제안하기가 꺼져 있어 제안은 나가지 않습니다.",
          "{person} changed it back, but speaking first is off for this agent, so no suggestions will go out.",
          "{person}さんが元に戻しましたが、エージェントの先に提案する設定がオフのため、提案は出ません。",
        ),
      },
    },
  }),
  "channel.reads": result({
    on: "channel.reads",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      "channel.reads": {
        done: say(
          "이 채널의 글을 에이전트가 짧게 읽고 판단합니다.",
          "The agent briefly reads messages in this channel to decide whether to step in.",
          "このチャンネルのメッセージをエージェントが短く読んで判断します。",
        ),
        next: say(
          "관여한 것만 남깁니다.",
          "It keeps only what it takes part in.",
          "関わったものだけを残します。",
        ),
      },
    },
  }),
  channelNowPublic: result({
    on: "channel.public",
    sign: "note",
    to: "thread",
    emptied: "own",
    says: {
      channelNowPublic: {
        done: say(
          "채널이 공개로 바뀌어, 이 채널의 세션 {count}개를 이제 에이전트를 쓸 수 있는 사람이 웹 콘솔에서 볼 수 있습니다.",
          "This channel is now public, so everyone who can use this agent can see its {count} sessions from here in the web console.",
          "このチャンネルが公開になったため、ここでのセッション{count}件を、エージェントを使える人がWebコンソールで見られるようになりました。",
        ),
      },
    },
  }),
  agentAccountGuestPaused: ask({
    on: "channel.outsiders",
    sign: "stopped",
    to: "thread",
    act: { by: "agent_manager" },
    until: "guest_pause_over",
    emptied: "own",
    says: {
      agentAccountGuestPaused: {
        decide: say(
          "채널에 게스트나 다른 조직 사람이 있어 에이전트 계정으로 도구를 쓰는 것을 멈췄습니다.",
          "A guest or someone from another organization is in this channel, so tools here no longer use the agent's account.",
          "チャンネルにゲストか他の組織の人がいるため、エージェントのアカウントでツールを使うのを止めました。",
        ),
        effect: say(
          "에이전트 관리자나 워크스페이스 오너가 다시 켤 수 있습니다.",
          "An agent manager or a workspace owner can turn it back on.",
          "エージェント管理者かワークスペースオーナーが再びオンにできます。",
        ),
      },
    },
  }),
  "memory.moved": result({
    on: "memory.moved",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      "memory.moved": {
        of: {
          moved: {
            done: say(
              "{person} 님이 이 채널에서 배운 기억 {count}개를 “{folder}” 폴더로 옮겼습니다.",
              "{person} moved memory learned in this channel to the “{folder}” folder (files: {count}).",
              "{person}さんが、このチャンネルで学んだメモリー{count}件を「{folder}」フォルダへ移しました。",
            ),
            next: say(
              "이제 그 폴더를 쓰는 사람에게 답할 때 씁니다.",
              "It is now used when answering the people that folder is for.",
              "これからは、そのフォルダの対象の人への回答に使います。",
            ),
          },
          back: {
            done: say(
              "{person} 님이 “{folder}” 폴더로 옮겼던 기억 {count}개를 되돌렸습니다.",
              "{person} moved memory back from the “{folder}” folder (files: {count}).",
              "{person}さんが、「{folder}」フォルダへ移したメモリー{count}件を元に戻しました。",
            ),
          },
          moved_plain: {
            done: say(
              "관리자가 이 채널에서 배운 기억 일부를 다른 곳으로 옮겼습니다.",
              "A manager moved some of the memory learned in this channel somewhere else.",
              "管理者が、このチャンネルで学んだメモリーの一部を別の場所へ移しました。",
            ),
          },
          back_plain: {
            done: say(
              "관리자가 옮겼던 기억을 되돌렸습니다.",
              "A manager moved the memory back.",
              "管理者が、移したメモリーを元に戻しました。",
            ),
          },
        },
      },
    },
  }),
  "published.team": anchor({
    on: "agent.published",
    sign: "note",
    to: "thread",
    emptied: "published",
    says: {
      "published.team": {
        of: {
          mention: {
            what: PUBLISHED,
            where: say(
              "채널에서 멘션하면(@{name}) 스레드에서 답합니다.",
              "Mention it in a channel (@{name}) and it answers in a thread.",
              "チャンネルでメンションすると（@{name}）、スレッドで答えます。",
            ),
          },
          emoji: {
            what: PUBLISHED,
            where: say(
              "채널에서 멘션하거나(@{name}) 글에 🤖를 붙이면 스레드에서 답합니다.",
              "Mention it in a channel (@{name}) or put 🤖 on a message and it answers in a thread.",
              "チャンネルでメンションするか（@{name}）、投稿に🤖を付けると、スレッドで答えます。",
            ),
          },
        },
      },
    },
  }),

  codeChannelOpened: anchor({
    on: "code_channel.opened",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      codeChannelOpened: {
        what: say(
          "부탁받은 작업을 여기로 옮겼으니, 멘션 없이 써도 답합니다.",
          "I moved this task here as asked, and answer without being mentioned.",
          "依頼を受けて作業をここに移したため、メンションなしで書いても答えます。",
        ),
        where: say(
          "끝나면 원래 스레드에도 결과를 올립니다.",
          "When it is done, I post the result in the original thread too.",
          "終わると、元のスレッドにも結果を投稿します。",
        ),
      },
    },
  }),
  codeChannelMoved: anchor({
    on: "code_channel.moved",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      codeChannelMoved: {
        what: say(
          "{time}에 이 작업을 {channel} 채널로 옮겼습니다.",
          "This task moved to {channel} at {time}.",
          "{time}にこの作業を{channel}チャンネルに移しました。",
        ),
        where: say(
          "끝나면 결과를 여기에도 올리겠습니다.",
          "When it is done, I'll post the result here too.",
          "終わったら、結果をここにも投稿します。",
        ),
      },
    },
  }),
  "codeChannel.held": result({
    on: "code_channel.held",
    sign: "note",
    to: "thread",
    emptied: "gone",
    until: "session_over",
    goes: true,
    says: {
      codeChannelHeld: {
        reason: say(
          "원래 채널에 없는 사람이 있을 수 있어 여기에는 내용을 올리지 않습니다.",
          "Someone who isn't in the original channel may be here, so I don't post the work here.",
          "元のチャンネルにいない人がいる可能性があるため、ここには内容を投稿しません。",
        ),
        next: say(
          "웹의 세션에서 볼 수 있습니다.",
          "You can read it in its session on the web.",
          "Webのセッションで見られます。",
        ),
      },
      codeChannelHeldInThread: {
        reason: say(
          `${ONLY_SAME_PEOPLE.ko} 여기에는 내용을 올리지 않습니다.`,
          `${ONLY_SAME_PEOPLE.en}, so I don't post the work here.`,
          `${ONLY_SAME_PEOPLE.ja}、ここには内容を投稿しません。`,
        ),
        next: say(
          "웹의 세션에서 볼 수 있습니다.",
          "You can read it in its session on the web.",
          "Webのセッションで見られます。",
        ),
      },
    },
  }),
  "codeChannel.ended": result({
    on: "code_channel.ended",
    sign: "done",
    to: "thread",
    emptied: "own",
    says: {
      codeChannelDone: {
        done: say(
          "코드 채널로 옮긴 작업이 끝났습니다.",
          "The task moved to a code channel is done.",
          "コードチャンネルに移した作業が終わりました。",
        ),
      },
      codeChannelEndedOnWeb: {
        done: say(
          "코드 채널로 옮긴 작업을 웹에서 끝냈습니다.",
          "The task moved to a code channel was ended on the web.",
          "コードチャンネルに移した作業は、Webで終了されました。",
        ),
      },
      codeChannelCancelled: {
        sign: "stopped",
        done: say(
          "코드 채널로 옮긴 작업이 취소됐습니다.",
          "The task moved to a code channel was cancelled.",
          "コードチャンネルに移した作業は取り消されました。",
        ),
      },
      codeChannelLeftIdle: {
        sign: "stopped",
        reason: say(
          "활동이 없어 코드 채널로 옮긴 작업을 닫았습니다.",
          "The task moved to a code channel had no activity, so it was closed.",
          "コードチャンネルに移した作業は、活動がないため閉じました。",
        ),
        next: "none",
      },
      codeChannelFailed: {
        sign: "not_done",
        reason: unknown(
          say(
            "코드 채널로 옮긴 작업을 끝내지 못했습니다.",
            "The task moved to a code channel didn't finish.",
            "コードチャンネルに移した作業を終えられませんでした。",
          ),
          "The session says why; this line has no reason of its own.",
        ),
        next: "none",
      },
      codeChannelArchived: {
        sign: "stopped",
        emptied: "stopped",
        reason: say(
          "코드 채널이 보관되어 작업이 멈췄습니다.",
          "The code channel was archived, so the task stopped.",
          "コードチャンネルがアーカイブされたため、作業が止まりました。",
        ),
        next: say(
          "더 맡기려면 이 스레드에서 멘션해 주세요.",
          "To ask for more, mention me in this thread.",
          "続きを頼むには、このスレッドでメンションしてください。",
        ),
      },
    },
  }),
  codeChannelPullRequest: result({
    on: "code_channel.pull_request",
    sign: "done",
    to: "thread",
    emptied: "own",
    says: {
      codeChannelPullRequest: {
        done: say(
          "PR을 열었습니다.",
          "I opened a pull request.",
          "PRを開きました。",
        ),
      },
    },
  }),
  "codeChannel.notHanded": result({
    on: "code_channel.not_handed",
    sign: "not_done",
    to: "thread",
    emptied: "notHandedOn",
    says: {
      codeChannelWokenHeld: {
        reason: say(
          `${ONLY_SAME_PEOPLE.ko} 이어서 할 일을 전하지 않았습니다.`,
          `${ONLY_SAME_PEOPLE.en}, so I didn't pass the next step on to the task.`,
          `${ONLY_SAME_PEOPLE.ja}、続きを作業に伝えませんでした。`,
        ),
        next: WRITE_IN_CODE_CHANNEL,
      },
      routineCodeChannelHeld: {
        reason: say(
          `${ONLY_SAME_PEOPLE.ko} '{name}' 루틴이 이번 일을 맡기지 못했습니다.`,
          `${ONLY_SAME_PEOPLE.en}, so the routine '{name}' didn't hand this run on.`,
          `${ONLY_SAME_PEOPLE.ja}、ルーティン「{name}」は今回の作業を渡しませんでした。`,
        ),
        next: say(
          "다음 회차에 다시 확인하며, 급하면 코드 채널에 직접 써 주세요.",
          "I'll check again on the next run; if it can't wait, write it in the code channel.",
          "次の回でもう一度確認しますが、急ぐ場合はコードチャンネルに直接書いてください。",
        ),
      },
      routineCodeChannelHeldLast: {
        reason: say(
          `${ONLY_SAME_PEOPLE.ko} '{name}' 루틴이 이번 일을 맡기지 못했습니다.`,
          `${ONLY_SAME_PEOPLE.en}, so the routine '{name}' didn't hand this run on.`,
          `${ONLY_SAME_PEOPLE.ja}、ルーティン「{name}」は今回の作業を渡しませんでした。`,
        ),
        next: WRITE_IN_CODE_CHANNEL,
      },
    },
  }),
  codeChannelInputHeld: answer({
    on: "code_channel.input_held",
    sign: "not_done",
    to: "one",
    says: {
      codeChannelInputHeld: {
        reason: say(
          `${ONLY_SAME_PEOPLE.ko} 이 글을 작업에 전하지 않았습니다.`,
          `${ONLY_SAME_PEOPLE.en}, so this message did not reach the task.`,
          `${ONLY_SAME_PEOPLE.ja}、このメッセージは作業に伝えていません。`,
        ),
        next: say(
          "코드 채널에 직접 써 주세요.",
          "Please write it in the code channel.",
          "コードチャンネルに直接書いてください。",
        ),
      },
    },
  }),
  "codeChannel.hidden": result({
    on: "code_channel.hidden",
    sign: "note",
    to: "thread",
    emptied: "answersNoMore",
    says: {
      codeChannelHidden: {
        reason: withheld(
          say(
            "이 채널에서는 더 답하지 않습니다.",
            "I no longer answer in this channel.",
            "このチャンネルではこれ以上回答しません。",
          ),
          "That a conversation is hidden is for who can see it.",
        ),
        next: say(
          "다른 채널의 새 스레드에서 멘션해 주세요.",
          "Mention me in a new thread in another channel.",
          "別のチャンネルの新しいスレッドでメンションしてください。",
        ),
      },
    },
  }),
  "codeChannel.notOpened": answer({
    on: "code_channel.refused",
    sign: "note",
    to: "one",
    says: {
      codeChannelNotApproved: notOpened(
        say(
          "Slack 앱에 코드 채널 권한이 승인되지 않았습니다.",
          "This agent's Slack app doesn't have its code channel permission approved.",
          "このエージェントのSlackアプリに、コードチャンネルの権限が承認されていません。",
        ),
      ),
      codeChannelDisabled: notOpened(
        say(
          "이 Slack 워크스페이스에서는 코드 채널을 쓸 수 없습니다.",
          "Code channels are not available in this Slack workspace.",
          "このSlackワークスペースではコードチャンネルを使えません。",
        ),
      ),
      codeChannelShared: notOpened(
        say(
          "다른 조직과 함께 쓰는 채널의 작업은 코드 채널로 옮기지 않습니다.",
          "I don't move tasks to a code channel from a channel shared with another organization.",
          "他の組織と共有しているチャンネルの作業は、コードチャンネルに移しません。",
        ),
      ),
      codeChannelDirect: notOpened(
        say(
          "개인 대화의 작업은 코드 채널로 옮기지 않습니다.",
          "I don't move tasks to a code channel from a direct message.",
          "個人の会話の作業は、コードチャンネルに移しません。",
        ),
        say("여기에서 이어서 합니다.", "I go on here.", "ここで続けます。"),
      ),
      codeChannelRestricted: notOpened(
        say(
          "Slack이 채널 만들기를 허락하지 않아 이 스레드에서 이어서 합니다.",
          "Slack didn't let this app create a channel, so I go on in this thread.",
          "Slackがチャンネルの作成を許可しなかったため、このスレッドで続けます。",
        ),
        say(
          "필요하면 Slack 관리자에게 물어봐 주세요.",
          "If you need one, please ask a Slack admin.",
          "必要な場合は、Slackの管理者に確認してください。",
        ),
      ),
      codeChannelUserNotEnabled: notOpened(
        say(
          "Slack이 스레드를 시작한 사람에게 코드 채널을 열어 주지 않았습니다.",
          "Slack doesn't offer code channels to the person who started this thread.",
          "Slackが、このスレッドを始めた人にコードチャンネルを提供していません。",
        ),
      ),
      codeChannelKindUnknown: notOpened(
        say(
          "채널이 비공개인지 확인하지 못해 코드 채널을 열지 않았습니다.",
          "I couldn't confirm whether this channel is private, so I didn't open a code channel.",
          "このチャンネルが非公開か確認できなかったため、コードチャンネルを開きませんでした。",
        ),
      ),
      codeChannelOpenFailed: {
        sign: "not_passed_on",
        apart: true,
        reason: unknown(
          say(
            "코드 채널을 열지 못했습니다.",
            "Couldn't open a code channel.",
            "コードチャンネルを開けませんでした。",
          ),
          "Slack gave a code no line has words for.",
        ),
        next: say(
          "이 스레드에서 이어서 하겠습니다.",
          "The work continues in this thread.",
          "このスレッドで続けます。",
        ),
      },
      codeChannelNested: notOpened(
        say(
          "코드 채널의 작업은 다른 코드 채널로 옮기지 않습니다.",
          "I don't move tasks from one code channel to another.",
          "コードチャンネルの作業は、別のコードチャンネルに移しません。",
        ),
        say(
          "새 채널이 필요하면 원래 스레드나 다른 채널의 새 스레드에서 부탁해 주세요.",
          "If you need a new channel, ask in the original thread or in a new thread in another channel.",
          "新しいチャンネルが必要な場合は、元のスレッドか別のチャンネルの新しいスレッドで依頼してください。",
        ),
      ),
      codeChannelPrivateSession: {
        sign: "not_done",
        reason: say(
          "볼 사람을 좁힌 작업은 코드 채널로 옮기지 않습니다.",
          "I don't move tasks to a code channel once fewer people may see them.",
          "見られる人を絞った作業は、コードチャンネルに移しません。",
        ),
      },
      codeChannelNoThread: {
        sign: "not_done",
        reason: say(
          "Slack 스레드에서 하는 작업이 아니라 코드 채널로 옮길 수 없습니다.",
          "This task isn't in a Slack thread, so it can't move to a code channel.",
          "Slackのスレッドで進めている作業ではないため、コードチャンネルに移せません。",
        ),
      },
      codeChannelEnded: {
        sign: "not_done",
        reason: say(
          "이미 끝난 작업은 코드 채널로 옮길 수 없습니다.",
          "A task that has ended can't move to a code channel.",
          "すでに終わった作業は、コードチャンネルに移せません。",
        ),
      },
    },
  }),
} as const;

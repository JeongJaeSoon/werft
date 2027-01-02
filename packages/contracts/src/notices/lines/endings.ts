import { say } from "../definition.ts";
import { answer, result, unknown, withheld } from "../line.ts";

const MENTION_TO_GO_ON = say(
  "이어서 하려면 다시 멘션해 주세요.",
  "To carry on, mention me again.",
  "続けるには、もう一度メンションしてください。",
);
const ASK_AS_NEW = say(
  "다시 하려면 새로 맡겨 주세요.",
  "To do it again, ask for it as a new task.",
  "もう一度行うには、新しく依頼してください。",
);
const MAY_MOVE_AGAIN = say(
  "다른 글이나 일이 오면 다시 움직일 수 있습니다.",
  "Another message, or anything else that comes in, can start me again.",
  "ほかのメッセージや用件が届くと、また動くことがあります。",
);
const GOES_ON_WITH_OTHERS = say(
  "기다리던 다른 요청으로 이어 갑니다.",
  "I go on with the other requests that were waiting.",
  "待っていた別の依頼で作業を続けます。",
);

const COMMANDS = say(
  "저를 멘션하고 명령만 써 주세요.\n• `!help` 쓸 수 있는 명령 보기(나만 보입니다)\n• `!status` 지금 하는 일 보기(나만 보입니다)\n• `!mute` / `!unmute` 이 스레드에서 조용히 하기 / 다시 답하기\n• `!restart` 지금까지의 대화를 잊고 새로 시작하기(저장한 작업 파일은 그대로입니다)\n• 끊긴 작업 이어 하기: 작업이 끊긴 스레드에서 저를 멘션만 하기",
  "Mention me and write only the command.\n• `!help` See the commands you can use (only you see this)\n• `!status` See what I'm doing now (only you see this)\n• `!mute` / `!unmute` Keep quiet in this thread / answer again\n• `!restart` Forget the conversation so far and start over (saved work files stay)\n• Carry on with work that was cut off: mention me with nothing else in its thread",
  "私をメンションして、コマンドだけを書いてください。\n• `!help` 使えるコマンドを見る（自分にだけ表示されます）\n• `!status` 今何をしているかを見る（自分にだけ表示されます）\n• `!mute` / `!unmute` このスレッドで静かにする / また答える\n• `!restart` これまでの会話を忘れて最初からやり直す（保存済みの作業ファイルはそのままです）\n• 途切れた作業を続ける: 作業が途切れたスレッドで、私をメンションだけする",
);

/** Work someone stopped, ended or started over, and the answers to commands. */
export const ENDING_LINES = {
  "work.stopped": result({
    on: "turn.stopped",
    sign: "stopped",
    to: "thread",
    emptied: "stopped",
    says: {
      sessionStopped: {
        done: say(
          "요청하신 대로 작업을 멈췄습니다.",
          "I stopped the task as you asked.",
          "ご依頼どおり作業を止めました。",
        ),
        next: MENTION_TO_GO_ON,
      },
      sessionStoppedQueued: {
        done: say(
          "요청하신 대로 작업을 멈췄고, 기다리던 메시지 {count}개도 처리하지 않았습니다.",
          "I stopped the task as you asked; {count} waiting messages were not processed either.",
          "ご依頼どおり作業を止め、待っていた{count}件のメッセージも処理していません。",
        ),
        next: MENTION_TO_GO_ON,
      },
      taskStoppedBeforeStart: {
        done: say(
          "요청하신 대로 시작하기 전에 멈추고 닫았습니다.",
          "I stopped and closed the task before it started, as you asked.",
          "ご依頼どおり、始める前に止めて閉じました。",
        ),
        next: ASK_AS_NEW,
      },
      taskStoppedBeforeStartQueued: {
        done: say(
          "요청하신 대로 시작하기 전에 닫았고, 기다리던 메시지 {count}개도 처리하지 않았습니다.",
          "I closed the task before it started, as you asked; {count} waiting messages were not processed either.",
          "ご依頼どおり始める前に閉じ、待っていた{count}件のメッセージも処理していません。",
        ),
        next: ASK_AS_NEW,
      },
      turnStopped: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 하던 작업만 멈췄습니다.",
          "I stopped only what was running, as you asked.",
          "ご依頼どおり、実行中の作業だけを止めました。",
        ),
        next: MAY_MOVE_AGAIN,
      },
      turnStoppedQueued: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 멈췄고, 보내신 글 중 기다리던 {count}개는 처리하지 않습니다.",
          "I stopped as you asked; {count} of your waiting messages will not be processed.",
          "ご依頼どおり止め、お送りいただいたうち待っていた{count}件は処理しません。",
        ),
        next: MAY_MOVE_AGAIN,
      },
      sessionStoppedOthersWait: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 하던 작업을 멈췄습니다.",
          "I stopped what was running, as you asked.",
          "ご依頼どおり実行中の作業を止めました。",
        ),
        next: GOES_ON_WITH_OTHERS,
      },
      sessionStoppedQueuedOthersWait: {
        emptied: "turnStopped",
        done: say(
          "요청하신 대로 멈췄고, 보내신 글 중 기다리던 {count}개는 처리하지 않습니다.",
          "I stopped as you asked; {count} of your waiting messages will not be processed.",
          "ご依頼どおり止め、お送りいただいたうち待っていた{count}件は処理しません。",
        ),
        next: GOES_ON_WITH_OTHERS,
      },
      outsideInterrupted: {
        emptied: "turnStopped",
        done: say(
          "지금 하던 일만 멈췄습니다.",
          "Only the work in progress was stopped.",
          "実行中の処理だけを停止しました。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 다시 합니다.",
          "Write in this thread to go on.",
          "このスレッドに続けて書くと、また始めます。",
        ),
      },
      outsideInterruptedBy: {
        emptied: "turnStopped",
        done: say(
          "{name} 님이 지금 하던 일만 멈췄습니다.",
          "{name} stopped only the work in progress.",
          "{name}さんが実行中の処理だけを停止しました。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 다시 합니다.",
          "Write in this thread to go on.",
          "このスレッドに続けて書くと、また始めます。",
        ),
      },
      outsideInterruptedNext: {
        emptied: "own",
        done: say(
          "지금 하던 일만 멈췄습니다.",
          "Only the work in progress was stopped.",
          "実行中の処理だけを停止しました。",
        ),
      },
      outsideInterruptedNextBy: {
        emptied: "turnStopped",
        done: say(
          "{name} 님이 지금 하던 일만 멈췄습니다.",
          "{name} stopped only the work in progress.",
          "{name}さんが実行中の処理だけを停止しました。",
        ),
      },
      outsideStopped: {
        emptied: "own",
        reason: withheld(
          say(
            "이 작업에서 하던 일을 멈췄습니다.",
            "The work in progress on this task was stopped.",
            "この作業の実行中の処理を停止しました。",
          ),
          "Where it was stopped from is not told.",
        ),
        next: "none",
      },
      outsideSourceDeleted: {
        reason: say(
          "원래 글이 지워져 작업을 멈췄습니다.",
          "The original message was deleted, so this task was stopped.",
          "元のメッセージが削除されたため、この作業を停止しました。",
        ),
        next: say(
          "계속하려면 이 스레드가 아니라 새 글로 다시 부탁해 주세요.",
          "To go on, ask again in a new message, not in this thread.",
          "続けるには、このスレッドではなく新しいメッセージで依頼してください。",
        ),
      },
    },
  }),

  "work.ended": result({
    on: "session.ended",
    sign: "done",
    to: "thread",
    emptied: "ended",
    says: {
      outsideEnded: {
        emptied: "own",
        done: say(
          "이 작업이 끝났습니다.",
          "This task was ended.",
          "この作業は終了されました。",
        ),
      },
      outsideEndedBy: {
        done: say(
          "{name} 님이 이 작업을 끝냈습니다.",
          "{name} ended this task.",
          "{name}さんがこの作業を終了しました。",
        ),
      },
    },
  }),

  emergencyStop: result({
    on: "agent.stopped",
    sign: "stopped",
    to: "thread",
    emptied: "own",
    says: {
      emergencyStop: {
        done: say(
          "에이전트 관리자나 워크스페이스 오너가 이 에이전트를 멈췄습니다.",
          "An agent manager or a workspace owner stopped this agent.",
          "エージェント管理者かワークスペースオーナーがこのエージェントを停止しました。",
        ),
      },
    },
  }),

  restarted: result({
    on: "session.restarted",
    sign: "note",
    to: "thread",
    emptied: "gone",
    says: {
      restarted: {
        done: say(
          "새로 시작해, 저장한 파일은 그대로지만 앞 대화는 이어받지 않습니다.",
          "I started over: saved files stay, but the conversation so far isn't carried over.",
          "最初からやり直し、保存済みのファイルはそのままですが、これまでの会話は引き継ぎません。",
        ),
        next: say(
          "할 일을 이 스레드에 다시 써 주세요.",
          "Write what to do next in this thread.",
          "次にすることをこのスレッドにもう一度書いてください。",
        ),
      },
    },
  }),

  "command.help": answer({
    on: "command.help",
    sign: "note",
    to: "one",
    says: {
      commandHelp: { done: COMMANDS },
      commandHelpStop: {
        done: say(
          `${COMMANDS.ko}\n• 멈추기: 작업을 맡긴 사람이 그 스레드에 \`그만\`, \`멈춰\`, \`stop\` 중 하나만 쓰기`,
          `${COMMANDS.en}\n• Stop: the person who asked for a task writes only \`stop\` in its thread`,
          `${COMMANDS.ja}\n• 止める: 作業を依頼した人が、そのスレッドに\`止めて\`、\`やめて\`、\`stop\`のどれかだけを書く`,
        ),
      },
    },
  }),
  commandUnknown: answer({
    on: "command.unknown",
    sign: "not_done",
    to: "one",
    says: {
      commandUnknown: {
        reason: say(
          "모르는 명령입니다.",
          "I don't know that command.",
          "知らないコマンドです。",
        ),
        next: say(
          "`!help`로 쓸 수 있는 명령을 볼 수 있습니다.",
          "Write `!help` to see the ones you can use.",
          "`!help`で使えるコマンドを確認できます。",
        ),
      },
    },
  }),

  "stop.failed": answer({
    on: "turn.stop_failed",
    sign: "not_done",
    to: "one",
    says: {
      stopFailed: {
        reason: unknown(
          say(
            "작업을 멈추지 못했습니다.",
            "I couldn't stop the task.",
            "作業を止められませんでした。",
          ),
          "The stop was not taken, and nothing says why.",
        ),
        next: say(
          "기다리던 글은 취소됐을 수 있으니 웹의 세션에서 확인해 주세요.",
          "Waiting messages may have been cancelled, so check its session on the web.",
          "待っていたメッセージは取り消された可能性があるため、Webのセッションで確認してください。",
        ),
      },
      stopGaveUp: {
        reason: unknown(
          say(
            "작업을 멈추지 못했습니다.",
            "I couldn't stop the task.",
            "作業を止められませんでした。",
          ),
          "The stop was not taken, and nothing says why.",
        ),
        next: say(
          "기다리던 글은 취소됐을 수 있으니 잠시 뒤 다시 시도해 주세요.",
          "Waiting messages may have been cancelled, so try again in a moment.",
          "待っていたメッセージは取り消された可能性があるため、しばらくしてからもう一度お試しください。",
        ),
      },
      restartFailed: {
        reason: unknown(
          say(
            "새로 시작하지 못했습니다.",
            "I couldn't start over.",
            "最初からやり直せませんでした。",
          ),
          "Starting over was not taken, and nothing says why.",
        ),
        next: say(
          "기다리던 글은 취소됐을 수 있으니 웹의 세션에서 확인해 주세요.",
          "Waiting messages may have been cancelled, so check the session on the web.",
          "待っていたメッセージは取り消された可能性があるため、Webのセッションで確認してください。",
        ),
      },
      restartGaveUp: {
        reason: unknown(
          say(
            "새로 시작하지 못했습니다.",
            "I couldn't start over.",
            "最初からやり直せませんでした。",
          ),
          "Starting over was not taken, and nothing says why.",
        ),
        next: say(
          "기다리던 글은 취소됐을 수 있으니 잠시 뒤 다시 시도해 주세요.",
          "Waiting messages may have been cancelled, so try again in a moment.",
          "待っていたメッセージは取り消された可能性があるため、しばらくしてからもう一度お試しください。",
        ),
      },
    },
  }),

  status: answer({
    on: "command.status",
    sign: "waiting",
    to: "one",
    says: {
      statusRunning: {
        done: say(
          "이번 작업은 {count}분째입니다.",
          "This has run for {count} min.",
          "今回の作業は{count}分目です。",
        ),
      },
      statusRetrying: {
        done: say(
          "다시 시도하는 중입니다({count}번째).",
          "Trying again (try {count}).",
          "もう一度試しています（{count}回目）。",
        ),
      },
      statusAnswering: {
        done: say(
          "지금 답을 만들고 있습니다.",
          "I'm writing an answer now.",
          "今、回答を作っています。",
        ),
      },
      statusStarting: {
        done: say("곧 시작합니다.", "Starting soon.", "まもなく始めます。"),
      },
      statusWaitingTurn: {
        done: say(
          "차례를 기다리고 있습니다({count}초째).",
          "Waiting for my turn ({count}s so far).",
          "順番を待っています（{count}秒目）。",
        ),
      },
      statusQueued: {
        done: say(
          "기다리는 글이 {count}개 있습니다.",
          "Messages waiting: {count}.",
          "待っているメッセージは{count}件です。",
        ),
      },
      statusLate: {
        done: say(
          "답이 늦어지고 있습니다.",
          "My reply is delayed.",
          "回答が遅れています。",
        ),
      },
      statusNeedsInput: {
        sign: "your_turn",
        done: say(
          "답이 필요한 요청이 {count}건 있습니다.",
          "Requests that need an answer: {count}.",
          "回答が必要なリクエストが{count}件あります。",
        ),
        next: say(
          "이 스레드의 카드나 웹에서 답해 주세요.",
          "Answer on the card in this thread or on the web.",
          "このスレッドのカードかWebで答えてください。",
        ),
      },
      statusCutOff: {
        sign: "stopped",
        done: say(
          "하던 작업이 끊겨 있습니다.",
          "The work I was on was cut off.",
          "途中の作業が途切れています。",
        ),
        next: say(
          "저를 멘션만 하면 마지막 저장부터 이어 갑니다.",
          "Mention me with nothing else and I go on from the last save.",
          "私をメンションだけすると、最後の保存から続けます。",
        ),
      },
      statusHeld: {
        sign: "stopped",
        done: say(
          "하던 작업이 끊겨 있습니다.",
          "The work I was on was cut off.",
          "途中の作業が途切れています。",
        ),
        next: say(
          "답하면 하던 곳에서 이어 갑니다.",
          "Reply and I go on from where I was.",
          "返信すると中断したところから続けます。",
        ),
      },
      statusWaitsAtSave: {
        sign: "stopped",
        done: say(
          "작업이 끊겨 있습니다.",
          "The work was cut off.",
          "作業が途中で途切れています。",
        ),
        next: say(
          "이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 갑니다.",
          "Write in this thread and I go on from the last save ({time}).",
          "このスレッドに続けて書き込むと、最後の保存（{time}）から続けます。",
        ),
      },
      statusIdle: {
        sign: "note",
        done: say(
          "진행 중인 일이 없습니다.",
          "Nothing is running.",
          "動いている作業はありません。",
        ),
        next: say(
          "마지막 답은 {time}에 끝났습니다.",
          "The last answer ended at {time}.",
          "最後の回答は{time}に終わりました。",
        ),
      },
      statusNothing: {
        sign: "note",
        done: say(
          "진행 중인 일이 없습니다.",
          "Nothing is running.",
          "動いている作業はありません。",
        ),
      },
      statusMuted: {
        sign: "note",
        done: say(
          "이 스레드는 음소거되어 있습니다.",
          "This thread is muted.",
          "このスレッドはミュートされています。",
        ),
      },
    },
  }),
} as const;

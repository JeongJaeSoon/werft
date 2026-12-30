import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // A stop asked for in the work's thread (handling table row 12); `{count}`
  // is the number of waiting messages it cancelled.
  sessionStopped:
    "요청하신 대로 작업을 멈췄어요. 이어서 하려면 저를 다시 불러 주세요.",
  sessionStoppedQueued:
    "요청하신 대로 작업을 멈췄어요. 기다리던 글 {count}개도 처리하지 않았어요. 이어서 하려면 저를 다시 불러 주세요.",
  // The stop closed a task before its first turn: nothing to carry on.
  // `{count}` is the messages waiting after the task's request.
  taskStoppedBeforeStart:
    "요청하신 대로 작업을 시작하기 전에 멈추고 닫았어요. 다시 하려면 새로 맡겨 주세요.",
  taskStoppedBeforeStartQueued:
    "요청하신 대로 작업을 시작하기 전에 멈추고 닫았어요. 기다리던 글 {count}개도 처리하지 않았어요. 다시 하려면 새로 맡겨 주세요.",
  taskLate:
    "시작하기로 한 지 24시간이 지나 시작하지 않았어요. 아직 필요하면 다시 부탁해 주세요.",
  nothingToStop: "지금 멈출 작업이 없어요.",
  // To whoever put an emoji on a message to ask an agent for it.
  noAgentHere: "지금 이 채널에서 부를 수 있는 에이전트가 없어요.",
  emojiPostUnread:
    "게스트나 다른 회사 사람이 쓴 글이라 에이전트가 읽지 않아요. 부탁할 내용을 직접 적어 멘션해 주세요.",
  menuPostByApp:
    "앱이 올린 글은 에이전트에게 맡길 수 없어요. 부탁할 내용을 직접 적어 멘션해 주세요.",
  // To someone who may stop the running turn and not the session.
  turnStopped:
    "요청하신 대로 하던 작업만 멈췄어요. 다른 사람의 글이나 다른 일이 오면 다시 움직일 수 있어요. 이어서 하려면 저를 다시 불러 주세요.",
  turnStoppedQueued:
    "요청하신 대로 멈췄어요. 보내신 글 가운데 기다리던 {count}개는 처리하지 않아요. 다른 사람의 글이나 다른 일이 오면 다시 움직일 수 있어요. 이어서 하려면 저를 다시 불러 주세요.",
  // The same three, to someone who may not control the session, when turns
  // they did not ask for are still queued. `{count}` is their own messages.
  sessionStoppedOthersWait:
    "요청하신 대로 하던 작업을 멈췄어요. 기다리던 다른 요청이 남아 있어서 작업은 그 요청으로 이어져요.",
  sessionStoppedQueuedOthersWait:
    "요청하신 대로 멈췄어요. 보내신 글 가운데 기다리던 {count}개는 처리하지 않아요. 기다리던 다른 요청이 남아 있어서 작업은 그 요청으로 이어져요.",
  nothingToStopOthersWait:
    "지금 도는 작업이 없어서 멈춘 것은 없어요. 기다리던 다른 요청이 남아 있어서 작업은 그 요청으로 이어져요.",
  // `!help`, to its writer alone: only the commands there are now. The stop
  // line is for an agent whose rollout is on, the only one that hears a stop.
  commandHelp:
    "쓸 수 있는 명령이에요. 저를 멘션하고 명령만 써 주세요.\n• `!help` 쓸 수 있는 명령 보기(나에게만 보여요)\n• `!status` 지금 무엇을 하는지 보기(나에게만 보여요)\n• `!mute` / `!unmute` 이 스레드에서 조용히 있기 / 다시 답하기\n• `!restart` 앞 대화를 잊고 새로 시작하기(저장한 작업 파일은 그대로예요)\n• 끊긴 일 이어 가기: 하던 턴이 끊긴 작업 스레드에서 저를 멘션만 하기\n• 숨기기 부탁: 대화를 시작한 사람이 그 스레드에 `이 대화 숨겨 줘`라고만 쓰기",
  commandHelpStop:
    "쓸 수 있는 명령이에요. 저를 멘션하고 명령만 써 주세요.\n• `!help` 쓸 수 있는 명령 보기(나에게만 보여요)\n• `!status` 지금 무엇을 하는지 보기(나에게만 보여요)\n• `!mute` / `!unmute` 이 스레드에서 조용히 있기 / 다시 답하기\n• `!restart` 앞 대화를 잊고 새로 시작하기(저장한 작업 파일은 그대로예요)\n• 끊긴 일 이어 가기: 하던 턴이 끊긴 작업 스레드에서 저를 멘션만 하기\n• 숨기기 부탁: 대화를 시작한 사람이 그 스레드에 `이 대화 숨겨 줘`라고만 쓰기\n• 멈추기: 작업을 맡긴 사람이 작업 스레드에 `그만`, `멈춰`, `stop` 가운데 하나만 쓰기",
  // A `!` word alone that names no command: no turn is made of it.
  commandUnknown:
    "모르는 명령이에요. `!help`로 쓸 수 있는 명령을 볼 수 있어요.",
  // `!status`: its writer alone reads it, one line after another.
  statusRunning: "일하는 중이에요. 이번 턴 {count}분째예요.",
  statusStarting: "곧 시작해요.",
  statusQueued: "기다리는 글 {count}개.",
  // The platform's own run again of a cut-off turn: the request's `{count}`th run.
  statusRetrying: "다시 시도하는 중이에요({count}번째).",
  statusNeedsInput:
    "승인을 기다리고 있어요({count}건). 이 스레드의 카드나 웹에서 답해 주세요.",
  statusCutOff:
    "하던 턴이 끊겨 있어요. 저를 멘션만 하면 마지막 저장 지점에서 이어서 해요.",
  statusHeld: "하던 턴이 끊겨 있어요. 답하면 하던 곳에서 이어 갑니다.",
  statusWaitsAtSave:
    "작업이 중간에 끊겼어요. 이 스레드에 이어서 말하면 마지막으로 저장한 때({time})부터 이어 가요.",
  statusIdle: "도는 일이 없어요. 마지막 턴은 {time}에 끝났어요.",
  statusNothing: "도는 일이 없어요.",
  statusAnswering: "지금 답을 만들고 있어요.",
  statusWaitingTurn: "차례를 기다리고 있어요({count}초째).",
  statusMuted: "이 스레드는 음소거돼 있어요.",
  statusLate: "답이 늦어지고 있어요.",
  statusNoRead: "이 작업의 상태를 볼 수 없어요.",
  // What a progress line or message already out is edited into as its thread
  // is muted: the work goes on, only its guidance stops.
  mentionMuted:
    "음소거해서 진행 안내를 멈췄어요. 지금 상태는 !status로 볼 수 있어요.",
  // `!mute` / `!unmute`: the first two said in the thread, the rest to the
  // writer alone.
  muteOn:
    "이 스레드에는 글을 올리지 않을게요. 일이 실패하거나 취소되거나 답이 필요할 때만 알려요.",
  muteOff: "다시 답할게요.",
  muteAlready: "이미 조용히 있어요.",
  unmuteAlready: "지금도 답하고 있어요.",
  muteNotPermitted: "이 스레드를 음소거할 수 없어요.",
  // A DM thread with no work and no conversation yet.
  muteNothing: "이 스레드에는 아직 조용히 할 글이 없어요.",
  // `!restart`: the first four said in the thread, one after another where
  // they hold, the rest to the writer alone.
  restarted:
    "새로 시작했어요. 앞 대화는 이어받지 않아요. 저장한 작업 파일은 그대로예요. 할 일을 이 스레드에 다시 써 주세요.",
  restartStoppedTurn: "하던 턴을 멈췄어요.",
  restartCancelled: "기다리던 글 {count}개는 처리하지 않았어요.",
  restartEnded: "기다리던 일 {count}개도 끝냈어요.",
  restartUnsavedKept:
    "저장하지 못한 작업이 있어요. 그 파일은 작업 폴더에 그대로 남겨 두었어요.",
  restartUnsavedLost:
    "저장하지 못한 작업이 있어요. 마지막으로 저장한 뒤에 바꾼 파일은 사라질 수 있어요.",
  restartNothing:
    "이 스레드에는 새로 시작할 작업이 없어요. 대화는 글마다 스레드를 다시 읽고 답해요.",
  restartClosed: "이 작업은 닫혔어요. 새로 맡기려면 저를 멘션해 주세요.",
  restartNotPermitted: "작업을 맡긴 사람만 새로 시작할 수 있어요.",
  // A bot's mention in a thread where bot talk repeated itself or made no
  // progress with no person in it: no turn until a person writes there.
  botTalkWaitsForPerson:
    "사람 없이 봇과 같은 말을 되풀이하거나 진전 없이 주고받고 있어 여기서 기다려요. 사람이 이 스레드에 글을 쓰면 이어 가요",
  stopNotPermitted: "멈출 권한이 없어요. 작업은 계속 중이에요.",
  // A stop made away from the thread; `{name}` only where the company alone
  // reads it.
  outsidePaused:
    "이 작업이 일시 정지됐어요. 웹의 세션에서 다시 시작해야 이어져요.",
  outsidePausedBy:
    "{name}님이 이 작업을 일시 정지했어요. 웹의 세션에서 다시 시작해야 이어져요.",
  outsidePauseFailed:
    "일시 정지하지 못했고, 하던 일이 중간에 끊겼어요. 이 스레드에 이어서 말하면 다시 시작해요.",
  outsidePauseBlocked:
    "일시 정지하지 못했어요. 이 작업을 이어 가려면 웹에서 확인이 필요해요.",
  outsideEnded: "이 작업이 끝났어요.",
  outsideEndedBy: "{name}님이 이 작업을 끝냈어요.",
  outsideInterrupted: "지금 하던 일만 멈췄어요. 이어서 말하면 돼요.",
  outsideInterruptedBy:
    "{name}님이 지금 하던 일만 멈췄어요. 이어서 말하면 돼요.",
  outsideInterruptedNext: "지금 하던 일만 멈췄어요.",
  outsideInterruptedNextBy: "{name}님이 지금 하던 일만 멈췄어요.",
  outsideStopped: "이 작업에서 하던 일을 멈췄어요.",
  outsideSourceDeleted:
    "원래 글이 지워져 이 작업을 멈췄어요. 계속하려면 이 스레드가 아니라 새 글로 다시 부탁해 주세요.",
  // The session refused the stop for good. Input queued before the refused
  // interrupt may already be cancelled, so the line does not promise either way.
  stopFailed:
    "작업을 멈추지 못했어요. 기다리던 글은 취소됐을 수 있어요. 웹의 세션에서 확인해 주세요",
  // Every try of the stop failed in a way that may clear later.
  stopGaveUp:
    "작업을 멈추지 못했어요. 기다리던 글은 취소됐을 수 있어요. 잠시 뒤 다시 말해 주세요",
  // Asking that the thread's conversation be hidden: the card's question,
  // then what its asker alone is told.
  hideAsk:
    "이 대화를 콘솔에서 숨겨 달라고 오너에게 부탁할까요? 오너에게는 이름, 시각, 이유만 보여요. Slack의 글은 남아요.",
  hideAsked: "오너에게 부탁했어요. 숨길 때까지는 지금처럼 이어서 쓸 수 있어요.",
  hideAlreadyAsked:
    "이미 부탁했어요. 숨길 때까지는 지금처럼 이어서 쓸 수 있어요.",
  hideNotYours:
    "숨기기는 이 대화를 시작한 사람만 부탁할 수 있어요. 숨겨야 하면 오너에게 이 스레드의 링크를 보내 주세요.",
  // Names neither the thread nor who started it: the asker may not see it.
  hideNotYoursInCodeChannel:
    "이 대화는 원래 스레드와 함께 숨겨져요. 그래서 원래 스레드를 시작한 사람만 부탁할 수 있어요. 숨겨야 하면 오너에게 이 채널에 있는 글의 링크를 보내 주세요. 오너가 숨길 수 있어요.",
  hideNothing:
    "여기에는 아직 숨길 대화가 없어요. 숨기려는 대화의 스레드 안에서 말해 주세요.",
  hideFailed: "부탁하지 못했어요. 잠시 뒤 다시 말해 주세요.",
  hideWithdrawn:
    "숨기기 부탁을 취소했어요. 대화는 지금처럼 이어서 쓸 수 있어요.",
  hideWithdrawnBefore:
    "이 부탁은 이미 취소했어요. 필요하면 다시 부탁해 주세요.",
  hideDoneBefore:
    "부탁하신 대로 오너가 이미 이 대화를 숨겨서, 부탁을 취소할 수 없어요. 다시 보아야 하면 프라이머리 오너에게 말해 주세요.",
  hideRefusedBefore:
    "오너가 이미 이 대화를 숨기지 않기로 했어요. 대화는 지금처럼 이어서 쓸 수 있어요.",
  hideWithdrawFailed:
    "부탁을 취소하지 못했어요. 잠시 뒤 버튼을 다시 눌러 주세요.",
} as const;

export const SLACK_THREAD_NOTICES = {
  ko,
  ja: {
    sessionStopped:
      "ご依頼どおり作業を止めました。続けるには、もう一度私を呼んでください。",
    sessionStoppedQueued:
      "ご依頼どおり作業を止めました。待っていた{count}件のメッセージも処理していません。続けるには、もう一度私を呼んでください。",
    taskStoppedBeforeStart:
      "ご依頼どおり、作業を始める前に止めて閉じました。もう一度行うには、新しく依頼してください。",
    taskStoppedBeforeStartQueued:
      "ご依頼どおり、作業を始める前に止めて閉じました。待っていた{count}件のメッセージも処理していません。もう一度行うには、新しく依頼してください。",
    taskLate:
      "始めると決めてから24時間が過ぎたため、始めませんでした。まだ必要でしたら、もう一度頼んでください。",
    nothingToStop: "今止める作業はありません。",
    noAgentHere: "今このチャンネルで呼べるエージェントはいません。",
    emojiPostUnread:
      "ゲストや他社の方が書いた投稿なので、エージェントは読みません。依頼の内容を書いてメンションしてください。",
    menuPostByApp:
      "アプリが投稿したメッセージは、エージェントに任せられません。依頼の内容を書いてメンションしてください。",
    turnStopped:
      "ご依頼どおり、実行中の作業だけを止めました。ほかの人のメッセージやほかの用件が届くと、また動くことがあります。続けるには、もう一度私を呼んでください。",
    turnStoppedQueued:
      "ご依頼どおり止めました。お送りいただいたメッセージのうち、待っていた{count}件は処理しません。ほかの人のメッセージやほかの用件が届くと、また動くことがあります。続けるには、もう一度私を呼んでください。",
    sessionStoppedOthersWait:
      "ご依頼どおり実行中の作業を止めました。待っていた別の依頼が残っているため、作業はその依頼で続きます。",
    sessionStoppedQueuedOthersWait:
      "ご依頼どおり止めました。お送りいただいたメッセージのうち、待っていた{count}件は処理しません。待っていた別の依頼が残っているため、作業はその依頼で続きます。",
    nothingToStopOthersWait:
      "今は実行中の作業がないため、止めたものはありません。待っていた別の依頼が残っているため、作業はその依頼で続きます。",
    commandHelp:
      "使えるコマンドです。私をメンションして、コマンドだけを書いてください。\n• `!help` 使えるコマンドを見る（自分にだけ表示されます）\n• `!status` 今何をしているかを見る（自分にだけ表示されます）\n• `!mute` / `!unmute` このスレッドで静かにする / また答える\n• `!restart` これまでの会話を忘れて最初からやり直す（保存済みの作業ファイルはそのままです）\n• 途切れた作業を続ける: ターンが途切れた作業スレッドで、私をメンションだけする\n• 非表示を依頼する: 会話を始めた人が、そのスレッドに `この会話を非表示にして` とだけ書く",
    commandHelpStop:
      "使えるコマンドです。私をメンションして、コマンドだけを書いてください。\n• `!help` 使えるコマンドを見る（自分にだけ表示されます）\n• `!status` 今何をしているかを見る（自分にだけ表示されます）\n• `!mute` / `!unmute` このスレッドで静かにする / また答える\n• `!restart` これまでの会話を忘れて最初からやり直す（保存済みの作業ファイルはそのままです）\n• 途切れた作業を続ける: ターンが途切れた作業スレッドで、私をメンションだけする\n• 非表示を依頼する: 会話を始めた人が、そのスレッドに `この会話を非表示にして` とだけ書く\n• 止める: 作業を依頼した人が、作業スレッドに `止めて`、`やめて`、`stop` のどれかだけを書く",
    commandUnknown:
      "知らないコマンドです。`!help`で使えるコマンドを見られます。",
    statusRunning: "実行中です。このターンは{count}分目です。",
    statusStarting: "まもなく始めます。",
    statusQueued: "待っているメッセージ{count}件。",
    statusRetrying: "もう一度試しています（{count}回目）。",
    statusNeedsInput:
      "承認を待っています（{count}件）。このスレッドのカードかWebで答えてください。",
    statusCutOff:
      "途中のターンが途切れています。私をメンションだけすると、最後の保存地点から続けます。",
    statusHeld:
      "途中のターンが途切れています。返信すると中断したところから続けます。",
    statusWaitsAtSave:
      "作業が途中で途切れました。このスレッドに続けて書き込むと、最後に保存した時点（{time}）から続けます。",
    statusIdle:
      "動いている作業はありません。最後のターンは{time}に終わりました。",
    statusNothing: "動いている作業はありません。",
    statusAnswering: "今、答えを作っています。",
    statusWaitingTurn: "順番を待っています（{count}秒目）。",
    statusMuted: "このスレッドはミュートされています。",
    statusLate: "回答が遅れています。",
    statusNoRead: "この作業の状態は見られません。",
    mentionMuted:
      "ミュートしたため、進み具合のお知らせを止めました。今の状態は !status で確認できます。",
    muteOn:
      "このスレッドには投稿しません。作業が失敗したとき、取り消されたとき、回答が必要なときだけお知らせします。",
    muteOff: "また答えます。",
    muteAlready: "すでに静かにしています。",
    unmuteAlready: "今も答えています。",
    muteNotPermitted: "このスレッドをミュートすることはできません。",
    muteNothing: "このスレッドには、まだ静かにするメッセージがありません。",
    restarted:
      "最初からやり直します。これまでの会話は引き継ぎません。保存済みの作業ファイルはそのままです。次にすることをこのスレッドにもう一度書いてください。",
    restartStoppedTurn: "途中のターンを止めました。",
    restartCancelled: "待っていた{count}件のメッセージは処理していません。",
    restartEnded: "待っていたこと{count}件も終了しました。",
    restartUnsavedKept:
      "保存できていない作業があります。そのファイルは作業フォルダーにそのまま残しています。",
    restartUnsavedLost:
      "保存できていない作業があります。最後に保存した後に変更したファイルは失われる可能性があります。",
    restartNothing:
      "このスレッドには、最初からやり直す作業がありません。会話では、メッセージごとにスレッドを読み直して答えます。",
    restartClosed:
      "この作業は閉じています。新しく依頼するには、私をメンションしてください。",
    restartNotPermitted: "作業を依頼した人だけが最初からやり直せます。",
    botTalkWaitsForPerson:
      "人を挟まずにボットと同じやり取りを繰り返しているか、進展のないやり取りが続いているため、ここで待ちます。人がこのスレッドに書き込むと続けます",
    stopNotPermitted: "停止する権限がありません。作業は続いています。",
    outsidePaused:
      "この作業は一時停止されました。続けるにはWebのセッションで再開してください。",
    outsidePausedBy:
      "{name}さんがこの作業を一時停止しました。続けるにはWebのセッションで再開してください。",
    outsidePauseFailed:
      "一時停止できず、作業が途中で中断されました。このスレッドに続けて書くと、もう一度始めます。",
    outsidePauseBlocked:
      "一時停止できませんでした。続けるには、ウェブでの確認が必要です。",
    outsideEnded: "この作業は終了されました。",
    outsideEndedBy: "{name}さんがこの作業を終了しました。",
    outsideInterrupted:
      "実行中の処理だけを停止しました。続けて話しかけてください。",
    outsideInterruptedBy:
      "{name}さんが実行中の処理だけを停止しました。続けて話しかけてください。",
    outsideInterruptedNext: "実行中の処理だけを停止しました。",
    outsideInterruptedNextBy: "{name}さんが実行中の処理だけを停止しました。",
    outsideStopped: "この作業の実行中の処理を停止しました。",
    outsideSourceDeleted:
      "元のメッセージが削除されたため、この作業を停止しました。続けるには、このスレッドではなく新しいメッセージであらためて依頼してください。",
    stopFailed:
      "作業を止められませんでした。待っていたメッセージは取り消された可能性があります。Webのセッションで確認してください",
    stopGaveUp:
      "作業を止められませんでした。待っていたメッセージは取り消された可能性があります。しばらくしてからもう一度伝えてください",
    hideAsk:
      "この会話をコンソールで非表示にするようオーナーに依頼しますか？オーナーに見えるのは名前、時刻、理由だけです。Slack のメッセージは残ります。",
    hideAsked:
      "オーナーに依頼しました。非表示になるまでは今までどおり続けられます。",
    hideAlreadyAsked:
      "すでに依頼しています。非表示になるまでは今までどおり続けられます。",
    hideNotYours:
      "非表示を依頼できるのは、この会話を始めた人だけです。非表示が必要な場合は、このスレッドのリンクをオーナーに送ってください。",
    hideNotYoursInCodeChannel:
      "この会話は元のスレッドと一緒に非表示になるため、依頼できるのは元のスレッドを始めた人だけです。非表示が必要な場合は、このチャンネルにあるメッセージのリンクをオーナーに送ってください。オーナーが非表示にできます。",
    hideNothing:
      "ここにはまだ非表示にする会話がありません。非表示にしたい会話のスレッドの中で伝えてください。",
    hideFailed:
      "依頼できませんでした。しばらくしてからもう一度伝えてください。",
    hideWithdrawn:
      "非表示の依頼を取り消しました。会話は今までどおり続けられます。",
    hideWithdrawnBefore:
      "この依頼はすでに取り消しています。必要ならもう一度依頼してください。",
    hideDoneBefore:
      "依頼どおり、オーナーがすでにこの会話を非表示にしたため、依頼を取り消せません。再度見る必要がある場合は、プライマリーオーナーに伝えてください。",
    hideRefusedBefore:
      "オーナーはすでに、この会話を非表示にしないことにしました。会話は今までどおり続けられます。",
    hideWithdrawFailed:
      "依頼を取り消せませんでした。しばらくしてからもう一度ボタンを押してください。",
  },
  en: {
    sessionStopped:
      "Stopped the task as you asked. Mention me again to carry on.",
    sessionStoppedQueued:
      "Stopped the task as you asked. {count} waiting messages were not processed either. Mention me again to carry on.",
    taskStoppedBeforeStart:
      "Stopped and closed the task before it started, as you asked. To do it again, ask for it as a new task.",
    taskStoppedBeforeStartQueued:
      "Stopped and closed the task before it started, as you asked. {count} waiting messages were not processed either. To do it again, ask for it as a new task.",
    taskLate:
      "Not started, as more than 24 hours had passed since it was taken on. If you still need it, please ask again.",
    nothingToStop: "There's nothing to stop right now.",
    noAgentHere: "There is no agent to call in this channel right now.",
    emojiPostUnread:
      "A guest or someone from another company wrote this message, so the agent does not read it. Mention the agent and write what you need.",
    menuPostByApp:
      "An app posted this message, so it can't be handed to the agent. Mention the agent and write what you need.",
    turnStopped:
      "Stopped only what was running, as you asked. A message from someone else, or anything else that comes in, can start me again. Mention me again to carry on.",
    turnStoppedQueued:
      "Stopped, as you asked. {count} of your messages that were waiting will not be processed. A message from someone else, or anything else that comes in, can start me again. Mention me again to carry on.",
    sessionStoppedOthersWait:
      "Stopped what was running, as you asked. Other requests are still waiting, so the task goes on with those.",
    sessionStoppedQueuedOthersWait:
      "Stopped, as you asked. {count} of your messages that were waiting will not be processed. Other requests are still waiting, so the task goes on with those.",
    nothingToStopOthersWait:
      "Nothing is running right now, so nothing was stopped. Other requests are still waiting, so the task goes on with those.",
    commandHelp:
      "Here are the commands you can use. Mention me and write only the command.\n• `!help` See the commands you can use (only you see this)\n• `!status` See what I'm doing now (only you see this)\n• `!mute` / `!unmute` Keep quiet in this thread / answer again\n• `!restart` Forget the conversation so far and start over (saved work files stay)\n• Continue cut-off work: in a task's thread whose turn was cut off, mention me with nothing else\n• Ask to hide: the person who started a conversation writes only `hide this conversation` in its thread",
    commandHelpStop:
      "Here are the commands you can use. Mention me and write only the command.\n• `!help` See the commands you can use (only you see this)\n• `!status` See what I'm doing now (only you see this)\n• `!mute` / `!unmute` Keep quiet in this thread / answer again\n• `!restart` Forget the conversation so far and start over (saved work files stay)\n• Continue cut-off work: in a task's thread whose turn was cut off, mention me with nothing else\n• Ask to hide: the person who started a conversation writes only `hide this conversation` in its thread\n• Stop: the person who asked for a task writes only `stop` in its thread",
    commandUnknown:
      "I don't know that command. Write `!help` to see the commands you can use.",
    statusRunning: "Working on it. This turn has run {count} min.",
    statusStarting: "Starting soon.",
    statusQueued: "{count} messages waiting.",
    statusRetrying: "Trying again (run {count}).",
    statusNeedsInput:
      "Waiting for approval ({count}). Answer on the card in this thread or on the web.",
    statusCutOff:
      "The turn I was on was cut off. Mention me with nothing else and I'll go on from the last save point.",
    statusHeld:
      "The turn I was on was cut off. Reply and I'll go on from where I was.",
    statusWaitsAtSave:
      "I was cut off. Reply in this thread and I go on from the last save ({time}).",
    statusIdle: "Nothing is running. The last turn ended at {time}.",
    statusNothing: "Nothing is running.",
    statusAnswering: "Writing an answer now.",
    statusWaitingTurn: "Waiting for my turn ({count}s so far).",
    statusMuted: "This thread is muted.",
    statusLate: "The answer is running late.",
    statusNoRead: "You can't see the status of this task.",
    mentionMuted:
      "Progress updates are off because this thread is muted. Use !status to see where things stand.",
    muteOn:
      "I won't post in this thread. I'll only tell you if the work fails, is cancelled or needs your answer.",
    muteOff: "I'll answer here again.",
    muteAlready: "I'm already quiet here.",
    unmuteAlready: "I'm already answering here.",
    muteNotPermitted: "You can't mute this thread.",
    muteNothing: "There's nothing to keep quiet in this thread yet.",
    restarted:
      "Started over. I won't carry on from the conversation so far. The saved work files stay as they are. Write what to do next in this thread.",
    restartStoppedTurn: "I stopped the turn I was on.",
    restartCancelled: "Waiting messages not processed: {count}.",
    restartEnded: "Waits ended: {count}.",
    restartUnsavedKept:
      "Some work isn't saved. I left its files in the workspace as they are.",
    restartUnsavedLost:
      "Some work isn't saved. Files changed after the last save may be lost.",
    restartNothing:
      "There's no task to start over in this thread. In a conversation I read the thread again for every message.",
    restartClosed: "This task is closed. Mention me to ask for a new one.",
    restartNotPermitted:
      "Only the person who asked for this task can start it over.",
    botTalkWaitsForPerson:
      "A bot and I have been repeating ourselves or talking with no progress and no person in between, so I'll wait here. I'll carry on once a person writes in this thread",
    stopNotPermitted: "You can't stop this work. It's still going.",
    outsidePaused:
      "This task was paused. Resume it in its session on the web to go on.",
    outsidePausedBy:
      "{name} paused this task. Resume it in its session on the web to go on.",
    outsidePauseFailed:
      "I could not pause, and the work was cut off midway. Write in this thread and I will start again.",
    outsidePauseBlocked:
      "I could not pause. This session needs a check on the web before it can go on.",
    outsideEnded: "This task was ended.",
    outsideEndedBy: "{name} ended this task.",
    outsideInterrupted:
      "Only the work in progress was stopped. Write here to go on.",
    outsideInterruptedBy:
      "{name} stopped only the work in progress. Write here to go on.",
    outsideInterruptedNext: "Only the work in progress was stopped.",
    outsideInterruptedNextBy: "{name} stopped only the work in progress.",
    outsideStopped: "The work in progress on this task was stopped.",
    outsideSourceDeleted:
      "The original message was deleted, so this task was stopped. To go on, ask again in a new message, not in this thread.",
    stopFailed:
      "I couldn't stop the task. Waiting messages may have been cancelled. Check its session on the web",
    stopGaveUp:
      "I couldn't stop the task. Waiting messages may have been cancelled. Ask again in a moment",
    hideAsk:
      "Ask an owner to hide this conversation in the console? Owners see only your name, the time and the reason. The Slack messages stay.",
    hideAsked:
      "Your request was sent to the owners. Until one hides it you can go on here as before.",
    hideAlreadyAsked:
      "You already asked. Until an owner hides it you can go on here as before.",
    hideNotYours:
      "Only the person who started this conversation can ask to hide it. If it has to be hidden, send an owner the link to this thread.",
    hideNotYoursInCodeChannel:
      "This conversation is hidden together with the original thread, so only the person who started that thread can ask. If it has to be hidden, send an owner the link to a message in this channel. An owner can hide it.",
    hideNothing:
      "There's no conversation to hide here yet. Ask inside the thread of the conversation you want hidden.",
    hideFailed: "I couldn't send your request. Ask again in a moment.",
    hideWithdrawn:
      "Your request to hide this conversation is cancelled. You can go on here as before.",
    hideWithdrawnBefore:
      "You already cancelled this request. Ask again if you need to.",
    hideDoneBefore:
      "An owner already hid this conversation as you asked, so the request can't be cancelled. If you need it back, tell the primary owner.",
    hideRefusedBefore:
      "An owner already decided not to hide this conversation. You can go on here as before.",
    hideWithdrawFailed:
      "I couldn't cancel your request. Press the button again in a moment.",
  },
} as const satisfies Record<UserLocale, Record<keyof typeof ko, string>>;

import { say } from "./definition.ts";

/**
 * Words that are no line of their own: a button or a heading of one, or a fact
 * put under it. None can be what a post is stored as.
 */
export const LINE_PARTS = {
  // Under a reminder whose work was stopped or paused.
  reminderHeld: say(
    "리마인드가 멈춰 있습니다.",
    "The reminder is paused.",
    "リマインドは停止しています。",
  ),
  // And what it goes on with.
  heldForWords: say(
    "다시 말하면 그 말과 함께 전합니다.",
    "Write again, and it goes along with your message.",
    "次にメッセージを送ると、一緒に伝えます。",
  ),
  heldForMention: say(
    "이 스레드에서 저를 멘션하면 그 말과 함께 전합니다.",
    "Mention me in this thread, and it goes along with your message.",
    "このスレッドで私をメンションすると、そのメッセージと一緒に伝えます。",
  ),
  heldByPause: say(
    "작업이 일시 정지되어 있으니, 웹에서 다시 시작해 주세요.",
    "The task is paused, so resume it on the web.",
    "作業が一時停止しているため、Webで再開してください。",
  ),
  // Where a cut-off turn may have done something outside.
  cutTurnOutside: say(
    "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인합니다.",
    "If you continue, I'll first check for anything I already did outside, such as a push or a comment.",
    "続ける場合は、pushやコメントなど、外部ですでに行ったことがないか先に確認します。",
  ),
  answeredUnsavedOutside: say(
    "다시 할 때 push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인합니다.",
    "When I run it again, I'll first check for anything I already did outside, such as a push or a comment.",
    "やり直す際は、pushやコメントなど、外部ですでに行ったことがないか先に確認します。",
  ),
  answeredOnWeb: say(
    "답은 웹에서 볼 수 있습니다.",
    "You can read the answer on the web.",
    "回答はWebで確認できます。",
  ),
  answeredUnsavedAgain: say(
    "처음부터 다시 하기",
    "Run again",
    "最初からやり直す",
  ),
  ownershipLostContinue: say("이어서 하기", "Continue", "続きから進める"),
  startedFresh: say(
    "앞의 시도는 답하기 전에 끊겨, 이 스레드를 읽고 새로 시작했습니다.",
    "The earlier attempt was cut off before it answered, so I read this thread and started again.",
    "前回は回答する前に途切れたため、このスレッドを読んで新しく始めました。",
  ),
  startedFreshOutsideUnknown: say(
    "바깥에 한 일이 있는지는 확인하지 못했습니다.",
    "I couldn't confirm whether it had already done anything outside.",
    "それまでに外部で何か行ったかどうかは確認できませんでした。",
  ),
  ownAccountNone: say(
    "{servers}: 에이전트 계정으로 했습니다.",
    "{servers}: done on the agent's account.",
    "{servers}: エージェントのアカウントで行いました。",
  ),
  ownAccountPage: say("내 계정", "My account", "「アカウント」"),
  egressDeniedMore: say(
    "{hosts} 외 {count}곳",
    "{hosts} and {count} more",
    "{hosts} ほか{count}件",
  ),
  egressDeniedPage: say("웹에서 열기", "Open on the web", "Webで開く"),
  connectInConsole: say(
    "콘솔에서 연결",
    "Connect in the console",
    "コンソールで接続",
  ),
  approvalCallAbsent: say(
    "{names} 님은 이 채널에 없어서 DM으로 알렸습니다.",
    "{names} isn't in this channel, so I sent a DM.",
    "{names}さんはこのチャンネルに参加していないため、DMで通知しました。",
  ),
  approvalCallAbsentMany: say(
    "{names} 님은 이 채널에 없어서 DM으로 알렸습니다.",
    "{names} aren't in this channel, so I sent a DM.",
    "{names}さんはこのチャンネルに参加していないため、DMで通知しました。",
  ),
  approvalCallInvite: say(
    "답할 수 있는 {names} 님이 이 채널에 없으니 초대해 주세요.",
    "{names} can answer but isn't in this channel, so please invite them.",
    "回答できる{names}さんがこのチャンネルに参加していないため、招待してください。",
  ),
  approvalCallInviteMany: say(
    "답할 수 있는 {names} 님이 이 채널에 없으니 초대해 주세요.",
    "{names} can answer but aren't in this channel, so please invite them.",
    "回答できる{names}さんがこのチャンネルに参加していないため、招待してください。",
  ),
  listenMentionOnly: say(
    "이 채널에서는 부를 때만 답",
    "Only answer when mentioned here",
    "このチャンネルでは呼ばれた時だけ答える",
  ),
  listenUndo: say("되돌리기", "Undo", "元に戻す"),
  proposalStart: say("시작", "Start", "開始"),
  lookAroundPostHeading: say(
    "'{name}' 둘러보기에서 할 만한 일을 {count}개 찾았습니다. 스레드의 제안에서 [시작]을 누르면 작업을 엽니다.",
    "The look-around '{name}' found {count} things worth doing. Press [Start] on a proposal in the thread to open its task.",
    "見回り「{name}」で、取り組めそうなことが{count}件見つかりました。スレッドの提案で［開始］を押すと作業を開きます。",
  ),
  routinePause: say("멈춤", "Pause", "停止"),
  routineResume: say("다시 켜기", "Turn back on", "再開"),
  restartStoppedTurn: say(
    "하던 일을 멈췄습니다.",
    "I stopped what I was on.",
    "途中の作業を止めました。",
  ),
  restartCancelled: say(
    "기다리던 메시지 {count}개는 처리하지 않았습니다.",
    "Waiting messages not processed: {count}.",
    "待っていた{count}件のメッセージは処理していません。",
  ),
  restartEnded: say(
    "기다리던 일 {count}개도 끝냈습니다.",
    "Waits ended: {count}.",
    "待っていたこと{count}件も終了しました。",
  ),
  restartUnsavedKept: say(
    "저장하지 못한 작업이 있고, 그 파일은 작업 폴더에 그대로 남겨 두었습니다.",
    "Some work isn't saved, and I left its files in the workspace as they are.",
    "保存できていない作業があり、そのファイルは作業フォルダーにそのまま残しています。",
  ),
  restartUnsavedLost: say(
    "저장하지 못한 작업이 있어, 마지막 저장 뒤에 바꾼 파일은 사라질 수 있습니다.",
    "Some work isn't saved, so files changed after the last save may be lost.",
    "保存できていない作業があり、最後の保存の後に変更したファイルは失われることがあります。",
  ),
  dockerBlock: say("막기", "Block", "ブロック"),
  addressAskWhy: say(
    "에이전트가 적은 까닭: {why}",
    "The agent's reason: {why}",
    "エージェントが書いた理由: {why}",
  ),
  addressAskSend: say("허용 요청", "Ask to allow", "許可を依頼"),
  workPausedContinue: say("계속하기", "Continue", "続ける"),
  workPausedContinued: say(
    "{who} 님이 계속하기를 눌렀습니다.",
    "{who} pressed Continue.",
    "{who}さんが「続ける」を押しました。",
  ),
} as const;

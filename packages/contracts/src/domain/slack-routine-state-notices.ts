import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  // Werft's lines about a routine, where its runs go (routineNoticeText):
  // a run's first line and its [Pause], and the grey lines after.
  routineLabel: "루틴",
  routinePause: "멈춤",
  routineResume: "다시 켜기",
  routineSkipsContinue:
    "'{name}' 루틴의 회차를 {count}번 이어서 건너뛰었어요. 이대로 이어지면 스스로 멈춰요.",
  routinePausedMissed:
    "'{name}' 루틴을 멈췄어요. 회차가 {count}번 이어서 돌지 못했어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routinePausedIgnored:
    "'{name}' 둘러보기를 멈췄어요. 제안을 낸 회차가 {count}번 이어서 아무도 시작하지 않은 채 기한이 지났어요. [다시 켜기]로 다시 켤 수 있어요.",
  routinePausedRunTokenMax:
    "'{name}' 루틴을 멈췄어요. 앞 회차가 한 회차 최대 토큰을 넘겨 멈춘 채 {count}번 건너뛰었어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routinePausedThreadGone:
    "'{name}' 루틴을 멈췄어요. 만든 스레드를 찾을 수 없어 회차가 {count}번 이어서 돌지 못했어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routinePausedMakerUnseen:
    "'{name}' 루틴을 멈췄어요. 만든 사람이 이 비공개 채널에 있는지 확인할 수 없었어요. 웹 콘솔에서 다시 켤 수 있어요.",
  routineSkippedMakerUnseen:
    "'{name}' 루틴의 회차를 건너뛰었어요. 만든 사람이 이 비공개 채널에 있는지 확인할 수 없었어요. 한 번짜리 실행이라 다시 돌지 않아요.",
  routineRunInterrupted:
    "'{name}' 루틴의 이번 회차가 중간에 끊겼어요. 끊긴 턴에서 [이어서 하기]를 누르거나 작업을 닫아 주세요. 그때까지 다음 회차는 건너뛰어요.",
  routineRunTokenMax:
    "이 회차가 한 회차 최대 토큰({tokens})을 넘겨 멈췄어요. 이어 가려면 이 스레드에 한 줄 남겨 주세요.",
  routineDraftsDeleted:
    "메시지가 삭제되어, 그 메시지로 만든 루틴 초안도 삭제했어요.",
  routineServerDown:
    "서버가 쉬는 동안 '{name}' 루틴의 회차 {count}번이 지나가 건너뛰었어요. 다음 회차는 정해진 시각에 돌아요.",
  // What the presser of [Pause] alone is told.
  routinePaused: "루틴을 멈췄어요. 웹 콘솔에서 다시 켤 수 있어요",
  routineAlreadyPaused: "이 루틴은 이미 멈춰 있어요",
  routineDeleted: "이 루틴은 삭제됐어요",
  routinePauseNoRight: "이 루틴을 멈출 권한이 없어요",
  routinePauseUnavailable:
    "지금은 루틴을 멈추지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // What the presser of a routine draft's [Start] alone is told, besides the
  // proposal's own expired and unavailable lines.
  routineProposalAlreadyStarted: "이 루틴은 이미 켜졌어요",
  routineProposalStartedUnposted:
    "루틴을 켰어요. 이 채널에는 시작과 결과를 올리지 않아요. 콘솔의 회차 기록에서 확인할 수 있어요",
  routineProposalStartedHome:
    "루틴을 켰어요. 할 만한 일을 찾으면 에이전트의 홈 채널에 제안해요. 올리지 못하면 콘솔의 회차 기록에서 확인할 수 있어요",
  routineProposalNoRight:
    "이 채널에서 루틴을 켤 권한이 없어요. 이 에이전트의 담당 팀에 켜 달라고 부탁해 주세요",
  routineProposalSharingUnconfirmed:
    "채널이 다른 조직과 공유됐는지 확인하지 못했어요. 잠시 뒤 다시 해 주세요",
  routinePauseRunOver: "이미 끝난 회차예요",
  // What the presser of [Turn back on] alone is told.
  routineResumed: "루틴을 다시 켰어요",
  routineResumedUnposted:
    "루틴을 다시 켰어요. 루틴의 채널에는 시작과 결과를 올리지 않아요. 콘솔의 회차 기록에서 확인할 수 있어요",
  routineAlreadyOn: "이 루틴은 이미 켜져 있어요",
  routineResumeNoRight: "이 루틴을 다시 켤 권한이 없어요",
  routineResumeUnlinked:
    "Slack 계정을 연결한 사람만 다시 켤 수 있어요. 웹 콘솔에서 Slack 계정을 연결해 주세요",
  routineResumeInactive: "계정이나 그 연결이 비활성이라 다시 켤 수 없어요",
  routineResumeUnavailable:
    "지금은 루틴을 다시 켜지 못했어요. 잠시 뒤 다시 눌러 주세요",
  // The line that takes [Pause]'s place under a run's first line.
  routineRunEnded: "이 회차는 끝났어요",
  routineRunStopped: "이 회차는 멈췄어요",
  routineRunFailed: "이 회차는 실패했어요",
  routineRunSkipped: "이 회차는 건너뛰었어요",
} as const;

export const SLACK_ROUTINE_STATE_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    routineLabel: "ルーティン",
    routinePause: "停止",
    routineResume: "再開",
    routineSkipsContinue:
      "ルーティン「{name}」の実行を{count}回続けてスキップしました。このまま続くと自動で停止します。",
    routinePausedMissed:
      "ルーティン「{name}」を停止しました。{count}回続けて実行できませんでした。Webコンソールで再開できます。",
    routinePausedIgnored:
      "見回り「{name}」を停止しました。提案を出した回が{count}回続けて、誰も開始しないまま期限が過ぎました。[再開]で再開できます。",
    routinePausedRunTokenMax:
      "ルーティン「{name}」を停止しました。前の実行が1回あたりの最大トークンを超えて止まったまま、{count}回スキップしました。Webコンソールで再開できます。",
    routinePausedThreadGone:
      "ルーティン「{name}」を停止しました。作成したスレッドが見つからず、{count}回続けて実行できませんでした。Webコンソールで再開できます。",
    routinePausedMakerUnseen:
      "ルーティン「{name}」を停止しました。作成者がこの非公開チャンネルに参加していることを確認できませんでした。Webコンソールで再開できます。",
    routineSkippedMakerUnseen:
      "ルーティン「{name}」の実行をスキップしました。作成者がこの非公開チャンネルに参加していることを確認できませんでした。1回だけの実行なので、もう実行されません。",
    routineRunInterrupted:
      "ルーティン「{name}」の今回の実行が途中で途切れました。途切れたターンで［続きから進める］を押すか、作業を閉じてください。それまで次の実行はスキップします。",
    routineRunTokenMax:
      "この実行は1回あたりの最大トークン（{tokens}）を超えたため止まりました。続けるには、このスレッドに一言書いてください。",
    routineDraftsDeleted:
      "メッセージが削除されたため、そのメッセージから作ったルーティンの下書きも削除しました。",
    routineServerDown:
      "サーバーが止まっていた間に、ルーティン「{name}」の実行{count}回が過ぎたためスキップしました。次の実行は予定の時刻に行います。",
    routinePaused: "ルーティンを停止しました。Webコンソールで再開できます",
    routineAlreadyPaused: "このルーティンはすでに停止しています",
    routineDeleted: "このルーティンは削除されています",
    routinePauseNoRight: "このルーティンを停止する権限がありません",
    routinePauseUnavailable:
      "今はルーティンを停止できませんでした。しばらくしてからもう一度押してください",
    routineProposalAlreadyStarted: "このルーティンはすでに開始されています",
    routineProposalStartedUnposted:
      "ルーティンを開始しました。このチャンネルには開始も結果も投稿しません。コンソールの実行記録で確認できます",
    routineProposalStartedHome:
      "ルーティンを開始しました。やる価値のある作業を見つけると、エージェントのホームチャンネルに提案します。投稿できなかったときはコンソールの実行記録で確認できます",
    routineProposalNoRight:
      "このチャンネルでルーティンを開始する権限がありません。このエージェントの担当チームに開始を依頼してください",
    routineProposalSharingUnconfirmed:
      "チャンネルが他の組織と共有されているか確認できませんでした。しばらくしてからもう一度お試しください",
    routinePauseRunOver: "この回はすでに終了しています",
    routineResumed: "ルーティンを再開しました",
    routineResumedUnposted:
      "ルーティンを再開しました。ルーティンのチャンネルには開始も結果も投稿しません。コンソールの実行記録で確認できます",
    routineAlreadyOn: "このルーティンはすでに動いています",
    routineResumeNoRight: "このルーティンを再開する権限がありません",
    routineResumeUnlinked:
      "Slackアカウントを連携した人だけが再開できます。WebコンソールでSlackアカウントを連携してください",
    routineResumeInactive: "アカウントまたはその連携が無効なため再開できません",
    routineResumeUnavailable:
      "今はルーティンを再開できませんでした。しばらくしてからもう一度押してください",
    routineRunEnded: "この回は終了しました",
    routineRunStopped: "この回は停止しました",
    routineRunFailed: "この回は失敗しました",
    routineRunSkipped: "この回はスキップしました",
  },
  en: {
    routineLabel: "Routine",
    routinePause: "Pause",
    routineResume: "Turn back on",
    routineSkipsContinue:
      "The routine '{name}' skipped {count} runs in a row. If this goes on, it pauses itself.",
    routinePausedMissed:
      "The routine '{name}' is paused. {count} runs in a row didn't go through. You can turn it back on in the web console.",
    routinePausedIgnored:
      "The look-around '{name}' is paused. {count} runs in a row that proposed work ran past their time with no one starting any. You can turn it back on with [Turn back on].",
    routinePausedRunTokenMax:
      "The routine '{name}' is paused. Its last run stopped past its per-run token maximum and {count} runs were skipped after it. You can turn it back on in the web console.",
    routinePausedThreadGone:
      "The routine '{name}' is paused. The thread it was made in could not be found, so {count} runs in a row didn't go through. You can turn it back on in the web console.",
    routinePausedMakerUnseen:
      "The routine '{name}' is paused. Whoever made it could not be confirmed as a member of this private channel. You can turn it back on in the web console.",
    routineSkippedMakerUnseen:
      "The routine '{name}' was skipped. Whoever made it could not be confirmed as a member of this private channel. It was a one-time run, so it will not run again.",
    routineRunInterrupted:
      "This run of the routine '{name}' was cut off. Press [Continue] on the cut-off turn or close the task. Until then, the next runs are skipped.",
    routineRunTokenMax:
      "This run stopped past its per-run token maximum ({tokens}). To carry on, write a line in this thread.",
    routineDraftsDeleted:
      "A message was deleted, so the routine drafts made from it were deleted too.",
    routineServerDown:
      "{count} runs of the routine '{name}' passed while the server was down, so they were skipped. The next run goes at its scheduled time.",
    routinePaused:
      "The routine is paused. You can turn it back on in the web console",
    routineAlreadyPaused: "This routine is already paused",
    routineDeleted: "This routine was deleted",
    routinePauseNoRight: "You don't have permission to pause this routine",
    routinePauseUnavailable:
      "The routine couldn't be paused right now. Press again in a moment",
    routineProposalAlreadyStarted: "This routine is already on",
    routineProposalStartedUnposted:
      "The routine is on. Its starts and results are not posted in this channel. See its runs in the console",
    routineProposalStartedHome:
      "The routine is on. When it finds work worth doing, it proposes it in the agent's home channel. If it can't be posted there, see its runs in the console",
    routineProposalNoRight:
      "You don't have permission to turn on a routine in this channel. Ask the agent's managing team to turn it on",
    routineProposalSharingUnconfirmed:
      "Couldn't check whether another organization shares this channel. Try again in a moment",
    routinePauseRunOver: "This run is already over",
    routineResumed: "The routine is back on",
    routineResumedUnposted:
      "The routine is back on. Its starts and results are not posted in its channel. See its runs in the console",
    routineAlreadyOn: "This routine is already on",
    routineResumeNoRight:
      "You don't have permission to turn this routine back on",
    routineResumeUnlinked:
      "Only someone who linked their Slack account can turn it back on. Link yours in the web console",
    routineResumeInactive:
      "Your account or its link is inactive, so you can't turn it back on",
    routineResumeUnavailable:
      "The routine couldn't be turned back on right now. Press again in a moment",
    routineRunEnded: "This run finished",
    routineRunStopped: "This run was stopped",
    routineRunFailed: "This run failed",
    routineRunSkipped: "This run was skipped",
  },
};

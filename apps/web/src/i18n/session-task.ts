/** Where a session's workspace is, and what ends or hides it, on its detail. */
export const sessionTaskKo = {
  "session.workspace": "작업 공간",
  "session.workspace.on": "켜져 있습니다.",
  "session.workspace.saved": "저장되어 있습니다. 다시 말하면 이어집니다.",
  "session.workspace.savedStopped":
    "저장되어 있습니다. 다시 시작하면 이어집니다.",
  "session.workspace.kept": "저장되어 있습니다.",
  "session.workspace.unopened": "저장되어 있지만 열지 못했습니다.",
  "session.workspace.gone": "삭제했습니다. 대화와 결과물은 남아 있습니다.",
  "session.task.title": "종료 조건",
  "session.task.closedTitle": "종료된 이유",
  "session.task.soon": "곧 바뀌는 것",
  "session.task.soon.deleted":
    "이 세션을 오래 쓰지 않아 {at} 이후에 숨깁니다. 그 뒤 7일 안에 오너가 다시 보이게 하지 않으면 대화 기록까지 삭제됩니다.",
  "session.task.soon.keep.message":
    "그 전에 이 세션에 메시지를 보내면 숨기지 않고, 쓰지 않은 기간을 처음부터 다시 셉니다.",
  "session.task.soon.keep.thread":
    "그 전에 이 세션의 Slack 스레드에 글을 쓰면 숨기지 않고, 쓰지 않은 기간을 처음부터 다시 셉니다.",
  "session.task.soon.keep.none":
    "종료된 세션에는 메시지를 보낼 수 없으니, 필요한 내용은 그 전에 따로 남겨 두세요.",
  "session.task.rule.events":
    "이 세션의 PR을 병합하면 종료됩니다. 병합하지 않고 모두 닫아도 종료됩니다.",
  "session.task.closed.completed": "작업을 마쳤습니다.",
  "session.task.closed.cancelled": "작업을 취소했습니다.",
  "session.task.closed.failed": "작업을 끝내지 못하고 종료됐습니다.",
  "session.task.closed.abandoned": "오랫동안 아무도 정하지 않아 종료됐습니다.",
  "session.task.closed.unknown": "종료됐습니다.",
  "session.task.closedBy.requester": "사람이 종료했습니다.",
  "session.task.closedBy.pullRequestMerged": "PR이 병합되어 종료됐습니다.",
  "session.task.closedBy.pullRequestClosed":
    "PR이 병합되지 않고 닫혀 종료됐습니다.",
  "session.task.closedBy.idle_rule": "저절로 종료됐습니다.",
  "session.task.closedBy.operator": "운영자가 종료했습니다.",
};

export const sessionTaskJa: Record<keyof typeof sessionTaskKo, string> = {
  "session.workspace": "作業スペース",
  "session.workspace.on": "起動しています。",
  "session.workspace.saved":
    "保存済みです。もう一度話しかけると続きから始まります。",
  "session.workspace.savedStopped":
    "保存済みです。再開すると続きから始まります。",
  "session.workspace.kept": "保存済みです。",
  "session.workspace.unopened": "保存済みですが、開けませんでした。",
  "session.workspace.gone": "削除しました。会話と成果物は残っています。",
  "session.task.title": "終了条件",
  "session.task.closedTitle": "終了した理由",
  "session.task.soon": "まもなく変わること",
  "session.task.soon.deleted":
    "このセッションは長く使われていないため、{at} を過ぎると非表示になります。その後 7 日以内にオーナーが再表示しないと、会話の記録まで削除されます。",
  "session.task.soon.keep.message":
    "それまでにこのセッションにメッセージを送ると非表示にならず、使われていない期間を最初から数え直します。",
  "session.task.soon.keep.thread":
    "それまでにこのセッションの Slack スレッドに書き込むと非表示にならず、使われていない期間を最初から数え直します。",
  "session.task.soon.keep.none":
    "終了したセッションにはメッセージを送れないため、必要な内容はそれまでに別に残してください。",
  "session.task.rule.events":
    "このセッションの PR をマージすると終了します。マージせずにすべて閉じても終了します。",
  "session.task.closed.completed": "作業を終えました。",
  "session.task.closed.cancelled": "作業を取り消しました。",
  "session.task.closed.failed": "作業を終えられないまま終了しました。",
  "session.task.closed.abandoned": "長い間だれも決めなかったため終了しました。",
  "session.task.closed.unknown": "終了しました。",
  "session.task.closedBy.requester": "人が終了しました。",
  "session.task.closedBy.pullRequestMerged":
    "PR がマージされたため終了しました。",
  "session.task.closedBy.pullRequestClosed":
    "PR がマージされずに閉じられたため終了しました。",
  "session.task.closedBy.idle_rule": "自動で終了しました。",
  "session.task.closedBy.operator": "運用者が終了しました。",
};

export const sessionTaskEn: Record<keyof typeof sessionTaskKo, string> = {
  "session.workspace": "Workspace files",
  "session.workspace.on": "On.",
  "session.workspace.saved": "Saved. Write again to go on.",
  "session.workspace.savedStopped": "Saved. Resume to go on.",
  "session.workspace.kept": "Saved.",
  "session.workspace.unopened": "Saved, but could not be opened.",
  "session.workspace.gone": "Deleted. The conversation and its outputs stay.",
  "session.task.title": "End conditions",
  "session.task.closedTitle": "Why it ended",
  "session.task.soon": "Changing soon",
  "session.task.soon.deleted":
    "This session has gone unused for a long time, so it is hidden after {at}. Unless an owner shows it again within 7 days of that, it and its conversation are deleted.",
  "session.task.soon.keep.message":
    "Send it a message before then to keep it. Its unused time is then counted from the start.",
  "session.task.soon.keep.thread":
    "Write in its Slack thread before then to keep it. Its unused time is then counted from the start.",
  "session.task.soon.keep.none":
    "A session that has ended takes no messages, so save what you need from it before then.",
  "session.task.rule.events":
    "This session ends when its PR is merged, or when all its PRs are closed unmerged.",
  "session.task.closed.completed": "The work is done.",
  "session.task.closed.cancelled": "The work was cancelled.",
  "session.task.closed.failed": "It ended with its work unfinished.",
  "session.task.closed.abandoned":
    "It ended because nobody decided for a long time.",
  "session.task.closed.unknown": "It has ended.",
  "session.task.closedBy.requester": "Ended by a person.",
  "session.task.closedBy.pullRequestMerged":
    "Ended when its pull request merged.",
  "session.task.closedBy.pullRequestClosed":
    "Ended when its pull request closed unmerged.",
  "session.task.closedBy.idle_rule": "Ended on its own.",
  "session.task.closedBy.operator": "Ended by an operator.",
};

/** The task's closing rules and closed reason on the session detail. */
export const sessionTaskKo = {
  "session.task.title": "닫는 조건",
  "session.task.closedTitle": "닫힌 이유",
  "session.task.estimate": "마지막 활동 기준으로 {at}쯤 닫힙니다.",
  "session.task.rule.idle": "활동 없이 {days}일이 지나면 닫힙니다.",
  "session.task.rule.quiet":
    "상한에 닿아서, 활동 없이 {days}일이 지나면 닫힙니다.",
  "session.task.limits": "상한 {turns}턴·{hours}시간 · 지금 {used}턴·{worked}",
  "session.task.rule.events":
    "작업이 된 뒤에 PR이 병합되면, 또는 병합되지 않고 닫혀 열린 PR이 없으면 함께 닫힙니다.",
  "session.task.closed.completed": "작업을 마쳤습니다.",
  "session.task.closed.cancelled": "작업을 취소했습니다.",
  "session.task.closed.failed": "작업이 실패로 닫혔습니다.",
  "session.task.closed.abandoned": "오랫동안 활동이 없어 작업을 닫았습니다.",
  "session.task.closed.unknown": "작업이 닫혔습니다.",
  "session.task.closedBy.requester": "사람이 직접 닫았습니다.",
  "session.task.closedBy.pullRequestMerged": "PR이 병합되어 닫혔습니다.",
  "session.task.closedBy.pullRequestClosed":
    "PR이 병합되지 않고 닫혀서 닫혔습니다.",
  "session.task.closedBy.idle_rule": "닫는 조건에 따라 저절로 닫혔습니다.",
  "session.task.closedBy.operator": "운영자가 닫았습니다.",
};

export const sessionTaskJa: Record<keyof typeof sessionTaskKo, string> = {
  "session.task.title": "終了条件",
  "session.task.closedTitle": "閉じた理由",
  "session.task.estimate": "最後の活動から数えて {at} 頃に閉じます。",
  "session.task.rule.idle": "動きがないまま {days} 日たつと閉じます。",
  "session.task.rule.quiet":
    "上限に達したため、動きがないまま {days} 日たつと閉じます。",
  "session.task.limits":
    "上限 {turns} ターン・{hours} 時間 ・ 現在 {used} ターン・{worked}",
  "session.task.rule.events":
    "作業になったあとに PR がマージされるか、マージされずに閉じられて開いている PR がなくなると、あわせて閉じます。",
  "session.task.closed.completed": "作業を終えました。",
  "session.task.closed.cancelled": "作業を取り消しました。",
  "session.task.closed.failed": "作業は失敗として閉じました。",
  "session.task.closed.abandoned": "長い間動きがないため作業を閉じました。",
  "session.task.closed.unknown": "作業は閉じています。",
  "session.task.closedBy.requester": "人が閉じました。",
  "session.task.closedBy.pullRequestMerged":
    "PR がマージされたため閉じました。",
  "session.task.closedBy.pullRequestClosed":
    "PR がマージされずに閉じられたため閉じました。",
  "session.task.closedBy.idle_rule": "終了条件により自動で閉じました。",
  "session.task.closedBy.operator": "運用者が閉じました。",
};

export const sessionTaskEn: Record<keyof typeof sessionTaskKo, string> = {
  "session.task.title": "Closing rules",
  "session.task.closedTitle": "Why it closed",
  "session.task.estimate":
    "Closes around {at}, counted from its last activity.",
  "session.task.rule.idle": "Closes after {days} days without activity.",
  "session.task.rule.quiet":
    "It reached its limits, so it closes after {days} days without activity.",
  "session.task.limits":
    "Limits {turns} turns · {hours} h — now {used} turns · {worked}",
  "session.task.rule.events":
    "Closes when a pull request merges after this became a task, or closes unmerged after that with none left open.",
  "session.task.closed.completed": "This task is done.",
  "session.task.closed.cancelled": "This task was cancelled.",
  "session.task.closed.failed": "This task closed as failed.",
  "session.task.closed.abandoned":
    "This task was closed after a long time without activity.",
  "session.task.closed.unknown": "This task is closed.",
  "session.task.closedBy.requester": "Closed by a person.",
  "session.task.closedBy.pullRequestMerged":
    "Closed when its pull request merged.",
  "session.task.closedBy.pullRequestClosed":
    "Closed when its pull request closed unmerged.",
  "session.task.closedBy.idle_rule": "Closed on its own by its closing rules.",
  "session.task.closedBy.operator": "Closed by an operator.",
};

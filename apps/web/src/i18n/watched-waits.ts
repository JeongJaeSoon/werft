export const watchedWaitsKo = {
  "waits.title": "{pr} · {what}",
  "waits.title.opening": "PR을 여는 중 · {what}",
  "waits.title.notOpened": "열리지 않은 PR · {what}",
  "waits.on.pr_checks": "CI가 끝나면",
  "waits.on.pr_review": "리뷰가 달리면",
  "waits.on.pr_merged": "병합되면",
  "waits.on.slack_reply": "스레드에 답글이 오면",
  "waits.on.time": "한 번 다시 보기",
  "waits.event.time": "다시 볼 때가 됨",
  "waits.wentOn.time": "다시 볼 때가 되어 이어서 함",
  "waits.detail.due": "다시 볼 때",
  "waits.off.bodyTime":
    "에이전트가 그때 다시 보지 않습니다. 세션이나 스레드에서 다시 부탁하면 새로 걸 수 있습니다.",
  "waits.next.time.waiting":
    "{due}에 에이전트가 이 세션에서 한 번 다시 보고 알립니다.",
  "waits.next.time.waking":
    "다시 볼 때가 되어 에이전트가 보고 있습니다. 더 볼 것이 없으면 여기서 끝납니다.",
  "waits.next.time.connection":
    "다시 볼 때가 됐지만 모델 연결에 문제가 있어 보지 못하고 있습니다. {date}까지 연결이 다시 되면 저절로 봅니다. 워크스페이스 오너에게 알려 주세요.",
  "waits.next.time.work_stopped":
    "세션이 사람의 답을 기다리거나 멈춰 있습니다. 답하거나 다시 말하면 이어서 봅니다. {due} 전에 말하면 그때 보고, 그 뒤에 말하면 그 말과 함께 봅니다. 말하기 전에 세션이 닫히면 여기서 끝납니다.",
  "waits.next.time.done": "그때 다시 봤고, 더 볼 것이 없습니다.",
  "waits.next.time.needs_person":
    "다시 볼 때가 됐고, 요청한 사람에게 알렸습니다. 이 세션에는 게스트이거나 확인되지 않은 사람이 참여해 에이전트가 스스로 이어 가지 않습니다. 멤버가 글을 쓰면 이어서 합니다.",
  "waits.next.time.expired":
    "{due}에 다시 보기로 했지만 하루가 지나도록 보지 못해 끝냈고, 요청한 사람에게 알렸습니다. 지금 보게 하려면 세션이나 스레드에서 에이전트에게 말하세요.",
  "waits.unknown": "알 수 없음",
  "waits.until": "{date}까지",
  "waits.state.waiting": "기다리는 중",
  "waits.state.waking": "이어서 하는 중",
  "waits.state.held": "멈춤",
  "waits.state.ended": "끝남",
  "waits.ended": "끝난 것",
  "waits.held.same_failure": "같은 실패 세 번",
  "waits.held.budget": "이번 달 예산이 모자람",
  "waits.held.session_limit": "세션 한도에 닿음",
  "waits.held.work_stopped": "세션이 멈춰 있음",
  "waits.held.emergency_stopped": "긴급 정지로 멈춤",
  "waits.stuck.connection": "모델 연결 문제",
  "waits.end.done": "할 일을 마침",
  "waits.end.expired": "기한이 지남",
  "waits.end.cancelled_by_person": "사람이 끔",
  "waits.end.cancelled_by_agent": "에이전트가 거둠",
  "waits.end.push_cancelled": "PR을 올리지 못함",
  "waits.end.place_gone": "세션이 닫힘",
  "waits.end.place_gone.thread": "스레드에서 이어 갈 수 없음",
  "waits.end.channel_shared": "채널을 다른 조직과 함께 쓰게 됨",
  "waits.end.repository_gone": "저장소를 읽을 수 없음",
  "waits.end.asker_gone": "요청한 사람의 권한이 없어짐",
  "waits.end.needs_person": "멤버가 글을 쓰면 이어 감",
  "waits.end.restarted": "세션을 새로 시작함",
  "waits.next.restarted":
    "세션을 새로 시작해 끝났습니다. 그 세션의 '여기서 새로 시작함' 줄에서 다시 걸 수 있습니다.",
  "waits.cause.budget": "월 예산이 모자라 이어 가지 못함",
  "waits.cause.session_limit": "세션 한도에 닿아 이어 가지 못함",
  "waits.cause.unknown_price": "모델 단가를 몰라 이어 가지 못함",
  "waits.cause.limits": "예산이나 한도에 닿아 이어 가지 못함",
  "waits.cause.mixed": "이어 가지 못함",
  "waits.next.needs_person":
    "기다리던 일이 끝났고, 요청한 사람에게 알렸습니다. 이 세션에는 게스트이거나 확인되지 않은 사람이 참여해 에이전트가 스스로 이어 가지 않습니다. 멤버가 글을 쓰면 이어서 합니다.",
  "waits.next.refused.budget":
    "이번 달 에이전트 예산이 모자라 이어 가지 못해 멈췄습니다. 월 예산을 올린 뒤 스레드에서 에이전트를 다시 부르면 이어서 합니다.",
  "waits.next.refused.session_limit":
    "세션 한도에 닿아 이어 가지 못해 멈췄습니다. 세션 한도를 올린 뒤 스레드에서 에이전트를 다시 부르면 이어서 합니다.",
  "waits.next.refused.unknown_price":
    "모델의 단가를 알 수 없어 이어 가지 못해 멈췄습니다. 워크스페이스 오너에게 알려 주세요. 고친 뒤 스레드에서 에이전트를 다시 부르면 이어서 합니다.",
  "waits.next.refused.limits":
    "예산이나 한도에 닿아 이어 가지 못해 멈췄습니다. 예산이나 한도를 올린 뒤 스레드에서 에이전트를 다시 부르면 이어서 합니다.",
  "waits.next.refused.mixed":
    "이어 가지 못해 멈췄습니다. 예산이나 한도에 닿은 때도 있고, 다른 까닭으로 실패한 때도 있습니다. 예산이나 한도를 확인한 뒤 스레드에서 에이전트를 다시 부르면 이어서 합니다.",
  "waits.detail.pullRequest": "기다리는 PR",
  "waits.detail.commit": "기다리는 commit",
  "waits.detail.note": "후속 작업",
  "waits.detail.setAt": "등록 시각",
  "waits.detail.until": "종료일",
  "waits.detail.asker": "요청자",
  "waits.detail.thread": "스레드",
  "waits.events.title": "받은 이벤트",
  "waits.events.none": "아직 들어온 것이 없습니다.",
  "waits.event.checksFailed": "CI 끝남: 실패 {count} ({names})",
  "waits.event.checksPassed": "CI 끝남: 모두 통과",
  "waits.event.review.APPROVED": "리뷰가 달림: 승인 ({author})",
  "waits.event.review.CHANGES_REQUESTED": "리뷰가 달림: 수정 요청 ({author})",
  "waits.event.review.COMMENTED": "리뷰가 달림: 의견 ({author})",
  "waits.event.review.other": "리뷰가 달림 ({author})",
  "waits.event.reply": "답글이 옴",
  "waits.event.merged": "병합됨",
  "waits.event.closed": "병합되지 않고 닫힘",
  "waits.event.pushFailed": "PR을 올리지 못함 ({code})",
  "waits.event.pushUnknown": "push가 됐는지 알 수 없음",
  "waits.result.received": "보류",
  "waits.result.delivered": "이어서 일함",
  "waits.result.dropped": "넘기지 않음",
  "waits.result.failed": "실패",
  "waits.failed.unknown": "까닭을 알 수 없음",
  "waits.drop.not_repository_writer": "쓰기 권한이 없는 사람",
  "waits.drop.not_a_person": "사람이 쓴 것이 아님",
  "waits.drop.not_a_member": "멤버가 쓴 것이 아님",
  "waits.drop.already_a_turn": "이미 다른 턴이 맡음",
  "waits.drop.target_ended": "기다리기가 먼저 끝남",
  "waits.drop.expired": "기한이 지남",
  "waits.drop.superseded": "그 뒤에 새로 바뀜",
  "waits.drop.asker_gone": "요청한 사람의 권한이 없어짐",
  "waits.drop.needs_person": "멤버의 글을 기다림",
  "waits.openConversation": "대화 보기",
  "waits.next.waiting":
    "{date}까지 소식이 없으면 그만 기다리고 요청한 사람에게 알립니다.",
  "waits.next.connection":
    "소식은 왔지만 모델 연결에 문제가 있어 이어 가지 못하고 있습니다. {date}까지 연결이 다시 되면 저절로 이어서 합니다. 워크스페이스 오너에게 알려 주세요.",
  "waits.next.waking":
    "들어온 소식으로 에이전트가 이어서 일하고 있습니다. 더 기다릴 것이 없으면 여기서 끝납니다.",
  "waits.next.same_failure":
    "같은 실패가 세 번 이어져 멈췄습니다. 스레드에서 에이전트에게 이어서 해 달라고 하면 다시 시작합니다.",
  "waits.next.budget":
    "이번 달 에이전트 예산이 모자라 이어 가지 못하고 있습니다. {date}까지 예산이 다시 열리면 저절로 이어서 합니다. 워크스페이스 오너에게 월 예산을 올려 달라고 해 주세요.",
  "waits.next.session_limit":
    "세션 한도에 닿아 이어 가지 못하고 있습니다. {date}까지 세션 한도가 오르면 저절로 이어서 합니다. 워크스페이스 오너에게 세션 한도를 올려 달라고 해 주세요.",
  "waits.next.work_stopped":
    "세션이 사람의 답을 기다리거나 멈춰 있어 이어 가지 못했습니다. {date}까지 세션이 다시 움직이면 저절로 이어서 합니다.",
  "waits.next.emergency_stopped":
    "긴급 정지로 멈췄습니다. 정지를 풀어도 저절로 이어지지 않습니다. 풀린 뒤 {date}까지 스레드에서 에이전트에게 다시 말하거나 세션을 재개하면 이어서 합니다.",
  "waits.next.expiredStopped":
    "긴급 정지로 멈춘 채 {date} 기한이 지나 끝냈습니다. 이어 가려면 스레드나 세션에서 에이전트에게 다시 말하세요.",
  "waits.next.expired":
    "{date}까지 기다렸지만 이어서 일할 소식이 없어 끝냈고, 요청한 사람에게 알렸습니다. 더 기다리게 하려면 스레드에서 에이전트에게 말하세요.",
  "waits.next.expiredReview":
    "{date}까지 기다렸지만 이어서 일할 리뷰가 없어 끝냈고, 요청한 사람에게 알렸습니다. 더 기다리게 하려면 스레드에서 에이전트에게 말하세요.",
  "waits.next.expiredReply":
    "{date}까지 기다렸지만 이어서 일할 답글이 없어 끝냈고, 요청한 사람에게 알렸습니다. 더 기다리게 하려면 스레드에서 에이전트에게 말하세요.",
  "waits.next.notOpened":
    "{date}까지 PR이 열리지 않아 그만 기다렸고, 요청한 사람에게 알렸습니다. 더 기다리게 하려면 스레드에서 에이전트에게 말하세요.",
  "waits.next.push_cancelled":
    "PR을 올리던 턴이 끝까지 돌지 못해 PR이 열리지 않았습니다. 이어 가려면 스레드에서 에이전트에게 말하세요.",
  "waits.next.done": "들어온 소식으로 이어서 일했고, 더 기다릴 것이 없습니다.",
  "waits.next.checksStopped":
    "CI가 통과하면 하기로 한 일(병합 등)은 더 기다리지 않습니다. 고친 뒤 다시 말해 주세요.",
  "waits.next.place_gone": "이어서 일할 세션이 닫혀 끝냈습니다.",
  "waits.next.place_gone.thread":
    "부탁한 글이 삭제됐거나 에이전트가 채널에서 빠져 끝냈습니다.",
  "waits.next.channel_shared":
    "채널을 다른 조직과 함께 쓰게 되어 끝냈고, 요청한 사람에게 알렸습니다. 우리 조직만 쓰는 채널에서 다시 부탁하면 새로 걸 수 있습니다.",
  "waits.next.repository_gone":
    "에이전트가 이 저장소를 더는 읽을 수 없어 끝냈고, 요청한 사람에게 알렸습니다. 에이전트의 저장소 설정을 확인한 뒤 스레드에서 다시 부탁하면 새로 걸 수 있습니다.",
  "waits.next.asker_gone":
    "요청한 사람이 이 에이전트나 세션을 더 쓸 수 없어 끝냈습니다. 쓸 수 있는 사람이 스레드에서 다시 부탁하면 새로 걸 수 있습니다.",
  "waits.off": "끄기",
  "waits.off.title": "이 일을 더 지켜보지 않을까요?",
  "waits.off.body":
    "에이전트가 이 일을 더 기다리지 않습니다. 스레드에서 다시 부탁하면 새로 걸 수 있습니다.",
  "waits.off.bodyReply":
    "에이전트가 이 스레드의 답글을 더 기다리지 않습니다. 스레드에서 다시 부탁하면 새로 걸 수 있습니다.",
  "waits.off.done": "기다리기를 껐습니다.",
  "waits.off.doneAtWork": "기다리기를 껐습니다. 지금 하던 일은 끝까지 합니다.",
  "waits.off.alreadyEnded": "이미 끝난 기다리기입니다.",
  "waits.wentOn.newPr": "새 PR",
  "waits.wentOn.checks": "{pr}의 CI가 끝나 이어서 함",
  "waits.wentOn.review": "{pr}에 리뷰가 달려 이어서 함",
  "waits.wentOn.merged": "{pr} 병합이 끝나 이어서 함",
  "waits.wentOn.closed": "{pr}: 병합되지 않고 닫혀 이어서 함",
  "waits.wentOn.pushFailed": "{pr}: 올리지 못해 이어서 함",
  "waits.wentOn.pushUnknown": "{pr}: push가 됐는지 알 수 없어 이어서 함",
  "waits.wentOn.news": "{pr}에 소식이 와 이어서 함",
  "waits.on.follows": "이 PR 담당",
  "waits.event.comment": "댓글이 달림 ({author})",
  "waits.result.next": "다음 턴에서 함께 봄",
  "waits.drop.nothing_to_do": "고칠 것이 없음",
  "waits.drop.not_own_commit": "다른 사람이 올린 commit",
  "waits.drop.fix_limit": "세 번 고쳐도 실패해 멈춤",
  "waits.drop.commit_limit": "같은 commit의 실패를 이미 두 번 봄",
  "waits.next.follows":
    "의견이 있는 리뷰가 달리거나 이 세션이 올린 commit의 CI가 실패하면 저절로 이어서 고칩니다. {date}까지 소식이 없으면 저절로 이어 가는 것이 끝납니다.",
  "waits.next.expiredFollows":
    "{date}까지 이어서 일할 소식이 없어 저절로 이어 가는 것을 끝냈습니다. 다시 이어 가게 하려면 세션에서 에이전트에게 말하세요.",
  "waits.end.place_gone.pull": "이 세션이 더 맡지 않음",
  "waits.next.place_gone.pull":
    "세션이 닫혔거나 다른 세션이 이 PR을 넘겨받아 끝냈습니다.",
  "waits.off.replies": "자동 응답 끄기",
  "waits.off.repliesOf": "{pr} 자동 응답 끄기",
  "waits.off.titleReplies": "이 PR의 자동 응답을 끌까요?",
  "waits.off.bodyReplies":
    "리뷰가 달리거나 CI가 실패해도 이 세션이 스스로 이어서 일하지 않습니다. 세션은 멈추지 않고, 세션에서 부탁하면 그때 봅니다. PR이 열려 있는 동안 세션에서 다시 켤 수 있습니다.",
  "waits.off.doneReplies": "자동 응답을 껐습니다.",
  "waits.off.doneRepliesAtWork":
    "자동 응답을 껐습니다. 지금 하던 일은 끝까지 합니다.",
  "waits.turnOn.replies": "자동 응답 켜기",
  "waits.turnOn.repliesOf": "{pr} 자동 응답 켜기",
  "waits.turnOn.done":
    "자동 응답을 켰습니다. 지금부터 오는 리뷰와 CI 실패에 이어서 일합니다.",
  "waits.turnOn.notOff": "이미 켜져 있거나, 지금은 켤 수 없는 PR입니다.",
  "waits.turnOn.notNow":
    "지금은 이 PR의 자동 응답을 켤 수 없습니다. 할 일이 있으면 세션에 적어 주세요.",
  "waits.events.earlier": "이전 소식 {count}개 더 보기",
} as const;

export const watchedWaitsEn: Record<keyof typeof watchedWaitsKo, string> = {
  "waits.title": "{pr} · {what}",
  "waits.title.opening": "Opening a PR · {what}",
  "waits.title.notOpened": "PR never opened · {what}",
  "waits.on.pr_checks": "when CI finishes",
  "waits.on.pr_review": "when a review comes in",
  "waits.on.pr_merged": "when it merges",
  "waits.on.slack_reply": "When someone replies in the thread",
  "waits.on.time": "One-time follow-up",
  "waits.event.time": "Time to look again",
  "waits.wentOn.time": "Went on because it was time to look again",
  "waits.detail.due": "Looks again",
  "waits.off.bodyTime":
    "The agent does not look again then. Ask again in the session or the thread to set a new one.",
  "waits.next.time.waiting":
    "On {due}, the agent looks again once in this session and says what it found.",
  "waits.next.time.waking":
    "It was time, and the agent is looking again now. If there is nothing more to look at, this ends here.",
  "waits.next.time.connection":
    "It is time to look again, but a problem with the model connection keeps the agent from it. If the connection works again by {date}, it looks by itself. Please let a workspace owner know.",
  "waits.next.time.work_stopped":
    "The session is stopped or waits for a person's answer. Answer or write again and the agent looks: at {due} if you write before then, or together with your message if you write later. If the session closes first, this ends here.",
  "waits.next.time.done":
    "The agent looked again then, and there is nothing more to look at.",
  "waits.next.time.needs_person":
    "It was time to look again, and the person who asked was told. A guest or someone who could not be confirmed took part in this session, so the agent does not go on by itself. It goes on once a member writes.",
  "waits.next.time.expired":
    "It was to look again on {due}, but could not for a day after, so it ended and told the person who asked. To have it look now, tell the agent in the session or the thread.",
  "waits.unknown": "Unknown",
  "waits.until": "until {date}",
  "waits.state.waiting": "Waiting",
  "waits.state.waking": "Going on",
  "waits.state.held": "Paused",
  "waits.state.ended": "Ended",
  "waits.ended": "Ended",
  "waits.held.same_failure": "same failure 3 times",
  "waits.held.budget": "not enough budget left this month",
  "waits.held.session_limit": "session limit reached",
  "waits.held.work_stopped": "its session is stopped",
  "waits.held.emergency_stopped": "Paused by an emergency stop",
  "waits.stuck.connection": "model connection problem",
  "waits.end.done": "Work done",
  "waits.end.expired": "Time ran out",
  "waits.end.cancelled_by_person": "Turned off",
  "waits.end.cancelled_by_agent": "Withdrawn by the agent",
  "waits.end.push_cancelled": "Never pushed",
  "waits.end.place_gone": "Session closed",
  "waits.end.place_gone.thread": "Can't go on in its thread",
  "waits.end.channel_shared": "Channel shared with another organization",
  "waits.end.repository_gone": "Repository can't be read",
  "waits.end.asker_gone": "The person who asked lost access",
  "waits.end.needs_person": "Goes on once a member writes",
  "waits.end.restarted": "Session started over",
  "waits.next.restarted":
    "It ended when the session started over. You can wait for it again from the “Started over here” line in that session.",
  "waits.cause.budget": "monthly budget ran short",
  "waits.cause.session_limit": "session limit reached",
  "waits.cause.unknown_price": "model price unknown",
  "waits.cause.limits": "a budget or limit reached",
  "waits.cause.mixed": "could not go on",
  "waits.next.needs_person":
    "What it waited for happened, and the person who asked was told. A guest or someone who could not be confirmed took part in this session, so the agent does not go on by itself. It goes on once a member writes.",
  "waits.next.refused.budget":
    "The agent's budget for this month ran short, so it could not go on and stopped. Raise the monthly budget, then call the agent again in the thread.",
  "waits.next.refused.session_limit":
    "The session's limit was reached, so it could not go on and stopped. Raise the session's limit, then call the agent again in the thread.",
  "waits.next.refused.unknown_price":
    "The model's price is not known, so it could not go on and stopped. Let a workspace owner know. Once that is fixed, call the agent again in the thread.",
  "waits.next.refused.limits":
    "A budget or limit was reached, so it could not go on and stopped. Raise the budget or limit, then call the agent again in the thread.",
  "waits.next.refused.mixed":
    "It could not go on and stopped. At times a budget or limit was reached, and at times it failed for another reason. Check the budget or limit, then call the agent again in the thread.",
  "waits.detail.pullRequest": "Pull request",
  "waits.detail.commit": "Commit",
  "waits.detail.note": "Follow-up",
  "waits.detail.setAt": "Added at",
  "waits.detail.until": "Ends",
  "waits.detail.asker": "Requester",
  "waits.detail.thread": "Thread",
  "waits.events.title": "Events received",
  "waits.events.none": "Nothing has come in yet.",
  "waits.event.checksFailed": "CI finished: {count} failed ({names})",
  "waits.event.checksPassed": "CI finished: all passed",
  "waits.event.review.APPROVED": "Review: approved ({author})",
  "waits.event.review.CHANGES_REQUESTED":
    "Review: changes requested ({author})",
  "waits.event.review.COMMENTED": "Review: comment ({author})",
  "waits.event.review.other": "Review ({author})",
  "waits.event.reply": "A reply came",
  "waits.event.merged": "Merged",
  "waits.event.closed": "Closed without merging",
  "waits.event.pushFailed": "Push failed ({code})",
  "waits.event.pushUnknown": "Not known whether the push went through",
  "waits.result.received": "On hold",
  "waits.result.delivered": "Went on working",
  "waits.result.dropped": "Not passed on",
  "waits.result.failed": "Failed",
  "waits.failed.unknown": "cause unknown",
  "waits.drop.not_repository_writer": "no write access",
  "waits.drop.not_a_person": "not from a person",
  "waits.drop.not_a_member": "not from a member",
  "waits.drop.already_a_turn": "another turn has it",
  "waits.drop.target_ended": "the wait ended first",
  "waits.drop.expired": "time ran out",
  "waits.drop.superseded": "it changed since",
  "waits.drop.asker_gone": "the person who asked lost access",
  "waits.drop.needs_person": "waiting for a member to write",
  "waits.openConversation": "View conversation",
  "waits.next.waiting":
    "If nothing comes by {date}, it stops waiting and tells the person who asked.",
  "waits.next.connection":
    "Something came in, but a problem with the model connection keeps the agent from going on. If the connection works again by {date}, it goes on by itself. Please let a workspace owner know.",
  "waits.next.waking":
    "The agent is going on with what came in. If there is nothing more to wait for, this ends here.",
  "waits.next.same_failure":
    "It paused after the same failure three times. Ask the agent in the thread to go on, and it starts again.",
  "waits.next.budget":
    "The agent doesn't have enough budget left this month to go on. If the budget opens again by {date}, it goes on by itself. Ask a workspace owner to raise the monthly budget.",
  "waits.next.session_limit":
    "Its session reached its limit, so it cannot go on. If the session limit is raised by {date}, it goes on by itself. Ask a workspace owner to raise the session limit.",
  "waits.next.work_stopped":
    "Its session is stopped or waiting for a person's answer, so it could not go on. If the session moves again by {date}, it goes on by itself.",
  "waits.next.emergency_stopped":
    "An emergency stop paused it. It does not go on by itself once the stop is lifted. After that, tell the agent again in the thread or resume the session by {date}, and it goes on.",
  "waits.next.expiredStopped":
    "Its time ran out on {date} while an emergency stop had it paused, so it ended. To go on, tell the agent again in the thread or the session.",
  "waits.next.expired":
    "It waited until {date}, but nothing came that it could act on, so it ended and told the person who asked. To have it wait longer, tell the agent in the thread.",
  "waits.next.expiredReview":
    "It waited until {date}, but no review came that it could act on, so it ended and told the person who asked. To have it wait longer, tell the agent in the thread.",
  "waits.next.expiredReply":
    "It waited until {date}, but no reply came that it could act on, so it ended and told the person who asked. To have it wait longer, tell the agent in the thread.",
  "waits.next.notOpened":
    "The pull request was not opened by {date}, so it stopped waiting and told the person who asked. To have it wait longer, tell the agent in the thread.",
  "waits.next.push_cancelled":
    "The turn that was pushing did not finish, so no pull request was opened. To go on, tell the agent in the thread.",
  "waits.next.done":
    "The agent went on with what came in, and there is nothing more to wait for.",
  "waits.next.checksStopped":
    "It no longer waits to do what was to follow once CI passes, such as merging. Ask again after it is fixed.",
  "waits.next.place_gone": "It ended because its session was closed.",
  "waits.next.place_gone.thread":
    "It ended because the message that asked was deleted or the agent left the channel.",
  "waits.next.channel_shared":
    "It ended because the channel is now shared with another organization, and the person who asked was told. Ask again in a channel only your organization uses to set a new one.",
  "waits.next.repository_gone":
    "It ended because the agent can no longer read this repository, and the person who asked was told. Check the agent's repository settings, then ask again in the thread to set a new one.",
  "waits.next.asker_gone":
    "It ended because the person who asked can no longer use this agent or session. Someone who can may ask again in the thread to set a new one.",
  "waits.off": "Turn off",
  "waits.off.title": "Stop watching this?",
  "waits.off.body":
    "The agent stops waiting for this. Ask again in the thread to set a new one.",
  "waits.off.bodyReply":
    "The agent stops waiting for a reply in this thread. Ask again in the thread to set a new one.",
  "waits.off.done": "Turned off the wait.",
  "waits.off.doneAtWork":
    "Turned off the wait. The agent finishes the work it is on.",
  "waits.off.alreadyEnded": "That wait had already ended.",
  "waits.wentOn.newPr": "New PR",
  "waits.wentOn.checks": "Went on after CI finished on {pr}",
  "waits.wentOn.review": "Went on after a review on {pr}",
  "waits.wentOn.merged": "Went on after {pr} merged",
  "waits.wentOn.closed": "Went on after {pr} closed without merging",
  "waits.wentOn.pushFailed": "Went on after a failed push for {pr}",
  "waits.wentOn.pushUnknown":
    "Went on without knowing whether the push for {pr} went through",
  "waits.wentOn.news": "Went on after news on {pr}",
  "waits.on.follows": "this session's PR",
  "waits.event.comment": "Comment ({author})",
  "waits.result.next": "read with the next turn",
  "waits.drop.nothing_to_do": "nothing to fix",
  "waits.drop.not_own_commit": "a commit someone else pushed",
  "waits.drop.fix_limit": "stopped after three failed fixes",
  "waits.drop.commit_limit":
    "this commit's failures were looked at twice already",
  "waits.next.follows":
    "When a review has comments, or CI fails on a commit this session pushed, it goes on to fix it by itself. If nothing comes by {date}, that ends.",
  "waits.next.expiredFollows":
    "Nothing to go on with came by {date}, so going on by itself ended. To have it go on again, tell the agent in the session.",
  "waits.end.place_gone.pull": "No longer this session's",
  "waits.next.place_gone.pull":
    "It ended because the session was closed or another session took over the pull request.",
  "waits.off.replies": "Turn off auto-replies",
  "waits.off.repliesOf": "Turn off auto-replies on {pr}",
  "waits.off.titleReplies": "Turn off auto-replies on this pull request?",
  "waits.off.bodyReplies":
    "The session no longer goes on by itself after a review or a CI failure. It does not stop: ask it in the session and it looks then. You can turn this on again in the session while the pull request is open.",
  "waits.off.doneReplies": "Turned off auto-replies.",
  "waits.off.doneRepliesAtWork":
    "Turned off auto-replies. The agent finishes the work it is on.",
  "waits.turnOn.replies": "Turn on auto-replies",
  "waits.turnOn.repliesOf": "Turn on auto-replies on {pr}",
  "waits.turnOn.done":
    "Turned on auto-replies. The session goes on with the reviews and CI failures that come from now on.",
  "waits.turnOn.notOff":
    "Auto-replies are already on, or cannot be turned on for this pull request now.",
  "waits.turnOn.notNow":
    "Auto-replies on this pull request cannot be turned on now. If there is something to do, say so in the session.",
  "waits.events.earlier": "Show {count} earlier",
};

export const watchedWaitsJa: Record<keyof typeof watchedWaitsKo, string> = {
  "waits.title": "{pr} · {what}",
  "waits.title.opening": "PRを作成中 · {what}",
  "waits.title.notOpened": "作成されなかったPR · {what}",
  "waits.on.pr_checks": "CIが終わったら",
  "waits.on.pr_review": "レビューが付いたら",
  "waits.on.pr_merged": "マージされたら",
  "waits.on.slack_reply": "スレッドに返信が来たら",
  "waits.on.time": "一度だけの見直し",
  "waits.event.time": "見直しの時刻になった",
  "waits.wentOn.time": "見直しの時刻になったため続けて作業",
  "waits.detail.due": "見直す日時",
  "waits.off.bodyTime":
    "エージェントはその時刻に見直しません。セッションかスレッドでもう一度頼むと、新しく設定できます。",
  "waits.next.time.waiting":
    "{due}に、エージェントがこのセッションで一度だけ見直して知らせます。",
  "waits.next.time.waking":
    "見直しの時刻になり、エージェントが確認しています。ほかに見るものがなければ、ここで終わります。",
  "waits.next.time.connection":
    "見直しの時刻になりましたが、モデル接続に問題があるため確認できません。{date}までに接続が復旧すれば自動で確認します。ワークスペースオーナーに知らせてください。",
  "waits.next.time.work_stopped":
    "セッションが人の回答を待っているか、停止しています。回答するかもう一度書き込むと見直します。{due}より前に書き込むとその時刻に、それより後ならその書き込みと一緒に見直します。書き込む前にセッションが閉じると、ここで終わります。",
  "waits.next.time.done":
    "その時刻に見直しを行い、ほかに見るものはありません。",
  "waits.next.time.needs_person":
    "見直しの時刻になり、依頼した人に知らせました。このセッションにはゲストまたは確認できない人が参加しているため、エージェントは自動では続けません。メンバーが書き込むと続けます。",
  "waits.next.time.expired":
    "{due}に見直す予定でしたが、1日たっても確認できなかったため終了し、依頼した人に知らせました。今確認させるには、セッションかスレッドでエージェントに伝えてください。",
  "waits.unknown": "不明",
  "waits.until": "{date}まで",
  "waits.state.waiting": "待機中",
  "waits.state.waking": "作業を続行中",
  "waits.state.held": "停止中",
  "waits.state.ended": "終了",
  "waits.ended": "終了したもの",
  "waits.held.same_failure": "同じ失敗が3回",
  "waits.held.budget": "今月の予算が不足",
  "waits.held.session_limit": "セッションの上限に到達",
  "waits.held.work_stopped": "セッションが停止中",
  "waits.held.emergency_stopped": "緊急停止により停止",
  "waits.stuck.connection": "モデル接続の問題",
  "waits.end.done": "作業を完了",
  "waits.end.expired": "期限切れ",
  "waits.end.cancelled_by_person": "オフにした",
  "waits.end.cancelled_by_agent": "エージェントが取り下げ",
  "waits.end.push_cancelled": "プッシュできなかった",
  "waits.end.place_gone": "セッションが閉じられた",
  "waits.end.place_gone.thread": "スレッドで続けられない",
  "waits.end.channel_shared": "チャンネルが他の組織と共有された",
  "waits.end.repository_gone": "リポジトリを読めない",
  "waits.end.asker_gone": "依頼した人の権限がなくなった",
  "waits.end.needs_person": "メンバーが書き込むと続ける",
  "waits.end.restarted": "セッションをやり直した",
  "waits.next.restarted":
    "セッションを最初からやり直したため終わりました。そのセッションの「ここで最初からやり直しました」の行から、もう一度待つことができます。",
  "waits.cause.budget": "月間予算が足りず続けられなかった",
  "waits.cause.session_limit": "セッションの上限に達し続けられなかった",
  "waits.cause.unknown_price": "モデルの単価がわからず続けられなかった",
  "waits.cause.limits": "予算または上限に達し続けられなかった",
  "waits.cause.mixed": "続けられなかった",
  "waits.next.needs_person":
    "待っていたことが終わり、依頼した人に知らせました。このセッションにはゲストまたは確認できない人が参加したため、エージェントは自分では続けません。メンバーが書き込むと続けます。",
  "waits.next.refused.budget":
    "今月のエージェント予算が足りず、続けられなかったため止まりました。月間予算を上げたあと、スレッドでエージェントをもう一度呼び出すと続けます。",
  "waits.next.refused.session_limit":
    "セッションの上限に達し、続けられなかったため止まりました。セッションの上限を上げたあと、スレッドでエージェントをもう一度呼び出すと続けます。",
  "waits.next.refused.unknown_price":
    "モデルの単価がわからず、続けられなかったため止まりました。ワークスペースオーナーに知らせてください。直したあと、スレッドでエージェントをもう一度呼び出すと続けます。",
  "waits.next.refused.limits":
    "予算または上限に達し、続けられなかったため止まりました。予算または上限を上げたあと、スレッドでエージェントをもう一度呼び出すと続けます。",
  "waits.next.refused.mixed":
    "続けられなかったため止まりました。予算または上限に達した回と、別の理由で失敗した回があります。予算または上限を確認したあと、スレッドでエージェントをもう一度呼び出すと続けます。",
  "waits.detail.pullRequest": "待っているPR",
  "waits.detail.commit": "待っているcommit",
  "waits.detail.note": "後続の作業",
  "waits.detail.setAt": "登録日時",
  "waits.detail.until": "終了日",
  "waits.detail.asker": "依頼者",
  "waits.detail.thread": "スレッド",
  "waits.events.title": "受け取ったイベント",
  "waits.events.none": "まだ何も届いていません。",
  "waits.event.checksFailed": "CI終了: 失敗{count}件（{names}）",
  "waits.event.checksPassed": "CI終了: すべて成功",
  "waits.event.review.APPROVED": "レビュー: 承認（{author}）",
  "waits.event.review.CHANGES_REQUESTED": "レビュー: 修正依頼（{author}）",
  "waits.event.review.COMMENTED": "レビュー: コメント（{author}）",
  "waits.event.review.other": "レビュー（{author}）",
  "waits.event.reply": "返信が届いた",
  "waits.event.merged": "マージ済み",
  "waits.event.closed": "マージされずにクローズ",
  "waits.event.pushFailed": "プッシュできなかった（{code}）",
  "waits.event.pushUnknown": "プッシュできたかどうか不明",
  "waits.result.received": "保留",
  "waits.result.delivered": "作業を続行",
  "waits.result.dropped": "見送り",
  "waits.result.failed": "失敗",
  "waits.failed.unknown": "原因不明",
  "waits.drop.not_repository_writer": "書き込み権限のない人",
  "waits.drop.not_a_person": "人が書いたものではない",
  "waits.drop.not_a_member": "メンバーが書いたものではない",
  "waits.drop.already_a_turn": "別のターンが担当済み",
  "waits.drop.target_ended": "待機が先に終了",
  "waits.drop.expired": "期限切れ",
  "waits.drop.superseded": "その後に更新された",
  "waits.drop.asker_gone": "依頼した人の権限がなくなった",
  "waits.drop.needs_person": "メンバーの書き込み待ち",
  "waits.openConversation": "会話を見る",
  "waits.next.waiting":
    "{date}までに何も届かなければ待つのをやめ、依頼した人に知らせます。",
  "waits.next.connection":
    "待っていたものは届きましたが、モデル接続に問題があるため続けられません。{date}までに接続が復旧すれば自動で続けます。ワークスペースオーナーに知らせてください。",
  "waits.next.waking":
    "届いた内容をもとにエージェントが作業を続けています。ほかに待つものがなければ、ここで終わります。",
  "waits.next.same_failure":
    "同じ失敗が3回続いたため停止しました。スレッドでエージェントに続きを頼むと再開します。",
  "waits.next.budget":
    "エージェントの今月の予算が足りず、続けられずにいます。{date}までに予算が再び使えるようになれば自動で続けます。ワークスペースオーナーに月間予算を上げてもらってください。",
  "waits.next.session_limit":
    "セッションの上限に達したため、続けられずにいます。{date}までにセッションの上限が上がれば自動で続けます。ワークスペースオーナーにセッションの上限を上げてもらってください。",
  "waits.next.work_stopped":
    "セッションが停止しているか人の回答を待っているため、続けられませんでした。{date}までにセッションが再び動けば自動で続けます。",
  "waits.next.emergency_stopped":
    "緊急停止により止まりました。停止を解除しても自動では続きません。解除後、{date}までにスレッドでエージェントにもう一度伝えるか、セッションを再開すると続けます。",
  "waits.next.expiredStopped":
    "緊急停止で止まったまま{date}の期限を過ぎたため終了しました。続けるには、スレッドかセッションでエージェントにもう一度伝えてください。",
  "waits.next.expired":
    "{date}まで待ちましたが、作業を続けられる動きがなかったため終了し、依頼した人に知らせました。さらに待たせるには、スレッドでエージェントに伝えてください。",
  "waits.next.expiredReview":
    "{date}まで待ちましたが、作業を続けられるレビューがなかったため終了し、依頼した人に知らせました。さらに待たせるには、スレッドでエージェントに伝えてください。",
  "waits.next.expiredReply":
    "{date}まで待ちましたが、作業を続けられる返信がなかったため終了し、依頼した人に知らせました。さらに待たせるには、スレッドでエージェントに伝えてください。",
  "waits.next.notOpened":
    "{date}までにPRが作成されなかったため待つのをやめ、依頼した人に知らせました。さらに待たせるには、スレッドでエージェントに伝えてください。",
  "waits.next.push_cancelled":
    "PRを出していたターンが最後まで終わらず、PRは作成されませんでした。続けるには、スレッドでエージェントに伝えてください。",
  "waits.next.done":
    "届いた内容をもとに作業を続け、ほかに待つものはありません。",
  "waits.next.checksStopped":
    "CI が通ったら行う予定だったこと（マージなど）は、もう待ちません。直したあとに、もう一度伝えてください。",
  "waits.next.place_gone":
    "作業を続けるセッションが閉じられたため終了しました。",
  "waits.next.place_gone.thread":
    "依頼のメッセージが削除されたか、エージェントがチャンネルから外れたため終了しました。",
  "waits.next.channel_shared":
    "チャンネルを他の組織と共有するようになったため終了し、依頼した人に知らせました。自分の組織だけが使うチャンネルでもう一度頼むと、新しく設定できます。",
  "waits.next.repository_gone":
    "エージェントがこのリポジトリを読めなくなったため終了し、依頼した人に知らせました。エージェントのリポジトリ設定を確認してからスレッドでもう一度頼むと、新しく設定できます。",
  "waits.next.asker_gone":
    "依頼した人がこのエージェントまたはセッションを使えなくなったため終了しました。使える人がスレッドでもう一度頼むと、新しく設定できます。",
  "waits.off": "オフにする",
  "waits.off.title": "この見守りをやめますか？",
  "waits.off.body":
    "エージェントはこの作業を待たなくなります。スレッドでもう一度頼むと、新しく設定できます。",
  "waits.off.bodyReply":
    "エージェントはこのスレッドの返信を待たなくなります。スレッドでもう一度頼むと、新しく設定できます。",
  "waits.off.done": "待機をオフにしました。",
  "waits.off.doneAtWork":
    "待機をオフにしました。進行中の作業は最後まで行います。",
  "waits.off.alreadyEnded": "その待機はすでに終わっていました。",
  "waits.wentOn.newPr": "新しいPR",
  "waits.wentOn.checks": "{pr}のCIが終わったため続けて作業",
  "waits.wentOn.review": "{pr}にレビューが付いたため続けて作業",
  "waits.wentOn.merged": "{pr}がマージされたため続けて作業",
  "waits.wentOn.closed": "{pr}がマージされずに閉じたため続けて作業",
  "waits.wentOn.pushFailed": "{pr}のプッシュに失敗したため続けて作業",
  "waits.wentOn.pushUnknown":
    "{pr}のプッシュができたかどうか分からないため続けて作業",
  "waits.wentOn.news": "{pr}に動きがあったため続けて作業",
  "waits.on.follows": "この PR の担当",
  "waits.event.comment": "コメントが付いた ({author})",
  "waits.result.next": "次のターンで一緒に確認",
  "waits.drop.nothing_to_do": "直すものがない",
  "waits.drop.not_own_commit": "ほかの人がプッシュしたコミット",
  "waits.drop.fix_limit": "3 回直しても失敗したため停止",
  "waits.drop.commit_limit": "同じコミットの失敗はすでに 2 回確認済み",
  "waits.next.follows":
    "意見のあるレビューが付くか、このセッションがプッシュしたコミットの CI が失敗すると、自動で続けて直します。{date}までに何も届かなければ、自動で続けるのは終わります。",
  "waits.next.expiredFollows":
    "{date}までに続ける作業のもとになるものが届かなかったため、自動で続けるのを終えました。もう一度続けさせるには、セッションでエージェントに伝えてください。",
  "waits.end.place_gone.pull": "このセッションの担当ではなくなった",
  "waits.next.place_gone.pull":
    "セッションが閉じられたか、別のセッションがこの PR を引き継いだため終了しました。",
  "waits.off.replies": "自動対応をオフにする",
  "waits.off.repliesOf": "{pr} の自動対応をオフにする",
  "waits.off.titleReplies": "この PR の自動対応をオフにしますか？",
  "waits.off.bodyReplies":
    "レビューが付いたり CI が失敗したりしても、このセッションは自動で続けなくなります。セッションは止まらず、セッションで頼めばそのとき確認します。PR が開いている間は、セッションでもう一度オンにできます。",
  "waits.off.doneReplies": "自動対応をオフにしました。",
  "waits.off.doneRepliesAtWork":
    "自動対応をオフにしました。進行中の作業は最後まで行います。",
  "waits.turnOn.replies": "自動対応をオンにする",
  "waits.turnOn.repliesOf": "{pr} の自動対応をオンにする",
  "waits.turnOn.done":
    "自動対応をオンにしました。これから届くレビューと CI の失敗に続けて対応します。",
  "waits.turnOn.notOff":
    "すでにオンになっているか、今はオンにできない PR です。",
  "waits.turnOn.notNow":
    "今はこの PR の自動対応をオンにできません。頼みたいことがあれば、セッションに書いてください。",
  "waits.events.earlier": "以前の知らせをあと {count} 件表示",
};

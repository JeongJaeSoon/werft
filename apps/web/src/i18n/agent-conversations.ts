export const agentConversationsKo = {
  "agent.conversations.title": "최근 대화",
  "agent.conversations.hint":
    "멘션과 개인 대화에서 답한 기록입니다. 개인 대화는 본인에게만 보입니다.",
  "agent.conversations.privateChannels":
    "비공개 채널의 대화는 그 채널에 있는 사람에게만 보입니다.",
  "agent.conversations.forbidden":
    "대화 기록은 워크스페이스 오너, 이 에이전트의 관리자와 담당 팀의 사람만 봅니다.",
  "agent.conversations.dm.title": "개인 대화",
  "agent.conversations.dm.hint": "웹과 Slack DM에 함께 적용됩니다.",
  "agent.conversations.dm.on": "켬",
  "agent.conversations.dm.off": "끔",
  "agent.conversations.dm.saved": "개인 대화 설정을 저장했습니다.",
  "agent.conversations.loading": "대화를 불러오는 중",
  "agent.conversations.empty": "아직 대화가 없습니다",
  "agent.conversations.emptyHint":
    "Slack이나 웹에서 이 에이전트를 부르면 대화 턴이 여기에 쌓입니다.",
  "agent.conversations.initiator.label": "시작한 사람",
  "agent.conversations.initiator.any": "전체",
  "agent.conversations.initiator.all": "전체",
  "agent.conversations.initiator.person": "사람",
  "agent.conversations.initiator.agent": "에이전트",
  "agent.conversations.column.started": "시각",
  "agent.conversations.column.requester": "요청자",
  "agent.conversations.column.outcome": "결과",
  "agent.conversations.column.place": "채널",
  "agent.conversations.column.asked": "메시지",
  "agent.conversations.asked.none": "남아 있는 글이 없습니다",
  "agent.conversations.asked.loading": "Slack에서 불러오는 중",
  "agent.conversations.asked.not_loaded": "[자세히]를 누르면 보입니다",
  "agent.conversations.place.channel": "Slack 채널",
  "agent.conversations.place.named": "Slack #{channel}",
  "agent.conversations.place.private": "비공개 채널",
  "agent.conversations.endedAt": "종료",
  "agent.conversations.requester.user": "사용자 {id}",
  "agent.conversations.requester.slack_user": "Slack 사용자",
  "agent.conversations.requester.slack_bot": "Slack 봇",
  "agent.conversations.requester.operator": "운영자",
  "agent.conversations.requester.unknown": "알 수 없음",
  "agent.conversations.decision.reply": "답하기",
  "agent.conversations.decision.route_to_task": "작업 세션으로 넘김",
  "agent.conversations.decision.spawn_task": "새 작업 세션 시작",
  "agent.conversations.decision.no_reply": "답하지 않음",
  "agent.conversations.decision.propose_task": "작업 제안",
  "agent.conversations.decision.propose_routine": "루틴 초안",
  "agent.conversations.decision.introduce": "채널 소개",
  "agent.conversations.decision.report_channel": "둘러볼 채널 읽기",
  "agent.conversations.waiting.retrying": "다시 시도하는 중",
  "agent.conversations.waiting.late": "답이 늦어지는 중",
  "agent.conversations.state.running": "진행 중",
  "agent.conversations.state.decided": "결정함",
  "agent.conversations.state.no_decision": "결정 없이 끝남",
  "agent.conversations.state.voided_by_delete": "메시지 삭제로 무효",
  "agent.conversations.limit.model_call_limit": "모델 호출 한도",
  "agent.conversations.limit.tool_call_limit": "도구 호출 한도",
  "agent.conversations.limit.time_limit": "시간 한도",
  "agent.conversations.limitBy.runner": "런타임",
  "agent.conversations.limitBy.server": "서버",
  "agent.conversations.limitReached": "{limit}에 닿음 ({by})",
  "agent.conversations.refusal.budget":
    "이번 달 예산 한도에 닿아 모델을 부르지 못함",
  "agent.conversations.refusal.budget_zero":
    "월 예산이 없어 모델을 부르지 않음",
  "agent.conversations.refusal.budgetReserve":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산({left})보다 커서 모델을 부르지 않음",
  "agent.conversations.refusal.budgetReserveAsked":
    "이번 달 예산에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 {left} 남았는데, 이번 호출의 최대 예상 비용({cost})이 더 커서 모델을 부르지 않음",
  "agent.conversations.refusal.budgetReserveOwnWork":
    "에이전트가 스스로 하는 일에 쓰는 월 예산의 {percent}%에서 쓴 금액과 진행 중인 호출이 잡아 둔 금액을 빼면 {left} 남았는데, 이번 호출의 최대 예상 비용({cost})이 더 커서 모델을 부르지 않음",
  "agent.conversations.refusal.budgetShort":
    "이번 달 예산이 조금 남아 있지만 한 번 부르기에는 모자라 모델을 부르지 않음",
  "agent.conversations.refusal.budgetHeld":
    "에이전트의 다른 일이 이번 달 남은 예산을 잡아 두어 모델을 부르지 못함",
  "agent.conversations.refusal.unknown_price_tokens":
    "단가 미상 모델이라(또는 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어서) 비용을 셀 수 없어 모델을 부르지 않음",
  "agent.conversations.noModel": "없음",
  "agent.conversations.tokensIn": "입력 {count}",
  "agent.conversations.tokensOut": "출력 {count}",
  "agent.conversations.unpriced": "집계 전 호출 {count}건",
  "agent.conversations.slackThread": "Slack 스레드",
  "agent.conversations.taskSession": "스레드의 작업 세션",
  "agent.conversations.details": "자세히",
  "agent.conversations.detailsOf": "{time}에 시작한 대화 턴 자세히 보기",
  "agent.conversations.withheld":
    "이 대화의 내용은 참여한 사람만 볼 수 있습니다",
  "agent.conversations.withheldUnconfirmed":
    "이 채널을 볼 수 있는지 확인하지 못해 내용을 가렸습니다",
  "agent.conversations.tool.read_thread": "Slack 스레드",
  "agent.conversations.tool.read_channel_summary": "채널 요약",
  "agent.conversations.tool.read_turns": "지난 대화",
  "agent.conversations.tool.find_work": "에이전트의 다른 작업",
  "agent.conversations.tool.list_open_tasks": "열린 작업",
  "agent.conversations.tool.read_task_progress": "스레드 작업 진행",
  "agent.conversations.tool.scheduled_work": "예약한 일",
  "agent.conversations.tool.stop_work": "작업 멈추기",
  "agent.conversations.tool.list_repositories": "저장소 목록",
  "agent.conversations.tool.read_repository_tree": "저장소 폴더",
  "agent.conversations.tool.read_repository_file": "저장소 파일",
  "agent.conversations.tool.read_pull_request": "풀 리퀘스트",
  "agent.conversations.tool.read_ci_status": "CI 상태",
  "agent.conversations.tool.read_ci_log": "CI 로그",
  "agent.conversations.detail.title": "대화 자세히",
  "agent.conversations.detail.description":
    "에이전트가 받은 글과 판단, 답을 봅니다.",
  "agent.conversations.detail.usage": "모델과 비용",
  "agent.conversations.detail.loading": "대화 턴을 불러오는 중",
  "agent.conversations.detail.reason": "판단 이유",
  "agent.conversations.detail.noReason": "남긴 까닭이 없습니다",
  "agent.conversations.detail.providerRefused":
    "모델 연결에 문제가 있어 모델을 부르지 못함",
  "agent.conversations.detail.outputBlocked":
    "모델 제공자의 내용 필터가 답을 막음",
  "agent.conversations.detail.requesterNotAllowed":
    "답하기 전에 확인했을 때 시킨 사람이 이 에이전트를 쓸 수 없어 답하지 않음",
  "agent.conversations.detail.requesterUnconfirmed":
    "답하기 전에 시킨 사람을 확인하지 못해 답하지 않음",
  "agent.conversations.detail.agentInactive":
    "답하기 전에 확인했을 때 에이전트가 일시 정지되어 있어 답하지 않음",
  "agent.conversations.detail.channelStopped":
    "답하기 전에 확인했을 때 에이전트를 쓸 수 없는 채널이어서 답하지 않음",
  "agent.conversations.detail.rolloutOff":
    "답하기 전에 확인했을 때 에이전트의 대화가 꺼져 있어 답하지 않음",
  "agent.conversations.detail.turnUnread":
    "이 메시지를 읽을 수 있는 새 버전의 서버가 없어 답하지 못함",
  "agent.conversations.detail.tools": "읽은 내용",
  "agent.conversations.detail.noTools": "읽은 것이 없습니다",
  "agent.conversations.detail.toolsUnknown":
    "읽은 것을 기록하기 전의 턴이라 알 수 없습니다",
  "agent.conversations.detail.repositoryReads": "읽은 저장소 위치",
  "agent.conversations.detail.noRepositoryReads":
    "이 턴은 저장소를 읽지 않았습니다",
  "agent.conversations.detail.repositoryRead.tree": "폴더",
  "agent.conversations.detail.repositoryRead.file": "파일",
  "agent.conversations.detail.repositoryRead.pull_request": "풀 리퀘스트",
  "agent.conversations.detail.repositoryRead.ci_status": "CI 상태",
  "agent.conversations.detail.repositoryRead.ci_log": "CI 로그",
  "agent.conversations.detail.channelReads": "읽은 채널",
  "agent.conversations.detail.channelRead.search": "검색",
  "agent.conversations.detail.channelRead.unnamed": "이름을 밝히지 않은 채널",
  "agent.conversations.detail.channelRead.posts": "글 {count}개",
  "agent.conversations.detail.channelRead.hidden":
    "볼 수 없는 채널을 읽은 기록이 {count}건 더 있습니다",
  "agent.conversations.detail.channelRead.not_found":
    "부른 사람이 볼 수 있는 채널에서 찾지 못함",
  "agent.conversations.detail.channelRead.private_elsewhere":
    "채널에서는 다른 비공개 채널을 읽지 않음",
  "agent.conversations.detail.channelRead.not_in_channel":
    "에이전트가 채널에 없어 읽지 못함",
  "agent.conversations.detail.channelRead.outsiders_here":
    "답할 곳에 외부인이 있거나 확인하지 못해 읽지 않음",
  "agent.conversations.detail.channelRead.channel_off":
    "에이전트가 꺼진 채널이라 읽지 않음",
  "agent.conversations.detail.channelRead.external_shared":
    "다른 조직과 공유된 채널이라 읽지 않음",
  "agent.conversations.detail.channelRead.sharing_unconfirmed":
    "공유 여부를 확인하지 못해 읽지 않음",
  "agent.conversations.detail.channelRead.unavailable": "Slack에서 읽지 못함",
  "agent.conversations.detail.channelRead.search_off":
    "검색이 꺼져 있거나 이 턴에는 열리지 않아 찾지 않음",
  "agent.conversations.detail.channelRead.search_call_again":
    "Slack이 검색을 허락하는 새 부름이 없어 찾지 못함",
  "agent.conversations.detail.channelRead.search_rate_limited":
    "Slack이 잠시 기다리라고 해 더 찾지 못함",
  "agent.conversations.detail.channelRead.withheld":
    "답을 올리기 전 다시 확인하지 못해 쓰지 않음",
  "agent.conversations.detail.channelRead.answer_late":
    "찾은 지 10분 안에 답을 올리지 못해 쓰지 않음",
  "agent.conversations.detail.message": "받은 메시지",
  "agent.conversations.detail.noMessage": "글로 받은 요청이 아닙니다",
  "agent.conversations.detail.slackOnlyMessage":
    "Slack에서 받은 글입니다. 본문은 Slack에서 봅니다.",
  "agent.conversations.detail.source.web": "웹 콘솔",
  "agent.conversations.detail.source.slack": "Slack",
  "agent.conversations.detail.answer": "에이전트 답변",
  "agent.conversations.detail.proposalText": "제안 내용",
  "agent.conversations.detail.proposal": "작업 제안",
  "agent.conversations.proposal.pending": "처리 전",
  "agent.conversations.proposal.effect.proposed": "제안함",
  "agent.conversations.proposal.effect.open_proposal":
    "열린 제안이 있어 내지 않음",
  "agent.conversations.proposal.effect.open_work":
    "진행 중인 작업이 있어 내지 않음",
  "agent.conversations.proposal.effect.expired_without_new_signal":
    "만료된 제안 뒤 새 글이 없어 내지 않음",
  "agent.conversations.proposal.effect.rollout_not_on":
    "대화로 답하지 않는 때라 내지 않음",
  "agent.conversations.proposal.effect.no_thread":
    "올릴 스레드가 없어 내지 않음",
  "agent.conversations.proposal.effect.channel_mention_only":
    "채널 듣기가 '모든 글'이 아니어서 내지 않음",
  "agent.conversations.proposal.effect.muted": "조용히 둔 스레드라 내지 않음",
  "agent.conversations.proposal.state.open": "열려 있음",
  "agent.conversations.proposal.state.withdrawn": "원문이 지워져 거둠",
  "agent.conversations.proposal.result.started": "시작됨",
  "agent.conversations.proposal.result.ignored": "무시됨",
  "agent.conversations.proposal.result.expired": "만료됨",
  "agent.conversations.proposal.result.completed": "완료됨",
  "agent.conversations.proposal.result.failed": "실패함",
  "agent.conversations.proposal.start": "시작",
  "agent.conversations.proposal.start.started": "작업을 시작했습니다.",
  "agent.conversations.proposal.start.already_started": "이미 시작되었습니다.",
  "agent.conversations.proposal.start.expired":
    "만료됨: 기한이 지나 시작하지 않았습니다.",
  "agent.conversations.proposal.start.refused":
    "시작하지 않았습니다. 까닭은 Slack에서 알려 드립니다.",
  "agent.conversations.proposal.start.unavailable":
    "지금은 시작할 수 없습니다.",
  "agent.conversations.proposal.start.unlinked":
    "Slack 계정을 연결해야 시작할 수 있습니다.",
  "agent.conversations.detail.body.loading":
    "Slack에서 글을 불러오는 중입니다. 잠시 뒤 다시 엽니다.",
  "agent.conversations.detail.body.not_loaded":
    "스레드가 길어 이 글까지 읽지 못했습니다. Slack에서 봅니다.",
  "agent.conversations.detail.body.unavailable": "글을 불러오지 못했습니다",
  "agent.conversations.detail.body.deleted": "Slack에서 지워진 글입니다",
  "agent.conversations.detail.openInSlack": "Slack에서 보기",
  "agent.conversations.detail.close": "닫기",
} as const;

export const agentConversationsEn: Record<
  keyof typeof agentConversationsKo,
  string
> = {
  "agent.conversations.title": "Recent conversations",
  "agent.conversations.hint":
    "What it answered in mentions and one-to-one conversations. A one-to-one conversation is shown only to the person in it.",
  "agent.conversations.privateChannels":
    "Conversations in a private channel are shown only to people in that channel.",
  "agent.conversations.forbidden":
    "Only workspace owners, this agent's managers and the people in its managing team see its conversations.",
  "agent.conversations.dm.title": "One-to-one conversations",
  "agent.conversations.dm.hint": "Applies to the web and Slack DMs alike.",
  "agent.conversations.dm.on": "On",
  "agent.conversations.dm.off": "Off",
  "agent.conversations.dm.saved": "One-to-one conversation setting saved.",
  "agent.conversations.loading": "Loading conversations",
  "agent.conversations.empty": "No conversations yet",
  "agent.conversations.emptyHint":
    "Conversation turns appear here once someone calls this agent in Slack or on the web.",
  "agent.conversations.initiator.label": "Started by",
  "agent.conversations.initiator.any": "Everyone",
  "agent.conversations.initiator.all": "All",
  "agent.conversations.initiator.person": "Person",
  "agent.conversations.initiator.agent": "Agent",
  "agent.conversations.column.started": "Started",
  "agent.conversations.column.requester": "Requester",
  "agent.conversations.column.outcome": "Outcome",
  "agent.conversations.column.place": "Channel",
  "agent.conversations.column.asked": "Message",
  "agent.conversations.asked.none": "No message on record",
  "agent.conversations.asked.loading": "Loading from Slack",
  "agent.conversations.asked.not_loaded": "Press [Details] to see it",
  "agent.conversations.place.channel": "Slack channel",
  "agent.conversations.place.named": "Slack #{channel}",
  "agent.conversations.place.private": "Private channel",
  "agent.conversations.endedAt": "Ended",
  "agent.conversations.requester.user": "User {id}",
  "agent.conversations.requester.slack_user": "Slack user",
  "agent.conversations.requester.slack_bot": "Slack bot",
  "agent.conversations.requester.operator": "Operator",
  "agent.conversations.requester.unknown": "Unknown",
  "agent.conversations.decision.reply": "Reply",
  "agent.conversations.decision.route_to_task": "Handed to a task session",
  "agent.conversations.decision.spawn_task": "Started a task session",
  "agent.conversations.decision.no_reply": "No reply",
  "agent.conversations.decision.propose_task": "Proposed a task",
  "agent.conversations.decision.propose_routine": "Drafted a routine",
  "agent.conversations.decision.introduce": "Introduced itself",
  "agent.conversations.decision.report_channel":
    "Read a channel for a look-around",
  "agent.conversations.waiting.retrying": "Trying again",
  "agent.conversations.waiting.late": "Answer running late",
  "agent.conversations.state.running": "Running",
  "agent.conversations.state.decided": "Decided",
  "agent.conversations.state.no_decision": "Ended without a decision",
  "agent.conversations.state.voided_by_delete": "Void: a message was deleted",
  "agent.conversations.limit.model_call_limit": "model call limit",
  "agent.conversations.limit.tool_call_limit": "tool call limit",
  "agent.conversations.limit.time_limit": "time limit",
  "agent.conversations.limitBy.runner": "runtime",
  "agent.conversations.limitBy.server": "server",
  "agent.conversations.limitReached": "Reached the {limit} ({by})",
  "agent.conversations.refusal.budget":
    "The model wasn't called: this month's budget limit was reached",
  "agent.conversations.refusal.budget_zero":
    "The model wasn't called: the agent has no monthly budget",
  "agent.conversations.refusal.budgetReserve":
    "The model wasn't called: this call's highest expected cost ({cost}) is more than what is left of the budget ({left})",
  "agent.conversations.refusal.budgetReserveAsked":
    "The model wasn't called: this call's highest expected cost ({cost}) is more than the {left} left of this month's budget after what is spent and what running calls hold",
  "agent.conversations.refusal.budgetReserveOwnWork":
    "The model wasn't called: this call's highest expected cost ({cost}) is more than the {left} left, after what is spent and what running calls hold, of the {percent}% of the monthly budget the agent's own work uses",
  "agent.conversations.refusal.budgetShort":
    "The model wasn't called: a little of this month's budget is left, but too little for one call",
  "agent.conversations.refusal.budgetHeld":
    "The model couldn't be called: the agent's other work was holding what is left of this month's budget",
  "agent.conversations.refusal.unknown_price_tokens":
    "The model wasn't called: it has no known price (or this budget had a call this month whose cost could not be counted), so the cost can't be counted",
  "agent.conversations.noModel": "None",
  "agent.conversations.tokensIn": "In {count}",
  "agent.conversations.tokensOut": "Out {count}",
  "agent.conversations.unpriced": "{count} calls not counted yet",
  "agent.conversations.slackThread": "Slack thread",
  "agent.conversations.taskSession": "Task session in the thread",
  "agent.conversations.details": "Details",
  "agent.conversations.detailsOf": "Details of the turn started {time}",
  "agent.conversations.withheld":
    "Only the people in this conversation can see what was said",
  "agent.conversations.withheldUnconfirmed":
    "Hidden because we could not confirm that you can see this channel",
  "agent.conversations.tool.read_thread": "Slack thread",
  "agent.conversations.tool.read_channel_summary": "Channel summary",
  "agent.conversations.tool.read_turns": "Earlier turns",
  "agent.conversations.tool.find_work": "The agent's other work",
  "agent.conversations.tool.list_open_tasks": "Open tasks",
  "agent.conversations.tool.read_task_progress": "Thread task progress",
  "agent.conversations.tool.scheduled_work": "Scheduled work",
  "agent.conversations.tool.stop_work": "Stopping work",
  "agent.conversations.tool.list_repositories": "Repository list",
  "agent.conversations.tool.read_repository_tree": "Repository folder",
  "agent.conversations.tool.read_repository_file": "Repository file",
  "agent.conversations.tool.read_pull_request": "Pull request",
  "agent.conversations.tool.read_ci_status": "CI status",
  "agent.conversations.tool.read_ci_log": "CI log",
  "agent.conversations.detail.title": "Conversation details",
  "agent.conversations.detail.description":
    "What the agent was sent, how it decided and what it answered.",
  "agent.conversations.detail.usage": "Model and cost",
  "agent.conversations.detail.loading": "Loading the conversation turn",
  "agent.conversations.detail.reason": "Reason",
  "agent.conversations.detail.noReason": "No reason was left",
  "agent.conversations.detail.providerRefused":
    "Could not call the model because of a problem with the model connection",
  "agent.conversations.detail.outputBlocked":
    "The model provider's content filter stopped the answer",
  "agent.conversations.detail.requesterNotAllowed":
    "Not answered: checked before answering, the person who asked could not use this agent",
  "agent.conversations.detail.requesterUnconfirmed":
    "Not answered: the person who asked could not be checked before answering",
  "agent.conversations.detail.agentInactive":
    "Not answered: checked before answering, the agent was paused",
  "agent.conversations.detail.channelStopped":
    "Not answered: checked before answering, the agent could not be used in this channel",
  "agent.conversations.detail.rolloutOff":
    "Not answered: checked before answering, the agent's conversations were off",
  "agent.conversations.detail.turnUnread":
    "Could not answer: no server new enough to read this message was running",
  "agent.conversations.detail.tools": "Content read",
  "agent.conversations.detail.noTools": "Nothing was read",
  "agent.conversations.detail.toolsUnknown":
    "Not known: this turn is from before reads were recorded",
  "agent.conversations.detail.repositoryReads": "Repository places read",
  "agent.conversations.detail.noRepositoryReads":
    "This turn read no repository",
  "agent.conversations.detail.repositoryRead.tree": "Folder",
  "agent.conversations.detail.repositoryRead.file": "File",
  "agent.conversations.detail.repositoryRead.pull_request": "Pull request",
  "agent.conversations.detail.repositoryRead.ci_status": "CI status",
  "agent.conversations.detail.repositoryRead.ci_log": "CI log",
  "agent.conversations.detail.channelReads": "Channels read",
  "agent.conversations.detail.channelRead.search": "Search",
  "agent.conversations.detail.channelRead.unnamed": "A channel not named",
  "agent.conversations.detail.channelRead.posts": "Messages: {count}",
  "agent.conversations.detail.channelRead.hidden":
    "Reads of channels you can't see: {count}",
  "agent.conversations.detail.channelRead.not_found":
    "Not found in the channels the requester can see",
  "agent.conversations.detail.channelRead.private_elsewhere":
    "In a channel, other private channels are not read",
  "agent.conversations.detail.channelRead.not_in_channel":
    "Not read: the agent isn't in the channel",
  "agent.conversations.detail.channelRead.outsiders_here":
    "Not read: people from outside are, or may be, where the answer goes",
  "agent.conversations.detail.channelRead.channel_off":
    "Not read: the agent is off in the channel",
  "agent.conversations.detail.channelRead.external_shared":
    "Not read: the channel is shared with another organization",
  "agent.conversations.detail.channelRead.sharing_unconfirmed":
    "Not read: couldn't confirm whether the channel is shared",
  "agent.conversations.detail.channelRead.unavailable":
    "Slack couldn't be read",
  "agent.conversations.detail.channelRead.search_off":
    "Not searched: search is off, or not open to this turn",
  "agent.conversations.detail.channelRead.search_call_again":
    "Not searched: Slack allows it only on a fresh call",
  "agent.conversations.detail.channelRead.search_rate_limited":
    "Search stopped: Slack asked to wait",
  "agent.conversations.detail.channelRead.withheld":
    "Not used: couldn't be confirmed again before posting",
  "agent.conversations.detail.channelRead.answer_late":
    "Not used: the answer could not go out within 10 minutes of the search",
  "agent.conversations.detail.message": "Message received",
  "agent.conversations.detail.noMessage": "This request was not a message",
  "agent.conversations.detail.slackOnlyMessage":
    "This message came from Slack. Read its text in Slack.",
  "agent.conversations.detail.source.web": "Web console",
  "agent.conversations.detail.source.slack": "Slack",
  "agent.conversations.detail.answer": "Agent's answer",
  "agent.conversations.detail.proposalText": "Proposal",
  "agent.conversations.detail.proposal": "Task proposal",
  "agent.conversations.proposal.pending": "Not handled yet",
  "agent.conversations.proposal.effect.proposed": "Proposed",
  "agent.conversations.proposal.effect.open_proposal":
    "Not posted: a proposal is already open",
  "agent.conversations.proposal.effect.open_work":
    "Not posted: work is already open",
  "agent.conversations.proposal.effect.expired_without_new_signal":
    "Not posted: nothing new since a proposal expired",
  "agent.conversations.proposal.effect.rollout_not_on":
    "Not posted: it was not answering in conversations",
  "agent.conversations.proposal.effect.no_thread":
    "Not posted: no thread to post in",
  "agent.conversations.proposal.effect.channel_mention_only":
    "Not posted: the channel does not listen to all messages",
  "agent.conversations.proposal.effect.muted":
    "Not posted: the thread is muted",
  "agent.conversations.proposal.state.open": "Open",
  "agent.conversations.proposal.state.withdrawn":
    "Withdrawn: its message was deleted",
  "agent.conversations.proposal.result.started": "Started",
  "agent.conversations.proposal.result.ignored": "Ignored",
  "agent.conversations.proposal.result.expired": "Expired",
  "agent.conversations.proposal.result.completed": "Completed",
  "agent.conversations.proposal.result.failed": "Failed",
  "agent.conversations.proposal.start": "Start",
  "agent.conversations.proposal.start.started": "Task started.",
  "agent.conversations.proposal.start.already_started": "Already started.",
  "agent.conversations.proposal.start.expired":
    "Expired: past its time, so it did not start.",
  "agent.conversations.proposal.start.refused":
    "It did not start. Slack tells you why.",
  "agent.conversations.proposal.start.unavailable": "It cannot start now.",
  "agent.conversations.proposal.start.unlinked":
    "Link your Slack account to start it.",
  "agent.conversations.detail.body.loading":
    "Loading the message from Slack. Open it again shortly.",
  "agent.conversations.detail.body.not_loaded":
    "The thread is too long to read as far as this message. View it in Slack.",
  "agent.conversations.detail.body.unavailable":
    "The message could not be loaded",
  "agent.conversations.detail.body.deleted":
    "This message was deleted in Slack",
  "agent.conversations.detail.openInSlack": "View in Slack",
  "agent.conversations.detail.close": "Close",
};

export const agentConversationsJa: Record<
  keyof typeof agentConversationsKo,
  string
> = {
  "agent.conversations.title": "最近の会話",
  "agent.conversations.hint":
    "メンションと1対1の会話で答えた記録です。1対1の会話は本人だけに表示されます。",
  "agent.conversations.privateChannels":
    "非公開チャンネルの会話は、そのチャンネルにいる人だけに表示されます。",
  "agent.conversations.forbidden":
    "会話の記録は、ワークスペースオーナー、このエージェントの管理者と担当チームの人だけが見られます。",
  "agent.conversations.dm.title": "1対1の会話",
  "agent.conversations.dm.hint": "ウェブと Slack の DM の両方に適用されます。",
  "agent.conversations.dm.on": "オン",
  "agent.conversations.dm.off": "オフ",
  "agent.conversations.dm.saved": "1対1の会話の設定を保存しました。",
  "agent.conversations.loading": "会話を読み込み中",
  "agent.conversations.empty": "まだ会話はありません",
  "agent.conversations.emptyHint":
    "Slackやウェブでこのエージェントを呼ぶと、会話ターンがここに表示されます。",
  "agent.conversations.initiator.label": "開始した人",
  "agent.conversations.initiator.any": "すべて",
  "agent.conversations.initiator.all": "すべて",
  "agent.conversations.initiator.person": "人",
  "agent.conversations.initiator.agent": "エージェント",
  "agent.conversations.column.started": "開始",
  "agent.conversations.column.requester": "依頼者",
  "agent.conversations.column.outcome": "結果",
  "agent.conversations.column.place": "チャンネル",
  "agent.conversations.column.asked": "メッセージ",
  "agent.conversations.asked.none": "残っているメッセージはありません",
  "agent.conversations.asked.loading": "Slackから読み込み中",
  "agent.conversations.asked.not_loaded": "［詳細］を押すと表示されます",
  "agent.conversations.place.channel": "Slackチャンネル",
  "agent.conversations.place.named": "Slack #{channel}",
  "agent.conversations.place.private": "非公開チャンネル",
  "agent.conversations.endedAt": "終了",
  "agent.conversations.requester.user": "ユーザー {id}",
  "agent.conversations.requester.slack_user": "Slackユーザー",
  "agent.conversations.requester.slack_bot": "Slackボット",
  "agent.conversations.requester.operator": "オペレーター",
  "agent.conversations.requester.unknown": "不明",
  "agent.conversations.decision.reply": "返信",
  "agent.conversations.decision.route_to_task": "作業セッションに引き継ぎ",
  "agent.conversations.decision.spawn_task": "作業セッションを開始",
  "agent.conversations.decision.no_reply": "返信しない",
  "agent.conversations.decision.propose_task": "作業を提案",
  "agent.conversations.decision.propose_routine": "ルーティンの下書き",
  "agent.conversations.decision.introduce": "チャンネルで自己紹介",
  "agent.conversations.decision.report_channel": "見回りでチャンネルを確認",
  "agent.conversations.waiting.retrying": "再試行中",
  "agent.conversations.waiting.late": "回答が遅れています",
  "agent.conversations.state.running": "実行中",
  "agent.conversations.state.decided": "決定済み",
  "agent.conversations.state.no_decision": "決定せずに終了",
  "agent.conversations.state.voided_by_delete": "メッセージ削除で無効",
  "agent.conversations.limit.model_call_limit": "モデル呼び出しの上限",
  "agent.conversations.limit.tool_call_limit": "ツール呼び出しの上限",
  "agent.conversations.limit.time_limit": "時間の上限",
  "agent.conversations.limitBy.runner": "ランタイム",
  "agent.conversations.limitBy.server": "サーバー",
  "agent.conversations.limitReached": "{limit}に到達（{by}）",
  "agent.conversations.refusal.budget":
    "今月の予算上限に達したため、モデルを呼び出せませんでした",
  "agent.conversations.refusal.budget_zero":
    "月間予算がないため、モデルを呼び出しませんでした",
  "agent.conversations.refusal.budgetReserve":
    "この呼び出しの最大見込み費用（{cost}）が予算の残り（{left}）より大きいため、モデルを呼び出しませんでした",
  "agent.conversations.refusal.budgetReserveAsked":
    "今月の予算から、使った金額と実行中の呼び出しが確保した金額を引いた残り（{left}）より、この呼び出しの最大見込み費用（{cost}）が大きいため、モデルを呼び出しませんでした",
  "agent.conversations.refusal.budgetReserveOwnWork":
    "自発的な作業が使える月間予算の{percent}%から、使った金額と実行中の呼び出しが確保した金額を引いた残り（{left}）より、この呼び出しの最大見込み費用（{cost}）が大きいため、モデルを呼び出しませんでした",
  "agent.conversations.refusal.budgetShort":
    "今月の予算は少し残っていますが、1回の呼び出しには足りないため、モデルを呼び出しませんでした",
  "agent.conversations.refusal.budgetHeld":
    "エージェントのほかの作業が今月の残りの予算を確保していたため、モデルを呼び出せませんでした",
  "agent.conversations.refusal.unknown_price_tokens":
    "単価不明のモデルのため（または今月この予算に費用を数えられない呼び出しがあったため）費用を数えられず、モデルを呼び出しませんでした",
  "agent.conversations.noModel": "なし",
  "agent.conversations.tokensIn": "入力 {count}",
  "agent.conversations.tokensOut": "出力 {count}",
  "agent.conversations.unpriced": "未集計の呼び出し {count}件",
  "agent.conversations.slackThread": "Slackスレッド",
  "agent.conversations.taskSession": "スレッドの作業セッション",
  "agent.conversations.details": "詳細",
  "agent.conversations.detailsOf": "{time}に開始した会話ターンの詳細",
  "agent.conversations.withheld": "この会話の内容は参加者だけが見られます",
  "agent.conversations.withheldUnconfirmed":
    "このチャンネルを見られるか確認できなかったため、内容を隠しました",
  "agent.conversations.tool.read_thread": "Slackスレッド",
  "agent.conversations.tool.read_channel_summary": "チャンネルの要約",
  "agent.conversations.tool.read_turns": "過去の会話",
  "agent.conversations.tool.find_work": "エージェントのほかの作業",
  "agent.conversations.tool.list_open_tasks": "開いている作業",
  "agent.conversations.tool.read_task_progress": "スレッドの作業の進捗",
  "agent.conversations.tool.scheduled_work": "予約した仕事",
  "agent.conversations.tool.stop_work": "作業の停止",
  "agent.conversations.tool.list_repositories": "リポジトリ一覧",
  "agent.conversations.tool.read_repository_tree": "リポジトリのフォルダ",
  "agent.conversations.tool.read_repository_file": "リポジトリのファイル",
  "agent.conversations.tool.read_pull_request": "プルリクエスト",
  "agent.conversations.tool.read_ci_status": "CIの状態",
  "agent.conversations.tool.read_ci_log": "CIのログ",
  "agent.conversations.detail.title": "会話の詳細",
  "agent.conversations.detail.description":
    "エージェントが受け取ったメッセージ、判断、返信を表示します。",
  "agent.conversations.detail.usage": "モデルとコスト",
  "agent.conversations.detail.loading": "会話ターンを読み込み中",
  "agent.conversations.detail.reason": "判断の理由",
  "agent.conversations.detail.noReason": "理由は残されていません",
  "agent.conversations.detail.providerRefused":
    "モデル接続に問題があるため、モデルを呼び出せませんでした",
  "agent.conversations.detail.outputBlocked":
    "モデル提供元のコンテンツフィルターが返答を止めました",
  "agent.conversations.detail.requesterNotAllowed":
    "返信の前に確認したところ、依頼した人がこのエージェントを使えなかったため、返信しませんでした",
  "agent.conversations.detail.requesterUnconfirmed":
    "返信の前に依頼した人を確認できなかったため、返信しませんでした",
  "agent.conversations.detail.agentInactive":
    "返信の前に確認したところ、エージェントが一時停止中だったため、返信しませんでした",
  "agent.conversations.detail.channelStopped":
    "返信の前に確認したところ、エージェントを使えないチャンネルだったため、返信しませんでした",
  "agent.conversations.detail.rolloutOff":
    "返信の前に確認したところ、エージェントの会話がオフだったため、返信しませんでした",
  "agent.conversations.detail.turnUnread":
    "このメッセージを読める新しいバージョンのサーバーがなかったため、返信できませんでした",
  "agent.conversations.detail.tools": "読んだ内容",
  "agent.conversations.detail.noTools": "読んだものはありません",
  "agent.conversations.detail.toolsUnknown":
    "記録を始める前のターンのため、わかりません",
  "agent.conversations.detail.repositoryReads": "読んだリポジトリの場所",
  "agent.conversations.detail.noRepositoryReads":
    "このターンはリポジトリを読んでいません",
  "agent.conversations.detail.repositoryRead.tree": "フォルダ",
  "agent.conversations.detail.repositoryRead.file": "ファイル",
  "agent.conversations.detail.repositoryRead.pull_request": "プルリクエスト",
  "agent.conversations.detail.repositoryRead.ci_status": "CIの状態",
  "agent.conversations.detail.repositoryRead.ci_log": "CIのログ",
  "agent.conversations.detail.channelReads": "読んだチャンネル",
  "agent.conversations.detail.channelRead.search": "検索",
  "agent.conversations.detail.channelRead.unnamed": "名前を示さないチャンネル",
  "agent.conversations.detail.channelRead.posts": "メッセージ{count}件",
  "agent.conversations.detail.channelRead.hidden":
    "表示できないチャンネルを読んだ記録がほかに{count}件あります",
  "agent.conversations.detail.channelRead.not_found":
    "呼び出した人が見られるチャンネルに見つかりませんでした",
  "agent.conversations.detail.channelRead.private_elsewhere":
    "チャンネルではほかの非公開チャンネルを読みません",
  "agent.conversations.detail.channelRead.not_in_channel":
    "エージェントがチャンネルにいないため読めませんでした",
  "agent.conversations.detail.channelRead.outsiders_here":
    "返信先に外部の人がいる、または確認できないため読みませんでした",
  "agent.conversations.detail.channelRead.channel_off":
    "エージェントがオフのチャンネルのため読みませんでした",
  "agent.conversations.detail.channelRead.external_shared":
    "ほかの組織と共有されたチャンネルのため読みませんでした",
  "agent.conversations.detail.channelRead.sharing_unconfirmed":
    "共有されているか確認できないため読みませんでした",
  "agent.conversations.detail.channelRead.unavailable":
    "Slackから読めませんでした",
  "agent.conversations.detail.channelRead.search_off":
    "検索がオフか、このターンでは使えないため探しませんでした",
  "agent.conversations.detail.channelRead.search_call_again":
    "Slackが検索を許可する新しい呼び出しがなく探せませんでした",
  "agent.conversations.detail.channelRead.search_rate_limited":
    "Slackから待つよう求められ、それ以上探せませんでした",
  "agent.conversations.detail.channelRead.withheld":
    "投稿前に再確認できなかったため使いませんでした",
  "agent.conversations.detail.channelRead.answer_late":
    "検索から10分以内に回答を投稿できなかったため使いませんでした",
  "agent.conversations.detail.message": "受け取ったメッセージ",
  "agent.conversations.detail.noMessage": "メッセージによる依頼ではありません",
  "agent.conversations.detail.slackOnlyMessage":
    "Slackで受け取ったメッセージです。本文はSlackで見てください。",
  "agent.conversations.detail.source.web": "ウェブコンソール",
  "agent.conversations.detail.source.slack": "Slack",
  "agent.conversations.detail.answer": "エージェントの回答",
  "agent.conversations.detail.proposalText": "提案内容",
  "agent.conversations.detail.proposal": "作業の提案",
  "agent.conversations.proposal.pending": "処理前",
  "agent.conversations.proposal.effect.proposed": "提案済み",
  "agent.conversations.proposal.effect.open_proposal":
    "開いている提案があるため出さず",
  "agent.conversations.proposal.effect.open_work":
    "進行中の作業があるため出さず",
  "agent.conversations.proposal.effect.expired_without_new_signal":
    "期限切れの提案以後に新しい投稿がないため出さず",
  "agent.conversations.proposal.effect.rollout_not_on":
    "会話で答えていない間のため出さず",
  "agent.conversations.proposal.effect.no_thread":
    "投稿するスレッドがないため出さず",
  "agent.conversations.proposal.effect.channel_mention_only":
    "チャンネルの聞き取りが「すべての投稿」ではないため出さず",
  "agent.conversations.proposal.effect.muted":
    "ミュート中のスレッドのため出さず",
  "agent.conversations.proposal.state.open": "受付中",
  "agent.conversations.proposal.state.withdrawn": "元の投稿が削除され取り下げ",
  "agent.conversations.proposal.result.started": "開始済み",
  "agent.conversations.proposal.result.ignored": "無視",
  "agent.conversations.proposal.result.expired": "期限切れ",
  "agent.conversations.proposal.result.completed": "完了",
  "agent.conversations.proposal.result.failed": "失敗",
  "agent.conversations.proposal.start": "開始",
  "agent.conversations.proposal.start.started": "作業を開始しました。",
  "agent.conversations.proposal.start.already_started":
    "すでに開始されています。",
  "agent.conversations.proposal.start.expired":
    "期限切れ: 期限が過ぎたため開始しませんでした。",
  "agent.conversations.proposal.start.refused":
    "開始しませんでした。理由はSlackでお知らせします。",
  "agent.conversations.proposal.start.unavailable": "今は開始できません。",
  "agent.conversations.proposal.start.unlinked":
    "開始するには Slack アカウントの連携が必要です。",
  "agent.conversations.detail.body.loading":
    "Slackからメッセージを読み込み中です。少し後でもう一度開いてください。",
  "agent.conversations.detail.body.not_loaded":
    "スレッドが長く、このメッセージまで読めませんでした。Slackで見てください。",
  "agent.conversations.detail.body.unavailable":
    "メッセージを読み込めませんでした",
  "agent.conversations.detail.body.deleted": "Slackで削除されたメッセージです",
  "agent.conversations.detail.openInSlack": "Slackで見る",
  "agent.conversations.detail.close": "閉じる",
};

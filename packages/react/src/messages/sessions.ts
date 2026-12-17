/**
 * The session module's default messages. The web console spreads them into
 * its own catalogs until its session screens move into this package.
 */
export const sessionsKo = {
  "nav.sessions": "세션",

  "sessions.title": "세션",
  "sessions.intro":
    "내가 만들었거나 나에게 공유된 세션입니다. 세션을 누르면 상태와 이벤트를 봅니다.",
  "sessions.empty": "아직 세션이 없습니다.",
  "sessions.more": "더 보기",
  "sessions.loadingMore": "불러오는 중…",
  "sessions.column.id": "세션",
  "sessions.column.status": "작업 상태",
  "sessions.column.admission": "세션 상태",
  "sessions.column.runtime": "런타임",
  "sessions.column.lastEvent": "최근 이벤트",
  "sessions.column.created": "만든 시각",
  "sessions.tableLabel": "세션 표",
  "sessions.none": "—",

  "sessions.status.queued": "대기 중",
  "sessions.status.running": "작업 중",
  "sessions.status.needs_input": "답변 대기",
  "sessions.status.idle": "쉬는 중",
  "sessions.status.failed": "실패",
  "sessions.status.stopped": "멈춤",
  "sessions.capacityWait": "서버에 빈 곳을 기다리는 중",
  "sessions.slotWait": "작업 자리를 기다리는 중",
  "sessions.slotReturnWait": "자리를 넘겨주고 다시 기다리는 중",
  "sessions.waitPlace": "줄 {place}번째",
  "sessions.waitPlacePast": "줄 {counted}번째 뒤",

  "sessions.admission.active": "열림",
  "sessions.admission.pausing": "일시 정지 중",
  "sessions.admission.paused": "일시 정지됨",
  "sessions.admission.resuming": "복원 중",
  "sessions.admission.stopping": "종료 중",
  "sessions.admission.stopped": "종료됨",
  "sessions.admission.recovery_required": "복구 필요",
  "sessions.admission.closing": "보관 중",
  "sessions.admission.closed": "보관됨",

  "session.tabs.label": "세션 상세",
  "session.id.copy": "세션 ID 복사",
  "session.id.copied": "세션 ID를 복사했습니다.",
  "session.info.agent": "에이전트",
  "session.info.id": "세션 ID",
  "session.agent.none": "에이전트 없음",
  "session.agent.hidden": "볼 수 없는 에이전트",
  "session.agent.archived": "보관됨",
  "session.channel.web": "웹 콘솔",
  "session.channel.api": "API",
  "session.channel.slack": "Slack",
  "session.slackLink": "Slack에서 보기",
  "session.slackLink.newTab": "(새 탭에서 열림)",
  "session.notFound":
    "이 세션을 찾을 수 없습니다. 지워졌거나 볼 권한이 없는 세션입니다.",
  "session.cleanedUp": "이 세션은 {at}에 정리되었습니다.",
  "session.queuedTurns": "대기 중인 작업",

  "session.usage": "사용량",
  "session.usage.unmetered": "과금 없음",
  "session.usage.unknownPrice": "금액 미상 (단가 미상 {count}건)",
  "session.usage.knownAndUnknownPrice": "{amount} + 단가 미상 {count}건",
  "session.usage.adminZeroed":
    "관리자가 0원으로 바꿈: {models} 호출 {count}건, 토큰 {tokens}개는 비용에 들어가지 않습니다",
  "session.usage.unknownPriceNote":
    "단가 미상 호출은 금액을 알 수 없어 비용과 비용 한도에 들어가지 않습니다. 이런 호출이 생기면 이 세션은 모델을 더 부르지 않습니다",
  "session.usage.estimatedCalls":
    "추정 {count}건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
  "session.usage.estimatedCalls.one":
    "추정 {count}건: 응답이 사용량을 알리지 않아 추정으로 센 호출입니다",
  "session.usage.incomplete": "진행 중인 턴이 있어 아직 확정되지 않았습니다",
  "session.usage.unreported":
    "비용을 보고하지 않고 끝난 턴이 있어 실제보다 적을 수 있습니다",
  "session.usage.budgetExceeded": "한도에 도달해 새 턴을 시작하지 않습니다.",
  "session.costOutcome": "이 세션 {cost} → 병합된 PR {count}개",
  "session.costOutcome.one": "이 세션 {cost} → 병합된 PR 1개",
  "session.costOutcome.none": "이 세션 {cost} → 아직 병합된 PR이 없습니다",
  "session.costOutcome.parts": "작업 {work} + 이 세션을 연 대화 {talk}",
  "session.costOutcome.notFinal": "아직 확정되지 않은 비용입니다",

  "session.pending": "답변 대기 요청",
  "session.steps.title": "단계",
  "session.steps.progress": "단계 {current}/{total}",
  "session.steps.count": "단계 {total}개",
  "session.steps.toggle": "단계 목록",
  "session.steps.step": "{number}단계",
  "session.steps.now": "지금 단계",
  "session.steps.state.queued": "대기 중",
  "session.steps.state.running": "진행 중",
  "session.steps.state.approval": "승인 대기",
  "session.steps.state.answer": "답변 대기",
  "session.steps.state.done": "마침",
  "session.steps.state.failed": "실패",
  "session.steps.state.cut_off": "중단됨",
  "session.steps.state.stopped": "멈춤",
  "session.steps.state.went_on": "시간이 길어 이어 감",
  "session.steps.state.unknown": "결과 모름",
  "session.steps.took": "걸린 시간 {duration}",
  "session.steps.since": "시작한 지 {duration}",
  "session.steps.tools": "도구 호출 {count}개",
  "session.steps.toolsAtLeast": "도구 호출 {count}개 이상",
  "session.steps.approvalOf": "승인을 기다리는 도구: {tool}",
  "session.steps.questions": "질문 {count}개에 답을 기다립니다.",
  "session.steps.waitingHint": "대화의 요청에 답하면 이 단계가 이어집니다.",
  "session.steps.cutOff": "작업자가 세션을 놓쳐 이 단계가 중간에 끊겼습니다.",
  "session.steps.blocked": "다음 단계를 시작하지 못합니다.",
  "session.steps.openAgent": "에이전트 설정 열기",
  "session.steps.continue": "이 단계 이어서 하기",
  "session.steps.empty": "아직 단계가 없습니다.",
  "session.context.label": "컨텍스트",
  "session.context.usage": "{percent}% · {tokens}/{max}",
  "session.context.tokens": "{tokens} 토큰",
  "session.context.unknown": "알 수 없음",
  "session.context.warn": "곧 앞부분을 요약합니다.",
  "session.turn.tokens": "토큰 {tokens}",
  "session.turn.tokensUnknown": "토큰 알 수 없음",
  "session.turn.summarized": "앞부분 요약함",
  "session.turn.noRecord": "기록 없음",
  "session.timing.label": "단계별 시간",
  "session.timing.total": "총 {total}",
  "session.timing.longest": "가장 긴 단계: {part} {duration}",
  "session.timing.queued": "대기",
  "session.timing.startup": "시작",
  "session.timing.model": "모델",
  "session.timing.tool": "도구",
  "session.timing.approvalWait": "승인 대기",
  "session.timing.finishing": "마무리",
  "session.blocked.contextGap":
    "체크포인트가 덮지 못한 턴이 있어 복구 결정을 기다립니다.",
  "session.blocked.catalogMismatch":
    "모델 연결이나 저장소 설정이 바뀌어 실행할 수 없습니다.",
  "session.blocked.noWorkerImage":
    "이 엔진의 작업 이미지가 모두 내려져 실행할 수 없습니다.",
  "session.blocked.restoreFailed": "체크포인트에서 복원하지 못했습니다.",
  "session.blocked.startupFailed": "작업 환경을 시작하지 못했습니다.",
  "session.blocked.retrying": "잠시 뒤 다시 시도합니다.",
  "session.blocked.reopening":
    "작업을 다시 여는 중입니다. 보낸 입력은 대기열에서 기다립니다.",
  "session.blocked.needsDecision": "관리자의 복구 결정을 기다립니다.",
  "session.blocked.transcriptLimit":
    "대화 기록이 한도를 넘어 새 턴을 받지 않습니다.",
  "session.blocked.variableRefused":
    "에이전트가 쓰는 변수를 받을 수 없어 실행할 수 없습니다.",
  "session.blocked.sourceDeleted":
    "원본 Slack 메시지가 지워져 세션이 멈췄습니다.",
  "session.checkpointHeld.tooLarge":
    "작업 공간이 체크포인트 저장본 상한을 넘어 저장하지 못했습니다. 저장할 때까지 이 세션이 작업 자리를 계속 씁니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀립니다. 커밋은 256 MiB까지만 저장되므로, 큰 파일을 커밋했다면 그 커밋도 되돌려야 합니다.",
  "session.checkpointHeld.failed":
    "작업 공간을 체크포인트에 저장하지 못했습니다. 저장할 때까지 이 세션이 작업 자리를 계속 씁니다.",
  "session.progress.tools": "도구 호출 {count}",
  "session.progress.toolsAtLeast": "도구 호출 {count}+",
  "session.progress.time": "시간 {duration}",
  "session.needsInput.title": "내 입력이 필요합니다",
  "session.needsInput.approvals": "승인 {count}건",
  "session.needsInput.questions": "질문 {count}건",
  "session.needsInput.show": "요청 보기",
  "session.pending.empty": "답을 기다리는 요청이 없습니다.",
  "session.pending.permission": "권한 요청: {tool}",
  "action.tool.runCommand": "명령 실행",
  "action.tool.editFile": "파일 수정",
  "action.tool.writeFile": "파일 쓰기",
  "action.tool.readFile": "파일 읽기",
  "action.tool.findFiles": "파일 찾기",
  "action.tool.searchContents": "내용 찾기",
  "action.tool.readWebPage": "웹 페이지 읽기",
  "action.tool.searchWeb": "웹 검색",
  "action.tool.requestPush": "push 요청",
  "action.tool.openPullRequest": "PR 열기",
  "action.tool.updatePullRequest": "PR 고치기",
  "action.tool.commentPullRequest": "PR에 댓글",
  "action.tool.closePullRequest": "PR 닫기",
  "action.tool.reopenPullRequest": "PR 다시 열기",
  "action.tool.attachRepository": "저장소 붙이기",
  "action.tool.useTool": "{tool} 도구 사용",
  "action.tool.useMcpTool": "{server}의 {tool} 도구 사용",
  "session.pending.question": "질문",
  "session.pending.expires": "{at}까지",
  "session.pending.expired": "만료되어 더 이상 답할 수 없습니다.",
  "session.pending.closed": "취소됨",
  "session.pending.closedEmergencyStop": "에이전트가 긴급 정지되어 취소됨",
  "session.pending.parked":
    "답을 기다리며 일시 정지했습니다. 답이 없으면 {at}에 거절로 보고, 작업은 열려 있어 {continue}",
  "session.pending.parkExpired":
    "답이 없어 거절로 보고 작업을 이어서 진행합니다. 작업은 열려 있어 {continue}",
  "session.pending.parkedHeld":
    "답을 기다리며 일시 정지했습니다. {at}까지 답하면 이어 갑니다.",
  "session.pending.expiredHeld":
    "기한이 지나 일시 정지했습니다. 지금 답하면 이어 갑니다.",
  "session.pending.parkExpiredHeld":
    "답이 없어 요청이 만료되었습니다. 세션은 누군가 다시 시작할 때까지 멈춰 있습니다.",
  "session.pending.continueThread": "같은 스레드에서 이어 말하면 이어 갑니다.",
  "session.pending.continueSession": "세션에서 이어 말하면 이어 갑니다.",
  "session.answer.input": "요청 내용 보기",
  "session.answer.allow": "승인",
  "session.answer.deny": "거부",
  "session.answer.allowFor": "승인: {tool} · {session}",
  "session.answer.denyFor": "거부: {tool} · {session}",
  "session.pending.approval": "승인 대기",
  "session.pending.classifierBlocked": "자동 모드가 막은 도구 사용입니다",
  "session.pending.classifierUnavailable":
    "자동 모드가 판단하지 못한 도구 사용입니다",
  "session.pending.classifierReason": "자동 모드가 든 이유: {reason}",
  "session.pending.classifierUnavailableReason":
    "자동 모드의 분류기를 쓸 수 없어 판정하지 못했습니다.",
  "session.pending.classifierOnce":
    "승인하면 에이전트가 이번 턴에 같은 호출을 한 번 다시 실행할 수 있습니다.",
  "session.chat.tools": "도구 호출 {count}개",
  "session.chat.tools.one": "도구 호출 1개",
  "session.chat.agent": "에이전트",
  "session.chat.egressDenied": "막은 주소: {destination} (허용 목록에 없음)",
  "session.preview": "미리보기",
  "session.sourceDeleted": "Slack에서 삭제됨",
  "session.chat.running": "실행 중",
  "session.chat.failed": "실패",
  "session.chat.notRun": "실행 안 함",
  "session.chat.workspaceQuotaExceeded":
    "작업 공간이 한도를 넘어 이 요청을 멈췄습니다. 파일을 줄인 뒤 다시 요청해 주세요.",
  "session.chat.input": "입력",
  "session.chat.result": "결과",
  "session.info.channel": "채널",
  "session.info.started": "시작 시각",
  "session.info.tokens": "토큰",
  "session.share.title": "공유 범위",
  "session.share.private": "나만 보기",
  "session.share.privateCreator": "만든 사람만 보기",
  "session.share.privateChannel": "비공개 채널의 지금 멤버",
  "session.share.people": "지정한 사람 {count}명",
  "session.share.team": "지정한 팀 {count}개",
  "session.share.workspace": "팀이 보기(워크스페이스 모두)",
  "session.share.workspaceLimited": "팀이 보기(이 에이전트의 팀 사람)",
  "session.share.failed": "공유 범위를 확인하지 못했습니다.",
  "session.share.retry": "다시 시도",
  "session.release.title": "이 세션이 쓰는 설정",
  "session.release.notActive": "지금 설정 아님",
  "session.release.unapplied.engineChanged":
    "새 설정을 적용하지 못함: 엔진이 다름",
  "session.release.unapplied.connectionMissing":
    "새 설정을 적용하지 못함: 모델 연결이 꺼졌거나 없음",
  "session.release.unapplied.modelRemoved":
    "새 설정을 적용하지 못함: 모델이 연결의 사용할 모델에서 빠짐",
  "session.release.unapplied.runtimeUnshipped":
    "새 설정을 적용하지 못함: worker 이미지에 그 런타임 버전이 없음",
  "session.release.unapplied.credentialUnbound":
    "새 설정을 적용하지 못함: 자격 증명이 에이전트에 연결되지 않음",
  "session.release.unapplied.callerLimited":
    "새 설정을 적용하지 못함: 세션을 시작한 사람이나 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정을 막음",
  "session.release.unapplied.specUnverified":
    "새 설정을 적용하지 못함: 설정을 확인하지 못함",
  "session.release.unapplied.skillsUnresolved":
    "새 설정을 적용하지 못함: 스킬을 실을 수 없음",
  "session.controls.title": "세션 조작",
  "session.tabs.chat": "대화",
  "session.tabs.outputs": "성과물",
  "session.tabs.outputs.count": "{count}개",
  "session.tabs.outputs.refused": "{count}개, GitHub 거절 있음",
  "session.tabs.outputs.refusedUncounted": "GitHub 거절 있음",
  "session.composer.placeholder": "메시지를 입력하세요",
  "session.answer.notAnswerer":
    "이 요청을 시킨 사람, 에이전트 관리자, 워크스페이스 어드민만 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만, DM에서는 시킨 사람만 답합니다.",
  "session.answer.denyReason": "거부하는 이유 (선택)",
  "session.answer.denySubmit": "거부 보내기",
  "session.answer.cancel": "취소",
  "session.answer.freeText": "직접 적기",
  "session.answer.unanswered": "하나를 고르거나 답을 적어 주세요.",
  "session.answer.submit": "답 보내기",
  "session.answer.open": "답하기",
  "session.answer.sent": "답을 보냈습니다.",
  "session.answer.sentRefused":
    "답을 보냈지만 멈춰 있던 턴은 이어지지 않았습니다. {reason}",
  "session.control.sentRefused":
    "요청은 받았지만 멈춰 있던 턴은 이어지지 않았습니다. {reason}",
  "session.callerLimited.repository":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없습니다",
  "session.callerLimited.credential":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 에이전트의 자격 설정을 쓸 수 없습니다",
  "session.callerLimited.mcp_server":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없습니다",
  "session.callerLimited.tool":
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션이 쓰는 도구를 쓸 수 없습니다",

  "session.control": "세션 제어",
  "session.control.interrupt": "지금 턴 멈추기",
  "session.control.pause": "일시 정지",
  "session.control.resume": "다시 시작",
  "session.control.terminate": "세션 종료",
  "session.control.terminate.title": "세션을 종료할까요?",
  "session.control.terminate.consequence":
    "기다리는 메시지와 요청이 취소되고 실행이 강제로 멈춥니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다. 나중에 마지막 체크포인트에서 다시 시작할 수 있습니다.",
  "session.control.terminate.consequence.recovery":
    "세션이 닫히고 다시 열 수 없습니다. 기다리는 메시지와 요청이 취소됩니다. 결과를 알 수 없는 턴은 그대로 남고, 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
  "session.control.terminate.confirm": "종료",
  "session.control.restart": "새로 시작",
  "session.control.restart.title": "앞 대화를 잊고 새로 시작할까요?",
  "session.control.restart.consequence":
    "하던 턴을 멈추고 기다리는 메시지와 요청을 처리하지 않습니다. 다음 메시지부터 앞 대화를 이어받지 않습니다. 작업 파일은 커밋하지 않은 것까지 그대로 둡니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
  "session.control.restart.confirm": "새로 시작",
  "session.control.restart.done":
    "새로 시작했습니다. 앞 대화는 이어받지 않고, 작업 파일은 그대로입니다. 할 일을 다시 보내 주세요.",
  "session.control.cancel": "취소",
  "session.control.sent":
    "요청을 보냈습니다. 바뀐 상태는 제목 옆 배지에 보입니다.",

  "session.composer.label": "다음 지시",
  "session.composer.send": "보내기",
  "session.composer.hint":
    "Enter로 보내고 Shift+Enter로 줄을 바꿉니다. 지금 턴이 끝나면 다음 턴으로 이어집니다.",
  "session.composer.hintParked":
    "Enter로 보내고 Shift+Enter로 줄을 바꿉니다. 세션이 답을 기다리며 일시 정지했습니다. 요청에 답하면 그 답을 먼저 반영한 뒤 이 메시지를 처리합니다.",
  "session.composer.queued": "기다리는 메시지",
  "session.composer.inactive": "진행 중인 세션만 메시지를 받습니다.",
  "session.composer.adminStopped":
    "관리자가 종료한 세션이라 재개할 수 없습니다. 이어서 하려면 이 에이전트로 새 세션을 여세요.",
  "session.composer.sent": "메시지를 보냈습니다.",
  "session.wait.queued": "앞선 요청을 처리하고 있습니다.",

  "session.command.refused": "요청이 거절되었습니다.",
  "session.refused.REQUEST_EXPIRED":
    "이미 답했거나 만료되었거나 닫힌 요청입니다.",
  "session.refused.note.answer_too_long":
    "이 글까지 더하면 에이전트에게 보낼 답이 너무 길어져 받지 않았습니다. 요청은 아직 열려 있습니다. 글을 줄여 다시 보내 주세요.",
  "session.refused.REQUEST_STALE":
    "세션이 그새 다음으로 넘어가 이 요청은 더 이상 유효하지 않습니다.",
  "session.refused.TURN_NOT_STARTED":
    "이 턴은 아직 시작 전이라 멈출 것이 없습니다.",
  "session.refused.REVISION_CONFLICT":
    "그새 세션 상태가 바뀌었습니다. 바뀐 상태를 보고 다시 시도하세요.",
  "session.refused.PAUSE_COMMITTING":
    "일시 정지를 확정하는 중이라 지금은 취소할 수 없습니다. 멈춘 뒤 다시 시작하세요.",
  "session.refused.CHECKPOINT_UNAVAILABLE":
    "이어갈 저장 지점이 없거나 저장이 멈춰 처리하지 못했습니다 — 세션 상세의 안내를 확인하세요.",
  "session.refused.SESSION_PAUSED": "일시 정지된 세션입니다.",
  "session.refused.SESSION_RESUMING": "다시 시작하는 중인 세션입니다.",
  "session.refused.SESSION_STOPPED": "종료된 세션입니다.",
  "session.refused.SESSION_CLOSED": "닫힌 세션입니다.",
  "session.refused.RECOVERY_REQUIRED":
    "복구 결정이 필요한 세션이라 지금은 할 수 없습니다.",

  "inbox.title": "답변 대기",
  "inbox.count": "답을 기다리는 세션 {count}개",
  "inbox.countMore": "답을 기다리는 세션 {count}개 이상",
  "inbox.empty": "답을 기다리는 세션이 없습니다.",
  "inbox.loading": "답을 기다리는 세션을 불러오는 중",
  "inbox.open": "세션 열기",
  "inbox.waited": "{minutes}분째 대기",
  "inbox.parked": "일시 정지",
  "inbox.answerBy": "{at}까지 답할 수 있음",

  "session.events": "이벤트",
  "session.events.empty": "아직 이벤트가 없습니다.",
  "session.events.connecting": "이벤트에 연결하는 중…",
  "session.events.closed":
    "이벤트 연결이 끊겼습니다. 새로고침하면 다시 연결합니다.",
  "session.events.ended": "이벤트 연결이 끊겼습니다.",
  "session.events.reconnecting": "이벤트 연결이 끊겼습니다. 다시 연결하는 중…",
  "session.events.reconnect": "다시 연결",
  "session.events.resting": "실시간 쉬는 중",
  "session.events.restingHint":
    "열린 탭이 많아, 한동안 새 소식이 없던 이 탭의 실시간 연결을 쉬고 있습니다. 이어 받기를 누르거나 이 탭에 입력하면 다시 이어집니다.",
  "session.events.catchUp": "이어 받기",
  "session.events.resuming": "이어 받는 중",
  "session.events.prompt": "지시",
  "session.events.more": "더 보기",
  "session.events.less": "접기",
  "session.events.table": "표",
  "session.events.newTab": "(새 탭에서 열림)",
  "session.events.newer": "새 메시지",
  "inbox.why.started": "내가 시작한 세션",
  "inbox.why.shared": "공유받은 세션",
  "inbox.why.administered": "내가 관리하는 에이전트",

  "session.event.kind.status": "상태",
  "session.event.kind.system": "시스템",
  "session.event.kind.internal": "내부",
  "session.event.kind.thinking": "생각",
  "session.event.kind.assistant": "응답",
  "session.event.kind.toolUse": "도구 호출",
  "session.event.kind.toolResult": "도구 결과",
  "session.event.kind.permission": "권한 요청",
  "session.event.kind.question": "질문",
  "session.event.kind.result": "턴 끝",
  "session.event.kind.error": "오류",
  "session.event.error.modelNotAllowed":
    "{model}이(가) 연결의 모델 목록에서 제외되어 이 세션의 모델 요청이 차단되었습니다. 관리자에게 모델 목록 복원을 요청하거나, 다른 모델로 새 세션을 시작하세요.",
  "session.event.error.modelRemoved":
    "이 세션이 쓰던 모델 {model}이(가) 연결 {connection}의 사용할 모델에서 빠져 멈췄습니다. 보낸 메시지는 지워지지 않고 기다립니다. 관리자가 워크스페이스 설정 > 에이전트 연결 > 모델 연결에서 그 모델을 다시 켠 뒤, 메시지를 한 번 더 보내야 기다리던 메시지부터 이어서 실행됩니다. 에이전트의 모델을 다른 모델로 바꿔 저장했을 때도 메시지를 한 번 더 보내면 새 모델로 이어서 실행됩니다.",
  "session.event.error.budgetAccountUser":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeam":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일(UTC)에 풀리며, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountUserZoned":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeamZoned":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. 다음 달 1일({zone})에 풀리며, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountUserDated":
    "요청한 사람의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀립니다.",
  "session.event.error.budgetAccountTeamDated":
    "에이전트 팀의 이번 달 예산 한도에 닿아 모델을 부르지 못했습니다. {date}({zone})에 풀리며, 그 전에는 워크스페이스 관리자가 한도를 올리면 풀립니다.",
  "session.event.error.budgetReserve":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산 기준을 넘어 모델을 부르지 않았습니다.",
  "session.event.error.sessionSpend":
    "이번 호출의 예상 사용량을 더하면 이 세션의 비용 또는 토큰 한도를 넘어 모델을 부르지 못했습니다. 관리자가 실행 설정의 '세션 비용 한도 (USD)'나 '세션 토큰 한도'를 올리면 풀립니다.",
  "session.event.error.sessionUnknownPriceTokens":
    "비용을 셀 수 없어 모델을 부르지 않았습니다. 요청한 모델에 이 호출에 맞는 단가가 없거나, 이 세션의 앞선 호출 중 비용을 셀 수 없는 호출이 있었기 때문입니다(앞선 호출 때문이면 이 세션에서는 모델을 더 부르지 않습니다). 단가를 아는 모델로 새 세션을 시작하세요. 과금하지 않는 자체 호스팅 모델이면 워크스페이스 어드민이 설정 > 에이전트 연결 > 모델 연결에서 사설망 주소로 연결을 추가해 쓸 수 있습니다. 사설망 연결에서 단가표에 없는 모델은 0원으로 셉니다.",
  "session.event.noCapacity":
    "자리가 없어 시작하지 못했습니다. 기다리던 입력은 실패했습니다.",
  "session.event.noCapacityPaused":
    "자리가 없어 다시 시작하지 못했습니다. 세션은 일시 정지 상태로 두었습니다.",
  "session.event.workerOwnershipLost":
    "작업이 중간에 끊겼습니다. 서버 연결이 잠시 끊겼습니다. 마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.",
  "session.event.workerGone": "하던 턴이 끊겼습니다.",
  "session.event.workerGoneNote":
    "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
  "session.event.storageUnavailable":
    "저장 서버에 닿지 못해 이 요청이 멈췄습니다. 이 요청에서 바뀐 파일은 저장되지 않았습니다.",
  "session.event.cutTurnRetrying": "하던 턴이 끊겨 다시 시도합니다.",
  "session.event.cutTurnGaveUp":
    "하던 턴이 끊겨 다시 시도했지만 이어 가지 못했습니다.",
  "session.event.emergencyStopped":
    "관리자가 에이전트를 긴급 정지해 이 턴이 멈췄습니다. 다시 켜진 뒤 세션이 일시 정지돼 있으면 [다시 시작]으로 이어 가고, 아니면 바로 새 글을 보낼 수 있습니다.",
  "session.status.ownershipLost": "중단됨",
  "session.status.reopening": "다시 여는 중",
  "session.chat.continue": "이어서 하기",
  "session.recovery.abandon": "이 턴을 버리고 이어 가기",
  "session.recovery.abandon.hint":
    "마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.",
  "session.recovery.startFresh": "새 문맥으로 계속",
  "session.recovery.startFresh.hint": "이전 대화 문맥이 빠집니다.",
  "session.recovery.retryRestore": "복원 다시 시도",
  "session.recovery.retryRestore.hint":
    "같은 체크포인트로 다시 복원합니다. 복원을 막던 원인을 고친 뒤에 누르세요.",
  "session.event.error.modelConnectionRemoved":
    "{model}을(를) 쓰던 모델 연결이 꺼지거나 없어져 이 세션의 모델 요청이 차단되었습니다. 관리자에게 연결 복원을 요청하거나, 다른 연결을 쓰는 설정으로 새 세션을 시작하세요.",
  "session.event.modelMigrated":
    "{from}이(가) 허용 목록에서 빠져 같은 시리즈의 {to}(으)로 옮겼습니다. 다음 턴부터 {to}(으)로 실행됩니다.",
  "session.event.agentReleaseChanged":
    "에이전트의 설정이 바뀌었습니다. 이 턴부터 새 설정으로 실행됩니다.",
  "session.event.agentReleaseChangedModel":
    "에이전트의 설정이 바뀌었습니다. 이 턴부터 새 설정으로 실행됩니다. 모델: {from} → {to}",
  "session.event.workerImageReplaced":
    "worker 이미지 {from}이(가) 철회되어 {to}(으)로 띄웁니다.",
  "session.event.checkpointRestoreFallback":
    "마지막 체크포인트를 복원하지 못해 그 전 체크포인트에서 이어 갑니다. 그 뒤에 바뀐 파일과 대화 문맥은 되살리지 못했습니다.",
  "session.event.workspacePathsNotRestored":
    "체크포인트에서 작업 공간을 되살리면서 .gitignore로 빠진 경로 {count}개는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: {paths}",
  "session.event.workspacePathsNotRestoredUnnamed":
    "체크포인트에서 작업 공간을 되살리면서 .gitignore로 빠진 경로는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: 보일 수 없는 이름의 파일 {count}개",
  "session.event.workspacePathsNotRestoredUnnamed.one":
    "체크포인트에서 작업 공간을 되살리면서 .gitignore로 빠진 경로는 되살리지 않았습니다. 필요하면 다시 만들어야 합니다: 보일 수 없는 이름의 파일 {count}개",
  "session.event.phase.interrupting": "멈추는 중",
  "session.event.phase.engine_stopped": "엔진이 멈춤",
  "session.event.approvalCheckpointFailed.capture_failed":
    "이 승인 대기의 체크포인트를 찍지 못했습니다. 뒤에 찍힌 체크포인트가 이 요청을 덮지 않으면, 답하기 전에 실행이 끊길 때 이 요청은 이어 갈 수 없습니다.",
  "session.event.approvalCheckpointFailed.capture_timed_out":
    "이 승인 대기의 체크포인트를 정해진 시간 안에 찍지 못했습니다. 뒤에 찍힌 체크포인트가 이 요청을 덮지 않으면, 답하기 전에 실행이 끊길 때 이 요청은 이어 갈 수 없습니다.",
  "session.event.approvalCheckpointFailed.verification_failed":
    "이 승인 대기의 체크포인트를 검증하지 못해 남기지 않았습니다. 뒤에 찍힌 체크포인트가 이 요청을 덮지 않으면, 답하기 전에 실행이 끊길 때 이 요청은 이어 갈 수 없습니다.",
  "session.event.repositoryRestoreFailed":
    "붙인 저장소 {repository}을(를) 이 세션이 기록한 commit {commit}(으)로 다시 받지 못해 붙이지 않았습니다. 에이전트가 다시 붙이면 브랜치의 지금 끝을 받습니다.",
  "session.event.backgroundTasksStopped":
    "쉬는 동안 배경 작업을 멈췄습니다: {commands}. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.backgroundTasksStopped.seatHandover":
    "작업 자리가 모두 차서, 기다리는 사람에게 자리를 넘기려고 배경 작업을 멈췄습니다: {commands}. 대화와 파일은 그대로입니다. 다시 필요하면 띄워 달라고 요청해 주세요.",
  "session.event.catalogMcpSkipped": "없어진 카탈로그 MCP {server}은 건너뜀",
  "session.event.noApprover":
    "이 요청을 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자를 지정해 주세요.",
  "session.event.inputWaitParked":
    "답을 기다리는 동안 작업을 멈췄습니다. 요청에 답하면 이어 갑니다.",
  "session.event.inputWaitExpired":
    "요청에 답이 없어 만료되었고, 거절로 처리했습니다.",
  "session.event.inputWaitHeld":
    "기한이 지나 일시 정지했습니다. 카드에 답하면 이어 가고, 답하지 않고 메시지를 보내거나 다시 시작하면 그 요청은 거절로 처리합니다.",
  "session.event.heavyTokenUsePaused":
    "토큰을 많이 써서 일시 정지했습니다. 계속하려면 메시지를 남겨 주세요.",
  "session.event.noApproverChannel":
    "이 요청을 승인할 수 있는 사람이 이 채널에 없어 진행하지 않았습니다. 에이전트 관리자가 이 채널에 참여하고 Slack 계정을 연결하게 해 주세요.",
  "session.event.init": "세션 시작",
  "session.event.vcsChanged": "작업 트리 변경",
  "session.event.thinkingTokens": "생각 중 ({count})",
  "session.event.thought": "생각함",
  "session.event.toolResult": "{tool} 결과",
  "session.event.toolResult.unknown": "도구 결과",
  "session.event.toolResult.ok": "성공",
  "session.event.toolResult.error": "오류",
  "session.event.toolResult.lines": "{count}줄",
  "session.event.result.success": "턴 완료",
  "session.event.result.other": "턴 끝남({subtype})",
  "session.event.result.tokens": "토큰 {count}",
} as const;

export const sessionsEn: Record<keyof typeof sessionsKo, string> = {
  "nav.sessions": "Sessions",

  "sessions.title": "Sessions",
  "sessions.intro":
    "Sessions you started or that are shared with you. Open one to see its status and events.",
  "sessions.empty": "No sessions yet.",
  "sessions.more": "Show more",
  "sessions.loadingMore": "Loading…",
  "sessions.column.id": "Session",
  "sessions.column.status": "Work status",
  "sessions.column.admission": "Session state",
  "sessions.column.runtime": "Runtime",
  "sessions.column.lastEvent": "Last event",
  "sessions.column.created": "Created",
  "sessions.tableLabel": "Sessions table",
  "sessions.none": "—",

  "sessions.status.queued": "Queued",
  "sessions.status.running": "Working",
  "sessions.status.needs_input": "Waiting for an answer",
  "sessions.status.idle": "Idle",
  "sessions.status.failed": "Failed",
  "sessions.status.stopped": "Stopped",
  "sessions.capacityWait": "Waiting for free server capacity",
  "sessions.slotWait": "Waiting for a work slot",
  "sessions.slotReturnWait": "Gave its slot to other work, waiting again",
  "sessions.waitPlace": "{place} in line",
  "sessions.waitPlacePast": "past {counted} in line",

  "sessions.admission.active": "Open",
  "sessions.admission.pausing": "Pausing",
  "sessions.admission.paused": "Paused",
  "sessions.admission.resuming": "Resuming",
  "sessions.admission.stopping": "Ending",
  "sessions.admission.stopped": "Ended",
  "sessions.admission.recovery_required": "Needs recovery",
  "sessions.admission.closing": "Archiving",
  "sessions.admission.closed": "Archived",

  "session.tabs.label": "Session detail",
  "session.id.copy": "Copy session ID",
  "session.id.copied": "Copied the session ID.",
  "session.info.agent": "Agent",
  "session.info.id": "Session ID",
  "session.agent.none": "No agent",
  "session.agent.hidden": "Agent you can't view",
  "session.agent.archived": "Archived",
  "session.channel.web": "Web console",
  "session.channel.api": "API",
  "session.channel.slack": "Slack",
  "session.slackLink": "View in Slack",
  "session.slackLink.newTab": "(opens in a new tab)",
  "session.notFound":
    "This session cannot be found. It was removed, or you may not see it.",
  "session.cleanedUp": "This session was cleaned up on {at}.",
  "session.queuedTurns": "Queued turns",

  "session.usage": "Usage",
  "session.usage.unmetered": "Not billed",
  "session.usage.unknownPrice":
    "Cost unknown (calls of unknown price: {count})",
  "session.usage.knownAndUnknownPrice":
    "{amount} + calls of unknown price: {count}",
  "session.usage.adminZeroed":
    "Set to no cost by an admin: {count} calls to {models}, {tokens} tokens, not in the cost",
  "session.usage.unknownPriceNote":
    "The cost of calls of unknown price is not known, so it is in neither the cost nor the cost limit. Once there is one, this session calls no further model",
  "session.usage.estimatedCalls":
    "Estimated: {count} calls whose answer did not say what they used",
  "session.usage.estimatedCalls.one":
    "Estimated: {count} call whose answer did not say what it used",
  "session.usage.incomplete": "Not final while a turn is still running",
  "session.usage.unreported":
    "A turn ended without reporting its cost, so the real total may be higher",
  "session.usage.budgetExceeded": "A limit was reached, so no new turn starts.",
  "session.costOutcome": "This session {cost} → {count} merged pull requests",
  "session.costOutcome.one": "This session {cost} → 1 merged pull request",
  "session.costOutcome.none":
    "This session {cost} → no merged pull request yet",
  "session.costOutcome.parts":
    "Work {work} + the conversation that opened it {talk}",
  "session.costOutcome.notFinal": "This cost is not final yet",

  "session.pending": "Requests waiting for an answer",
  "session.steps.title": "Steps",
  "session.steps.progress": "Step {current}/{total}",
  "session.steps.count": "{total} steps",
  "session.steps.toggle": "Step list",
  "session.steps.step": "Step {number}",
  "session.steps.now": "Current step",
  "session.steps.state.queued": "Queued",
  "session.steps.state.running": "In progress",
  "session.steps.state.approval": "Awaiting approval",
  "session.steps.state.answer": "Awaiting answer",
  "session.steps.state.done": "Done",
  "session.steps.state.failed": "Failed",
  "session.steps.state.cut_off": "Cut off",
  "session.steps.state.stopped": "Stopped",
  "session.steps.state.went_on": "Carried on after a long run",
  "session.steps.state.unknown": "Outcome unknown",
  "session.steps.took": "Took {duration}",
  "session.steps.since": "Started {duration} ago",
  "session.steps.tools": "{count} tool calls",
  "session.steps.toolsAtLeast": "{count} or more tool calls",
  "session.steps.approvalOf": "Tool awaiting approval: {tool}",
  "session.steps.questions": "Waiting for answers to {count} questions.",
  "session.steps.waitingHint":
    "Answer the request in the chat and this step goes on.",
  "session.steps.cutOff":
    "The worker lost the session, so this step was cut off partway.",
  "session.steps.blocked": "The next step cannot start.",
  "session.steps.openAgent": "Open agent settings",
  "session.steps.continue": "Continue this step",
  "session.steps.empty": "No steps yet.",
  "session.context.label": "Context",
  "session.context.usage": "{percent}% · {tokens}/{max}",
  "session.context.tokens": "{tokens} tokens",
  "session.context.unknown": "Unknown",
  "session.context.warn": "The earlier part will be summarized soon.",
  "session.turn.tokens": "{tokens} tokens",
  "session.turn.tokensUnknown": "Tokens unknown",
  "session.turn.summarized": "Earlier part summarized",
  "session.turn.noRecord": "Not recorded",
  "session.timing.label": "Time by phase",
  "session.timing.total": "Total {total}",
  "session.timing.longest": "Longest phase: {part} {duration}",
  "session.timing.queued": "Queued",
  "session.timing.startup": "Startup",
  "session.timing.model": "Model",
  "session.timing.tool": "Tools",
  "session.timing.approvalWait": "Approval wait",
  "session.timing.finishing": "Finishing",
  "session.blocked.contextGap":
    "A turn ran that no checkpoint covers, so the session waits for a recovery decision.",
  "session.blocked.catalogMismatch":
    "Its model connection or repository settings changed, so it cannot run.",
  "session.blocked.noWorkerImage":
    "Every worker image for this engine was withdrawn, so it cannot run.",
  "session.blocked.restoreFailed":
    "The session could not be restored from its checkpoint.",
  "session.blocked.startupFailed": "The work environment could not start.",
  "session.blocked.retrying": "It will try again shortly.",
  "session.blocked.reopening":
    "Reopening the work. Messages you sent wait in the queue.",
  "session.blocked.needsDecision":
    "It waits for an administrator's recovery decision.",
  "session.blocked.transcriptLimit":
    "The conversation record is over its limit, so no new turn is taken.",
  "session.blocked.variableRefused":
    "A variable the agent uses cannot be given to it, so it cannot run.",
  "session.blocked.sourceDeleted":
    "The Slack message it came from was deleted, so the session stopped.",
  "session.checkpointHeld.tooLarge":
    "The workspace is over the checkpoint storage limit, so it could not be saved. Until it is, this session keeps holding its place to run. Delete large files or move them out of the workspace to free it. Commits are saved only up to 256 MiB, so a commit that added a large file has to be undone too.",
  "session.checkpointHeld.failed":
    "The workspace could not be saved to a checkpoint. Until it is, this session keeps holding its place to run.",
  "session.progress.tools": "Tool calls {count}",
  "session.progress.toolsAtLeast": "Tool calls {count}+",
  "session.progress.time": "Time {duration}",
  "session.needsInput.title": "Your input is needed",
  "session.needsInput.approvals": "{count} approvals",
  "session.needsInput.questions": "{count} questions",
  "session.needsInput.show": "View requests",
  "session.pending.empty": "Nothing is waiting for an answer.",
  "session.pending.permission": "Permission request: {tool}",
  "action.tool.runCommand": "Run a command",
  "action.tool.editFile": "Edit a file",
  "action.tool.writeFile": "Write a file",
  "action.tool.readFile": "Read a file",
  "action.tool.findFiles": "Find files",
  "action.tool.searchContents": "Search contents",
  "action.tool.readWebPage": "Read a web page",
  "action.tool.searchWeb": "Search the web",
  "action.tool.requestPush": "Request a push",
  "action.tool.openPullRequest": "Open a PR",
  "action.tool.updatePullRequest": "Update a PR",
  "action.tool.commentPullRequest": "Comment on a PR",
  "action.tool.closePullRequest": "Close a PR",
  "action.tool.reopenPullRequest": "Reopen a PR",
  "action.tool.attachRepository": "Attach a repository",
  "action.tool.useTool": "Use the {tool} tool",
  "action.tool.useMcpTool": "Use the {tool} tool of {server}",
  "session.pending.question": "Question",
  "session.pending.expires": "Expires {at}",
  "session.pending.expired":
    "This request has expired and can no longer be answered.",
  "session.pending.closed": "Cancelled",
  "session.pending.closedEmergencyStop":
    "Cancelled because the agent was emergency-stopped",
  "session.pending.parked":
    "Paused while waiting for an answer. With no answer by {at}, it counts as declined; the task stays open, and {continue}",
  "session.pending.parkExpired":
    "Nobody answered, so it counts as declined and the task carries on. The task stays open, and {continue}",
  "session.pending.parkedHeld":
    "Paused while waiting for an answer. An answer by {at} carries it on.",
  "session.pending.expiredHeld":
    "Paused because the deadline passed. Answer now to carry it on.",
  "session.pending.parkExpiredHeld":
    "Nobody answered, so the request expired. The session stays paused until someone resumes it.",
  "session.pending.continueThread":
    "you can carry on by writing in the same thread.",
  "session.pending.continueSession":
    "you can carry on by writing in the session.",
  "session.answer.input": "Show request",
  "session.answer.allow": "Allow",
  "session.answer.deny": "Deny",
  "session.answer.allowFor": "Allow: {tool} · {session}",
  "session.answer.denyFor": "Deny: {tool} · {session}",
  "session.pending.approval": "Awaiting approval",
  "session.pending.classifierBlocked": "Auto mode blocked this tool call",
  "session.pending.classifierUnavailable":
    "Auto mode could not judge this tool call",
  "session.pending.classifierReason": "Auto mode's reason: {reason}",
  "session.pending.classifierUnavailableReason":
    "Auto mode's classifier was unavailable, so it gave no verdict.",
  "session.pending.classifierOnce":
    "If allowed, the agent may run the same call once more in this turn.",
  "session.chat.tools": "{count} tool calls",
  "session.chat.tools.one": "1 tool call",
  "session.chat.agent": "Agent",
  "session.chat.egressDenied":
    "Blocked destination: {destination} (not on the allow list)",
  "session.preview": "Preview",
  "session.sourceDeleted": "Deleted in Slack",
  "session.chat.running": "Running",
  "session.chat.failed": "Failed",
  "session.chat.notRun": "Not run",
  "session.chat.workspaceQuotaExceeded":
    "The workspace passed its limit, so this request stopped. Remove some files, then ask again.",
  "session.chat.input": "Input",
  "session.chat.result": "Result",
  "session.info.channel": "Channel",
  "session.info.started": "Started",
  "session.info.tokens": "Tokens",
  "session.share.title": "Shared with",
  "session.share.private": "Only me",
  "session.share.privateCreator": "Only its creator",
  "session.share.privateChannel": "Current members of the private channel",
  "session.share.people": "Named people: {count}",
  "session.share.team": "Named teams: {count}",
  "session.share.workspace": "Team (everyone in the workspace)",
  "session.share.workspaceLimited": "Team (people on this agent's team)",
  "session.share.failed": "Could not read who this session is shared with.",
  "session.share.retry": "Try again",
  "session.release.title": "Settings this session uses",
  "session.release.notActive": "Not the current settings",
  "session.release.unapplied.engineChanged":
    "New settings not applied: they run on another engine",
  "session.release.unapplied.connectionMissing":
    "New settings not applied: their model connection is disabled or gone",
  "session.release.unapplied.modelRemoved":
    "New settings not applied: their model is off the connection's models in use",
  "session.release.unapplied.runtimeUnshipped":
    "New settings not applied: the worker images do not ship their runtime version",
  "session.release.unapplied.credentialUnbound":
    "New settings not applied: a credential they use is not bound to the agent",
  "session.release.unapplied.callerLimited":
    "New settings not applied: the caller limit of whoever started the session or sent a waiting message blocks them",
  "session.release.unapplied.specUnverified":
    "New settings not applied: they could not be verified",
  "session.release.unapplied.skillsUnresolved":
    "New settings not applied: their skills cannot be loaded",
  "session.controls.title": "Session controls",
  "session.tabs.chat": "Conversation",
  "session.tabs.outputs": "Outputs",
  "session.tabs.outputs.count": "{count}",
  "session.tabs.outputs.refused": "{count}, with GitHub refusals",
  "session.tabs.outputs.refusedUncounted": "with GitHub refusals",
  "session.composer.placeholder": "Type a message",
  "session.answer.notAnswerer":
    "Only the person who asked for this, the agent's admins and the workspace's admins can answer. In a private channel only those in it answer; in a DM, only the person who asked.",
  "session.answer.denyReason": "Why deny? (optional)",
  "session.answer.denySubmit": "Send denial",
  "session.answer.cancel": "Cancel",
  "session.answer.freeText": "Write your own",
  "session.answer.unanswered": "Pick an option or write an answer.",
  "session.answer.submit": "Send answer",
  "session.answer.open": "Answer",
  "session.answer.sent": "Answer sent.",
  "session.answer.sentRefused":
    "Answer sent, but the parked turn did not go on. {reason}",
  "session.control.sentRefused":
    "The request was taken, but the parked turn did not go on. {reason}",
  "session.callerLimited.repository":
    "A limit set on the people who use this agent doesn't allow starting with this repository",
  "session.callerLimited.credential":
    "A limit set on the people who use this agent doesn't allow this agent's credential settings",
  "session.callerLimited.mcp_server":
    "A limit set on the people who use this agent doesn't allow this session's MCP server",
  "session.callerLimited.tool":
    "A limit set on the people who use this agent doesn't allow a tool this session uses",

  "session.control": "Session control",
  "session.control.interrupt": "Stop this turn",
  "session.control.pause": "Pause",
  "session.control.resume": "Resume",
  "session.control.terminate": "Terminate session",
  "session.control.terminate.title": "Terminate this session?",
  "session.control.terminate.consequence":
    "Waiting messages and requests are cancelled and the execution is stopped by force. Nothing it already did outside (commits, pushes) is undone. You can resume later from the last checkpoint.",
  "session.control.terminate.consequence.recovery":
    "The session is closed and cannot be reopened. Waiting messages and requests are cancelled. A turn whose result is unknown stays as it is, and nothing already done outside (commits, pushes) is undone.",
  "session.control.terminate.confirm": "Terminate",
  "session.control.restart": "Start over",
  "session.control.restart.title": "Start over and forget the conversation?",
  "session.control.restart.consequence":
    "The running turn is stopped, and waiting messages and requests are not processed. From the next message on, the session does not remember the conversation so far. The work files stay as they are, uncommitted ones included. Nothing already done outside (commits, pushes) is undone.",
  "session.control.restart.confirm": "Start over",
  "session.control.restart.done":
    "Started over. The conversation so far is not carried over, and the work files are as they were. Send what you want done again.",
  "session.control.cancel": "Cancel",
  "session.control.sent":
    "Request sent. The new state shows in the badges beside the title.",

  "session.composer.label": "Next instruction",
  "session.composer.send": "Send",
  "session.composer.hint":
    "Enter sends; Shift+Enter starts a new line. It runs as the next turn once this one ends.",
  "session.composer.hintParked":
    "Enter sends; Shift+Enter starts a new line. The session is paused while it waits for an answer. Once the request is answered, the answer is applied first and then this message runs.",
  "session.composer.queued": "Waiting messages",
  "session.composer.inactive": "Only an active session takes messages.",
  "session.composer.adminStopped":
    "An admin stopped this session, so it cannot be resumed. To go on, start a new session with this agent.",
  "session.composer.sent": "Message sent.",
  "session.wait.queued": "Working through earlier requests.",

  "session.command.refused": "The request was refused.",
  "session.refused.REQUEST_EXPIRED":
    "This request was already answered, expired or closed.",
  "session.refused.note.answer_too_long":
    "With this text the answers to the agent would be too long, so it was not taken. The request is still open: shorten the text and send again.",
  "session.refused.REQUEST_STALE":
    "The session moved on, so this request no longer stands.",
  "session.refused.TURN_NOT_STARTED":
    "This turn has not started yet; there is nothing to stop.",
  "session.refused.REVISION_CONFLICT":
    "The session changed in the meantime. Check its state and try again.",
  "session.refused.PAUSE_COMMITTING":
    "The pause is being committed and cannot be cancelled now. Resume once it has stopped.",
  "session.refused.CHECKPOINT_UNAVAILABLE":
    "There's no save point to continue from, or saving stalled — see the guidance on the session's page.",
  "session.refused.SESSION_PAUSED": "The session is paused.",
  "session.refused.SESSION_RESUMING": "The session is resuming.",
  "session.refused.SESSION_STOPPED": "The session is stopped.",
  "session.refused.SESSION_CLOSED": "The session is closed.",
  "session.refused.RECOVERY_REQUIRED":
    "The session needs a recovery decision first.",

  "inbox.title": "Waiting for an answer",
  "inbox.count": "{count} sessions waiting for an answer",
  "inbox.countMore": "{count}+ sessions waiting for an answer",
  "inbox.empty": "No session is waiting for an answer.",
  "inbox.loading": "Loading sessions waiting for an answer",
  "inbox.open": "Open session",
  "inbox.waited": "Waiting {minutes} min",
  "inbox.parked": "Paused",
  "inbox.answerBy": "answer by {at}",

  "session.events": "Events",
  "session.events.empty": "No events yet.",
  "session.events.connecting": "Connecting to events…",
  "session.events.closed":
    "The event connection ended. Reload the page to reconnect.",
  "session.events.ended": "The event connection ended.",
  "session.events.reconnecting": "The event connection dropped. Reconnecting…",
  "session.events.reconnect": "Reconnect",
  "session.events.resting": "Live paused",
  "session.events.restingHint":
    "You have many tabs open, so this tab's live connection is resting because nothing new arrived here for a while. Press Catch up or type in this tab to continue.",
  "session.events.catchUp": "Catch up",
  "session.events.resuming": "Catching up",
  "session.events.prompt": "Instruction",
  "session.events.more": "Show more",
  "session.events.less": "Show less",
  "session.events.table": "Table",
  "session.events.newTab": "(opens in a new tab)",
  "session.events.newer": "New messages",
  "inbox.why.started": "Session you started",
  "inbox.why.shared": "Shared with you",
  "inbox.why.administered": "An agent you manage",

  "session.event.kind.status": "Status",
  "session.event.kind.system": "System",
  "session.event.kind.internal": "Internal",
  "session.event.kind.thinking": "Thinking",
  "session.event.kind.assistant": "Reply",
  "session.event.kind.toolUse": "Tool call",
  "session.event.kind.toolResult": "Tool result",
  "session.event.kind.permission": "Permission request",
  "session.event.kind.question": "Question",
  "session.event.kind.result": "Turn end",
  "session.event.kind.error": "Error",
  "session.event.error.modelNotAllowed":
    "Model requests for this session were blocked because {model} is no longer on its connection's model list. Ask an administrator to restore access, or start a new session with another model.",
  "session.event.error.modelRemoved":
    "This session stopped: its model {model} was taken off the models in use of connection {connection}. The messages you sent are kept and wait. After an admin turns the model back on under Workspace settings > Agent connections > Model connections, send one more message: only then does the session run again, starting with the ones that waited. If the agent was saved with another model instead, one more message runs them on that model.",
  "session.event.error.budgetAccountUser":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountTeam":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month (UTC), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountUserZoned":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountTeamZoned":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on the 1st of next month ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountUserDated":
    "The requester's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetAccountTeamDated":
    "The agent team's monthly budget limit was reached, so the model could not be called. It lifts on {date} ({zone}), or sooner when a workspace admin raises the limit.",
  "session.event.error.budgetReserve":
    "This call's highest expected cost ({cost}) goes past what is left of the budget, so the model was not called.",
  "session.event.error.sessionSpend":
    "With this call's expected usage, this session would pass its cost or token limit, so the model could not be called. An admin can raise “Session cost limit (USD)” or “Session token limit” under Execution settings.",
  "session.event.error.sessionUnknownPriceTokens":
    "The cost can't be counted, so the model was not called: the requested model has no known price for this call, or an earlier call in this session had a cost that could not be counted (in that case this session calls no further model). Start a new session on a model with a known price. For a self-hosted model that bills nothing, a workspace admin can add a connection on a private-network address under Settings > Agent connections > Model connections: there, a model the price tables don't know costs nothing.",
  "session.event.noCapacity":
    "There was no room to start. The waiting input failed.",
  "session.event.noCapacityPaused":
    "There was no room to resume. The session stays paused.",
  "session.event.workerOwnershipLost":
    "The work was cut off partway. The connection to the server dropped for a moment. What it did after the last save point needs checking.",
  "session.event.workerGone": "The turn was cut off.",
  "session.event.workerGoneNote":
    "Work done after the last save may still be there.",
  "session.event.storageUnavailable":
    "Stopped because the storage server couldn't be reached. Files changed in this request weren't saved.",
  "session.event.cutTurnRetrying": "The turn was cut off. Trying again.",
  "session.event.cutTurnGaveUp":
    "The turn was cut off, and trying again did not get it going.",
  "session.event.emergencyStopped":
    "An admin emergency-stopped the agent, so this turn stopped. Once it is on again, press Resume if the session is paused; if not, send a new message straight away.",
  "session.status.ownershipLost": "Cut off",
  "session.status.reopening": "Reopening",
  "session.chat.continue": "Continue",
  "session.recovery.abandon": "Discard this turn and continue",
  "session.recovery.abandon.hint":
    "What it did after the last save point needs checking.",
  "session.recovery.startFresh": "Continue with a fresh context",
  "session.recovery.startFresh.hint":
    "The earlier conversation context is left out.",
  "session.recovery.retryRestore": "Retry the restore",
  "session.recovery.retryRestore.hint":
    "Restores the same checkpoint again. Press it once what made the restores fail is fixed.",
  "session.event.error.modelConnectionRemoved":
    "Model requests for this session were blocked because the model connection that served {model} was disabled or is gone. Ask an administrator to restore it, or start a new session on settings that use another connection.",
  "session.event.modelMigrated":
    "{from} left the allowed list, so the session moved to {to}, the next model of the same series. It runs on {to} from this turn on.",
  "session.event.agentReleaseChanged":
    "The agent's settings changed. The session runs with the new settings from this turn on.",
  "session.event.agentReleaseChangedModel":
    "The agent's settings changed. The session runs with the new settings from this turn on. Model: {from} → {to}",
  "session.event.workerImageReplaced":
    "Worker image {from} was retracted, so the session launches on {to} instead.",
  "session.event.checkpointRestoreFallback":
    "The latest checkpoint could not be restored, so the session goes on from the one before it. Files changed and conversation context since then could not be brought back.",
  "session.event.workspacePathsNotRestored":
    "The workspace was restored from its checkpoint without the {count} paths .gitignore leaves out. Make them again if they are needed: {paths}",
  "session.event.workspacePathsNotRestoredUnnamed":
    "The workspace was restored from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: {count} files with a name that cannot be shown",
  "session.event.workspacePathsNotRestoredUnnamed.one":
    "The workspace was restored from its checkpoint without the paths .gitignore leaves out. Make them again if they are needed: {count} file with a name that cannot be shown",
  "session.event.phase.interrupting": "Stopping",
  "session.event.phase.engine_stopped": "Engine stopped",
  "session.event.approvalCheckpointFailed.capture_failed":
    "The checkpoint for this approval wait could not be taken. Unless a later checkpoint covers this request, it cannot be resumed if the run is cut off before an answer.",
  "session.event.approvalCheckpointFailed.capture_timed_out":
    "The checkpoint for this approval wait was not taken in time. Unless a later checkpoint covers this request, it cannot be resumed if the run is cut off before an answer.",
  "session.event.approvalCheckpointFailed.verification_failed":
    "The checkpoint for this approval wait could not be verified, so it was not kept. Unless a later checkpoint covers this request, it cannot be resumed if the run is cut off before an answer.",
  "session.event.repositoryRestoreFailed":
    "The attached repository {repository} could not be fetched again at the commit this session recorded ({commit}), so it was not attached. If the agent attaches it again, it gets the branch's current tip.",
  "session.event.backgroundTasksStopped":
    "Background work was stopped while the session was idle: {commands}. Ask the agent to start it again if you still need it.",
  "session.event.backgroundTasksStopped.seatHandover":
    "Every work slot was in use, so background work was stopped to give this slot to someone waiting: {commands}. The conversation and files are kept. Ask the agent to start it again if you still need it.",
  "session.event.catalogMcpSkipped":
    "Skipped the retired catalog MCP server {server}",
  "session.event.noApprover":
    "No one can approve this request, so it was not carried out. Please assign an admin to this agent.",
  "session.event.inputWaitParked":
    "Stopped the work while it waits for an answer. Answering the request carries it on.",
  "session.event.inputWaitExpired":
    "Nobody answered the request before it expired, so it counts as declined.",
  "session.event.inputWaitHeld":
    "The request expired and the work is paused. Answering the card carries it on; sending a message or resuming without answering counts the request as declined.",
  "session.event.heavyTokenUsePaused":
    "Paused because this work has used a lot of tokens. Send a message to keep going.",
  "session.event.noApproverChannel":
    "No one in this channel can approve this request, so it was not carried out. Ask an agent admin to join this channel and connect their Slack account.",
  "session.event.init": "Session started",
  "session.event.vcsChanged": "Working tree changed",
  "session.event.thinkingTokens": "Thinking ({count})",
  "session.event.thought": "Thought",
  "session.event.toolResult": "{tool} result",
  "session.event.toolResult.unknown": "Tool result",
  "session.event.toolResult.ok": "Succeeded",
  "session.event.toolResult.error": "Failed",
  "session.event.toolResult.lines": "{count} lines",
  "session.event.result.success": "Turn complete",
  "session.event.result.other": "Turn ended ({subtype})",
  "session.event.result.tokens": "{count} tokens",
};

export const sessionsJa: Record<keyof typeof sessionsKo, string> = {
  "nav.sessions": "セッション",

  "sessions.title": "セッション",
  "sessions.intro":
    "自分が作成した、または共有されたセッションです。セッションを開くと状態とイベントを確認できます。",
  "sessions.empty": "セッションはまだありません。",
  "sessions.more": "さらに表示",
  "sessions.loadingMore": "読み込み中…",
  "sessions.column.id": "セッション",
  "sessions.column.status": "作業状態",
  "sessions.column.admission": "セッション状態",
  "sessions.column.runtime": "ランタイム",
  "sessions.column.lastEvent": "最新イベント",
  "sessions.column.created": "作成日時",
  "sessions.tableLabel": "セッション一覧表",
  "sessions.none": "—",

  "sessions.status.queued": "待機中",
  "sessions.status.running": "作業中",
  "sessions.status.needs_input": "回答待ち",
  "sessions.status.idle": "入力待ち",
  "sessions.status.failed": "失敗",
  "sessions.status.stopped": "停止",
  "sessions.capacityWait": "サーバーの空きを待っています",
  "sessions.slotWait": "作業枠を待っています",
  "sessions.slotReturnWait": "枠を譲って再び待っています",
  "sessions.waitPlace": "{place}番目",
  "sessions.waitPlacePast": "{counted}番目より後",

  "sessions.admission.active": "受付中",
  "sessions.admission.pausing": "一時停止中",
  "sessions.admission.paused": "一時停止済み",
  "sessions.admission.resuming": "再開中",
  "sessions.admission.stopping": "終了中",
  "sessions.admission.stopped": "終了済み",
  "sessions.admission.recovery_required": "要復旧",
  "sessions.admission.closing": "アーカイブ中",
  "sessions.admission.closed": "アーカイブ済み",

  "session.tabs.label": "セッション詳細",
  "session.id.copy": "セッションIDをコピー",
  "session.id.copied": "セッションIDをコピーしました。",
  "session.info.agent": "エージェント",
  "session.info.id": "セッション ID",
  "session.agent.none": "エージェントなし",
  "session.agent.hidden": "表示できないエージェント",
  "session.agent.archived": "アーカイブ済み",
  "session.channel.web": "Webコンソール",
  "session.channel.api": "API",
  "session.channel.slack": "Slack",
  "session.slackLink": "Slack で表示",
  "session.slackLink.newTab": "(新しいタブで開きます)",
  "session.notFound":
    "このセッションは見つかりません。削除されたか、閲覧権限がありません。",
  "session.cleanedUp": "このセッションは{at}に整理されました。",
  "session.queuedTurns": "待機中の作業",

  "session.usage": "使用量",
  "session.usage.unmetered": "課金なし",
  "session.usage.unknownPrice": "金額不明（単価不明 {count}件）",
  "session.usage.knownAndUnknownPrice": "{amount} + 単価不明 {count}件",
  "session.usage.adminZeroed":
    "管理者が0円に変更: {models} の呼び出し {count} 件、トークン {tokens} は費用に含まれません",
  "session.usage.unknownPriceNote":
    "単価不明の呼び出しは金額が分からないため、コストにもコストの上限にも含まれません。このような呼び出しがあると、このセッションはこれ以上モデルを呼び出しません",
  "session.usage.estimatedCalls":
    "推定 {count}件: 応答が使用量を示さなかったため推定で数えた呼び出しです",
  "session.usage.estimatedCalls.one":
    "推定 {count}件: 応答が使用量を示さなかったため推定で数えた呼び出しです",
  "session.usage.incomplete": "実行中のターンがあるため、まだ確定していません",
  "session.usage.unreported":
    "コストを報告せずに終了したターンがあるため、実際より少なく表示されている可能性があります",
  "session.usage.budgetExceeded":
    "上限に達したため、新しいターンは開始しません。",
  "session.costOutcome": "このセッション {cost} → マージされたPR {count}件",
  "session.costOutcome.one": "このセッション {cost} → マージされたPR 1件",
  "session.costOutcome.none":
    "このセッション {cost} → マージされたPRはまだありません",
  "session.costOutcome.parts":
    "作業 {work} + このセッションを開いた会話 {talk}",
  "session.costOutcome.notFinal": "まだ確定していない費用です",

  "session.pending": "回答待ちのリクエスト",
  "session.steps.title": "ステップ",
  "session.steps.progress": "ステップ {current}/{total}",
  "session.steps.count": "ステップ {total}件",
  "session.steps.toggle": "ステップ一覧",
  "session.steps.step": "ステップ{number}",
  "session.steps.now": "現在のステップ",
  "session.steps.state.queued": "待機中",
  "session.steps.state.running": "進行中",
  "session.steps.state.approval": "承認待ち",
  "session.steps.state.answer": "回答待ち",
  "session.steps.state.done": "完了",
  "session.steps.state.failed": "失敗",
  "session.steps.state.cut_off": "中断",
  "session.steps.state.stopped": "停止",
  "session.steps.state.went_on": "長時間のため継続",
  "session.steps.state.unknown": "結果不明",
  "session.steps.took": "所要時間 {duration}",
  "session.steps.since": "開始から {duration}",
  "session.steps.tools": "ツール呼び出し {count}件",
  "session.steps.toolsAtLeast": "ツール呼び出し {count}件以上",
  "session.steps.approvalOf": "承認を待っているツール: {tool}",
  "session.steps.questions": "{count}件の質問への回答を待っています。",
  "session.steps.waitingHint":
    "会話のリクエストに答えると、このステップが続きます。",
  "session.steps.cutOff":
    "ワーカーがセッションを失ったため、このステップは途中で中断されました。",
  "session.steps.blocked": "次のステップを開始できません。",
  "session.steps.openAgent": "エージェント設定を開く",
  "session.steps.continue": "このステップを続ける",
  "session.steps.empty": "まだステップがありません。",
  "session.context.label": "コンテキスト",
  "session.context.usage": "{percent}% · {tokens}/{max}",
  "session.context.tokens": "{tokens} トークン",
  "session.context.unknown": "不明",
  "session.context.warn": "まもなく前半を要約します。",
  "session.turn.tokens": "トークン {tokens}",
  "session.turn.tokensUnknown": "トークン不明",
  "session.turn.summarized": "前半を要約済み",
  "session.turn.noRecord": "記録なし",
  "session.timing.label": "段階別の時間",
  "session.timing.total": "合計 {total}",
  "session.timing.longest": "最長の段階: {part} {duration}",
  "session.timing.queued": "待機",
  "session.timing.startup": "起動",
  "session.timing.model": "モデル",
  "session.timing.tool": "ツール",
  "session.timing.approvalWait": "承認待ち",
  "session.timing.finishing": "仕上げ",
  "session.blocked.contextGap":
    "チェックポイントが記録していないターンがあるため、復旧の判断を待っています。",
  "session.blocked.catalogMismatch":
    "モデル接続またはリポジトリ設定が変わったため、実行できません。",
  "session.blocked.noWorkerImage":
    "このエンジンのワーカーイメージがすべて取り下げられたため、実行できません。",
  "session.blocked.restoreFailed": "チェックポイントから復元できませんでした。",
  "session.blocked.startupFailed": "作業環境を起動できませんでした。",
  "session.blocked.retrying": "しばらくしてから再試行します。",
  "session.blocked.reopening":
    "作業を開き直しています。送った入力はキューで待っています。",
  "session.blocked.needsDecision": "管理者の復旧の判断を待っています。",
  "session.blocked.transcriptLimit":
    "会話記録が上限を超えたため、新しいターンを受け付けません。",
  "session.blocked.variableRefused":
    "エージェントが使う変数を渡せないため、実行できません。",
  "session.blocked.sourceDeleted":
    "元の Slack メッセージが削除されたため、セッションは停止しました。",
  "session.checkpointHeld.tooLarge":
    "作業スペースがチェックポイントの保存上限を超えたため、保存できませんでした。保存できるまで、このセッションは作業枠を使い続けます。大きなファイルを削除するか作業スペースの外へ移すと解放されます。コミットは 256 MiB までしか保存されないため、大きなファイルをコミットした場合はそのコミットも取り消す必要があります。",
  "session.checkpointHeld.failed":
    "作業スペースをチェックポイントに保存できませんでした。保存できるまで、このセッションは作業枠を使い続けます。",
  "session.progress.tools": "ツール呼び出し {count}",
  "session.progress.toolsAtLeast": "ツール呼び出し {count}+",
  "session.progress.time": "時間 {duration}",
  "session.needsInput.title": "あなたの入力が必要です",
  "session.needsInput.approvals": "承認 {count}件",
  "session.needsInput.questions": "質問 {count}件",
  "session.needsInput.show": "リクエストを見る",
  "session.pending.empty": "回答を待っているリクエストはありません。",
  "session.pending.permission": "権限リクエスト: {tool}",
  "action.tool.runCommand": "コマンド実行",
  "action.tool.editFile": "ファイル編集",
  "action.tool.writeFile": "ファイル作成",
  "action.tool.readFile": "ファイル読み取り",
  "action.tool.findFiles": "ファイル検索",
  "action.tool.searchContents": "内容検索",
  "action.tool.readWebPage": "Webページ読み取り",
  "action.tool.searchWeb": "Web検索",
  "action.tool.requestPush": "push依頼",
  "action.tool.openPullRequest": "PR作成",
  "action.tool.updatePullRequest": "PR更新",
  "action.tool.commentPullRequest": "PRにコメント",
  "action.tool.closePullRequest": "PRをクローズ",
  "action.tool.reopenPullRequest": "PRを再オープン",
  "action.tool.attachRepository": "リポジトリ追加",
  "action.tool.useTool": "{tool}ツールの使用",
  "action.tool.useMcpTool": "{server}の{tool}ツールの使用",
  "session.pending.question": "質問",
  "session.pending.expires": "{at}まで",
  "session.pending.expired": "期限切れのため、回答できません。",
  "session.pending.closed": "取り消し済み",
  "session.pending.closedEmergencyStop":
    "エージェントが緊急停止されたため取り消し",
  "session.pending.parked":
    "回答を待って一時停止しました。{at}までに回答がなければ拒否として扱い、作業は開いたままなので{continue}",
  "session.pending.parkExpired":
    "回答がなかったため拒否として扱い、作業を続けます。作業は開いたままなので{continue}",
  "session.pending.parkedHeld":
    "回答を待って一時停止しました。{at}までに回答があれば再開します。",
  "session.pending.expiredHeld":
    "期限が過ぎたため一時停止しました。今答えると再開します。",
  "session.pending.parkExpiredHeld":
    "回答がなかったため、リクエストは期限切れになりました。誰かが再開するまでセッションは停止したままです。",
  "session.pending.continueThread": "同じスレッドで続けて話すと再開します。",
  "session.pending.continueSession": "セッションで続けて話すと再開します。",
  "session.answer.input": "リクエスト内容を表示",
  "session.answer.allow": "許可",
  "session.answer.deny": "拒否",
  "session.answer.allowFor": "許可: {tool} · {session}",
  "session.answer.denyFor": "拒否: {tool} · {session}",
  "session.pending.approval": "承認待ち",
  "session.pending.classifierBlocked":
    "自動モードがブロックしたツールの使用です",
  "session.pending.classifierUnavailable":
    "自動モードが判断できなかったツールの使用です",
  "session.pending.classifierReason": "自動モードの理由: {reason}",
  "session.pending.classifierUnavailableReason":
    "自動モードの分類器が使えず、判定できませんでした。",
  "session.pending.classifierOnce":
    "許可すると、エージェントはこのターンで同じ呼び出しをもう一度だけ実行できます。",
  "session.chat.tools": "ツール呼び出し {count} 件",
  "session.chat.tools.one": "ツール呼び出し 1 件",
  "session.chat.agent": "エージェント",
  "session.chat.egressDenied":
    "ブロックした宛先: {destination}（許可リストにありません）",
  "session.preview": "プレビュー",
  "session.sourceDeleted": "Slack で削除済み",
  "session.chat.running": "実行中",
  "session.chat.failed": "失敗",
  "session.chat.notRun": "未実行",
  "session.chat.workspaceQuotaExceeded":
    "作業スペースが上限を超えたため、この依頼を止めました。ファイルを減らしてから、もう一度依頼してください。",
  "session.chat.input": "入力",
  "session.chat.result": "結果",
  "session.info.channel": "チャネル",
  "session.info.started": "開始時刻",
  "session.info.tokens": "トークン",
  "session.share.title": "共有範囲",
  "session.share.private": "自分だけ",
  "session.share.privateCreator": "作成者だけ",
  "session.share.privateChannel": "プライベートチャンネルの現在のメンバー",
  "session.share.people": "指定した人: {count} 人",
  "session.share.team": "指定したチーム: {count}",
  "session.share.workspace": "チーム（ワークスペースの全員）",
  "session.share.workspaceLimited": "チーム（このエージェントのチームの人）",
  "session.share.failed": "共有範囲を確認できませんでした。",
  "session.share.retry": "再試行",
  "session.release.title": "このセッションが使う設定",
  "session.release.notActive": "現在の設定ではない",
  "session.release.unapplied.engineChanged":
    "新しい設定は未適用: 別のエンジンで動く",
  "session.release.unapplied.connectionMissing":
    "新しい設定は未適用: モデル接続が無効か、なくなっている",
  "session.release.unapplied.modelRemoved":
    "新しい設定は未適用: モデルが接続の「使用するモデル」から外れている",
  "session.release.unapplied.runtimeUnshipped":
    "新しい設定は未適用: ランタイムのバージョンが worker イメージに入っていない",
  "session.release.unapplied.credentialUnbound":
    "新しい設定は未適用: 認証情報がエージェントに紐づいていない",
  "session.release.unapplied.callerLimited":
    "新しい設定は未適用: セッションを開始した人または待機中のメッセージの送信者の呼び出し元制限が新しい設定を妨げている",
  "session.release.unapplied.specUnverified":
    "新しい設定は未適用: 設定を確認できなかった",
  "session.release.unapplied.skillsUnresolved":
    "新しい設定は未適用: スキルを読み込めない",
  "session.controls.title": "セッション操作",
  "session.tabs.chat": "会話",
  "session.tabs.outputs": "成果物",
  "session.tabs.outputs.count": "{count}件",
  "session.tabs.outputs.refused": "{count}件、GitHub の拒否あり",
  "session.tabs.outputs.refusedUncounted": "GitHub の拒否あり",
  "session.composer.placeholder": "メッセージを入力",
  "session.answer.notAnswerer":
    "このリクエストを依頼した人、エージェント管理者、ワークスペースのアドミンのみ回答できます。プライベートチャンネルではそのチャンネルにいる人だけ、DM では依頼した人だけが回答します。",
  "session.answer.denyReason": "拒否する理由(任意)",
  "session.answer.denySubmit": "拒否を送信",
  "session.answer.cancel": "キャンセル",
  "session.answer.freeText": "自由に入力",
  "session.answer.unanswered": "選択肢を選ぶか、回答を入力してください。",
  "session.answer.submit": "回答を送信",
  "session.answer.open": "回答する",
  "session.answer.sent": "回答を送信しました。",
  "session.answer.sentRefused":
    "回答を送信しましたが、止まっていたターンは続きませんでした。{reason}",
  "session.control.sentRefused":
    "リクエストは受け付けられましたが、止まっていたターンは続きませんでした。{reason}",
  "session.callerLimited.repository":
    "このエージェントを使う人に設定された制限のため、このリポジトリでは開始できません",
  "session.callerLimited.credential":
    "このエージェントを使う人に設定された制限のため、このエージェントの認証情報設定は使えません",
  "session.callerLimited.mcp_server":
    "このエージェントを使う人に設定された制限のため、このセッションのMCPサーバーは使えません",
  "session.callerLimited.tool":
    "このエージェントを使う人に設定された制限のため、このセッションが使うツールは使えません",

  "session.control": "セッション操作",
  "session.control.interrupt": "このターンを停止",
  "session.control.pause": "一時停止",
  "session.control.resume": "再開",
  "session.control.terminate": "セッションを終了",
  "session.control.terminate.title": "セッションを終了しますか？",
  "session.control.terminate.consequence":
    "待機中のメッセージとリクエストは取り消され、実行は強制的に停止します。すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。あとで最後のチェックポイントから再開できます。",
  "session.control.terminate.consequence.recovery":
    "セッションは閉じられ、再び開くことはできません。待機中のメッセージとリクエストは取り消されます。結果が不明なターンはそのまま残り、すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。",
  "session.control.terminate.confirm": "終了",
  "session.control.restart": "新しく始める",
  "session.control.restart.title": "これまでの会話を忘れて新しく始めますか？",
  "session.control.restart.consequence":
    "実行中のターンを停止し、待機中のメッセージとリクエストは処理しません。次のメッセージからは、これまでの会話を引き継ぎません。作業ファイルは、コミットしていないものも含めてそのまま残ります。すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。",
  "session.control.restart.confirm": "新しく始める",
  "session.control.restart.done":
    "新しく始めました。これまでの会話は引き継がず、作業ファイルはそのままです。やりたいことをもう一度送ってください。",
  "session.control.cancel": "キャンセル",
  "session.control.sent":
    "リクエストを送信しました。変更後の状態はタイトル横のバッジに表示されます。",

  "session.composer.label": "次の指示",
  "session.composer.send": "送信",
  "session.composer.hint":
    "Enterで送信、Shift+Enterで改行します。現在のターンが終わると、次のターンとして実行されます。",
  "session.composer.hintParked":
    "Enterで送信、Shift+Enterで改行します。セッションは回答を待ったまま一時停止しています。リクエストに答えると、その回答を先に反映してから、このメッセージを実行します。",
  "session.composer.queued": "待機中のメッセージ",
  "session.composer.inactive":
    "メッセージを受け付けるのは進行中のセッションのみです。",
  "session.composer.adminStopped":
    "管理者が終了したセッションのため、再開できません。続けるには、このエージェントで新しいセッションを開いてください。",
  "session.composer.sent": "メッセージを送信しました。",
  "session.wait.queued": "先の依頼を処理しています。",

  "session.command.refused": "リクエストは拒否されました。",
  "session.refused.REQUEST_EXPIRED":
    "回答済み、期限切れ、またはクローズ済みのリクエストです。",
  "session.refused.note.answer_too_long":
    "この文を加えるとエージェントに送る回答が長くなりすぎるため、受け付けていません。リクエストはまだ開いています。文を短くしてもう一度送信してください。",
  "session.refused.REQUEST_STALE":
    "セッションが先に進んだため、このリクエストは無効になりました。",
  "session.refused.TURN_NOT_STARTED":
    "このターンはまだ開始していないため、停止するものがありません。",
  "session.refused.REVISION_CONFLICT":
    "その間にセッションの状態が変わりました。状態を確認してから、もう一度お試しください。",
  "session.refused.PAUSE_COMMITTING":
    "一時停止を確定しているため、現在は取り消せません。停止したあとで再開してください。",
  "session.refused.CHECKPOINT_UNAVAILABLE":
    "続けられる保存地点がないか、保存が止まって処理できませんでした — セッション詳細の案内を確認してください。",
  "session.refused.SESSION_PAUSED": "一時停止中のセッションです。",
  "session.refused.SESSION_RESUMING": "再開中のセッションです。",
  "session.refused.SESSION_STOPPED": "終了したセッションです。",
  "session.refused.SESSION_CLOSED": "クローズ済みのセッションです。",
  "session.refused.RECOVERY_REQUIRED":
    "復旧方法の決定が必要なセッションのため、現在は実行できません。",

  "inbox.title": "回答待ち",
  "inbox.count": "回答待ちのセッション {count}件",
  "inbox.countMore": "回答待ちのセッション {count}件以上",
  "inbox.empty": "回答を待っているセッションはありません。",
  "inbox.loading": "回答待ちのセッションを読み込み中",
  "inbox.open": "セッションを開く",
  "inbox.waited": "{minutes} 分待機中",
  "inbox.parked": "一時停止中",
  "inbox.answerBy": "{at}まで回答できます",

  "session.events": "イベント",
  "session.events.empty": "イベントはまだありません。",
  "session.events.connecting": "イベントに接続中…",
  "session.events.closed":
    "イベントの接続が切れました。ページを再読み込みすると再接続します。",
  "session.events.ended": "イベントの接続が切れました。",
  "session.events.reconnecting":
    "イベントの接続が切れました。再接続しています…",
  "session.events.reconnect": "再接続",
  "session.events.resting": "リアルタイム休止中",
  "session.events.restingHint":
    "開いているタブが多いため、しばらく新しい更新がなかったこのタブのリアルタイム接続を休止しています。「続きを受信」を押すか、このタブで入力すると再開します。",
  "session.events.catchUp": "続きを受信",
  "session.events.resuming": "続きを受信中",
  "session.events.prompt": "指示",

  "session.event.kind.status": "状態",
  "session.event.kind.system": "システム",
  "session.event.kind.internal": "内部",
  "session.event.kind.thinking": "思考",
  "session.event.kind.assistant": "応答",
  "session.event.kind.toolUse": "ツール呼び出し",
  "session.event.kind.toolResult": "ツール結果",
  "session.event.kind.permission": "権限リクエスト",
  "session.event.kind.question": "質問",
  "session.event.kind.result": "ターン終了",
  "session.event.kind.error": "エラー",
  "session.event.error.modelNotAllowed":
    "{model} が接続のモデル一覧から外れたため、このセッションのモデルリクエストがブロックされました。管理者に許可の復元を依頼するか、別のモデルで新しいセッションを開始してください。",
  "session.event.error.modelRemoved":
    "このセッションが使っていたモデル {model} が接続 {connection} の「使用するモデル」から外れたため、止まりました。送ったメッセージは消えずに待機します。管理者が「ワークスペース設定 > エージェント接続 > モデル接続」でそのモデルをもう一度オンにしたあと、メッセージをもう一度送ったときに、待機していたメッセージから順に再開します。エージェントのモデルを別のモデルに変えて保存した場合も、メッセージをもう一度送ると新しいモデルで続きから再開します。",
  "session.event.error.budgetAccountUser":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountTeam":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（UTC）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountUserZoned":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountTeamZoned":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。来月1日（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountUserDated":
    "依頼した人の今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetAccountTeamDated":
    "エージェントのチームの今月の予算上限に達したため、モデルを呼び出せませんでした。{date}（{zone}）に解除されます。それより前に使うには、ワークスペースの管理者に上限を上げてもらってください。",
  "session.event.error.budgetReserve":
    "この呼び出しの最大見込み費用（{cost}）が予算の残りの基準を超えるため、モデルを呼び出しませんでした。",
  "session.event.error.sessionSpend":
    "この呼び出しの見込み使用量を加えると、このセッションの費用またはトークンの上限を超えるため、モデルを呼び出せませんでした。管理者が「実行の設定」の「セッションの費用上限 (USD)」または「セッションのトークン上限」を上げると解除されます。",
  "session.event.error.sessionUnknownPriceTokens":
    "費用を数えられないため、モデルを呼び出しませんでした。要求したモデルにこの呼び出しに合う単価がないか、このセッションの前の呼び出しに費用を数えられないものがあったためです（後者の場合、このセッションではこれ以上モデルを呼び出しません）。単価が分かるモデルで新しいセッションを始めてください。課金のない自前ホストのモデルなら、ワークスペースのアドミンが「設定 > エージェント接続 > モデル接続」で、プライベートネットワークのアドレスの接続を追加して使えます。プライベートネットワークの接続では、単価表にないモデルは0円で数えます。",
  "session.event.noCapacity":
    "空きがなく開始できませんでした。待っていた入力は失敗しました。",
  "session.event.noCapacityPaused":
    "空きがなく再開できませんでした。セッションは一時停止のままです。",
  "session.event.workerOwnershipLost":
    "作業が途中で途切れました。サーバーとの接続が一時的に切れました。最後の保存地点より後に行ったことは確認が必要です。",
  "session.event.workerGone": "作業中のターンが途切れました。",
  "session.event.workerGoneNote":
    "最後の保存の後に行った作業は残っている場合があります。",
  "session.event.storageUnavailable":
    "保存サーバーに接続できず、この依頼は止まりました。この依頼で変更したファイルは保存されていません。",
  "session.event.cutTurnRetrying":
    "作業中のターンが途切れたため、再試行します。",
  "session.event.cutTurnGaveUp":
    "作業中のターンが途切れ、再試行しましたが続けられませんでした。",
  "session.event.emergencyStopped":
    "管理者がエージェントを緊急停止したため、このターンは止まりました。再びオンになった後、セッションが一時停止していれば [再開] で続け、そうでなければすぐに新しいメッセージを送れます。",
  "session.status.ownershipLost": "中断",
  "session.status.reopening": "開き直し中",
  "session.chat.continue": "続きから進める",
  "session.recovery.abandon": "このターンを破棄して続ける",
  "session.recovery.abandon.hint":
    "最後の保存地点より後に行ったことは確認が必要です。",
  "session.recovery.startFresh": "新しい文脈で続ける",
  "session.recovery.startFresh.hint":
    "これまでの会話の文脈は引き継がれません。",
  "session.recovery.retryRestore": "復元を再試行",
  "session.recovery.retryRestore.hint":
    "同じチェックポイントからもう一度復元します。復元を妨げていた原因を直してから押してください。",
  "session.event.error.modelConnectionRemoved":
    "{model} を使っていたモデル接続が無効になったかなくなったため、このセッションのモデルリクエストがブロックされました。管理者に復元を依頼するか、別の接続を使う設定で新しいセッションを開始してください。",
  "session.event.modelMigrated":
    "{from} が許可リストから外れたため、同じシリーズの {to} に切り替えました。このターンから {to} で実行されます。",
  "session.event.agentReleaseChanged":
    "エージェントの設定が変わりました。このターンから新しい設定で実行されます。",
  "session.event.agentReleaseChangedModel":
    "エージェントの設定が変わりました。このターンから新しい設定で実行されます。モデル: {from} → {to}",
  "session.event.workerImageReplaced":
    "worker イメージ {from} が撤回されたため、{to} で起動します。",
  "session.event.checkpointRestoreFallback":
    "最新のチェックポイントを復元できなかったため、その前のチェックポイントから続けます。それ以降に変わったファイルと会話の文脈は戻せませんでした。",
  "session.event.workspacePathsNotRestored":
    "チェックポイントから作業スペースを戻す際、.gitignore で除外されたパス {count} 件は戻していません。必要なら作り直してください: {paths}",
  "session.event.workspacePathsNotRestoredUnnamed":
    "チェックポイントから作業スペースを戻す際、.gitignore で除外されたパスは戻していません。必要なら作り直してください: 表示できない名前のファイル {count} 件",
  "session.event.workspacePathsNotRestoredUnnamed.one":
    "チェックポイントから作業スペースを戻す際、.gitignore で除外されたパスは戻していません。必要なら作り直してください: 表示できない名前のファイル {count} 件",
  "session.event.phase.interrupting": "停止中",
  "session.event.phase.engine_stopped": "エンジン停止",
  "session.event.approvalCheckpointFailed.capture_failed":
    "この承認待ちのチェックポイントを取れませんでした。後のチェックポイントがこのリクエストを含まない限り、回答前に実行が中断されると再開できません。",
  "session.event.approvalCheckpointFailed.capture_timed_out":
    "この承認待ちのチェックポイントを決められた時間内に取れませんでした。後のチェックポイントがこのリクエストを含まない限り、回答前に実行が中断されると再開できません。",
  "session.event.approvalCheckpointFailed.verification_failed":
    "この承認待ちのチェックポイントを検証できなかったため、残しませんでした。後のチェックポイントがこのリクエストを含まない限り、回答前に実行が中断されると再開できません。",
  "session.event.repositoryRestoreFailed":
    "接続したリポジトリ {repository} を、このセッションが記録したコミット {commit} で取得し直せなかったため、接続しませんでした。エージェントが接続し直すと、ブランチの現在の先端を取得します。",
  "session.event.backgroundTasksStopped":
    "アイドル中にバックグラウンド作業を停止しました: {commands}。まだ必要な場合は、もう一度起動するよう依頼してください。",
  "session.event.backgroundTasksStopped.seatHandover":
    "作業枠がすべて使用中のため、待っている人に枠を譲るためにバックグラウンド作業を停止しました: {commands}。会話とファイルはそのままです。まだ必要な場合は、もう一度起動するよう依頼してください。",
  "session.event.catalogMcpSkipped":
    "廃止されたカタログ MCP {server} をスキップしました",
  "session.event.noApprover":
    "このリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者を指定してください。",
  "session.event.inputWaitParked":
    "回答を待つ間、作業を止めました。リクエストに回答すると再開します。",
  "session.event.inputWaitExpired":
    "リクエストに回答がないまま期限切れになったため、拒否として扱いました。",
  "session.event.inputWaitHeld":
    "期限が過ぎたため一時停止しました。カードに回答すると再開し、回答せずにメッセージを送るか再開すると、そのリクエストは拒否として扱います。",
  "session.event.heavyTokenUsePaused":
    "トークンを多く使ったため一時停止しました。続けるにはメッセージを残してください。",
  "session.event.noApproverChannel":
    "このチャンネルにはこのリクエストを承認できる人がいないため、実行しませんでした。エージェントの管理者にこのチャンネルへの参加とSlackアカウントの連携を依頼してください。",
  "session.event.init": "セッション開始",
  "session.event.vcsChanged": "作業ツリーの変更",
  "session.event.thinkingTokens": "思考中（{count}）",
  "session.event.thought": "思考内容",
  "session.event.toolResult": "{tool}の結果",
  "session.event.toolResult.unknown": "ツール結果",
  "session.event.toolResult.ok": "成功",
  "session.event.toolResult.error": "エラー",
  "session.event.toolResult.lines": "{count}行",
  "session.event.result.success": "ターン完了",
  "session.event.result.other": "ターン終了（{subtype}）",
  "session.event.result.tokens": "{count}トークン",
  "session.events.more": "もっと見る",
  "session.events.less": "閉じる",
  "session.events.table": "表",
  "session.events.newTab": "(新しいタブで開きます)",
  "session.events.newer": "新しいメッセージ",
  "inbox.why.started": "自分が開始したセッション",
  "inbox.why.shared": "共有されたセッション",
  "inbox.why.administered": "担当エージェント",
};

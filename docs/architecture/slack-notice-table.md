# Slack 안내의 표

`bun scripts/slack-line-table.ts`가 [정의](../../packages/contracts/src/notices/slack-lines.ts)에서 만든다. 손으로 고치지 않는다. 정의와 다르면 `tests/slack-line-table.test.ts`가 실패한다. 규칙은 [Slack 안내](slack-notices.md)에 있다.

| 이름 | 사건 | 종류 | 누가 보나 | 그 뒤 | 글 |
| --- | --- | --- | --- | --- | --- |
| `startLate` | `call.late` | 기다림 | 모두 | 내려감 | 답이 늦어지고 있습니다. 차례가 되면 이 스레드에 답하겠습니다. |
| `mentionLate` | `call.late` | 기다림 | 모두 | 내려감 | 답이 늦어지고 있습니다. 차례가 되면 이 스레드에 답하겠습니다. |
| `mentionFailed` | `call.unanswered` | 결과 | 모두 | 남음 | 오류로 답하지 못했습니다. 잠시 뒤 다시 멘션해 주세요. |
| `mentionCutOff` | `call.unanswered` | 결과 | 모두 | 남음 | 답이 중간에 끊겼습니다. 이미 된 일이 있는지 확인한 뒤 다시 멘션해 주세요. |
| `mentionTooLarge` | `call.unanswered` | 결과 | 모두 | 남음 | 요청이 모델의 한도보다 커서 답하지 못했습니다. 나눠서 다시 멘션해 주세요. |
| `mentionOutputBlocked` | `call.unanswered` | 결과 | 모두 | 남음 | 모델 제공자의 내용 필터가 이 요청의 답을 막았습니다. 요청을 바꿔 다시 멘션해 주세요. |
| `mentionProviderRefused` | `call.unanswered` | 결과 | 모두 | 남음 | 모델 연결에 문제가 있어 답하지 못했습니다. 워크스페이스 오너에게 알려 주세요. |
| `mentionExpired` | `call.unanswered` | 결과 | 모두 | 남음 | 답을 실행할 서버가 없어 답하지 못했습니다. 다시 멘션하고, 계속되면 워크스페이스 오너에게 알려 주세요. |
| `mentionExpiredShort` | `call.unanswered` | 결과 | 모두 | 남음 | 지금은 답할 수 없습니다. 잠시 뒤 다시 멘션해 주세요. |
| `mentionUnfinished` | `call.unanswered` | 결과 | 모두 | 남음 | 오류로 답을 마치지 못했습니다. 다시 멘션해 주세요. |
| `agentInactive` | `call.stopped` | 결과 | 모두 | 남음 | 에이전트가 멈춰 있어 답하지 못합니다. 에이전트 관리자에게 문의하고, 정지가 풀린 뒤 다시 멘션해 주세요. |
| `workspaceStopped` | `call.stopped` | 결과 | 모두 | 남음 | 워크스페이스가 긴급 정지되어 요청을 받지 않습니다. 워크스페이스 오너에게 문의해 주세요. |
| `releaseUnavailable` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 에이전트의 모델 연결이 꺼졌거나 모델이 목록에서 빠져 시작하지 못했습니다. 에이전트 관리자가 웹 콘솔에서 연결과 모델을 다시 골라야 합니다. |
| `releaseUnreadable` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 에이전트의 지금 설정을 읽지 못해 시작하지 못했습니다. 워크스페이스 오너가 새 버전으로 올리거나, 에이전트 관리자가 변경 이력에서 다른 설정을 써야 합니다. |
| `agentDeleted` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 삭제된 에이전트라 이 작업은 시작할 수 없습니다. |
| `repositoryRequired` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 쓸 수 있는 저장소가 없거나 GitHub 설정을 읽지 못해 시작하지 못했습니다. 에이전트 관리자에게 웹 콘솔의 GitHub 설정을 확인해 달라고 해 주세요. |
| `taskRepository` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 고른 저장소를 이 에이전트가 쓸 수 없어 작업을 시작하지 않았습니다. |
| `noRequestRight` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서 이 에이전트에게 요청할 권한이 없습니다. |
| `noUseRight` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 에이전트를 쓸 권한이 없습니다. 에이전트 관리자에게 문의해 주세요. |
| `restrictedByAdmin` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 워크스페이스 오너가 제한해 이 일을 할 수 없습니다. 필요하면 워크스페이스 오너에게 문의해 주세요. |
| `callerLimitedRepository` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없습니다. |
| `callerLimitedCredential` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 에이전트의 자격 설정을 쓸 수 없습니다. |
| `callerLimitedMcpServer` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없습니다. |
| `callerLimitedTool` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 도구를 쓸 수 없습니다. |
| `taskChannel` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서는 작업을 시작할 수 없습니다. |
| `taskNoRight` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 작업을 시작할 권한이 없습니다. |
| `routeNoRight` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업에 이어서 맡길 권한이 없습니다. |
| `guestDisabled` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 워크스페이스는 게스트의 에이전트 사용을 허용하지 않습니다. |
| `membersOnly` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 워크스페이스 멤버만 쓸 수 있는 에이전트입니다. |
| `outOfShare` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 공유 범위 밖의 세션이라 요청할 수 없습니다. 세션을 시작한 사람에게 공유를 요청해 주세요. |
| `channelOff` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서는 에이전트가 꺼져 있습니다. |
| `dmOff` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 개인 대화를 받지 않는 에이전트입니다. |
| `channelUnbound` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널은 에이전트에 연결되지 않았습니다. 에이전트 관리자나 워크스페이스 오너에게 연결을 요청해 주세요. |
| `pendingApproval` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널은 승인 대기 중입니다. 에이전트 관리자가 웹 콘솔에서 승인하면 답합니다. |
| `noActiveRelease` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 아직 게시되지 않은 에이전트입니다. 웹 콘솔에서 써 본 뒤 게시하면 Slack에서 쓸 수 있습니다. |
| `sharedChannelOff` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서는 답하지 않도록 설정되어 있습니다. 1:1 대화에서 말해 주세요. |
| `workViewOnly` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드의 작업은 보기만 할 수 있습니다. 새 스레드에서 멘션해 주세요. |
| `workEnded` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드의 작업은 끝났습니다. 새 스레드에서 멘션해 주세요. |
| `codeChannelOver` | `call.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널의 작업은 끝났습니다. 더 맡기려면 원래 스레드에서 멘션해 주세요. |
| `connect` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정 연결이 확인되지 않아 요청을 받지 못했습니다. 웹에서 연결해 주세요. |
| `taskConnect` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정 연결이 확인되지 않아 작업을 시작하지 못했습니다. 웹 콘솔에서 연결해 주세요. |
| `routeConnect` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정 연결이 확인되지 않아 작업에 맡기지 못했습니다. 웹 콘솔에서 연결해 주세요. |
| `restart.link_first` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정을 연결한 사람만 다시 걸 수 있습니다. 연결한 뒤 다시 눌러 주세요. |
| `routineCardUnlinked` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정을 연결한 사람만 누를 수 있습니다. 웹 콘솔에서 연결해 주세요. |
| `routinePauseUnlinked` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | 여기서는 Slack 계정을 연결한 사람만 멈출 수 있습니다. 웹 콘솔에서 연결해 주세요. |
| `routineResumeUnlinked` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정을 연결한 사람만 다시 켤 수 있습니다. 웹 콘솔에서 연결해 주세요. |
| `followUpStopUnlinked` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정을 연결한 사람만 끌 수 있습니다. 웹 콘솔에서 연결해 주세요. |
| `wait.unlinked` | `call.unlinked` | 한 사람의 답 | 한 사람 | 내려감 | Slack 계정을 연결한 사람만 끌 수 있습니다. 웹 콘솔에서 연결해 주세요. |
| `authorUnconfirmed` | `call.unidentified` | 한 사람의 답 | 한 사람 | 내려감 | Slack에서 보낸 사람을 확인하지 못해 처리하지 못했습니다. 잠시 뒤 다시 멘션해 주세요. |
| `storageLimit` | `call.unstored` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.taskNotStarted`) | 내려감 | 저장 한도가 모자라 요청을 받지 못했습니다. 워크스페이스 오너에게 '받은 메시지 보관 용량'을 늘려 달라고 요청해 주세요. |
| `budgetAccountTeam` | `call.over_budget` | 결과 | 모두 | 남음 | 팀의 이번 달 예산을 다 써서 답하지 못했습니다. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다. |
| `budgetAccountAgent` | `call.over_budget` | 결과 | 모두 | 남음 | 에이전트의 이번 달 예산을 다 써서 답하지 못했습니다. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다. |
| `budgetAccountAgentAndUnknownPrice` | `call.over_budget` | 결과 | 모두 | 남음 | 에이전트의 이번 달 예산을 다 썼고 비용을 셀 수 없는 호출이나 모델도 있어 답하지 못했습니다. 워크스페이스 오너에게 예산과 모델을 확인해 달라고 해 주세요. |
| `budgetReserve` | `call.over_budget` | 결과 | 모두 | 남음 | 남은 예산이 한 번 부르기에 모자라 답하지 못했습니다. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다. |
| `budgetHeld` | `call.over_budget` | 결과 | 모두 | 남음 | 다른 일이 남은 예산을 잡고 있어 답하지 못했습니다. 그 일이 끝난 뒤 다시 멘션해 주세요. |
| `budgetReserveUnasked` | `call.over_budget` | 결과 | 모두 | 남음 | 남은 예산이 한 번 부르기에 모자라 스스로 답하지 않았습니다. 다음 달 1일(UTC)에 풀리고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다. |
| `budgetHeldUnasked` | `call.over_budget` | 결과 | 모두 | 남음 | 다른 일이 남은 예산을 잡고 있어 스스로 답하지 않았습니다. 그 일이 끝난 뒤 멘션해 주세요. |
| `budgetAccountUser` | `call.unpaid` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.requestUnanswered`) | 내려감 | 내 이번 달 예산을 다 써서 답하지 못했습니다. 다음 달 1일(UTC)에 풀립니다. |
| `agentBudgetZeroAdmin` | `call.unpaid` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.requestUnanswered`) | 내려감 | 월 예산이 $0이라 움직이지 않습니다. 예산을 정하면 바로 움직입니다. |
| `agentBudgetZeroAgentAdmin` | `call.unpaid` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.requestUnanswered`) | 내려감 | 월 예산이 $0이라 움직이지 않습니다. 워크스페이스 오너({admins})가 예산을 정하면 움직입니다. |
| `agentBudgetZeroMember` | `call.unpaid` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.requestUnanswered`) | 내려감 | 월 예산이 없어 지금은 움직이지 않습니다. 워크스페이스 오너({admins})가 예산을 정하면 쓸 수 있습니다. |
| `agentUnavailable` | `call.unpaid` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 쓸 수 없습니다. |
| `budgetUntold` | `call.unpaid` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 답할 수 없습니다. 이 에이전트를 관리하는 사람에게 알려 주세요. |
| `sessionLimitUnknownPrice` | `call.unpriced` | 결과 | 모두 | 남음 | 비용을 셀 수 없어 모델을 부르지 않았습니다. 단가를 아는 모델로 새 작업을 맡기거나 워크스페이스 오너에게 문의해 주세요. |
| `unknownPriceTokens` | `call.unpriced` | 결과 | 모두 | 남음 | 비용을 셀 수 없어 모델을 부르지 않았습니다. 단가를 아는 모델로 바꾸거나, 이번 달 호출 때문이면 다음 달 1일(UTC)까지 기다려 주세요. |
| `sessionLimitSpend` | `session.over_limit` | 할 일 | 모두 | 결과로 바뀜 | 이 세션의 비용이나 토큰 한도에 닿아 이어 가지 못했습니다. 워크스페이스 오너가 세션 규칙에서 '세션당 최대 비용'과 '세션당 최대 토큰' 가운데 닿은 한도를 모두 올리면 풀립니다. |
| `workPausedOverBudget` | `session.limit_asked` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업이 정해진 한도에 닿아 이어 갈 수 없습니다. 워크스페이스 오너에게 한도를 올려 달라고 해 주세요. |
| `budgetAlert80` | `budget.crossed` | 결과 | 모두 | 남음 | 이번 달 예산의 80%를 썼습니다. 다 쓰면 모든 일을 멈추고 다음 달 1일에 다시 시작하며, 워크스페이스 오너가 예산을 올릴 수 있습니다. |
| `budgetAlert100` | `budget.crossed` | 결과 | 모두 | 남음 | 이번 달 예산을 다 써서 모든 일을 멈췄습니다. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다. |
| `budgetAlert100Short` | `budget.crossed` | 결과 | 모두 | 남음 | 남은 예산이 한 번 부르기에 모자라 모든 일을 멈췄습니다. 다음 달 1일에 다시 시작하고, 그 전에는 워크스페이스 오너가 예산을 올리면 풀립니다. |
| `githubRepositoryNotChosen` | `start.not_connected` | 결과 | 모두 | 남음 | 쓸 저장소가 골라지지 않아 시작하지 못했습니다. 에이전트 관리자가 저장소를 고른 뒤 다시 멘션해 주세요. |
| `githubSetupUnknown` | `start.not_connected` | 결과 | 모두 | 남음 | 쓸 수 있는 저장소가 없거나 GitHub 설정을 읽지 못해 시작하지 못했습니다. 워크스페이스 오너나 에이전트 관리자가 연결한 뒤 다시 멘션해 주세요. |
| `githubAppMissing` | `start.not_connected` | 결과 | 모두 | 남음 | 이 저장소에 GitHub App이 없어 시작하지 못했습니다. 워크스페이스 오너가 연결한 뒤 다시 멘션해 주세요. |
| `rolloutLowered` | `start.refused` | 결과 | 모두 | 남음 | 에이전트가 꺼져 있어 요청을 처리하지 못했습니다. |
| `taskFailed` | `start.refused` | 결과 | 모두 | 남음 | 작업을 시작하지 못했습니다. |
| `taskLate` | `start.refused` | 결과 | 모두 | 남음 | 시작하기로 한 지 24시간이 지나 시작하지 않았습니다. 아직 필요하면 다시 부탁해 주세요. |
| `routeFailed` | `start.refused` | 결과 | 모두 | 남음 | 작업에 넘기지 못했습니다. |
| `reminderTaskPaused` | `start.refused` | 결과 | 모두 | 남음 | 작업이 일시 정지되어 있어 리마인드를 전하지 못했습니다. 웹에서 작업을 다시 시작한 뒤 저를 멘션해 다시 부탁해 주세요. |
| `reminderNotPassedOn` | `start.refused` | 결과 | 모두 | 남음 | 리마인드를 작업에 전하지 못했습니다. 아직 필요하면 저를 멘션해 다시 부탁해 주세요. |
| `taskAgentStopped` | `start.refused` | 결과 | 모두 | 남음 | 에이전트가 긴급 정지되어 작업을 취소했습니다. |
| `taskWorkspaceStopped` | `start.refused` | 결과 | 모두 | 남음 | 워크스페이스가 긴급 정지되어 작업을 취소했습니다. |
| `taskChannelStopped` | `start.refused` | 결과 | 모두 | 남음 | 이 채널에서 에이전트가 긴급 정지되어 작업을 취소했습니다. |
| `taskStopOver` | `start.refused` | 결과 | 모두 | 남음 | 에이전트가 잠시 멈춰 이 부탁을 끝내지 못했습니다. 지금은 쓸 수 있으니 필요하면 다시 부탁해 주세요. |
| `failed` | `turn.failed` | 결과 | 모두 | 남음 | 오류로 요청을 처리하지 못했습니다. 잠시 뒤 다시 시도해 주세요. |
| `everyone.requestUnanswered` | `call.over_budget` | 결과 | 모두 | 남음 | 이 부탁에는 답하지 못했습니다. |
| `everyone.taskNotStarted` | `start.refused` | 결과 | 모두 | 남음 | 작업을 시작하지 못했습니다. |
| `workerGone` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 답이 중간에 끊겼습니다. 이미 된 일이 있는지 확인한 뒤 [이어서 하기]를 눌러 주세요. |
| `ownershipLost` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 서버 연결이 끊겨 작업이 멈췄습니다. 마지막 저장 뒤의 일을 확인한 뒤 [이어서 하기]를 눌러 주세요. |
| `storageUnavailable` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 저장 서버에 닿지 못해 이 요청에서 바뀐 파일을 저장하지 못했습니다. [이어서 하기]를 누르면 이 요청부터 다시 합니다. |
| `cutTurnGaveUp` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 작업이 끊겨 다시 시도했지만 잇지 못했습니다. [이어서 하기]를 누르면 이 요청부터 다시 합니다. |
| `answeredUnsaved` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 답은 나왔지만 작업 기록을 저장하지 못해, 이 답에서 말한 파일이나 바뀐 파일은 남지 않았을 수 있습니다. [처음부터 다시 하기]를 누르면 이 요청을 처음부터 다시 합니다. |
| `cutRoutineOfGuest` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 게스트가 마지막으로 저장한 루틴의 작업이 끊겼습니다. 내용을 확인한 뒤 [이어서 하기]를 눌러 주세요. |
| `cutRoutineUnconfirmed` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 멤버로 확인되지 않은 사람이 마지막으로 저장한 루틴의 작업이 끊겼습니다. 내용을 확인한 뒤 [이어서 하기]를 눌러 주세요. |
| `startFresh` | `turn.cut` | 할 일 | 모두 | 결과로 바뀜 | 답하기 전에 작업이 끊겼습니다. 이 스레드에 이어서 말하면 새로 시작합니다. |
| `turnStalled` | `turn.stalled` | 할 일 | 모두 | 결과로 바뀜 | 오래 진행이 없어 이번 작업을 멈췄습니다. 이어서 하려면 답글을 남겨 주세요. |
| `workPaused` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | 이 작업은 일시 정지되어 있습니다. 웹 세션에서 다시 시작하면 이어집니다. |
| `workPausedAwaitingInput` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | 답을 기다리다 일시 정지됐습니다. 웹의 세션에서 요청에 답하면 이어집니다. |
| `workPausedEmergencyStop` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | 에이전트를 긴급 정지할 때 이 작업도 일시 정지됐습니다. 웹 세션에서 다시 시작하면 이어집니다. |
| `workPausedHeavyTokenUse` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | 토큰을 많이 써서 멈췄습니다. 계속하려면 눌러 주세요. |
| `outsidePaused` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | 이 작업이 일시 정지됐습니다. 웹 세션에서 다시 시작하면 이어집니다. |
| `outsidePausedBy` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | {name} 님이 이 작업을 일시 정지했습니다. 웹 세션에서 다시 시작하면 이어집니다. |
| `workStopped` | `session.paused` | 할 일 | 모두 | 결과로 바뀜 | 이 작업은 멈춰 있습니다. 이어서 하려면 저를 멘션하거나 웹에서 다시 시작해 주세요. |
| `outsidePauseFailed` | `session.pause_failed` | 할 일 | 모두 | 결과로 바뀜 | 작업을 저장하지 못해 일시 정지하지 못했고, 하던 일이 끊겼습니다. 이 스레드에 이어서 말하면 다시 시작합니다. |
| `outsidePauseBlocked` | `session.pause_failed` | 할 일 | 모두 | 결과로 바뀜 | 작업을 저장하지 못해 일시 정지하지 못했습니다. 이어 가려면 웹에서 확인해 주세요. |
| `model.removed` | `session.model_removed` | 할 일 | 모두 | 결과로 바뀜 | `model_removed`: 쓰던 모델 {model}이(가) 연결의 사용할 모델에서 빠져 멈췄습니다. 워크스페이스 오너가 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 메시지를 다시 보내 주세요.<br>`connection_removed`: 모델 {model}을(를) 쓰던 연결이 꺼지거나 없어져 멈췄습니다. 워크스페이스 오너가 연결을 되살리거나, 에이전트 설정에서 다른 연결을 고른 뒤 새 세션을 시작해 주세요. |
| `save.waits` | `save.waits` | 할 일 | 모두 | 결과로 바뀜 | 작업이 끊겨 바깥에 한 일이 됐는지 확인하지 못했습니다: {doing}. 확인한 뒤 이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 가고, 그 뒤에 바꾼 파일은 남아 있지 않습니다. |
| `save.dropped` | `save.dropped` | 할 일 | 모두 | 결과로 바뀜 | `saves_failing`: 저장이 계속 실패해 작업을 멈췄고, 마지막 저장 뒤에 바꾼 파일은 남아 있지 않습니다. 이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 갑니다.<br>`session_limit`: 세션의 비용이나 토큰 한도에 닿아 작업을 멈췄고, 마지막 저장 뒤에 바꾼 파일은 남아 있지 않습니다. 워크스페이스 오너가 닿은 한도를 올린 뒤 말하면 마지막 저장({time})부터 이어 갑니다.<br>`model_removed`: 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈췄고, 마지막 저장 뒤에 바꾼 파일은 남아 있지 않습니다. 워크스페이스 오너가 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말하면 마지막 저장({time})부터 이어 갑니다.<br>`worker_replaced`: 서버를 교체하느라 작업을 멈췄고, 마지막 저장 뒤에 바꾼 파일은 남아 있지 않습니다. 이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 갑니다.<br>`server_stopped`: 서버가 내려가 작업이 멈췄고, 마지막 저장 뒤에 바꾼 파일은 남아 있지 않습니다. 이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 갑니다.<br>`saves_failing_never`: 저장이 계속 실패해 작업을 멈췄고, 저장된 것이 없어 바꾼 파일은 남아 있지 않을 수 있습니다. 이 스레드에 이어서 말하면 새로 시작합니다.<br>`session_limit_never`: 세션의 비용이나 토큰 한도에 닿아 작업을 멈췄고, 저장된 것이 없어 바꾼 파일은 남아 있지 않을 수 있습니다. 워크스페이스 오너가 닿은 한도를 올린 뒤 말하면 새로 시작합니다.<br>`model_removed_never`: 쓰던 모델이 연결의 사용할 모델에서 빠져 작업을 멈췄고, 저장된 것이 없어 바꾼 파일은 남아 있지 않을 수 있습니다. 워크스페이스 오너가 모델을 다시 켜거나 에이전트의 모델을 바꾼 뒤 말하면 새로 시작합니다.<br>`worker_replaced_never`: 서버를 교체하느라 작업을 멈췄고, 저장된 것이 없어 바꾼 파일은 남아 있지 않을 수 있습니다. 이 스레드에 이어서 말하면 새로 시작합니다.<br>`server_stopped_never`: 서버가 내려가 작업이 멈췄고, 저장된 것이 없어 바꾼 파일은 남아 있지 않을 수 있습니다. 이 스레드에 이어서 말하면 새로 시작합니다. |
| `save.held_by_shutdown` | `session.shutdown_held` | 할 일 | 모두 | 결과로 바뀜 | 서버가 거듭 내려가 스스로 이어 가기를 멈췄습니다. 이 스레드에 답하면 하던 곳에서 이어 갑니다. |
| `save.unsaved_by_shutdown` | `save.shutdown` | 결과 | 모두 | 남음 | 서버가 내려가 하던 작업을 저장하지 못했습니다. 마지막 저장 뒤의 변경은 남지 않았을 수 있습니다. |
| `save.fell_back` | `save.restored` | 결과 | 모두 | 남음 | `earlier_save`: 마지막 저장을 되살리지 못해 그 전 저장에서 이어 갑니다. 그 뒤에 바뀐 파일과 에이전트가 기억하던 대화는 남아 있지 않습니다.<br>`last_save`: 마지막 저장({time})부터 이어서 했습니다. 그 뒤에 바꾼 파일은 남아 있지 않습니다.<br>`stopped`: 긴급 정지로 끊겨 마지막 저장({time})부터 이어서 했습니다. 그 뒤에 바꾼 파일은 남아 있지 않습니다.<br>`stopped_never`: 긴급 정지로 끊겼을 때 저장된 것이 없어 새로 시작했습니다. 그 전에 하던 작업은 기억하지 못하고, 바꾼 파일은 남아 있지 않을 수 있습니다. |
| `save.not_restored` | `save.restored` | 결과 | 모두 | 남음 | `paths`: 저장에 담기지 않아 되살리지 못한 것이 있습니다: {list}. 필요하면 다시 만들어 주세요.<br>`stashes`: 되살리지 못한 stash가 있습니다: {list}. 필요하면 다시 만들어 주세요.<br>`both`: 되살리지 못한 파일과 stash가 있습니다: {list}. 필요하면 다시 만들어 주세요. |
| `save.replaced` | `save.restored` | 결과 | 모두 | 남음 | `merged`: 시작한 커밋이 저장소에서 없어져 바꾼 것을 브랜치의 지금 코드에 합쳤습니다.<br>`check`: 시작한 커밋이 저장소에서 없어져 바꾼 것을 브랜치의 지금 코드에 합쳤습니다. 확인해 주세요: {left}. |
| `save.limit` | `save.failing` | 결과 | 모두 | 내려감 | `workspace`: 저장본이 {limit}를 넘어 저장하지 못하고 있고, 계속되면 바꾼 것이 사라집니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기고, 커밋했다면 그 커밋도 되돌려 주세요.<br>`bundle`: 커밋 묶음이 {limit}를 넘어 저장하지 못하고 있고, 계속되면 바꾼 것이 사라집니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기고, 커밋했다면 그 커밋도 되돌려 주세요.<br>`file`: {limit}를 넘는 파일이 있어 저장하지 못하고 있고, 계속되면 바꾼 것이 사라집니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기고, 커밋했다면 그 커밋도 되돌려 주세요.<br>`tracked_changes`: 지난 저장 뒤 바뀐 파일이 {limit}를 넘어 저장하지 못하고 있고, 계속되면 바꾼 것이 사라집니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기고, 커밋했다면 그 커밋도 되돌려 주세요.<br>`untracked_files`: 추적하지 않는 파일이 {limit}개를 넘어 저장하지 못하고 있고, 계속되면 바꾼 것이 사라집니다. 그 파일을 지우거나 .gitignore에 넣어 주세요. |
| `save.failing` | `save.failing` | 결과 | 모두 | 내려감 | `submodule_changed`: {it} 안에 커밋하지 않은 변경이 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 그 변경을 submodule의 원격 저장소에 올리거나 되돌려 달라고 말해 주세요.<br>`submodule_unpushed`: {it}에 원격에 없는 커밋이나 stash가 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. submodule의 원격 저장소에 올리거나, 필요 없으면 없애 달라고 말해 주세요.<br>`submodule_remote_silent`: {it}의 원격이 답하지 않아 커밋을 확인하지 못해 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 계속되면 워크스페이스 오너에게 그 원격의 주소와 네트워크를 확인해 달라고 해 주세요.<br>`submodule_remote_barred`: {it}의 원격을 지금은 확인할 수 없어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 저를 멘션하고 `!restart`를 쓰면 마지막 저장부터 새로 시작합니다.<br>`submodule_moved`: {it}의 커밋이 이 저장소에 적힌 커밋과 달라 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 바뀐 커밋을 이 저장소에 반영하거나 원래 커밋으로 되돌려 달라고 말해 주세요.<br>`submodule_folder`: {it}의 폴더를 git이 읽지 못하거나 다른 파일이 들어 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 그 폴더를 원래대로 돌려놓아 달라고 말해 주세요.<br>`nested_repository`: 작업 공간 안에 저장할 수 없는 {it} 폴더가 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 필요한 것을 원격에 올린 뒤 그 폴더를 지워 달라고 말해 주세요.<br>`merge_conflict`: {it}의 병합 충돌이 풀리지 않아 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 충돌을 풀거나 병합을 취소해 달라고 말해 주세요.<br>`git_setup`: 저장소의 git 상태가 얕은 clone처럼 저장할 수 없는 모양이라 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 저장할 수 있는 상태로 바꿔 달라고 말해 주세요.<br>`file_rewritten`: {it}의 내용이 .gitattributes의 규칙과 맞지 않아 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 파일이나 규칙을 서로 맞춰 달라고 말해 주세요.<br>`file_name`: 이름이 UTF-8이 아니어서 읽을 수 없는 파일이 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 그 파일의 이름을 바꾸거나 지워 달라고 말해 주세요.<br>`file_type`: 링크나 소켓처럼 일반 파일이 아닌 {it}이(가) 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 필요 없으면 지워 달라고 말해 주세요.<br>`changing`: 저장하는 동안 파일이 계속 바뀌어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 파일을 쓰는 프로그램이 돌고 있으면 멈춰 달라고 말해 주세요.<br>`program_running`: 아직 돌고 있는 프로그램이 있어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 필요 없으면 멈춰 달라고 말해 주세요.<br>`too_large`: 작업 공간이 저장할 수 있는 크기를 넘어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 필요 없는 큰 파일을 지워 달라고 말해 주세요.<br>`git_limit`: 저장할 때 git이 쓸 수 있는 메모리나 시간, 크기를 넘어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 필요 없는 아주 큰 파일이나 변경을 지워 달라고 말해 주세요.<br>`contents_missing`: 저장에 필요한 예전 파일의 내용이 작업 공간과 저장소에 없어 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 그 내용이 있는 원격에서 받거나, 그 내용이 필요한 커밋을 빼 달라고 말해 주세요.<br>`repository_unreachable`: 저장에 필요한 예전 파일을 저장소에서 받지 못해 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 남겨야 할 것은 지금 여기에 보내 달라고 말해 주세요.<br>`storage`: 저장 서버에 올리지 못해 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 남겨야 할 것은 지금 여기에 보내 달라고 말해 주세요.<br>`storage_push`: 저장 서버에 올리지 못해 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 남겨야 할 것은 지금 GitHub에 올려 달라고 말해 주세요.<br>`unknown`: 까닭은 확인하지 못했지만 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 남겨야 할 것은 지금 여기에 보내 달라고 말해 주세요.<br>`unknown_push`: 까닭은 확인하지 못했지만 바꾼 것을 저장하지 못하고 있으며, 사라질 수 있습니다. 남겨야 할 것은 지금 GitHub에 올려 달라고 말해 주세요. |
| `save.turn_waits` | `save.failing` | 결과 | 모두 | 내려감 | `saves`: 앞선 작업을 아직 저장하지 못해 기다리고 있으며, 저장되면 시작합니다. 기다리지 않으려면 저를 멘션하고 `!restart`를 써 주세요(저장하지 못한 일은 사라질 수 있습니다).<br>`stuck`: 앞선 작업을 저장할 수 없어 시작하지 못하고 있습니다. 계속하려면 저를 멘션하고 `!restart`를 써 주세요(저장하지 못한 일은 사라질 수 있습니다). |
| `session.runtime_retired` | `session.runtime_retired` | 할 일 | 모두 | 결과로 바뀜 | 저장을 되살릴 실행 환경이 철회되어 세션이 멈췄습니다. 서버 운영자가 새로 넣으면 되살릴 수 있고, 웹에서 저장 없이 이어 가거나 닫을 수도 있습니다. |
| `session.worker_outdated` | `session.worker_outdated` | 할 일 | 모두 | 결과로 바뀜 | 이 세션을 이을 worker가 하루 동안 없어 멈췄습니다. 서버 운영자가 worker를 업데이트한 뒤 세션을 열어 이어 갈 방법을 골라 주세요. |
| `transcript.full` | `session.record_full` | 할 일 | 모두 | 결과로 바뀜 | 대화 기록이 가득 차 이 세션은 더 이어 갈 수 없습니다. 새 세션을 열거나 웹에서 [새로 시작]을 눌러 이어 가 주세요. |
| `transcript.near_full` | `session.record_near_full` | 결과 | 모두 | 남음 | 대화 기록이 담을 수 있는 크기의 80%를 넘었습니다. 대화가 요약되어 줄기 전에 그 크기를 넘으면 이 세션을 이어 갈 수 없으니, 지금 일을 마무리하고 새 세션으로 옮겨 주세요. |
| `repository.base_refused` | `session.base_refused` | 할 일 | 모두 | 결과로 바뀜 | `own`: 저장소에 접근할 수 없어 세션을 이어 가지 못합니다. 접근 권한을 되돌린 뒤 웹에서 [다시 열기]를 눌러 주세요.<br>`attached`: 이 세션에 붙인 저장소 `{repository}`에 접근할 수 없어 세션을 이어 가지 못합니다. 접근 권한을 되돌린 뒤 웹에서 [다시 열기]를 눌러 주세요. |
| `repository.setup_stopped` | `session.commands_stopped` | 결과 | 모두 | 남음 | {name} 저장소의 명령이 세 번 연속 실패해 이 세션에서는 건너뜁니다. 다시 실행하려면 설정 파일을 고치거나 새 세션을 열어 주세요. |
| `session.settings_kept` | `session.settings_kept` | 결과 | 모두 | 남음 | `engine_changed`: 새 설정은 다른 엔진으로 돌아 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`connection_missing`: 새 설정의 모델 연결이 꺼졌거나 없어 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`model_removed`: 새 설정의 모델이 연결의 사용할 모델에서 빠져 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`runtime_unshipped`: 새 설정의 런타임 버전을 지금 worker 이미지가 싣지 않아 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`credential_unbound`: 새 설정이 쓰는 자격 증명이 에이전트에 연결되지 않아 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`caller_limited`: 세션을 시작했거나 기다리는 메시지를 보낸 사람의 호출자 제한이 새 설정을 막아 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`spec_unverified`: 새 설정을 확인하지 못해 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다.<br>`skills_unresolved`: 새 설정의 스킬을 실을 수 없어 바뀐 설정을 이 대화에 적용하지 못했습니다. 앞 설정으로 계속합니다. |
| `session.seat_stopped` | `session.seat_lost` | 결과 | 모두 | 남음 | 배경 작업이 끝나기 전에 멈췄습니다. 필요하면 다시 띄워 달라고 요청해 주세요. |
| `needsPersonRecovery` | `session.recovery` | 할 일 | 모두 | 결과로 바뀜 | 작업을 어떻게 이어 갈지 정해 주세요. 세션에서 정하면 이어집니다. |
| `needsPersonInput` | `session.needs_input` | 할 일 | 모두 | 결과로 바뀜 | 답이 필요한 요청이 있습니다. 세션에서 답하면 이어집니다. |
| `workPausedInputHeld` | `session.input_held` | 할 일 | 모두 | 결과로 바뀜 | 작업이 답을 기다리며 멈춰 있어 이 메시지를 받아 두었습니다. 웹의 세션에서 요청에 답하면 이어서 처리합니다. |
| `workWaitsInputHeld` | `session.input_kept` | 한 사람의 답 | 한 사람 | 내려감 | 메시지를 받아 두었습니다. 위의 승인이나 답 요청에 답하면 이어서 처리합니다. |
| `botTalkWaitsForPerson` | `bot.talked_long` | 할 일 | 모두 | 결과로 바뀜 | 봇과 진전 없이 주고받아 여기서 기다립니다. 사람이 이 스레드에 글을 쓰면 이어 갑니다. |
| `cleanupNoticeSession` | `session.cleanup` | 할 일 | 모두 | 결과로 바뀜 | {days}일 동안 쓰지 않아 이 세션의 기록과 파일이 지워질 예정입니다. {time} 전에 이 스레드에 글을 쓰거나 워크스페이스 오너가 콘솔에서 대화를 숨기면 지우지 않습니다. |
| `cleanupNoticeOwn` | `session.cleanup` | 할 일 | 모두 | 결과로 바뀜 | {days}일 동안 쓰지 않아 이 세션의 기록과 파일이 지워질 예정입니다. {time} 전에 여기에 글을 쓰거나 콘솔에서 대화를 숨기면 지우지 않습니다. |
| `answer.withheld` | `turn.withheld` | 결과 | 모두 | 남음 | `unconfirmed`: 다른 대화에서 읽은 내용을 여기에 보여도 되는지 확인하지 못해 답을 올리지 않았습니다. 다시 물어봐 주세요.<br>`late`: 답이 늦어져 올리지 않았습니다. 다시 물어봐 주세요.<br>`copied`: 찾은 글을 그대로 옮기지 않고는 답을 쓰지 못했습니다. 원래 글은 Slack 검색에서 확인해 주세요. |
| `answer.unconfirmed` | `turn.unconfirmed` | 결과 | 모두 | 남음 | 답을 보냈는지 확인하지 못했습니다. 웹에서 확인해 주세요. |
| `answer.notSent` | `turn.unconfirmed` | 결과 | 모두 | 남음 | 답을 Slack에 올리지 못했습니다. 웹에서 확인해 주세요. |
| `answer.empty` | `turn.unposted` | 결과 | 모두 | 남음 | 답변을 마쳤습니다. 내용은 웹에서 확인해 주세요. |
| `answer.files_left_out` | `turn.answered` | 결과 | 모두 | 남음 | `unsent`: 파일 {count}개는 Slack에 올리지 못했습니다. 이유와 파일은 세션에서 볼 수 있습니다.<br>`unsure`: 파일 {count}개가 Slack에 올라갔는지 확인하지 못했습니다. 세션에서 받아 주세요. |
| `answer.files_on_web` | `turn.answered` | 결과 | 모두 | 남음 | 만든 파일이 {count}개 있습니다. 세션에서 받아 주세요. |
| `sessionStopped` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 작업을 멈췄습니다. 이어서 하려면 다시 멘션해 주세요. |
| `sessionStoppedQueued` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 작업을 멈췄고, 기다리던 메시지 {count}개도 처리하지 않았습니다. 이어서 하려면 다시 멘션해 주세요. |
| `taskStoppedBeforeStart` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 시작하기 전에 멈추고 닫았습니다. 다시 하려면 새로 맡겨 주세요. |
| `taskStoppedBeforeStartQueued` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 시작하기 전에 닫았고, 기다리던 메시지 {count}개도 처리하지 않았습니다. 다시 하려면 새로 맡겨 주세요. |
| `turnStopped` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 하던 작업만 멈췄습니다. 다른 글이나 일이 오면 다시 움직일 수 있습니다. |
| `turnStoppedQueued` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 멈췄고, 보내신 글 중 기다리던 {count}개는 처리하지 않습니다. 다른 글이나 일이 오면 다시 움직일 수 있습니다. |
| `sessionStoppedOthersWait` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 하던 작업을 멈췄습니다. 기다리던 다른 요청으로 이어 갑니다. |
| `sessionStoppedQueuedOthersWait` | `turn.stopped` | 결과 | 모두 | 남음 | 요청하신 대로 멈췄고, 보내신 글 중 기다리던 {count}개는 처리하지 않습니다. 기다리던 다른 요청으로 이어 갑니다. |
| `outsideInterrupted` | `turn.stopped` | 결과 | 모두 | 남음 | 지금 하던 일만 멈췄습니다. 이 스레드에 이어서 말하면 다시 합니다. |
| `outsideInterruptedBy` | `turn.stopped` | 결과 | 모두 | 남음 | {name} 님이 지금 하던 일만 멈췄습니다. 이 스레드에 이어서 말하면 다시 합니다. |
| `outsideInterruptedNext` | `turn.stopped` | 결과 | 모두 | 남음 | 지금 하던 일만 멈췄습니다. |
| `outsideInterruptedNextBy` | `turn.stopped` | 결과 | 모두 | 남음 | {name} 님이 지금 하던 일만 멈췄습니다. |
| `outsideStopped` | `turn.stopped` | 결과 | 모두 | 남음 | 이 작업에서 하던 일을 멈췄습니다. |
| `outsideSourceDeleted` | `turn.stopped` | 결과 | 모두 | 남음 | 원래 글이 지워져 작업을 멈췄습니다. 계속하려면 이 스레드가 아니라 새 글로 다시 부탁해 주세요. |
| `outsideEnded` | `session.ended` | 결과 | 모두 | 남음 | 이 작업이 끝났습니다. |
| `outsideEndedBy` | `session.ended` | 결과 | 모두 | 남음 | {name} 님이 이 작업을 끝냈습니다. |
| `emergencyStop` | `agent.stopped` | 결과 | 모두 | 남음 | 에이전트 관리자나 워크스페이스 오너가 이 에이전트를 멈췄습니다. |
| `restarted` | `session.restarted` | 결과 | 모두 | 남음 | 새로 시작해, 저장한 파일은 그대로지만 앞 대화는 이어받지 않습니다. 할 일을 이 스레드에 다시 써 주세요. |
| `commandHelp` | `command.help` | 한 사람의 답 | 한 사람 | 내려감 | 저를 멘션하고 명령만 써 주세요.<br>• `!help` 쓸 수 있는 명령 보기(나만 보입니다)<br>• `!status` 지금 하는 일 보기(나만 보입니다)<br>• `!mute` / `!unmute` 이 스레드에서 조용히 하기 / 다시 답하기<br>• `!restart` 지금까지의 대화를 잊고 새로 시작하기(저장한 작업 파일은 그대로입니다)<br>• 끊긴 작업 이어 하기: 작업이 끊긴 스레드에서 저를 멘션만 하기 |
| `commandHelpStop` | `command.help` | 한 사람의 답 | 한 사람 | 내려감 | 저를 멘션하고 명령만 써 주세요.<br>• `!help` 쓸 수 있는 명령 보기(나만 보입니다)<br>• `!status` 지금 하는 일 보기(나만 보입니다)<br>• `!mute` / `!unmute` 이 스레드에서 조용히 하기 / 다시 답하기<br>• `!restart` 지금까지의 대화를 잊고 새로 시작하기(저장한 작업 파일은 그대로입니다)<br>• 끊긴 작업 이어 하기: 작업이 끊긴 스레드에서 저를 멘션만 하기<br>• 멈추기: 작업을 맡긴 사람이 그 스레드에 `그만`, `멈춰`, `stop` 중 하나만 쓰기 |
| `commandUnknown` | `command.unknown` | 한 사람의 답 | 한 사람 | 내려감 | 모르는 명령입니다. `!help`로 쓸 수 있는 명령을 볼 수 있습니다. |
| `stopFailed` | `turn.stop_failed` | 한 사람의 답 | 한 사람 | 내려감 | 작업을 멈추지 못했습니다. 기다리던 글은 취소됐을 수 있으니 웹의 세션에서 확인해 주세요. |
| `stopGaveUp` | `turn.stop_failed` | 한 사람의 답 | 한 사람 | 내려감 | 작업을 멈추지 못했습니다. 기다리던 글은 취소됐을 수 있으니 잠시 뒤 다시 시도해 주세요. |
| `restartFailed` | `turn.stop_failed` | 한 사람의 답 | 한 사람 | 내려감 | 새로 시작하지 못했습니다. 기다리던 글은 취소됐을 수 있으니 웹의 세션에서 확인해 주세요. |
| `restartGaveUp` | `turn.stop_failed` | 한 사람의 답 | 한 사람 | 내려감 | 새로 시작하지 못했습니다. 기다리던 글은 취소됐을 수 있으니 잠시 뒤 다시 시도해 주세요. |
| `statusRunning` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 이번 작업은 {count}분째입니다. |
| `statusRetrying` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 다시 시도하는 중입니다({count}번째). |
| `statusAnswering` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 지금 답을 만들고 있습니다. |
| `statusStarting` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 곧 시작합니다. |
| `statusWaitingTurn` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 차례를 기다리고 있습니다({count}초째). |
| `statusQueued` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 기다리는 글이 {count}개 있습니다. |
| `statusLate` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 답이 늦어지고 있습니다. |
| `statusNeedsInput` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 답이 필요한 요청이 {count}건 있습니다. 이 스레드의 카드나 웹에서 답해 주세요. |
| `statusCutOff` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 하던 작업이 끊겨 있습니다. 저를 멘션만 하면 마지막 저장부터 이어 갑니다. |
| `statusHeld` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 하던 작업이 끊겨 있습니다. 답하면 하던 곳에서 이어 갑니다. |
| `statusWaitsAtSave` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 작업이 끊겨 있습니다. 이 스레드에 이어서 말하면 마지막 저장({time})부터 이어 갑니다. |
| `statusIdle` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 진행 중인 일이 없습니다. 마지막 답은 {time}에 끝났습니다. |
| `statusNothing` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 진행 중인 일이 없습니다. |
| `statusMuted` | `command.status` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드는 음소거되어 있습니다. |
| `request.permission` | `request.opened` | 할 일 | 모두 | 결과로 바뀜 | 도구 사용 허용이 필요합니다. |
| `request.granted` | `request.opened` | 할 일 | 모두 | 남음 | 허용했습니다. |
| `request.overUntold` | `request.opened` | 할 일 | 모두 | 남음 | 이 요청은 끝났습니다. |
| `request.refused` | `request.opened` | 할 일 | 모두 | 남음 | 거절되어 실행하지 않습니다. |
| `request.over` | `request.opened` | 할 일 | 모두 | 남음 | 아무도 답하지 않아 요청이 만료됐습니다. |
| `requestsCancelledTeamChanged` | `request.opened` | 할 일 | 모두 | 남음 | 담당 팀이 바뀌어 기다리던 요청을 취소했습니다. 아직 필요하면 다시 요청해 주세요. |
| `approvalWaitParked` | `request.parked` | 할 일 | 모두 | 결과로 바뀜 | 이 작업이 승인이나 답을 기다리며 멈춰 있습니다. {time}까지 위 요청에 답하면 이어집니다. |
| `approvalWaitReminder` | `request.parked` | 할 일 | 모두 | 결과로 바뀜 | 이 작업이 승인이나 답을 기다리며 멈춰 있습니다. {time}까지 위 요청에 답하면 이어집니다. |
| `approvalWaitLastDay` | `request.parked` | 할 일 | 모두 | 결과로 바뀜 | 이 작업이 승인이나 답을 기다리며 멈춰 있습니다. 요청은 내일 {time}에 만료되니 그 전에 답해 주세요. |
| `approvalWaitExpired` | `request.expired` | 할 일 | 모두 | 결과로 바뀜 | 요청의 기한이 지나 작업을 멈췄습니다. 위 요청에 답하면 이어집니다. |
| `approvalWaitEnded` | `request.expired` | 할 일 | 모두 | 결과로 바뀜 | 답이 없이 요청의 기한이 지나 작업을 멈췄습니다. 세션에 이어서 말하면 다시 합니다. |
| `approvalWaitCut` | `request.expired` | 할 일 | 모두 | 결과로 바뀜 | 요청의 기한이 지나 작업이 끊겼고, 바깥에 이미 반영됐을 수 있습니다. 확인한 뒤 세션에 이어서 말하면 다시 합니다. |
| `allow.unused` | `request.unused` | 결과 | 모두 | 남음 | 허용한 일이 실행되지 않은 채 작업이 끝났습니다. 아직 필요하면 다시 요청해 주세요. |
| `noApprover` | `request.no_one` | 결과 | 모두 | 남음 | 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자를 지정해 주세요. |
| `noApproverChannel` | `request.no_one` | 결과 | 모두 | 남음 | 이 채널에 승인할 수 있는 사람이 없어 진행하지 않았습니다. 에이전트 관리자가 채널에 참여하고 Slack 계정을 연결하게 해 주세요. |
| `account.ask` | `account.asked` | 할 일 | 한 사람 (모두에게는 `account.asked`) | 결과로 바뀜 | 이 {place}에서 내 {server} 계정을 쓸까요? 답은 올리기 전에 먼저 보여 드립니다. |
| `account.connect` | `account.asked` | 할 일 | 한 사람 (모두에게는 `account.asked`) | 결과로 바뀜 | 이 일에는 {server} 계정이 필요합니다. 웹에서 연결하면 이 {place}에서 쓸지 묻겠습니다. |
| `account.chosen` | `account.asked` | 할 일 | 한 사람 | 내려감 | 이 {place}에서 내 {server} 계정을 씁니다. 답은 올리기 전에 먼저 보여 드립니다. |
| `account.asked` | `account.waits` | 결과 | 모두 | 내려감 | {name} 님의 확인을 기다리고 있습니다. |
| `account.working` | `account.waits` | 결과 | 모두 | 내려감 | `whole`: 작업하고 있습니다.<br>`rest`: 나머지 작업을 하고 있습니다. |
| `account.hold` | `account.answer_held` | 할 일 | 한 사람 (모두에게는 `account.asked`) | 결과로 바뀜 | 이 답을 {place}에 올릴까요? 올리면 채널 사람과, 웹에서 이 에이전트를 쓸 수 있는 사람이 모두 봅니다. |
| `account.used` | `turn.answered` | 결과 | 모두 | 남음 | `named`: {name} 님의 {server} 계정을 썼습니다.<br>`unnamed`: {name} 님의 계정을 썼습니다. |
| `account.checking` | `account.post_held` | 결과 | DM | 남음 | 결과를 올리기 전에 그 비공개 채널에 있는지 Slack에서 확인하고 있습니다. 확인되면 올리겠습니다. |
| `account.notInChannel` | `account.post_held` | 결과 | DM | 남음 | 그 비공개 채널에 없어 결과를 올리지 않았습니다.<br>[웹에서 결과 보기] |
| `account.notChecked` | `account.post_held` | 결과 | DM | 남음 | 그 비공개 채널에 있는지 확인하지 못해 결과를 올리지 않았습니다.<br>[웹에서 결과 보기] |
| `account.keptPrivate` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업을 완료했습니다.<br>결과는 {name} 님에게만 전달했습니다.<br>`rest`: 나머지 작업을 완료했습니다.<br>결과는 {name} 님에게만 전달했습니다. |
| `account.noReply` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업을 완료했습니다.<br>따로 남긴 답변은 없습니다.<br>`rest`: 나머지 작업을 완료했습니다.<br>따로 남긴 답변은 없습니다. |
| `account.postFailed` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업을 완료했습니다.<br>Slack 오류로 결과를 올리지 못했습니다.<br>`rest`: 나머지 작업을 완료했습니다.<br>Slack 오류로 결과를 올리지 못했습니다. |
| `account.unposted` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업을 완료했습니다.<br>결과는 올리지 못했습니다.<br>`rest`: 나머지 작업을 완료했습니다.<br>결과는 올리지 못했습니다. |
| `account.notStarted` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업을 시작하지 않았습니다.<br>`rest`: 나머지 작업을 시작하지 않았습니다. |
| `account.failed` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업을 완료하지 못했습니다.<br>`rest`: 나머지 작업을 완료하지 못했습니다. |
| `account.stopped` | `account.stopped` | 결과 | 모두 | 남음 | `whole`: 작업이 중단되었습니다.<br>`rest`: 나머지 작업이 중단되었습니다. |
| `account.declined` | `account.refused` | 한 사람의 답 | 한 사람 (모두에게는 `account.notStarted`) | 내려감 | `thread`: 이 스레드에서는 내 {server} 계정을 사용하지 않습니다.<br>사용하려면 스레드 밖에 새 글로 요청해 주세요.<br>`channel`: 이 채널에서는 내 {server} 계정을 사용하지 않습니다.<br>사용하려면 다른 채널에 새 글로 요청해 주세요. |
| `account.connectLapsed` | `account.refused` | 한 사람의 답 | 한 사람 (모두에게는 `account.notStarted`) | 내려감 | 24시간 안에 계정을 연결하지 않아 작업을 시작하지 않았습니다.<br>필요하시면 다시 요청해 주세요. |
| `account.notHere` | `account.refused` | 한 사람의 답 | 한 사람 (모두에게는 `account.notStarted`) | 내려감 | 여기서는 개인 계정을 사용할 수 없습니다.<br>다른 채널에서 요청해 주세요. |
| `account.startRefused` | `account.refused` | 한 사람의 답 | 한 사람 (모두에게는 `account.notStarted`) | 내려감 | 작업을 시작하지 못했습니다.<br>에이전트 관리자에게 문의해 주세요. |
| `account.startFailed` | `account.refused` | 한 사람의 답 | 한 사람 (모두에게는 `account.notStarted`) | 내려감 | 작업을 시작하지 못했습니다.<br>잠시 뒤 다시 요청해 주세요. |
| `account.dropped` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.keptPrivate`) | 내려감 | 결과를 {place}에 올리지 않았습니다.<br>[웹에서 결과 보기] |
| `account.silent` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.noReply`) | 내려감 | 작업을 완료했습니다.<br>따로 남긴 답변은 없습니다.<br>[웹에서 작업 내용 보기] |
| `account.postFailedToMe` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.postFailed`) | 내려감 | Slack 오류로 결과를 {place}에 올리지 못했습니다.<br>[웹에서 결과 보기] |
| `account.unshown` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.unposted`) | 내려감 | 먼저 보여 드리지 못해 결과를 {place}에 올리지 않았습니다.<br>[웹에서 결과 보기] |
| `account.outsiders` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.unposted`) | 내려감 | 외부 사람이 볼 수 있어 결과를 {place}에 올리지 않았습니다.<br>[웹에서 결과 보기] |
| `account.postUnconfirmed` | `account.settled` | 한 사람의 답 | 한 사람 | 내려감 | 결과가 올라갔는지 확인하지 못했습니다.<br>{place}에 없으면 [웹에서 확인해 주세요]. |
| `account.failedToMe` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.failed`) | 내려감 | 작업을 완료하지 못했습니다.<br>[웹에서 이유 보기] |
| `account.disconnected` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.failed`) | 내려감 | {server} 연결이 끊겨 작업을 완료하지 못했습니다.<br>[계정을 다시 연결]한 뒤 다시 요청해 주세요. |
| `account.halted` | `account.settled` | 한 사람의 답 | 한 사람 (모두에게는 `account.stopped`) | 내려감 | 작업이 중단되었습니다.<br>[웹에서 이유 보기] |
| `ownAccountSignIn` | `account.sign_in` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.confirmationSkipped`) | 내려감 | {servers}에 다시 로그인해야 합니다. 웹 콘솔의 {account}에서 로그인하면 다음 메시지부터 쓸 수 있습니다. |
| `ownAccountSignInAgent` | `account.other` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.agentAccountUsed`) | 내려감 | {servers}: 내 계정에 다시 로그인해야 해서 에이전트 계정으로 했습니다. 웹 콘솔의 {account}에서 다시 로그인할 수 있습니다. |
| `ownAccountSignInWorkspace` | `account.other` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.workspaceAccountUsed`) | 내려감 | {servers}: 내 계정에 다시 로그인해야 해서 워크스페이스 계정으로 했습니다. 웹 콘솔의 {account}에서 다시 로그인할 수 있습니다. |
| `tool.reconnect_own` | `tool.unconnected` | 할 일 | 한 사람 (모두에게는 `account.asked`) | 결과로 바뀜 | `goes_on`: {server} 연결이 풀려 쓰지 못했습니다. 다시 연결하면 이 일을 이어서 합니다.<br>`ask_again`: {server} 연결이 풀려 쓰지 못했습니다. 웹에서 다시 연결한 뒤 한 번 더 부탁해 주세요. |
| `tool.connect_own` | `tool.unconnected` | 할 일 | 한 사람 (모두에게는 `account.asked`) | 결과로 바뀜 | `goes_on`: {server} 계정이 연결되어 있지 않아 쓰지 못했습니다. 연결하면 이 일을 이어서 합니다.<br>`ask_again`: {server} 계정이 연결되어 있지 않아 쓰지 못했습니다. 웹에서 연결한 뒤 다시 부탁해 주세요. |
| `tool.reconnect` | `tool.unconnected` | 할 일 | 한 사람 (모두에게는 `everyone.serverReconnect`) | 결과로 바뀜 | `agent`: {server} 연결이 풀려 쓰지 못했습니다. 에이전트 관리자에게 다시 연결해 달라고 해 주세요.<br>`workspace`: {server} 연결이 풀려 쓰지 못했습니다. 워크스페이스 오너에게 다시 연결해 달라고 해 주세요. |
| `tool.unconnected` | `tool.unconnected` | 할 일 | 한 사람 (모두에게는 `everyone.serverUnconnected`) | 결과로 바뀜 | {server}에 연결된 계정이 없어 쓰지 못했습니다. 에이전트 관리자에게 연결해 달라고 해 주세요. |
| `tool.refused_own` | `tool.refused` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.confirmationSkipped`) | 내려감 | {server}에서 이 계정으로는 할 수 없다고 했습니다. {server}에서 계정의 권한을 확인해 주세요. |
| `tool.refused` | `tool.refused` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.serverRefused`) | 내려감 | `agent`: {server}에서 이 계정으로는 할 수 없다고 했습니다. 에이전트 관리자에게 계정의 권한을 확인해 달라고 해 주세요.<br>`workspace`: {server}에서 이 계정으로는 할 수 없다고 했습니다. 워크스페이스 오너에게 계정의 권한을 확인해 달라고 해 주세요. |
| `tool.off` | `tool.off` | 결과 | 모두 | 남음 | `new_session`: 이 작업에서는 에이전트의 {server} 계정을 쓸 수 없습니다. 새 작업을 직접 시작해 다시 부탁해 주세요.<br>`new_key`: 이 API 키로는 에이전트의 {server} 계정을 쓸 수 없습니다. 에이전트의 팀 사람이나 에이전트 관리자가 만든 새 키로 새 세션을 시작해 주세요.<br>`blocked`: {server}의 이 도구는 쓰지 못하게 설정되어 있습니다. 필요하면 에이전트 관리자에게 물어봐 주세요.<br>`unavailable`: 지금은 {server} 서버를 쓸 수 없습니다. 워크스페이스 오너에게 확인해 달라고 해 주세요. |
| `tool.passed` | `tool.passed` | 한 사람의 답 | 한 사람 | 내려감 | `again`: {server}에 다시 연결됐습니다. 그 사이 다른 이야기를 해서 앞의 일은 이어서 하지 않았으니, 필요하면 다시 부탁해 주세요.<br>`first`: {server}에 연결됐습니다. 그 사이 다른 이야기를 해서 앞의 일은 이어서 하지 않았으니, 필요하면 다시 부탁해 주세요. |
| `workspaceToolsSharedChannel` | `call.went_without` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.toolsUnused`) | 내려감 | 다른 조직에 공유했거나 초대 중인 채널이라 워크스페이스 도구를 쓰지 않았습니다. |
| `workspaceToolsRequester` | `call.went_without` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.toolsUnused`) | 내려감 | 게스트나 다른 조직 사람이 함께한 요청이라 워크스페이스 도구를 쓰지 않았습니다. |
| `workspaceToolsUnconfirmed` | `call.went_without` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.toolsUnused`) | 내려감 | Slack에서 채널 공유 여부나 요청한 사람을 확인하지 못해 워크스페이스 도구를 쓰지 않았습니다. |
| `workspaceToolsEarlierRequester` | `call.went_without` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.toolsUnused`) | 내려감 | 게스트이거나 확인되지 않은 사람이 참여한 작업이라 연결된 도구를 쓰지 못했습니다. 잠시 뒤 다시 멘션하거나 새 작업으로 시작해 주세요. |
| `githubRefused` | `call.went_without` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.githubUnused`) | 내려감 | 게스트이거나 확인되지 않은 사람이 참여해 GitHub 도구를 쓰지 않았습니다. 워크스페이스 멤버가 이어서 요청하면 쓸 수 있습니다. |
| `egressDenied` | `address.blocked` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.addressesUnopened`) | 내려감 | 허용되지 않은 주소라 막혔습니다: {hosts}. 워크스페이스 오너만 열 수 있고, 일을 시킨 멤버와 에이전트 관리자는 웹에서 허용을 요청할 수 있습니다. |
| `egressDeniedWithheld` | `address.blocked` | 한 사람의 답 | 한 사람 (모두에게는 `everyone.addressesUnopened`) | 내려감 | 허용되지 않은 바깥 주소가 막혔습니다. 주소는 에이전트 관리자가 콘솔의 접속 기록에서 볼 수 있습니다. |
| `addressAsk` | `address.asked` | 할 일 | 한 사람 | 결과로 바뀜 | {address}이(가) 막혀 있습니다. 누르면 워크스페이스 오너에게 허용 요청이 갑니다. |
| `addressAsked` | `address.asked` | 할 일 | 한 사람 | 내려감 | {address}의 허용을 요청했습니다. 워크스페이스 오너가 허용하면 열립니다. |
| `addressAskedBefore` | `address.asked` | 할 일 | 한 사람 | 내려감 | {address}의 허용은 이미 요청되어 있습니다. 워크스페이스 오너가 허용하면 열립니다. |
| `addressAskOpen` | `address.asked` | 할 일 | 한 사람 | 내려감 | {address}은(는) 이미 허용되어 있습니다. |
| `addressAskShut` | `address.asked` | 할 일 | 한 사람 | 내려감 | {address}은(는) 워크스페이스 오너가 막아 둔 주소라 요청할 수 없습니다. |
| `everyone.toolsUnused` | `turn.answered` | 결과 | 모두 | 남음 | 연결된 도구는 쓰지 않았습니다. |
| `everyone.githubUnused` | `turn.answered` | 결과 | 모두 | 남음 | GitHub 도구는 쓰지 않았습니다. |
| `everyone.addressesUnopened` | `turn.answered` | 결과 | 모두 | 남음 | 허용되지 않은 주소가 있어 열지 못했습니다. |
| `everyone.confirmationSkipped` | `turn.answered` | 결과 | 모두 | 남음 | {name} 님의 확인이 필요한 부분은 하지 못했습니다. |
| `everyone.serverReconnect` | `turn.answered` | 결과 | 모두 | 남음 | {server} 연결이 풀려 있어 쓰지 못했습니다. |
| `everyone.serverUnconnected` | `turn.answered` | 결과 | 모두 | 남음 | {server} 연결이 없어 쓰지 못했습니다. |
| `everyone.serverRefused` | `turn.answered` | 결과 | 모두 | 남음 | {server}에서 이 일을 거절했습니다. |
| `everyone.serverUnnamed` | `turn.answered` | 결과 | 모두 | 남음 | 연결된 도구 하나를 쓰지 못했습니다. |
| `everyone.keyNotInside` | `turn.answered` | 결과 | 모두 | 남음 | 이 API 키로는 에이전트에 연결된 서비스를 쓸 수 없습니다. 에이전트의 팀 사람이나 에이전트 관리자가 만든 새 키로 다시 부탁해 주세요. |
| `everyone.agentAccountUsed` | `turn.answered` | 결과 | 모두 | 남음 | {server}: 에이전트 계정으로 했습니다. |
| `everyone.workspaceAccountUsed` | `turn.answered` | 결과 | 모두 | 남음 | {server}: 워크스페이스 계정으로 했습니다. |
| `pressOver` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 버튼은 이제 쓸 수 없습니다. |
| `proposalOver` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 제안은 이제 시작할 수 없습니다. 필요하면 저를 멘션해 다시 요청해 주세요. |
| `listenUndoElsewhere` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 여기서는 되돌릴 수 없습니다. 웹 콘솔에서 바꿔 주세요. |
| `routineProposalShared` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 다른 조직과 공유한 채널에서는 루틴을 만들 수 없습니다. 공유하지 않은 채널에서 요청해 주세요. |
| `handoff.notHere` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 여기서는 볼 수 없습니다. |
| `addressAskNotDenied` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 주소가 막힌 기록이 없어 요청할 수 없습니다. 다시 막히면 그때 요청해 주세요. |
| `addressAskNotAllowable` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 허용할 수 없는 주소라 요청할 수 없습니다. |
| `startFreshPressed` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 버튼은 이제 쓰지 않습니다. 이 스레드에 이어서 말하면 새로 시작합니다. |
| `startFreshEnded` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업은 이미 끝났습니다. |
| `continueEdited` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 원래 글이 바뀌어 이어서 할 수 없습니다. 필요한 내용을 새로 적어 주세요. |
| `continueDeleted` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 원래 글이 지워져 이어서 할 수 없습니다. 필요한 내용을 새로 적어 주세요. |
| `sharedAnswerOnWeb` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 세션은 다른 사람도 볼 수 있어 DM에서는 답을 받지 않습니다. 웹에서 답해 주세요. |
| `noteRetired` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 지시와 함께 허용은 더는 제공하지 않습니다. 카드의 허용이나 거절을 눌러 주세요. |
| `pressMismatch` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 누른 글과 요청이 맞지 않아 처리할 수 없습니다. |
| `pressEarlierCard` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 예전에 올린 카드라 여기서는 처리할 수 없습니다. 웹에서 답하거나 새 요청을 기다려 주세요. |
| `request.unavailable` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 창에는 이 요청을 담을 수 없습니다. 스레드의 안내를 확인해 주세요. |
| `mcpAskExpired` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 물음은 기한이 지나 닫혔습니다. 필요하면 다시 요청해 주세요. |
| `mcpAskChanged` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 버튼 내용이 저장된 물음과 맞지 않습니다. 다시 요청해 주세요. |
| `mcpAskPostNotFound` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 직접 쓴 요청 글을 찾지 못해 시작하지 못했습니다. 필요한 내용을 이 스레드에 새로 적어 주세요. |
| `listenUndoShared` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 다른 조직에 공유했거나 초대 중인 채널이라 여기서는 되돌릴 수 없습니다. |
| `proposalExpired` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 제안은 기한이 지나 닫혔습니다. 필요하면 저를 멘션해 다시 요청해 주세요. |
| `proposalThreadTaken` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드에는 이미 다른 작업이 열려 있습니다. 새 스레드에서 저를 멘션해 다시 요청해 주세요. |
| `proposalTooMuchText` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 제안에 담긴 글이 너무 많아 시작할 수 없습니다. 저를 멘션해 다시 요청해 주세요. |
| `proposalRecordsGone` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 제안을 만든 기록이 정리되어 시작할 수 없습니다. 저를 멘션해 다시 요청해 주세요. |
| `proposalNotStarted` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 작업을 시작하지 못했습니다. 에이전트 관리자에게 문의해 주세요. |
| `proposalTargetGone` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 원본이 없어져 시작하지 않았습니다. |
| `proposalTargetClosed` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 그사이 닫혀 시작하지 않았습니다. |
| `noAgentHere` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 지금 이 채널에는 부를 수 있는 에이전트가 없습니다. |
| `emojiPostUnread` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 게스트나 다른 회사 사람이 쓴 글은 에이전트가 읽지 않습니다. 부탁할 내용을 직접 적어 멘션해 주세요. |
| `menuPostByApp` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 앱이 올린 글은 맡길 수 없습니다. 부탁할 내용을 직접 적어 멘션해 주세요. |
| `restartClosed` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업은 닫혔습니다. 새로 맡기려면 저를 멘션해 주세요. |
| `restart.not_put_back` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | `past`: 기한이 지나 다시 걸 수 없습니다.<br>`pull_request_closed`: 이미 병합되거나 닫힌 PR이라 다시 걸 수 없습니다.<br>`note_deleted`: 이어서 할 일을 적은 메모가 지워져 다시 걸 수 없습니다.<br>`closed`: 작업이 닫혀 다시 걸 수 없습니다.<br>`refused`: 이 작업에 글을 쓸 수 있는 사람만 다시 걸 수 있습니다.<br>`unavailable`: 지금은 다시 걸지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `routineCardChanged` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 루틴이 바뀌어 아무것도 하지 않았습니다. 고친 카드를 보고 다시 눌러 주세요. |
| `routineCardTimePast` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 정한 때가 지나 이대로는 할 수 없습니다. 새 때를 정해 다시 부탁해 주세요. |
| `routine.not_continued` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | `unlinked`: Slack 계정이 연결되어 있지 않아 이어서 시키지 못했습니다. 연결한 뒤 다시 눌러 주세요.<br>`refused`: 이 에이전트에게 일을 시킬 권한이 없어 이어서 시키지 못했습니다.<br>`unavailable`: 이어서 시키지 못했습니다. 잠시 뒤 다시 눌러 주세요.<br>`over`: 세션이 끝나 이어서 시킬 수 없습니다. 새 스레드에서 시켜 주세요.<br>`moved`: 이 작업은 코드 채널로 옮겨 여기서는 이어서 시키지 못했습니다. 코드 채널에 직접 써 주세요. |
| `routineDeleted` | `press.over` | 한 사람의 답 | 한 사람 | 내려감 | 이 루틴은 삭제됐습니다. |
| `noApproveRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 요청을 승인할 권한이 없습니다. 에이전트 관리자나 워크스페이스 오너에게 부탁해 주세요. |
| `memberApprovalOnly` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 요청은 멤버만 승인할 수 있습니다. 멤버에게 부탁해 주세요. |
| `lastingChoice` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 늘 허용은 이 계정을 관리하는 사람만 할 수 있습니다. |
| `taskCloseNotPermitted` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업을 닫을 권한이 없습니다. |
| `mcpAskNotYours` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 요청한 사람만 답할 수 있습니다. |
| `wait.not_turned_off` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | `refused`: 여기서는 요청한 사람만 끌 수 있습니다. 에이전트 관리자는 웹 콘솔에서 끌 수 있습니다.<br>`unavailable`: 지금은 끄지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `listenNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 에이전트 관리자나 워크스페이스 오너만 바꿀 수 있습니다. |
| `proposalMembersOnly` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 제안은 워크스페이스 멤버만 시작할 수 있습니다. |
| `stopNotPermitted` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 멈출 권한이 없어 작업은 계속됩니다. |
| `statusNoRead` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업의 상태를 볼 권한이 없습니다. |
| `muteNotPermitted` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드의 음소거를 바꿀 권한이 없습니다. |
| `restartNotPermitted` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 작업을 맡긴 사람만 새로 시작할 수 있습니다. |
| `routineCardNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 루틴을 만든 사람, 에이전트 관리자, 담당 팀, 워크스페이스 오너만 누를 수 있습니다. 그중 한 명에게 부탁해 주세요. |
| `routineCardNotInChannel` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 결과가 비공개 채널에 올라가는 루틴이라 그 채널에 있는 사람만 누를 수 있습니다. |
| `routinePauseNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 루틴을 멈출 권한이 없습니다. 만든 사람이나 에이전트 관리자에게 부탁해 주세요. |
| `routineProposalNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서 루틴을 켤 권한이 없습니다. 담당 팀에 켜 달라고 부탁해 주세요. |
| `routineResumeNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 루틴을 다시 켤 권한이 없습니다. 만든 사람이나 에이전트 관리자에게 부탁해 주세요. |
| `routineResumeInactive` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 계정이나 그 연결이 비활성이라 다시 켤 수 없습니다. |
| `followUpStopRefused` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 권한이 없거나 이미 끝난 리마인드라 끄지 못했습니다. |
| `codeChannelOnly` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업의 코드 채널에 있는 것이 확인되지 않았습니다. 초대를 받거나, 이미 있다면 잠시 뒤 다시 눌러 주세요. |
| `dockerBlockNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 이 에이전트의 Docker를 막을 권한이 없습니다. 에이전트 관리자에게 부탁해 주세요. |
| `addressAskNoRight` | `press.no_right` | 한 사람의 답 | 한 사람 | 내려감 | 일을 시킨 멤버, 에이전트 관리자, 워크스페이스 오너만 허용을 요청할 수 있습니다. |
| `startFreshGoneOn` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업은 이미 이어졌습니다. |
| `request.already` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | `allowed`: 이미 허용된 요청입니다.<br>`allowedSession`: 이미 이 세션 동안 허용된 요청입니다.<br>`denied`: 이미 거절된 요청입니다.<br>`answered`: 이미 답한 요청입니다.<br>`expired`: 만료된 요청입니다.<br>`waitEnded`: 함께 기다리던 요청이 만료되어 취소된 요청입니다.<br>`besideDenied`: 함께 기다리던 요청이 거절되어 취소된 요청입니다.<br>`closed`: 만료됐거나 더 이상 답할 수 없는 요청입니다.<br>`paused`: 멈춘 세션의 요청입니다. 세션을 다시 시작하면 답할 수 있습니다.<br>`stopped`: 에이전트가 긴급 정지되어 취소된 요청입니다.<br>`workspaceStopped`: 워크스페이스가 긴급 정지되어 취소된 요청입니다.<br>`teamChanged`: 담당 팀이 바뀌어 취소된 요청입니다. |
| `mcpAskAlreadyChosen` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 물음에는 이미 답했습니다. |
| `wait.already_ended` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이미 끝난 기다리기입니다. |
| `listenAlready` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서는 이미 먼저 제안하지 않습니다. |
| `listenUndoAlready` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널 설정이 이미 바뀌어 있어 되돌릴 것이 없습니다. |
| `proposalAlreadyStarted` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 제안은 이미 시작됐습니다. 스레드의 진행 글을 봐 주세요. |
| `nothingToStop` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 지금 멈출 작업이 없습니다. |
| `nothingToStopOthersWait` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 지금 도는 작업이 없어 멈춘 것은 없습니다. 기다리던 다른 요청으로 이어 갑니다. |
| `muteAlready` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이미 조용히 있습니다. |
| `unmuteAlready` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 지금도 답하고 있습니다. |
| `muteNothing` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드에는 아직 조용히 할 글이 없습니다. |
| `restartNothing` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 스레드에는 새로 시작할 작업이 없습니다. |
| `restart.under_way` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | `taken`: 같은 것을 이미 기다리고 있습니다.<br>`rearmed`: 이미 다시 걸었습니다. |
| `routineCardOver` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이미 처리한 카드입니다. |
| `routineAlreadyPaused` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 루틴은 이미 멈춰 있습니다. |
| `routinePauseRunOver` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이미 끝난 회차입니다. |
| `routineProposalAlreadyStarted` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 루틴은 이미 켜졌습니다. |
| `routineAlreadyOn` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 루틴은 이미 켜져 있습니다. |
| `codeChannelThere` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | 이 작업은 이미 코드 채널에서 하고 있습니다. |
| `dockerBlockAlready` | `press.already` | 한 사람의 답 | 한 사람 | 내려감 | Docker는 이미 막혀 있습니다. |
| `continueNotNow` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 이어서 할 수 없습니다.<br>[웹에서 이유 보기] |
| `listenUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 채널 설정을 바꾸지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `proposalUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 이 제안을 시작할 수 없습니다. 잠시 뒤 다시 눌러 주세요. |
| `proposalStartUnfinished` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 시작을 마치지 못했습니다. 잠시 뒤 다시 누르면 이어서 엽니다. |
| `proposalTargetUnread` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 제안의 대상을 지금 읽지 못해 시작하지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `routineCardRunning` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 앞 회차가 아직 끝나지 않아 지금은 돌리지 못했습니다. 끝난 뒤 다시 눌러 주세요. |
| `routineCardUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 처리하지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `routineRunNotOpened` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 회차를 열지 않았습니다: {reason}. |
| `routinePauseUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 루틴을 멈추지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `routineProposalSharingUnconfirmed` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 채널이 다른 조직과 공유됐는지 확인하지 못해 시작하지 않았습니다. 잠시 뒤 다시 눌러 주세요. |
| `routineResumeUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 처리하지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `followUpStopUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 리마인드를 끄지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `handoff.unavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 불러오지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `dockerBlockUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 Docker를 막지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `addressAskUnavailable` | `press.later` | 한 사람의 답 | 한 사람 | 내려감 | 지금은 허용을 요청하지 못했습니다. 잠시 뒤 다시 눌러 주세요. |
| `routinePaused` | `press.done` | 한 사람의 답 | 한 사람 | 내려감 | 루틴을 멈췄습니다. 웹 콘솔에서 다시 켤 수 있습니다. |
| `routineProposalStartedUnposted` | `press.done` | 한 사람의 답 | 한 사람 | 내려감 | 루틴을 켰고, 이 채널에는 올리지 않습니다. 결과는 콘솔의 회차 기록에서 봐 주세요. |
| `routineProposalStartedHome` | `press.done` | 한 사람의 답 | 한 사람 | 내려감 | 루틴을 켰습니다. 할 일을 찾으면 에이전트의 홈 채널에 제안하고, 올리지 못하면 콘솔의 회차 기록에 남깁니다. |
| `routineResumed` | `press.done` | 한 사람의 답 | 한 사람 | 내려감 | 루틴을 다시 켰습니다. |
| `routineResumedUnposted` | `press.done` | 한 사람의 답 | 한 사람 | 내려감 | 루틴을 다시 켰고, 루틴의 채널에는 올리지 않습니다. 결과는 콘솔의 회차 기록에서 봐 주세요. |
| `codeChannelOpening` | `press.done` | 한 사람의 답 | 한 사람 | 내려감 | 코드 채널을 여는 중입니다. |
| `emoji.pick` | `emoji.called` | 할 일 | 한 사람 | 내려감 | 어느 에이전트에게 부탁할까요? |
| `proposalStartWordsUnread` | `proposal.words_unread` | 한 사람의 답 | 한 사람 | 내려감 | 처음 답에 쓴 말을 다시 읽지 못해 초안만으로 작업을 열었습니다. |
| `proposalLaterPostsUnread` | `proposal.words_unread` | 한 사람의 답 | 한 사람 | 내려감 | 카드 뒤의 말을 읽지 못해 제안 내용만으로 시작했습니다. 바뀐 것이 있으면 이 스레드에서 멘션해 주세요. |
| `proposalLaterPostsNotRead` | `proposal.words_unread` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에서는 스레드의 말을 읽지 않아 제안 내용만으로 시작했습니다. 더할 것이 있으면 이 스레드에서 멘션해 주세요. |
| `mentionMuted` | `channel.muted` | 결과 | 모두 | 남음 | 음소거해 진행 안내를 멈췄습니다. 지금 상태는 `!status`로 볼 수 있습니다. |
| `muteOn` | `channel.muted` | 결과 | 모두 | 남음 | 이 스레드에는 작업이 실패하거나 취소되거나 답이 필요할 때만 알리겠습니다. |
| `muteOff` | `channel.muted` | 결과 | 모두 | 남음 | 다시 답하겠습니다. |
| `wait.armed` | `wait.armed` | 기다림 | 모두 | 내려감 | `pr_checks`: {pr}의 CI가 끝나면 이어서 하겠습니다. {until}까지 기다립니다.<br>`pr_review`: {pr}의 리뷰가 오면 이어서 하겠습니다. {until}까지 기다립니다.<br>`pr_followed`: {pr}에 리뷰가 오거나 CI가 실패하면 이어서 하겠습니다. {until}까지 기다립니다.<br>`pr_merged`: {pr}의 병합이 끝나면 이어서 하겠습니다. {until}까지 기다립니다.<br>`slack_reply`: 이 스레드에 답글이 오면 이어서 하겠습니다. {until}까지 기다립니다.<br>`time`: 리마인드를 걸어 두었습니다. {due}에 다시 보겠습니다.<br>`held_for_words`: {due} 리마인드는 멈춰 있습니다. 다시 말하면 그 말과 함께 전합니다.<br>`held_for_mention`: {due} 리마인드는 멈춰 있습니다. 이 스레드에서 저를 멘션하면 그 말과 함께 전합니다.<br>`held_by_pause`: 작업이 일시 정지되어 {due} 리마인드를 전할 수 없습니다. 그 전에 웹에서 작업을 다시 시작해 주세요. |
| `wait.held` | `wait.held` | 할 일 | 모두 | 결과로 바뀜 | `same_failure`: 같은 실패가 세 번 이어져 {pr} 일을 멈췄습니다. {until}까지 이 스레드에 글을 쓰면 이어서 합니다.<br>`budget`: 이번 달 에이전트 예산이 부족해 {pr} 일을 멈췄습니다. {until} 전에 워크스페이스 오너가 월 예산을 올리면 이어서 합니다.<br>`session_limit`: 세션 한도에 닿아 {pr} 일을 멈췄습니다. {until} 전에 워크스페이스 오너가 세션 한도를 올리면 이어서 합니다.<br>`work_stopped`: 작업이 멈춰 있어 {pr} 일을 이어서 하지 못했습니다. {until} 전에 작업이 다시 이어지면 이어서 합니다.<br>`emergency_stopped`: 긴급 정지로 {pr} 일을 멈췄습니다. 정지가 풀린 뒤 {until} 전에 이 스레드에서 멘션하면 이어서 합니다.<br>`withheld`: 지금은 이 일을 이어서 할 수 없습니다. 이 에이전트를 관리하는 사람에게 알려 주세요. |
| `wait.refused` | `wait.held` | 할 일 | 모두 | 결과로 바뀜 | `budget`: 이번 달 에이전트 예산이 모자라 {pr} 일을 멈췄습니다. 워크스페이스 오너가 월 예산을 올린 뒤 {until} 전에 이 스레드에서 멘션해 주세요.<br>`session_limit`: 세션 한도에 닿아 {pr} 일을 멈췄습니다. 워크스페이스 오너가 세션 한도를 올린 뒤 {until} 전에 이 스레드에서 멘션해 주세요.<br>`unknown_price`: 모델의 단가를 알 수 없어 {pr} 일을 멈췄습니다. 워크스페이스 오너가 고친 뒤 {until} 전에 이 스레드에서 멘션해 주세요.<br>`limits`: 예산이나 한도에 닿아 {pr} 일을 멈췄습니다. 워크스페이스 오너가 예산이나 한도를 올린 뒤 {until} 전에 이 스레드에서 멘션해 주세요.<br>`mixed`: 예산이나 한도에 닿거나 다른 까닭으로 실패해 {pr} 일을 멈췄습니다. 예산이나 한도를 확인한 뒤 {until} 전에 이 스레드에서 멘션해 주세요. |
| `wait.needs_person` | `wait.needs_words` | 할 일 | 모두 | 결과로 바뀜 | `checks`: {pr}의 CI가 끝났습니다. 여기에 글을 쓰면 이어서 합니다.<br>`review`: {pr}에 리뷰가 왔습니다. 여기에 글을 쓰면 이어서 합니다.<br>`merged`: {pr}의 병합이 끝났습니다. 여기에 글을 쓰면 이어서 합니다.<br>`closed`: {pr}은(는) 병합하지 않고 닫혔습니다. 여기에 글을 쓰면 이어서 합니다.<br>`push_failed`: {pr} 일의 push가 됐는지 확인하지 못했습니다. 여기에 글을 쓰면 이어서 합니다.<br>`time`: 다시 보기로 한 때가 됐습니다. 여기에 글을 쓰면 이어서 합니다. |
| `wait.fixes_stopped` | `wait.fixes_stopped` | 할 일 | 모두 | 결과로 바뀜 | `fixes`: 고쳐 올려도 {pr}의 CI가 세 번 이어 실패해 고치기를 멈췄습니다. 여기에 글을 쓰면 다시 고쳐 봅니다.<br>`fixes_asked`: 고쳐 올려도 {pr}의 CI가 세 번 이어 실패해, 고치기도 CI 뒤에 하기로 한 일(병합 등)도 멈췄습니다. 여기에 글을 쓰면 다시 고쳐 봅니다. |
| `wait.expired` | `wait.ended` | 결과 | 모두 | 남음 | `pr_checks`: {until}까지 {pr}의 CI가 끝나지 않아 그만 기다립니다. 더 기다리려면 말해 주세요.<br>`pr_review`: {until}까지 {pr}의 리뷰가 없어 그만 기다립니다. 더 기다리려면 말해 주세요.<br>`pr_merged`: {until}까지 {pr}이(가) 병합되지 않아 그만 기다립니다. 더 기다리려면 말해 주세요.<br>`slack_reply`: {until}까지 이 스레드에 답글이 없어 그만 기다립니다. 더 기다리려면 말해 주세요.<br>`time`: {due}에 다시 보기로 했지만 보지 못했습니다. 지금 보려면 말해 주세요.<br>`not_opened`: {until}까지 PR이 열리지 않아 그만 기다립니다. 더 기다리려면 말해 주세요.<br>`budget`: 예산이 없어 멈춘 채 {until}이 지나 {pr} 일을 그만 기다립니다. 이어 가려면 워크스페이스 오너가 월 예산을 올린 뒤 말해 주세요.<br>`session_limit`: 세션 한도에 닿아 멈춘 채 {until}이 지나 {pr} 일을 그만 기다립니다. 이어 가려면 워크스페이스 오너가 세션 한도를 올린 뒤 말해 주세요.<br>`unfinished`: {until}이 지나 {pr} 일을 이어서 하지 않습니다. 이어 가려면 말해 주세요.<br>`connection`: 모델 연결에 문제가 있는 채 {until}이 지나 {pr} 일을 그만 기다립니다. 이어 가려면 워크스페이스 오너에게 알린 뒤 말해 주세요. |
| `wait.ended` | `wait.ended` | 결과 | 모두 | 남음 | `asker_gone`: 요청한 사람이 이 에이전트나 세션을 더 쓸 수 없어 {pr} 일을 이어서 하지 않습니다.<br>`channel_shared`: 이 채널을 다른 조직과 함께 쓰게 되어 기다리던 일을 끝냈습니다. 우리 조직만 쓰는 채널에서 다시 말해 주세요.<br>`repository_gone`: 저장소를 더는 읽을 수 없어 {pr} 일을 그만 기다립니다. 에이전트 관리자에게 저장소 설정을 확인해 달라고 해 주세요.<br>`checks_over`: {pr}의 같은 커밋에서 CI가 거듭 실패해, CI가 통과하면 하기로 한 일(병합 등)을 그만 기다립니다. 고친 뒤 다시 말해 주세요. |
| `waitNotInDm` | `wait.in_dm` | 한 사람의 답 | 한 사람 | 내려감 | DM에서는 PR 소식을 기다릴 수 없습니다. 작업으로 맡겨 달라고 하면 그 작업이 기다렸다가 이어서 합니다. |
| `routineLabel` | `run.opened` | 첫 줄 | 모두 | 결과로 바뀜 | 루틴 · {name} |
| `routineRunEnded` | `run.opened` | 첫 줄 | 모두 | 결과로 바뀜 | 이 회차는 끝났습니다. |
| `routineRunStopped` | `run.opened` | 첫 줄 | 모두 | 결과로 바뀜 | 이 회차는 멈췄습니다. |
| `routineRunFailed` | `run.opened` | 첫 줄 | 모두 | 결과로 바뀜 | 이 회차는 실패했습니다. |
| `routineRunSkipped` | `run.opened` | 첫 줄 | 모두 | 결과로 바뀜 | 이 회차는 건너뛰었습니다. |
| `routineServerDown` | `run.not_run` | 결과 | 모두 | 남음 | 정한 시각에서 10분 안에 시작하지 못해 이번 회차를 건너뛰었습니다. 다음 회차는 정해진 시각에 돕니다. |
| `routineServerDownOnce` | `run.not_run` | 결과 | 모두 | 남음 | 정한 시각에서 10분 안에 시작하지 못해 이번 회차를 건너뛰었습니다. 한 번만 도는 루틴이라 다시 돌지 않습니다. |
| `routineSkippedMakerUnseen` | `run.not_run` | 결과 | 모두 | 남음 | 만든 사람이 이 비공개 채널에 있는지 확인하지 못해 '{name}' 루틴을 건너뛰었습니다. 한 번만 도는 루틴이라 다시 돌지 않습니다. |
| `routineBudgetShort` | `run.not_run` | 결과 | 모두 | 남음 | {budget} {name}루틴이 돌지 못했습니다. 워크스페이스 오너가 예산을 올리거나 다음 달이 되면 다시 돕니다. |
| `routineBudgetShortOnce` | `run.not_run` | 결과 | 모두 | 남음 | {budget} {name}루틴이 돌지 못했습니다. 한 번만 도는 루틴이라 다시 돌지 않습니다. |
| `missedRoutineOnce` | `run.not_run` | 결과 | 모두 | 남음 | {name}루틴을 하지 못했습니다. 이 에이전트를 관리하는 사람에게 알려 주세요. |
| `missedRoutine` | `run.not_run` | 결과 | 모두 | 남음 | {name}루틴을 건너뛰었습니다. 이 에이전트를 관리하는 사람에게 알려 주세요. |
| `routinePausedMissed` | `routine.paused` | 할 일 | 모두 | 결과로 바뀜 | 회차가 {count}번 이어 돌지 못해 '{name}' 루틴을 멈췄습니다. 웹 콘솔에서 다시 켤 수 있습니다. |
| `routinePausedIgnored` | `routine.paused` | 할 일 | 모두 | 결과로 바뀜 | 제안이 {count}번 이어 시작 없이 기한을 넘겨 '{name}' 둘러보기를 멈췄습니다. [다시 켜기]로 켤 수 있습니다. |
| `routinePausedThreadGone` | `routine.paused` | 할 일 | 모두 | 결과로 바뀜 | 만든 스레드를 찾지 못해 회차가 {count}번 이어 돌지 못했고 '{name}' 루틴을 멈췄습니다. 웹 콘솔에서 다시 켤 수 있습니다. |
| `routinePausedMakerUnseen` | `routine.paused` | 할 일 | 모두 | 결과로 바뀜 | 만든 사람이 이 비공개 채널에 있는지 확인하지 못해 '{name}' 루틴을 멈췄습니다. 웹 콘솔에서 다시 켤 수 있습니다. |
| `routine.not_done` | `run.left_undone` | 할 일 | 모두 | 결과로 바뀜 | 루틴이 하지 않은 작업이 있습니다: {work}. [이어서 시키기]를 누르면 이어서 합니다. |
| `routine.card` | `routine.asked` | 할 일 | 모두 | 남음 | {act}: {name} 누르기 전에는 아무것도 바뀌지 않습니다. |
| `routine.digest` | `run.digest` | 결과 | 모두 | 남음 | `done`: 밤사이 루틴 {count}개 모두 완료<br>`running`: 밤사이 루틴 {count}개 중 {some}개 실행 중<br>`check`: 밤사이 루틴 {count}개 중 {some}개 확인 필요 |
| `schedule.routine_stopped` | `routine.turned_off` | 결과 | 모두 | 결과로 바뀜 | {name} 님이 {at}에 '{routine}' 루틴을 멈췄습니다. |
| `routineDraftsDeleted` | `routine.drafts_deleted` | 결과 | DM | 남음 | 메시지가 삭제되어 그 메시지로 만든 루틴 초안도 삭제했습니다. |
| `look_around.unread` | `run.places_unread` | 결과 | 모두 | 남음 | `named`: '{name}' 둘러보기가 보지 못한 곳이 있습니다: {places}.<br>`here`: 이번에 보지 못한 곳이 있습니다: {places}.<br>`unnamed`: '{name}' 둘러보기가 보지 못한 곳이 있습니다. 콘솔의 회차 기록에서 확인할 수 있습니다.<br>`unnamed_here`: 이번에 보지 못한 곳이 있습니다. 콘솔의 회차 기록에서 확인할 수 있습니다. |
| `look_around.readable` | `run.places_unread` | 결과 | 모두 | 남음 | `named`: '{name}' 둘러보기가 이제 볼 수 있습니다: {places}.<br>`here`: 이제 볼 수 있습니다: {places}.<br>`unnamed`: '{name}' 둘러보기가 보지 못하던 곳을 이제 볼 수 있습니다.<br>`unnamed_here`: 보지 못하던 곳을 이제 볼 수 있습니다. |
| `schedule.stop_asked` | `reminder.asked` | 할 일 | 모두 | 결과로 바뀜 | `noted`: {due}에 하기로 한 리마인드입니다: {note}. [끄기]를 누르면 꺼집니다.<br>`plain`: {due}에 하기로 한 리마인드입니다. [끄기]를 누르면 꺼집니다. |
| `followUpHeldQuiet` | `reminder.held` | 결과 | 모두 | 남음 | 7일 동안 새 글이 없어 리마인드를 멈췄습니다. 이어서 보려면 저를 멘션해 주세요. |
| `followUpHeldSame` | `reminder.held` | 결과 | 모두 | 남음 | 같은 답이 세 번 이어져 리마인드를 멈췄습니다. 이어서 보려면 저를 멘션해 주세요. |
| `followUpServerDown` | `reminder.missed` | 결과 | 모두 | 남음 | 서버가 쉬는 동안 이 스레드를 다시 확인할 때가 지나 건너뛰었습니다. 필요하면 다시 요청해 주세요. |
| `budgetMissedReminder` | `reminder.missed` | 결과 | 모두 | 남음 | {budget} {name}리마인드를 하지 못했습니다. 워크스페이스 오너가 예산을 올리거나 다음 달이 되면 다시 부탁해 주세요. |
| `budgetMissedOwnReminder` | `reminder.missed` | 결과 | 모두 | 남음 | {budget} {name}리마인드를 하지 못했습니다. 필요하면 워크스페이스 오너가 예산을 올리거나 다음 달이 된 뒤 부탁해 주세요. |
| `missedReminder` | `reminder.missed` | 결과 | 모두 | 남음 | {name}리마인드를 하지 못했습니다. 이 에이전트를 관리하는 사람에게 알려 주세요. |
| `schedule.look_back` | `reminder.off` | 결과 | 모두 | 남음 | `noted`: {name} 님이 {at}에 리마인드를 껐습니다: {note}.<br>`plain`: {name} 님이 {at}에 리마인드를 껐습니다. |
| `followUpCancelled` | `reminder.off` | 결과 | 모두 | 남음 | 이 스레드의 리마인드를 껐습니다. |
| `routeMirror` | `call.routed` | 첫 줄 | 모두 | 남음 | 이 부탁은 원래 스레드에서 이어서 합니다. |
| `codeChannelRouted` | `call.routed` | 첫 줄 | 모두 | 남음 | 이 부탁은 코드 채널에서 이어서 합니다. |
| `lookAroundStartPost` | `work.proposed` | 첫 줄 | 모두 | 남음 | 둘러보기 제안에서 작업을 시작했습니다. 이 스레드에서 진행합니다. |
| `workStarted` | `work.started` | 첫 줄 | 모두 | 남음 | 작업을 시작했습니다. 끝나면 이 스레드에 결과를 올립니다. |
| `threadMovedOn` | `thread.moved` | 첫 줄 | 모두 | 남음 | 이 대화는 새 세션에서 이어 갑니다. 앞 대화는 웹의 이전 세션에 있습니다. |
| `threadMovedOnAlone` | `thread.moved` | 첫 줄 | 모두 | 남음 | 이 대화는 새 세션에서 이어 갑니다. |
| `continuesOnWeb` | `thread.on_web` | 첫 줄 | 모두 | 남음 | 이 작업은 웹에서 이어서 볼 수 있습니다. |
| `threadEndedHere` | `thread.ended` | 결과 | 모두 | 남음 | 이 대화는 여기서 끝났습니다. 다시 멘션하면 새 세션으로 시작합니다. |
| `writeInNewThread` | `thread.hidden` | 한 사람의 답 | 한 사람 | 내려감 | 이 대화에는 더 답하지 않습니다. 새 스레드에서 말해 주세요. |
| `hideInConsole` | `command.hide` | 한 사람의 답 | 한 사람 | 내려감 | 대화 숨기기는 콘솔의 대화 메뉴에서 합니다. 다른 대화를 숨기거나 삭제하려면 워크스페이스 오너에게 이 스레드의 링크를 보내 주세요(Slack의 글은 남습니다). |
| `taskChannelShared` | `thread.shared` | 한 사람의 답 | 한 사람 | 내려감 | 이 채널에 다른 조직이 들어오거나 초대되어 이 작업은 웹에서 이어 갑니다. 여기서 새로 시작하려면 저를 다시 멘션해 주세요. |
| `replyUndelivered` | `thread.undelivered` | 할 일 | 모두 | 결과로 바뀜 | {people} 작업이 10분 넘게 열리지 않아 메시지를 전달하지 못했습니다. 다시 보내 주세요. |
| `returnsBudget` | `thread.returns_held` | 결과 | 모두 | 결과로 바뀜 | 예산이 모자라 맡긴 일의 답을 아직 전하지 못했습니다. 예산이 풀리면 여기에 전하겠습니다. |
| `returnsGaveUp` | `thread.returns_given_up` | 결과 | 모두 | 남음 | 맡긴 일의 답을 전하지 못했습니다.<br>[웹에서 볼 수 있습니다]. |
| `returnsUnconfirmed` | `thread.returns_unconfirmed` | 결과 | 모두 | 남음 | 채널을 다른 조직과 함께 쓰는지 확인하지 못해 맡긴 일의 결과를 올리지 못했습니다. 새 스레드에서 이어 가 주세요. |
| `handoff.under_way` | `handoff.opened` | 첫 줄 | 모두 | 결과로 바뀜 | `handed`: {agents}에게 일을 맡겼습니다.<br>`receiver`: {agents}의 답을 기다리고 있습니다.<br>`giver`: {agents}의 답을 기다리고 있습니다.<br>`asker`: {person} 님의 답을 기다리고 있습니다.<br>`approval`: {agents}에게 맡긴 일이 사람의 답을 기다리고 있습니다.<br>`asked`: {agents}에게 맡긴 일에 질문이 돌아왔습니다.<br>`unconfirmed`: {agents}에게 맡긴 일이 끝났는지 확인하고 있습니다. |
| `handoff.done` | `handoff.opened` | 첫 줄 | 모두 | 결과로 바뀜 | `done`: {agents}에게 맡긴 일이 끝났습니다.<br>`partly`: {agents}에게 맡긴 일이 끝났고, {count}개는 하지 못했습니다. |
| `handoff.not_done` | `handoff.opened` | 첫 줄 | 모두 | 결과로 바뀜 | {agents}에게 맡긴 일을 하지 못했습니다. |
| `handoff.untold` | `handoff.opened` | 첫 줄 | 모두 | 결과로 바뀜 | {agents}에게 맡긴 일은 끝났지만 결과를 전하지 못했습니다. |
| `handoff.stopped` | `handoff.opened` | 첫 줄 | 모두 | 결과로 바뀜 | {agents}에게 맡긴 일이 멈췄습니다. |
| `listenChanged` | `channel.listening` | 결과 | 모두 | 결과로 바뀜 | {person} 님이 이 채널을 '부를 때만 답'으로 바꿨습니다. {bot}을(를) 멘션하면 그대로 답합니다. |
| `listenUndone` | `channel.listening_undone` | 결과 | 모두 | 남음 | {person} 님이 되돌려, 이 채널에서 다시 먼저 제안합니다. |
| `listenUndoneAgentOff` | `channel.listening_undone` | 결과 | 모두 | 남음 | {person} 님이 되돌렸지만, 에이전트의 먼저 제안하기가 꺼져 있어 제안은 나가지 않습니다. |
| `channel.reads` | `channel.reads` | 결과 | 모두 | 남음 | 이 채널의 글을 에이전트가 짧게 읽고 판단합니다. 관여한 것만 남깁니다. |
| `channelNowPublic` | `channel.public` | 결과 | 모두 | 남음 | 채널이 공개로 바뀌어, 이 채널의 세션 {count}개를 이제 에이전트를 쓸 수 있는 사람이 웹 콘솔에서 볼 수 있습니다. |
| `agentAccountGuestPaused` | `channel.outsiders` | 할 일 | 모두 | 결과로 바뀜 | 채널에 게스트나 다른 조직 사람이 있어 에이전트 계정으로 도구를 쓰는 것을 멈췄습니다. 에이전트 관리자나 워크스페이스 오너가 다시 켤 수 있습니다. |
| `memory.moved` | `memory.moved` | 결과 | 모두 | 남음 | `moved`: {person} 님이 이 채널에서 배운 기억 {count}개를 “{folder}” 폴더로 옮겼습니다. 이제 그 폴더를 쓰는 사람에게 답할 때 씁니다.<br>`back`: {person} 님이 “{folder}” 폴더로 옮겼던 기억 {count}개를 되돌렸습니다.<br>`moved_plain`: 관리자가 이 채널에서 배운 기억 일부를 다른 곳으로 옮겼습니다.<br>`back_plain`: 관리자가 옮겼던 기억을 되돌렸습니다. |
| `published.team` | `agent.published` | 첫 줄 | 모두 | 남음 | `mention`: 새 에이전트가 게시됐습니다: {name} 채널에서 멘션하면(@{name}) 스레드에서 답합니다.<br>`emoji`: 새 에이전트가 게시됐습니다: {name} 채널에서 멘션하거나(@{name}) 글에 🤖를 붙이면 스레드에서 답합니다. |
| `codeChannelOpened` | `code_channel.opened` | 첫 줄 | 모두 | 남음 | 부탁받은 작업을 여기로 옮겼으니, 멘션 없이 써도 답합니다. 끝나면 원래 스레드에도 결과를 올립니다. |
| `codeChannelMoved` | `code_channel.moved` | 첫 줄 | 모두 | 남음 | {time}에 이 작업을 {channel} 채널로 옮겼습니다. 끝나면 결과를 여기에도 올리겠습니다. |
| `codeChannelHeld` | `code_channel.held` | 결과 | 모두 | 내려감 | 원래 채널에 없는 사람이 있을 수 있어 여기에는 내용을 올리지 않습니다. 웹의 세션에서 볼 수 있습니다. |
| `codeChannelHeldInThread` | `code_channel.held` | 결과 | 모두 | 내려감 | 코드 채널의 사람이 모두 이 채널에 있는 것은 아니라 여기에는 내용을 올리지 않습니다. 웹의 세션에서 볼 수 있습니다. |
| `codeChannelDone` | `code_channel.ended` | 결과 | 모두 | 남음 | 코드 채널로 옮긴 작업이 끝났습니다. |
| `codeChannelEndedOnWeb` | `code_channel.ended` | 결과 | 모두 | 남음 | 코드 채널로 옮긴 작업을 웹에서 끝냈습니다. |
| `codeChannelCancelled` | `code_channel.ended` | 결과 | 모두 | 남음 | 코드 채널로 옮긴 작업이 취소됐습니다. |
| `codeChannelLeftIdle` | `code_channel.ended` | 결과 | 모두 | 남음 | 활동이 없어 코드 채널로 옮긴 작업을 닫았습니다. |
| `codeChannelFailed` | `code_channel.ended` | 결과 | 모두 | 남음 | 코드 채널로 옮긴 작업을 끝내지 못했습니다. |
| `codeChannelArchived` | `code_channel.ended` | 결과 | 모두 | 남음 | 코드 채널이 보관되어 작업이 멈췄습니다. 더 맡기려면 이 스레드에서 멘션해 주세요. |
| `codeChannelPullRequest` | `code_channel.pull_request` | 결과 | 모두 | 남음 | PR을 열었습니다. |
| `codeChannelWokenHeld` | `code_channel.not_handed` | 결과 | 모두 | 남음 | 코드 채널의 사람이 모두 이 채널에 있는 것은 아니라 이어서 할 일을 전하지 않았습니다. 필요하면 코드 채널에 직접 써 주세요. |
| `routineCodeChannelHeld` | `code_channel.not_handed` | 결과 | 모두 | 남음 | 코드 채널의 사람이 모두 이 채널에 있는 것은 아니라 '{name}' 루틴이 이번 일을 맡기지 못했습니다. 다음 회차에 다시 확인하며, 급하면 코드 채널에 직접 써 주세요. |
| `routineCodeChannelHeldLast` | `code_channel.not_handed` | 결과 | 모두 | 남음 | 코드 채널의 사람이 모두 이 채널에 있는 것은 아니라 '{name}' 루틴이 이번 일을 맡기지 못했습니다. 필요하면 코드 채널에 직접 써 주세요. |
| `codeChannelInputHeld` | `code_channel.input_held` | 한 사람의 답 | 한 사람 | 내려감 | 코드 채널의 사람이 모두 이 채널에 있는 것은 아니라 이 글을 작업에 전하지 않았습니다. 코드 채널에 직접 써 주세요. |
| `codeChannelHidden` | `code_channel.hidden` | 결과 | 모두 | 남음 | 이 채널에서는 더 답하지 않습니다. 다른 채널의 새 스레드에서 멘션해 주세요. |
| `codeChannelNotApproved` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | Slack 앱에 코드 채널 권한이 승인되지 않았습니다. 이 스레드에서 이어서 합니다. |
| `codeChannelDisabled` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이 Slack 워크스페이스에서는 코드 채널을 쓸 수 없습니다. 이 스레드에서 이어서 합니다. |
| `codeChannelShared` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 다른 조직과 함께 쓰는 채널의 작업은 코드 채널로 옮기지 않습니다. 이 스레드에서 이어서 합니다. |
| `codeChannelDirect` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 개인 대화의 작업은 코드 채널로 옮기지 않습니다. 여기에서 이어서 합니다. |
| `codeChannelRestricted` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | Slack이 채널 만들기를 허락하지 않아 이 스레드에서 이어서 합니다. 필요하면 Slack 관리자에게 물어봐 주세요. |
| `codeChannelUserNotEnabled` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | Slack이 스레드를 시작한 사람에게 코드 채널을 열어 주지 않았습니다. 이 스레드에서 이어서 합니다. |
| `codeChannelKindUnknown` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 채널이 비공개인지 확인하지 못해 코드 채널을 열지 않았습니다. 이 스레드에서 이어서 합니다. |
| `codeChannelOpenFailed` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 코드 채널을 열지 못했습니다.<br>이 스레드에서 이어서 하겠습니다. |
| `codeChannelNested` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 코드 채널의 작업은 다른 코드 채널로 옮기지 않습니다. 새 채널이 필요하면 원래 스레드나 다른 채널의 새 스레드에서 부탁해 주세요. |
| `codeChannelPrivateSession` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 볼 사람을 좁힌 작업은 코드 채널로 옮기지 않습니다. |
| `codeChannelNoThread` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | Slack 스레드에서 하는 작업이 아니라 코드 채널로 옮길 수 없습니다. |
| `codeChannelEnded` | `code_channel.refused` | 한 사람의 답 | 한 사람 | 내려감 | 이미 끝난 작업은 코드 채널로 옮길 수 없습니다. |
| `approvalCallDm` | `request.parked` | DM | DM | 결과로 바뀜 | 알림 `approval_waiting`의 글 |
| `approvalCallOver` | `request.parked` | DM | DM | 남음 | 알림 `approval_waiting`의 글 |
| `ending.failing` | `session.ended` | DM | DM | 결과로 바뀜 | 알림 `session_ended`의 글 |
| `ending.closed` | `session.ended` | DM | DM | 남음 | 알림 `session_ended`의 글 |
| `ending.expired` | `session.ended` | DM | DM | 남음 | 알림 `session_ended`의 글 |
| `ending.cut_off` | `session.ended` | DM | DM | 남음 | 알림 `session_ended`의 글 |
| `ending.unconfirmed` | `session.ended` | DM | DM | 남음 | 알림 `session_ended`의 글 |
| `emoji.finished` | `turn.answered` | DM | DM | 남음 | 알림 `work_finished`의 글 |
| `published.person` | `agent.published` | DM | DM | 남음 | 알림 `agent_published`의 글 |
| `agentAccountGuestPausedAdmin` | `channel.outsiders` | DM | DM | 남음 | 알림 `channel_outsiders`의 글 |
| `agentAccountGuestsLeftAdmin` | `channel.outsiders` | DM | DM | 결과로 바뀜 | 알림 `channel_outsiders`의 글 |
| `channelSharedAdmin` | `channel.outsiders` | DM | DM | 결과로 바뀜 | 알림 `channel_outsiders`의 글 |
| `repository.docker_on` | `agent.docker` | DM | DM | 결과로 바뀜 | 알림 `docker_requested`의 글 |
| `isolation.lowered` | `session.isolation_lowered` | DM | DM | 남음 | 알림 `isolation_lowered`의 글 |
| `session.signals` | `session.signals` | DM | DM | 남음 | 알림 `session_signals`의 글 |
| `addresses.cancelled` | `address.asked` | DM | DM | 남음 | 알림 `address_requests_settled`의 글 |
| `addresses.decided` | `address.asked` | DM | DM | 남음 | 알림 `address_requests_settled`의 글 |

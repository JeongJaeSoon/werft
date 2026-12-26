/**
 * The words of each session rule, by the name routes/execution-limits-data.ts
 * gives it: `title` and `hint` on the row, `detail` in its dialog, and
 * `refused` for what stays off while no saved value can be used.
 */
export const ko = {
  "limits.wait.title": "사람의 답을 기다리는 시간",
  "limits.wait.hint":
    "세션이 권한이나 질문의 답을 기다립니다. 답이 없으면 요청을 닫습니다.",
  "limits.wait.detail":
    "저장하면 다음 요청부터 적용됩니다. 이미 기다리는 요청은 처음 받은 시간을 그대로 씁니다.",
  "limits.wait.refused": "세션의 권한 요청과 질문을 받지 않습니다.",
  "limits.stall.title": "반응이 없으면 끊는 시간",
  "limits.stall.hint":
    "모델이나 도구에서 아무것도 오지 않는 시간입니다. 긴 빌드를 돌리면 더 길게 잡습니다.",
  "limits.stall.detail":
    "넘으면 그 턴만 실패로 끝내고, 세션은 다음 입력을 받습니다. 사람의 답을 기다리는 동안은 세지 않습니다. 저장하면 다음 턴부터 적용됩니다.",
  "limits.stall.refused": "작업자에게 새 턴을 넘기지 않습니다.",
  "limits.retries.title": "모델 요청 다시 시도",
  "limits.retries.hint": "모델 요청이 실패하면 이만큼 다시 보냅니다.",
  "limits.retries.detail":
    "0이면 다시 보내지 않습니다. 저장하면 그 뒤에 띄우는 작업자부터 적용됩니다. 쉬고 있는 작업자는 바로 내리고, 일하는 작업자는 하던 턴을 마친 뒤 내립니다.",
  "limits.retries.refused":
    "새 작업자를 띄우지 않습니다. 이미 값을 받은 작업자는 그 값으로 계속 돕니다.",
  "limits.idle.title": "할 일이 없으면 자리를 비우는 시간",
  "limits.idle.hint": "자리를 비워도 다음 말이 오면 저장한 곳에서 이어 갑니다.",
  "limits.idle.detail":
    "기다리는 동안 작업자는 실행 자리를 쥐고 있습니다. 저장하면 다음에 뜨는 작업자부터 적용되고, 떠 있는 작업자는 뜰 때 받은 값을 씁니다.",
  "limits.idle.refused":
    "새 작업자를 띄우지 않습니다. 떠 있는 작업자는 뜰 때 받은 값으로 계속 돕니다.",
  "limits.cost.title": "세션 하나의 비용 최대치",
  "limits.cost.hint": "이 금액을 다 쓰면 그 세션에는 더 맡기지 않습니다.",
  "limits.cost.detail":
    "저장하면 10초 안에 적용됩니다. 내린 값은 일하는 세션의 다음 모델 호출부터 막고, 올린 값은 그 세션이 다음에 작업자를 받을 때 닿습니다.",
  "limits.cost.refused":
    "새 세션과 메시지를 받지 않고, 세션을 띄우지 않으며, 실행 중인 세션의 다음 모델 호출을 막습니다.",
  "limits.tokens.title": "세션 하나의 토큰 최대치",
  "limits.tokens.hint": "제한이 없으면 비용만 봅니다.",
  "limits.tokens.detail":
    "0이면 제한이 없습니다. 저장하면 10초 안에 적용됩니다. 내린 값은 일하는 세션의 다음 모델 호출부터 막고, 올린 값은 그 세션이 다음에 작업자를 받을 때 닿습니다.",
  "limits.tokens.zero": "제한 없음",
  "limits.tokens.refused":
    "새 세션과 메시지를 받지 않고, 세션을 띄우지 않으며, 실행 중인 세션의 다음 모델 호출을 막습니다.",
  "limits.budgetTimeZone.title": "예산의 한 달을 나누는 시간대",
  "limits.budgetTimeZone.hint":
    "매월 1일 0시의 기준입니다. 바꾸면 다음 달부터 적용됩니다.",
  "limits.budgetTimeZone.detail":
    "IANA 시간대 이름(예: Asia/Seoul)만 고를 수 있습니다. 이번 달은 지금 경계 그대로 셉니다.",
  "limits.budgetTimeZone.pending":
    "{zone}은 {date}부터 달을 나눕니다. 그 전까지는 {previous} 기준입니다.",
  "limits.budgetTimeZone.refused":
    "예산 계정이 달을 정하지 못해 모델 호출이 거절됩니다.",
  "limits.budgetTimeZone.invalid":
    "이 서버가 아는 IANA 시간대 이름을 골라 주세요.",
  "limits.share.title": "한 사람·에이전트의 자리 비율",
  "limits.share.hint":
    "이보다 많이 쓰는 쪽이 먼저 내줍니다. 최소 한 자리는 씁니다.",
  "limits.share.detail":
    "기준보다 많이 쓰는 사람이나 에이전트는, 기준보다 적게 쓰는 다른 쪽이 기다리면 턴이 끝날 때 바로 자리를 내줍니다. 저장하면 10초 안에 적용됩니다. 도는 턴은 끊지 않습니다.",
  "limits.share.refused":
    "새 작업자를 띄우지 않고, 작업자에게 새 턴을 넘기지 않습니다.",
  "limits.warmSeats.title": "데운 자리",
  "limits.warmSeats.hint":
    "새로 온 사람이 바로 시작하도록 작업자를 미리 띄워 둡니다. 데운 자리에서 시작한 세션이 첫 저장 전에 갑자기 멈추면 그때까지의 파일이 없어집니다.",
  "limits.warmSeats.detail":
    "실행 자리 수와 따로 세고, 쓰지 않는 동안에도 서버의 CPU와 메모리를 차지합니다. Docker를 쓰는 세션은 전처럼 새 작업자로 시작합니다. Kubernetes 설치에서만 씁니다. 저장하면 10초 안에 적용됩니다. 수를 줄이면 아직 세션을 받지 않은 작업자부터 내립니다.",
  "limits.warmSeats.refused": "작업자를 미리 띄우지 않습니다.",
  "limits.hold.title": "받은 자리를 이어서 쓰는 시간",
  "limits.hold.hint":
    "자리가 모자랄 때, 일을 마쳐도 이 시간까지는 자리를 지킵니다.",
  "limits.hold.detail":
    "0이면 턴이 끝날 때마다 기다리는 다른 일과 차례를 다시 겨룹니다. 자리를 넘긴 세션은 차례가 오면 저장한 곳에서 이어 갑니다. 저장하면 10초 안에 다음에 끝나는 턴부터 적용됩니다.",
  "limits.hold.refused": "작업자에게 새 턴을 넘기지 않습니다.",
  "limits.longTurn.title": "긴 일로 보는 기준",
  "limits.longTurn.hint": "이보다 오래 걸린 세션은 짧은 일 뒤에 섭니다.",
  "limits.longTurn.detail":
    "최근 24시간 안에 마지막으로 끝난 턴이 걸린 시간을 봅니다. 사람이 직접 보낸 다음 턴은 짧은 일로 봅니다. 자리 양보도 이보다 오래 돈 턴에만 요청합니다. 저장하면 10초 안에 적용됩니다.",
  "limits.longTurn.refused":
    "새 작업자를 띄우지 않고, 작업자에게 새 턴을 넘기지 않습니다.",
  "limits.yield.title": "긴 일에 자리 양보 요청",
  "limits.yield.hint":
    "짧은 일이 기다리면 긴 일이 잠시 멈췄다가 나중에 이어 갑니다.",
  "limits.yield.detail": "저장하면 10초 안에 적용됩니다.",
  "limits.yield.refused": "오래 돈 턴에 양보를 요청하지 않습니다.",
  "limits.conversationTurns.title": "동시에 답하는 대화 수",
  "limits.conversationTurns.hint":
    "응답 서버가 메모리에 맞춰 정합니다. 여기서는 바꾸지 않습니다.",
  "limits.conversationTurns.value": "{turns}개",
  "limits.conversationTurns.runtimes":
    "응답 서버 {runtimes}개가 함께 돌리는 수를 모두 더했습니다.",
  "limits.conversationTurns.unknown":
    "아직 모릅니다. 응답 서버가 일을 받아 가기 시작하면 보입니다.",
  "limits.conversationTurns.reportedAt": "{at}에 마지막으로 알린 값입니다.",
  "limits.workspaceReuse.title": "남은 작업 디스크 그대로 쓰기",
  "limits.workspaceReuse.hint":
    "다시 일할 때 디스크가 저장본과 같으면 되살리지 않고 이어서 씁니다.",
  "limits.workspaceReuse.detail":
    "저장하면 10초 안에 다음 작업자부터 적용됩니다.",
  "limits.workspaceReuse.refused": "작업 디스크를 그대로 쓰지 않습니다.",
  "limits.stopped.title": "멈춘 세션의 작업 공간 보관",
  "limits.stopped.hint":
    "지나면 삭제하고, 다시 시작하면 저장본에서 되살립니다.",
  "limits.stopped.detail":
    "0이면 다음 정리 때 바로 삭제합니다. 저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 삭제합니다.",
  "limits.stopped.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 삭제하지 않습니다. 끝난 세션의 작업 공간은 계속 삭제합니다.",
  "limits.paused.title": "일시 정지한 세션의 작업 공간 보관",
  "limits.paused.hint": "되살릴 저장본이 있을 때만 삭제합니다.",
  "limits.paused.detail":
    "일시 정지한 때부터 셉니다. 0이면 다음 정리 때 바로 삭제합니다. 저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 삭제합니다.",
  "limits.paused.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 삭제하지 않습니다. 끝난 세션의 작업 공간은 계속 삭제합니다.",
  "limits.detached.title": "쉬는 세션의 작업 공간 보관",
  "limits.detached.hint": "자리를 비운 뒤부터 셉니다.",
  "limits.detached.detail":
    "마지막 일까지 저장본에 담긴 세션만 삭제하고, 다음 말이 오면 그 저장본에서 되살립니다. 0이면 다음 정리 때 바로 삭제합니다. 저장하면 10초 안에 다음 정리부터 적용됩니다.",
  "limits.detached.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 삭제하지 않습니다. 끝난 세션의 작업 공간은 계속 삭제합니다.",
  "limits.gcAge.title": "새 작업 공간은 삭제하지 않는 시간",
  "limits.gcAge.hint": "방금 만든 작업 공간이 잘못 삭제되지 않게 합니다.",
  "limits.gcAge.detail":
    "이보다 새 작업 공간은 주인 세션이 끝났거나 보이지 않아도 삭제하지 않습니다. 0이면 만든 때를 보지 않습니다. 저장하면 10초 안에 다음 정리부터 적용됩니다.",
  "limits.gcAge.refused":
    "목록에서 찾은 작업 공간을 삭제하지 않습니다. 앞선 정리가 시작한 삭제는 마칩니다.",
  "limits.enforce.title": "작업 공간이 용량을 넘으면",
  "limits.enforce.hint":
    "기록만 남김, 일을 멈춤, 용량을 재지 않음 가운데 고릅니다.",
  "limits.enforce.detail":
    "기록만 남김: 넘은 것을 로그에 남기고 일은 계속합니다. 일을 멈춤: 넘은 턴을 멈춥니다. 재지 않음: 용량을 보지 않습니다. 저장하면 그 뒤에 세션을 받는 작업자부터 적용됩니다.",
  "limits.enforce.option.warn": "기록만 남김",
  "limits.enforce.option.fail": "일을 멈춤",
  "limits.enforce.option.off": "재지 않음",
  "limits.enforce.refused":
    "작업자가 세션을 받지 않아 세션이 시작되지 않습니다.",
  "limits.checkpoint.title": "작업 저장본 하나의 최대 크기",
  "limits.checkpoint.hint": "중간 저장의 크기입니다. 넘으면 스레드에 알립니다.",
  "limits.checkpoint.detail":
    "커밋한 것과 커밋하지 않은 파일을 합해 셉니다. .gitignore로 무시한 파일은 저장하지 않습니다. 넘으면 그 세션은 쉬고 있어도 자리를 놓지 않습니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀립니다. 저장하면 세션이 다음에 작업자를 받을 때 적용됩니다.",
  "limits.checkpoint.refused": "세션을 새로 띄우거나 다시 시작하지 않습니다.",
  "limits.storage.title": "받은 메시지 보관 용량",
  "limits.storage.hint":
    "서버 전체의 합입니다. 넘으면 새 메시지를 받지 않습니다.",
  "limits.storage.detail":
    "저장하면 10초 안에 다음 메시지부터 적용됩니다. 이미 보관한 메시지는 지우지 않습니다.",
  "limits.storage.refused": "새 세션과 메시지를 받지 않습니다.",
  "limits.archive.title": "이만큼 쉰 세션의 기록을 옮김",
  "limits.archive.hint":
    "데이터베이스에서 파일 저장소로 옮깁니다. 운영자가 되돌릴 수 있습니다.",
  "limits.archive.detail":
    "옮기는 작업은 운영자가 정한 일정(기본 매주)에 돌고, 작업을 끈 설치에서는 이 값을 쓰지 않습니다. 저장하면 다음 실행부터 적용됩니다.",
  "limits.archive.zero": "옮기지 않음",
  "limits.archive.refused":
    "옮기는 작업이 아무것도 옮기지 않고 실패로 끝납니다.",
  "limits.archiveMode.title": "옮기는 작업이 할 일",
  "limits.archiveMode.hint": "세어 보기만 하거나 실제로 옮깁니다.",
  "limits.archiveMode.detail":
    "세어 보기만 함: 옮길 세션·이벤트·바이트 수를 로그에 남기고 아무것도 바꾸지 않습니다. 실제로 옮김: 파일 저장소로 옮기고 데이터베이스에서 지웁니다. 저장하면 다음 실행부터 적용됩니다.",
  "limits.archiveMode.option.true": "세어 보기만 함",
  "limits.archiveMode.option.false": "실제로 옮김",
  "limits.archiveMode.refused":
    "옮기는 작업이 아무것도 옮기지 않고 실패로 끝납니다.",
  "limits.auditExport.title": "감사 기록의 사본을 파일 저장소에 두기",
  "limits.auditExport.hint":
    "이 서버의 모든 워크스페이스의 감사 기록을 복사합니다. 켜기 전의 기록도 갑니다. 비밀 값은 가립니다.",
  "limits.auditExport.detail":
    "저장하면 1분 안에 적용됩니다. 끄면 새 사본을 만들지 않고, 이미 만든 사본은 남습니다. 끈 동안의 기록은 다시 켜면 갑니다.",
  "limits.auditExport.refused": "감사 기록의 사본을 만들지 않습니다.",
  "limits.cleanup.title": "안 쓰는 세션 삭제",
  "limits.cleanup.hint":
    "삭제 7일 전에 알리고, 삭제한 뒤 7일 동안은 되살릴 수 있습니다.",
  "limits.cleanup.detail":
    "이 기간 동안 쓰지 않은 세션을 삭제합니다. 7일 전에 Slack 스레드와 정리 목록으로 알립니다. 삭제한 세션은 7일 동안 워크스페이스 어드민이 되살릴 수 있고, 그 뒤 저장본을 완전히 지웁니다. 대화 기록도 지워집니다. 작업 공간의 파일도 지워집니다. 감사 기록은 남습니다. 비용 기록과 PR 목록은 남습니다. 저장하면 다음 정리부터 적용됩니다.",
  "limits.cleanup.zero": "정리하지 않음",
  "limits.cleanup.refused": "정리가 아무 세션도 알리거나 삭제하지 않습니다.",
  "limits.closeLinks.title": "끝난 세션의 Slack 스레드 연결 끊기",
  "limits.closeLinks.hint":
    "그 스레드에서 다시 부르면 새 세션이 시작됩니다. 끄면 새 스레드에서 불러 달라고 답합니다. 사람이 종료한 세션의 연결은 이 설정과 상관없이 끊깁니다.",
  "limits.closeLinks.detail": "저장하면 10초 안에 적용됩니다.",
  "limits.closeLinks.refused": "스레드 연결을 끊지 않습니다.",
  "limits.packageAge.title": "새로 나온 패키지 버전을 기다리는 기간",
  "limits.packageAge.hint":
    "npm, PyPI, RubyGems, Go의 새 버전은 이 기간이 지나야 내려받습니다.",
  "limits.packageAge.detail":
    "기간이 안 된 버전은 목록에서 빠지고 받기가 거절됩니다. crates.io, Maven, GitHub 등 다른 곳에서 받는 것에는 적용되지 않습니다. 0이면 기다리지 않습니다. 저장하면 10초 안에 적용됩니다.",
  "limits.packageAge.refused":
    "공개 저장소의 패키지 받기를 거절합니다. 코드 저장소 받기는 계속합니다.",
  "limits.checkpointDryRun.title": "저장본 정리: 삭제하지 않고 세어만 보기",
  "limits.checkpointDryRun.hint":
    "끄면 세션마다 지금 것과 그 앞의 셋만 남깁니다.",
  "limits.checkpointDryRun.detail": "저장하면 다음 정리부터 적용됩니다.",
  "limits.checkpointDryRun.refused":
    "저장본 정리가 아무것도 지우지 않고 실패로 끝납니다.",
  "limits.reconcilerDryRun.title": "어긋난 상태: 고치지 않고 기록만 하기",
  "limits.reconcilerDryRun.hint":
    "켜 둔 동안에는 끊긴 세션 되돌리기와 정산이 쌓입니다.",
  "limits.reconcilerDryRun.detail":
    "저장하면 10초 안에 다음 회차부터 적용됩니다.",
  "limits.reconcilerDryRun.refused":
    "어긋난 상태를 고치는 작업이 회차마다 건너뜁니다.",
  "limits.inputHold.title": "웹에서 쓴 글이 Slack에 오르길 기다리는 시간",
  "limits.inputHold.hint": "지나면 그 글 뒤의 Slack 글은 보내지 않습니다.",
  "limits.inputHold.detail":
    "이 시간 안에 Slack에 오르지 않은 글은 확인되지 않은 채 둡니다. 저장하면 다음 Slack 처리부터 적용됩니다.",
  "limits.inputHold.refused":
    "기다리는 Slack 글을 닫지 않고 그대로 둡니다. 다른 Slack 글은 계속 보냅니다.",
  "limits.replyWait.title": "작업 중 답글을 어디로 보낼지 정하는 시간",
  "limits.replyWait.hint":
    "이 시간 안에 정해지지 않으면 일하는 세션에 보냅니다.",
  "limits.replyWait.detail":
    "기다리는 동안 그 스레드의 뒤 글도 기다립니다. 0이면 기다리지 않습니다. 저장하면 다음 Slack 처리부터 적용됩니다.",
  "limits.replyWait.refused":
    "일하는 세션이 있는 스레드의 답글을 미루고, 설정을 읽을 수 있을 때 처리합니다. 다른 Slack 글은 계속 처리합니다.",
  "limits.channelKind.title": "Slack 채널 공개·비공개 다시 확인하는 시각",
  "limits.channelKind.hint": "놓친 변경이 있으면 세션을 채널에 맞춥니다.",
  "limits.channelKind.detail":
    "UTC 시각으로 적습니다. 바꾼 값은 다음 확인부터 적용됩니다.",
  "limits.channelKind.refused": "채널을 다시 확인하지 않습니다.",
  "limits.channelKind.invalid": "00:00부터 23:59까지 HH:MM으로 적으세요.",
  "limits.channelKindHours.title": "다시 확인하는 주기",
  "limits.channelKindHours.hint": "위 시각부터 이 간격으로 확인합니다.",
  "limits.channelKindHours.detail": "바꾼 값은 다음 확인부터 적용됩니다.",
  "limits.channelKindHours.refused": "채널을 다시 확인하지 않습니다.",
  "limits.redirects.title": "패키지 파일을 받아 올 다른 주소",
  "limits.redirects.hint":
    "저장소가 다른 곳으로 넘기는 파일과 LFS 파일은 여기 적은 곳에서만 받습니다.",
  "limits.redirects.detail":
    "한 줄에 호스트:포트 하나씩 적습니다. 적지 않은 주소와 사설 주소에서는 받지 않고, 로그인 정보는 함께 보내지 않습니다. 저장하면 몇 초 안에 적용됩니다.",
  "limits.redirects.refused":
    "패키지 저장소가 넘겨주는 파일과 LFS 파일을 어디에서도 받아 오지 않습니다.",
  "limits.redirects.invalid":
    "한 줄에 하나씩 호스트:포트(예: cdn.example.com:443)를 {max}개까지 적으세요.",
  "limits.replayBytes.title": "화면이 다시 붙을 때 한 번에 보내는 크기",
  "limits.replayBytes.hint": "지난 내용을 이 크기씩 나눠 보냅니다.",
  "limits.replayBytes.detail":
    "작게 두면 서버 메모리를 덜 쓰고, 다시 붙은 화면이 따라잡는 데 더 걸립니다. 저장하면 10초 안에, 그 뒤에 붙는 화면부터 적용됩니다.",
  "limits.replayBytes.refused":
    "새로 붙는 화면에 지난 내용을 보내지 않고, 잠시 뒤 다시 붙으라고 답합니다.",
  "limits.contentMode.title": "기록에 싣는 것",
  "limits.contentMode.hint":
    "내용까지 보내거나, 시간·이름 같은 정보만 보냅니다.",
  "limits.contentMode.detail":
    "내용까지: 프롬프트·답변·도구 입출력이 수집기로 갑니다. 정보만: 내용은 싣지 않고 나머지 기록은 그대로 보냅니다. 저장하면 10초 안에 적용됩니다.",
  "limits.contentMode.option.full": "내용까지",
  "limits.contentMode.option.metadata": "정보만",
  "limits.contentMode.refused":
    "기록에 내용을 싣지 않습니다. 나머지 기록은 계속 보냅니다.",
  "limits.contentBytes.title": "내용 하나의 최대 크기",
  "limits.contentBytes.hint": "더 길면 여기까지만 싣습니다.",
  "limits.contentBytes.detail":
    "정보만 보낼 때는 쓰지 않습니다. 저장하면 10초 안에, 그 뒤에 세션을 받는 작업자부터 적용됩니다.",
  "limits.contentBytes.refused":
    "기록에 내용을 싣지 않습니다. 나머지 기록은 계속 보냅니다.",
  "limits.ingestRequestBytes.title": "요청 하나의 최대 크기",
  "limits.ingestRequestBytes.hint": "이보다 큰 기록은 받지 않습니다.",
  "limits.ingestRequestBytes.detail":
    "큰 요청에는 413으로 답합니다. 저장하면 10초 안에 적용됩니다.",
  "limits.ingestRequestBytes.refused":
    "기록을 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
  "limits.ingestMinuteBytes.title": "1분 동안 받는 최대 크기",
  "limits.ingestMinuteBytes.hint": "작업자 하나마다 셉니다.",
  "limits.ingestMinuteBytes.detail":
    "넘으면 그 1분이 끝날 때까지 429와 다시 보낼 때(Retry-After)를 답합니다. 저장하면 10초 안에 적용됩니다.",
  "limits.ingestMinuteBytes.refused":
    "기록을 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
  "limits.traceBytes.title": "기록 한 건의 최대 크기",
  "limits.traceBytes.hint": "넘은 뒤의 부분은 내용을 빼고 받습니다.",
  "limits.traceBytes.detail":
    "수집기가 받는 기록 한 건의 크기를 이보다 크게 두세요. 저장하면 10초 안에 적용됩니다.",
  "limits.traceBytes.refused":
    "기록을 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
};

export const en: Record<keyof typeof ko, string> = {
  "limits.wait.title": "Wait for a person's answer",
  "limits.wait.hint":
    "How long a session waits for a permission or an answer. After that the request closes.",
  "limits.wait.detail":
    "A save applies from the next request. A request already waiting keeps the time it was given.",
  "limits.wait.refused": "sessions cannot ask for permissions or questions.",
  "limits.stall.title": "Stop when nothing happens for",
  "limits.stall.hint":
    "Time with nothing from the model or a tool. Set it longer for long builds.",
  "limits.stall.detail":
    "Past it, that turn alone ends failed and the session takes the next input. Time spent waiting for a person is not counted. A save applies from the next turn.",
  "limits.stall.refused": "no new turn is handed to a worker.",
  "limits.retries.title": "Model request retries",
  "limits.retries.hint": "How many times a failed model request is sent again.",
  "limits.retries.detail":
    "With 0 it is not sent again. A save applies to workers started after it. An idle worker is stopped at once, and a working one after its turn.",
  "limits.retries.refused":
    "no new worker starts; a worker already given a value keeps running on it.",
  "limits.idle.title": "Free the seat when idle after",
  "limits.idle.hint": "The next message picks up from where it was saved.",
  "limits.idle.detail":
    "While it waits, the worker holds its seat. A save applies from the next worker that starts. A running worker keeps the value it started with.",
  "limits.idle.refused":
    "no new worker starts; a running worker keeps the value it started with.",
  "limits.cost.title": "Most one session may cost",
  "limits.cost.hint": "Once spent, the session takes no more work.",
  "limits.cost.detail":
    "A save applies within 10 seconds. A lower value stops a working session's next model call. A higher one reaches it the next time it gets a worker.",
  "limits.cost.refused":
    "no session or message is taken, no session launches, and a running session's next model call is stopped.",
  "limits.tokens.title": "Most tokens one session may use",
  "limits.tokens.hint": "With no limit, only cost counts.",
  "limits.tokens.detail":
    "0 means no limit. A save applies within 10 seconds. A lower value stops a working session's next model call. A higher one reaches it the next time it gets a worker.",
  "limits.tokens.zero": "No limit",
  "limits.tokens.refused":
    "no session or message is taken, no session launches, and a running session's next model call is stopped.",
  "limits.budgetTimeZone.title": "Time zone for budget months",
  "limits.budgetTimeZone.hint":
    "Sets when the 1st begins. A change applies from next month.",
  "limits.budgetTimeZone.detail":
    "Only IANA time zone names (such as Asia/Seoul) can be chosen. This month keeps its current boundary.",
  "limits.budgetTimeZone.pending":
    "{zone} starts months from {date}. Until then, months follow {previous}.",
  "limits.budgetTimeZone.refused":
    "budget accounts cannot tell the month, so model calls are refused.",
  "limits.budgetTimeZone.invalid":
    "Choose an IANA time zone name this server knows.",
  "limits.share.title": "Share of seats per person or agent",
  "limits.share.hint":
    "Whoever uses more gives way first. At least one seat is always theirs.",
  "limits.share.detail":
    "A person or agent using more than this hands a seat over as soon as its turn ends, when another using less waits for one. A save applies within 10 seconds. A running turn is not cut.",
  "limits.share.refused":
    "no worker is started and no new turn is handed to a worker.",
  "limits.warmSeats.title": "Warm seats",
  "limits.warmSeats.hint":
    "Workers started ahead, so that someone new starts at once. If a session that started in one stops suddenly before its first save, its files up to then are lost.",
  "limits.warmSeats.detail":
    "They are counted apart from the execution slots, and take the server's CPU and memory even while unused. A session that uses Docker starts in a new worker as before. Only Kubernetes installations use them. A save applies within 10 seconds. Lowering the number stops workers that have no session yet.",
  "limits.warmSeats.refused": "no worker is started ahead.",
  "limits.hold.title": "Keep a seat for",
  "limits.hold.hint":
    "When seats are short, a session keeps its seat this long after finishing.",
  "limits.hold.detail":
    "With 0, a session competes with waiting work at the end of every turn. A session that hands its seat over goes on from what was saved when its place comes. A save applies within 10 seconds, from the next turn that ends.",
  "limits.hold.refused": "no new turn is handed to a worker.",
  "limits.longTurn.title": "Counts as long work after",
  "limits.longTurn.hint": "Sessions that ran longer wait behind short work.",
  "limits.longTurn.detail":
    "It goes by how long the last finished turn of the past 24 hours ran. A next turn a person sent counts as short work. Only turns that ran longer than this are asked to give way. A save applies within 10 seconds.",
  "limits.longTurn.refused":
    "no worker is started and no new turn is handed to a worker.",
  "limits.yield.title": "Ask long work to give way",
  "limits.yield.hint":
    "When short work waits, long work pauses and resumes later.",
  "limits.yield.detail": "A save applies within 10 seconds.",
  "limits.yield.refused": "no turn that ran long is asked to give way.",
  "limits.conversationTurns.title": "Conversations answered at once",
  "limits.conversationTurns.hint":
    "The response server sets this from its memory. It is not changed here.",
  "limits.conversationTurns.value": "{turns}",
  "limits.conversationTurns.runtimes":
    "The sum over {runtimes} response servers.",
  "limits.conversationTurns.unknown":
    "Not known yet. It shows once a response server starts taking work.",
  "limits.conversationTurns.reportedAt": "Last reported {at}.",
  "limits.workspaceReuse.title": "Reuse the disk left from before",
  "limits.workspaceReuse.hint":
    "A disk that still matches its saved copy is used as it is, not restored.",
  "limits.workspaceReuse.detail":
    "A save applies within 10 seconds, from the next worker on.",
  "limits.workspaceReuse.refused": "no work disk is reused.",
  "limits.stopped.title": "Keep a stopped session's workspace",
  "limits.stopped.hint": "Then it is cleared, and a restart restores it.",
  "limits.stopped.detail":
    "With 0 it is cleared at the next cleanup. A save applies within 10 seconds, from the next cleanup. A shorter time clears workspaces already past it at the next cleanup.",
  "limits.stopped.refused":
    "no stopped, paused or idle session's workspace is cleared; finished sessions' workspaces still are.",
  "limits.paused.title": "Keep a paused session's workspace",
  "limits.paused.hint": "Cleared only when there is a copy to restore from.",
  "limits.paused.detail":
    "Counted from the pause. With 0 it is cleared at the next cleanup. A save applies within 10 seconds, from the next cleanup. A shorter time clears workspaces already past it at the next cleanup.",
  "limits.paused.refused":
    "no stopped, paused or idle session's workspace is cleared; finished sessions' workspaces still are.",
  "limits.detached.title": "Keep an idle session's workspace",
  "limits.detached.hint": "Counted from when it freed its seat.",
  "limits.detached.detail":
    "Only a session whose saved copy covers its last work is cleared, and its next message restores that copy. With 0 it is cleared at the next cleanup. A save applies within 10 seconds, from the next cleanup.",
  "limits.detached.refused":
    "no stopped, paused or idle session's workspace is cleared; finished sessions' workspaces still are.",
  "limits.gcAge.title": "Never clear a workspace younger than",
  "limits.gcAge.hint": "Protects a workspace that was just made.",
  "limits.gcAge.detail":
    "A younger workspace is not cleared, even when its session has finished or cannot be seen. With 0 its age is not looked at. A save applies within 10 seconds, from the next cleanup.",
  "limits.gcAge.refused":
    "no workspace found in the listing is cleared; what an earlier cleanup started is finished.",
  "limits.enforce.title": "When a workspace is over its size",
  "limits.enforce.hint": "Only log it, stop the work, or do not measure.",
  "limits.enforce.detail":
    "Log only: the overrun is logged and work goes on. Stop the work: the turn that outgrew it stops. Do not measure: the size is not watched. A save applies to workers that take a session after it.",
  "limits.enforce.option.warn": "Log only",
  "limits.enforce.option.fail": "Stop the work",
  "limits.enforce.option.off": "Do not measure",
  "limits.enforce.refused": "workers take no session, so no session starts.",
  "limits.checkpoint.title": "Largest saved copy of a workspace",
  "limits.checkpoint.hint":
    "The size of a checkpoint. Over it, the thread is told.",
  "limits.checkpoint.detail":
    "Committed work and uncommitted files count together. Files .gitignore leaves out are not saved. Over it, the session keeps its seat even while idle. Deleting large files or moving them out of the workspace frees it. A save applies the next time a session gets a worker.",
  "limits.checkpoint.refused": "no session is started or resumed.",
  "limits.storage.title": "Space for received messages",
  "limits.storage.hint":
    "Total for the server. Over it, no new messages are taken.",
  "limits.storage.detail":
    "A save applies within 10 seconds, from the next message. Messages already kept are not removed.",
  "limits.storage.refused": "no session or message is taken.",
  "limits.archive.title": "Move history of sessions idle for",
  "limits.archive.hint":
    "From the database to file storage. An operator can bring it back.",
  "limits.archive.detail":
    "The job runs on the operator's schedule (weekly by default). An installation that turned the job off does not use this value. A save applies from the next run.",
  "limits.archive.zero": "Not moved",
  "limits.archive.refused": "the move job moves nothing and fails.",
  "limits.archiveMode.title": "What the move job does",
  "limits.archiveMode.hint": "Only count, or actually move.",
  "limits.archiveMode.detail":
    "Count only: logs how many sessions, events and bytes it would move, and changes nothing. Move: puts them in file storage and deletes them from the database. A save applies from the next run.",
  "limits.archiveMode.option.true": "Count only",
  "limits.archiveMode.option.false": "Move",
  "limits.archiveMode.refused": "the move job moves nothing and fails.",
  "limits.auditExport.title": "Keep a copy of the audit log in file storage",
  "limits.auditExport.hint":
    "Copies the audit records of every workspace on this server, those from before it was turned on too. Secret values are hidden.",
  "limits.auditExport.detail":
    "A save applies within a minute. Turned off, no new copy is made and the copies already made stay. What is recorded meanwhile is copied once it is on again.",
  "limits.auditExport.refused": "no copy of the audit log is made.",
  "limits.cleanup.title": "Delete unused sessions",
  "limits.cleanup.hint":
    "Announced 7 days before, and restorable for 7 days after.",
  "limits.cleanup.detail":
    "Sessions unused for this long are deleted. The Slack thread and the cleanup list say so 7 days before. A workspace admin can restore a deleted session for 7 days; after that its saved copies are purged. The conversation is deleted too. The files in its workspace are deleted too. Audit records stay. Cost records and the pull request list stay. A save applies from the next cleanup.",
  "limits.cleanup.zero": "Off",
  "limits.cleanup.refused":
    "the cleanup neither announces nor deletes any session.",
  "limits.closeLinks.title": "Unlink Slack threads of closed sessions",
  "limits.closeLinks.hint":
    "Calling again in the thread starts a new session. When off, the reply asks to call from a new thread. A session a person ended is unlinked whatever this says.",
  "limits.closeLinks.detail": "A save applies within 10 seconds.",
  "limits.closeLinks.refused": "no thread is unlinked.",
  "limits.packageAge.title": "Wait before using a new package version",
  "limits.packageAge.hint":
    "A new npm, PyPI, RubyGems or Go version can be downloaded only after this long.",
  "limits.packageAge.detail":
    "A younger version is left out of listings and refused for download. Does not apply to downloads from anywhere else, such as crates.io, Maven or GitHub. 0 holds none back. A save applies within 10 seconds.",
  "limits.packageAge.refused":
    "public registry packages are refused; repository downloads go on.",
  "limits.checkpointDryRun.title": "Saved copy cleanup: count without deleting",
  "limits.checkpointDryRun.hint":
    "Off, each session keeps the current copy and three before it.",
  "limits.checkpointDryRun.detail": "A save applies from the next cleanup.",
  "limits.checkpointDryRun.refused":
    "the saved copy cleanup deletes nothing and ends as failed.",
  "limits.reconcilerDryRun.title": "State repair: log without fixing",
  "limits.reconcilerDryRun.hint":
    "While on, recovery of cut-off sessions and settlement pile up.",
  "limits.reconcilerDryRun.detail":
    "A save applies within 10 seconds, from the next pass.",
  "limits.reconcilerDryRun.refused": "state repair skips each pass.",
  "limits.inputHold.title": "Wait for a web message to appear in Slack",
  "limits.inputHold.hint":
    "After that, Slack posts that follow it are not sent.",
  "limits.inputHold.detail":
    "A message not in Slack by then is left unconfirmed. A save applies from the next Slack pass.",
  "limits.inputHold.refused":
    "waiting Slack posts are left waiting, none closed; other Slack posts are still sent.",
  "limits.replyWait.title": "Time to route a reply during work",
  "limits.replyWait.hint":
    "If undecided by then, it goes to the working session.",
  "limits.replyWait.detail":
    "While it waits, later messages of the thread wait too. 0 waits for none. A save applies from the next Slack pass.",
  "limits.replyWait.refused":
    "replies in a working thread are put off until the setting can be read; other Slack messages go on.",
  "limits.channelKind.title": "Time to recheck channel privacy",
  "limits.channelKind.hint":
    "Catches missed changes and matches sessions to the channel.",
  "limits.channelKind.detail":
    "Enter a UTC time. A change applies from the next check.",
  "limits.channelKind.refused": "channels are not checked again.",
  "limits.channelKind.invalid": "Enter HH:MM from 00:00 to 23:59.",
  "limits.channelKindHours.title": "Recheck every",
  "limits.channelKindHours.hint":
    "Checked at this interval from the time above.",
  "limits.channelKindHours.detail": "A change applies from the next check.",
  "limits.channelKindHours.refused": "channels are not checked again.",
  "limits.redirects.title": "Extra addresses for package files",
  "limits.redirects.hint":
    "Redirected package files and LFS files are fetched only from these.",
  "limits.redirects.detail":
    "Enter one host:port a line. Unlisted and private addresses are never reached, and no sign-in goes along. A save applies within seconds.",
  "limits.redirects.refused":
    "redirected package files and LFS files are fetched from nowhere.",
  "limits.redirects.invalid":
    "Enter one host:port per line (for example cdn.example.com:443), up to {max}.",
  "limits.replayBytes.title": "Catch-up batch size on reconnect",
  "limits.replayBytes.hint": "Past events are sent in pieces of this size.",
  "limits.replayBytes.detail":
    "A smaller size uses less server memory and makes a reconnected screen take longer to catch up. A save applies within 10 seconds, to screens that connect after it.",
  "limits.replayBytes.refused":
    "a screen that connects gets no past events and is told to connect again shortly.",
  "limits.contentMode.title": "What a trace carries",
  "limits.contentMode.hint":
    "Full content, or only facts such as names and times.",
  "limits.contentMode.detail":
    "Content included: prompts, answers and tool input and output reach the collector. Facts only: no content goes on traces, and the rest of each trace is still sent. A save applies within 10 seconds.",
  "limits.contentMode.option.full": "Content included",
  "limits.contentMode.option.metadata": "Facts only",
  "limits.contentMode.refused":
    "no content goes on traces; traces are still sent.",
  "limits.contentBytes.title": "Largest single piece of content",
  "limits.contentBytes.hint": "Longer content is cut here.",
  "limits.contentBytes.detail":
    "Not used when only facts are sent. A save applies within 10 seconds, to workers that take a session after it.",
  "limits.contentBytes.refused":
    "no content goes on traces; traces are still sent.",
  "limits.ingestRequestBytes.title": "Largest single upload",
  "limits.ingestRequestBytes.hint": "Anything larger is refused.",
  "limits.ingestRequestBytes.detail":
    "A larger request is answered 413. A save applies within 10 seconds.",
  "limits.ingestRequestBytes.refused":
    "no trace is taken; workers are told to send again shortly.",
  "limits.ingestMinuteBytes.title": "Most accepted per minute",
  "limits.ingestMinuteBytes.hint": "Counted for each worker.",
  "limits.ingestMinuteBytes.detail":
    "Past it, requests are answered 429 with when to send again (Retry-After) until that minute ends. A save applies within 10 seconds.",
  "limits.ingestMinuteBytes.refused":
    "no trace is taken; workers are told to send again shortly.",
  "limits.traceBytes.title": "Largest whole trace",
  "limits.traceBytes.hint": "Parts past it arrive without content.",
  "limits.traceBytes.detail":
    "Set the collector's size for one trace above this. A save applies within 10 seconds.",
  "limits.traceBytes.refused":
    "no trace is taken; workers are told to send again shortly.",
};

export const ja: Record<keyof typeof ko, string> = {
  "limits.wait.title": "人の回答を待つ時間",
  "limits.wait.hint":
    "セッションが許可や回答を待つ時間です。回答がなければ依頼を閉じます。",
  "limits.wait.detail":
    "保存すると次の依頼から適用されます。すでに待っている依頼は最初に受けた時間のままです。",
  "limits.wait.refused": "セッションの許可の依頼と質問を受け付けません。",
  "limits.stall.title": "反応がないときに打ち切る時間",
  "limits.stall.hint":
    "モデルやツールから何も返らない時間です。長いビルドがある場合は長めにします。",
  "limits.stall.detail":
    "超えるとそのターンだけを失敗で終え、セッションは次の入力を受けます。人の回答を待つ間は数えません。保存すると次のターンから適用されます。",
  "limits.stall.refused": "worker に新しいターンを渡しません。",
  "limits.retries.title": "モデルへの再試行",
  "limits.retries.hint": "失敗したモデルへの要求を送り直す回数です。",
  "limits.retries.detail":
    "0 なら送り直しません。保存すると、そのあとに起動する worker から適用されます。待機中の worker はすぐに止め、動いている worker はそのターンを終えてから止めます。",
  "limits.retries.refused":
    "新しい worker を起動しません。すでに値を受けた worker はその値で動き続けます。",
  "limits.idle.title": "することがないときに枠を空ける時間",
  "limits.idle.hint": "次のメッセージが来れば、保存した所から再開します。",
  "limits.idle.detail":
    "待っている間、worker は枠を持ち続けます。保存すると次に起動する worker から適用され、起動中の worker は起動したときの値を使います。",
  "limits.idle.refused":
    "新しい worker を起動しません。起動中の worker は起動したときの値で動き続けます。",
  "limits.cost.title": "1セッションの最大コスト",
  "limits.cost.hint": "使い切ると、そのセッションにはそれ以上任せません。",
  "limits.cost.detail":
    "保存すると 10 秒以内に適用されます。下げた値は動いているセッションの次のモデル呼び出しから止め、上げた値はそのセッションが次に worker を受けるときに届きます。",
  "limits.cost.refused":
    "新しいセッションとメッセージを受け付けず、セッションを起動せず、実行中のセッションの次のモデル呼び出しを止めます。",
  "limits.tokens.title": "1セッションの最大トークン数",
  "limits.tokens.hint": "制限がなければコストだけを見ます。",
  "limits.tokens.detail":
    "0 なら制限はありません。保存すると 10 秒以内に適用されます。下げた値は動いているセッションの次のモデル呼び出しから止め、上げた値はそのセッションが次に worker を受けるときに届きます。",
  "limits.tokens.zero": "制限なし",
  "limits.tokens.refused":
    "新しいセッションとメッセージを受け付けず、セッションを起動せず、実行中のセッションの次のモデル呼び出しを止めます。",
  "limits.budgetTimeZone.title": "予算の月を区切るタイムゾーン",
  "limits.budgetTimeZone.hint":
    "毎月1日0時の基準です。変更は翌月から適用されます。",
  "limits.budgetTimeZone.detail":
    "IANA のタイムゾーン名 (例: Asia/Seoul) だけを選べます。今月は今の区切りのまま数えます。",
  "limits.budgetTimeZone.pending":
    "{zone} は {date} から月を区切ります。それまでは {previous} が基準です。",
  "limits.budgetTimeZone.refused":
    "予算の口座が月を決められず、モデルの呼び出しが拒否されます。",
  "limits.budgetTimeZone.invalid":
    "このサーバーが知っている IANA のタイムゾーン名を選んでください。",
  "limits.share.title": "1人・1エージェントの枠の割合",
  "limits.share.hint": "これを超えて使う側が先に譲ります。最低1枠は使えます。",
  "limits.share.detail":
    "これより多く使っている人やエージェントは、少なく使っている他の側が待っていると、ターンの終わりにすぐ枠を譲ります。保存すると 10 秒以内に適用されます。動いているターンは止めません。",
  "limits.share.refused":
    "新しい worker を起動せず、worker に新しいターンを渡しません。",
  "limits.warmSeats.title": "ウォームシート",
  "limits.warmSeats.hint":
    "新しく来た人がすぐに始められるように、worker を先に起動しておきます。ウォームシートで始まったセッションが最初の保存の前に突然止まると、それまでのファイルは失われます。",
  "limits.warmSeats.detail":
    "実行枠とは別に数え、使っていない間もサーバーの CPU とメモリを使います。Docker を使うセッションは、これまでどおり新しい worker で始まります。Kubernetes のインストールでだけ使います。保存すると 10 秒以内に適用されます。数を減らすと、まだセッションを受け取っていない worker から止めます。",
  "limits.warmSeats.refused": "worker を先に起動しません。",
  "limits.hold.title": "もらった枠を続けて使う時間",
  "limits.hold.hint":
    "枠が足りないとき、作業を終えてもこの時間までは枠を保ちます。",
  "limits.hold.detail":
    "0 ならターンが終わるたびに、待っている他の作業と順番を比べ直します。枠を渡したセッションは、順番が来ると保存した所から続けます。保存すると 10 秒以内に、次に終わるターンから適用されます。",
  "limits.hold.refused": "worker に新しいターンを渡しません。",
  "limits.longTurn.title": "長い作業とみなす基準",
  "limits.longTurn.hint":
    "これより長くかかったセッションは短い作業の後に並びます。",
  "limits.longTurn.detail":
    "直近 24 時間で最後に終わったターンの長さを見ます。人が自分で送った次のターンは短い作業とみなします。枠を譲る依頼も、これより長く動いたターンにだけします。保存すると 10 秒以内に適用されます。",
  "limits.longTurn.refused":
    "新しい worker を起動せず、worker に新しいターンを渡しません。",
  "limits.yield.title": "長い作業に枠を譲るよう依頼",
  "limits.yield.hint":
    "短い作業が待っていると、長い作業は一時停止して後で再開します。",
  "limits.yield.detail": "保存すると 10 秒以内に適用されます。",
  "limits.yield.refused": "長く動いたターンに譲るよう依頼しません。",
  "limits.conversationTurns.title": "同時に応答する会話の数",
  "limits.conversationTurns.hint":
    "応答サーバーがメモリに応じて決めます。ここでは変更しません。",
  "limits.conversationTurns.value": "{turns}件",
  "limits.conversationTurns.runtimes":
    "応答サーバー {runtimes} 台が同時に動かす数の合計です。",
  "limits.conversationTurns.unknown":
    "まだわかりません。応答サーバーが仕事を受け取り始めると表示されます。",
  "limits.conversationTurns.reportedAt": "{at} に最後に報告された値です。",
  "limits.workspaceReuse.title": "残っている作業ディスクをそのまま使う",
  "limits.workspaceReuse.hint":
    "ディスクが保存データと同じなら、復元せずに続きを行います。",
  "limits.workspaceReuse.detail":
    "保存すると 10 秒以内に次の worker から適用されます。",
  "limits.workspaceReuse.refused": "作業ディスクは再利用しません。",
  "limits.stopped.title": "停止したセッションの作業領域の保持",
  "limits.stopped.hint": "過ぎると削除し、再開時に復元します。",
  "limits.stopped.detail":
    "0 なら次の整理ですぐに削除します。保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業領域を次の整理で削除します。",
  "limits.stopped.refused":
    "停止・一時停止・待機中のセッションの作業領域を削除しません。終了したセッションの作業領域は削除し続けます。",
  "limits.paused.title": "一時停止したセッションの作業領域の保持",
  "limits.paused.hint": "復元できる保存データがある場合だけ削除します。",
  "limits.paused.detail":
    "一時停止した時点から数えます。0 なら次の整理ですぐに削除します。保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業領域を次の整理で削除します。",
  "limits.paused.refused":
    "停止・一時停止・待機中のセッションの作業領域を削除しません。終了したセッションの作業領域は削除し続けます。",
  "limits.detached.title": "待機中のセッションの作業領域の保持",
  "limits.detached.hint": "枠を空けた時点から数えます。",
  "limits.detached.detail":
    "最後の作業まで保存データに入っているセッションだけを削除し、次のメッセージが来るとその保存データから復元します。0 なら次の整理ですぐに削除します。保存すると 10 秒以内に次の整理から適用されます。",
  "limits.detached.refused":
    "停止・一時停止・待機中のセッションの作業領域を削除しません。終了したセッションの作業領域は削除し続けます。",
  "limits.gcAge.title": "新しい作業領域を消さない時間",
  "limits.gcAge.hint": "作ったばかりの作業領域が消えないようにします。",
  "limits.gcAge.detail":
    "これより新しい作業領域は、持ち主のセッションが終わっていても見えなくても削除しません。0 なら作った時点を見ません。保存すると 10 秒以内に次の整理から適用されます。",
  "limits.gcAge.refused":
    "一覧で見つけた作業領域を削除しません。前の整理が始めた削除は終えます。",
  "limits.enforce.title": "作業領域が容量を超えたら",
  "limits.enforce.hint":
    "記録だけ残す、作業を止める、容量を測らない、から選びます。",
  "limits.enforce.detail":
    "記録のみ: 超えたことをログに残し、作業は続けます。作業を止める: 超えたターンを止めます。測らない: 容量を見ません。保存すると、そのあとにセッションを受ける worker から適用されます。",
  "limits.enforce.option.warn": "記録のみ",
  "limits.enforce.option.fail": "作業を止める",
  "limits.enforce.option.off": "測らない",
  "limits.enforce.refused":
    "worker がセッションを受けないため、セッションが始まりません。",
  "limits.checkpoint.title": "作業の保存データの最大サイズ",
  "limits.checkpoint.hint":
    "途中保存のサイズです。超えるとスレッドに知らせます。",
  "limits.checkpoint.detail":
    "コミットしたものとしていないファイルを合わせて数えます。.gitignore で外したファイルは保存しません。超えるとそのセッションは待機中でも枠を手放しません。大きなファイルを削除するか作業領域の外へ移すと解消します。保存すると、セッションが次に worker を受けるときに適用されます。",
  "limits.checkpoint.refused":
    "セッションを新しく起動したり再開したりしません。",
  "limits.storage.title": "受け取ったメッセージの保存容量",
  "limits.storage.hint":
    "サーバー全体の合計です。超えると新しいメッセージを受け付けません。",
  "limits.storage.detail":
    "保存すると 10 秒以内に次のメッセージから適用されます。すでに保存したメッセージは削除しません。",
  "limits.storage.refused": "新しいセッションとメッセージを受け付けません。",
  "limits.archive.title": "この期間動きのないセッションの記録を移す",
  "limits.archive.hint":
    "データベースからファイル保存先へ移します。運用者が元に戻せます。",
  "limits.archive.detail":
    "移動処理は運用者が決めた予定 (既定は毎週) で動き、処理を止めたインストールではこの値を使いません。保存すると次の実行から適用されます。",
  "limits.archive.zero": "移さない",
  "limits.archive.refused": "移動処理は何も移さず、失敗で終わります。",
  "limits.archiveMode.title": "移動処理の動作",
  "limits.archiveMode.hint": "数えるだけか、実際に移すかを選びます。",
  "limits.archiveMode.detail":
    "数えるだけ: 移すセッション・イベント・バイトの数をログに残し、何も変えません。実際に移す: ファイル保存先へ移し、データベースから削除します。保存すると次の実行から適用されます。",
  "limits.archiveMode.option.true": "数えるだけ",
  "limits.archiveMode.option.false": "実際に移す",
  "limits.archiveMode.refused": "移動処理は何も移さず、失敗で終わります。",
  "limits.auditExport.title": "監査記録のコピーをファイル保存先に置く",
  "limits.auditExport.hint":
    "このサーバーのすべてのワークスペースの監査記録をコピーします。オンにする前の記録も対象です。秘密の値は隠します。",
  "limits.auditExport.detail":
    "保存すると1分以内に適用されます。オフにすると新しいコピーは作らず、作成済みのコピーは残ります。オフの間の記録は、再びオンにするとコピーされます。",
  "limits.auditExport.refused": "監査記録のコピーを作りません。",
  "limits.cleanup.title": "使っていないセッションの削除",
  "limits.cleanup.hint": "削除の7日前に知らせ、削除後7日間は復元できます。",
  "limits.cleanup.detail":
    "この期間使われていないセッションを削除します。7日前に Slack スレッドと整理の一覧でお知らせします。削除したセッションは7日間ワークスペースの管理者が復元でき、その後は保存データを完全に削除します。会話の記録も削除されます。作業領域のファイルも削除されます。監査記録は残ります。コストの記録と PR の一覧は残ります。保存すると次の整理から適用されます。",
  "limits.cleanup.zero": "整理しない",
  "limits.cleanup.refused":
    "整理はどのセッションもお知らせせず、削除もしません。",
  "limits.closeLinks.title": "終了したセッションの Slack スレッドの接続を切る",
  "limits.closeLinks.hint":
    "そのスレッドで再び呼ぶと新しいセッションになります。オフにすると、新しいスレッドで呼ぶよう案内します。人が終了したセッションの接続は、この設定に関係なく切れます。",
  "limits.closeLinks.detail": "保存すると 10 秒以内に適用されます。",
  "limits.closeLinks.refused": "スレッドの接続を切りません。",
  "limits.packageAge.title": "新しいパッケージ版を待つ期間",
  "limits.packageAge.hint":
    "npm、PyPI、RubyGems、Go の新しい版は、この期間が過ぎてからダウンロードできます。",
  "limits.packageAge.detail":
    "期間に満たない版は一覧から外れ、取得を拒否されます。crates.io、Maven、GitHub など、ほかの場所からの取得には適用されません。0 なら待ちません。保存すると 10 秒以内に適用されます。",
  "limits.packageAge.refused":
    "公開レジストリのパッケージ取得を拒否します。リポジトリの取得は続けます。",
  "limits.checkpointDryRun.title": "保存データの整理: 削除せず数えるだけ",
  "limits.checkpointDryRun.hint":
    "オフでは各セッションに現在の分と直前の3つを残します。",
  "limits.checkpointDryRun.detail": "保存すると次の整理から適用されます。",
  "limits.checkpointDryRun.refused":
    "保存データの整理は何も消さずに失敗として終わります。",
  "limits.reconcilerDryRun.title": "状態の修復: 直さず記録だけする",
  "limits.reconcilerDryRun.hint":
    "オンの間は、中断したセッションの復旧と精算がたまります。",
  "limits.reconcilerDryRun.detail":
    "保存すると 10 秒以内に次の回から適用されます。",
  "limits.reconcilerDryRun.refused": "状態の修復は毎回その回を飛ばします。",
  "limits.inputHold.title": "Web の投稿が Slack に届くのを待つ時間",
  "limits.inputHold.hint": "過ぎると、その後に続く Slack の投稿は送りません。",
  "limits.inputHold.detail":
    "この時間内に Slack に載らなかった投稿は未確認のまま残します。保存すると次の Slack の処理から適用されます。",
  "limits.inputHold.refused":
    "待っている Slack 投稿を閉じずにそのまま残します。他の Slack 投稿は送り続けます。",
  "limits.replyWait.title": "作業中の返信の行き先を決める時間",
  "limits.replyWait.hint":
    "時間内に決まらなければ、作業しているセッションに送ります。",
  "limits.replyWait.detail":
    "待つ間、そのスレッドの後の投稿も待ちます。0 なら待ちません。保存すると次の Slack の処理から適用されます。",
  "limits.replyWait.refused":
    "作業しているスレッドへの返信を後回しにし、設定を読めるようになってから処理します。他の Slack の投稿は処理を続けます。",
  "limits.channelKind.title": "チャンネルの公開・非公開を再確認する時刻",
  "limits.channelKind.hint":
    "見落とした変更があればセッションをチャンネルに合わせます。",
  "limits.channelKind.detail":
    "UTC の時刻で入力します。変更は次の確認から反映されます。",
  "limits.channelKind.refused": "チャンネルを再確認しません。",
  "limits.channelKind.invalid":
    "00:00 から 23:59 までを HH:MM で入力してください。",
  "limits.channelKindHours.title": "再確認の間隔",
  "limits.channelKindHours.hint": "上の時刻からこの間隔で確認します。",
  "limits.channelKindHours.detail": "変更は次の確認から反映されます。",
  "limits.channelKindHours.refused": "チャンネルを再確認しません。",
  "limits.redirects.title": "パッケージファイルの追加の取得先",
  "limits.redirects.hint":
    "転送されるファイルと LFS ファイルは、ここに書いた所からだけ取得します。",
  "limits.redirects.detail":
    "1 行に host:port を 1 つずつ書きます。書いていないアドレスとプライベートアドレスには接続せず、ログイン情報も送りません。保存すると数秒以内に適用されます。",
  "limits.redirects.refused":
    "転送されるパッケージファイルと LFS ファイルをどこからも取得しません。",
  "limits.redirects.invalid":
    "1 行に 1 つずつ host:port(例: cdn.example.com:443)を {max} 個まで書いてください。",
  "limits.replayBytes.title": "再接続時に一度に送る量",
  "limits.replayBytes.hint": "過去の内容をこのサイズに分けて送ります。",
  "limits.replayBytes.detail":
    "小さくするとサーバーのメモリの使用が減り、つなぎ直した画面が追いつくまでに時間がかかります。保存すると 10 秒以内に、その後につながる画面から適用されます。",
  "limits.replayBytes.refused":
    "新しくつながる画面に過去の内容を送らず、少し後につなぎ直すよう答えます。",
  "limits.contentMode.title": "トレースに含めるもの",
  "limits.contentMode.hint":
    "内容まで送るか、名前や時刻などの情報だけを送ります。",
  "limits.contentMode.detail":
    "内容も含む: プロンプト・回答・ツールの入出力が収集先に送られます。情報だけ: 内容は載せず、トレースの残りはそのまま送ります。保存すると 10 秒以内に適用されます。",
  "limits.contentMode.option.full": "内容も含む",
  "limits.contentMode.option.metadata": "情報だけ",
  "limits.contentMode.refused":
    "トレースに内容を載せません。トレースは送り続けます。",
  "limits.contentBytes.title": "内容1件の最大サイズ",
  "limits.contentBytes.hint": "長い内容はここまでだけ含めます。",
  "limits.contentBytes.detail":
    "情報だけを送るときは使いません。保存すると 10 秒以内に、その後にセッションを受ける worker から適用されます。",
  "limits.contentBytes.refused":
    "トレースに内容を載せません。トレースは送り続けます。",
  "limits.ingestRequestBytes.title": "1回の送信の最大サイズ",
  "limits.ingestRequestBytes.hint": "これより大きい記録は受け付けません。",
  "limits.ingestRequestBytes.detail":
    "大きい要求には 413 で答えます。保存すると 10 秒以内に適用されます。",
  "limits.ingestRequestBytes.refused":
    "トレースを受け付けず、少し後に送り直すよう答えます。",
  "limits.ingestMinuteBytes.title": "1分間の最大受信量",
  "limits.ingestMinuteBytes.hint": "worker ごとに数えます。",
  "limits.ingestMinuteBytes.detail":
    "超えると、その 1 分が終わるまで 429 と送り直す時刻 (Retry-After) を答えます。保存すると 10 秒以内に適用されます。",
  "limits.ingestMinuteBytes.refused":
    "トレースを受け付けず、少し後に送り直すよう答えます。",
  "limits.traceBytes.title": "トレース1件の最大サイズ",
  "limits.traceBytes.hint": "超えた後の部分は内容を除いて受け取ります。",
  "limits.traceBytes.detail":
    "収集先が受け付けるトレース 1 件のサイズを、これより大きくしてください。保存すると 10 秒以内に適用されます。",
  "limits.traceBytes.refused":
    "トレースを受け付けず、少し後に送り直すよう答えます。",
};

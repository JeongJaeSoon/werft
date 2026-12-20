/**
 * Settings > Workspace > Execution settings: the installation admin's limits,
 * once environment variables of the control host.
 */
export const executionLimitsKo = {
  "limits.nav": "실행 설정",
  "limits.title": "실행 설정",
  "limits.description":
    "이 설치의 모든 워크스페이스에 적용되는 실행 설정입니다. 전에는 서버 환경 변수로 정하던 값입니다.",
  "limits.defaultApplies": "저장한 값이 없어 기본값({value})을 씁니다.",
  "limits.defaultIs": "기본값은 {value}입니다.",
  "limits.blocked":
    "쓸 수 있는 값이 없습니다. 업그레이드 때 환경 변수 {env}의 값이 범위를 벗어나 옮겨 오지 못했거나, 저장된 값이 이 버전의 범위를 벗어났습니다. 값을 저장할 때까지 {refused} 환경 변수가 남아 있으면 저장한 뒤 지우세요.",
  "limits.blockedSaved":
    "쓸 수 있는 값이 없습니다. 저장된 값이 이 버전의 범위를 벗어났습니다. 값을 저장할 때까지 {refused}",
  "limits.useDefault": "기본값으로",
  "limits.save": "저장",
  "limits.now.title": "지금 쓰는 값",
  "limits.now.description":
    "설치 전체에서 지금 실행 중인 세션과 슬롯을 기다리는 세션입니다. 아래 한도를 정할 때 참고하세요.",
  "limits.section.title": "한도",
  "limits.section.description":
    "바꾼 값만 한 번에 저장합니다. 하나라도 거절되면 아무 값도 바뀌지 않습니다.",
  "limits.pending": "저장하지 않은 한도 {count}개",
  "limits.clean": "저장하지 않은 변경이 없습니다.",
  "limits.savedMany": "한도 {count}개를 저장했습니다.",
  "limits.notSaved":
    "저장하지 못했습니다. 표시한 칸을 고친 뒤 다시 저장하세요. 다른 칸의 값도 아직 저장되지 않았습니다.",
  "limits.wait.title": "사람 응답",
  "limits.wait.hint":
    "세션이 권한을 묻거나 질문을 하면 사람이 답할 때까지 기다립니다.",
  "limits.wait.detail":
    "이 시간 안에 답이 없으면 요청을 닫습니다. 턴 시간은 이 기다림을 끝내지 않습니다.",
  "limits.wait.label": "응답 대기 시간 (초)",
  "limits.wait.unit": "초",
  "limits.wait.value": "{value}초",
  "limits.wait.refused": "세션의 권한 요청과 질문을 받지 않습니다.",
  "limits.wait.applies":
    "저장하면 바로 다음 요청부터 적용됩니다. 이미 기다리는 요청은 처음 받은 시간을 그대로 씁니다.",
  "limits.wait.invalid": "1부터 {max}까지의 정수(초)를 적으세요.",
  "limits.wait.saved": "응답 대기 시간을 저장했습니다.",
  "limits.turn.title": "턴 시간",
  "limits.turn.hint":
    "턴 하나가 이만큼 돌면 멈췄다가 새 턴으로 이어 갑니다. 사람의 답을 기다리는 턴은 이 시간으로 끝나지 않습니다.",
  "limits.turn.detail":
    "넘으면 하던 도구 호출을 마친 뒤 다음 도구 호출 앞에서 멈추고, 같은 작업자가 새 턴으로 이어 갑니다. 실패로 끝내지 않습니다.",
  "limits.turn.label": "턴 시간 상한 (초)",
  "limits.turn.unit": "초",
  "limits.turn.value": "{value}초",
  "limits.turn.refused":
    "새 작업자를 띄우지 않습니다. 이미 값을 받은 작업자는 그 값으로 계속 돕니다.",
  "limits.turn.applies":
    "저장하면 그 뒤에 띄우는 작업자부터 적용됩니다. 쉬고 있는 작업자는 바로 내리고, 턴을 돌고 있는 작업자는 그 턴을 받을 때의 값으로 마친 뒤 내립니다. 세션은 다음에 작업자를 받을 때 새 값을 씁니다.",
  "limits.turn.invalid": "1부터 {max}까지의 정수(초)를 적으세요.",
  "limits.turn.saved": "턴 시간 상한을 저장했습니다.",
  "limits.stall.title": "멈춘 턴",
  "limits.stall.hint":
    "턴 하나가 모델 요청도 도구 출력도 없이 지날 수 있는 시간입니다. 사람의 답을 기다리는 동안은 세지 않습니다. 출력 없는 도구도 이 시간을 넘으면 끝납니다. 긴 빌드나 MCP 도구를 쓰면 더 길게 잡으세요.",
  "limits.stall.detail":
    "넘으면 그 턴만 실패로 끝내고, 세션은 다음 입력을 받습니다.",
  "limits.stall.label": "멈춘 턴 기준 (초)",
  "limits.stall.unit": "초",
  "limits.stall.value": "{value}초",
  "limits.stall.refused": "작업자에게 새 턴을 넘기지 않습니다.",
  "limits.stall.applies":
    "저장하면 다음 턴부터 적용됩니다. 이미 도는 턴은 받을 때의 값을 씁니다. 작업자를 다시 띄우지 않습니다.",
  "limits.stall.invalid": "60부터 {max}까지의 정수(초)를 적으세요.",
  "limits.stall.saved": "멈춘 턴 기준을 저장했습니다.",
  "limits.retries.title": "모델 요청 재시도",
  "limits.retries.hint":
    "모델 공급자 요청이 실패했을 때 턴을 실패로 끝내기 전에 다시 보내는 횟수입니다.",
  "limits.retries.detail": "0이면 다시 보내지 않습니다.",
  "limits.retries.label": "재시도 횟수",
  "limits.retries.unit": "회",
  "limits.retries.value": "{value}회",
  "limits.retries.refused":
    "새 작업자를 띄우지 않습니다. 이미 값을 받은 작업자는 그 값으로 계속 돕니다.",
  "limits.retries.applies":
    "저장하면 그 뒤에 띄우는 작업자부터 적용됩니다. 쉬고 있는 작업자는 바로 내리고, 턴을 돌고 있는 작업자는 그 턴을 받을 때의 값으로 마친 뒤 내립니다. 세션은 다음에 작업자를 받을 때 새 값을 씁니다.",
  "limits.retries.invalid": "0부터 {max}까지의 정수를 적으세요.",
  "limits.retries.saved": "재시도 횟수를 저장했습니다.",
  "limits.idle.title": "쉬는 작업자",
  "limits.idle.hint":
    "입력이 없는 작업자가 끝나기 전에 기다리는 시간입니다. 그동안 작업자는 실행 자리를 쥐고 있습니다.",
  "limits.idle.detail":
    "지나면 작업자가 끝나고 자리를 돌려줍니다. 세션은 다음 입력이 오면 새 작업자로 저장한 곳에서 이어 갑니다. 턴이 열린 작업자는 내리지 않습니다.",
  "limits.idle.label": "쉬는 작업자 대기 시간 (초)",
  "limits.idle.unit": "초",
  "limits.idle.value": "{value}초",
  "limits.idle.refused":
    "새 작업자를 띄우지 않습니다. 떠 있는 작업자는 뜰 때 받은 값으로 계속 돕니다.",
  "limits.idle.applies":
    "저장하면 다음에 뜨는 작업자부터 적용됩니다. 떠 있는 작업자는 뜰 때 받은 값을 쓰고, 그 때문에 내리지 않습니다.",
  "limits.idle.invalid": "60부터 {max}까지의 정수(초)를 적으세요.",
  "limits.idle.saved": "쉬는 작업자 대기 시간을 저장했습니다.",
  "limits.cost.title": "세션 비용",
  "limits.cost.hint": "세션 하나가 쓸 수 있는 모델 비용입니다.",
  "limits.cost.detail":
    "닿으면 그 세션에 더 맡기지 않고, 대기 중인 메시지와 다시 시작도 돌지 않습니다.",
  "limits.cost.label": "세션 비용 한도 (USD)",
  "limits.cost.unit": "USD",
  "limits.cost.value": "{value} USD",
  "limits.cost.refused":
    "새 세션과 메시지를 받지 않고, 세션을 띄우지 않으며, 실행 중인 세션의 다음 모델 호출을 막습니다.",
  "limits.cost.applies":
    "저장하면 10초 안에 적용됩니다. 내린 한도는 실행 중인 세션의 다음 모델 호출부터 막고, 올린 한도는 그 세션이 다음에 작업자를 받을 때 닿습니다.",
  "limits.cost.invalid": "0보다 크고 {max} 이하인 금액(USD)을 적으세요.",
  "limits.cost.saved": "세션 비용 한도를 저장했습니다.",
  "limits.tokens.title": "세션 토큰",
  "limits.tokens.hint": "세션 하나가 쓰는 동안 쓸 수 있는 모델 토큰 수입니다.",
  "limits.tokens.detail": "0이면 토큰 한도 없이 비용 한도만 봅니다.",
  "limits.tokens.label": "세션 토큰 한도",
  "limits.tokens.unit": "토큰",
  "limits.tokens.value": "{value} 토큰",
  "limits.tokens.none": "한도 없음(0)",
  "limits.tokens.refused":
    "새 세션과 메시지를 받지 않고, 세션을 띄우지 않으며, 실행 중인 세션의 다음 모델 호출을 막습니다.",
  "limits.tokens.applies":
    "저장하면 10초 안에 적용됩니다. 내린 한도는 실행 중인 세션의 다음 모델 호출부터 막고, 올린 한도는 그 세션이 다음에 작업자를 받을 때 닿습니다.",
  "limits.tokens.invalid":
    "0부터 {max}까지의 정수를 적으세요. 0이면 토큰 한도가 없습니다.",
  "limits.tokens.saved": "세션 토큰 한도를 저장했습니다.",
  "limits.share.title": "먼저 내주는 기준",
  "limits.share.hint":
    "사람 한 명이나 에이전트 하나가 실행 자리를 이 기준보다 많이 쓰면, 자리가 모자랄 때 그 주인이 먼저 내줍니다. 누구의 일도 거절하지 않습니다. 기준은 아무리 작아도 한 자리입니다.",
  "limits.share.detail":
    "기준보다 많이 쓰는 주인은 기준보다 적게 쓰는 다른 사람이나 에이전트가 기다리면, 자리 지키는 시간을 기다리지 않고 턴이 끝날 때 바로 자리를 내줍니다.",
  "limits.share.label": "한 주인의 먼저 내주는 기준 (%)",
  "limits.share.unit": "%",
  "limits.share.value": "{value}%",
  "limits.share.refused":
    "새 작업자를 띄우지 않고, 작업자에게 새 턴을 넘기지 않습니다.",
  "limits.share.applies":
    "저장하면 10초 안에 다음 실행 차례부터 적용됩니다. 도는 턴은 끊지 않습니다.",
  "limits.share.invalid": "1부터 {max}까지의 정수(%)를 적으세요.",
  "limits.share.saved": "먼저 내주는 기준을 저장했습니다.",
  "limits.hold.title": "자리 지키는 시간",
  "limits.hold.hint":
    "실행 자리가 모두 찼을 때, 자리를 받은 세션이 턴이 끝나도 그 자리를 지키는 가장 긴 시간입니다. 0이면 턴이 끝날 때마다 기다리는 다른 일과 차례를 다시 겨룹니다.",
  "limits.hold.detail":
    "이 시간이 지난 뒤 턴이 끝났을 때 차례가 앞서는 일이 기다리면, 작업자를 내리고 자리를 넘깁니다. 넘긴 세션의 다음 턴은 차례를 기다렸다가 저장한 곳에서 이어 갑니다. 도는 턴은 끊지 않습니다.",
  "limits.hold.label": "자리 지키는 시간 (초)",
  "limits.hold.unit": "초",
  "limits.hold.value": "{value}초",
  "limits.hold.refused": "작업자에게 새 턴을 넘기지 않습니다.",
  "limits.hold.applies":
    "저장하면 10초 안에 다음에 끝나는 턴부터 적용됩니다. 작업자를 다시 띄우지 않습니다.",
  "limits.hold.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.hold.saved": "자리 지키는 시간을 저장했습니다.",
  "limits.longTurn.title": "긴 턴 시간",
  "limits.longTurn.hint":
    "최근 24시간 안에 마지막으로 끝난 턴이 이만큼 돌았으면 그 세션을 긴 일로 봅니다. 턴이 끝날 때도, 줄에서 기다릴 때도 같습니다. 턴 양보는 이보다 오래 돈 턴에만 요청합니다.",
  "limits.longTurn.detail":
    "긴 일로 보아도 그 턴은 끊지 않습니다. 긴 일은 기다리는 짧은 일이 있을 때만 그 뒤에 섭니다. 사람이 직접 보낸 다음 턴은 짧은 일입니다.",
  "limits.longTurn.label": "긴 턴 시간 (초)",
  "limits.longTurn.unit": "초",
  "limits.longTurn.value": "{value}초",
  "limits.longTurn.refused":
    "새 작업자를 띄우지 않고, 작업자에게 새 턴을 넘기지 않습니다.",
  "limits.longTurn.applies":
    "저장하면 10초 안에 다음 실행 차례부터 적용됩니다. 도는 턴은 끊지 않습니다.",
  "limits.longTurn.invalid": "1부터 {max}까지의 정수(초)를 적으세요.",
  "limits.longTurn.saved": "긴 턴 시간을 저장했습니다.",
  "limits.yield.title": "턴 양보",
  "limits.yield.hint":
    "실행 자리가 모두 찼고 다른 주인의 짧은 일이 10초 넘게 기다리면, 긴 턴 시간보다 오래 돈 턴이 그 세션에 자리를 내주게 합니다. 자리가 남으면 어느 턴에도 요청하지 않습니다.",
  "limits.yield.detail":
    "요청받은 턴은 도중에 끊기지 않습니다. 보내던 모델 요청을 마치고 다음 도구를 부르기 전에 멈춘 뒤, 자리가 나면 사람 없이 새 턴으로 저장한 곳에서 이어 갑니다. 이어 가는 턴은 새 턴이라 턴 시간 상한을 처음부터 다시 셉니다. 도구를 부르지 않는 턴, 백그라운드 작업이 있는 턴, 체크포인트를 남길 수 없는 턴은 멈추지 않습니다.",
  "limits.yield.label": "오래 돈 턴에 양보 요청",
  "limits.switch.on": "켜짐",
  "limits.switch.off": "꺼짐",
  "limits.yield.refused": "오래 돈 턴에 양보를 요청하지 않습니다.",
  "limits.yield.applies":
    "저장하면 10초 안에 적용됩니다. 작업자를 다시 띄우지 않습니다.",
  "limits.yield.saved": "턴 양보 설정을 저장했습니다.",
  "limits.conversationTurns.title": "대화 턴",
  "limits.conversationTurns.hint":
    "대화 런타임이 한꺼번에 돌리는 대화 턴 수입니다. 런타임이 제 메모리에 맞춰 정하고, 여기서는 바꾸지 않습니다. 판단은 이 수를 쓰지 않습니다.",
  "limits.conversationTurns.value":
    "대화 런타임은 메모리에 맞춰 대화 턴을 {turns}개 함께 돌립니다. 턴을 더 돌리려면 런타임의 메모리를 늘리세요.",
  "limits.conversationTurns.unknown":
    "대화 런타임이 대화 턴을 몇 개 함께 돌리는지 아직 모릅니다. 런타임이 턴을 받아 가기 시작하면 보입니다.",
  "limits.conversationTurns.reportedAt":
    "런타임이 {at}에 턴을 받으러 오며 마지막으로 알린 값입니다.",
  "limits.storage.title": "입력 보관",
  "limits.storage.hint": "이 설치 전체에 보관하는 입력 메시지의 합입니다.",
  "limits.storage.detail": "넘으면 새 메시지를 받지 않습니다.",
  "limits.storage.label": "입력 보관 한도 (바이트)",
  "limits.storage.unit": "바이트",
  "limits.storage.value": "{value}바이트",
  "limits.storage.refused": "새 세션과 메시지를 받지 않습니다.",
  "limits.storage.applies":
    "저장하면 10초 안에 다음 메시지부터 적용됩니다. 이미 보관한 입력은 지우지 않습니다.",
  "limits.storage.invalid": "1부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.storage.saved": "입력 보관 한도를 저장했습니다.",
  "limits.checkpoint.title": "체크포인트 저장본",
  "limits.checkpoint.hint":
    "체크포인트 하나가 세션의 작업 공간에서 저장하는 양의 상한입니다. git 번들과 커밋하지 않은 파일을 합해 세고, 같은 내용은 한 번만 셉니다. .gitignore로 무시한 파일은 저장하지 않습니다.",
  "limits.checkpoint.detail":
    "넘으면 그 세션은 쉬고 있어도 실행 자리를 놓지 않고, 스레드에 한 번 알립니다. 큰 파일을 지우거나 작업 공간 밖으로 옮기면 풀립니다.",
  "limits.checkpoint.label": "체크포인트 저장본 상한 (바이트)",
  "limits.checkpoint.unit": "바이트",
  "limits.checkpoint.value": "{value}바이트",
  "limits.checkpoint.refused": "세션을 새로 띄우거나 다시 붙이지 않습니다.",
  "limits.checkpoint.applies":
    "저장하면 10초 안에 적용되고, 세션이 다음에 작업자를 받을 때 닿습니다. 이미 남긴 체크포인트는 그대로 복원합니다.",
  "limits.checkpoint.invalid":
    "268435456(256MiB)부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.checkpoint.saved": "체크포인트 저장본 상한을 저장했습니다.",
  "limits.stopped.title": "멈춘 세션의 작업 공간",
  "limits.stopped.hint":
    "멈춘 세션의 작업 공간(Docker 볼륨, Kubernetes PVC)을 남겨 두는 시간입니다.",
  "limits.stopped.detail":
    "지나면 작업 공간을 회수하고, 그 뒤 다시 시작하면 체크포인트에서 복원합니다. 0이면 다음 정리 때 바로 회수합니다.",
  "limits.stopped.label": "멈춘 뒤 남겨 두는 시간 (초)",
  "limits.stopped.unit": "초",
  "limits.stopped.value": "{value}초",
  "limits.stopped.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 회수하지 않습니다. 끝난 세션의 작업 공간은 계속 회수합니다.",
  "limits.stopped.applies":
    "저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 회수합니다.",
  "limits.stopped.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.stopped.saved": "멈춘 세션의 작업 공간 보존 시간을 저장했습니다.",
  "limits.paused.title": "일시 정지한 세션의 작업 공간",
  "limits.paused.hint":
    "일시 정지한 세션의 작업 공간을 일시 정지한 때부터 남겨 두는 시간입니다.",
  "limits.paused.detail":
    "복원할 체크포인트가 있는 세션만 지나면 회수하고, 다시 시작하면 그 체크포인트에서 복원합니다. 0이면 다음 정리 때 바로 회수합니다.",
  "limits.paused.label": "일시 정지한 뒤 남겨 두는 시간 (초)",
  "limits.paused.unit": "초",
  "limits.paused.value": "{value}초",
  "limits.paused.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 회수하지 않습니다. 끝난 세션의 작업 공간은 계속 회수합니다.",
  "limits.paused.applies":
    "저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 회수합니다.",
  "limits.paused.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.paused.saved":
    "일시 정지한 세션의 작업 공간 보존 시간을 저장했습니다.",
  "limits.detached.title": "쉬는 세션의 작업 공간",
  "limits.detached.hint":
    "작업자가 떠나 쉬고 있는 열린 세션의 작업 공간을, 작업자가 떠난 때부터 남겨 두는 시간입니다.",
  "limits.detached.detail":
    "마지막으로 돈 턴까지 체크포인트가 덮은 세션만 지나면 회수하고, 다음 입력은 그 체크포인트에서 새 작업 공간으로 되살립니다. 0이면 다음 정리 때 바로 회수합니다.",
  "limits.detached.label": "작업자가 떠난 뒤 남겨 두는 시간 (초)",
  "limits.detached.unit": "초",
  "limits.detached.value": "{value}초",
  "limits.detached.refused":
    "멈춘·일시 정지한·쉬는 세션의 작업 공간을 회수하지 않습니다. 끝난 세션의 작업 공간은 계속 회수합니다.",
  "limits.detached.applies":
    "저장하면 10초 안에 다음 정리부터 적용됩니다. 줄이면 이미 그 시간을 넘긴 작업 공간을 다음 정리 때 회수합니다.",
  "limits.detached.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.detached.saved": "쉬는 세션의 작업 공간 보존 시간을 저장했습니다.",
  "limits.gcAge.title": "새 작업 공간 보호",
  "limits.gcAge.hint":
    "작업 공간이 만들어진 뒤 회수 대상이 되기까지 기다리는 시간입니다.",
  "limits.gcAge.detail":
    "이보다 어린 작업 공간은 주인 세션이 끝났거나 보이지 않아도 회수하지 않습니다. 막 띄운 세션의 작업 공간을 그 세션이 기록되기 전에 지우지 않게 합니다. 0이면 나이를 보지 않습니다.",
  "limits.gcAge.label": "회수 전 최소 나이 (초)",
  "limits.gcAge.unit": "초",
  "limits.gcAge.value": "{value}초",
  "limits.gcAge.refused":
    "목록에서 찾은 작업 공간을 회수하지 않습니다. 앞선 정리가 시작한 회수는 마칩니다.",
  "limits.gcAge.applies": "저장하면 10초 안에 다음 정리부터 적용됩니다.",
  "limits.gcAge.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.gcAge.saved": "새 작업 공간 보호 시간을 저장했습니다.",
  "limits.checkpointDryRun.title": "체크포인트 정리 시험 실행",
  "limits.checkpointDryRun.hint":
    "켜면 매주 도는 체크포인트 정리가 지울 것을 세기만 하고 아무것도 지우지 않습니다.",
  "limits.checkpointDryRun.detail":
    "꺼져 있으면 세션마다 지금 쓰는 체크포인트와 그 앞의 셋만 남기고 더 오래된 체크포인트를 지웁니다. 명령줄에서 --dry-run을 붙여 돌린 정리는 이 설정이 꺼져 있어도 세기만 합니다.",
  "limits.checkpointDryRun.label": "체크포인트 정리를 세기만 함",
  "limits.checkpointDryRun.refused":
    "체크포인트 정리가 아무것도 지우지 않고 실패로 끝납니다.",
  "limits.checkpointDryRun.applies": "저장하면 다음 정리부터 적용됩니다.",
  "limits.checkpointDryRun.saved":
    "체크포인트 정리 시험 실행 설정을 저장했습니다.",
  "limits.reconcilerDryRun.title": "상태 맞추기 시험 실행",
  "limits.reconcilerDryRun.hint":
    "켜면 상태를 맞추는 주기 작업이 고칠 것을 기록에 남기기만 하고 아무것도 바꾸지 않습니다.",
  "limits.reconcilerDryRun.detail":
    "꺼져 있으면 끊긴 작업자의 세션 되돌리기, 지난 요청과 기록 만료, 예산 정산을 그대로 합니다. 켜 두는 동안에는 이 일들이 쌓입니다. 명령줄에서 --dry-run을 붙여 한 번 돌린 정리는 이 설정이 꺼져 있어도 바꾸지 않습니다.",
  "limits.reconcilerDryRun.label": "상태 맞추기를 기록만 함",
  "limits.reconcilerDryRun.refused":
    "상태 맞추기가 주기마다 그 회차를 건너뜁니다.",
  "limits.reconcilerDryRun.applies":
    "저장하면 10초 안에 다음 주기부터 적용됩니다.",
  "limits.reconcilerDryRun.saved": "상태 맞추기 시험 실행 설정을 저장했습니다.",
  "limits.closeLinks.title": "끝난 세션의 Slack 스레드 연결",
  "limits.closeLinks.hint":
    "켜면 닫힌 세션의 Slack 스레드 연결을 마지막 보고를 보낸 뒤 닫습니다.",
  "limits.closeLinks.detail":
    "연결이 닫힌 스레드에서 다음에 부르면 새 세션이 됩니다. 끄면 닫힌 세션의 스레드가 연결을 그대로 붙듭니다.",
  "limits.closeLinks.label": "끝난 세션의 스레드 연결 닫기",
  "limits.closeLinks.refused": "스레드 연결을 닫지 않습니다.",
  "limits.closeLinks.applies": "저장하면 10초 안에 적용됩니다.",
  "limits.closeLinks.saved": "Slack 스레드 연결 설정을 저장했습니다.",
  "limits.replayBytes.title": "이벤트 다시 보내기 묶음",
  "limits.replayBytes.hint":
    "다시 붙은 이벤트 스트림에 지난 이벤트를 한 번에 보내는 크기입니다.",
  "limits.replayBytes.detail":
    "보낼 이벤트가 많으면 이 크기씩 나눠 보냅니다. 이벤트 하나가 이보다 크면 그 하나는 그대로 보냅니다. 작게 두면 서버 메모리를 덜 쓰고, 다시 붙은 화면이 따라잡는 데 더 걸립니다.",
  "limits.replayBytes.label": "묶음 하나의 크기 (바이트)",
  "limits.replayBytes.unit": "바이트",
  "limits.replayBytes.value": "{value}바이트",
  "limits.replayBytes.refused":
    "새로 여는 이벤트 스트림을 받지 않고, 잠시 뒤 다시 열라고 답합니다.",
  "limits.replayBytes.applies":
    "저장하면 10초 안에, 그 뒤에 여는 스트림부터 적용됩니다.",
  "limits.replayBytes.invalid": "1부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.replayBytes.saved": "이벤트 다시 보내기 묶음 크기를 저장했습니다.",
  "limits.contentMode.title": "트레이스 내용",
  "limits.contentMode.hint":
    "프롬프트·답변·도구 입출력을 트레이스에 싣는지 정합니다.",
  "limits.contentMode.label": "트레이스에 싣는 것",
  "limits.contentMode.full": "내용까지",
  "limits.contentMode.metadata": "메타데이터만",
  "limits.contentMode.options":
    "내용까지: 프롬프트·답변·도구 입출력이 수집기로 갑니다. 메타데이터만: 내용은 싣지 않고 나머지 트레이스는 그대로 보냅니다.",
  "limits.contentMode.refused":
    "트레이스에 내용을 싣지 않습니다. 트레이스는 계속 보냅니다.",
  "limits.contentMode.applies":
    "저장하면 10초 안에, 그 뒤에 받는 트레이스와 작업자가 다음에 받는 세션·입력부터 적용됩니다.",
  "limits.contentMode.saved": "트레이스 내용 설정을 저장했습니다.",
  "limits.contentBytes.title": "트레이스 내용 하나의 크기",
  "limits.contentBytes.hint":
    "트레이스에 싣는 프롬프트·답변·도구 입출력 하나를 받는 크기입니다.",
  "limits.contentBytes.detail":
    "이보다 긴 내용은 이 크기까지만 싣습니다. 메타데이터만 보낼 때는 쓰지 않습니다.",
  "limits.contentBytes.label": "내용 하나의 크기 (바이트)",
  "limits.contentBytes.unit": "바이트",
  "limits.contentBytes.value": "{value}바이트",
  "limits.contentBytes.refused":
    "트레이스에 내용을 싣지 않습니다. 트레이스는 계속 보냅니다.",
  "limits.contentBytes.applies":
    "저장하면 10초 안에, 그 뒤에 세션을 받는 작업자부터 적용됩니다. 이미 돌고 있는 작업자는 받을 때의 값을 씁니다.",
  "limits.contentBytes.invalid": "1부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.contentBytes.saved": "트레이스 내용 하나의 크기를 저장했습니다.",
  "limits.ingestRequestBytes.title": "트레이스 요청 하나의 크기",
  "limits.ingestRequestBytes.hint":
    "작업자가 보내는 트레이스 요청 하나를 받는 크기입니다.",
  "limits.ingestRequestBytes.detail":
    "이보다 큰 요청은 받지 않고 413으로 답합니다.",
  "limits.ingestRequestBytes.label": "요청 하나의 크기 (바이트)",
  "limits.ingestRequestBytes.unit": "바이트",
  "limits.ingestRequestBytes.value": "{value}바이트",
  "limits.ingestRequestBytes.refused":
    "트레이스를 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
  "limits.ingestRequestBytes.applies":
    "저장하면 10초 안에, 그 뒤에 오는 요청부터 적용됩니다.",
  "limits.ingestRequestBytes.invalid":
    "1부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.ingestRequestBytes.saved":
    "트레이스 요청 하나의 크기를 저장했습니다.",
  "limits.ingestMinuteBytes.title": "작업자 하나의 1분 트레이스",
  "limits.ingestMinuteBytes.hint":
    "작업자 하나가 1분 동안 보내는 트레이스를 받는 크기입니다.",
  "limits.ingestMinuteBytes.detail":
    "넘으면 그 1분이 끝날 때까지 429와 다시 보낼 때(Retry-After)를 답합니다.",
  "limits.ingestMinuteBytes.label": "1분에 받는 크기 (바이트)",
  "limits.ingestMinuteBytes.unit": "바이트",
  "limits.ingestMinuteBytes.value": "{value}바이트",
  "limits.ingestMinuteBytes.refused":
    "트레이스를 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
  "limits.ingestMinuteBytes.applies":
    "저장하면 10초 안에, 그 뒤에 오는 요청부터 적용됩니다.",
  "limits.ingestMinuteBytes.invalid":
    "1부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.ingestMinuteBytes.saved":
    "작업자 하나의 1분 트레이스 크기를 저장했습니다.",
  "limits.traceBytes.title": "트레이스 하나의 크기",
  "limits.traceBytes.hint": "트레이스 하나에 모이는 span을 받는 크기입니다.",
  "limits.traceBytes.detail":
    "넘은 뒤에 오는 그 트레이스의 span은 내용을 빼고 받습니다. 수집기가 받는 트레이스 하나의 크기를 이보다 크게 두세요.",
  "limits.traceBytes.label": "트레이스 하나의 크기 (바이트)",
  "limits.traceBytes.unit": "바이트",
  "limits.traceBytes.value": "{value}바이트",
  "limits.traceBytes.refused":
    "트레이스를 받지 않고, 잠시 뒤 다시 보내라고 답합니다.",
  "limits.traceBytes.applies":
    "저장하면 10초 안에, 그 뒤에 오는 요청부터 적용됩니다.",
  "limits.traceBytes.invalid": "1부터 {max}까지의 정수(바이트)를 적으세요.",
  "limits.traceBytes.saved": "트레이스 하나의 크기를 저장했습니다.",
  "limits.inputHold.title": "웹 입력의 Slack 글 기다림",
  "limits.inputHold.hint":
    "웹에서 넣은 입력이 Slack 스레드에 올라오기를 기다리는 시간입니다.",
  "limits.inputHold.detail":
    "이 시간 안에 Slack에 오르지 않은 입력은 확인되지 않은 채 두고, 그 글 뒤에 갈 Slack 글은 보내지 않고 닫습니다.",
  "limits.inputHold.label": "글을 기다리는 시간 (초)",
  "limits.inputHold.unit": "초",
  "limits.inputHold.value": "{value}초",
  "limits.inputHold.refused":
    "기다리는 Slack 글을 닫지 않고 그대로 둡니다. 다른 Slack 글은 계속 보냅니다.",
  "limits.inputHold.applies": "저장하면 다음 Slack 처리 회차부터 적용됩니다.",
  "limits.inputHold.invalid": "1부터 {max}까지의 정수(초)를 적으세요.",
  "limits.inputHold.saved": "웹 입력의 Slack 글 기다림 시간을 저장했습니다.",
  "limits.replyWait.title": "작업 중 답글의 판단 기다림",
  "limits.replyWait.hint":
    "대화 rollout이 켜져 있을 때, 열린 작업의 스레드에 단 답글이 M1 판단을 기다리는 시간입니다.",
  "limits.replyWait.detail":
    "이 시간 안에 판단이 나지 않으면 답글을 작업의 세션에 보냅니다. 기다리는 동안 그 스레드의 뒤 이벤트도 기다립니다. 0이면 기다리지 않습니다.",
  "limits.replyWait.label": "판단을 기다리는 시간 (초)",
  "limits.replyWait.unit": "초",
  "limits.replyWait.value": "{value}초",
  "limits.replyWait.refused":
    "열린 작업의 스레드에 단 답글을 미루고, 설정을 읽을 수 있을 때 처리합니다. 다른 Slack 이벤트는 계속 처리합니다.",
  "limits.replyWait.applies": "저장하면 다음 Slack 처리 회차부터 적용됩니다.",
  "limits.replyWait.invalid": "0부터 {max}까지의 정수(초)를 적으세요.",
  "limits.replyWait.saved": "작업 중 답글의 판단 기다림 시간을 저장했습니다.",
  "limits.packageAge.title": "새 패키지 버전 보류",
  "limits.packageAge.hint":
    "공개 레지스트리(npm·RubyGems·Go·PyPI)의 새 버전을 세션에 내주기 전에 기다리는 일수입니다.",
  "limits.packageAge.detail":
    "나온 지 이 일수가 안 된 버전은 목록에서 빠지고 받기가 거절됩니다. 0이면 기다리지 않습니다.",
  "limits.packageAge.label": "보류하는 일수 (일)",
  "limits.packageAge.unit": "일",
  "limits.packageAge.value": "{value}일",
  "limits.packageAge.refused":
    "공개 레지스트리의 패키지 받기를 거절합니다. 저장소 받기는 계속합니다.",
  "limits.packageAge.applies":
    "저장하면 10초 안에, 그 뒤에 내주는 패키지 받기부터 적용됩니다.",
  "limits.packageAge.invalid": "0부터 {max}까지의 정수(일)를 적으세요.",
  "limits.packageAge.saved": "새 패키지 버전 보류 일수를 저장했습니다.",
  "limits.enforce.title": "작업 공간 용량",
  "limits.enforce.hint": "작업자의 작업 공간이 용량을 넘었을 때 할 일입니다.",
  "limits.enforce.label": "용량을 넘으면",
  "limits.enforce.warn": "기록만 남김",
  "limits.enforce.fail": "턴을 멈춤",
  "limits.enforce.off": "재지 않음",
  "limits.enforce.options":
    "기록만 남김: 넘은 것을 로그에 남기고 턴은 계속합니다. 턴을 멈춤: 넘은 턴을 멈춥니다. 재지 않음: 용량을 보지 않습니다.",
  "limits.enforce.refused":
    "작업자가 세션을 받지 않아 세션이 시작되지 않습니다.",
  "limits.enforce.applies":
    "저장하면 그 뒤에 세션을 받는 작업자부터 적용됩니다. 이미 돌고 있는 작업자는 받을 때의 값을 씁니다.",
  "limits.enforce.saved": "작업 공간 용량 설정을 저장했습니다.",
  "limits.archive.title": "세션 기록 보관",
  "limits.archive.hint":
    "오래 쉰 세션의 이벤트를 데이터베이스에서 오브젝트 스토리지로 옮겨 보관합니다.",
  "limits.archive.detail":
    "옮긴 이벤트는 운영자가 복원 명령으로 되돌립니다. 보관 작업은 운영자가 정한 일정(기본 매주)에 돌고, 작업을 끈 설치에서는 이 값을 쓰지 않습니다.",
  "limits.archive.daysLabel": "보관까지 쉰 기간 (일)",
  "limits.archive.daysUnit": "일",
  "limits.archive.daysValue": "{value}일",
  "limits.archive.off": "보관하지 않음(0)",
  "limits.archive.daysInvalid":
    "0(보관하지 않음) 또는 {min}부터 {max}까지의 정수(일)를 적으세요.",
  "limits.archive.modeLabel": "보관 작업이 할 일",
  "limits.archive.count": "세기만 함",
  "limits.archive.move": "실제로 옮김",
  "limits.archive.options":
    "세기만 함: 옮길 세션·이벤트·바이트 수만 로그에 남기고 아무것도 바꾸지 않습니다. 실제로 옮김: 이벤트를 오브젝트 스토리지로 옮기고 데이터베이스에서 지웁니다.",
  "limits.archive.refused": "보관 작업이 아무것도 옮기지 않고 실패로 끝납니다.",
  "limits.archive.applies": "저장하면 다음 보관 실행부터 적용됩니다.",
  "limits.archive.saved": "세션 기록 보관 설정을 저장했습니다.",
  "limits.cleanup.title": "안 쓰는 세션 정리",
  "limits.cleanup.hint":
    "오래 쓰지 않은 세션을 미리 알린 뒤 지우고, 되살리기 기간이 지나면 완전히 지웁니다.",
  "limits.cleanup.detail":
    "지울 날 7일 전에 세션의 Slack 스레드와 정리 목록으로 알립니다. 지운 세션은 7일 동안 워크스페이스 관리자가 되살릴 수 있고, 그 뒤 스냅샷을 완전히 지웁니다. 대화 기록도 지워집니다. 작업 공간의 파일도 지워집니다. 감사 기록은 남습니다. 사용량·비용 기록과 PR 목록은 남습니다.",
  "limits.cleanup.daysLabel": "지우기까지 쓰지 않은 기간 (일)",
  "limits.cleanup.daysUnit": "일",
  "limits.cleanup.daysValue": "{value}일",
  "limits.cleanup.off": "정리하지 않음(0)",
  "limits.cleanup.daysInvalid":
    "0(정리하지 않음) 또는 {min}부터 {max}까지의 정수(일)를 적으세요.",
  "limits.cleanup.refused": "정리가 아무 세션도 알리거나 지우지 않습니다.",
  "limits.cleanup.applies": "저장하면 다음 정리 실행부터 적용됩니다.",
  "limits.cleanup.saved": "안 쓰는 세션 정리 설정을 저장했습니다.",
  "limits.cleanup.offCount":
    "지운 세션 {count}개는 되살리지 않으면 정해진 날에 완전히 지워집니다.",
  "limits.cleanup.offPlain":
    "이미 지운 세션은 되살리지 않으면 정해진 날에 완전히 지워집니다.",
  "limits.cleanup.offLink": "지운 세션 보기",
  "limits.cleanup.confirmTitle": "안 쓰는 세션 정리를 켤까요?",
  "limits.cleanup.confirmDelete":
    "{days}일 동안 쓰지 않은 세션을 지웁니다. 지울 날 7일 전에 세션의 Slack 스레드와 정리 목록으로 알립니다.",
  "limits.cleanup.confirmRestore":
    "지운 세션은 7일 동안 워크스페이스 관리자가 되살릴 수 있습니다. 그 뒤에는 대화 기록과 스냅샷을 완전히 지웁니다. 작업 공간의 파일도 지워집니다.",
  "limits.cleanup.confirmKeep":
    "사용량·비용 기록, 감사 기록, 밖에 남긴 결과(PR·commit·Slack 글)와 PR 목록은 남습니다.",
  "limits.cleanup.confirmSpared":
    "알림 뒤 스레드에 말을 걸거나, 사람의 답을 기다리거나, 지금 도는 세션은 지우지 않습니다.",
  "limits.cleanup.confirm": "켜기",
  "limits.redirects.title": "패키지 다운로드 주소",
  "limits.redirects.hint":
    "패키지 저장소가 파일을 넘겨주는 주소와 저장소의 LFS 파일이 있는 주소 중 받아 올 곳입니다.",
  "limits.redirects.detail":
    "패키지 저장소가 다른 주소로 넘기거나 저장소의 LFS 파일이 다른 주소에 있으면, 여기 적은 공개 주소에서만 받아 옵니다. 적지 않은 주소와 사설 주소에서는 받지 않고, 자격 증명은 함께 보내지 않습니다.",
  "limits.redirects.label": "패키지 다운로드 주소 (한 줄에 호스트:포트 하나)",
  "limits.redirects.none": "없음",
  "limits.redirects.refused":
    "패키지 저장소가 넘겨주는 주소와 LFS 파일을 어디에서도 받아 오지 않습니다.",
  "limits.redirects.applies": "저장하면 몇 초 안에 다음 요청부터 적용됩니다.",
  "limits.redirects.invalid":
    "한 줄에 하나씩 호스트:포트(예: cdn.example.com:443)를 {max}개까지 적으세요.",
  "limits.redirects.saved": "패키지 다운로드 주소를 저장했습니다.",
  "limits.archive.unavailable.object_store_disabled":
    "API의 오브젝트 스토리지 설정으로 보면 이 설치는 세션 기록을 보관하지 않습니다. 오브젝트 스토리지가 꺼져 있습니다(CHECKPOINT_OBJECT_STORE=disabled). 값은 저장해 둘 수 있고, 보관할 수 있게 된 뒤의 실행부터 씁니다.",
  "limits.archive.unavailable.unversioned":
    "API의 오브젝트 스토리지 설정으로 보면 이 설치는 세션 기록을 보관하지 않습니다. 오브젝트 스토리지가 버전을 잠그지 않아 옮긴 기록을 지켜 둘 수 없습니다(CHECKPOINT_OBJECT_PROTECTION=unversioned). 값은 저장해 둘 수 있고, 보관할 수 있게 된 뒤의 실행부터 씁니다.",
};

export const executionLimitsEn: Record<keyof typeof executionLimitsKo, string> =
  {
    "limits.nav": "Execution settings",
    "limits.title": "Execution settings",
    "limits.description":
      "These settings apply to every workspace of this installation. They used to be set with server environment variables.",
    "limits.defaultApplies":
      "Nothing is saved, so the default of {value} applies.",
    "limits.defaultIs": "The default is {value}.",
    "limits.blocked":
      "No usable value. At the upgrade, the environment variable {env} was out of range and was not carried in, or the saved value is out of this version's range. Until a value is saved, {refused} If the variable is still set, remove it after saving.",
    "limits.blockedSaved":
      "No usable value. The saved value is out of this version's range. Until a value is saved, {refused}",
    "limits.useDefault": "Use the default",
    "limits.save": "Save",
    "limits.now.title": "In use now",
    "limits.now.description":
      "Sessions running now across the installation, and sessions waiting for a slot. Use them when setting the limits below.",
    "limits.section.title": "Limits",
    "limits.section.description":
      "Saving sends only the changed values, all at once. If any is refused, nothing changes.",
    "limits.pending": "Unsaved limits: {count}",
    "limits.clean": "No unsaved changes.",
    "limits.savedMany": "Saved {count} limits.",
    "limits.notSaved":
      "Nothing was saved. Fix the marked fields and save again; the other fields are not saved yet either.",
    "limits.wait.title": "Human answers",
    "limits.wait.hint":
      "When a session asks for a permission or a question, it waits for a person to answer.",
    "limits.wait.detail":
      "With no answer within this long, the request closes. The turn time does not end this wait.",
    "limits.wait.label": "Wait for an answer (seconds)",
    "limits.wait.unit": "seconds",
    "limits.wait.value": "{value} seconds",
    "limits.wait.refused": "sessions cannot ask for permissions or questions.",
    "limits.wait.applies":
      "A save applies from the next request on. A request already waiting keeps the wait it was given.",
    "limits.wait.invalid": "Enter a whole number of seconds from 1 to {max}.",
    "limits.wait.saved": "Saved the wait for an answer.",
    "limits.turn.title": "Turn time",
    "limits.turn.hint":
      "A turn that runs this long pauses and goes on in a new turn. A turn waiting on a person's answer does not end at this time.",
    "limits.turn.detail":
      "Past it, the turn finishes the tool call under way, stops before its next tool call, and the same worker carries it on in a new turn. It does not end failed.",
    "limits.turn.label": "Turn time limit (seconds)",
    "limits.turn.unit": "seconds",
    "limits.turn.value": "{value} seconds",
    "limits.turn.refused":
      "no new worker starts; a worker already given a value keeps running on it.",
    "limits.turn.applies":
      "A save applies to workers started after it. An idle worker is stopped at once; one in a turn finishes that turn under the value it took it with, then stops. The session takes the new value with its next worker.",
    "limits.turn.invalid": "Enter a whole number of seconds from 1 to {max}.",
    "limits.turn.saved": "Saved the turn time limit.",
    "limits.stall.title": "Stalled turn",
    "limits.stall.hint":
      "How long one turn may go with no model request and no tool output. Time spent waiting on a person's answer does not count. A tool with no output also ends once it runs past this time. If you use long builds or MCP tools, set it longer.",
    "limits.stall.detail":
      "Past it, that turn alone ends failed, and the session takes the next input.",
    "limits.stall.label": "Stalled turn time (seconds)",
    "limits.stall.unit": "seconds",
    "limits.stall.value": "{value} seconds",
    "limits.stall.refused": "no new turn is handed to a worker.",
    "limits.stall.applies":
      "A save applies from the next turn. A turn already running keeps the value it started with. No worker is restarted.",
    "limits.stall.invalid": "Enter a whole number of seconds from 60 to {max}.",
    "limits.stall.saved": "Saved the stalled turn time.",
    "limits.retries.title": "Model request retries",
    "limits.retries.hint":
      "How many times a failed model provider request is sent again before the turn fails.",
    "limits.retries.detail": "With 0 it is not sent again.",
    "limits.retries.label": "Retries",
    "limits.retries.unit": "retries",
    "limits.retries.value": "{value} retries",
    "limits.retries.refused":
      "no new worker starts; a worker already given a value keeps running on it.",
    "limits.retries.applies":
      "A save applies to workers started after it. An idle worker is stopped at once; one in a turn finishes that turn under the value it took it with, then stops. The session takes the new value with its next worker.",
    "limits.retries.invalid": "Enter a whole number from 0 to {max}.",
    "limits.retries.saved": "Saved the retries.",
    "limits.idle.title": "Idle worker",
    "limits.idle.hint":
      "How long a worker with no input waits before it ends. It keeps its execution slot until then.",
    "limits.idle.detail":
      "Past it, the worker ends and gives its slot back. The session goes on from where it was saved, on a new worker, when its next input arrives. A worker with a turn open is never stopped.",
    "limits.idle.label": "Idle worker wait (seconds)",
    "limits.idle.unit": "seconds",
    "limits.idle.value": "{value} seconds",
    "limits.idle.refused":
      "no new worker starts; a running worker keeps the value it started with.",
    "limits.idle.applies":
      "A save applies from the next worker that starts. A running worker keeps the value it started with and is not stopped for it.",
    "limits.idle.invalid": "Enter a whole number of seconds from 60 to {max}.",
    "limits.idle.saved": "Saved the idle worker wait.",
    "limits.cost.title": "Session cost",
    "limits.cost.hint": "The model cost one session may spend.",
    "limits.cost.detail":
      "Once it is reached, the session is given nothing further, and its queued messages and resumes do not run.",
    "limits.cost.label": "Session cost limit (USD)",
    "limits.cost.unit": "USD",
    "limits.cost.value": "{value} USD",
    "limits.cost.refused":
      "no session or message is taken, no session launches, and a running session's next model call is stopped.",
    "limits.cost.applies":
      "A save applies within 10 seconds. A lowered limit stops a running session's next model call; a raised one reaches it the next time it gets a worker.",
    "limits.cost.invalid": "Enter an amount in USD above 0 and at most {max}.",
    "limits.cost.saved": "Saved the session cost limit.",
    "limits.tokens.title": "Session tokens",
    "limits.tokens.hint": "The model tokens one session may use over its life.",
    "limits.tokens.detail":
      "With 0 there is no token limit, only the cost limit.",
    "limits.tokens.label": "Session token limit",
    "limits.tokens.unit": "tokens",
    "limits.tokens.value": "{value} tokens",
    "limits.tokens.none": "no limit (0)",
    "limits.tokens.refused":
      "no session or message is taken, no session launches, and a running session's next model call is stopped.",
    "limits.tokens.applies":
      "A save applies within 10 seconds. A lowered limit stops a running session's next model call; a raised one reaches it the next time it gets a worker.",
    "limits.tokens.invalid":
      "Enter a whole number from 0 to {max}. With 0 there is no token limit.",
    "limits.tokens.saved": "Saved the session token limit.",
    "limits.share.title": "Give-way threshold",
    "limits.share.hint":
      "When one person or one agent runs more than the threshold of the execution slots, it gives way first when slots run short. Nobody's work is refused. The threshold is never under one slot.",
    "limits.share.detail":
      "An owner running more than the threshold hands a slot at once at the end of its turn, without the slot hold time, when another person or agent running fewer than the threshold waits for one.",
    "limits.share.label": "Give-way threshold per owner (%)",
    "limits.share.unit": "%",
    "limits.share.value": "{value}%",
    "limits.share.refused":
      "no worker is started and no new turn is handed to a worker.",
    "limits.share.applies":
      "A save applies within 10 seconds, from the next time a slot is given out. A running turn is not cut.",
    "limits.share.invalid": "Enter a whole number from 1 to {max}.",
    "limits.share.saved": "Saved the give-way threshold.",
    "limits.hold.title": "Slot hold time",
    "limits.hold.hint":
      "While every execution slot is taken, the longest a session keeps the slot it was given after a turn ends. At 0 it competes for the slot again at the end of every turn.",
    "limits.hold.detail":
      "Past it, when a turn ends and work ahead of the session waits, its worker stops and the slot is handed on. The session's next turn waits its place and goes on from what was saved. A running turn is not cut.",
    "limits.hold.label": "Slot hold time (seconds)",
    "limits.hold.unit": "seconds",
    "limits.hold.value": "{value} seconds",
    "limits.hold.refused": "no new turn is handed to a worker.",
    "limits.hold.applies":
      "A save applies within 10 seconds, from the next turn that ends. No worker is restarted.",
    "limits.hold.invalid": "Enter a whole number of seconds from 0 to {max}.",
    "limits.hold.saved": "Saved the slot hold time.",
    "limits.longTurn.title": "Long turn time",
    "limits.longTurn.hint":
      "When the last turn that ended in the last 24 hours ran this long, its session counts as long work, at a turn's end and while it waits in line alike. Turn yield asks only turns that ran longer than this.",
    "limits.longTurn.detail":
      "Counted as long work, the turn is still not cut. Long work waits only behind short work that is waiting. A next turn a person sent is short work.",
    "limits.longTurn.label": "Long turn time (seconds)",
    "limits.longTurn.unit": "seconds",
    "limits.longTurn.value": "{value} seconds",
    "limits.longTurn.refused":
      "no worker is started and no new turn is handed to a worker.",
    "limits.longTurn.applies":
      "A save applies within 10 seconds, from the next time a slot is given out. A running turn is not cut.",
    "limits.longTurn.invalid":
      "Enter a whole number of seconds from 1 to {max}.",
    "limits.longTurn.saved": "Saved the long turn time.",
    "limits.yield.title": "Turn yield",
    "limits.yield.hint":
      "While every execution slot is taken and short work of another owner has waited more than 10 seconds, a turn that ran longer than the long turn time gives its slot to that session. With slots to spare, no turn is asked.",
    "limits.yield.detail":
      "A turn that is asked is not cut mid-request. It finishes the model request in flight, stops before its next tool call, and once a slot is free goes on from its checkpoint in a new turn, without a person. The turn that goes on is a new turn, so the turn time limit counts from the start again. A turn with no tool calls, one with background tasks, or one whose checkpoint cannot be taken is not stopped.",
    "limits.yield.label": "Ask turns that ran long to yield",
    "limits.switch.on": "On",
    "limits.switch.off": "Off",
    "limits.yield.refused": "no turn that ran long is asked to yield.",
    "limits.yield.applies":
      "A save applies within 10 seconds. No worker is restarted.",
    "limits.yield.saved": "Saved the turn yield setting.",
    "limits.conversationTurns.title": "Conversation turns",
    "limits.conversationTurns.hint":
      "How many conversation turns the conversation runtime runs at once. The runtime sets it by its memory; it is not changed here. Judgments do not use it.",
    "limits.conversationTurns.value":
      "The conversation runtime runs {turns} conversation turns at once, as its memory allows. To run more turns, give the runtime more memory.",
    "limits.conversationTurns.unknown":
      "How many conversation turns the conversation runtime runs at once is not known yet. It shows once the runtime starts taking turns.",
    "limits.conversationTurns.reportedAt":
      "As the runtime last said when it came for a turn at {at}.",
    "limits.storage.title": "Kept input",
    "limits.storage.hint": "All the input messages this installation keeps.",
    "limits.storage.detail": "Past that, no new message is taken.",
    "limits.storage.label": "Kept input limit (bytes)",
    "limits.storage.unit": "bytes",
    "limits.storage.value": "{value} bytes",
    "limits.storage.refused": "no session or message is taken.",
    "limits.storage.applies":
      "A save applies within 10 seconds, from the next message on. Input already kept is not removed.",
    "limits.storage.invalid": "Enter a whole number of bytes from 1 to {max}.",
    "limits.storage.saved": "Saved the kept input limit.",
    "limits.checkpoint.title": "Checkpoint size",
    "limits.checkpoint.hint":
      "The most one checkpoint stores of a session's workspace: its git bundles and its uncommitted files together, the same content counted once. Files .gitignore ignores are never stored.",
    "limits.checkpoint.detail":
      "Past that, the session keeps its execution slot even while idle, and its thread is told once. Deleting large files or moving them out of the workspace frees it.",
    "limits.checkpoint.label": "Checkpoint size limit (bytes)",
    "limits.checkpoint.unit": "bytes",
    "limits.checkpoint.value": "{value} bytes",
    "limits.checkpoint.refused": "no session is started or resumed.",
    "limits.checkpoint.applies":
      "A save applies within 10 seconds, from the next worker a session gets. Checkpoints already taken restore as they are.",
    "limits.checkpoint.invalid":
      "Enter a whole number of bytes from 268435456 (256MiB) to {max}.",
    "limits.checkpoint.saved": "Saved the checkpoint size limit.",
    "limits.stopped.title": "Stopped sessions' workspaces",
    "limits.stopped.hint":
      "How long a stopped session keeps its workspace (Docker volume, Kubernetes PVC).",
    "limits.stopped.detail":
      "Past it the scheduler reclaims it, and a later resume restores from the checkpoint. With 0 it is reclaimed at the next cleanup.",
    "limits.stopped.label": "Keep after stopping (seconds)",
    "limits.stopped.unit": "seconds",
    "limits.stopped.value": "{value} seconds",
    "limits.stopped.refused":
      "no stopped, paused or idle session's workspace is reclaimed; finished sessions' workspaces still are.",
    "limits.stopped.applies":
      "A save applies within 10 seconds, from the next cleanup on. A shorter time reclaims workspaces already past it at the next cleanup.",
    "limits.stopped.invalid":
      "Enter a whole number of seconds from 0 to {max}.",
    "limits.stopped.saved": "Saved how long stopped sessions keep workspaces.",
    "limits.paused.title": "Paused sessions' workspaces",
    "limits.paused.hint":
      "How long a paused session keeps its workspace, from when it paused.",
    "limits.paused.detail":
      "Only a session with a checkpoint to restore is reclaimed past it, and a resume restores that checkpoint. With 0 it is reclaimed at the next cleanup.",
    "limits.paused.label": "Keep after pausing (seconds)",
    "limits.paused.unit": "seconds",
    "limits.paused.value": "{value} seconds",
    "limits.paused.refused":
      "no stopped, paused or idle session's workspace is reclaimed; finished sessions' workspaces still are.",
    "limits.paused.applies":
      "A save applies within 10 seconds, from the next cleanup on. A shorter time reclaims workspaces already past it at the next cleanup.",
    "limits.paused.invalid": "Enter a whole number of seconds from 0 to {max}.",
    "limits.paused.saved": "Saved how long paused sessions keep workspaces.",
    "limits.detached.title": "Idle sessions' workspaces",
    "limits.detached.hint":
      "How long an open session whose worker left keeps its workspace, from when the worker left.",
    "limits.detached.detail":
      "Only a session whose checkpoint covers its last turn is reclaimed past it, and its next input restores that checkpoint on a new workspace. With 0 it is reclaimed at the next cleanup.",
    "limits.detached.label": "Keep after the worker left (seconds)",
    "limits.detached.unit": "seconds",
    "limits.detached.value": "{value} seconds",
    "limits.detached.refused":
      "no stopped, paused or idle session's workspace is reclaimed; finished sessions' workspaces still are.",
    "limits.detached.applies":
      "A save applies within 10 seconds, from the next cleanup on. A shorter time reclaims workspaces already past it at the next cleanup.",
    "limits.detached.invalid":
      "Enter a whole number of seconds from 0 to {max}.",
    "limits.detached.saved": "Saved how long idle sessions keep workspaces.",
    "limits.gcAge.title": "New workspace protection",
    "limits.gcAge.hint":
      "How long a workspace waits after it is made before it can be reclaimed.",
    "limits.gcAge.detail":
      "A workspace younger than this is not reclaimed, even when its session has finished or cannot be seen. It keeps a just-started session's workspace from being removed before that session is recorded. With 0 its age is not looked at.",
    "limits.gcAge.label": "Minimum age before reclaim (seconds)",
    "limits.gcAge.unit": "seconds",
    "limits.gcAge.value": "{value} seconds",
    "limits.gcAge.refused":
      "no workspace found in the listing is reclaimed; reclaims an earlier cleanup started are finished.",
    "limits.gcAge.applies":
      "A save applies within 10 seconds, from the next cleanup on.",
    "limits.gcAge.invalid": "Enter a whole number of seconds from 0 to {max}.",
    "limits.gcAge.saved": "Saved the new workspace protection.",
    "limits.checkpointDryRun.title": "Checkpoint cleanup dry run",
    "limits.checkpointDryRun.hint":
      "When on, the weekly checkpoint cleanup only counts what it would delete and deletes nothing.",
    "limits.checkpointDryRun.detail":
      "When off, it keeps each session's current checkpoint and the three before it, and deletes older ones. A cleanup run from the command line with --dry-run only counts, even with this off.",
    "limits.checkpointDryRun.label": "Checkpoint cleanup only counts",
    "limits.checkpointDryRun.refused":
      "the checkpoint cleanup deletes nothing and ends as failed.",
    "limits.checkpointDryRun.applies":
      "A save applies from the next cleanup on.",
    "limits.checkpointDryRun.saved": "Saved the checkpoint cleanup dry run.",
    "limits.reconcilerDryRun.title": "Reconciler dry run",
    "limits.reconcilerDryRun.hint":
      "When on, the periodic job that reconciles state only logs what it would fix and changes nothing.",
    "limits.reconcilerDryRun.detail":
      "When off, it returns the sessions of lost workers, expires old requests and records, and settles budgets. While it is on, that work piles up. A pass run once from the command line with --dry-run changes nothing, even with this off.",
    "limits.reconcilerDryRun.label": "Reconciler only logs",
    "limits.reconcilerDryRun.refused": "the reconciler skips each pass.",
    "limits.reconcilerDryRun.applies":
      "A save applies within 10 seconds, from the next pass on.",
    "limits.reconcilerDryRun.saved": "Saved the reconciler dry run.",
    "limits.closeLinks.title": "Slack thread links of closed sessions",
    "limits.closeLinks.hint":
      "When on, a closed session's Slack thread link closes once its last report is sent.",
    "limits.closeLinks.detail":
      "The next mention in a thread whose link closed starts a new session. When off, a closed session's thread keeps its link.",
    "limits.closeLinks.label": "Close the thread links of closed sessions",
    "limits.closeLinks.refused": "no thread link is closed.",
    "limits.closeLinks.applies": "A save applies within 10 seconds.",
    "limits.closeLinks.saved": "Saved the Slack thread link setting.",
    "limits.replayBytes.title": "Event replay batch",
    "limits.replayBytes.hint":
      "How much of the missed events a reconnected event stream is sent at once.",
    "limits.replayBytes.detail":
      "Many events go in batches of this size. One event larger than this is sent whole. A smaller size uses less server memory and makes a reconnected screen take longer to catch up.",
    "limits.replayBytes.label": "Size of one batch (bytes)",
    "limits.replayBytes.unit": "bytes",
    "limits.replayBytes.value": "{value} bytes",
    "limits.replayBytes.refused":
      "no new event stream is opened; it is told to open again shortly.",
    "limits.replayBytes.applies":
      "A save applies within 10 seconds, to streams opened after it.",
    "limits.replayBytes.invalid":
      "Enter a whole number of bytes from 1 to {max}.",
    "limits.replayBytes.saved": "Saved the event replay batch size.",
    "limits.contentMode.title": "Trace content",
    "limits.contentMode.hint":
      "Whether prompts, answers and tool input and output go on traces.",
    "limits.contentMode.label": "What traces carry",
    "limits.contentMode.full": "Content too",
    "limits.contentMode.metadata": "Metadata only",
    "limits.contentMode.options":
      "Content too: prompts, answers and tool input and output reach the collector. Metadata only: no content goes on traces; the rest of each trace is still sent.",
    "limits.contentMode.refused":
      "no content goes on traces; traces are still sent.",
    "limits.contentMode.applies":
      "A save applies within 10 seconds, to traces taken after it and to the sessions and input workers take next.",
    "limits.contentMode.saved": "Saved the trace content setting.",
    "limits.contentBytes.title": "Size of one trace content",
    "limits.contentBytes.hint":
      "How much of one prompt, answer or tool input or output goes on a trace.",
    "limits.contentBytes.detail":
      "Longer content goes on up to this size. Not used when only metadata is sent.",
    "limits.contentBytes.label": "Size of one content (bytes)",
    "limits.contentBytes.unit": "bytes",
    "limits.contentBytes.value": "{value} bytes",
    "limits.contentBytes.refused":
      "no content goes on traces; traces are still sent.",
    "limits.contentBytes.applies":
      "A save applies within 10 seconds, to workers that take a session after it. A worker already running keeps the value it took.",
    "limits.contentBytes.invalid":
      "Enter a whole number of bytes from 1 to {max}.",
    "limits.contentBytes.saved": "Saved the size of one trace content.",
    "limits.ingestRequestBytes.title": "Size of one trace request",
    "limits.ingestRequestBytes.hint":
      "How large one trace request from a worker is taken.",
    "limits.ingestRequestBytes.detail":
      "A larger request is not taken and is answered 413.",
    "limits.ingestRequestBytes.label": "Size of one request (bytes)",
    "limits.ingestRequestBytes.unit": "bytes",
    "limits.ingestRequestBytes.value": "{value} bytes",
    "limits.ingestRequestBytes.refused":
      "no trace is taken; workers are told to send again shortly.",
    "limits.ingestRequestBytes.applies":
      "A save applies within 10 seconds, to requests after it.",
    "limits.ingestRequestBytes.invalid":
      "Enter a whole number of bytes from 1 to {max}.",
    "limits.ingestRequestBytes.saved": "Saved the size of one trace request.",
    "limits.ingestMinuteBytes.title": "One worker's traces a minute",
    "limits.ingestMinuteBytes.hint":
      "How much trace one worker's minute of requests is taken.",
    "limits.ingestMinuteBytes.detail":
      "Past it, requests are answered 429 with when to send again (Retry-After) until that minute ends.",
    "limits.ingestMinuteBytes.label": "Size taken a minute (bytes)",
    "limits.ingestMinuteBytes.unit": "bytes",
    "limits.ingestMinuteBytes.value": "{value} bytes",
    "limits.ingestMinuteBytes.refused":
      "no trace is taken; workers are told to send again shortly.",
    "limits.ingestMinuteBytes.applies":
      "A save applies within 10 seconds, to requests after it.",
    "limits.ingestMinuteBytes.invalid":
      "Enter a whole number of bytes from 1 to {max}.",
    "limits.ingestMinuteBytes.saved":
      "Saved the size of one worker's traces a minute.",
    "limits.traceBytes.title": "Size of one trace",
    "limits.traceBytes.hint": "How much of one trace's spans is taken.",
    "limits.traceBytes.detail":
      "Spans of that trace that come after it are taken without their content. Set the collector's size for one trace above this.",
    "limits.traceBytes.label": "Size of one trace (bytes)",
    "limits.traceBytes.unit": "bytes",
    "limits.traceBytes.value": "{value} bytes",
    "limits.traceBytes.refused":
      "no trace is taken; workers are told to send again shortly.",
    "limits.traceBytes.applies":
      "A save applies within 10 seconds, to requests after it.",
    "limits.traceBytes.invalid":
      "Enter a whole number of bytes from 1 to {max}.",
    "limits.traceBytes.saved": "Saved the size of one trace.",
    "limits.inputHold.title": "Slack wait for a web input's post",
    "limits.inputHold.hint":
      "How long a web input's post is waited for in its Slack thread.",
    "limits.inputHold.detail":
      "An input not in Slack by then is left unconfirmed, and the Slack posts waiting to follow it close unsent.",
    "limits.inputHold.label": "Time to wait for the post (seconds)",
    "limits.inputHold.unit": "seconds",
    "limits.inputHold.value": "{value} seconds",
    "limits.inputHold.refused":
      "waiting Slack posts are left waiting, none closed; other Slack posts are still sent.",
    "limits.inputHold.applies": "A save applies from the next Slack pass.",
    "limits.inputHold.invalid":
      "Enter a whole number of seconds from 1 to {max}.",
    "limits.inputHold.saved": "Saved the Slack wait for a web input's post.",
    "limits.replyWait.title": "Judgment wait for a reply to work going on",
    "limits.replyWait.hint":
      "With the conversation rollout on, how long a reply in an open work's thread waits for its M1 judgment.",
    "limits.replyWait.detail":
      "With no judgment by then, the reply goes to the work's session. While it waits, the thread's later events wait too. 0 waits for none.",
    "limits.replyWait.label": "Time to wait for the judgment (seconds)",
    "limits.replyWait.unit": "seconds",
    "limits.replyWait.value": "{value} seconds",
    "limits.replyWait.refused":
      "replies in an open work's thread are put off until the setting can be read; other Slack events go on.",
    "limits.replyWait.applies": "A save applies from the next Slack pass.",
    "limits.replyWait.invalid":
      "Enter a whole number of seconds from 0 to {max}.",
    "limits.replyWait.saved":
      "Saved the judgment wait for a reply to work going on.",
    "limits.packageAge.title": "New package versions held back",
    "limits.packageAge.hint":
      "How many days a new version on a public registry (npm, RubyGems, Go, PyPI) waits before sessions get it.",
    "limits.packageAge.detail":
      "A version younger than this is left out of listings and refused for download. 0 holds none back.",
    "limits.packageAge.label": "Days held back (days)",
    "limits.packageAge.unit": "days",
    "limits.packageAge.value": "{value} days",
    "limits.packageAge.refused":
      "public registry packages are refused; repository downloads go on.",
    "limits.packageAge.applies":
      "A save applies within 10 seconds, to package downloads granted after it.",
    "limits.packageAge.invalid":
      "Enter a whole number of days from 0 to {max}.",
    "limits.packageAge.saved":
      "Saved the days new package versions are held back.",
    "limits.enforce.title": "Workspace size",
    "limits.enforce.hint":
      "What to do when a worker's workspace outgrows its quota.",
    "limits.enforce.label": "When it is outgrown",
    "limits.enforce.warn": "Log only",
    "limits.enforce.fail": "Stop the turn",
    "limits.enforce.off": "Do not measure",
    "limits.enforce.options":
      "Log only: the overrun is logged and the turn goes on. Stop the turn: the turn that outgrew it stops. Do not measure: the size is not watched.",
    "limits.enforce.refused": "workers take no session, so no session starts.",
    "limits.enforce.applies":
      "A save applies to workers that take a session after it. A worker already running keeps the value it was given.",
    "limits.enforce.saved": "Saved the workspace size setting.",
    "limits.archive.title": "Session event archive",
    "limits.archive.hint":
      "Moves the events of long-idle sessions out of the database into archive objects in the object store.",
    "limits.archive.detail":
      "An operator puts moved events back with the restore command. The archive job runs on the operator's schedule (weekly by default); an installation that turned the job off does not use these values.",
    "limits.archive.daysLabel": "Idle before archiving (days)",
    "limits.archive.daysUnit": "days",
    "limits.archive.daysValue": "{value} days",
    "limits.archive.off": "no archiving (0)",
    "limits.archive.daysInvalid":
      "Enter 0 (no archiving) or a whole number of days from {min} to {max}.",
    "limits.archive.modeLabel": "What the archive job does",
    "limits.archive.count": "Count only",
    "limits.archive.move": "Move the events",
    "limits.archive.options":
      "Count only: logs how many sessions, events and bytes it would move, and changes nothing. Move the events: moves them into archive objects and deletes them from the database.",
    "limits.archive.refused": "the archive job moves nothing and fails.",
    "limits.archive.applies": "A save applies from the next archive run on.",
    "limits.archive.saved": "Saved the session event archive settings.",
    "limits.cleanup.title": "Unused session cleanup",
    "limits.cleanup.hint":
      "Deletes sessions unused for long after a notice, and purges them once their restore period is over.",
    "limits.cleanup.detail":
      "7 days before the deletion date, the session's Slack thread and the cleanup list announce it. A workspace admin can restore a deleted session for 7 days; after that its snapshots are purged. The conversation is deleted too. The files in its workspace are deleted too. Audit records stay. Usage and cost records and the pull request list stay.",
    "limits.cleanup.daysLabel": "Unused before deleting (days)",
    "limits.cleanup.daysUnit": "days",
    "limits.cleanup.daysValue": "{value} days",
    "limits.cleanup.off": "no cleanup (0)",
    "limits.cleanup.daysInvalid":
      "Enter 0 (no cleanup) or a whole number of days from {min} to {max}.",
    "limits.cleanup.refused":
      "the cleanup neither announces nor deletes any session.",
    "limits.cleanup.applies": "A save applies from the next cleanup run on.",
    "limits.cleanup.saved": "Saved the unused session cleanup settings.",
    "limits.cleanup.offCount":
      "The {count} deleted sessions are still purged on their set dates unless restored.",
    "limits.cleanup.offPlain":
      "Sessions already deleted are still purged on their set dates unless restored.",
    "limits.cleanup.offLink": "See deleted sessions",
    "limits.cleanup.confirmTitle": "Turn on unused session cleanup?",
    "limits.cleanup.confirmDelete":
      "Sessions unused for {days} days are deleted. 7 days before the deletion date, the session's Slack thread and the cleanup list announce it.",
    "limits.cleanup.confirmRestore":
      "A workspace admin can restore a deleted session for 7 days. After that its conversation and snapshots are purged. The files in its workspace are deleted too.",
    "limits.cleanup.confirmKeep":
      "Usage and cost records, audit records, what it left outside (pull requests, commits, Slack posts) and the pull request list stay.",
    "limits.cleanup.confirmSpared":
      "A session spoken to in its thread after the notice, waiting for a person's answer, or running now is not deleted.",
    "limits.cleanup.confirm": "Turn on",
    "limits.redirects.title": "Package download hosts",
    "limits.redirects.hint":
      "Where a package registry's redirect and a repository's LFS files may be fetched from.",
    "limits.redirects.detail":
      "When a package registry redirects, or a repository keeps its LFS files on another host, they are fetched only from the public hosts listed here. Unlisted and private hosts are never reached, and no credential goes along.",
    "limits.redirects.label": "Package download hosts (one host:port per line)",
    "limits.redirects.none": "none",
    "limits.redirects.refused":
      "Package registry redirects and LFS files are fetched from nowhere.",
    "limits.redirects.applies":
      "Saved values apply to the next request within seconds.",
    "limits.redirects.invalid":
      "Enter one host:port per line (for example cdn.example.com:443), up to {max}.",
    "limits.redirects.saved": "Package download hosts saved.",
    "limits.archive.unavailable.object_store_disabled":
      "By the API's object store settings, this installation does not archive session events: the object store is off (CHECKPOINT_OBJECT_STORE=disabled). The values can still be saved, and apply from the first run after archiving becomes possible.",
    "limits.archive.unavailable.unversioned":
      "By the API's object store settings, this installation does not archive session events: the object store does not lock versions, so moved events could not be kept safe (CHECKPOINT_OBJECT_PROTECTION=unversioned). The values can still be saved, and apply from the first run after archiving becomes possible.",
  };

export const executionLimitsJa: Record<keyof typeof executionLimitsKo, string> =
  {
    "limits.nav": "実行の設定",
    "limits.title": "実行の設定",
    "limits.description":
      "このインストールのすべてのワークスペースに適用される実行の設定です。以前は control host の環境変数で決めていた値です。",
    "limits.defaultApplies":
      "保存した値がないため、既定 ({value}) を使います。",
    "limits.defaultIs": "既定は {value} です。",
    "limits.blocked":
      "使える値がありません。アップグレード時に環境変数 {env} の値が範囲外で移せなかったか、保存された値がこのバージョンの範囲外です。値を保存するまで、{refused} 環境変数が残っていれば、保存したあと削除してください。",
    "limits.blockedSaved":
      "使える値がありません。保存された値がこのバージョンの範囲外です。値を保存するまで、{refused}",
    "limits.useDefault": "既定に戻す",
    "limits.save": "保存",
    "limits.now.title": "現在の使用状況",
    "limits.now.description":
      "インストール全体で現在実行中のセッションと、スロットを待っているセッションです。下の上限を決めるときの参考にしてください。",
    "limits.section.title": "上限",
    "limits.section.description":
      "変更した値だけをまとめて保存します。1 つでも拒否されると、どの値も変わりません。",
    "limits.pending": "未保存の上限 {count} 件",
    "limits.clean": "未保存の変更はありません。",
    "limits.savedMany": "上限を {count} 件保存しました。",
    "limits.notSaved":
      "保存できませんでした。示した欄を直してから、もう一度保存してください。ほかの欄の値もまだ保存されていません。",
    "limits.wait.title": "人の応答",
    "limits.wait.hint":
      "セッションが権限を求めたり質問したりすると、人が答えるまで待ちます。",
    "limits.wait.detail":
      "この時間内に答えがなければリクエストを閉じます。ターンの時間はこの待機を終わらせません。",
    "limits.wait.label": "応答の待ち時間 (秒)",
    "limits.wait.unit": "秒",
    "limits.wait.value": "{value} 秒",
    "limits.wait.refused": "セッションの権限リクエストと質問を受け付けません。",
    "limits.wait.applies":
      "保存すると次のリクエストから適用されます。すでに待っているリクエストは最初に受けた時間のままです。",
    "limits.wait.invalid": "1 から {max} までの整数 (秒) を入力してください。",
    "limits.wait.saved": "応答の待ち時間を保存しました。",
    "limits.turn.title": "ターンの時間",
    "limits.turn.hint":
      "1 つのターンがこの時間だけ動くと、いったん止まって新しいターンで続けます。人の回答を待っているターンはこの時間では終わりません。",
    "limits.turn.detail":
      "超えると、実行中のツール呼び出しを終えたあと次のツール呼び出しの前で止まり、同じ worker が新しいターンで続けます。失敗では終わりません。",
    "limits.turn.label": "ターンの時間上限 (秒)",
    "limits.turn.unit": "秒",
    "limits.turn.value": "{value} 秒",
    "limits.turn.refused":
      "新しい worker を起動しません。すでに値を受けた worker はその値で動き続けます。",
    "limits.turn.applies":
      "保存すると、そのあとに起動する worker から適用されます。待機中の worker はすぐに止め、ターン中の worker はそのターンを受けたときの値で終えてから止めます。セッションは次に worker を受けるときに新しい値を使います。",
    "limits.turn.invalid": "1 から {max} までの整数 (秒) を入力してください。",
    "limits.turn.saved": "ターンの時間上限を保存しました。",
    "limits.stall.title": "止まったターン",
    "limits.stall.hint":
      "1 つのターンがモデル呼び出しもツール出力もないまま過ごせる時間です。人の回答を待つ間は数えません。出力のないツールもこの時間を超えると終わります。長いビルドや MCP ツールを使うなら長めにしてください。",
    "limits.stall.detail":
      "超えるとそのターンだけを失敗で終え、セッションは次の入力を受けます。",
    "limits.stall.label": "止まったターンの基準 (秒)",
    "limits.stall.unit": "秒",
    "limits.stall.value": "{value} 秒",
    "limits.stall.refused": "worker に新しいターンを渡しません。",
    "limits.stall.applies":
      "保存すると次のターンから適用されます。動いているターンは受け取ったときの値を使います。worker を起動し直しません。",
    "limits.stall.invalid":
      "60 から {max} までの整数 (秒) を入力してください。",
    "limits.stall.saved": "止まったターンの基準を保存しました。",
    "limits.retries.title": "モデル呼び出しの再試行",
    "limits.retries.hint":
      "モデルプロバイダーへのリクエストが失敗したとき、ターンを失敗にする前に送り直す回数です。",
    "limits.retries.detail": "0 なら送り直しません。",
    "limits.retries.label": "再試行の回数",
    "limits.retries.unit": "回",
    "limits.retries.value": "{value} 回",
    "limits.retries.refused":
      "新しい worker を起動しません。すでに値を受けた worker はその値で動き続けます。",
    "limits.retries.applies":
      "保存すると、そのあとに起動する worker から適用されます。待機中の worker はすぐに止め、ターン中の worker はそのターンを受けたときの値で終えてから止めます。セッションは次に worker を受けるときに新しい値を使います。",
    "limits.retries.invalid": "0 から {max} までの整数を入力してください。",
    "limits.retries.saved": "再試行の回数を保存しました。",
    "limits.idle.title": "休んでいる worker",
    "limits.idle.hint":
      "入力のない worker が終わるまで待つ時間です。その間 worker は実行の枠を確保したままです。",
    "limits.idle.detail":
      "過ぎると worker は終わり、枠を返します。セッションは次の入力が来たときに新しい worker で保存した所から続けます。ターンが開いている worker は止めません。",
    "limits.idle.label": "休んでいる worker の待ち時間 (秒)",
    "limits.idle.unit": "秒",
    "limits.idle.value": "{value} 秒",
    "limits.idle.refused":
      "新しい worker を起動しません。起動中の worker は起動したときの値で動き続けます。",
    "limits.idle.applies":
      "保存すると次に起動する worker から適用されます。起動中の worker は起動したときの値を使い、そのために止めることはありません。",
    "limits.idle.invalid": "60 から {max} までの整数 (秒) を入力してください。",
    "limits.idle.saved": "休んでいる worker の待ち時間を保存しました。",
    "limits.cost.title": "セッションの費用",
    "limits.cost.hint": "1 つのセッションが使えるモデルの費用です。",
    "limits.cost.detail":
      "達するとそのセッションにはそれ以上任せず、待機中のメッセージと再開も動きません。",
    "limits.cost.label": "セッションの費用上限 (USD)",
    "limits.cost.unit": "USD",
    "limits.cost.value": "{value} USD",
    "limits.cost.refused":
      "新しいセッションとメッセージを受け付けず、セッションを起動せず、実行中のセッションの次のモデル呼び出しを止めます。",
    "limits.cost.applies":
      "保存すると 10 秒以内に適用されます。下げた上限は実行中のセッションの次のモデル呼び出しから止め、上げた上限はそのセッションが次に worker を受けるときに届きます。",
    "limits.cost.invalid":
      "0 より大きく {max} 以下の金額 (USD) を入力してください。",
    "limits.cost.saved": "セッションの費用上限を保存しました。",
    "limits.tokens.title": "セッションのトークン",
    "limits.tokens.hint": "1 つのセッションが使えるモデルのトークン数です。",
    "limits.tokens.detail":
      "0 ならトークンの上限はなく、費用の上限だけを見ます。",
    "limits.tokens.label": "セッションのトークン上限",
    "limits.tokens.unit": "トークン",
    "limits.tokens.value": "{value} トークン",
    "limits.tokens.none": "上限なし (0)",
    "limits.tokens.refused":
      "新しいセッションとメッセージを受け付けず、セッションを起動せず、実行中のセッションの次のモデル呼び出しを止めます。",
    "limits.tokens.applies":
      "保存すると 10 秒以内に適用されます。下げた上限は実行中のセッションの次のモデル呼び出しから止め、上げた上限はそのセッションが次に worker を受けるときに届きます。",
    "limits.tokens.invalid":
      "0 から {max} までの整数を入力してください。0 ならトークンの上限はありません。",
    "limits.tokens.saved": "セッションのトークン上限を保存しました。",
    "limits.share.title": "先に譲る基準",
    "limits.share.hint":
      "1 人または 1 つのエージェントが実行枠をこの基準より多く使っていると、枠が足りないときにその所有者から先に譲ります。だれの仕事も断りません。基準は最低でも 1 枠です。",
    "limits.share.detail":
      "基準より多く使っている所有者は、基準より少なく使っている他の人やエージェントが待っていると、枠を保つ時間を待たずにターンの終わりにすぐ枠を譲ります。",
    "limits.share.label": "所有者ごとの先に譲る基準 (%)",
    "limits.share.unit": "%",
    "limits.share.value": "{value}%",
    "limits.share.refused":
      "新しい worker を起動せず、worker に新しいターンを渡しません。",
    "limits.share.applies":
      "保存すると 10 秒以内に、次に枠を割り当てるときから適用されます。動いているターンは止めません。",
    "limits.share.invalid": "1 から {max} までの整数を入力してください。",
    "limits.share.saved": "先に譲る基準を保存しました。",
    "limits.hold.title": "枠を保つ時間",
    "limits.hold.hint":
      "実行枠がすべて埋まっているとき、枠を受け取ったセッションがターンの終わった後もその枠を保つ最長の時間です。0 にすると、ターンが終わるたびに待っている他の仕事と順番を争います。",
    "limits.hold.detail":
      "この時間を過ぎてターンが終わったとき、順番が先の仕事が待っていれば、worker を止めて枠を渡します。渡したセッションの次のターンは順番を待ち、保存したところから続けます。動いているターンは止めません。",
    "limits.hold.label": "枠を保つ時間 (秒)",
    "limits.hold.unit": "秒",
    "limits.hold.value": "{value} 秒",
    "limits.hold.refused": "worker に新しいターンを渡しません。",
    "limits.hold.applies":
      "保存すると 10 秒以内に、次に終わるターンから適用されます。worker を起動し直しません。",
    "limits.hold.invalid": "0 から {max} までの整数 (秒) を入力してください。",
    "limits.hold.saved": "枠を保つ時間を保存しました。",
    "limits.longTurn.title": "長いターンの時間",
    "limits.longTurn.hint":
      "直近 24 時間に最後に終わったターンがこれだけ動いたら、そのセッションを長い仕事として扱います。ターンが終わるときも、列で待つときも同じです。ターンの譲りは、これより長く動いたターンにだけ求めます。",
    "limits.longTurn.detail":
      "長い仕事として扱っても、そのターンは止めません。長い仕事は、待っている短い仕事があるときだけその後ろに並びます。人が自分で送った次のターンは短い仕事です。",
    "limits.longTurn.label": "長いターンの時間 (秒)",
    "limits.longTurn.unit": "秒",
    "limits.longTurn.value": "{value} 秒",
    "limits.longTurn.refused":
      "新しい worker を起動せず、worker に新しいターンを渡しません。",
    "limits.longTurn.applies":
      "保存すると 10 秒以内に、次に枠を割り当てるときから適用されます。動いているターンは止めません。",
    "limits.longTurn.invalid":
      "1 から {max} までの整数 (秒) を入力してください。",
    "limits.longTurn.saved": "長いターンの時間を保存しました。",
    "limits.yield.title": "ターンの譲り",
    "limits.yield.hint":
      "実行枠がすべて埋まり、他の所有者の短い仕事が 10 秒を超えて待っているとき、長いターンの時間より長く動いたターンがそのセッションに枠を譲ります。枠が余っていれば、どのターンにも求めません。",
    "limits.yield.detail":
      "求められたターンは途中で切られません。送信中のモデル呼び出しを終え、次のツールを呼ぶ前に止まり、枠が空くと人の操作なしに新しいターンとして保存したところから続けます。続きのターンは新しいターンなので、ターンの時間上限は最初から数え直します。ツールを呼ばないターン、バックグラウンドの作業があるターン、チェックポイントを取れないターンは止めません。",
    "limits.yield.label": "長く動いたターンに譲りを求める",
    "limits.switch.on": "オン",
    "limits.switch.off": "オフ",
    "limits.yield.refused": "長く動いたターンに譲りを求めません。",
    "limits.yield.applies":
      "保存すると 10 秒以内に適用されます。worker を起動し直しません。",
    "limits.yield.saved": "ターンの譲りの設定を保存しました。",
    "limits.conversationTurns.title": "会話のターン",
    "limits.conversationTurns.hint":
      "会話ランタイムが同時に動かす会話のターンの数です。ランタイムが自分のメモリに合わせて決め、ここでは変えません。判断はこの数を使いません。",
    "limits.conversationTurns.value":
      "会話ランタイムはメモリに合わせて、会話のターンを {turns} 件同時に動かします。ターンをもっと動かすには、ランタイムのメモリを増やしてください。",
    "limits.conversationTurns.unknown":
      "会話ランタイムが会話のターンを同時に何件動かすかは、まだわかりません。ランタイムがターンを受け取り始めると表示されます。",
    "limits.conversationTurns.reportedAt":
      "ランタイムが {at} にターンを受け取りに来たときに最後に伝えた値です。",
    "limits.storage.title": "入力の保管",
    "limits.storage.hint":
      "このインストール全体で保管する入力メッセージの合計です。",
    "limits.storage.detail": "超えると新しいメッセージを受け付けません。",
    "limits.storage.label": "入力の保管上限 (バイト)",
    "limits.storage.unit": "バイト",
    "limits.storage.value": "{value} バイト",
    "limits.storage.refused": "新しいセッションとメッセージを受け付けません。",
    "limits.storage.applies":
      "保存すると 10 秒以内に次のメッセージから適用されます。すでに保管した入力は削除しません。",
    "limits.storage.invalid":
      "1 から {max} までの整数 (バイト) を入力してください。",
    "limits.storage.saved": "入力の保管上限を保存しました。",
    "limits.checkpoint.title": "チェックポイントの保存量",
    "limits.checkpoint.hint":
      "チェックポイント一つがセッションの作業領域から保存する量の上限です。git バンドルとコミットしていないファイルを合わせて数え、同じ内容は一度だけ数えます。.gitignore で無視したファイルは保存しません。",
    "limits.checkpoint.detail":
      "超えるとそのセッションは待機中でも実行枠を手放さず、スレッドに一度知らせます。大きなファイルを削除するか作業スペースの外へ移すと解放されます。",
    "limits.checkpoint.label": "チェックポイントの保存上限 (バイト)",
    "limits.checkpoint.unit": "バイト",
    "limits.checkpoint.value": "{value} バイト",
    "limits.checkpoint.refused":
      "セッションを新しく起動したり再開したりしません。",
    "limits.checkpoint.applies":
      "保存すると 10 秒以内に、次にセッションにつく worker から適用されます。すでに残したチェックポイントはそのまま復元します。",
    "limits.checkpoint.invalid":
      "268435456 (256MiB) から {max} までの整数 (バイト) を入力してください。",
    "limits.checkpoint.saved": "チェックポイントの保存上限を保存しました。",
    "limits.stopped.title": "停止したセッションの作業領域",
    "limits.stopped.hint":
      "停止したセッションの作業領域 (Docker volume、Kubernetes PVC) を残しておく時間です。",
    "limits.stopped.detail":
      "過ぎると scheduler が回収し、そのあと再開すると checkpoint から復元します。0 なら次の整理ですぐに回収します。",
    "limits.stopped.label": "停止後に残す時間 (秒)",
    "limits.stopped.unit": "秒",
    "limits.stopped.value": "{value} 秒",
    "limits.stopped.refused":
      "停止・一時停止・待機中のセッションの作業領域を回収しません。終了したセッションの作業領域は回収し続けます。",
    "limits.stopped.applies":
      "保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業領域を次の整理で回収します。",
    "limits.stopped.invalid":
      "0 から {max} までの整数 (秒) を入力してください。",
    "limits.stopped.saved":
      "停止したセッションの作業領域を残す時間を保存しました。",
    "limits.paused.title": "一時停止したセッションの作業領域",
    "limits.paused.hint":
      "一時停止したセッションの作業領域を、一時停止したときから残しておく時間です。",
    "limits.paused.detail":
      "復元できる checkpoint があるセッションだけが過ぎると回収され、再開するとその checkpoint から復元します。0 なら次の整理ですぐに回収します。",
    "limits.paused.label": "一時停止後に残す時間 (秒)",
    "limits.paused.unit": "秒",
    "limits.paused.value": "{value} 秒",
    "limits.paused.refused":
      "停止・一時停止・待機中のセッションの作業領域を回収しません。終了したセッションの作業領域は回収し続けます。",
    "limits.paused.applies":
      "保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業領域を次の整理で回収します。",
    "limits.paused.invalid":
      "0 から {max} までの整数 (秒) を入力してください。",
    "limits.paused.saved":
      "一時停止したセッションの作業領域を残す時間を保存しました。",
    "limits.detached.title": "待機中のセッションの作業領域",
    "limits.detached.hint":
      "ワーカーが離れた開いたセッションの作業領域を、ワーカーが離れたときから残しておく時間です。",
    "limits.detached.detail":
      "最後に動いたターンまで checkpoint が覆っているセッションだけが過ぎると回収され、次の入力はその checkpoint から新しい作業領域に復元します。0 なら次の整理ですぐに回収します。",
    "limits.detached.label": "ワーカーが離れた後に残す時間 (秒)",
    "limits.detached.unit": "秒",
    "limits.detached.value": "{value} 秒",
    "limits.detached.refused":
      "停止・一時停止・待機中のセッションの作業領域を回収しません。終了したセッションの作業領域は回収し続けます。",
    "limits.detached.applies":
      "保存すると 10 秒以内に次の整理から適用されます。短くすると、すでにその時間を過ぎた作業領域を次の整理で回収します。",
    "limits.detached.invalid":
      "0 から {max} までの整数 (秒) を入力してください。",
    "limits.detached.saved":
      "待機中のセッションの作業領域を残す時間を保存しました。",
    "limits.gcAge.title": "新しい作業領域の保護",
    "limits.gcAge.hint":
      "作業領域が作られてから回収の対象になるまで待つ時間です。",
    "limits.gcAge.detail":
      "これより新しい作業領域は、持ち主のセッションが終わっていても見えなくても回収しません。起動したばかりのセッションの作業領域を、そのセッションが記録される前に消さないためです。0 なら経過時間を見ません。",
    "limits.gcAge.label": "回収までの最小経過時間 (秒)",
    "limits.gcAge.unit": "秒",
    "limits.gcAge.value": "{value} 秒",
    "limits.gcAge.refused":
      "一覧で見つけた作業領域を回収しません。前の整理が始めた回収は終えます。",
    "limits.gcAge.applies": "保存すると 10 秒以内に次の整理から適用されます。",
    "limits.gcAge.invalid": "0 から {max} までの整数 (秒) を入力してください。",
    "limits.gcAge.saved": "新しい作業領域の保護時間を保存しました。",
    "limits.checkpointDryRun.title": "checkpoint 整理の試し実行",
    "limits.checkpointDryRun.hint":
      "オンにすると、毎週の checkpoint 整理は消す対象を数えるだけで何も消しません。",
    "limits.checkpointDryRun.detail":
      "オフなら、セッションごとに今使っている checkpoint とその前の 3 つだけを残し、それより古い checkpoint を消します。コマンドラインで --dry-run を付けて実行した整理は、この設定がオフでも数えるだけです。",
    "limits.checkpointDryRun.label": "checkpoint 整理は数えるだけ",
    "limits.checkpointDryRun.refused":
      "checkpoint 整理は何も消さずに失敗として終わります。",
    "limits.checkpointDryRun.applies": "保存すると次の整理から適用されます。",
    "limits.checkpointDryRun.saved":
      "checkpoint 整理の試し実行の設定を保存しました。",
    "limits.reconcilerDryRun.title": "状態合わせの試し実行",
    "limits.reconcilerDryRun.hint":
      "オンにすると、状態を合わせる定期処理は直す対象をログに残すだけで何も変えません。",
    "limits.reconcilerDryRun.detail":
      "オフなら、失われた worker のセッションの差し戻し、古い要求と記録の期限切れ、予算の精算をそのまま行います。オンの間はこれらがたまります。コマンドラインで --dry-run を付けて一度実行した処理は、この設定がオフでも何も変えません。",
    "limits.reconcilerDryRun.label": "状態合わせはログだけ",
    "limits.reconcilerDryRun.refused": "状態合わせは毎回その回を飛ばします。",
    "limits.reconcilerDryRun.applies":
      "保存すると 10 秒以内に次の回から適用されます。",
    "limits.reconcilerDryRun.saved":
      "状態合わせの試し実行の設定を保存しました。",
    "limits.closeLinks.title": "閉じたセッションの Slack スレッドの紐付け",
    "limits.closeLinks.hint":
      "オンにすると、閉じたセッションの Slack スレッドの紐付けを最後の報告を送ったあとに閉じます。",
    "limits.closeLinks.detail":
      "紐付けが閉じたスレッドでの次のメンションは新しいセッションになります。オフにすると、閉じたセッションのスレッドは紐付けを持ったままです。",
    "limits.closeLinks.label": "閉じたセッションのスレッドの紐付けを閉じる",
    "limits.closeLinks.refused": "スレッドの紐付けを閉じません。",
    "limits.closeLinks.applies": "保存すると 10 秒以内に適用されます。",
    "limits.closeLinks.saved": "Slack スレッドの紐付けの設定を保存しました。",
    "limits.replayBytes.title": "イベントの再送のまとまり",
    "limits.replayBytes.hint":
      "つなぎ直したイベントストリームに、届かなかったイベントを一度に送る大きさです。",
    "limits.replayBytes.detail":
      "送るイベントが多ければこの大きさずつ分けて送ります。イベント一つがこれより大きければ、その一つはそのまま送ります。小さくするとサーバーのメモリの使用が減り、つなぎ直した画面が追いつくまでに時間がかかります。",
    "limits.replayBytes.label": "まとまり一つの大きさ (バイト)",
    "limits.replayBytes.unit": "バイト",
    "limits.replayBytes.value": "{value} バイト",
    "limits.replayBytes.refused":
      "新しく開くイベントストリームを受け付けず、少し後に開き直すよう答えます。",
    "limits.replayBytes.applies":
      "保存すると 10 秒以内に、その後に開くストリームから適用されます。",
    "limits.replayBytes.invalid":
      "1 から {max} までの整数 (バイト) を入力してください。",
    "limits.replayBytes.saved":
      "イベントの再送のまとまりの大きさを保存しました。",
    "limits.contentMode.title": "トレースの内容",
    "limits.contentMode.hint":
      "プロンプト・回答・ツールの入出力をトレースに載せるかを決めます。",
    "limits.contentMode.label": "トレースに載せるもの",
    "limits.contentMode.full": "内容まで",
    "limits.contentMode.metadata": "メタデータだけ",
    "limits.contentMode.options":
      "内容まで: プロンプト・回答・ツールの入出力が collector に送られます。メタデータだけ: 内容は載せず、トレースの残りはそのまま送ります。",
    "limits.contentMode.refused":
      "トレースに内容を載せません。トレースは送り続けます。",
    "limits.contentMode.applies":
      "保存すると 10 秒以内に、その後に受け取るトレースと、worker が次に受け取るセッション・入力から適用されます。",
    "limits.contentMode.saved": "トレースの内容の設定を保存しました。",
    "limits.contentBytes.title": "トレースの内容一つの大きさ",
    "limits.contentBytes.hint":
      "トレースに載せるプロンプト・回答・ツールの入出力一つを受け付ける大きさです。",
    "limits.contentBytes.detail":
      "これより長い内容はこの大きさまでだけ載せます。メタデータだけを送るときは使いません。",
    "limits.contentBytes.label": "内容一つの大きさ (バイト)",
    "limits.contentBytes.unit": "バイト",
    "limits.contentBytes.value": "{value} バイト",
    "limits.contentBytes.refused":
      "トレースに内容を載せません。トレースは送り続けます。",
    "limits.contentBytes.applies":
      "保存すると 10 秒以内に、その後にセッションを受け取る worker から適用されます。すでに動いている worker は受け取ったときの値を使います。",
    "limits.contentBytes.invalid":
      "1 から {max} までの整数 (バイト) を入力してください。",
    "limits.contentBytes.saved": "トレースの内容一つの大きさを保存しました。",
    "limits.ingestRequestBytes.title": "トレースの要求一つの大きさ",
    "limits.ingestRequestBytes.hint":
      "worker が送るトレースの要求一つを受け付ける大きさです。",
    "limits.ingestRequestBytes.detail":
      "これより大きい要求は受け付けず、413 で答えます。",
    "limits.ingestRequestBytes.label": "要求一つの大きさ (バイト)",
    "limits.ingestRequestBytes.unit": "バイト",
    "limits.ingestRequestBytes.value": "{value} バイト",
    "limits.ingestRequestBytes.refused":
      "トレースを受け付けず、少し後に送り直すよう答えます。",
    "limits.ingestRequestBytes.applies":
      "保存すると 10 秒以内に、その後に来る要求から適用されます。",
    "limits.ingestRequestBytes.invalid":
      "1 から {max} までの整数 (バイト) を入力してください。",
    "limits.ingestRequestBytes.saved":
      "トレースの要求一つの大きさを保存しました。",
    "limits.ingestMinuteBytes.title": "worker 一つの 1 分のトレース",
    "limits.ingestMinuteBytes.hint":
      "worker 一つが 1 分間に送るトレースを受け付ける大きさです。",
    "limits.ingestMinuteBytes.detail":
      "超えると、その 1 分が終わるまで 429 と送り直す時刻 (Retry-After) を答えます。",
    "limits.ingestMinuteBytes.label": "1 分に受け付ける大きさ (バイト)",
    "limits.ingestMinuteBytes.unit": "バイト",
    "limits.ingestMinuteBytes.value": "{value} バイト",
    "limits.ingestMinuteBytes.refused":
      "トレースを受け付けず、少し後に送り直すよう答えます。",
    "limits.ingestMinuteBytes.applies":
      "保存すると 10 秒以内に、その後に来る要求から適用されます。",
    "limits.ingestMinuteBytes.invalid":
      "1 から {max} までの整数 (バイト) を入力してください。",
    "limits.ingestMinuteBytes.saved":
      "worker 一つの 1 分のトレースの大きさを保存しました。",
    "limits.traceBytes.title": "トレース一つの大きさ",
    "limits.traceBytes.hint":
      "トレース一つに集まる span を受け付ける大きさです。",
    "limits.traceBytes.detail":
      "超えた後に来るそのトレースの span は、内容を除いて受け付けます。collector が受け付けるトレース一つの大きさをこれより大きくしてください。",
    "limits.traceBytes.label": "トレース一つの大きさ (バイト)",
    "limits.traceBytes.unit": "バイト",
    "limits.traceBytes.value": "{value} バイト",
    "limits.traceBytes.refused":
      "トレースを受け付けず、少し後に送り直すよう答えます。",
    "limits.traceBytes.applies":
      "保存すると 10 秒以内に、その後に来る要求から適用されます。",
    "limits.traceBytes.invalid":
      "1 から {max} までの整数 (バイト) を入力してください。",
    "limits.traceBytes.saved": "トレース一つの大きさを保存しました。",
    "limits.inputHold.title": "Web 入力の Slack 投稿の待ち",
    "limits.inputHold.hint":
      "Web で入れた入力が Slack スレッドに載るのを待つ時間です。",
    "limits.inputHold.detail":
      "この時間内に Slack に載らなかった入力は未確認のまま残し、その投稿の後に続く Slack 投稿は送らずに閉じます。",
    "limits.inputHold.label": "投稿を待つ時間 (秒)",
    "limits.inputHold.unit": "秒",
    "limits.inputHold.value": "{value} 秒",
    "limits.inputHold.refused":
      "待っている Slack 投稿を閉じずにそのまま残します。他の Slack 投稿は送り続けます。",
    "limits.inputHold.applies":
      "保存すると次の Slack の処理回から適用されます。",
    "limits.inputHold.invalid":
      "1 から {max} までの整数 (秒) を入力してください。",
    "limits.inputHold.saved": "Web 入力の Slack 投稿の待ち時間を保存しました。",
    "limits.replyWait.title": "作業中の返信の判定待ち",
    "limits.replyWait.hint":
      "会話 rollout がオンのとき、作業中のスレッドへの返信が M1 の判定を待つ時間です。",
    "limits.replyWait.detail":
      "この時間内に判定が出なければ、返信を作業のセッションに渡します。待つ間、そのスレッドの後のイベントも待ちます。0 なら待ちません。",
    "limits.replyWait.label": "判定を待つ時間 (秒)",
    "limits.replyWait.unit": "秒",
    "limits.replyWait.value": "{value} 秒",
    "limits.replyWait.refused":
      "作業中のスレッドへの返信を後回しにし、設定を読めるようになってから処理します。他の Slack イベントは処理を続けます。",
    "limits.replyWait.applies":
      "保存すると次の Slack の処理回から適用されます。",
    "limits.replyWait.invalid":
      "0 から {max} までの整数 (秒) を入力してください。",
    "limits.replyWait.saved": "作業中の返信の判定待ち時間を保存しました。",
    "limits.packageAge.title": "新しいパッケージ版の保留",
    "limits.packageAge.hint":
      "公開レジストリ（npm・RubyGems・Go・PyPI）の新しい版をセッションに渡す前に待つ日数です。",
    "limits.packageAge.detail":
      "公開からこの日数に満たない版は一覧から外れ、取得を拒否されます。0 なら保留しません。",
    "limits.packageAge.label": "保留する日数 (日)",
    "limits.packageAge.unit": "日",
    "limits.packageAge.value": "{value} 日",
    "limits.packageAge.refused":
      "公開レジストリのパッケージ取得を拒否します。リポジトリの取得は続けます。",
    "limits.packageAge.applies":
      "保存すると 10 秒以内に、その後に許可するパッケージ取得から適用されます。",
    "limits.packageAge.invalid":
      "0 から {max} までの整数 (日) を入力してください。",
    "limits.packageAge.saved": "新しいパッケージ版の保留日数を保存しました。",
    "limits.enforce.title": "作業領域の容量",
    "limits.enforce.hint": "worker の作業領域が容量を超えたときの動作です。",
    "limits.enforce.label": "容量を超えたら",
    "limits.enforce.warn": "記録だけ",
    "limits.enforce.fail": "ターンを止める",
    "limits.enforce.off": "測らない",
    "limits.enforce.options":
      "記録だけ: 超えたことをログに残し、ターンは続けます。ターンを止める: 超えたターンを止めます。測らない: 容量を見ません。",
    "limits.enforce.refused":
      "worker がセッションを受けないため、セッションが始まりません。",
    "limits.enforce.applies":
      "保存すると、そのあとにセッションを受ける worker から適用されます。すでに動いている worker は受けたときの値を使います。",
    "limits.enforce.saved": "作業領域の容量の設定を保存しました。",
    "limits.archive.title": "セッション記録の保管",
    "limits.archive.hint":
      "長く使われていないセッションのイベントを、データベースから object store の保管 object に移します。",
    "limits.archive.detail":
      "移したイベントは運用者が restore コマンドで戻します。保管ジョブは運用者が決めた予定 (既定は毎週) で動き、ジョブを止めたインストールではこの値を使いません。",
    "limits.archive.daysLabel": "保管までの未使用期間 (日)",
    "limits.archive.daysUnit": "日",
    "limits.archive.daysValue": "{value} 日",
    "limits.archive.off": "保管しない (0)",
    "limits.archive.daysInvalid":
      "0 (保管しない) か、{min} から {max} までの整数 (日) を入力してください。",
    "limits.archive.modeLabel": "保管ジョブの動作",
    "limits.archive.count": "数えるだけ",
    "limits.archive.move": "実際に移す",
    "limits.archive.options":
      "数えるだけ: 移すセッション・イベント・バイトの数をログに残すだけで、何も変えません。実際に移す: イベントを保管 object に移し、データベースから削除します。",
    "limits.archive.refused": "保管ジョブは何も移さず、失敗で終わります。",
    "limits.archive.applies": "保存すると次の保管の実行から適用されます。",
    "limits.archive.saved": "セッション記録の保管の設定を保存しました。",
    "limits.cleanup.title": "使われていないセッションの整理",
    "limits.cleanup.hint":
      "長く使われていないセッションを事前にお知らせしてから削除し、復元できる期間が過ぎると完全に削除します。",
    "limits.cleanup.detail":
      "削除日の 7 日前に、セッションの Slack スレッドと整理の一覧でお知らせします。削除したセッションは 7 日間ワークスペースの管理者が復元でき、その後はスナップショットを完全に削除します。会話の記録も削除されます。作業スペースのファイルも削除されます。監査記録は残ります。使用量・コストの記録と PR の一覧は残ります。",
    "limits.cleanup.daysLabel": "削除までの未使用期間 (日)",
    "limits.cleanup.daysUnit": "日",
    "limits.cleanup.daysValue": "{value}日",
    "limits.cleanup.off": "整理しない (0)",
    "limits.cleanup.daysInvalid":
      "0 (整理しない) か、{min} から {max} までの整数 (日) を入力してください。",
    "limits.cleanup.refused":
      "整理はどのセッションもお知らせせず、削除もしません。",
    "limits.cleanup.applies": "保存すると次の整理の実行から適用されます。",
    "limits.cleanup.saved":
      "使われていないセッションの整理の設定を保存しました。",
    "limits.cleanup.offCount":
      "削除したセッション{count}件は、復元しなければ決められた日に完全に削除されます。",
    "limits.cleanup.offPlain":
      "削除済みのセッションは、復元しなければ決められた日に完全に削除されます。",
    "limits.cleanup.offLink": "削除したセッションを見る",
    "limits.cleanup.confirmTitle":
      "使われていないセッションの整理をオンにしますか？",
    "limits.cleanup.confirmDelete":
      "{days}日間使われていないセッションを削除します。削除日の 7 日前に、セッションの Slack スレッドと整理の一覧でお知らせします。",
    "limits.cleanup.confirmRestore":
      "削除したセッションは 7 日間ワークスペースの管理者が復元できます。その後は会話の記録とスナップショットを完全に削除します。作業スペースのファイルも削除されます。",
    "limits.cleanup.confirmKeep":
      "使用量・コストの記録、監査記録、外に残した結果 (PR・コミット・Slack の投稿) と PR の一覧は残ります。",
    "limits.cleanup.confirmSpared":
      "お知らせの後にスレッドで話しかけられたセッション、人の返答を待つセッション、いま動いているセッションは削除しません。",
    "limits.cleanup.confirm": "オンにする",
    "limits.redirects.title": "パッケージのダウンロード先",
    "limits.redirects.hint":
      "パッケージレジストリのリダイレクト先とリポジトリの LFS ファイルを取得できる場所です。",
    "limits.redirects.detail":
      "パッケージレジストリが別の場所へリダイレクトしたとき、またはリポジトリの LFS ファイルが別の場所にあるときは、ここに書いた公開アドレスからだけ取得します。書いていないアドレスとプライベートアドレスには接続せず、認証情報も送りません。",
    "limits.redirects.label":
      "パッケージのダウンロード先(1 行に host:port を 1 つ)",
    "limits.redirects.none": "なし",
    "limits.redirects.refused":
      "パッケージレジストリのリダイレクト先と LFS ファイルをどこからも取得しません。",
    "limits.redirects.applies":
      "保存すると数秒以内に次のリクエストから適用されます。",
    "limits.redirects.invalid":
      "1 行に 1 つずつ host:port(例: cdn.example.com:443)を {max} 個まで書いてください。",
    "limits.redirects.saved": "パッケージのダウンロード先を保存しました。",
    "limits.archive.unavailable.object_store_disabled":
      "API の object store の設定から見ると、このインストールはセッション記録を保管しません。object store が無効です (CHECKPOINT_OBJECT_STORE=disabled)。値は保存しておけ、保管できるようになったあとの実行から使います。",
    "limits.archive.unavailable.unversioned":
      "API の object store の設定から見ると、このインストールはセッション記録を保管しません。object store がバージョンをロックしないため、移した記録を守れません (CHECKPOINT_OBJECT_PROTECTION=unversioned)。値は保存しておけ、保管できるようになったあとの実行から使います。",
  };

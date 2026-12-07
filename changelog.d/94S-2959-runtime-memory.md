### 운영자가 할 일

- **conversation runtime이 함께 돌리는 턴 수를 컨테이너 메모리에서 셈한다**(JeongJaeSoon/werft#3009). 시작할 때 cgroup 메모리 limit을 읽어 (limit − 512MiB) ÷ 250MiB개를 함께 돌리고, 쉬는 주제 세션도 그만큼 둔다.
  - 기본 2560Mi(chart의 `conversationRuntime.resources`, Compose의 `mem_limit`)는 지금처럼 8이다. 더 돌리려면 메모리를 올린다(8Gi면 30). limit을 읽지 못하면 8, 762Mi 아래면 1이고, 시작 로그 `conversation_runtime.turns_at_once`에 까닭이 남는다.
  - api를 conversation runtime보다 먼저 올린다. 새 runtime은 턴을 물을 때 셈한 수를 함께 보내는데, 옛 api는 그 필드를 모르는 요청으로 거절하고 runtime은 영구 오류로 30초 뒤 끝난다. 재시작 정책이 다시 띄우므로 api가 다 올라오면 풀리지만, 그동안 대화 턴이 돌지 않는다.
  - 실행 한도 화면의 대화 칸 아래에 runtime이 마지막으로 알린 수와 그 시각이 보인다. 값은 DB에 두므로 api가 여럿이어도, 턴이 모두 오래 돌아 runtime이 턴을 묻지 않는 동안에도 같은 값이 보인다. 대화 칸이 그보다 크면 넘는 칸은 판단만 쓴다. runtime이 한 번도 알리지 않았거나 옛 runtime이면 모름으로 보인다.

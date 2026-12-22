### 운영자가 할 일

- **종료 신호를 받은 worker가 도는 턴을 버리지 않고 다음 도구 앞에서 멈춰 저장한 뒤 다른 worker에서 이어 간다.** 노드 비우기, Pod 삭제, 예고를 신호로 바꾼 spot 회수 때 그 턴은 `interrupted`(`terminal_reason: worker_drained`)로 끝나고, 같은 주인의 새 `queued` 턴이 그 checkpoint부터 사람 없이 이어 간다. 세션 화면에는 "서버가 내려가 다른 서버에서 이어 감"으로, 세션 이벤트에는 `turn_worker_drained`로 보인다. 오래 돌던 세션은 자리를 양보한 세션처럼 돌아오는 세션으로 줄에 선다. 도구를 부르지 않는 턴, background task가 있는 턴, checkpoint를 남길 수 없는 턴은 전처럼 유예 안에 끝나지 않으면 `worker_gone`이 된다. 멈춘 뒤 저장이 끝내 실패하면 세션은 `recovery_required`가 된다. spot 노드에 worker를 두는 법은 Kubernetes 업그레이드 문서의 "spot 노드에 worker 두기" 절에 있다. (JeongJaeSoon/werft#3974)
  - api를 worker보다 먼저 올린다. 이 값을 모르는 옛 api는 저장본이 있는 멈춘 턴을 평범한 `interrupted`로 받아 이어 가는 턴을 세우지 않는다(사람이 다시 보내야 한다). 저장본이 없으면 그 finalize를 거절하고 턴은 전처럼 끊긴 턴이 된다.

### 운영자가 할 일

- **reconciler가 옛 pod 방식의 orphan 세션 회수를 하지 않고, API는 heartbeat마다 `workers` 표에 행을 쓰지 않는다**(JeongJaeSoon/werft#2977). 올릴 때 할 일은 `Orphan session reconciliation completed` 로그에 건 monitor를 옮기는 것뿐이다.
  - 이 로그는 더 나오지 않는다. 저장소 장애 뒤 수렴은 `Expired lease reconciliation completed`의 `fields.fenced_count`·`fields.ended_count`로 본다.
  - 세션은 worker가 gateway로 붙을 때만 pod를 갖고, 그 세션은 lease 회수가 맡는다. 옛 회수가 맡던, gateway 없이 pod에 묶인 세션은 남아 있지 않다.
  - `workers` 표는 한 릴리스 동안 남는다. 롤링 업그레이드 중 옛 API가 heartbeat를 쓸 곳이 있어야 해서다. 다음 migration이 이 표를 지운다.

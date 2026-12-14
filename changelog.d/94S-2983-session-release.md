### 운영자가 할 일

- **`POST /v1/sessions`의 `agent_release_id`는 이제 에이전트를 알아보는 칸이다. 세션은 늘 에이전트의 지금 설정, 곧 활성 release로 돈다. 단 preview(시험, `preview: true`)는 예외로 보낸 release로 돈다. 옛 release를 일부러 보내 그 설정으로 세션을 돌리던 호출자는 이 릴리스에서 깨진다**(JeongJaeSoon/werft#3345). 전에는 한 번 승인된 옛 release를 보내면 그 release로 시작했다.
  - 요청과 응답의 모양은 그대로다. 세션이 실제로 쓴 release(활성)는 세션 상세의 `agent`(`release_label`, `release_version_no`, `release_is_active`)와 `GET /v1/admin/sessions`의 `agent_release_id`에 보인다. 보낸 값이 아니다.
  - 버전을 올리는 동안 옛 api 복제본이 남아 있으면, 요청을 받은 복제본에 따라 보낸 release 또는 활성 release로 시작한다. 모든 복제본이 이 판으로 바뀐 뒤에는 늘 활성 release다.
  - 활성 release id(`GET /v1/usable-agents`나 `GET /v1/agents`의 `active_release_id`)를 보내던 호출자는 바뀌는 것이 없다.
  - 옛 설정으로 세션을 돌려야 하면 그 release를 다시 활성화하거나, 에이전트 관리자가 콘솔에서 시험(미리보기)으로 돌린다.
  - `model`은 활성 release의 연결이 주는 모델이어야 한다. 옛 release의 연결에만 있던 모델을 보내면 거절된다.
  - 활성 release가 없는 에이전트는 보낸 release로 판단한다. 한 번도 승인되지 않은 release면 전처럼 409 `AGENT_NOT_RUNNABLE`(`release_unapproved`)이다.
  - 업그레이드 전에 옛 release로 시작한 세션은 그대로 남는다.

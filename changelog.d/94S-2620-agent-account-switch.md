### 운영자가 할 일

- **채널 연결에 "에이전트 계정 쓰기" 스위치를 저장한다**(`PUT /v1/agents/{id}/slack-bindings`의 `agent_account`, 응답의 `slack_binding.agent_account`). 기본은 꺼짐이고, 그 에이전트를 관리하는 사람만 채널마다 켜고 끈다. 외부 조직과 공유한 채널(`agent_account_external_shared`)과 Slack이 공유 여부를 알려주지 않는 채널(`sharing_unknown`)에서는 켜기를 400으로 거절하고, DM 연결에 켜기를 보내면 400이다. 아직 이 값을 읽는 곳은 없어서, 켜도 MCP 호출은 바뀌지 않는다.
  - migration 0540이 `surface_bindings`에 `agent_account` 칸(기본 `false`)과 게스트 때문에 멈춘 때를 적는 `agent_account_guest_paused_at` 칸(기본 비어 있음)을 더한다. 기존 줄과 옛 판이 쓰는 줄은 모두 꺼짐, 멈추지 않음으로 읽힌다. 멈춤은 게스트가 나가도 풀리지 않고, 에이전트 관리자가 스위치를 다시 켤 때만 풀린다. 아직 멈춤을 적는 곳은 없다. 잠금을 30초까지만 기다리고, 넘으면 다시 돌리면 된다.
  - api를 web보다 먼저 올린다. 요청 body에 새 칸이 생겨, 새 web이 옛 api에 보내면 400이 된다.

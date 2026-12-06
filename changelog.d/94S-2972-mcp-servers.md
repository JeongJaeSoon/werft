### 운영자가 할 일

- **워크스페이스 MCP 서버를 20개로 세어 막던 상한을 없앴습니다**(JeongJaeSoon/werft#2932). 이제 서버는 세션 하나가 실어 갈 수 있는 크기인 64개까지 더할 수 있습니다. 서버는 에이전트마다 기본으로 켜지므로, 그보다 많으면 세션이 서버를 받지 못해 65번째는 전처럼 `409 MCP_SERVER_QUOTA_EXCEEDED`로 거절하고, 문구는 설정 크기를 넘는다고 알립니다. 올릴 때 할 일은 없습니다.
  - `GET /v1/workspace/mcp-servers`와 `GET /v1/agents/{id}/mcp/workspace-servers`의 응답에서 `limit` 칸이 빠졌습니다. 이 값을 읽는 스크립트는 치웁니다.

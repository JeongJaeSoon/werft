### 운영자가 할 일

- **길이 구간이 없는 경로의 단가도 Werft의 손 표가 센다.** Azure 배포(`azure/`, `azure_ai/`), Vertex AI(`vertex_ai/`), 재판매사(`kyma/`, `aihubmix/`, `hostinger_router/`, `zerogpu/`)의 모델 65개를 경로 이름 그대로 새 경로 가격표에 실었고, 행마다 출처 주소와 확인 날짜(2026-12-18)가 있다. 길이 구간 가격표에도 같은 날 확인한 행 66개(AIHubMix·OpenCode Go, Azure Global·Foundry·Data Zone)가 더해졌다. 그 경로의 호출은 근거가 `litellm`에서 `table`로 바뀌고, 운영자 단가를 받지 않으며, LiteLLM 스냅샷이 바뀌어도 값이 움직이지 않는다. 이미 이 이름에 운영자 단가를 넣어 둔 연결은 그 단가 대신 표의 값으로 센다. migration은 없다.
  - Azure는 Global 배포 값이다. Data Zone과 Regional은 값이 다르다.
  - 값이 달라지는 곳: 길이 구간이 새로 생기는 `aihubmix/gpt-5.5`, `aihubmix/gpt-5.5-pro`, `aihubmix/gpt-5.6-luna`, `aihubmix/gpt-5.6-terra`, `opencode_go/claude-haiku-5-5`, `opencode_go/gpt-5.6-luna`, `opencode_go/gpt-6-luna`(긴 프롬프트가 더 비싸게 센다), 구간이 없어지는 `kyma/gpt-5.6-terra`, 지역 변형 값을 쓰던 `hostinger_router/claude-sonnet-5`(입력 2.64→2.4, 출력 13.2→12). 캐시 단가가 없는 `hostinger_router/`의 두 모델은 캐시 읽기를 입력 단가로 센다(예: `claude-sonnet-5` 0.264→2.4).
  - 확인하지 못한 경로(Snowflake, GitHub Copilot, 일부 Azure·Vertex 모델 등)는 이전처럼 스냅샷이나 운영자 단가가 센다.

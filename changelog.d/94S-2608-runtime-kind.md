### 운영자가 할 일

- **API와 worker protocol의 runtime 종류(`runtime.kind`)에서 쓰이지 않던 `pi_coding_agent`를 뺀다. 이제 값은 `claude_agent_sdk` 하나다.** 올릴 때 할 일은 없다.
  - 이 엔진의 adapter와 worker 이미지는 없었고, release는 모든 연결 종류에서 `claude_agent_sdk`로 만들어져 이 값을 쓴 release와 세션은 없다.
  - 이 값을 열거형으로 받던 API 클라이언트는 새 `docs/openapi.json`으로 다시 생성한다. 옛 worker는 새 control-host와 그대로 이야기한다.

### 운영자가 할 일

- **egress authorizer listener의 보고 경로 넷(`/component-addresses`, `/egress-denials`, `/egress-forward`, `/package-holds`)과 telemetry ingest listener가 거절할 때, 본문을 `/v1`과 같은 오류 꼴(`{ "error": { "code", "message", "retryable", "request_id", "details" } }`)로 낸다**(JeongJaeSoon/werft#3221). 상태 번호는 바뀌지 않는다. 목록에 없던 코드는 목록에 있는 코드로 바뀐다. `VALIDATION_ERROR`, 405, 415는 `BAD_REQUEST`, `STORAGE_UNAVAILABLE`은 `BACKEND_UNAVAILABLE`, 408은 `REQUEST_TIMEOUT`, 주소 보고의 409는 `ALREADY_EXISTS`, ingest의 409는 `REQUEST_STALE`이 된다. 이 본문을 읽던 스크립트가 있으면 새 꼴로 고친다. egress proxy와 worker는 상태 번호만 읽으므로 섞여 돌아도 된다.
  - 거절마다 로그 줄이 하나 더 남는다. 4xx는 info `Listener request refused`, 5xx는 warn `Listener request failed`다. 줄에는 응답과 같은 `request_id`와 상태, 코드만 있다.
  - egress proxy는 authorizer 거절을 지금 꼴과 `/v1` 꼴 모두 읽는다. authorizer 응답 꼴은 이 릴리스에서 바뀌지 않는다.

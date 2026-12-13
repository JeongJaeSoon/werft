### 운영자가 할 일

- **설정 키 `queued_input_limit_per_session`과 `judgment_buffer_limit_per_channel`을 지웠다. `PATCH /v1/installation-config`에 둘 중 하나를 담으면 값과 상관없이 `400 BAD_REQUEST`다. 같은 요청에 담은 다른 키도 저장되지 않는다.**(JeongJaeSoon/werft#3270) 앞선 릴리스부터 두 키는 받아 저장만 하고 어디에도 쓰지 않았다. 호출에서 두 키를 뺀다.
  - 응답에서도 세 칸이 빠졌다. `GET /v1/installation-config`(와 `PATCH` 응답)의 두 키, `GET /v1/limits`(`scope=me` 포함)의 `limits.queued_input_limit_per_session`, `GET /v1/sessions/{id}/usage`의 `queued_input_limit`이다. 이 칸을 읽던 클라이언트는 고친다.
  - 이미 저장된 두 키의 값은 DB에 남지만 읽는 곳이 없고, 다른 설정을 막지도 않는다. 지우지 않아도 된다.
  - migrate가 옛 env `QUEUED_INPUT_LIMIT_PER_SESSION`을 더는 옮기지 않는다. compose의 `.env`나 helm values에 남았으면 지운다. 남겨 두어도 어느 role도 읽지 않는다.
  - api를 web보다 먼저 올린다. 옛 web이 새 api의 응답을, 새 web이 옛 api의 응답을 읽지 못하는 동안 설정의 실행 한도 화면, 운영 화면의 한도, 세션의 사용량이 열리지 않는다.
  - 판단 버퍼에서 버린 글 수를 적던 DB 표는 뒤의 릴리스에서 지운다.

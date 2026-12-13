### 운영자가 할 일

- **API·scheduler·reconciler·slack·egress-proxy 로그의 `session_id`, `turn_id`, `attempt_id`, `workspace_id`, `request_id`가 `fields` 아래에서 줄의 맨 위로 올라온다.** worker 줄은 이미 그 자리였으므로, 이제 한 세션의 줄은 어느 프로그램이든 `session_id` 하나로 모인다. `turn_id`는 늘 글자로 찍힌다. 새 env와 설정은 없다(JeongJaeSoon/werft#3344).
  - 고칠 검색: Datadog에서 `@fields.session_id`, `@fields.turn_id`, `@fields.attempt_id`, `@fields.workspace_id`, `@fields.request_id`로 저장한 검색·monitor·대시보드는 앞의 `fields.`를 빼고 `@session_id` 꼴로 고친다. 저장소의 `infra/datadog/definitions/log-facets.json`은 이 판에서 함께 고쳤다.
  - 오류로 넘긴 Error는 이제 줄 맨 위 `error`에 `kind`, `message`, `code`로 찍힌다(`LOG_LEVEL=debug`일 때만 `stack`). 지금까지 API 쪽 줄에서는 `fields.error`에 `code`만 남고 종류와 문장이 빠졌다. 값은 다른 칸과 같은 규칙으로 가려진다. 글자로 넘긴 오류는 지금처럼 `fields.error`에 남는다.
- **worker 줄의 상세 값이 이 판부터 `fields.*` 아래에 있어, `werft.checkpoint.*` 로그 metric 10개가 처음으로 값을 받고 checkpoint monitor가 처음 울릴 수 있다**(JeongJaeSoon/werft#3264). 저장소의 Datadog 정의(`log-metrics.json`)는 원래 `@fields.duration_ms` 같은 경로를 읽었지만, 지난 판까지 worker 줄은 그 값을 맨 위에 찍어 이 metric들이 비어 있었다. "checkpoint capture p95 > 20초" 같은 monitor의 임계는 문서가 첫 7일 조정용 초기값이라고 적은 값이다. 올린 뒤 처음 며칠은 울림을 보고 임계를 고친다.

### 운영자가 할 일

- **slack 역할도 수집기로 trace를 보낸다**(JeongJaeSoon/werft#3330). 켜는 조건은 api와 같다(`OTEL_TRACES_EXPORTER=otlp`). 서비스 이름은 `werft-slack`이고, 새 env와 새 설정은 없다.
  - release의 compose 파일과 chart는 api의 수집기 쪽 키와 테넌트 키를 같은 값으로 slack에도 넘긴다(chart는 `api.extraEnv`에서). 넘기는 키는 `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`, `OTEL_EXPORTER_OTLP_PROTOCOL`, `OTEL_EXPORTER_OTLP_HEADERS`, `OTEL_EXPORTER_OTLP_TRACES_HEADERS`, `OTEL_TRACES_SAMPLER`, `OTEL_TRACES_SAMPLER_ARG`, `TRACE_TENANT_HEADER`, `TRACE_TENANT_HEADERS_FILE`, `TRACE_INSTALL_TENANT`이다. 자기 Compose 파일로 slack을 띄우면 slack `environment`에 이 키들을 api와 같은 값으로 더한다. `OTEL_SERVICE_NAME`, `TRACE_INGEST_URL`, `TRACE_CONTENT_*`는 api만 읽는다.
  - `TRACE_TENANT_HEADERS_FILE`을 쓰면 그 파일을 slack 컨테이너에도 같은 경로로 마운트한다. 파일이 없거나 mode 600이 아니면 api가 기동하지 않는 것처럼 slack의 pass도 매번 실패하고, 실패가 이어지면 slack 역할이 끝난다. 다른 수집기 쪽 값이 틀려도 같다.
  - 수집기가 느리거나 닿지 않으면 pass 끝에서 2초까지만 기다린다. 그 pass의 span은 잃고, Slack 일은 그대로 돈다.
  - **망을 막은 설치는 slack → 수집기 길을 연다.** chart의 slack NetworkPolicy는 DNS, 443, DB 포트만 연다. 수집기가 다른 포트(예: 4318)에 있으면 그 길을 운영자의 NetworkPolicy로 더한다.
  - Slack 이벤트 하나를 처리하면 `werft.slack_event`, outbox 글 하나를 보내면 `werft.slack_delivery` span이 새 trace의 root로 생긴다(kind CONSUMER). `werft.slack_event`는 그 이벤트를 받은 API 요청 span을 link하고, 표본에 든 경우 그 이벤트로 생긴 turn은 앞으로 `werft.slack_event`를 link한다(지금까지는 API 요청 span). 속성은 워크스페이스·에이전트·세션 id와 처리 결과뿐이고, 글이나 토큰은 싣지 않는다.
  - 채널 권한 확인, 세션 자리 확인, 채널 멤버 읽기에서 부르는 Slack API는 그 아래 CLIENT span이 된다. outbox 글을 보내는 Slack 호출(chat.postMessage 등)과 이벤트 처리 안의 다른 Slack 호출에는 아직 CLIENT span이 없다. 바깥으로 `traceparent` 헤더를 보내지 않는다.

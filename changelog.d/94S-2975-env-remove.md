### 운영자가 할 일

- **egress proxy는 `WORKER_GATEWAY_URL` 없이 뜨지 않고, `EGRESS_ALLOWLIST`·`EGRESS_PRIVATE_ALLOWLIST`를 읽지 않는다**(JeongJaeSoon/werft#3488). worker가 API에 묻지 않고 닿는 곳은 `WORKER_GATEWAY_URL`의 host와 포트, 그리고 값이 있을 때 `TRACE_INGEST_URL`의 host와 포트뿐이다. 나머지 forward 연결은 워크스페이스의 허용 주소로만 열린다. migration은 없다([egress proxy가 forward 목록 둘을 버리는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress-proxy가-forward-목록-둘을-버리는-릴리스)).
  - 자기 Compose 파일로 egress proxy를 띄우는 설치는 그 `environment`에 `WORKER_GATEWAY_URL: ${WORKER_GATEWAY_URL:-http://api:3200}`과 `TRACE_INGEST_URL: ${TRACE_INGEST_URL:-}`을 더한다. release의 compose 파일과 chart는 이미 넘긴다.
  - OTLP 트레이스를 켠 설치는 따로 할 일이 없다. `EGRESS_PRIVATE_ALLOWLIST`에 넣어 열던 trace ingest는 proxy가 `TRACE_INGEST_URL`로 연다.
  - api가 시작할 때 `EGRESS_PRIVATE_ALLOWLIST`를 모든 워크스페이스의 사설 허용 주소로 한 번 옮긴다. 옮긴 행은 모든 에이전트에 걸리고 출처는 `env_import`다. worker gateway의 옛 compose 기본값과 trace ingest는 조용히 뺀다. `WORKER_GATEWAY_URL`이 가리키는 worker gateway 항목(Helm 옛 기본값 포함)은 설치 자신의 주소라 거절되어 경고에 순번으로 남는다. 콘솔이 사설 주소로 받지 않을 항목(package download host와 겹치는 것, credential route host 포함)은 옮기지 않고 로그에 몇 번째 항목인지만 남긴다. 다시 옮기지 않으므로 콘솔에서 지운 주소는 돌아오지 않는다. `EGRESS_ALLOWLIST`는 `v0.6.13`부터 migrate가 옮긴다.
  - api 로그에 `EGRESS_PRIVATE_ALLOWLIST … is no longer read; remove it`, migrate 로그에 `EGRESS_ALLOWLIST … is no longer read; remove it`이 나오면 옮긴 것이다. Compose env와 Helm `config.egress.allowlist`·`config.egress.privateAllowlist`에서 지운다.
  - forward 목록에만 있던 credential route upstream(Git 호스트·object store·provider)은 `EGRESS_CREDENTIAL_ALLOWLIST`(사설 주소는 `EGRESS_CREDENTIAL_PRIVATE_ALLOWLIST`)로 옮긴다. 이 판의 proxy는 credential 목록에 있는 것만 받는다.
  - api를 egress proxy보다 먼저 또는 함께 올린다. 사설 목록은 api가 시작할 때 옮기므로 그 전까지 옛 목록의 사설 주소는 거절된다. Kubernetes는 egress proxy를 먼저 올리므로 두 `helm upgrade` 사이에 그 주소가 거절된다.

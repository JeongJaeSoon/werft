### 운영자가 할 일

- **migrate가 `EGRESS_ALLOWLIST`를 한 번 모든 워크스페이스의 허용 주소로 옮긴다**(JeongJaeSoon/werft#3272). 옮긴 행은 워크스페이스 전체, `network: public`, `source: env_import`이고 행마다 `by: env_import` receipt가 남는다. 설치 설정에 남긴 표시로 다시 옮기지 않으므로 관리자가 뺀 행은 돌아오지 않는다. egress proxy는 이 릴리스에서도 `EGRESS_ALLOWLIST`를 읽어 열리는 주소는 올리기 전과 같다([`EGRESS_ALLOWLIST`를 허용 주소로 옮기는 릴리스](https://jeongjaesoon.github.io/werft/ko/run-server/self-hosting/upgrade-compose#egress_allowlist를-허용-주소로-옮기는-릴리스)).
  - release의 compose 파일과 chart는 migrate에 그 값을 넘긴다. 자기 Compose 파일로 migrate를 띄우면 migrate `environment`에 `EGRESS_ALLOWLIST: ${EGRESS_ALLOWLIST:-}`를 더한다.
  - `EGRESS_ALLOWLIST`에 있던 trace 수집기 주소는 허용 주소로 옮겨지지 않는다. `note:` 줄에 그 항목의 순번만 적는다. 그래서 release의 compose 파일과 chart는 migrate에 `OTEL_TRACES_EXPORTER`, `OTEL_EXPORTER_OTLP_ENDPOINT`, `OTEL_EXPORTER_OTLP_TRACES_ENDPOINT`도 api와 같은 값으로 넘긴다(chart는 `api.extraEnv`에서). 자기 Compose 파일이면 migrate에도 이 셋을 넘긴다.
  - 결과는 migrate 로그의 `note:` 줄로 본다. 워크스페이스가 없으면 옮기지 않고 첫 워크스페이스 뒤의 migrate가 옮긴다. 정확한 `host:port`가 아닌 항목은 옮기지 않고 순번만 적는다.
  - 다음 릴리스에서 egress proxy가 `EGRESS_ALLOWLIST`를 읽지 않는다. 그 전에 옮기지 않은 항목을 콘솔에서 더하거나 `EGRESS_PRIVATE_ALLOWLIST`로 옮기고, `EGRESS_ALLOWLIST`(Compose env, Helm `config.egress.allowlist`)를 지운다.
  - 스킬 관문의 "허용 목록에 없는 host" 경고는 그 스킬의 워크스페이스 허용 주소(워크스페이스 전체 행)와 `EGRESS_PRIVATE_ALLOWLIST`로 판정한다. 허용 주소에 trace 수집기 host를 더하면 `400 trace_collector_host`로 거절한다.
  - migration은 `0505` 하나이고 상수 기본값 칸을 더해 표를 다시 쓰지 않는다. 되돌리면 옮긴 행은 평범한 허용 주소로 남고 env도 그대로라 열리는 주소는 같다.

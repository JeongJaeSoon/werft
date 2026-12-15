### 운영자가 할 일

- **깨지는 업그레이드 안내: Datadog 로그의 `service` 값이 `api` → `werft-api`, `scheduler` → `werft-scheduler`, `reconciler` → `werft-reconciler`, `egress-proxy` → `werft-egress-proxy`로 바뀐다. 저장한 검색·대시보드·monitor의 `service:` 조건을 새 이름으로 고친다.**(JeongJaeSoon/werft#3405) 이제 모든 로그 줄의 맨 위 `level` 뒤에 프로세스 이름 `service`와 이미지의 Werft 판 `version`이 있다. 이름은 `werft-api`, `werft-metrics`, `werft-scheduler`, `werft-reconciler`, `werft-slack`, `werft-worker`, `werft-conversation-runtime`, `werft-egress-proxy`이고, 운영자 명령과 일회성 job은 모두 `werft-cli`, migrate 단계의 migration과 앱 DB 역할 준비는 `werft-migrate`다. Datadog은 JSON 로그의 `service` 속성을 service로 쓰므로, label이 없어 이미지 짧은 이름으로 모이던 컨테이너의 service도 바뀐다(아래 표). 새 env와 설정은 없다. 되돌리면 옛 이름으로 돌아간다.
- **고칠 검색**: 저장소의 `infra/datadog` 정의와 `infra/compose.datadog.yml`은 이 판에서 함께 고쳤다. 저장소 밖에 같은 값을 쓴 곳이 있으면 아래처럼 고친다.
  | 어디 | 지금 | 바꿀 값 |
  | --- | --- | --- |
  | compose label `com.datadoghq.tags.service`, `com.datadoghq.ad.logs`의 `service` | `api`, `scheduler`, `reconciler`, `egress-proxy` | `werft-api`, `werft-scheduler`, `werft-reconciler`, `werft-egress-proxy` |
  | `http_check.d/conf.yaml`의 tag | `service:api` | `service:werft-api` |
  | `monitors.json`의 tag | `service:api`, `service:scheduler`, `service:reconciler`, `service:egress-proxy`, `service:worker` | `service:werft-api`, `service:werft-scheduler`, `service:werft-reconciler`, `service:werft-egress-proxy`, `service:werft-worker` |
  | `log-pipeline.json`의 거르는 식 | `source:werft OR service:werft-worker` | `source:werft OR service:werft-*` |
  | `log-metrics.json`의 `service` tag로 묶은 대시보드·검색 | `api`, `scheduler`, `reconciler`, `egress-proxy` | `werft-api`, `werft-scheduler`, `werft-reconciler`, `werft-egress-proxy` |
  | control-host 이미지의 slack, metrics, maintenance 줄(label 없음) | `service:werft-control-host` | slack은 `service:werft-slack`, metrics는 `service:werft-metrics`, maintenance는 `service:werft-cli` |
  | conversation runtime 줄(label 없음, worker 이미지) | `service:werft-worker` | `service:werft-conversation-runtime` |
  | migrate 줄(새 이름, 전에는 줄에 `service`가 없어 출시 control-host 이미지의 짧은 이름으로 모임) | `service:werft-control-host` | `service:werft-migrate`(같은 컨테이너의 설정 옮기기와 첫 설정 seed는 `service:werft-cli`) |
- **`service:werft-worker` 검색**: 이제 session worker 줄만 잡고 conversation runtime 줄을 놓친다. 둘 다 보려면 `service:(werft-worker OR werft-conversation-runtime)`으로 찾는다.

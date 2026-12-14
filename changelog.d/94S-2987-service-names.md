### 운영자가 할 일

- **깨지는 업그레이드 안내: Datadog 로그의 `service` 값이 `api` → `werft-api`, `scheduler` → `werft-scheduler`, `reconciler` → `werft-reconciler`, `egress-proxy` → `werft-egress-proxy`로 바뀐다. 저장한 검색·대시보드·monitor의 `service:` 조건을 새 이름으로 고친다.**(JeongJaeSoon/werft#3405) 이제 모든 로그 줄의 맨 위 `level` 뒤에 프로세스 이름 `service`와 이미지의 Werft 판 `version`이 있다. 이름은 `werft-api`, `werft-metrics`, `werft-scheduler`, `werft-reconciler`, `werft-slack`, `werft-worker`, `werft-conversation-runtime`, `werft-egress-proxy`이고, 운영자 명령과 일회성 job은 모두 `werft-cli`다. 새 env와 설정은 없다. 되돌리면 옛 이름으로 돌아간다.
- **고칠 검색**: 저장소의 `infra/datadog` 정의와 `infra/compose.datadog.yml`은 이 판에서 함께 고쳤다. 저장소 밖에 같은 값을 쓴 곳이 있으면 아래처럼 고친다.
  | 어디 | 지금 | 바꿀 값 |
  | --- | --- | --- |
  | compose label `com.datadoghq.tags.service`, `com.datadoghq.ad.logs`의 `service` | `api`, `scheduler`, `reconciler`, `egress-proxy` | `werft-api`, `werft-scheduler`, `werft-reconciler`, `werft-egress-proxy` |
  | `http_check.d/conf.yaml`의 tag | `service:api` | `service:werft-api` |
  | `monitors.json`의 tag | `service:api`, `service:scheduler`, `service:reconciler`, `service:egress-proxy`, `service:worker` | `service:werft-api`, `service:werft-scheduler`, `service:werft-reconciler`, `service:werft-egress-proxy`, `service:werft-worker` |
  | `log-pipeline.json`의 거르는 식 | `source:werft OR service:werft-worker` | `source:werft OR service:werft-*` |
  | `log-metrics.json`의 `service` tag로 묶은 대시보드·검색 | `api`, `scheduler`, `reconciler`, `egress-proxy` | `werft-api`, `werft-scheduler`, `werft-reconciler`, `werft-egress-proxy` |

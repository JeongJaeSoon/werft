# CI check 목록

이 저장소의 CI가 무엇을 지키는지, 언제 도는지, 얼마 안에 끝나야 하는지를 한 곳에 적는다. workflow를 더하거나 필수 check를 바꾸는 변경은 이 문서의 표를 함께 고친다.

용어: **필수 check**는 main의 ruleset이 merge 전에 green을 요구하는 이름이다. **집계 job**은 다른 job들의 결과를 읽어 한 이름으로 판정하는 job이다. **gate**는 필수가 아니지만 정해진 동작을 지키는 workflow다.

게시만 하는 workflow(`pages.yml`, `ui-release.yml`, `ci-image-mirror.yml`, `ci-kind-node.yml`)와 `images.yml`의 게시 job은 이 문서가 다루지 않는다. `ci-kind-node.yml`은 그 파일이나 `.github/kind-node-crun/`을 바꾼 PR에서 build job만 돌고, 필수 check가 아니다.

`images.yml`의 `release-asserts` job은 릴리스 승인(`release-approve`) 앞에서 돈다. 이 job은 게시 전 이미지 두 개(control-host, worker)의 두 플랫폼 버전 label이 `CHANGELOG.md` 맨 위 판과 같은지 본다. 또 저장소가 참조하는 CI 미러 digest가 마지막 미러 run이 복사한 것과 같은지 본다. 릴리스를 내는 길은 [릴리스 PR](release-fragments.md#릴리스-내는-법)의 병합과, 그 뒤 멈춘 것을 main에서 손으로 다시 여는 run뿐이다. 둘 다 같은 검사와 같은 [승인](release-fragments.md#승인할-때)을 거치고, 사람 계정이 시작한 것만 나간다. 손으로 민 `v*` 태그는 아무 workflow도 시작하지 않는다.

## 단계

| 단계 | 도는 때 | 무엇 | 실행 시간 예산 (p90) |
| --- | --- | --- | --- |
| T0 빠른 필수 | 모든 PR과 main push | `gitleaks`, `supply-chain`, `changes`(계획) | 2분. `supply-chain`은 이미지를 빌드하면 10분 |
| T1 PR 필수 | 모든 PR. 네 이름은 늘 판정을 내고, 그 아래의 job은 바뀐 경로가 닿는 것만 돈다 | `check`, `integration`, `e2e`, `quickstart` | 아래 표 |
| T2 경로 한정 gate | 그 gate의 경로를 바꾼 PR | Worker compatibility, Install rehearsal | 각 workflow의 한도 |
| T3 main | main push | CI(같은 트리를 시험한 PR run이 있으면 재사용), 계획된 이미지와 chart 게시, 제품을 바꾼 push의 `agent-sdk-compat`. 실패한 CI·Images push run은 `main-failure.yml`이 이슈에 남긴다. D2 gate는 push마다 돌지 않고 매일 한 번 main head에서 돈다 | - |
| T4 릴리스와 야간 | 릴리스가 필요한 commit, schedule, 수동 dispatch | conformance와 릴리스용 push의 e2e·가이드·`workspace-quota`, 릴리스 gate, 야간 gate(D2 gate, K8s 검사 셋, Keycloak login), 취약점 재검사 | - |

T2와 T4의 gate는 PR의 merge를 막지 않는다. 실패가 어디에 남는지는 [필수가 아닌 gate](#필수가-아닌-gate)의 표에 있다.

## 3단 구성

| 단 | 이름 | 무엇 | 도는 때 |
| --- | --- | --- | --- |
| 1단 | `check` | 타입, lint, 정책·단위 시험, 문서, chart. `integration (<domain>)` job도 함께 기다린다 | 모든 PR, main push |
| 2단 | `integration` | 서비스가 붙는 시험, `e2e`, `quickstart`, 그리고 무거운 job(`k8s-smoke`, `ui-pack`, `compose-scenes`, `otel-ingest`, `web-e2e`, `web-snapshots`, `test-ops`). 뒤 티켓이 더하는 무거운 job도 여기에 둔다 | 모든 PR, main push. 무거운 job은 계획이 true일 때만 |
| 3단 | main, 야간, 릴리스 | conformance, `workspace-quota`, 릴리스 gate, 야간 gate | main push, schedule, 수동 dispatch |

VL 확인 worker는 job 하나만 필요하면 `gh workflow run ci.yml -f only=<job>`으로 돌린다. `only`에는 `check`, `integration`과 위 job 이름이 있고, `all`이 아닌 값은 나머지를 skip한다. `only` 없이 브랜치를 돌리면 PR과 같은 계획으로 돈다(아래 "브랜치의 수동 run"). schedule이나 `pull_request.paths`로 도는 workflow는 모두 `workflow_dispatch`가 있어야 하고, `tests/ci-dispatch-coverage.test.ts`가 이를 지킨다.

## 필수 check

ruleset의 필수 이름은 아래 여섯 개다. 이름은 그 job이 PR에서 내는 check 이름이다. `tests/ci-static-checks.test.ts`가 이 표의 이름이 표에 적힌 job의 이름과 같은지, PR에서 도는 workflow에 같은 이름의 job이 둘이 아닌지를 확인한다. 그 시험은 job의 `if`와 `paths`, matrix 값에서 오는 이름을 보지 않는다.

| 이름 | 내는 job | 지키는 것 | 도는 때 | 실행 시간 예산 (p90) / 한도 |
| --- | --- | --- | --- | --- |
| `gitleaks` | `gitleaks.yml` · `gitleaks` | 새 commit 범위에 secret이 없다. 범위 안 merge commit의 diff도 본다. 클라우드 agent의 commit처럼 로컬 hook을 거치지 않은 commit에는 이것이 유일한 secret 검사다. 그 뒤에 PR의 [변경 기록](#변경-기록)도 본다 | 모든 PR, 본문을 고칠 때도, main push | 2분 / 10분 |
| `supply-chain` | `images.yml` · `supply-chain` | 이미지 빌드가 계획됐으면 그 빌드가 끝났다. 빌드한 이미지와 npm 의존성에 고칠 수 있는 high·critical 취약점이 없다. 예외 항목마다 이유와 만료일이 있고, `path`를 적은 항목은 이미지의 그 자리에만 듣는다. 빌드나 scan이 실패하거나 결과가 없으면 실패다. PR과 main push에서 경고로 지나가는 것은 advisory 쪽 장애로 답을 얻지 못한 scan이다. 이미지에 들어가는 것을 바꾸지 않은 PR은 npm 감사가 찾은 취약점도 경고로 지나간다. 그 PR이 만든 것이 아니기 때문이고, main push와 릴리스는 막히며 매일의 검사가 이슈로 알린다 | 모든 PR, main push, 릴리스 tag, 매일 03:17 UTC. 이미지에 들어가는 것을 바꾸지 않은 변경은 npm 감사만 한다. 무엇이 들어가는지는 `images.yml` `plan`의 경로 목록이 정하고, Dockerfile이 가져오는 파일이 빠지면 `tests/supply-chain.test.ts`가 실패한다 | 10분 / 빌드 30분, 판정 10분 |
| `check` | `ci.yml` · `check` | 집계. 타입, lint, 정책 시험, 문서 사이트, chart ([구성원](#check의-구성원)) | 모든 PR, main push | 구성원 표 / 2분 |
| `integration` | `ci.yml` · `integration` | 집계. 서비스가 붙는 시험 전체와 `e2e`, `quickstart`, conformance, `k8s-smoke`, `ui-pack`, `compose-scenes`, `otel-ingest`, `web-e2e`, `web-snapshots`, `test-ops` ([구성원](#integration의-구성원)) | 모든 PR, main push | 구성원 표 / 2분 |
| `e2e` | `ci.yml` · `e2e-gate` | compose 스택에서 세션 한 바퀴가 돈다(`tests/e2e/run.sh`). 판정은 `e2e (scenario)` job의 결과다 | 판정은 모든 PR과 main push. 시나리오 job은 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), `only=e2e`나 `everything=true`를 준 수동 실행에서 돈다 | 9분 / 시나리오 30분, 판정 2분 |
| `quickstart` | `ci.yml` · `quickstart-gate` | `docs/quickstart.md`, 문서 사이트의 첫 세션 안내(`getting-started/quickstart.mdx`), API 가이드의 명령이 적힌 대로 돈다. 판정은 `quickstart (guides)` job의 결과다 | 판정은 모든 PR과 main push. 가이드 job은 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), `only=quickstart`나 `everything=true`를 준 수동 실행에서 돈다 | 8분 / 가이드 30분, 판정 2분 |

집계 job과 판정 job이 통과로 보는 것은 둘뿐이다. 계획된 job이 성공했거나, 계획에 없어서 생략됐다. 계획된 job이 skipped나 cancelled로 끝나면 실패다.

- PR의 검사는 base가 `main`일 때만 돈다(`pull_request: branches: [main]`). feature branch로 가는 작은 PR은 CI를 기다리지 않고 차례로 병합하고, 전체 검증은 main으로 가는 PR에서 한 번 한다. 모든 PR에서 도는 것은 `gitleaks`뿐이다. base를 `main`으로 바꿔도 CI는 저절로 돌지 않는다. 새 push를 하거나 PR을 닫았다가 다시 연다. 그때까지는 필수 검사가 없어 병합이 막힌다. 제목 수정에도 전체가 돌게 되므로 `edited` 이벤트는 본문을 읽는 검사에만 둔다. workflow는 PR 쪽 파일로 돌므로, 이 규칙 전에 갈라진 branch는 `main`을 받아야 적용된다.
- 문서만 바꾼 PR은 시험과 제품 job을 계획하지 않는다. 루트 `CHANGELOG.md`는 PR에서만 문서로 센다(main push는 새 릴리스 heading이 릴리스를 시작하므로 전체 계획이다). 사이트 내용을 바꿨으면 `docs`가 돈다.
- main push가 같은 트리를 시험한 PR run을 찾으면 그 run을 재사용하고 아래 job들을 생략한다(`.github/scripts/ci-reuse.sh`). 같은 트리인지는 PR run의 `changes` job이 step 이름(`Tested tree <sha>`)에 적은, 실제로 checkout한 merge commit의 트리로 본다. PR head가 main 뒤에 있어도 그 run이 병합 직전의 main 위에서 시험했다면 트리가 같아 재사용한다. 병합 사이에 main이 움직여 트리가 다르거나 기록이 없으면 재사용하지 않고 전부 돈다. 그 조합은 main 위에서 처음 만나기 때문이다. 판단에 쓴 값(PR 번호, PR run id, head sha, 병합 트리와 시험한 트리 해시)은 main push run의 `changes` job 로그에 `ci-reuse:` 한 줄로 남는다. `helm-chart`, `k8s-smoke`, `ui-pack`은 하나씩 본다. 같은 트리의 PR run에서 통과한 독립 job은 통합 묶음을 재실행하더라도 재사용한다. `e2e (scenario)`, 가이드, `workspace-quota`는 야간·릴리스·수동 실행에서 확인한다. e2e나 가이드가 실패하면 그 판정(`e2e`, `quickstart`)이 빨강이 되고, 그 판정을 읽는 `integration`과 run도 빨강이 된다. `workspace-quota`가 실패하면 `check`와 run이 빨강이 된다(`check`는 e2e·가이드 판정을 기다리지 않는다). 어느 쪽이든 `main-failure.yml`이 이슈를 연다. 릴리스가 필요한 push(conformance를 계획한 push)는 재사용하지 않는다. 릴리스 gate가 그 commit의 push·수동 run에서 e2e, 가이드, `workspace-quota`가 통과했는지 읽기 때문이다.
- 각 `is_*_path` 목록은 `tests/ci-plan.test.ts`가 지킨다. job의 파일과 그 step이 적은 경로에서 import, 상대 경로 문자열, 셸 스크립트가 적은 경로를 따라가서 닿은 경로가 목록에 없으면 실패한다.
- 경로마다 어느 `is_*_path`가 받는지는 `tests/ci-plan.paths.test.ts`의 표가 지킨다. `ci-plan.sh`의 `is_*` 함수를 git 없이 bash 한 번으로 부르고, 표에 없는 함수가 있거나 경로가 표에 적은 것과 다른 함수에 받히면 실패한다.
- 어느 목록도 분류하지 않은 경로(새 최상위 디렉터리, 루트의 문서 아닌 파일), `ci.yml`, 모든 `package.json`을 바꾼 PR은 조건부 job을 다 돌린다. 다른 workflow 파일은 조건부 job이 읽지 않으므로 그 job들을 부르지 않는다. integration 묶음은 어느 workflow를 바꿔도 전부 돈다.
- PR에 새로 push하면 그 PR의 앞 run은 PR에서 도는 모든 workflow에서 취소된다. main push와 릴리스 run은 서로 취소하지 않는다. `tests/ci-concurrency.test.ts`가 workflow마다 지킨다.
- 브랜치의 수동 run(`gh workflow run ci.yml --ref <branch>`)은 그 branch의 PR이 돌릴 것만 돌린다. `ci-plan.sh`가 main에서 갈라진 commit과 견줘 PR과 같은 규칙으로 계획하고, 그 결과를 `planned_as`로 낸다. 갈라진 commit을 알 수 없으면 전부 돈다. `-f everything=true`를 주면 e2e, 가이드, conformance, `workspace-quota`까지 모두 돈다. main과 tag의 수동 run, `only`로 고른 job은 전과 같이 계획과 상관없이 돈다. 릴리스 gate는 run의 결과가 아니라 job마다 시험 step이 통과했는지를 읽으므로, 좁게 계획한 run은 그 job의 근거가 되지 않는다. `migration-order`와 `baseline-ratchet`은 PR에서만 돌므로 수동 run은 PR의 검사를 대신하지 못한다. 아래 표의 "도는 때"는 PR과 main push 기준이다.

`e2e`와 `quickstart`는 이 workflow의 job이 낸다. API로 만든 check run은 그 commit의 가장 오래된 check suite에 붙어서, 다른 workflow가 다시 돌면 merge 판정에서 빠진다.

### 변경 기록

제품 코드(`apps`, `packages`, `deploy`, `infra`와 단일 서버 묶음에 드는 스크립트. 시험과 문서는 빼고)를 바꾸는 PR은 [변경 기록 조각](../../changelog.d/README.md)을 새로 더하거나 본문에 `변경 기록: 없음 (까닭)`이 있어야 한다. HTML 주석 안은 세지 않는다. dependabot과 릴리스 PR(`release/next`)만 예외다. `gitleaks`가 비밀 값을 다 본 뒤의 단계가 본다(`.github/scripts/changelog-fragment.ts`).

### check의 구성원

| job | 지키는 것 | 도는 때 | 실행 시간 예산 (p90) / 한도 |
| --- | --- | --- | --- |
| `changes` | 바뀐 경로로 이 run의 계획을 낸다. PR은 checkout한 merge의 두 번째 부모가 PR head이면 첫 부모(그때의 main)와 diff하고, 아니면 전체 검증을 한다. 읽을 수 없는 base는 PR을 실패시킨다 | 항상 | 1분 / 3분 |
| `check (static)` | `bun run lint`, 제3자 고지 파일이 lockfile과 맞는다, 가져온 UI의 이름이 제 폴더 밖에 없다. PR이면 API에 더한 것, 바뀐 것, 뺀 것과 부르는 쪽이 깨질 수 있는 변화를 알림과 run 요약에 보인다(`api-changes.ts`, 실패시키지 않는다) | 모든 PR. 재사용하지 않은 main push | 2분 / 9분 |
| `typecheck (shard 1/2)`, `typecheck (shard 2/2)` | `bun run typecheck`. PR은 바뀐 패키지와 그것에 의존하는 패키지만(`changed.ts typecheck`). 대상 전체를 러너 하나에 담으면 제한 시간에 걸려, `--shard`가 대상을 하나씩 번갈아 나눈다 | `check (static)`과 같다 | 6분 / 9분 |
| `baseline-ratchet` | `tests/architecture.baseline.ts`의 목록이 PR이 병합될 main보다 커지지 않았다. `lineCap`에 있는 파일은 min(적힌 값, 그 main에서 잰 줄 수)를 넘지 않았다. 파일이 줄어도 `lineCap`은 고치지 않아도 된다. 커졌으면 PR에 `baseline-grows` label이 있어야 지나간다. label은 돌 때 읽으므로, label을 붙인 뒤 `gh run rerun <run id> --failed`로 이 job과 `check`만 다시 돌린다. 이 job은 병합이 만들 릴리스도 본다. 릴리스 제목을 더하면서 조각을 남기는 PR은 실패하고, 릴리스를 만드는 PR은 main에서 만든 릴리스 PR과 글자까지 같아야 하며 번호와 "병합 전 확인"이 채워져 있어야 한다. 이 둘은 PR의 파일이 아니라 병합될 main의 스크립트가 판정한다. "태그 전 확인"은 병합한 뒤 `release-approve`가 본다 | 모든 PR. PR이 아닌 run에서는 돌지 않고, `check`는 PR에서 이 job의 성공만, 그 밖에서는 생략만 받는다 | 1분 / 3분 |
| `migration-order` | PR을 job이 도는 때의 main에 merge한 결과에서, migration이 어느 차례로 돌아도 같은 schema가 되고, 그것이 `schema.ts`와 같고, 직전 릴리스의 행을 잃지 않는다([DB를 바꾸는 PR](#db를-바꾸는-pr)) | 모든 PR과 main push. migration을 더하지 않는 PR과, 마지막 릴리스 뒤에 들어온 migration이 없는 push에서는 시험할 것이 없어 바로 끝난다. main push에서는 그 migration들을 들어온 차례대로 다시 본다. 같은 tree를 PR이 시험했어도 건너뛰지 않는다. main에 migration이 들어오면 `migration-recheck.yml`이 PR의 것을 다시 돌린다. `check`는 두 곳 모두에서 성공만 받는다. migration 열 개를 더하는 변경에서 시험은 20초, job은 1분 남짓 걸렸다(2026-12-25) | 2분 / 15분 |
| `docs-checks` | `tests/`의 저장소 정책·문서 시험과, `tests/` 밖에서 문서 쪽을 읽는 단위 시험과, `CHANGELOG.md`를 읽는 `packages/db/src/migration-safety.test.ts`(`--pages`에는 없다). 파일 목록(`unit-part.ts docs`)을 `--slice` 셋(`module-load`, 오래 걸리는 파일을 모은 `slow`, 나머지 `rest`)으로 나눠 job 셋에서 돌린다. 한 job으로는 run 51937706240에서 20분 제한에 걸렸고(시험 1,195초), 그 run의 파일 시간으로는 slice마다 6~7분이다 | 문서만 바꾼 PR과 push. 코드와 `apps/docs/content`의 문서 페이지를 함께 바꾼 PR은 정책 시험(`tests/`)을 빼고 페이지를 읽는 단위 시험 셋만(`unit-part.ts docs --pages`, 1분 안). 이 PR의 integration domain과 묶음이 그 시험을 고르지 못하는 경우가 있어서다. `ci-plan.sh`가 내는 `docs_pages`로 정하고, main push는 모든 domain이 돌아 따로 더하지 않는다 | 14분 / 20분 |
| `release-docs` | 조각을 릴리스 PR과 같은 방법으로 모은 뒤에도 `docs-checks`의 `rest` 시험이 통과한다. 모은 글에서만 생기는 문제를 릴리스 PR 전에 알린다. 이 job을 기다리는 필수 check는 없다 | main의 전체 수동 run(`gh workflow run ci.yml --ref main -f only=all`)만. PR과 push에서는 돌지 않는다 | - / 20분 |
| `check (<묶음>)` | `surface` domain이 맡지 않는 시험을 아홉 묶음으로(`unit: packages`, `unit: db`, `unit: db sessions, conversations, scheduler`, `unit: worker, web`, `unit: control Slack`, `unit: control API`, `unit: other apps`, `unit: slow tests`, `unit: tests`). 묶음은 바뀐 경로가 닿는 domain의 시험 파일이 든 것만 돈다. 이 선택은 integration domain을 고르는 `integration-jobs.ts select`를 그대로 쓴다. web 경로만 바뀌면 `db`·`sessions` domain에 닿지 않아 두 db 묶음은 돌지 않는다. 바뀐 경로를 읽지 못하면 모든 묶음이 돈다. main push는 묶음을 고르지 않고 다 돈다. 패키지 시험이 import 없이 `apps/`나 저장소 루트를 훑으면 이 선택이 못 보므로 그런 시험은 `tests/`에 둔다 | web console만 바꾼 PR과 push, `only: check`로 손으로 돌린 run(묶음을 고르지 않고 다 돈다) | 11분 / 20분 |
| `integration (<domain>)` | [integration의 구성원](#integration의-구성원)과 같은 job이다. `check`도 읽는다 | 아래 | 아래 |
| `docs` | 문서 사이트가 빌드되고 self-hosting URL 규칙을 지킨다. 그 빌드로 Pages에 올릴 사이트의 구조와 크기 예산도 본다(따로 있던 `pages` job은 20초 안팎이라 이 job의 step으로 옮겼다) | PR에서만. 사이트가 빌드에 쓰는 경로(`ci-plan.sh`의 `is_site_path`)나 사이트 내용을 바꿨을 때 | 3분 / 10분 |
| `workspace-quota` | quota가 되는 daemon에서 workspace 시험 | `docker` domain을 계획한 릴리스용 push, `only=workspace-quota`나 `everything=true`를 준 수동 실행. `daily-suites.yml`이 main head에서 하루 한 번 확인한다 | 3분 / 15분 |
| `helm-chart` | `helm lint`, render 검사, kubeconform | chart 검사가 쓰는 경로(`is_helm_path`)를 바꾼 PR. 재사용하지 않은 main push | 1분 / 10분 |

### integration의 구성원

무거운 job(`k8s-smoke`와 `k8s-smoke-levels`, `ui-pack`, `compose-scenes`, `otel-ingest`, `web-e2e`, `web-snapshots`, `test-ops`)은 `check`가 아니라 `integration`이 기다린다. `integration`의 `heavy-results` 단계가 `changes`의 계획과 대조한다. 계획이 true인 job은 `success`여야 하고, false이거나 dispatch `only`가 그 job이 아니면 `skipped`여야 한다. 돌아야 하는데 skip된 job, cancelled, failure는 실패다. 새 무거운 job은 그 단계의 jq 표에 한 줄 더한다.

| job | 지키는 것 | 도는 때 | 실행 시간 예산 (p90) / 한도 |
| --- | --- | --- | --- |
| `integration (<domain>)` 또는 `integration (<domain> i/N)` | 그 domain의 시험 파일 전부. junit을 읽어, 맡은 파일이 모두 돌았고 선언된 skip만 건너뛰었는지 확인한다 | 문서만 바꾼 변경은 없음. web console만 바꾼 변경은 `surface`. 그 밖의 PR은 바뀐 경로가 닿는 시험 파일이 든 domain(아래). 그런 domain이 없으면 없음. main push는 전부 | 6분 / 15분 |
| `e2e` (`e2e-gate`) | 위 표 | 위 표 | 위 표 |
| `quickstart` (`quickstart-gate`) | 위 표 | 위 표 | 위 표 |
| `k8s-smoke` | kind에 chart를 설치하고 install, session, reclaim, audit-export, egress, upgrade, contract 단계를 지난다 | `deploy/` 아래, 실행 backend, scheduler, kind가 쓰는 stand-in, Dockerfile, lockfile, CI 계획 파일을 바꾼 PR. main push는 언제나(같은 트리의 PR run에서 통과했으면 재사용). chart 게시를 계획하는 `images.yml`의 목록은 `.github/scripts/ci-plan.sh`의 `is_k8s_path`, `is_publish_path` | 9분 / 30분 |
| `k8s-smoke-levels` | kind에 chart를 설치하고 기본 격리 수준의 단계를 지난다. node에 handler가 없는 RuntimeClass를 고르면 upgrade가 까닭을 말하고 실패한다. 가장 높은 수준의 RuntimeClass Pod에도 worker NetworkPolicy가 걸린다. Docker namespace의 admission 규칙이 실제 API 서버에서 거절하고, VM runtime이 없으면 Docker 문이 닫힌다. `k8s-smoke`와 한 job의 두 matrix 칸이고 계획은 따로다 | chart와 kind 설치 스크립트, 격리 점검, Kubernetes 실행 backend, scheduler, 격리 수준을 정하는 코드를 바꾼 PR(`is_k8s_levels_path`). 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), 수동 `only=k8s-smoke`(두 칸이 함께 돈다) | 14분 / 30분 |
| `ui-pack` | UI 패키지의 tarball 내용, 빈 앱에서의 설치·타입·빌드·렌더 | UI 패키지가 쓰는 경로(`is_ui_pack_path`)를 바꾼 PR. 재사용하지 않은 main push | 2분 / 10분 |
| `compose-scenes` | compose 스택(fake model)에서 세 가지를 본다. 세션을 멈췄다 재개하면 API와 DB 상태가 단계마다 맞고, 재개한 worker가 첫 턴의 workspace에서 턴을 끝낸다. egress proxy가 사설 주소(169.254.169.254, 10.0.0.1)를 403으로 거절하고 allowlist의 host는 통과시킨다. 스택을 내린 뒤 그 project의 container·network·volume이 0개이고 `scripts/verify/teardown.test.sh`가 통과한다. 로컬 실행은 장면만이면 `tests/e2e/run.sh --compose-scenes`, 정리 점검까지면 `E2E_OUT=<dir> tests/compose-scenes/run.sh` | 장면이 지키는 코드를 바꾼 PR(`is_compose_scenes_path`). egress-proxy와 사설 주소를 가르는 코드, workspace를 저장하고 이어받는 코드(worker, `packages/storage`, checkpoint, worker gateway, 멈춤과 재개), scheduler와 local Docker 실행 adapter, `infra/compose*.yml`, 정리 스크립트, 장면과 e2e 드라이버다. 시험 파일, conversation runtime, `ci.yml`, `bun.lock`만 바꾼 PR에서는 돌지 않는다. 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), 수동 `only=compose-scenes` | 4분(약 3.6분) / 20분 |
| `web-e2e (phone)`, `web-e2e (steady)`, `web-e2e (settings)` | 세 부분이 함께 돈다. `phone`은 `phone`, `sizes`, `new-version`을, `steady`는 `steady`, `frame`, `console`, `one-browser`를, `settings`는 `setting-rows`를 맡고, 새 시험 파일은 `ci.yml`의 한 부분에 이름을 더한다. 한 부분이라도 실패하거나 취소되면 `integration`이 실패한다. 브라우저는 `bun test`를 한 번 돌릴 때 하나만 켜고 시험마다 새 context를 연다(`tests/web-e2e/harness.ts`). 로컬에서도 같은 headless shell을 쓰며, 없으면 `bunx playwright-core install chromium-headless-shell`로 한 번 받는다. 빌드한 콘솔을 데모 fixture로 띄워 실제 브라우저(Chrome for Testing headless shell, sha256 고정)에서 일곱 장면을 본다. 두 탭이 한 구성원을 바꾸면 뒤의 탭이 409로 먼저 바뀌었다는 안내를 받는다. 401이면 로그인으로 보낸다. 500이면 무엇이 실패했는지 말하고 재시도가 다시 읽는다. 끊긴 연결은 재시도를 내놓고 그 재시도가 성공한다. 확인 버튼을 두 번 눌러도 요청은 하나다. 새 대화, 새 세션, 세션, 개인 대화의 입력칸에서 파일을 고르고, 끌어다 놓고, 붙여 넣어 보낸다(1440, 390). 주요 화면에 baseline 밖의 axe WCAG A·AA 위반이 없다. 그 밖에 `phone.web.ts`는 휴대폰 폭에서 줄의 모양과 누를 자리를, `sizes.web.ts`는 세 폭(390, 820, 1440)에서 공용 부품의 높이와 누를 자리와 움직임을, `steady.web.ts`는 누르는 동안과 거절된 뒤에 버튼이 움직이지 않고 이유가 그 곁에 나오는지를, `new-version.web.ts`는 콘솔을 열어 둔 채 서버가 올라갈 때(옛 서버와 새 서버가 섞여 답할 때 포함) 알리는 한 줄을, `frame.web.ts`는 메뉴 표의 모든 화면에서 제목과 첫 내용의 자리와 줄의 높이가 같은지, 다시 불러오지 않고 메뉴를 옮겨 다닐 때 제목 줄에 지금 화면의 것만 있는지를, `setting-rows.web.ts`는 모든 화면의 설정 줄이 여섯 폭(360~2560)과 세 언어에서 높이가 같은지, 설정마다 줄이 정해진 화면에 하나씩 있는지, 휴대폰에서 줄을 한 번 눌러 PC에서 하는 일을 모두 할 수 있는지를 본다. 실패하면 trace를 artifact `web-e2e-traces-<부분>`으로 올린다. 손으로는 `gh workflow run ci.yml -f only=web-e2e`로 돌리고, 로컬에서는 `bun run --cwd apps/web build` 뒤 `bun test ./tests/web-e2e/console.web.ts`(다른 파일도 이름으로) | 콘솔이나 UI 부품의 파일(`apps/web`, `packages/ui`, `packages/react`)이나 이 시험(`tests/web-e2e`, `tests/web-snapshots`)을 바꾼 PR(`is_web_path`). `packages/contracts`, `packages/core`, `packages/client`, `ci.yml`, `bun.lock`만 바꾼 PR에서는 돌지 않는다. 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), 수동 `only=web-e2e` | 부분마다 5~10분 / 15분 |
| `otel-ingest` | compose 스택에서 api가 내보내는 collector를 읽는다. 세션 worker의 span이 ingest listener를 거쳐 collector에 닿는다. conversation runtime 길은 그 turn의 lease와 살아 있는 runtime token일 때만 span을 받는다. 장면은 runtime이 시작할 때처럼 Compose 등록 socket으로 등록해 받은 token으로 turn을 lease한다. 남의 lease와 lease가 없는 등록 runtime은 403, 회수한 token은 401이고, 거절한 span은 collector에 하나도 닿지 않는다. 기록은 artifact `otel-ingest-record`로 올린다. 손으로는 `gh workflow run ci.yml -f only=otel-ingest`로 돌리고, 로컬에서는 `tests/e2e/run.sh --otel-ingest` | PR에서는 돌지 않는다. 회수한 token의 401은 PR에서 `apps/control-host/src/api/tracing-startup.test.ts`가, 남의 lease의 403은 `apps/control-host/src/ingest/listener.test.ts`가 지킨다. 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), 수동 `only=otel-ingest` | 4분(약 3.3분) / 15분 |
| `web-snapshots` | 데모 콘솔의 주요 화면 넷(home, agents, settings-workspace, settings-model-connections)을 세 폭(1440, 2560, 390)과 세 언어(ko, en, ja)로 찍어 `tests/web-snapshots/baseline/`의 36장과 비교한다. 설정의 입력칸은 종류를 모두 모은 화면(`packages/ui`의 갤러리)을 1440, 820, 390에서 찍어 폭을 재고 3장과 비교한다. 데모 fixture에 없는 화면 열둘은 그림 비교 없이 가로 스크롤과 breadcrumb 단언만 받는다. 어느 화면도 가로로 스크롤되지 않고, 설정 화면의 breadcrumb x가 같으며, home 채널이 없는 agent의 Slack 탭이 맞다. 실패하면 찍은 그림과 차이 그림을 artifact `web-snapshots-diff`로 올린다. 손으로는 `gh workflow run ci.yml -f only=web-snapshots`로 돌리고, 로컬에서는 `bun run --cwd apps/web build` 뒤 `bun test ./tests/web-snapshots/snapshots.web.ts`. 기준 그림을 바꾸려면 실패한 run의 `web-snapshots-diff`에 있는 `actual/`을 `tests/web-snapshots/baseline/` 위에 덮어쓰고, worker가 아닌 확인자(VL)가 본 뒤에 커밋한다. PR의 run이 이미 찍은 그림이라 따로 띄울 run은 없다 | `web-e2e`와 같다(`is_web_path`, 릴리스용 push, `daily-suites.yml`). 수동 `only=web-snapshots` | 6분(약 5.4분) / 15분 |
| `test-ops` | 단일 서버 설치 스크립트의 시험(`tests/test-ops.test.ts`)이 실제 PostgreSQL과 LocalStack에서 통과한다. 건너뛴 시험이 하나라도 있으면 실패다. 이 파일은 domain에도 `check (<묶음>)`에도 들지 않는다(`test-files.ts`의 `OWN_JOB_FILES`). 로컬에서는 `bun test ./tests/test-ops.test.ts`이고, 두 서비스가 없으면 그것을 쓰는 일곱 시험은 건너뛴다 | 설치 스크립트와 그것이 읽는 설정, 이 시험을 바꾼 PR(`is_test_ops_path`). 그것이 쓰는 `packages/`나 `bun.lock`만 바꾼 PR에서는 돌지 않는다. 릴리스용 push, 하루 한 번 main head의 수동 run(`daily-suites.yml`), 수동 `only=test-ops` | 5분 / 15분 |
| `conformance (<engine>)` | 엔진 셋의 conformance suite | PR에서는 돌지 않는다. 릴리스가 필요한 main push(릴리스 여부를 읽지 못한 push도), `only=conformance`나 `everything=true`를 준 수동 run, 하루 한 번 main head의 수동 run(`daily-suites.yml`) | - / 30분 |

`bun test`는 프로세스마다 임시 폴더 하나를 만들어 `os.tmpdir()`가 그곳을 가리키게 하고 끝나면 지우므로(`tests/support/temp-root.ts`), 시험은 `/tmp`를 직접 적지 않고 `os.tmpdir()`를 쓴다. 강제 종료로 남은 것은 다음 실행이 치운다. 만든 프로세스가 끝난 것이 확실하지 않으면 남긴다.

domain과 그 서비스는 `.github/integration-domains.yml`에 한 번 적는다.

PR은 바뀐 경로가 닿는 시험 파일이 하나라도 든 domain만 돌린다(`select-observe.ts select`). 고른 domain 안에서는 그 domain의 시험 파일이 모두 돈다.

예외는 제품 코드(`apps/`(`apps/docs/` 빼고), `packages/`, `infra/`의 시험 아닌 파일)를 하나도 바꾸지 않은 PR이다. 닿는 시험 파일이 전체의 절반 이하면 그 파일만 돌고, domain의 shard 수는 그 파일의 무게만큼 줄며, 파일이 없는 domain은 job을 띄우지 않는다. `changes` job의 step `Domains narrowed to the files the changes reach`가 남는다. 이렇게 좁힌 run은 domain 전체를 통과한 것이 아니므로 main push가 재사용하지 않는다. 권한, 세션 격리, 비밀, migration은 제품 코드라 좁히지 않고, `.github/`, 루트 파일, 의존성을 바꾼 PR도 모든 domain을 그대로 돈다.

- 시험 파일마다 import와 경로 문자열을 따라가서 닿는 파일을 구한다(`.github/scripts/reach.ts`). 바뀐 경로에 닿는 시험 파일, `policy`의 시험 파일, `reads_tree`에 적은 시험 파일이 새 목록이다. `bunfig.toml`의 preload가 닿는 경로가 바뀌면 모든 시험 파일이 목록에 든다.
- 파일이 자기 자리를 기준으로 적은 경로도 따라간다(`ownPaths`): `join(import.meta.dir, "__fixtures__/proc-net", name)`, `` `${import.meta.dir}/../migrations` ``, `new URL("./testing/x.ts", import.meta.url)`, 그런 경로를 담은 const. 리터럴 조각까지가 가리키는 곳에 닿고, 그 뒤에 계산한 조각이 붙으면 그 디렉터리 전체에 닿는다. 자기 디렉터리를 그대로 넘기면(`readdir(import.meta.dir)`) 그 디렉터리 전체에 닿는다.
- `reads_tree`는 import 없이 저장소 트리를 나열해 읽는 시험 파일(`git ls-files`, 재귀 `readdir`, glob)과, 자기 디렉터리(또는 그 위)에 리터럴이 아닌 조각을 바로 붙여 읽는 시험 파일(`join(import.meta.dir, file)`)이다. 바뀐 경로를 따라가서는 찾을 수 없어서 늘 목록에 든다. `tests/select-observe.test.ts`가 시험 파일의 그런 호출을 찾아, `reads_tree`나 `policy`에 없으면 실패한다. 자기 자리 기준 리터럴 경로가 그 시험 파일에 닿지 않아도 실패한다. 자기가 만든 임시 디렉터리만 나열하는 파일은 그 시험의 `NOT_THE_CHECKOUT`에 까닭과 함께 따로 적는다. 그 목록은 한 리터럴이고, 까닭이 비거나 지킴 호출이 그 상수를 그대로 받지 않으면(펼치기, 계산, 파일 읽기) 시험이 실패한다.
- `always_with` 묶음은 `when`에 적은 경로 아래가 바뀌면 닿든 말든 그 `files`를 목록에 넣는다. 선언 규칙도 그 파일이 든 domain을 고른다. 지금은 "pg concurrency" 하나다. `packages/db/`나 `apps/control-host/src/`를 바꾼 PR에서 advisory lock, `FOR UPDATE`, 동시 켜기, scheduler claim과 그 DB 시계를 실제 PostgreSQL로 보는 시험이 늘 돈다. import는 한 store를 바꾼 변경이 다른 store의 잠금 순서를 깨는 것을 따라가지 못한다. 묶음 파일이 어느 domain에도 없으면 고르기가 실패한다.
- 목록에 든 domain이 없으면 integration job을 띄우지 않고, `integration`과 `check`가 "건너뜀"으로 판정한다. 그 판정은 PR에서 `domains`가 `[]`일 때만 통과한다.
- 일부 domain만 돈 run에서 `integration`은 `integration: planned domains passed (db, sessions)`와 `not selected: storage, egress`를 낸다. 모든 domain이 돈 run은 `integration: all domains passed`다.
- 지운 경로는 따라갈 수 없어서 아래의 선언 규칙으로 domain을 고른다. 새 계산이 실패하면(설치 실패 포함) `::warning::`을 내고 선언 규칙(`integration-jobs.ts select`)으로 고른다. main push는 전부 돌고, 같은 diff의 PR이 고를 domain(`selected`)을 같은 함수로 구해 `ci-reuse.sh`에 넘긴다.
- `.github/` 아래나 CI 핵심 경로를 바꾼 PR은 계산 없이 모든 domain을 돈다.

선언 규칙(`integration-jobs.ts select`)은 이렇다.

- domain은 자기 `paths`나 `inputs` 아래의 경로가 바뀌면 돈다. `shared` 아래의 경로가 바뀌면 모든 domain이 돈다.
- `inputs`와 `shared`는 그 domain의 시험 파일이 닿는 곳을 workspace 패키지 단위로 적는다. `tests/ci-plan.declaration.test.ts`가 시험 파일과 `bunfig.toml`의 preload에서 시작해 따라간다. 따라가는 것은 import, 상대 경로 문자열, 저장소 root 기준 경로 문자열, 그리고 저장소를 `/app`에 마운트한 컨테이너가 import하거나 실행하는 `/app/<경로>`다. 닿은 경로가 그 domain을 고르지 않으면 실패한다. preload가 모든 시험 프로세스에 `@werft-ai/ui`를 싣기 때문에 `packages/ui/`는 `shared`에 있다.
- `workspace-quota`가 돌리는 시험 파일 두 개는 바뀌면 제품 입력으로 본다. 그 시험의 quota 갈래는 이 job에서만 돈다.
- 다음 경로가 바뀌면 모든 integration domain이 돈다: `.github/` 아래, lockfile, `scripts/bun-install.sh`, `package.json`, 루트의 문서 아닌 파일, `packages/contracts/`, `packages/db/migrations/`, 어느 목록도 분류하지 않은 디렉터리. 루트 `CHANGELOG.md`와 문서만 바꾼 PR은 예외로, domain이 돌지 않는다.
- `policy`는 저장소의 소스와 문서를 경로로 읽는 정책 시험, API 문서와 정의의 시험(`openapi.test.ts`), 번들 예산 시험을 맡는다. 서비스 없이 돌고, 문서가 아닌 변경이면 늘 돈다. web console만 바꾼 변경에서는 `check (<묶음>)`이 이 시험들을 돈다.
- `worker`는 workflow·스크립트를 읽는 도구 시험을 맡아서, 지금은 문서가 아닌 변경이면 늘 돈다.

| domain | job 수 | 서비스 |
| --- | --- | --- |
| `db` | 4 | postgres |
| `sessions` | 2 | postgres |
| `api` | 2 | postgres, localstack |
| `surface` | 2 | postgres |
| `storage` | 1 | localstack |
| `docker` | 1 | postgres, docker |
| `egress` | 1 | docker |
| `worker` | 2 | 없음 |
| `policy` | 2 | 없음 |

**옛 판 데이터에 새 migration.** `packages/db/src/migrations-on-release-data.integration.test.ts`(db domain)는 직전 릴리스가 남긴 행(`tests/fixtures/golden/db/release-data.json`)을 그 릴리스가 담은 migration으로 만든 DB에 되돌리고, 나머지 migration을 적용한다. 표마다 행 수가 줄지 않는지, 끝난 schema가 빈 DB에 모두 적용한 것과 같은지, 두 번째 적용이 아무것도 하지 않는지, 중간 migration이 반쯤 돌다 끊겨 rollback된 뒤 다음 적용이 끝나는지 본다. 릴리스 뒤로 새 migration이 아직 없으면 끊는 시험은 없다. 일부러 행을 지우는 migration은 시험의 `EMPTIED_ON_PURPOSE`에 까닭과 함께 적는다. migration을 바꾼 PR은 모든 domain을 돌므로 이 시험도 돈다. 릴리스 태그를 만든 뒤 `bun run packages/db/scripts/make-release-dump.ts <새 태그>`로 fixture를 새 판으로 바꾼다. 스크립트는 그 태그에 든 migration을 PGlite에 적용하고 `tests/fixtures/golden/db/release-seed.sql`의 행을 넣어 JSON으로 쓴다. 새 판의 schema가 seed의 열을 받지 않으면 seed를 그 판에 맞게 고친다. schema는 dump하지 않는다. 배포한 migration 파일은 `shipped-migrations.ts`가 한 byte도 바뀌지 않게 지킨다.

**shard 안에서 파일을 나란히 돌리기.** 한 shard는 시험 파일을 프로세스 셋에 나눠 돌린다(`bun test --parallel=3 --no-isolate`). runner의 CPU는 넷이지만, 넷으로 돌리면 끝나는 때는 같고 시험 하나가 최대 두 배까지 느려져 시간 제한에 걸렸다(2026-12-27). `--no-isolate`면 한 프로세스가 맡은 파일들이 전역 객체, 환경 변수, `mock.module`, 바꾼 `fetch`를 이어받는다. 프로세스 하나로 돌리던 때와 같고, 다른 프로세스의 것은 섞이지 않는다. 그래서 시험은 다음을 지킨다.

- 어느 파일이 같은 프로세스에서 먼저 돌았는지는 run마다 다르다. 앞 파일이 남긴 것에 기대지 않고, 바꾼 것은 되돌린다.
- PostgreSQL 서버 하나를 프로세스 셋이 함께 쓴다. DB는 시험마다 따로여도 `pg_locks`와 `pg_stat_activity`는 서버 전체를 보이므로, 자기 DB의 것만 센다(`datname = current_database()`).
- 시험 하나가 혼자 돌 때보다 두 배쯤 걸린다. 혼자서 6초를 넘는 시험은 15초 제한에 걸릴 수 있으니 나눈다.

프로세스를 스스로 여럿 띄우는 domain은 `.github/integration-domains.yml`에 `processes`를 적는다. 지금은 `policy`(1)뿐이다.

**shard 다시 나누기.** 한 shard의 시험 단계(`Tests of this domain`)가 `shard_test_minutes`를 넘으면 `bun .github/scripts/shard-weights.ts --target 330`을 돌린다. run id를 인자로 받은 run(없으면 최근 main push run)의 `junit-<domain>-<shard>-<attempt>` artifact를 받아 파일별 중앙값 시간을 구하고, domain마다 가장 느린 shard가 `--target`초 안에 드는 가장 적은 shard 수와 `weights`를 YAML로 낸다. shard의 시간은 파일 시간의 합을 프로세스 수로 나눈 값과 가장 긴 파일 가운데 큰 쪽으로 어림한다. PR run을 재사용한 main push run에는 artifact가 없으니, 성공한 PR run의 id를 열 개쯤 준다. 그 조각을 `.github/integration-domains.yml`에 옮기고 `bun .github/scripts/integration-jobs.ts check`로 모든 파일이 한 job에 속하는지 본다. `integration-jobs.ts`는 파일을 큰 것부터 가장 가벼운 shard에 주므로(LPT) 가중치에 없는 파일은 1초로 센다. 한 파일이 shard 하나보다 길면 shard를 늘려도 줄지 않으니 그 파일을 먼저 쪼갠다. shard 하나를 더하면 설치와 서비스 기동으로 약 40초가 더 들고 동시 job 수가 는다. `integration (<domain> i/N)`은 필수 check가 아니고 `integration`이 matrix 전체를 읽으므로 이름이 바뀌어도 ruleset은 그대로다. `ci-reuse.sh`는 shard 수를 고정으로 두지 않고 병합 tree의 matrix 이름을 PR run의 job 이름과 맞댄다. shard 수가 바뀐 뒤에 base를 갱신하지 않은 PR run은 이름이 달라 재사용되지 않고 main push가 직접 돈다.

## 필수가 아닌 gate

PR의 merge를 막지 않는다. 아래 표의 다섯 workflow(D2 gate, Keycloak login, K8s replicas·upgrade·NetworkPolicy)는 PR에서도, main push마다도 돌지 않는다. 매일 한 번 main head에서, 그리고 수동 dispatch로만 돈다. 그래서 그날 병합된 commit은 따로 돌지 않고 하루 한 번에 묶여 본다. 아래 표 밖의 Worker compatibility와 Install rehearsal은 경로가 닿는 PR에서도 돈다. 표의 `package-retention.yml`은 경로가 닿는 PR에서 돈다. 실패가 남는 곳은 gate마다 다르다. main의 예약 run은 실패하면 모두 이슈를 낸다. 길은 둘이다. 자기 workflow의 job이 내거나, 그런 job이 없으면 `main-failure.yml`이 예약 run을 읽어 낸다. 새 예약 workflow가 둘 다 빠지면 `tests/ci-concurrency.test.ts`가 실패한다. `main-failure.yml` 자신의 실패는 아무도 알리지 않는다.

이슈는 CI가 열고 닫는다(`.github/scripts/upsert-ci-issue.sh`). 사람이 닫지 않아도 된다.

- label 하나에 이슈 하나다. 같은 실패가 되풀이되면 본문의 표에서 횟수와 마지막 run만 바뀌고 댓글은 달리지 않는다.
- 이슈 하나에 검사가 여럿이면(예: `ci-main-failure`의 job마다) 표에 따로 적는다. 모두 main에서 다시 통과해야 닫히고, 하나만 통과하면 열린 채다. 다른 검사가 새로 실패하면 댓글로 알린다. 돌지 않은 job은 통과로 치지 않는다. 다만 main push가 PR run을 재사용했으면 그 PR run이 통과한 job은 통과다.
- 닫힌 뒤에 다시 실패하면 같은 이슈를 다시 연다.
- main의 run(릴리스 설치 확인은 릴리스 tag의 run)만 센다. 작업 브랜치에서 손으로 돌린 run은 실패해도 통과해도 이슈를 건드리지 않는다.
- 빠진 push run만 commit마다 이슈를 하나씩 연다. 그 뒤의 main push run이 통과하면 닫히고, 닫힌 이슈는 다시 열리지 않는다.

이렇게 옮긴 대가는 셋이다.

- main을 깨는 변경을 찾는 때가 최대 하루 늦다. 이 다섯 workflow는 병합 직후가 아니라 다음 야간 run에서 처음 본다.
- 릴리스를 다시 시도하기 전에는 `ci.yml`을 `only=<suite>`로 손으로 돌린다. 일반 main push는 무거운 job 가운데 `k8s-smoke`와 `ui-pack`만 돌리고, 대기 중에 새 push로 바뀐 run은 그 결과도 남기지 않아서 그 head에 릴리스 gate가 읽을 근거가 없을 수 있다(아래 [취소된 릴리스 push run](#취소된-릴리스-push-run)).
- chart나 실행 backend를 바꾸는 PR은 병합 전에 K8s 묶음(`k8s-replicas.yml`, `k8s-upgrade.yml`, `k8s-netpol.yml`)을 그 branch에서 수동 dispatch한다. PR 단계에 남는 것은 필수 `integration` 안의 `k8s-smoke`와 `k8s-smoke-levels`뿐이다.
- 무거운 job이 보는 것을 바꿨는데 계획이 그 job을 고르지 않은 PR은 병합 전에 그 branch에서 손으로 한 번 돌린다. 이름은 `k8s-smoke`(levels도 함께), `compose-scenes`, `otel-ingest`, `web-e2e`, `web-snapshots`, `test-ops` 가운데 하나다: `gh workflow run ci.yml --ref <branch> -f only=<이름>`

| workflow | 지키는 것 | PR에서 도는 경로 | 야간 (UTC) | main·야간·수동 run이 실패하면 |
| --- | --- | --- | --- | --- |
| `d2-gate.yml` | 이 checkout으로 빌드한 이미지의 compose 스택 전체에서 D2 완료 gate 항목(A–E, R1–R2, S1–S4, H1–H5). 같은 브랜치에서 새로 띄우면 앞 commit의 run은 취소된다 | - | 매일 07:11 | 이슈 `ci-d2-gate-failure` |
| `keycloak-login.yml` | 실제 Keycloak을 상대로 provider 로그인이 끝까지 된다: 추가, 시험 로그인, 켜기, 연결, 첫 가입, 미확인 계정 거절, 끄면 세션 종료, 틀린 PKCE 거절, 로그에 secret 없음 | - | 매일 18:47 | 이슈 `ci-keycloak-login-failure` |
| `k8s-replicas.yml` | api replica 둘 중 어디에 닿아도 세션 흐름이 맞고 turn이 두 번 돌지 않는다. 대화 런타임이 둘일 때 한 주제의 턴이 겹치지 않고, 턴을 맡은 런타임이 죽어도(둘일 때와 하나일 때) 그 멘션이 답을 받는다. 저장하지 못한 worker를 `kubectl drain`으로 내보내면 저장본이 있든 없든 다음 메시지로 이어진다. `compose` job은 런타임 쪽을 이 checkout에서 만든 릴리스 번들로 옵션 없이 설치한 단일 서버와 mock Slack으로 보고, 런타임을 껐을 때 스레드의 모두에게 가는 안내도 본다(`tests/test-ops-runtime/run.sh`) | - | 매일 19:07 | 이슈 `ci-k8s-replicas-failure` |
| `k8s-upgrade.yml` | 기다리는 세션과 멈춘 세션이 helm upgrade와 rollback을 지나도 그대로다. 직전 릴리스가 낸 chart와 이미지를 설치해 문서 절차대로 이 checkout으로 올린 뒤 `helm rollback`으로 그 릴리스에 되돌려 답하는지까지 보는 길(`FROM_RELEASE`)과, 이 checkout을 양쪽에 두고 rollback·목록까지 보는 길(`from_release=none`)을 둘 다 본다. 공개 패키지 받기는 올린 설치에서 있던 에이전트의 값이 그대로이고 새 에이전트도 꺼진 채인지, 새 설치에서는 켜진 채인지 본다. 손으로는 `gh workflow run k8s-upgrade.yml --ref <tag 또는 branch> -f from_release=<직전 판 vX.Y.Z, previous, none>`으로 돌린다(기본 `previous`는 이 commit보다 앞선, 공개된 가장 새 릴리스). 대화 런타임 하나로 올리는 길은 `-f runtimes=1`로만 돈다(job 하나가 약 23분 더 든다. 하나뿐인 런타임이 없는 틈은 `k8s-replicas.yml`이 매일 본다) | - | 매일 19:37(두 길 모두). 새 릴리스 heading을 단 main push(`CHANGELOG.md`)에서 직전 판에서 올리는 길 | 이슈 `ci-k8s-upgrade-failure`. 판을 고르는 `plan` job의 실패도 이슈에 남는다. 두 길을 모두 도는 야간 run만 이슈를 닫는다 |
| `k8s-netpol.yml` | chart의 NetworkPolicy가 실제 cluster에서 지켜진다. 정책을 끄면 열리고 다시 켜면 닫힌다 | - | 매일 20:17 | 이슈 `ci-k8s-netpol-failure` |
| `worker-compat.yml` | 지원 기간 안 릴리스의 worker 이미지 위에 지금 egress proxy와 control host를 차례로 올려도 turn이 끝나고 checkpoint에서 이어진다 | workflow 자신, `worker-compat-plan.sh`, `tests/compat/` | 매일 04:41. 릴리스 때 `images.yml`이 부르고, 실패하면 릴리스가 멈춘다 | 야간 run은 이슈 `ci-scheduled-failure` |
| `release-pr.yml` | 열린 릴리스 PR(`release/next`)은 하나이고, 지금 main에서 만든 것이다([릴리스 내는 법](release-fragments.md#릴리스-내는-법)) | 릴리스 PR을 열거나 본문을 고칠 때 | 없음. main push마다, 릴리스의 Images run이 시작됐을 때(후보 commit을 가진 브랜치를 만든다)와 끝났을 때, 수동 | 빨간 run뿐 |
| `install-rehearsal.yml` | 게시된 릴리스를 바깥 운영자처럼(로그인과 token 없이) compose(릴리스 번들)와 kind에 설치하면 `/readyz`가 200을 내고 응답 서버가 옵션 없이 뜬다. compose에서는 `--no-conversation-runtime`으로 끄면 남지 않고, 브라우저로 연 콘솔에서 첫 계정을 만들어 로그인, 로그아웃, 다시 로그인이 되고 틀린 비밀번호는 거절된다(`tests/test-ops-runtime/first-owner.scene.ts`) | workflow 자신, `rehearsal-release.sh`, `test-ops-bundle.sh`, `tests/test-ops-runtime`의 `bundle.sh`와 `first-owner.scene.ts` | 정해진 시각은 없음. 병합으로 내는 릴리스마다 `images.yml`이 그 tag로 띄운다. 수동으로는 릴리스 tag를 주거나, `-f from_source=true`로 그 branch에서 만든 번들을 설치한다. 앞 칸의 경로가 닿는 PR도 게시된 릴리스가 아니라 PR에서 만든 번들을 설치하고 kind는 건너뛴다 | 릴리스 설치가 실패하면 이슈 `ci-install-rehearsal-failure` |
| `migration-recheck.yml` | main에 들어온 migration과 함께 시험되지 않은 PR이 병합되지 않는다. migration을 더하는 열린 PR의 `migration-order`를 다시 돌린다([DB를 바꾸는 PR](#db를-바꾸는-pr)). PR의 코드는 받지도 돌리지도 않는다 | - | `packages/db/migrations/`를 바꾼 main push. 수동(PR 번호) | 빨간 run뿐 |
| `kata-docker-check.yml` | chart의 worker·proxy NetworkPolicy와 docker namespace 규칙을 건 k3s에서, Kata VM 안 root docker가 egress proxy를 우회하지 못한다. docker Pod는 scheduler가 만드는 그대로다(`docker-pod-shape.ts`가 찍고, worker 칸의 명령만 바꾼다. 이미지는 worker 칸과 docker-disk init 칸 모두 docker CLI 이미지에 xfsprogs를 더해 runner에서 짓는다). 장면 S와 N1–N14: 그 Pod에서 dockerd가 뜬다, 바깥 IP·DNS·노드·메타데이터·API·DB·다른 worker·IPv6 막힘, VM 방화벽을 비우거나 경로·주소·ARP를 바꿔도 막힘, admission 거부, proxy 허용 목록, 큰 image pull과 1500 byte를 넘는 답, docker 디스크와 overlay, 디스크를 끝까지 채우면 자리 없음으로 끝나고 Pod는 남는다, VM 안의 시작 스크립트 사본은 고쳐져도 다음 Pod가 받을 ConfigMap은 그대로다. 세 번 시도해 한 번이라도 답하면 뚫림이다. 변이 둘(docker Pod 규칙 binding 지움, worker 정책의 나가는 줄 뺌)이 빨강이어야 초록이다. 고른 장면마다 기대한 행 수가 다 있어야 하고, 막힘은 받는 쪽이나 노드의 캡처, 또는 정책이 없는 sender에서의 대조로 뒷받침된다. 대조가 없으면 "확인하지 못함"(unchecked)으로 따로 센다. docker-kata를 고르지 않은 run은 docker를 여는 근거가 아니다. 주소를 바꾼 옆 Pod 흉내는 확인 못 함: 위조 packet을 막는 CNI(calico)에서는 그 packet이 닿지 않아 장면이 서지 않고, flannel은 N4·N9가 뚫리므로 docker를 열지 않는다(docker를 여는 PR의 조건). docker를 여는 PR은 이 workflow의 초록 run 번호를 적는다. 둘째 job `install`은 전체 설치 장면을 돈다(`deploy/kata-check/install.sh`) | - | 없음. 수동(`hypervisor` qemu 또는 clh, `cni` flannel 또는 calico, `install`을 끄면 둘째 job을 건너뛴다) | 빨간 run뿐 |
| `gvisor-check.yml` | gVisor를 켠 kind에서 세션이 저장소를 받고, 명령을 실행하고, 저장한 뒤, Pod와 볼륨을 지워도 새 Pod에서 이어진다. 같은 세션을 노드의 기본 runtime에서도 돌려 걸린 시간과 메모리를 summary의 표로 낸다. 느려진 것은 실패가 아니다. `podDisruptionBudget`을 켜면 `kubectl drain`이 api와 egress proxy를 하나씩만 내보내는 것도 본다 | workflow 자신, `deploy/gvisor-check/` | 없음. 수동(`sessions`는 runtime마다 돌릴 세션 수) | 빨간 run뿐 |
| `litellm-price-drift.yml` | 모델 가격표가 LiteLLM의 가격에서 벗어나지 않았다. 적어 둔 의도한 차이는 허용한다 | 가격표와 비교 스크립트 | 월요일 00:17 | 이슈 `litellm-price-drift` |
| `package-advisories.yml` | 악성으로 알려진 패키지의 목록을 만들어 `package-security-data` 브랜치에 올린다. 이 브랜치는 늘 그 파일 하나만 든 부모 없는 commit 하나이고, 릴리스와 태그는 건드리지 않는다. 앞 목록의 절반보다 많이 줄었으면 올리지 않는다(정말 준 것이면 `take_smaller`로 수동 실행) | 목록을 만들고 읽는 코드, workflow 자신. PR에서는 만들기만 한다 | 6시간마다 41분 | 이슈 `package-advisories` |
| `tool-versions.yml` | 세션이 저장소에 적힌 버전대로 깔 수 있는 도구의 버전, 파일, sha256, 공개된 때의 목록을 만들어 `tool-version-data` 브랜치에 올린다. 만든 쪽이 공개한 체크섬이 있거나 GitHub 증명을 확인한 파일만 sha256을 싣는다. 새것이 있을 때만 앞 commit 위에 보통 commit을 더한다. 공개된 때는 만든 쪽이 말하는 때와 파일이 올라온 때 가운데 늦은 것이고, 알 수 없으면 그 버전을 싣지 않는다. 이미 올린 버전의 sha256이 달라졌거나, 브랜치가 있는데 앞 목록을 받지 못했거나, 브랜치가 그 앞 목록에 있지 않으면 올리지 않고 실패한다 | 목록을 만들고 읽는 코드, workflow 자신. PR에서는 만들기만 한다 | 6시간마다 11분 | 이슈 `tool-versions`(한 도구의 출처만 못 읽어도 목록은 올리고 이슈에 적는다) |
| `fetched-files.yml` | 많이 쓰는 npm 패키지가 설치하면서 등록소 밖에서 받는 파일의 목록을 만들어 `tool-version-data` 브랜치에 올린다. 도구 버전 목록과 다른 파일이고, 아직 읽는 곳은 없다([만드는 법](#받는-파일의-목록)) | 목록을 만드는 코드, workflow 자신. PR에서는 패키지마다 가장 새 판만 설치하고 올리지 않는다 | 매일 17:23 | 이슈 `fetched-files`(한 파일의 내용이 적어 둔 것과 달라도 나머지는 올리고 이슈에 적는다) |
| `package-retention.yml` | 패키지 보존 규칙의 시험과 dry run | 스크립트, 그 시험, workflow 자신 | 일요일 20:41 | 예약 run은 이슈 `ci-scheduled-failure` |
| `images.yml`의 야간 run | checkout의 Dockerfile로 두 아키텍처의 이미지를 빌드해 취약점을 다시 본다(게시하지 않는다). npm 감사도 한다. | - | 매일 03:17 | 이슈 `ci-supply-chain` |
| `images.yml`의 릴리스 경로(`release-gate`, `worker-compat-release`) | 릴리스할 commit에서 `ci.yml`의 push run이 green이고, 세 엔진의 conformance가 통과했고, 그 commit의 push·수동 run에서 `e2e (scenario)` 세 shard, `quickstart` 세 가이드, `workspace-quota`, `compose-scenes`, `otel-ingest`, `web-e2e` 세 부분, `web-snapshots`, `test-ops`가 시험 step까지 통과했고(`release-auto.sh suites`), 그 commit의 `k8s-upgrade` run이 직전 판에서 올리는 upgrade를 통과했고(`release-auto.sh k8s-upgrade`), main의 게시 chain이 chart 게시까지 갔고, core 번들 entry가 총량(`packages/core/src/bundle-total.ts`의 `TOTAL_BYTES`, 재는 쪽은 `.github/scripts/bundle-size.ts`) 안이고, 이전 worker와 호환되고, `release` 환경에 승인자가 있다(`release-auto.sh reviewers`). `worker-compat.yml`의 `resume`이 이어 갈 수 있다고 한 앞 판의 엔진은 worker 값, chart, 릴리스 manifest 셋에 모두 있어야 한다. 그 기록이 없거나 읽히지 않으면 `release-stage`가, 셋 가운데 하나라도 기록과 다르면 `release-candidate`가 승인 앞에서 멈춘다(`restorable-runtimes.sh`). 목록이 비어도 되는 까닭(앞 판이 없음, 엔진이 같음, 시험이 떨어짐)은 기록에 적힌다. 승인한 뒤에는 `release-approve`가 병합된 릴리스 PR에 이 run의 commit, 이미지, chart를 확인했다고 적혀 있는지 본다. 릴리스가 필요한 main push는 이 근거를 남기려고 PR run을 재사용하지 않고 직접 돈다 | - | 릴리스가 필요한 main push. main에서 손으로 연 run | 릴리스가 멈춘다 |
| `daily-suites.yml` | main head에서 conformance, `k8s-smoke`와 `k8s-smoke-levels`, `e2e (scenario)`, `quickstart` 세 가이드, `workspace-quota`, `compose-scenes`, `otel-ingest`, `web-e2e`, `web-snapshots`, `test-ops`가 통과한다. 근거가 없는 suite마다 `ci.yml`을 `only=<suite>`(`allow_parallel`)로 수동 실행한다. 그 commit의 push·수동 run이 이미 통과했으면 그 suite는 다시 돌리지 않는다(릴리스와 같은 확인) | - | 매일 21:53 | 이슈 `ci-conformance-daily-failure`, 제목 "CI: a daily suite failed on main"(통과하지 못한 run은 `main-failure.yml`이 실패한 suite를 한 줄씩 적어 열고, dispatch job이 성공하지 못한 날은 이 workflow가 연다) |
| `property-daily.yml` | main head에서 모든 property 시험(`@werft-ai/testkit/property`를 쓰는 시험 파일)이 무작위 seed와 20배 횟수로도 통과한다. property 하나는 8초에서 멈춘다. 실패하면 job summary에 seed, path, 줄여진 반례, 재현 명령이 남는다. 같은 run의 `restore-resume` job은 백업을 새 스택에 복원해 세션을 이어 가고, 작업 폴더의 파일과 링크가 원본과 같은지 견준다(`tests/e2e/restore-resume.sh`). PR CI에는 붙지 않는다 | - | 매일 19:17. 수동(seed를 줄 수 있다) | 예약 run은 이슈 `ci-scheduled-failure`. 다음 예약 run이 다른 seed로 통과해도 닫히므로, 반례는 이슈의 첫 run에서 읽는다 |
| `main-failure.yml` | main에 push한 뒤 CI나 Images가 실패하면 commit, 해당 PR과 실패한 job을 이슈에 기록한다. 자동으로 되돌리지는 않는다. 야간 K8s NetworkPolicy 검사와 일일 시험 묶음(`daily-suites.yml`)의 실패는 각각 별도 이슈에 기록한다. 일일 시험 묶음은 `GITHUB_TOKEN`으로 띄운 run이라 끝나도 `workflow_run`이 오지 않는다([GitHub 문서](https://docs.github.com/en/actions/concepts/security/github_token)). 그래서 정해진 시각에 최근 3일의 run을 읽어, 검사마다 가장 새 결과를 이슈에 옮긴다(`daily-suite-failures.sh`). 취소된 job은 돌지 않은 것이라 실패로 친다. 바로 보려면 `gh workflow run main-failure.yml`. 자기 이슈가 없는 예약 run(`property-daily`, `worker-compat`, `package-retention`, `main-push-run`)은 함께 쓰는 이슈 하나에 job마다 적는다 | - | run이 끝날 때마다. 일일 시험 묶음은 4시간마다 47분 | 이슈 `ci-main-failure`, `ci-k8s-netpol-failure`, `ci-scheduled-failure`, `ci-conformance-daily-failure` |
| `main-push-run.yml` | 최근 36시간의 main commit마다 CI push run이 있다(15분이 안 된 commit과, 다른 push에 실려 들어온 commit은 뺀다). 가장 최근에 통과한 run 뒤로 `agent-sdk-compat`이 실패한 run은 이슈에 있다. `run_id`를 준 수동 run은 판정만 하고 이슈를 쓰지 않는다 | - | 매일 03:23, 15:23 | 이슈 `ci-missing-push-run`, `ci-agent-sdk-compat-failure`. 이 workflow의 예약 run 자체가 실패하면 `ci-scheduled-failure` |

`worker-compat.yml`(`tests/compat/run.sh`)이 proxy와 control-host를 올리는 순서는 `CHANGELOG.md`의 가장 새 `## vX.Y.Z` 절에 있는 문장에서 읽는다(`tests/compat/upgrade-order.ts`).
- 문장 꼴은 `순서는 A, B, C이다.`이다. 항목은 괄호 밖의 쉼표로 나눈다. 괄호 안의 쉼표는 그 항목이 무엇을 담는지 적는 데 쓴다.
- 항목마다 이름 규칙(`NAMES`)에서 처음 맞는 것이 그 부분이다. `migrate`; `egress proxy`·`egress-proxy` → egress-proxy; `control-host`·`api` → control-host; `worker`; `web` 순서로 본다.
- 문장이 둘을 모두 이름 대면 앞의 것을 먼저 올린다. 문장이 없거나 둘 가운데 하나만 이름 대면 proxy를 먼저 올린다. 어느 쪽인지는 `== upgrade order: …` 줄로 로그에 남는다.
- 옛 판에 없는 migration 가운데 `-- upgrade: stop api, slack and scheduler first`라는 줄이 든 것이 있으면, 옛 `api`·`slack`·`scheduler`를 내린 뒤에 migrate를 돌리고 이어 간다. 옛 서버의 턴 2와 일시 정지는 내리기 전에 보고, 새 proxy의 턴은 새 `api`가 뜬 뒤에 본다. 그 migration이 릴리스에 실리면 다음 판부터는 옛 판에도 있으므로, 새 스키마 위의 옛 서버를 저절로 다시 시험한다. 그 줄은 지우지 않아도 된다.
- run이 끝나면 실제로 올린 순서(`$COMPAT_OUT/applied`)를 그 문장과 대조한다. 문장이 이름 댄 control-host나 proxy를 run이 올리지 않았으면 실패다.

### 받는 파일의 목록

`fetched-files.yml`은 `fetched-files-v1.gz`를 만든다. 줄마다 도구가 처음 물은 주소, 압축하지 않은 내용의 sha256과 크기, 적은 때, 상태, 그 파일을 받은 설치가 있다. 설치마다 맡긴 패키지와 함께 설치된 패키지의 이름과 판이 있다. 넘겨진 주소는 적지 않는다.

1. `pick`은 많이 쓰는 npm 패키지 6,000개 가운데 설치할 때 무언가를 돌리는 것을 고른다. 적은 지 7일이 지난 파일도 여기서 다시 받는다. 파일 하나에 5분, 모두 40분까지이고, 받지 못한 파일은 다음 날 맨 뒤로 간다. 패키지의 코드는 돌리지 않는다.
2. `install`은 x64와 arm64 러너에서 하나씩, 최근 릴리스의 worker 이미지로 설치한다. 컨테이너의 바깥 길은 기록하는 프록시 하나다. 가장 새 판이 무언가를 받은 패키지는 최근 1년의 판도 설치한다. 70분 안에 시작하지 못한 것은 다음 날 잇고, 실패한 설치는 세 번까지 다시 한다. 비밀 값은 없고 token은 아무 권한이 없다.
3. `publish`는 모양이 맞는 줄만 받아 지금 브랜치에 있는 목록 위에 더한다. 패키지의 코드는 돌리지 않는다.

어느 작업도 Actions cache를 쓰지 않는다(`cache-mode: none`).

| 상태 | 뜻 |
| --- | --- |
| `waiting` | 적고 7일을 기다린다 |
| `listed` | 7일 뒤 다시 받은 내용이 같다. 크기는 그때 센 값이다 |
| `changed` | 올리기 전에 내용이 달라졌다. 올리지 않는다 |
| `disowned` | 이 파일을 받는 하나뿐인 패키지의 체크섬과 다르다. 올리지 않는다 |
| `disputed` | 여러 패키지가 받는 파일인데 그 가운데 어느 체크섬과 다르다. 그동안 올리지 않고 실행마다 알린다 |
| `withdrawn` | 이 파일을 받은 모든 설치에 악성으로 알려진 패키지가 있었다. 그런 패키지가 없는 설치가 같은 내용을 받으면 그때부터 다시 7일을 기다린다 |

`disowned`, `disputed`, `withdrawn`은 실행마다 다시 정한다. 악성으로 알려진 패키지가 있는 설치의 말은 세지 않는다. 다른 패키지의 체크섬이 맞다는 것은 올리는 까닭이 되지 않는다. 체크섬은 설치 스크립트가 돌기 전의 패키지에서 찾고, 거기에 그 파일의 말이 없을 때만 함께 받은 체크섬 파일을 본다.

한 패키지의 설치가 목록에 더할 수 있는 것은 파일 5,000개와 2 MiB까지다. 넘으면 그 패키지의 새 줄만 빼고 알린다. 목록이 12 MiB가 되면 새 줄을 더하지 않고 알린다. 이미 있는 줄의 상태는 계속 바뀐다. 이미 있는 줄의 내용이나 체크섬이 다르다는 말은 한도와 상관없이 그 줄에 닿는다. 그 설치를 적을 자리가 없으면 줄은 `disputed`가 된다.

적은 sha256은 바뀌지 않는다. 설치할 때가 아니라 명령으로 받는 도구는 `.github/scripts/fetched-files.ts`의 `COMMANDS`에 패키지 이름과 명령을 한 줄 더한다.

### filter 밖 경로는 PR에서 보지 않는다

gate가 지키는 동작은 어느 경로의 코드로도 바뀔 수 있다. 아래 표의 앞 다섯 gate는 PR에서 도는 경로가 없으므로 어떤 PR에서도 돌지 않는다. 그 PR이 병합된 뒤 그날 밤 run이 처음 본다(수동 dispatch를 먼저 하지 않았다면). main run이나 야간 run의 이슈가 열리면, 마지막으로 성공한 그 run 뒤에 merge된 PR부터 본다. chart나 실행 backend를 바꾼 PR은 앞에서 적은 대가대로 병합 전에 손으로 돌려 보는 편이 안전하다.

| gate | PR에서 보지 않는 경로 | 뒤를 받치는 것 |
| --- | --- | --- |
| D2 gate | 전체 | 매일 main head의 run |
| K8s replicas | 전체 | 매일 main head의 run |
| K8s upgrade | 전체 | 매일 main head의 run |
| Keycloak login | 전체 | 매일 main head의 run |
| K8s NetworkPolicy | 전체 | 매일 main head의 run과 `k8s-smoke`의 egress 단계(아래 표) |
| Worker compatibility | protocol, worker, migration을 바꾸는 제품 코드 전부 | 야간 run, 릴리스 때의 run |
| Install rehearsal | 게시물 전부 | 수동 run뿐 |

`k8s-smoke`의 egress 단계가 NetworkPolicy에서 덮는 것과 덮지 않는 것:

| | `k8s-smoke` egress 단계 | `k8s-netpol` |
| --- | --- | --- |
| worker label의 Pod가 egress proxy(3128, 3129)에 닿는다 | 본다 | 본다. proxy를 지나는 HTTP 요청까지 |
| 그 Pod에서 api, postgres, localstack, DNS, authorizer, internal, cloud metadata가 막힌다 | 본다 | 본다 |
| label 없는 Pod는 proxy에 닿지 못하고 api, postgres 등에는 닿는다(network 자체는 살아 있다). authorizer와 internal은 그 Pod에서도 막힌다 | 본다 | 본다. 대상은 더 적다 |
| kube-apiserver(Service와 node의 6443)와 바깥 주소가 막힌다 | 보지 않는다 | 본다 |
| 막힌 것이 정책 때문이다(정책을 끄면 열리고, 켜면 다시 막힌다) | 보지 않는다 | 본다 |
| 정책 변경이 node에 닿을 때까지 기다렸다가 판정한다 | 한 번만 시도한다 | 기다린다 |

`k8s-smoke`는 필수 `integration`의 구성원이고 chart와 실행 backend를 바꾼 PR에서 돈다. 그래서 worker Pod가 cluster 안의 api, DB, DNS에 닿게 되는 회귀는 PR에서 잡힌다. worker Pod가 바깥 주소나 kube-apiserver에 닿게 되는 회귀와, 막힌 것이 정책 덕분인지는 `k8s-netpol`만 본다.

## 시간 목표와 runner

| 지표 | 목표 | 2026-11-13 ~ 11-27 |
| --- | --- | --- |
| PR 한 라운드: push에서 필수 여섯 개 green까지 | p50 10분 이하, p90 20분 이하 | p50 12.6분, p90 29.8분 |
| main CI의 flaky·infra 실패 (최근 100 run) | 0 | 1 |

실측은 `gh api`로 받은 그 기간의 run과 job 시각에서 나왔다. 한 라운드는 성공한 PR run 208개(첫 시도)의 필수 판정 job이 끝난 시각이다. main 실패는 push run 최근 100개의 실패 job을 오류 문장으로 분류했다.

- 실행 시간 예산은 job이 runner를 잡은 뒤의 시간이다. 대기는 들어 있지 않다.
- 이 저장소는 job이 40개까지 동시에 돈다. 전부 도는 PR run 하나가 job 약 32개, 약 115 job-분을 쓴다. 그래서 시간당 약 20 run이 한계다.
- job의 `created_at`은 앞 job(`needs`)이 끝난 때다. `created_at`에서 `started_at`까지가 runner를 기다린 시간이다. 앞 job을 기다린 시간은 run이 생긴 때부터 `created_at`까지로, integration job은 약 1.3분이다.
- job을 더 잘게 나누면 job 하나는 짧아지지만 총량은 줄지 않는다. shard마다 설치와 서비스 기동이 반복되어 조금 는다(나누기 전 약 71 job-분). 대기를 줄이는 것은 run의 수와 run당 job-분이다. job을 더할 때 이 두 수를 PR 본문에 적는다.

**붐빌 때.** 12-23과 12-24에 첫 시도로 성공한, 전부 도는 PR run 184개를 그 run이 도는 동안 함께 돈 `ci.yml` run의 최대 수로 나눴다. 값은 중앙값(분)이다. 8개부터 줄이 생기고 10개부터는 기다림이 실행보다 길다.

| 함께 돈 run | PR run | 필수 check가 끝날 때까지 | runner를 가장 오래 기다린 job |
| --- | --- | --- | --- |
| 2~3 | 15 | 13.1 | 0.1 |
| 4~5 | 23 | 14.6~15.6 | 1.5~2.0 |
| 6~7 | 27 | 15.8 | 2.5 |
| 8~9 | 12 | 20.0 | 6.1 |
| 10~13 | 42 | 32.6 | 17.9 |
| 14 이상 | 65 | 40.1 | 24.1 |

PR을 여는 쪽이 줄을 줄이는 방법이다.

- push 전에 `gh run list --workflow ci.yml --limit 40 --json status --jq '[.[] | select(.status != "completed")] | length'`로 도는 run을 센다. 8 이상이면 급하지 않은 push를 미룬다.
- 고칠 것을 모아 한 번에 push한다. 새 push는 앞 run을 취소하지만, 이미 쓴 job-분은 돌아오지 않고 약 115 job-분이 처음부터 다시 든다.
- main에 뒤처지기만 한 PR에는 main을 받지 않는다. 충돌이 있을 때만 받는다.
- 이어지는 작은 PR은 base를 feature branch로 둔다. 그 PR에서는 `ci.yml`이 돌지 않는다.

`ci.yml`의 성공한 PR run의 길이는 이렇게 본다. `check`, `integration`, `e2e`, `quickstart`가 이 run에 있다. `gitleaks`, `supply-chain`은 다른 workflow가 내고 보통 먼저 끝난다. 실패한 라운드는 들어 있지 않다.

```sh
gh run list --workflow ci.yml --event pull_request --status success --limit 100 \
  --json databaseId,createdAt,updatedAt \
  --jq '.[] | "\(.databaseId) \(((.updatedAt | fromdate) - (.createdAt | fromdate)) / 60 | floor)분"'
```

### 시간 예산 (`ci-budget`)

시험이 늘면 PR CI가 다시 길어진다. 층마다 예산을 `.github/ci-budgets.yml`에 적고, `ci.yml`의 `ci-budget` job이 run마다 integration job의 junit 보고서와 job 시각을 예산과 대조한다. 넘은 것마다 `::warning` 주석과 job summary의 표 한 줄이 남는다. PR을 막지 않는다. 어떤 job도 `ci-budget`을 기다리지 않고 `continue-on-error`라서, 이 job이 실패해도 필수 결과는 그대로다.

| 예산 | 값 | 이유 |
| --- | --- | --- |
| `pr_check_wall_minutes` | 10 분 | PR run이 생긴 때부터 `check`가 끝날 때까지. PR 한 라운드의 목표(위 표의 p50 10분)를 run 하나에 건다. job이 runner를 기다린 시간도 들어가므로, 동시 job 한도가 찬 날에는 시험이 빨라도 모든 PR이 넘는다. 이 줄만 넘었으면 run의 job 시각(jobs API의 `started_at`·`completed_at`)으로 기다림인지 본다 |
| `shard_test_minutes` | 7 분 | integration shard의 시험 단계(junit 총 시간). 가장 느린 shard가 5분 30초쯤이 되게 나누고(`--target 330`), 같은 job이 run마다 1분 안팎 흔들려 1분 30초를 더 둔다 |
| `run_test_minutes` | 240 분 | 모든 시험 파일의 시간을 더한 값. 12-24에서 12-27 사이에 시험은 48% 늘었지만 새 파일이 새 shard로 나뉘어, 파일 하나나 shard 하나를 보는 줄에는 드러나지 않았다. 2026-12-27에 약 200분이었다(run 52129760689). 같은 시험도 run마다 10%쯤 흔들리므로 20%를 더 둔다. 넘으면 늘어난 파일을 먼저 줄이고, 그래도 넘으면 이 값과 shard를 함께 다시 정한다 |
| `integration_file_seconds` | 330 초 | shard의 목표 시간과 같다. 이보다 긴 파일은 shard를 늘려도 짧아지지 않으므로 나눈다 |
| `unit_file_seconds` | 120 초 | DB, bucket, Docker, server, process를 띄우지 않는 파일(아래 분류). 가장 긴 것은 저장소의 모듈을 모두 불러 보는 `module-load`의 조각 여섯(하나에 45~80초)이다 |
| `unit_part_minutes` | 10 분 | dispatch(`only=check`)와 web만 바꾼 PR의 단위 part. run 50998782480에서 part 다섯이 3.9~9.5분(가장 긴 것이 `unit: slow tests`)이었다. 가장 긴 part가 지금보다 길어지면 넘는다 |
| `e2e_shard_minutes` | 10 분 | e2e는 PR에서 돌지 않지만 main과 dispatch의 길이를 붙잡는다 |
| `kind_job_minutes` | 20 분 | `k8s-smoke`. kind cluster와 image 빌드가 대부분이다. 2026-12-22 PR run 12번에서 13.2~16.2분이었다 |

- 층은 시험 피라미드의 첫 셈과 같은 규칙으로 나눈다. 이름이 `.integration.test.*`이거나, 본문이 DB(PGlite, postgres), LocalStack, Docker, `Bun.serve`, `Bun.spawn`, `child_process`를 쓰면 integration이고 나머지는 단위다.
- 파일 시간은 PR이 고른 domain의 파일만 잰다. 단위 part는 junit을 남기지 않으므로 그 job 길이만 본다.
- 넘은 수는 모든 domain이 돈 run만 낸다. PR의 결과를 재사용한 main push는 시험을 돌리지 않으므로 보고가 없는 것으로 친다. 전에는 이때 0을 내서 사흘이 이어지지 않았다.
- main push run에서 넘은 수는 `Over budget <n>` step 이름으로 남는다. 다음 main push가 앞 이틀의 가장 새로운 보고를 읽어, 오늘과 그 이틀이 모두 넘었으면 `ci-budget` 이름표 이슈 하나를 열거나 갱신한다(`upsert-ci-issue.sh`). 보고가 없는 날이 있으면 열지 않는다. 넘은 것이 하나도 없는 main push run이 그 이슈를 닫는다.
- 하루에 읽는 것은 최신 run 20개까지다. 그 안에 보고가 없으면 그 날은 판정하지 않고 job 로그에 `undecided`로 남긴다. 이슈를 열지도, 예산을 지켰다고 적지도 않는다.
- job 제한 시간 취소는 `continue-on-error`가 덮지 못해 CI run 결론이 `cancelled`가 된다. 그래서 `ci-budget`의 step마다 `timeout-minutes`를 두고, 그 합을 job 제한보다 작게 한다. step 제한에 걸리면 실패로 끝난다.
- 예산을 바꾸면 이 표도 같이 바꾼다. `tests/ci-issue-scripts.ci-budget.test.ts`가 두 값이 같은지 본다.

## push 전에

PR CI 실패의 절반은 로컬에서 몇 초면 잡히는 결정적 가드다. CI에서는 push하고 5~9분이 지나야 드러나고, 그때마다 한 라운드를 버린다. push 전에 이것을 돌린다. 15초쯤 걸린다.

```sh
bun run check:fast
```

| 도는 것 | 잡는 것 |
| --- | --- |
| `biome check --diagnostic-level=error .` | 형식과 lint. `bun run lint`와 같은 검사이고 error만 보인다 |
| `integration-jobs.ts files` | 새 시험 파일이 어느 integration domain에도 속하지 않는다 |
| `packages/core/src/bundle-budget.test.ts` | core 번들(gzip)이 합친 main보다 entry마다 512 B를 넘게 늘었다. PR마다 512 B씩 쌓인 총량은 릴리스 gate가 막는다 |
| `tests/architecture.test.ts` | 패키지 사이의 금지된 import |
| `packages/db/src/schema.test.ts`, `migration-folder.test.ts` | migration이 적용되지 않거나 고른 기본값·키·제약이 다르다. migration 파일의 이름이나 시각이 규칙에서 벗어났다. 선언과 migration 결과 전체의 비교는 PostgreSQL이 필요한 `schema-drift.integration.test.ts`만 하고, 묶음에는 없다 |
| `tests/docs-self-hosting-facts.test.ts` | 운영 문서의 한국어 원문과 영어·일본어 번역이 구조, 코드, 명령, 수치, 링크에서 어긋난다 |

- 새 gate가 아니다. CI는 같은 시험을 그대로 돌린다.
- 번들 크기 시험은 이 변경이 들어갈 main(PR run은 합친 ref의 첫 부모, 로컬은 `origin/main`과의 merge-base)을 임시 폴더에 내려 `bun install --frozen-lockfile` 뒤 그 main의 `.github/scripts/bundle-size.ts`로 빌드하고, entry마다 gzip 바이트가 512 B를 넘게 늘면 실패한다. 줄어들면 통과한다. 두 빌드가 같은 Bun이라 Bun 판은 차이에 들지 않는다. 재는 것은 웹이 받는 것과 같다. 스키마의 설명 글(`.meta({ description })`, `.describe()`)은 API 문서에만 쓰므로 `apps/web/scripts/schema-descriptions.ts`가 웹의 빌드와 이 스크립트에서 함께 뺀다. 같은 파일이 contracts의 모듈 최상위 값을 만드는 호출에 `/* @__PURE__ */`를 붙여, 화면이 읽지 않는 스키마도 번들러가 버리게 한다. CI에서 base를 못 얻으면 실패한다. 로컬에 `origin/main`이 없으면 "NOT CHECKED"를 찍고 넘어간다. 총량은 릴리스 gate가 `bun .github/scripts/bundle-size.ts`로 막는다. 릴리스 commit의 entry가 `packages/core/src/bundle-total.ts`의 `TOTAL_BYTES`(`.` 5120, `./schemas` 93184, `./forms` 57344, Bun 1.4.5로 잰 gzip 바이트)를 넘으면 릴리스가 멈춘다.
- 타입을 바꿨으면 `bun run typecheck`도 돌린다(CI에서 약 5분. tsc를 CPU 수만큼씩만 동시에 돌려 러너 메모리 안에서 끝난다). 묶음에는 넣지 않았다. CI 밖에서는 메모리를 아끼려고 하나씩 돌린다(`CI` 변수가 있으면 CPU 수, `--jobs`로 덮어쓴다).
- 로컬은 `bun run typecheck:changed`와 `bun run test:changed`, 전체는 CI다. 둘 다 origin/main과의 merge-base 대비 바뀐 것만 본다. typecheck는 바뀐 패키지와 그 패키지에 의존하는 패키지, `root`·`tests`를 돈다. 루트의 `tsconfig*.json`, 루트 `package.json`, `bun.lock`이 바뀌면 전체로 돈다(패키지 안의 `tsconfig.json`은 그 패키지만 고른다). test는 바뀐 시험 파일과 바뀐 파일을 직접 import하는 시험 파일만, 파일 하나마다 프로세스 하나로 차례로 돌리고 파일 이름을 먼저 찍는다. `*.integration.test.ts`는 CI에 맡긴다. 다시 내보내는 `index.ts`를 거쳐 import하는 시험은 고르지 않는다. 고른 파일이 40개를 넘거나, 루트 설정이 바뀌었거나, 소스가 바뀌었는데 고른 시험이 하나도 없으면 돌리지 않고 까닭과 `check in CI`를 찍은 뒤 3으로 끝난다(통과가 아니다). origin/main이 없으면 `git fetch origin main`을 안내하고 2로 끝난다.
- `bun run lint`는 진단을 20개까지만 보인다. warning이 그보다 많아서, 실패해도 error의 위치가 "Diagnostics not shown"에 묻힌다. 묶음은 error만 보이게 돌린다.
- PR을 열기 전에는 이 PR이 더한 시험을 다시 본다. 권한, 공개 범위, 삭제, 비밀 값을 지키는 새 조건은 하나씩 지워 보고 시험이 실패하는지 확인한다. 실패하는 시험이 없으면 그 조건을 볼 수 있는 가장 싼 층의 기존 시험을 넓힌다. 다른 시험이 이미 잡는 것만 잡는 시험은 뺀다. 같은 판정을 여러 길에서 부르면 판정은 한 곳에서 모든 경우로 시험하고, 길마다는 그 판정을 부르는지만 하나씩 시험한다.
- 로컬의 typecheck, lint, 시험 전체는 `bun run check`다.

### 저절로 도는 검사 (git hook)

`bun install`을 하면 `scripts/git-hooks`의 hook이 켜진다. 따로 할 일은 없다. 병합을 막는 것은 필수 CI이고, hook은 흔한 실수를 먼저 알릴 뿐이다. 그래서 CI에 없는 검사를 hook에 두지 않는다.

| 검사 | 커밋 | push | PR의 필수 CI | 여기서 도는 까닭 |
| --- | --- | --- | --- | --- |
| lint와 형식 (`biome`) | commit에 넣은 파일 | - | 모든 파일 (`check (static)`) | 커밋에서는 1초가 안 걸리고 대부분 저절로 고쳐진다. CI는 hook을 건너뛴 commit을 잡는다 |
| 타입 | - | `.ts`, `.tsx`가 바뀐 패키지. `scripts/`와 `tests/`는 자기 파일이 바뀌었을 때 | 그 패키지에 의존하는 패키지와 `root`, `tests`까지. 루트 설정이 바뀌면 전부 (`typecheck`) | push에서는 고친 자리의 오류를 CI 한 바퀴보다 먼저 본다. 의존하는 패키지까지 보면 몇 분이 걸려 CI만 본다 |
| 저장소 전체를 훑는 빠른 규칙 (`pre-push.ts`의 `RULES`와 줄 수 상한) | - | 코드가 바뀐 push마다 모두. 12초쯤 | 같은 시험 (`integration (<묶음>)`) | 바뀐 파일을 import하지 않아 `test:changed`가 고르지 못한다. PR을 두 번 이상 실패시킨 것만 둔다 |
| baseline이 늘었는지 (`baseline-ratchet.ts`) | - | 알리기만 한다 | `baseline-ratchet` | label로 늘리는 PR이 있어 막지 않는다 |
| 그 밖의 시험 | - | - | 바뀐 경로가 닿는 묶음 전체 (`check (<묶음>)`, `integration (<묶음>)`) | 바뀐 시험을 push 때 돌리던 나흘 동안 64번 돌아 한 번도 막지 못했고, 길게는 20분이 걸렸다. 먼저 보려면 `bun run test:changed` |
| 비밀 값 (`gitleaks`) | - | - | 새 commit 전부 | 공개 저장소에서 건너뛸 수 없는 자리여야 한다 |
| 취약점 (`supply-chain`) | - | - | 이미지와 npm 의존성 | 이미지를 빌드하고 바깥 목록을 읽어야 한다 |
| 그 밖의 [필수 check](#필수-check) 전부 | - | - | 위의 표들 | 실제 DB나 Docker가 필요하거나, 합친 main과 견줘야 하거나, push에서 돌리기에 길다 |

실패하면 commit이나 push가 되지 않는다. push는 통과하면 몇 줄로 끝나고, 실패하면 실패한 검사의 출력과 그것만 다시 돌릴 명령을 보인다.

- push에서는 main과도 다르고 원격 브랜치와도 다른 파일만 본다. main을 받기만 한 push, 앞에서 push한 파일, 문서와 그림, 지우는 브랜치에는 검사가 돌지 않는다. main과 브랜치가 같은 파일을 고쳤으면 합쳐진 그 파일은 본다.
- 같은 commit을 다시 push하면 통과한 검사를 되풀이하지 않는다. commit하지 않은 변경이 있는 채로 통과한 것은 치지 않는다. 검사는 `.env` 파일을 읽지 않는다.
- 검사는 지금 폴더에 있는 파일을 읽는다. commit하지 않은 변경이 결과에 섞일 수 있고, checkout하지 않은 브랜치를 push하면 검사하지 않고 그렇게 알린다.
- `contracts`나 `db`처럼 많은 패키지가 의존하는 곳이나 루트 설정을 바꿨으면 push가 통과해도 다른 패키지의 타입이 깨졌을 수 있다. CI가 알려 주고, 먼저 보려면 `bun run typecheck:changed`를 돌린다.
- 많은 패키지를 바꿨으면 타입 검사에 몇 분이 걸릴 수 있다. 명령에 시간 제한을 두는 도구에서는 넉넉히 준다.
- 급하면 git의 보통 방법인 `git commit --no-verify`, `git push --no-verify`로 건너뛴다. CI는 그대로 검사한다.
- 여럿이 한 컴퓨터를 쓰면 검사 앞에 차례를 기다리는 명령을 둘 수 있다. `git config hooks.beforeHeavyChecks '<명령>'`으로 정하면 push에서 검사를 돌리기 직전에 한 번 실행하고, 그 명령이 실패하면 push를 멈춘다. 검사할 것이 없으면 실행하지 않는다.
- 설정은 `core.hooksPath` 하나이고 그 clone의 worktree가 함께 쓴다. 값은 공용 git 폴더 아래의 `werft-git-hooks`이고, 거기에는 commit이나 push를 하는 worktree의 같은 이름 파일을 부르는 `pre-commit`과 `pre-push`만 있다. 그래서 브랜치가 다른 hook을 더해도 checkout, `git worktree add`, merge, fetch로는 돌지 않는다. `scripts/git-hooks`로 바꾸지 않는다.
- `scripts/git-hooks`가 없는 옛 브랜치에서는 아무것도 돌지 않는다. `bun install`을 하지 않은 worktree에서는 검사하지 않았다고 알리고 지나간다.
- `core.hooksPath`나 `.git/hooks`에 이미 정해 둔 hook이 있으면 덮어쓰지 않고 알린다. CI, 이미지 빌드, git 저장소가 아닌 폴더에서는 켜지 않는다.

### DB를 바꾸는 PR

`schema.ts`를 고친 뒤 `bun run --cwd packages/db db:generate`를 부르면 `packages/db/migrations/<만든 시각 UTC>_<이름>.sql` 파일 하나가 생긴다. 번호와 snapshot은 없다. 그래서 DB를 바꾸는 PR 둘은 migration 폴더에서 충돌하지 않고, main에 다른 migration이 들어와도 파일을 옮기거나 다시 만들지 않는다.

**baseline.** 가장 앞의 `20261226193415_baseline.sql`은 v0.6.21까지의 migration 607개가 만든 것을 파일 하나로 만든다. 빈 DB는 이 파일부터 돌고, v0.6.21까지 올라온 DB에는 돌지 않는다. `baseline.json`에 그 607개의 이름, 시각, hash가 있다. DB의 적용 기록이 이 목록과 모두 같거나 baseline 하나일 때만 `db:migrate`가 이어 가고, 아니면 아무것도 바꾸지 않고 거절한다. 두 파일은 고치지 않는다. 이 거절과, v0.6.21까지 올라온 DB를 그대로 두는 것은 `baseline.integration.test.ts`가 실제 PostgreSQL에서 본다.

**baseline이 들어오기 전에 만든 브랜치**는 main을 merge하면 된다. 옛 파일 607개는 충돌 없이 지워지고 자기 migration은 남는다. 자기 migration의 시각이 baseline보다 앞서면 `migration-folder.test.ts`가 그 파일 이름과 돌릴 `git mv` 명령을 낸다. 그 명령을 한 번 돌리면 끝난다. 옛 migration 파일을 읽던 시험이 브랜치에 있으면 `migratedPGlite()`나 `createTempDatabase()`가 주는 지금 schema 위에서 시험하게 고친다.

충돌이 없다고 두 변경이 맞는 것은 아니다. 맞지 않는 짝은 아래에서 막힌다.

| 맞지 않는 짝 | 잡는 것 |
| --- | --- |
| 들어간 차례에 따라 schema가 달라지거나 적용이 실패한다(한쪽이 없앤 열을 다른 쪽이 쓰는 둘) | `migration-order`. 빈 DB에 파일 차례대로 적용한 결과와, main의 것을 먼저 적용하고 PR의 것을 적용한 결과를 견준다 |
| 행을 고치는 migration이 다른 쪽과 같은 표를 다룬다 | `migration-order`. 뒤에 들어가는 PR은 main을 merge하고, 자기 migration의 시각이 main의 것보다 앞서면 이름의 시각도 고친다. 무엇을 할지는 실패한 줄에 나온다. 행을 그대로 둔다고 아는 문(`ALTER TABLE`, `CREATE INDEX` 같은 것)만 빼고 모두 행을 고치는 것으로 치고, 파일에 없는 SQL을 만들어 돌리는 문은 모든 표를 다룬다고 본다. trigger, 다른 파일의 함수, `ON DELETE CASCADE`가 다른 표에 하는 일은 읽지 못한다 |
| 차례와 상관없이, 합친 migration이 합친 `schema.ts`와 다르다(같은 CHECK 목록에 서로 다른 값을 더한 둘) | `migration-order`. 합친 결과에서 `schema-drift.integration.test.ts`를 돌린다 |

`migration-order`는 PR의 run이 시작된 때가 아니라 job이 도는 때의 main에 PR을 merge해서 시험한다. main에 migration이 들어오면 `migration-recheck.yml`이 migration을 더하는 열린 PR마다 이 job을 다시 돌리고, 그동안 `check`의 앞 결과는 사라져 병합할 수 없다. PR의 CI가 아직 돌고 있으면 `check`가 끝나기 직전에 main을 다시 보고 스스로 실패한다. 다시 돌릴 수 없는 run(30일이 지남)의 head와, main과 충돌해서 돌려도 실패할 뿐인 PR의 head에는 다시 돌리는 대신 `check`를 pending으로 적는다. 이때는 main을 merge해 push한다. pending은 새 push로만 풀리므로, main이 바뀌어 충돌이 저절로 없어져도 그 전의 초록으로는 병합할 수 없다. 다른 `migration-recheck.yml` run이 먼저 다시 돌린 job은 끝나기를 기다렸다가 한 번 더 돌린다.

**병합할 때.** main에 migration이 들어온 뒤 다시 돌기 시작할 때까지 앞의 초록이 남는다. main push부터 첫 job이 시작할 때까지 중앙값 90초, 열에 하나는 230초가 넘고 가장 길게는 18분이었다(run 37개). `check`가 끝나고도 같은 run의 다른 job이 도는 동안에는 다시 돌릴 수 없는데, 그 시간은 중앙값 44초, 가장 길게는 8분이었다(run 25개, 모두 2026-12-25에 잼). GitHub API를 읽지 못한 PR은 초록인 채로 남고 `migration-recheck.yml`이 실패한다. 그래서 병합하는 쪽이 본다.

- migration을 더하는 PR은 그 PR의 `migration-order`가 main의 마지막 migration commit보다 나중에 시작해(job의 `started_at`과 commit의 시각을 견준다) 통과했고 `check`도 초록일 때만 병합한다. `.github/scripts/migration-recheck.sh --ready <PR 번호>`가 읽기만 해서 답한다.
- 아니면 `gh workflow run migration-recheck.yml -f pr=<번호>`로 다시 돌린다.
- migration을 더하는 PR에는 auto-merge를 켜지 않는다. migration이 없는 PR은 다른 PR처럼 병합한다.

**함께 시험되지 않은 둘이 main에 들어갔을 때.** main push의 `migration-order`는 마지막 릴리스 태그 뒤에 migration을 더한 commit을 모두 본다. commit마다 그 PR의 head에 없던, 먼저 들어온 migration과 행의 차례를 견주고, main에 들어온 차례대로 적용한 schema가 빈 DB와 같은지 본다. PR의 head를 읽지 못하면 실패한다. 다음 push에 밀려 돌지 못한 commit도 그 다음 run이 보고, 빨강은 풀 때까지 이어져 그동안 릴리스되지 않는다.

- 푸는 사람은 두 migration을 main에 들어온 차례대로 함께 읽고, 이미 적용한 설치(데모)의 그 표도 함께 본다.
- 고칠 행이나 schema가 있으면 새 migration을 넣는다. 들어간 파일은 고치지 않는다.
- 행의 차례는 같은 PR에서 `migration-order.integration.test.ts`의 `READ_TOGETHER`에 짝과 지금 맞는 까닭을 적는다.

**표나 열을 지울 때.** 두 릴리스로 나눈다. 올리는 동안에는 앞선 판과 새 판이 같은 DB를 함께 쓰고, `helm rollback`은 DB를 되돌리지 않기 때문이다.

1. 첫 릴리스에서 코드가 그 표나 열을 읽지도 쓰지도 않게 한다. 남겨야 할 값은 이때 새 자리로 옮긴다. `NOT NULL`인 열은 기본값을 두거나 `NOT NULL`을 푼다. 표와 열은 그대로 둔다.
2. 다음 릴리스부터 지울 수 있다. 지우는 PR은 롤백 하한을 1의 릴리스로 올리고, 업그레이드 문서의 [실행 전 게이트](../../apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx#실행-전-게이트)와 그 릴리스의 절에 적는다.

이름을 바꾸거나 형을 바꾸는 것도 새 열을 더하고 옛 열을 지우는 일이므로 같다. 되돌리는 차례는 공개 문서의 [되돌리기](../../apps/docs/content/docs/run-server/self-hosting/upgrade-compose.mdx#되돌리기)를 따른다. 하한보다 앞선 판으로는 올리기 전에 받은 백업으로만 돌아간다. 병합하기 전에 `gh workflow run k8s-upgrade.yml --ref <브랜치> -f from_release=<하한>`으로 하한에서 올리고 되돌리는 것을 해 보고, run의 주소와 결과를 PR 본문에 적는다.

**API에서 만드는 파일.** `docs/openapi.json`, `packages/client/src/schema.gen.ts`, `packages/core/src/schemas/responses.gen.ts`는 저장소에 없다. `bun install`, 타입 검사, 시험, 웹과 문서의 개발 서버가 정의가 바뀌었을 때만 다시 만든다. 직접 만들려면 `bun run api:generate`를 돌린다. 옛 가지를 합치다 이 파일에서 충돌이 나면 `git rm`으로 지운다.

## 규칙

### 필수 이름

- 필수 이름은 바꾸지 않는다. 바꿔야 하면 ruleset, 이 문서, 그 이름을 읽는 배포 자동화를 같은 날 바꾼다.
- 필수 이름은 그 workflow의 job이 낸다. API로 check run을 만들어 내지 않는다. 같은 이름의 commit status도 success로 적지 않는다. GitHub는 job의 결과가 아직 없는 head에서 그것만으로 필수 check를 통과로 본다. `migration-recheck.yml`이 적는 pending은 막기만 한다.
- 경로 filter로만 도는 workflow는 필수로 만들지 않는다. 돌지 않는 PR이 영원히 기다린다. 필수로 지켜야 하면 `ci.yml`의 계획에 넣고 집계 job이 읽게 한다.

### 취소된 릴리스 push run

main push는 `ci.yml`에서 한 group(`CI-push-main`)을 같이 쓴다. 더 새 push가 와도 돌던 run은 끝까지 돌아 결과를 남긴다. 기다리던 run만 가장 새 run으로 바뀌어 cancelled된다(job이 하나도 돌지 않았으므로 `main-failure.yml`은 알리지 않는다). 그래서 main에서는 한 번에 하나만 돌고, merge가 몰려도 그 사이 commit은 건너뛴다. 건너뛴 run의 변경은 다음 push run이 계획에 넣는다(`ci-plan.sh`의 `dropped`). 그 변경에 문서 아닌 경로가 있거나 어디까지가 취소분인지 읽지 못하면, 다음 push run은 시험을 모두 돌린다. 그 변경의 PR run이 경로에 따라 integration 묶음, e2e, quickstart를 건너뛰었을 수 있어서다. commit이 둘 이상인 push와, 맨 위 commit 메시지에 `release`나 `changelog`가 든 push는 자기 group을 가져 바뀌지 않는다. 그 낱말이 없는 릴리스 commit의 push run은 기다리는 동안 cancelled될 수 있다. PR run은 PR마다 group이 따로라 main push가 취소하지 않는다.

- 알아보기: `release-auto.sh ci`가 `ci.yml on <sha> concluded cancelled: <run 주소>`로 실패한다.
- 다시 열기: main head의 push run이 통과한 뒤 `images.yml`을 `main`에서 손으로 실행한다(`gh workflow run images.yml --ref main`). 그 head에 conformance, `k8s-smoke`, `e2e`, `quickstart`, `workspace-quota`, `compose-scenes`, `otel-ingest`, `web-e2e`, `web-snapshots`, `test-ops` 근거가 없으면(push run이 계획하지 않았으면) 먼저 `gh workflow run ci.yml --ref main -f only=<그 이름>`으로 하나씩 통과시킨다.
- 이 run이 내는 것은 cancelled된 commit이 아니라 그 시점의 main head다. 맨 위 `## vX.Y.Z` 제목의 태그와 GitHub Release가 둘 다 없을 때만 릴리스하고, 거치는 검사와 `release` 환경 승인은 merge로 연 릴리스와 같다.

### 재시도

- 새로 넣는 재시도는 infra 단계에만 둔다: 이미지 pull, 서비스 기동, registry에 올린 직후의 읽기, 배포 API.
- 오류 문장이 정해진 것과 같을 때만, 횟수와 간격의 상한을 두고 다시 한다. 다른 오류는 바로 실패한다. 오류를 가리지 않고 다시 하는 예전 것이 둘 있다: `pages.yml`의 deploy(한 번), `check-agent-sdk-compat-job.sh`의 API 호출(세 번까지). 새로 넣는 것은 이 규칙을 따른다.
- 올린 직후의 읽기 재시도는 셋이다: `chart-push.sh`(main chart의 태그 `not found`), `image-index.sh`(staging tag 조회의 `not found`와 buildx가 같은 일에 내는 `httpReadSeeker: … not found`), `image-pull.sh`(방금 push한 digest를 pull할 때의 `manifest unknown`과 ghcr가 연결을 끊는 `Get "https://ghcr.io/v2/...": EOF`, 다섯 번까지, 합계 75초). `image-index.sh`와 `image-pull.sh`는 index나 image를 다시 만들거나 push하지 않고 읽기만 다시 한다. `chart-push.sh`는 다시 조회한 결과가 `absent`이거나 로그인·익명 조회가 모두 `denied`일 때만 `helm push`를 다시 한다.
- 이미지 layer cache에 쓰는 일은 `ignore-error=true`로 하므로 cache 쓰기(export)의 503은 build를 실패시키지 않는다. build·push action이 실패를 돌려주면 job은 그대로 실패한다. `cache-from`에는 이 옵션이 없고, 그 오류를 어떻게 다룰지는 BuildKit에 맡긴다.
- 이미지 layer cache는 신뢰하는 ref의 build만 쓰고 PR은 읽기만 한다. 쓸지는 `.github/scripts/image-cache-to.sh`가 scope와 ref마다 정한다. 오늘(UTC) 00:30Z 뒤에 만든 entry가 있으면 읽기만 한다. 다만 full checkout에서는, 그 entry가 이미지의 Dockerfile이나 `scripts/fetch-pinned.ts`가 마지막으로 바뀐 시각 + 30분보다 이르면 다시 쓴다. shallow checkout은 이 시각 규칙을 건너뛴다. main의 build는 그 두 파일이 `origin/main`(shallow checkout은 script가 새로 가져온다)과 다르면 쓰지 않는다. `mode=min` cache에서 gitleaks·git-lfs 같은 중간 stage는 release layer를 거쳐서만 재사용되므로, 다시 쓰지 않으면 pin을 올린 뒤 이 원격 cache에서 맞는 결과를 찾지 못한 build가 그 stage를 컴파일한다.
- 시험 assertion은 다시 하지 않는다. 실패한 suite를 통과할 때까지 돌리는 step은 두지 않는다. 상태가 자리 잡기를 기다리는 probe(서비스 준비, NetworkPolicy가 node에 닿기)는 재시도가 아니라 그 검사의 일부다.

### timeout

- CI의 suite step(`integration (<domain>)`, `check (<묶음>)`, `docs-checks`)은 `bun test --timeout=15000`으로 돈다. 로컬의 기본값은 bun의 5초 그대로다. 바쁜 runner에서 평소 2~3초인 시험이 5~7초가 걸리기 때문이다.
- 시험이 직접 준 한도와 시간을 재는 assertion은 그대로다.
- 통과한 integration job은 5초를 넘긴 시험을 notice 하나에 이름으로 댄다. 거기 자주 나오는 시험은 고칠 대상이다.
- 한도는 hook에도 적용된다. `(unnamed)`라는 시험이 `a beforeEach/afterEach hook timed out`으로 실패하면 그 파일의 `beforeAll`이 한도를 넘긴 것이다. migration을 돌리는 `beforeAll`이 바쁜 runner에서 그렇게 잘린다.
- DB 시험이 시간 초과로 끝나면 `Cannot use a pool after calling end on the pool`이 뒤따라 나와 첫 원인을 가린다. bun은 시간이 지난 시험의 본문을 멈추지 않고, 그동안 `afterAll`이 pool을 닫는다. 로그에서 `timed out`을 먼저 찾는다.

### 시험을 돌리는 폴더와 화면 요소

- 시험은 저장소 루트에서 경로를 주어 돌린다. bun은 명령을 실행한 폴더의 `bunfig.toml`만 읽으므로, `apps/web` 같은 하위 폴더에서 돌리면 시험 준비(`preload`)가 빠진다.
- 실패한 시험은 화면 요소를 태그와 이름만으로 짧게 찍는다(`packages/ui/src/test-support/brief-nodes.ts`). 이 준비가 없으면 bun이 요소를 통째로 출력하려다 끝나지 않는다. 그래도 화면 요소의 목록은 배열(`toEqual([])`)과 견주지 않고 개수나 글로 견준다.

### 흔들리는 시험

- 흔들리는 시험마다 티켓을 하나 낸다. run 링크, 실패 문장, 몇 번 중 몇 번 났는지를 적는다.
- 제품의 race를 드러내는 시험은 격리하지 않는다. 그 시험이 유일한 지킴일 수 있다. 제품을 고친다.
- 격리는 하루 안에 고칠 수 없고 다른 시험이 같은 동작을 지킬 때만 한다. 그 case 하나를 `.github/integration-domains.yml`의 `skips`에 선언하고 티켓을 건다. 선언 없는 skip은 `integration`이 실패시킨다.
- 시험을 조용히 지우지 않는다.

### 새 시험과 새 gate

새 기능의 시험은 그 판단을 볼 수 있는 가장 싼 층에 둔다.

| 보려는 것 | 층 |
| --- | --- |
| 값만 받아 답하는 판단, 문구, 오류의 갈래, 다시 시도하는 규칙 | 단위 시험. 모든 경우를 여기서 표로 본다 |
| SQL이 내리는 판단, 트랜잭션, 제약, 삭제와 보관 | `migratedPGlite()`를 쓰는 시험 |
| 잠금과 동시 실행, DB role이 막는 권한, 실행 계획, migration | 실제 PostgreSQL을 쓰는 `*.integration.test.ts` |
| 프로세스와 화면을 지나는 한 길 | `e2e`, `web-e2e` |

- 판단을 단위 시험으로 내렸으면, 부르는 자리가 그 함수를 쓰는 것을 보는 시험을 위층에 하나 남긴다.
- DB에서 보는 표의 줄들이 준비와 pass를 똑같이 되풀이하면, 줄마다 세션이나 스레드를 만들고 pass는 함께 돌린다. 실패에는 줄의 이름이 나오게 한다(`background-news.test.ts`).
- 필요한 행만 쓰고 외래 키를 끄는 시험은 `migratedPGlite({ replica: true })`로 연다. 시험 안에서 끄면 긴 문의 실행 계획을 매번 새로 세운다.
- `bun run test`가 도는 폴더(`tests`, `packages`, `apps`, `examples`)의 새 시험 파일은 integration domain 하나에 속해야 한다. 어디에도 속하지 않으면 그 run에서 도는 모든 `integration (<domain>)` job이 실패한다.
- 경로 한정 gate를 새로 더할 때는 야간 schedule과 실패 이슈를 함께 넣고, 위 두 표에 줄을 더한다.
- secret, 보안, 타입, 시험 gate는 빠르게 하려고 약하게 하지 않는다.

## ruleset과 맞추기

ruleset의 필수 이름과 이 문서의 표가 같은지는 아래 명령으로 본다. bash나 zsh에서 돌린다. `같다`가 나오면 같다. 다르면 `diff`가 차이를 보인다. 둘 다 아니면 두 목록 중 하나를 읽지 못한 것이다.

```bash
(
  set -o pipefail
  want=$(gh api repos/JeongJaeSoon/werft/rules/branches/main \
    --jq '[.[] | select(.type == "required_status_checks") | .parameters.required_status_checks[].context] | sort | .[]') &&
    have=$(sed -n '/^## 필수 check$/,/^### /p' docs/ci/checks.md | grep -oE '^\| `[a-z0-9-]+`' | tr -d '| `' | sort) &&
    [ -n "$want" ] && [ -n "$have" ] && diff <(echo "$want") <(echo "$have") && echo 같다
)
```

ruleset은 저장소 설정이라 시험이 읽지 못한다. 필수 이름을 바꾸는 PR은 이 명령의 출력을 본문에 붙인다.

## 할 일

- D2 gate의 실패 이슈에, 마지막으로 성공한 daily run 뒤에 merge된 PR의 목록을 붙인다.

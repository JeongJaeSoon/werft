### 운영자가 할 일

- **모든 모델 호출은 거절 대신 차례를 기다린다**(JeongJaeSoon/werft#2991). egress proxy의 credential route가 자리(교환 256개)가 다 찼을 때 `503`을 바로 내지 않고 요청을 줄에 세운다. worker 하나 32개는 그대로이고, 넘으면 전처럼 20초 기다린 뒤 `503`이다. 대화의 판단·요약 호출은 이 줄에 서지 않고 바로 authorizer에 묻는다.
  - 차례는 모델 회사 한도 줄과 같다. 사람이 기다리는 호출(첫째 등급)이 먼저고, 같은 등급 안에서는 먼저 기다린 순이다. 엔진이 다시 보낸 요청은 줄의 제자리로 돌아온다.
  - 모델 호출이 기다리는 시간은 잡아 두는 시간과 같다. 대화 호출 120초, 작업 호출 첫째 등급 240초, 둘째 등급 120초다. 끝까지 자리가 나지 않으면 `503`과 `Retry-After`를 받는다.
  - 동시에 여는 교환 256개에 닿으면 줄에서 기다린다. 받아 둔 요청 본문은 세 칸으로 나눠 센다. object store 올리기 512 MiB, 모델 호출 512 MiB, 그 밖의 route(MCP, 저장소, 패키지, judgment) 128 MiB다. 길이를 밝히지 않은(chunked) 본문은 들어온 만큼 센다. 한 칸에 들어온 본문 바이트가 그 칸에 닿은 때에만 그 칸의 요청이 곧바로 `503`과 `Retry-After`를 받는다. 그래서 모델 호출은 모델 호출 본문만으로 512 MiB에 닿을 때에만 `503`을 받는다.
  - egress-proxy 메모리 상한이 2048 MiB 늘었다(Compose `mem_limit` `3072m`에서 `5120m`, chart `egressProxy.resources.limits.memory` `3072Mi`에서 `5120Mi`). Linux에서 네 번 잰 proxy 메모리가 받아 둔 본문 1바이트에 1.62~2.02바이트라 가장 큰 2.02를 넣어 셈했다. values에서 이 값을 직접 정한 설치는 2048 MiB를 더한다.
  - proxy 로그가 모델 회사의 429를 나눠 적는다. `Credential route` 줄의 `caught`가 `true`면 proxy가 잡아 두고 다시 물은 429, `false`면 엔진에 넘긴 429다. 기다리다 끝난 `503`은 `Credential route wait ended` 줄이고, `ended`가 `hold`면 잡아 두기 끝, `line`이면 자리 줄 끝이다.
  - migration `0478_provider_usage_first_header`가 `provider_usage`에 호출마다 첫 헤더까지 걸린 시간(ms) 칸을 더한다. 비어 있어도 되는 칸이고 표를 다시 쓰지 않는다. `lock_timeout`(30초)에 걸리면 migrate를 다시 돌린다. egress proxy와 api는 어느 순서로 올려도 된다.

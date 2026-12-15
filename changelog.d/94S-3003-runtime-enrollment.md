### 보안

- **api가 대화 runtime의 등록을 받고, runtime마다 따로 준 토큰만 그 runtime의 턴을 다룬다.** 이 판은 api 쪽만 담는다. runtime 이미지가 등록을 쓰기 전까지 `CONVERSATION_RUNTIME_TOKEN`으로 도는 runtime은 지금처럼 돈다.
  - Kubernetes에서는 `/internal/conversation-runtime/enroll`이 runtime Pod의 서비스 계정 토큰(쓰임 `werft-conversation-runtime`)만 받는다. api는 자기 서비스 계정 토큰으로 클러스터의 서명 키(`/openid/v1/jwks`)를 읽어 서명, 낸 곳, 쓰임, 만료, 네임스페이스와 계정 이름(`<release>-conversation-runtime`), Pod 이름과 uid를 확인한다. 새 Role은 없다. 지원하는 Kubernetes는 1.21부터다.
  - Compose에서는 api가 `/run/werft-conversation-runtime` 폴더가 있을 때만 그 안에 등록 소켓을 연다. 소켓은 등록 하나만 받는다. 이 볼륨은 api와 대화 runtime에만 붙인다.
  - 등록 거절은 까닭과 상관없이 401 `UNAUTHORIZED`에 `details.reason_code` `conversation_runtime_enrollment_refused`로 답한다. 까닭은 api 로그의 `conversation_runtime.enrollment_refused` 줄에만 남는다.
  - 같은 자리(Pod 이름, 컨테이너 hostname)가 다시 등록하면 앞 토큰을 거두고 그 토큰이 쥔 턴을 곧바로 끝낸다. 등록한 토큰이 다른 `runtime_id`로 쓰이면 api가 그 토큰을 거둔다(`conversation_runtime.revoked_misuse`). 그 runtime은 다시 떠서 스스로 다시 등록한다.
  - 설치 관리자는 `GET /v1/conversation-runtime-tokens`로 토큰을 보고, `POST /v1/conversation-runtime-tokens/{token_id}/revoke`로 거두고, `DELETE /v1/conversation-runtime-tokens/{token_id}`로 거둔 토큰을 지운다. 거둔 Pod과 hostname은 다시 등록되지 않는다. api 컨테이너 안에서는 `bun run apps/control-host/src/cli/conversation-runtime-tokens.ts list`와 `revoke --id <token_id>`를 쓴다. 토큰의 원문과 해시는 어디에도 보이지 않는다.

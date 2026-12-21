# testkit

테스트용 fake와 fixture 모음이다. testkit은 `contracts`, `db`, `runtime-core`만 의존한다(`platform` 의존 금지).

## fake를 두는 자리

- **wire(HTTP) fake**: `packages/testkit/src/fakes/<서비스>.ts`. 지금은 `slack.ts`, `slack-oidc.ts`, `oidc.ts`, `github.ts`, `answering-gateway.ts`(worker 프로세스의 gateway 호출에 시험이 정한 답), `refusing-gateway.ts`(모든 호출에 503). compose·kind가 띄우는 진입점은 같은 폴더의 `*-main.ts`다.
- **port(in-process) fake**: port를 가진 패키지의 `src/testing/`(예: `packages/platform/src/testing/github-fakes.ts`, `packages/adapters/chat/slack/src/testing/slack-fakes.ts`).
- 같은 HTTP 응답 모양을 두 곳에서 만들지 않는다. port fake가 응답 모양이 필요하면 testkit에서 가져온다.
- 시험 파일 안에서 `Bun.serve(`로 즉석 fake를 새로 만들지 않는다. `tests/fake-servers-ratchet.test.ts`가 `tests/fake-servers.baseline.ts`(지금 있는 파일 목록)와 비교해, 새 파일이 생기면 빨강이고 목록에서 빠진 파일이 있어도 baseline을 줄이라고 빨강이다. 목록은 줄기만 한다.

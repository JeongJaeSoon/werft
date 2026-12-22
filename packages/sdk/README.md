# @werft-ai/sdk

서버와 스크립트에서 API key로 Werft 세션을 다루는 TypeScript SDK다. 세션 생성, 메시지, 이벤트 스트림, 권한 요청 답변, push 요청, close를 감싸고 재시도·Idempotency-Key·turn 대기를 대신 한다. Node 20.3 이상과 Bun에서 돈다. 브라우저에서는 API key가 새므로 막혀 있다.

```sh
npm install @werft-ai/sdk
```

이 명령은 릴리스(dist-tag `latest`)를 설치한다. main push에서 프리릴리스를 자동 게시하지 않는다. 기존 `main` dist-tag는 갱신되지 않으므로 릴리스 버전을 사용한다.

```ts
import { Werft, waitForTurn } from "@werft-ai/sdk";

// WERFT_BASE_URL, WERFT_API_KEY 환경 변수를 읽는다.
const werft = new Werft();
const created = await werft.sessions.create({
  agent_id: process.env.WERFT_AGENT_ID!,
  message: "README를 요약해 줘",
});
const turn = await waitForTurn(werft, created.session_id, created.turn_id);
console.log(turn.status);
```

- 사용 안내: [TypeScript SDK](https://jeongjaesoon.github.io/werft/ko/sdk/)
- 유즈케이스별 샘플(세션 목록, 이벤트 스트림, 재시도, 질문·권한 답변, 세션 제어, close, push): [SDK 샘플](https://jeongjaesoon.github.io/werft/ko/reference/examples/)
- HTTP API 규칙: [API 유즈케이스 가이드](https://jeongjaesoon.github.io/werft/ko/reference/api-guide/)

## 세션 권한과 사용량 조회

`readSessionAccess`는 현재 호출자, 세션 상세, 세션 사용량을 한 번씩 읽는다. 세션이 비공개이거나 필요한 읽기 권한이 없으면 해당 요청의 오류를 반환한다.

```ts
import { readSessionAccess } from "@werft-ai/sdk";

const { scopes, availability, usage } = await readSessionAccess(werft, sessionId);
console.log(scopes, availability.wait_reason, usage.budget_exceeded);
```

`features.start_fresh_available`은 세션 상태가 새 출발을 지원하는지 표시한다. 실제 요청에는 호출자 권한과 대상별 검사가 추가로 필요하다. `permissions`는 관리 동작 목록이다. 개인 키로 조회하면 발급자의 관리 권한은 전달되지 않아 목록이 비어 있다. `scopes`에는 키가 허용하는 범위에서 사용자에게 거부된 세션 입력과 제어를 뺀 결과가 담긴다. 권한을 바꾼 뒤에는 다시 조회한다.

`usage`에 비용 추정치와 집계 완전성, 한도와 소진 여부가 함께 있다. `availability.wait_reason`이 `waiting_for_slot`이면 실행 자리가 날 때까지 대기 중이다. 세 조회의 시점은 다를 수 있다. 이 호출로 실행 자리가 예약되지는 않는다.

## 라이선스

[Apache License 2.0](LICENSE)이다. npm 배포본에는 저장소의 `packages/client` 코드와 `packages/contracts` 타입이 함께 묶여 들어가며, 배포본 전체가 Apache-2.0이다([NOTICE](NOTICE)). 저장소의 나머지(서버, 웹 콘솔, 그 밖의 패키지)는 PolyForm Small Business 1.0.0을 따르는 source-available 코드다.

### 운영자가 할 일

- **`@werft-ai/sdk`의 기본 재시도 횟수가 2번에서 3번으로 늘고, 키 없는 명령은 어떤 응답에도 다시 보내지 않는다**(JeongJaeSoon/werft#3471). 서버가 몰릴 때 내는 503(`retryable: true`, `Retry-After`)과 429를 읽기와 `Idempotency-Key`가 있는 명령은 `Retry-After`만큼 기다려 저절로 다시 보낸다. API 오류 본문이 없는 프록시 503도 502·504처럼 다시 보낸다. 서버는 바뀌지 않는다.
  - 키가 없는 `openPullRequest`·`commentPullRequest`는 이제 `retryable: true`인 503·429에도 한 번만 보낸다. 앞선 판은 이때 다시 보냈다. 다시 보내려면 부른 쪽이 직접 한다.
  - 재시도를 끄려면 `new Werft({ maxRetries: 0 })`이나 호출 옵션 `{ maxRetries: 0 }`을 넘긴다. 앞선 횟수로 되돌리려면 `maxRetries: 2`를 넘긴다.

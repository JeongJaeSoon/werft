# worker 호출의 속도

worker는 턴이 도는 동안 `/internal/worker`의 경로를 부릅니다. worker 안은 믿지 않으므로, 한 세션의 worker가 쉬지 않고 불러도 다른 세션의 호출이 밀리지 않게 server가 속도를 정합니다.

| 정한 것 | 값 | 자리 |
| --- | --- | --- |
| 한 창에서 받는 호출 | 3,000번 | [`WORKER_CALLS_PER_WINDOW`](../../packages/contracts/src/worker-protocol/call-pace.ts) |
| 창의 길이 | 10초 | [`WORKER_CALL_WINDOW_MS`](../../packages/contracts/src/worker-protocol/call-pace.ts) |

- token마다 따로 셉니다. token은 attempt 하나의 것이라 다른 세션의 호출은 세지 않습니다.
- api 프로세스마다 따로 셉니다. api가 둘이면 두 배까지 받습니다.
- heartbeat는 세지 않습니다. lease가 여기에 걸려 있고, 여러 세션의 것을 묶어 한 번에 씁니다.
- 넘으면 token을 DB에서 확인하기 전에 `429 RATE_LIMITED`와 `Retry-After`로 답합니다. 창이 끝나면 다시 받습니다.
- 설정으로 바꾸지 않습니다.

## 왜 이 값인가

가장 바쁜 정상 세션은 도구를 한꺼번에 열 개 돌리고, 도구마다 1초에 한 번 부르고 끝냅니다. 이벤트 20개와 1초에 한 번의 확인을 더해 10초에 약 220번입니다. 받는 수는 그 열 배를 넘습니다. 시험 [`worker-host-call-pace.test.ts`](../../apps/worker/src/worker-host-call-pace.test.ts)가 이 세션을 돌려 세고, 열 배가 넘지 않으면 실패합니다.

창을 1분이 아니라 10초로 둔 것은 기다리는 시간 때문입니다. worker는 이벤트를 다시 보내는 데 1분까지만 쓰고, 멈출 때는 `drainTimeoutMs`까지만 씁니다. 창은 이 둘보다 훨씬 짧아야 합니다.

## 429를 받은 worker

- 이벤트는 같은 묶음을 같은 순서로 다시 보냅니다. 앞의 묶음을 받기 전에는 다음 묶음을 보내지 않습니다.
- 다음 입력, 멈추라는 말의 확인, 턴의 끝도 다시 부릅니다. 늦어질 뿐 사라지지 않습니다.
- 마지막 반납(`/release`)은 다시 부르지 않습니다. 503을 받았을 때와 같이 lease가 끝나면 server가 세션을 거둡니다.

호출 경로를 더하면 429를 받았을 때 무엇이 사라지는지 먼저 봅니다.

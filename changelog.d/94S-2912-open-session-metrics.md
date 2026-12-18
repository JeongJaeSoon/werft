### 운영자가 할 일

- **닫히지 않은 세션 수를 에이전트와 쥔 것별로 metrics 역할의 `/metrics`가 낸다. 할 일은 없다.** 새 지표는 `werft_sessions_open{agent, holding}`이다. `holding`은 `seat`(worker 자리), `paused`, `checkpoint`(내려 둠), `volume`(worker 없이 작업 공간 volume) 가운데 처음 맞는 하나이고, 넷의 합이 열린 세션 수다. 팀 라벨은 없다. migration, 새 env, chart 값은 없다. scrape마다 열린 세션을 모두 한 번 읽으므로 열린 세션이 많은 설치는 scrape 시간을 본다.

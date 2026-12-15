### 보안

- **토큰 없는 요청이 egress proxy 자신의 목록(`EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`)에 있는 주소로 나갈 때도, 연결하기 전에 그 요청이 온 주소에 묶인 살아 있는 attempt를 모두 표시한다**. Playwright와 Puppeteer가 띄운 Chromium은 env의 proxy 설정을 읽지만 토큰은 싣지 않는다. 그래서 지금까지는 토큰 없는 요청이 "표시 없음 = 호출 없음"의 예외였다. 이제 egress proxy는 토큰이 없으면 요청이 온 주소로 묻는다. control-host는 그 주소에 묶인 egress 토큰의 attempt 가운데 아직 세션을 잡고 있는 것을 모두 표시한 뒤에 허용을 답한다.
  - 표시를 적지 못하면 열지 않는다. proxy는 503 `allow list could not be read`로 답한다. 그 주소의 attempt가 모두 세션을 잃었으면 목록 밖 주소처럼 403으로 거절한다. 그 주소에 묶인 살아 있는 attempt가 없으면 지금처럼 목록이 말하는 대로 열고, 아무도 표시하지 않는다.
  - worker gateway로 가는 호출은 지금처럼 묻지 않는다. turn을 넘는 연결(turn 전에 연 연결, 앞 turn의 keep-alive, 터널)은 여전히 그 turn에 표시되지 않는다.
  - proxy의 `Egress allowed` 줄에 목록 주소의 `mark` 칸이 생긴다. 값은 control-host가 답한 그대로 `token`(토큰으로 표시함), `address`(주소로 표시함), `none`(아무도 표시하지 않고 목록대로 엶)이다. 묻지 않은 worker gateway 호출은 `none`이다. 이 칸을 모르는 옛 control-host의 답이면 칸을 싣지 않는다.

### 운영자가 할 일

- **control-host(api)를 egress-proxy보다 먼저 올린다**. 새 egress-proxy가 옛 control-host에 토큰 없이 표시를 물으면 답을 못 받아, 그 사이 토큰 없는 요청이 목록 주소(worker gateway 밖)로 나가는 연결이 503으로 끊긴다. 토큰 있는 요청은 그대로 열린다.

### 보안

- **토큰 없는 요청이 egress proxy가 묻지 않고 여는 바닥 주소(`TRACE_INGEST_URL`의 trace ingest)로 나갈 때도, 연결하기 전에 그 요청이 온 주소에 묶인 살아 있는 attempt가 아직 세션을 쥐고 있는지 control-host에 묻는다. 표시는 남기지 않는다**(JeongJaeSoon/werft#3516). Playwright와 Puppeteer가 띄운 Chromium은 env의 proxy 설정을 읽지만 토큰은 싣지 않는다. 그래서 지금까지는 토큰 없는 요청이 세션을 잃은 attempt의 호출을 막는 확인을 거치지 않았다. 이제 egress proxy는 토큰이 없으면 요청이 온 주소로 묻는다. 그 주소에 묶인 egress 토큰의 attempt가 하나이고 그 attempt가 세션을 쥐고 있으면, control-host는 허용을 답한다. 토큰 있는 요청처럼 그 attempt와 turn에 "밖에 닿음" 표시는 남기지 않는다.
  - 한 주소에 살아 있는 attempt가 둘 이상 묶여 있으면 누구 것인지 정할 수 없다. 그래서 403으로 거절한다. control-host 로그 `Forward mark refused`와 proxy 로그 `Egress denied`에 `reason: shared_address`가 남는다. 세션의 거절 목록에는 적지 않는다(어느 세션인지 정할 수 없다).
  - 답을 받지 못하면 열지 않는다. proxy는 503 `allow list could not be read`로 답한다. 그 주소의 attempt가 세션을 잃었으면 허용 주소 밖처럼 403으로 거절한다. 그 주소에 묶인 살아 있는 attempt가 없으면 지금처럼 연다.
  - worker gateway로 가는 호출은 지금처럼 묻지 않는다.
  - proxy의 `Egress allowed` 줄에 그 주소의 `mark` 칸이 생긴다. 값은 control-host가 답한 그대로, 그 요청을 누구의 것으로 보았는지 적는 감사 칸이다: `token`(토큰의 attempt), `address`(그 주소에 묶인 attempt), `none`(아무의 것도 아님, 목록만으로 엶). 표시를 남겼다는 뜻이 아니다. 묻지 않은 호출(worker gateway, authorizer가 없는 proxy)은 `none`이다. 이 칸을 모르는 옛 control-host의 답이면 칸을 싣지 않는다.

### 운영자가 할 일

- **control-host(api)를 egress-proxy보다 먼저 올린다**(JeongJaeSoon/werft#3516). 새 egress-proxy가 옛 control-host에 토큰 없이 물으면 답을 못 받는다. 그 사이 토큰 없는 요청이 바닥 주소(worker gateway 밖)로 나가는 연결은 503으로 끊긴다. 토큰 있는 요청은 그대로 열린다. 새 control-host와 옛 egress-proxy가 섞인 동안, 여러 attempt가 함께 쓰는 주소의 거절은 403이 아니라 503(retry-after 1)으로 답한다. 이때도 연결은 열리지 않는다. 옛 egress-proxy는 토큰 없는 요청에 묻지 않으므로, 그 요청은 묻지 않고 열린다.

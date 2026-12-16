### 보안

- **egress proxy가 묻지 않고 여는 바닥 주소(`TRACE_INGEST_URL`의 trace ingest)로 나가는 요청은, 연결하기 전에 그 요청의 attempt가 아직 세션을 쥐고 있는지 control-host에 묻는다. 그 turn에 "밖에 닿음" 표시는 남기지 않는다**(JeongJaeSoon/werft#3456). trace ingest는 Werft 자신의 관측 목적지라 밖에 닿은 것으로 치지 않는다. 그래서 그곳만 부른 turn이 끊기면 자동 재실행 대상으로 남는다. "밖에 닿음" 표시는 워크스페이스 허용 주소로 나간 연결에만 남는다. 그 주소를 여는 판정은 그대로이고, worker gateway로 가는 호출은 묻지 않는다. 토큰 없는 요청은 그 요청이 온 주소로 묻는다(JeongJaeSoon/werft#3516).
  - 답을 받지 못하면(control-host 무응답·오류, 이 질문을 모르는 옛 control-host) 그 주소라도 연결하지 않고 503 `allow list could not be read`로 답한다.
  - 세션을 잃은 attempt(fence 밖)의 그 주소 호출은 허용 주소 밖처럼 403으로 거절한다. 끊긴 turn의 옛 worker가 계속 나가 다시 도는 turn과 겹치지 않게 하려는 것이다.
  - 회수·만료된 토큰은 목록 주소에서도 403이다. 흔한 끊김은 lease가 만료되면서 같은 transaction에서 토큰이 회수되는 경우인데, 그때 옛 worker가 계속 나가지 못하게 한다. 토큰 없는 요청과, 요청이 온 주소에 묶이지 못한 토큰(다른 주소에 묶인 토큰, bind 전의 토큰)은 그 주소에 묶인 살아 있는 attempt로 판단한다. 하나면 그 attempt가 세션을 쥐고 있을 때 열린다. 둘 이상이면 누구 것인지 정할 수 없어 403으로 거절한다. 그런 attempt가 없으면 지금처럼 열린다. 어느 경우에도 표시는 남기지 않는다.
  - control-host 답의 `marked`(`token`/`address`/`none`)는 그 요청을 누구의 것으로 보았는지 적는 감사 칸이다. 표시를 남겼다는 뜻이 아니다.

### 운영자가 할 일

- **control-host(api)를 egress-proxy보다 먼저 올린다**(JeongJaeSoon/werft#3456). 새 egress-proxy가 옛 control-host에 이 질문을 하면 답을 못 받아, 그 사이 바닥 주소(trace ingest)로 나가는 연결이 503으로 끊긴다.

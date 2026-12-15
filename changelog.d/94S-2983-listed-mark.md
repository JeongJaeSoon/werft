### 보안

- **egress proxy 자신의 목록(`EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`)에 있는 주소로 나가는 호출도, 연결하기 전에 그 turn에 "밖에 닿음" 표시를 먼저 적는다**(JeongJaeSoon/werft#3456). 목록 주소를 여는 판정은 그대로이고, worker gateway로 가는 호출은 묻지 않는다. 토큰 없는 요청은 그 요청이 온 주소로 묻는다. turn을 넘는 연결(turn 전에 연 연결, 앞 turn의 keep-alive, 터널)도 그 turn에 표시되지 않는다.
  - 표시를 적지 못하면(control-host 무응답·오류, 이 질문을 모르는 옛 control-host) 목록 주소라도 연결하지 않고 503 `allow list could not be read`로 답한다.
  - 세션을 잃은 attempt(fence 밖)의 목록 주소 호출은 목록 밖 주소처럼 403으로 거절한다. 끊긴 turn의 옛 worker가 계속 나가 다시 도는 turn과 겹치지 않게 하려는 것이다.
  - 회수·만료된 토큰은 목록 주소에서도 403이다. 흔한 끊김은 lease가 만료되면서 같은 transaction에서 토큰이 회수되는 경우인데, 그때 옛 worker가 표시 없이 계속 나가지 못하게 한다. 토큰 없는 요청과, 요청이 온 주소에 묶이지 못한 토큰(다른 주소에 묶인 토큰 등)은 그 주소에 묶인 살아 있는 attempt를 모두 표시한 뒤에 열린다. 그런 attempt가 없으면 목록이 말하는 대로 열린다.

### 운영자가 할 일

- **control-host(api)를 egress-proxy보다 먼저 올린다**(JeongJaeSoon/werft#3456). 새 egress-proxy가 옛 control-host에 표시를 물으면 답을 못 받아, 그 사이 목록 주소(`EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`의 worker gateway 밖 주소)로 나가는 연결이 503으로 끊긴다.

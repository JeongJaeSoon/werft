### 보안

- **egress proxy 자신의 목록(`EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`)에 있는 주소로 나가는 호출도, 연결하기 전에 그 turn에 "밖에 닿음" 표시를 먼저 적는다**(JeongJaeSoon/werft#3456). 목록 주소를 여는 판정은 그대로이고, worker gateway로 가는 호출과 토큰 없는 요청은 묻지 않는다.
  - 표시를 적지 못하면(control-host 무응답·오류, 이 질문을 모르는 옛 control-host) 목록 주소라도 연결하지 않고 503 `allow list could not be read`로 답한다.
  - 세션을 잃은 attempt(fence 밖)의 목록 주소 호출은 목록 밖 주소처럼 403으로 거절한다. 끊긴 turn의 옛 worker가 계속 나가 다시 도는 turn과 겹치지 않게 하려는 것이다.

### 운영자가 할 일

- **control-host(api)를 egress-proxy보다 먼저 올린다**(JeongJaeSoon/werft#3456). 새 egress-proxy가 옛 control-host에 표시를 물으면 답을 못 받아, 그 사이 목록 주소(`EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`의 worker gateway 밖 주소)로 나가는 연결이 503으로 끊긴다.

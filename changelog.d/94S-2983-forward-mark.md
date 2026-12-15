### 보안

- **turn이 도는 동안 워크스페이스 허용 주소로 나가는 호출을 허용하기 전에, 그 turn에 "밖에 닿음" 표시를 먼저 적는다**(JeongJaeSoon/werft#3453). egress proxy가 허용 주소를 물을 때(`/forward`) control-host가 그 attempt가 돌리는 turn의 `forward_allowed_at`에 처음 허용한 시각을 한 번 적고, 그 뒤에 허용을 답한다. 허용·거절 판정과 그 순서는 그대로다. 사용자에게 보이는 동작은 바뀌지 않는다.
  - 표시를 적지 못하면 허용을 답하지 않는다. proxy는 503을 받고 그 연결을 열지 않는다. 표시를 적는 사이 attempt가 세션을 잃었으면 `stale`로 거절한다.
  - 표시는 control-host가 적는다. 옛 control-host가 답한 허용에는 표시가 없으므로, control-host를 모두 이 판으로 올린 뒤에 시작한 turn부터 "표시 없음"이 "허용 주소로 나간 호출 없음"을 뜻한다. 다만 두 경우는 예외다. 아래 둘은 표시 없이도 밖에 닿은 호출일 수 있다.
    - proxy 자신의 목록(`EGRESS_ALLOWLIST`, `EGRESS_PRIVATE_ALLOWLIST`)에 있는 주소로 나가는 호출은, 토큰이 있는 요청이면 연결하기 전에 표시된다(JeongJaeSoon/werft#3456). 토큰이 없는 요청은 그 요청이 온 주소에 묶인 attempt에 표시되고, 그 주소에 묶인 살아 있는 attempt가 없으면 표시 없이 나간다. `EGRESS_PRIVATE_ALLOWLIST`의 기본값은 설치 자신의 api뿐이다. `EGRESS_ALLOWLIST`에 남은 주소는 워크스페이스 허용 주소로 옮기고 비운다.
    - turn을 넘는 연결로 나가는 호출은 그 turn에 표시되지 않는다. turn이 열리기 전에 연 연결, 앞 turn의 keep-alive 연결, 터널이 그렇다. proxy는 연결마다 한 번 묻고, 30초 재확인은 private 연결 가운데 재확인이 필요한 것에만 있다.

### 운영자가 할 일

- **migration `0525_turn_forward_allowed`가 `turns`에 빈 열 `forward_allowed_at`을 더한다**(JeongJaeSoon/werft#3453). row를 다시 쓰지 않는다. `turns`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하므로, 그때는 migrate를 다시 돌린다. 옛 판은 이 열을 읽지도 쓰지도 않는다.

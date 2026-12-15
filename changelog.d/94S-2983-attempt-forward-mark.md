### 보안

- **워크스페이스 허용 주소로 나가는 호출을 허용하기 전에, turn뿐 아니라 그 attempt에도 "밖에 닿음" 표시를 적는다**(JeongJaeSoon/werft#0000). control-host는 attempt마다 처음 허용한 시각을 `attempts.forward_allowed_at`에 한 번 적는다. 열린 turn이 없을 때(turn 사이)도 적는다. 허용·거절 판정과 그 순서는 그대로이고, 사용자에게 보이는 동작은 바뀌지 않는다.
  - 까닭: proxy는 연결마다 한 번만 묻고, 연결이 닫힐 때는 아무것도 적지 않는다. 그래서 앞 turn이나 turn 사이에 연 터널과 keep-alive 연결로 나간 호출은 그 turn에 표시되지 않는다. 끊긴 turn의 흔적 판정은 이제 그 attempt의 표시도 읽는다. attempt가 한 번이라도 허용 주소로 나갔으면 흔적으로 본다. attempt를 찾지 못한 turn도 흔적으로 본다.
  - 대가: git fetch나 npm처럼 proxy로 나가는 일은 흔하다. 그래서 한 번 허용 주소로 나간 attempt에서 끊긴 turn은 그 뒤로 흔적이 있는 것으로 본다.
  - 첫 허용을 적을 때 session 행과 attempt 행을 fence 순서로 잡는다. 이후의 허용은 읽기만으로 답한다.

### 운영자가 할 일

- **migration `0526_attempt_forward_allowed`가 `attempts`에 빈 열 `forward_allowed_at`을 더한다**(JeongJaeSoon/werft#0000). row를 다시 쓰지 않는다. `attempts`의 열린 transaction 뒤에서 30초를 넘게 기다리면 실패하므로, 그때는 migrate를 다시 돌린다. 옛 판은 이 열을 읽지도 쓰지도 않는다.

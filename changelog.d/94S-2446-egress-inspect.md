### 보안

- **egress proxy가 메서드나 경로가 걸린 허용 주소의 HTTPS를 풀어 요청마다 판정한다**(JeongJaeSoon/werft#3583). 그런 항목이 있는 주소의 `CONNECT`는 워크스페이스 검사용 CA가 서명한 인증서로 TLS를 끝내고, 안의 요청을 메서드와 경로로 판정한 뒤 upstream 인증서를 그 이름으로 검증해 보낸다. 그런 항목이 없는 주소는 지금처럼 연결 단계에서만 판정하고 내용을 읽지 않는다.
  - 풀어 본 주소에서는 websocket 같은 연결 upgrade를 `403`으로 거절한다. 그런 항목이 없는 주소의 websocket은 지금처럼 터널로 지나간다.
  - 거절 기록에는 까닭, 메서드, 안내 종류만 남는다. 경로와 query는 남기지 않는다.

### 운영자가 할 일

- **migration 하나가 `egress_denials`에 `reason`·`method`·`hint` 칸을 더한다**(JeongJaeSoon/werft#3583). nullable 칸 셋과 check 하나이고 기존 행은 고치지 않는다. check를 확인하느라 표를 한 번 읽는다.
  - api와 egress proxy는 어느 쪽을 먼저 올려도 된다. 새 proxy는 옛 api가 새 칸을 `400`으로 거절하면 옛 꼴로 한 번 다시 알린다.

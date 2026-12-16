### 운영자가 할 일

- **콘솔의 대화 턴 상세에 에이전트가 스스로 도는 턴이 제안 전에 읽은 저장소 위치가 보이고, metrics 역할의 `/metrics`가 `werft_conversation_repository_reads_total{tool, outcome}`을 낸다**(JeongJaeSoon/werft#3545). 새 env와 chart 값은 없다.
  - 위치는 턴의 글과 같이 가린다. DM은 그 사람만, 비공개 채널은 지금 멤버만 보고, 아니면 null이다. API 키는 이 경로가 전처럼 거절한다. 위치를 적기 전의 턴은 빈 목록이다.
  - migration `0541_conversation_repository_read_tallies`가 새 표 `conversation_repository_read_tallies`(도구와 결과별 수)를 만든다. 다른 표는 건드리지 않는다. 옛 api는 이 표에 쓰지 않으므로, api를 이 판으로 올리기 전까지 새 지표는 series 없이 나온다.
  - 응답에 더한 `repository_reads`는 빠져도 되는 칸이라, 새 web이 옛 api를 만나면 이 절을 그리지 않는다. 올리는 순서는 따로 없다.

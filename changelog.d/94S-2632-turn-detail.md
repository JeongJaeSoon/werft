### 운영자가 할 일

- **대화 탭의 줄을 누르면 턴의 상세가 열리고, 줄은 판단 까닭과 읽은 도구의 이름을 보인다**(JeongJaeSoon/werft#2973). api를 web보다 먼저 올린다. 턴 목록 응답에 꼭 있는 칸(`place`, `decision_reason`, `read_tools`, `withheld`)이 생겨, 새 web과 옛 api가 섞이면 대화 탭이 목록을 읽지 못한다.
  - migration이 `conversation_turn_permits`에 `read_tools` 칸을 더한다. 잠금은 짧고 옛 줄은 null로 남는다. 옛 줄의 턴은 읽은 도구를 "알 수 없음"으로 보인다. 이전 이미지로 되돌려도 된다. 이전 이미지는 이 칸을 읽지 않는다.
  - 상세(`GET /v1/agents/{id}/conversation-turns/{turn_id}`)는 Slack 글을 열 때마다 Slack에서 읽고 남기지 않는다. 비공개 채널과 DM의 글·답·까닭은 그 대화에 참여한 사람에게만 보이고, 관리자에게는 가린 까닭을 보인다.

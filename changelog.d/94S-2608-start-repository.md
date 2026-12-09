### 운영자가 할 일

- **에이전트 GitHub 설정의 `start_repository_id`를 이제 아무것도 읽지 않는다**(JeongJaeSoon/werft#3067). 올릴 때 할 일은 없다.
  - `PUT /v1/agents/{id}/github/settings`는 이 칸을 받아도 쓰지 않고, 빠진 요청도 받는다. 목록 밖 저장소를 `start_repository_outside`로 거절하지도 않는다. 저장하면 열에는 null이 들어간다.
  - `GET /v1/agents/{id}/github`의 이 칸은 늘 null이다. 이 칸으로 세션을 시작하던 동작은 이미 없었다.
  - 웹은 이 칸을 늘 null로 보낸다. 그래서 롤링 업그레이드 중 새 웹이 옛 API에 닿아도 저장된다.
  - API를 직접 부르는 클라이언트는 이 칸을 빼도 된다. 칸과 열은 이 판 뒤 두 릴리스가 지나면 지운다.

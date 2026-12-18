### 운영자가 할 일

- **routine에 종류(`kind`)와 볼 곳(`sources`) 칸을 더한다**(JeongJaeSoon/werft#3645). migration `0606_routine_look_around`가 `routines`에 두 칸과 CHECK 하나를 더한다. 있던 routine은 모두 `task`가 된다. 이전 판은 새 칸을 읽지 않으므로 migration 뒤의 DB에서 그대로 돈다. 아주 되돌리려면 CHECK와 두 칸을 지운다.
  - 콘솔 API `POST /v1/agents/{id}/routines`가 `kind: "look_around"`와 `sources`(저장소의 코드·이슈와 PR·CI, 워크스페이스 MCP 서버, 지난 작업)를 받는다. 둘러보기 routine은 그 에이전트를 읽을 수 있는 사람만 만들 수 있다(다른 사람은 404). 만든 둘러보기 routine은 이 판에서는 아직 돌지 않고, routine 목록의 수(`on_count`·`runs_within_day`)에도 세지 않는다.
  - **api를 web보다 먼저 올린다.** 새 web의 routine 만들기가 요청에 `kind`와 `sources`를 보내는데, 이 칸을 모르는 옛 api는 엄격한 검사로 400을 낸다.
  - **slack 역할을 api보다 먼저, 또는 함께 올린다.** 이전 판의 slack 역할은 종류를 모르고 둘러보기 routine을 보통 routine처럼 돌린다. 모든 slack 역할이 이 판이 되기 전에는 둘러보기 routine을 만들지 않는다.

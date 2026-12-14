### 운영자가 할 일

- **저장소 지침 파일(`AGENTS.md`·`CLAUDE.md`)을 256 KiB까지 받는다. 전에는 64 KiB를 넘으면 세션을 거절했다. release를 만들 때 읽은 파일이 40,000자를 넘으면 릴리스 목록에 비용 경고가 보이고, release와 세션은 막지 않는다**(JeongJaeSoon/werft#3352). migration `0510_release_instructions_length`가 `agent_releases`에 nullable 열 `instructions_length` 하나를 더한다. 옛 release는 null로 남고 경고가 없다.
  - 바닥은 worker가 파일을 읽을 때 정한다. worker 판을 올려야 64 KiB에서 256 KiB로 넓어진다. 옛 worker는 64 KiB를 넘는 파일의 세션을 전처럼 거절한다.
  - 옛 API는 새 열을 읽지 않으므로 섞인 배포에서도 새 release를 읽는다.

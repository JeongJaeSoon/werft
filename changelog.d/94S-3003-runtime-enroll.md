### 운영자가 할 일

- **대화 런타임이 뜰 때 api에 스스로 등록해 자기만 쓰는 열쇠를 받는다.** 열쇠는 런타임 메모리에만 있고 파일과 Secret 어디에도 남지 않는다. 런타임이 다시 뜨면 새로 등록하고, 정상 종료 때는 돌던 턴을 다 보고한 뒤 열쇠를 돌려준다. 거둬진 런타임은 30초 뒤 내려갔다가 다시 떠서 다시 등록한다. 사람이 값을 만들거나 옮기는 일은 없다.
  - api를 런타임보다 먼저 올린다. 등록을 모르는 api는 등록을 거절한다. 그때 `CONVERSATION_RUNTIME_TOKEN`이 있으면 런타임은 그 값으로 예전처럼 돈다. 값이 없으면 뜨지 않는다.
  - Helm: `conversationRuntime.enabled`일 때 chart가 런타임 전용 ServiceAccount(`<이름>-conversation-runtime`, 권한 없음)를 만든다. 런타임 Pod에는 audience `werft-conversation-runtime`, 수명 600초의 projected 토큰을 붙이고, api Pod에는 자기 ServiceAccount 토큰 자동 마운트를 켠다. 새 Role과 ClusterRole은 없다.
  - Compose: `conversation-enroll` 볼륨(tmpfs, uid 1000)이 새로 생기고 api와 `conversation-runtime` 두 서비스에만 붙는다. 런타임 쪽은 읽기 전용이다. 런타임은 api가 healthy가 된 뒤에 뜬다.
  - `CONVERSATION_RUNTIME_TOKEN`은 이번 릴리스에서 선택 값이 된다. 지금 넣어 둔 값은 그대로 두어도 된다(옛 이미지로 되돌렸을 때 쓰는 길이다). 새 설치에서는 넣지 않는다. 다음 릴리스에서 빠진다.

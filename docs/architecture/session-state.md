# 세션이 가진 것

세션이 이어지거나 갈라질 때 무엇이 따라가는지는 `packages/db/src/sessions/session-state.ts`의 `SESSION_STATE` 하나가 정합니다. 새 세션을 여는 길과 새로 시작은 넘기거나 비울 것을 여기서 읽습니다. 아래 표는 `tests/docs-session-state.test.ts`가 정의와 견줍니다. 누가 세션을 보고 조작하는지는 [권한 판정](permissions.md)이 맡습니다.

## 다섯 종류

| 종류 | 무엇 | 이어질 때 |
| --- | --- | --- |
| `session` | 대화, 작업 폴더, 공개 범위처럼 세션이 가진 것 | 길마다 정합니다 |
| `borrowed` | 에이전트의 설정과 기억, 격리 수준, 허용 주소, 예산, 연결한 계정과 key, 담당 팀 | 넘기지 않습니다. 세션에 찍어 둔 사본은 턴 경계에서 다시 찍고, 새 세션은 새로 찍습니다 |
| `run` | worker, 프로세스, worker token, 설치한 패키지 | 같은 세션에서도 worker가 새로 뜨면 사라집니다 |
| `record` | 비용, 감사 기록, 외부 접속 기록 | 일이 일어난 세션에 남습니다 |
| `row` | id, 상태, worker 배정, 저장본 표시, 어디서 이어졌는지 | 새 세션은 자기 것으로 시작합니다 |

격리 수준은 worker를 띄울 때 에이전트에서 읽습니다. 바꾸면 이미 도는 worker는 그대로이고, 다음에 뜨는 worker부터 따라갑니다.

## 길마다의 답

- `same`: 이어서 같이 씁니다.
- `copy`: 그때의 것을 복제해 따로 씁니다.
- `fresh`: 그 길의 시작값으로 시작합니다.
- `follow`: 복제하지 않고, 볼 때마다 맡긴 자리의 지금 값을 읽습니다.

같은 세션에서 다른 사람이 이어 말하면 세션이 그대로이므로 모두 `same`입니다. 그때 달라지는 것은 턴의 요청자와 한도, 읽는 기억 폴더, 이 세션 동안 허용입니다.

| 항목 | 무엇 | `restart` | `carry` | `fork` | `handoff` |
| --- | --- | --- | --- | --- | --- |
| `conversation` | 화면에 보이는 대화 | same | copy | fresh | fresh |
| `context` | 에이전트가 기억하는 앞 대화 | fresh | fresh | copy | fresh |
| `sources` | 말이 온 Slack 자리, 읽은 채널 | same | copy | copy | copy |
| `workspace` | 작업 폴더 | same | fresh | copy | fresh |
| `outputs` | 만든 파일 | same | fresh | copy | fresh |
| `repositories` | 붙인 저장소와 브랜치 | same | fresh | copy | fresh |
| `chosen_model` | 고른 모델 | same | fresh | copy | fresh |
| `folders_read` | 읽은 기억 폴더 | same | fresh | copy | fresh |
| `requester` | 부탁한 사람 | same | fresh | fresh | copy |
| `share` | 공개 범위 | same | fresh | copy | follow |
| `title` | 제목 | same | fresh | fresh | fresh |
| `places` | Slack 자리, 올린 커밋과 pull request | same | fresh | fresh | fresh |
| `task` | 작업의 부탁과 끝내는 조건 | same | fresh | fresh | fresh |
| `waiting_input` | 아직 답하지 않은 글 | fresh | fresh | fresh | fresh |
| `asks` | 승인과 질문, 이 세션 동안 허용 | fresh | fresh | fresh | fresh |
| `waits` | 걸어 둔 기다리기 | fresh | fresh | fresh | fresh |
| `handed_work` | 다른 에이전트에게 맡긴 일 | fresh | fresh | fresh | fresh |

- `restart`: 새로 시작입니다. 같은 세션에서 에이전트가 앞 대화를 잊습니다. 화면의 대화는 남고 새로 시작한 자리에 줄이 생깁니다.
- `carry`: 새 세션에서 이어 하기입니다. 이어 하는 사람이 처음 연 사람과 다를 수 있으므로, 그 세션을 읽는 사람 모두에게 보이는 것(`seen: "read"`)만 넘깁니다. 도구 호출은 넘기지 않습니다. 넘길 말은 `packages/platform/src/sessions/session-carry.ts`의 `carriedWords` 하나가 고르고, 거절할 세션은 `packages/db/src/sessions/session-carries.ts`의 `refusalOf`가 새 세션을 만드는 트랜잭션 안에서 봅니다.
- `fork`: 갈라서 시작입니다. 끝난 턴의 저장본 하나에서 파일과 맥락을 함께 복제하므로 둘은 같은 때의 것입니다.
- `handoff`: 다른 에이전트에게 맡기기입니다. 부탁의 글만 넘어가고, 요청자는 처음 부탁한 사람으로 남습니다.

복제한 말에는 온 Slack 자리가 함께 가므로, Slack에서 지운 글은 복제한 세션에서도 가려집니다. `folders_read`는 `context`를 따라갑니다. 기억하는 것에 폴더의 내용이 들어 있기 때문입니다.

대화를 숨기거나 삭제할 때 `carry`와 `fork`로 연 세션은 똑같이 다룹니다. 모두 찾는 것은 `packages/db/src/surface/hiding-places.ts`의 `heldAt`이고, 삭제는 그 모두를, 숨기기는 그 가운데 `copyGoesWith`가 고른 것만 데려갑니다.

## 새로 시작의 경계

경계는 새로 시작을 누른 때 세션에 있던 가장 큰 턴 번호입니다. `session_stops`의 `restart` 줄에 `through_turn`으로 적고, 가장 나중 줄의 번호보다 뒤의 턴만 새로 시작한 뒤의 것으로 봅니다.

`context_reset_turn_sequence`는 마지막으로 돈 턴의 번호라서 경계로 쓰지 않습니다. 새로 시작하며 취소된 글이 그보다 뒤 번호로 남습니다. 운영자의 `start_fresh`는 저장본을 잃은 세션의 복구라서 경계가 아닙니다.

## 새 상태를 더할 때

1. 다섯 종류 가운데 하나를 고릅니다. 주인이 에이전트, 워크스페이스, 사람이면 `borrowed`입니다.
2. `sessions`, `turns`, 저장본 manifest의 칸은 `SESSION_COLUMN_ITEM`, `TURN_COLUMN_ITEM`, `CHECKPOINT_PART_ITEM`에 어느 항목인지 적습니다. 적지 않으면 컴파일되지 않습니다. 항목이 여럿이면 모두 적고, 길의 답이 갈리면 그 길의 코드가 값을 새로 만듭니다.
3. 세션을 가리키는 표는 `cleanup-tables.ts`에 더한 뒤 `SESSION_TABLE_ITEM`에 적습니다.
4. 있는 항목에 들지 않으면 `SESSION_STATE`에 새 항목을 만들고 길마다의 답을 적습니다.
5. 정리할 때 지울지는 따로 정합니다(`cleanup-tables.ts`, `cleanup-skeleton.ts`).
6. 위의 표를 고칩니다. 사용자에게 보이는 동작이 바뀌면 사용자 문서도 같은 PR에서 고칩니다.

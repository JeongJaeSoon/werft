# 입력 출처

세션 턴이 어디서 들어왔는지, 그리고 그 턴이 줄에서 어떤 일로 서는지를 적는다.

줄은 세션 단위로 선다. 세션의 자리는 첫 `queued` 턴이 정한다. 긴 일인지는 보통 세션 누적으로 본다. 지난 24시간에 턴이 돈 시간이 `queue_long_session_sec`(기본 1,800초)를 넘으면 긴 일이다.

예외가 하나 있다. 첫 `queued` 턴이 사람의 턴이면 세션 누적과 상관없이 짧은 일로 선다. 사람의 턴은 `turns.sent_by_person`이 참인 턴이다.

- 이 값은 턴을 넣을 때 한 번 정하고 바꾸지 않는다.
- 이 값을 쓰지 않는 옛 판이 넣은 턴은 거짓이다. 그런 턴은 지금 기준(세션 누적)을 받는다.

## 표

| 출처 | 턴을 넣는 곳 | 사람의 턴 | 까닭 |
| --- | --- | --- | --- |
| 웹 입력창 | `postgres-unit-of-work.ts` `insertQueuedTurn`(새 세션, 메시지) | 예 | 로그인한 사람이 입력창에 쓴 글이다. requester는 `user`, `web_session`이다 |
| API, 사람 key | 같은 곳 | 예 | 그 사람으로 기록된다(`user`, `personal_key`). 그 사람의 스크립트가 보냈을 수도 있다. 그런 턴이 오래 돌면 아래 "짧은 일로 선 턴이 오래 돌 때"대로 긴 일로 센다 |
| API, 서비스 key | 같은 곳 | 아니오 | 사람이 아닌 key다(`api_key`, `service_key`) |
| API, 에이전트 key | 같은 곳 | 아니오 | 에이전트가 보낸 것이다(`api_key`, `agent_key`) |
| Slack 멘션, DM | 같은 곳(Slack 세션 처리의 새 세션) | 예 | 연결된 사람이 보낸 글이다(`user`, `slack_link`) |
| Slack 멘션 없는 답글(세션에 묶인 스레드) | 같은 곳(Slack 세션 처리의 append) | 예 | 위와 같다 |
| Slack 봇이 보낸 글 | 같은 곳 | 아니오 | `slack_bot`이다 |
| 작업 넘기기(`route_to_task`) | 같은 곳. 대화 turn이 넘긴 입력(`conversationTurnId`)이다 | 아니오 | 사람이 쓴 글이지만 이 세션에 보낸 것이 아니다. 대화 turn이 넘겼다. 사람의 멘션이나 DM에서 넘긴 것이면 `from_person_message`는 참이다(아래 "모델 호출 등급") |
| 새 작업 열기(`spawn_task`) | 같은 곳. `task`가 있는 첫 턴이다 | 아니오 | 작업 넘기기와 같다. 새 세션은 누적이 0이라 어차피 짧은 일로 선다. `from_person_message`도 작업 넘기기와 같다 |
| 잃은 턴 이어하기(버튼, API) | 같은 곳(`continueTurn`) | 누른 사람이 사람이면 예 | 사람이 지금 눌렀고, 그 결과를 기다린다 |
| 사람 답을 받아 park에서 돌아옴 | `parked-group.ts` `continueParkedTurn` | 예 | 사람이 답한 요청(`answered_by.actor_user_id`가 있음)이 하나라도 있으면 그 사람이 결과를 기다린다 |
| 답 없이 시간이 다 되어 park에서 돌아옴 | 같은 곳 | 아니오 | 기다리는 사람이 없다 |
| 사람이 resume으로 park 묶음을 이음(답 없음) | 같은 곳(`closeParkedGroup`) | 아니오 | 답한 요청이 없어 위와 같이 판정한다 |
| interrupt로 park 닫힘 | 같은 곳(`closeParkedGroup`) | 답한 이를 따름 | 사람이 답한 요청이 하나라도 있으면 예다 |
| push 결정 뒤 follow-up | `push-follow-ups.ts` `queuePushFollowUps`, `insertQueuedTurn`(플랫폼 턴) | 아니오 | 플랫폼이 넣는 이어가기다(`agent`, `push_decision`) |
| 양보 뒤 복귀 | `boundary-stop.ts` `carryStoppedTurnOn` | 아니오 | 플랫폼이 넣는 이어가기다 |
| 다시 돌리기(`start_fresh`) | `recovery-control.ts` `rerunUnknownTurn` | 옛 턴과 같게 | 같은 입력을 다시 돌린다 |
| 예약 작업 | 없음 | 해당 없음 | 턴을 넣는 코드가 아직 없다. 생기면 아니오다 |
| 대화 turn(M2) | 세션 줄에 서지 않는다 | 해당 없음 | 설치 전체 칸 W를 나눠 쓰는 다른 길이다 |

턴을 넣는 곳은 `packages/db/src/turn-insert-sites.test.ts`의 `SITES`가 모두 든다. 새로 생기는 곳은 이 표에 한 줄을 더하고 `sent_by_person`을 정한다.

## 한 세션에 여러 턴이 기다릴 때

첫 `queued` 턴이 정한다. 한 세션의 턴은 sequence 순서로 돈다.

- 이어가기가 먼저 있고 사람의 턴이 그 뒤에 오면, 세션은 긴 일 줄에 선다. 사람의 턴은 같은 자리에서 그 뒤에 돈다.
- 사람의 턴이 먼저면 세션은 짧은 일로 선다. 그 턴이 끝나면 다음 턴으로 자리를 다시 판정한다(턴 끝 돌려주기).

"기다리는 턴 가운데 사람의 턴이 하나라도 있으면 짧은 일"로 하지 않는다. 그렇게 하면 긴 이어가기가 사람의 턴을 타고 짧은 일 줄로 들어온다.

## 잡힌 자리

잡힌 자리를 긴 일로 세는 경우는 둘이다.

1. 그 세션의 턴 하나가 `queue_long_turn_sec`(기본 300초) 넘게 열려 있다.
2. 세션이 오래 돌았고, 첫 미완 턴이 사람의 턴이 아니다.

턴 끝에서 자리를 돌려줄지 판정할 때도 같은 식으로 다음 턴을 본다.

## 짧은 일로 선 턴이 오래 돌 때

- `queue_long_turn_sec`이 지나는 순간부터 긴 일로 센다. 턴을 끊지는 않는다.
- 그 턴이 양보하면 돌아오는 턴은 양보 뒤 복귀다. 그래서 지금 기준을 받는다.
- 그 턴이 돈 시간은 세션 누적에 더해진다.

## 모델 호출 등급

모델 회사가 한도로 돌려보낸 호출은 등급 순서로 다시 간다. 첫째는 사람이 기다리는 호출이고, 둘째는 나머지다. 같은 등급 안에서는 오래 기다린 호출이 먼저다. 규칙은 `providerCallGrade` 한 함수에만 둔다. `providerCallGradeOf`가 아래 칸을 읽어 그 함수에 넘긴다.

| 호출 | 읽는 칸 | 첫째 | 둘째 |
| --- | --- | --- | --- |
| 세션 호출 | 그 attempt가 지금 돌리는 턴의 `sent_by_person`, `from_person_message` | 둘 중 하나가 참 | 둘 다 거짓 |
| 대화 호출 m2(대화 turn) | `conversation_calls.conversation_turn_id`가 가리키는 줄 행의 `priority_class` | `called`(멘션, DM, 웹 입력), `engaged`(끼어 든 스레드의 답글) | `overheard`(엿들은 글로 스스로 연 turn) |
| 대화 호출 m1(엿들은 글 판정), summary | `conversation_calls.call_class` | | 모두 |

`from_person_message`는 사람의 멘션이나 DM에서 넘긴 작업 턴(`route_to_task`, `spawn_task`)에서만 참이다. 턴을 넣을 때 한 번 정한다.

- 대화 turn 가운데 작업을 넘기거나 열 수 있는 것은 사람이 부른 turn뿐이다. 에이전트가 스스로 연 대화 turn은 requester가 없어 답만 할 수 있다.
- 에이전트가 스스로 연 일(에이전트 key, push 뒤 follow-up, 양보 뒤 복귀)은 거짓이다.
- 이 칸은 줄에 서는 자리를 바꾸지 않는다. 짧은 일인지는 `sent_by_person` 하나로만 본다.
- 다시 돌리기(`start_fresh`)는 옛 턴의 값을 그대로 옮긴다.

알 수 없으면 첫째로 둔다. 사람이 뒤로 밀리지 않게 하려는 것이다. 대화 줄이 비어 있는 `priority_class`를 `called`로 읽는 것과 같은 규칙이다. 알 수 없는 경우는 셋이다.

- attempt가 돌리는 턴이 없다.
- 옛 판이 `call_class` 없이 넣은 대화 호출이다.
- m2 호출의 줄 행이 없거나 `priority_class`가 비었다.

## 모델 회사가 호출을 돌려보내는 동안의 줄

모델 회사가 429와 `retry-after`로 호출을 돌려보내면, 그 연결과 모델의 호출은 줄(`provider_call_line`)에 서서 차례를 기다린다. egress proxy가 호출을 잡아 두고 control-host에 다시 묻는다. 차례는 control-host가 DB 한 곳에서 정한다. 호출을 잡아 두는 proxy가 물을 때만 줄에 세운다. 그렇지 않은 proxy의 물음에는 전처럼 답한다.

- 줄의 한 행은 호출 하나가 아니라 턴이다. 작업 호출은 attempt가 돌리는 턴으로, 대화 turn의 호출은 대화 입력으로 선다. 그래서 엔진이 다시 보낸 호출과 멘션의 다음 시도는 새로 서지 않고 처음 선 자리로 돌아간다.
- 모델 회사의 답을 받은 호출은 줄을 떠난다. 그 턴의 다음 호출은 새로 선다.
- 첫째 등급이 묻고 있는 동안 둘째 등급은 나가지 않는다. 같은 등급 안에서는 먼저 선 행이 먼저 나간다.
- 429 뒤에는 맨 앞 하나만 먼저 나간다. 그 뒤 2초 동안 429가 없으면 지났다고 보고, 나머지가 선 순서대로 나간다. 문은 모델 회사에 남은 양을 모르기 때문이다. 429가 다시 오면 맨 앞부터 다시 시작한다. 뒤 호출이 작다고 맨 앞을 앞지르지 않는다.
- 15초 동안 묻지 않은 행은 뒤를 막지 않는다. 자리는 10분 동안 지킨다.
- 줄을 읽지 못하면 호출을 그대로 보낸다.

시간 값은 `packages/platform/src/limits/provider-line.ts` 한 곳에 있다. 설정 키는 없다. 엿들은 글 판정과 요약 호출, 세션 제목 호출은 줄에 서지 않는다.

# 기록

일어난 일을 남기는 표의 목록입니다. 무엇을 찾을 때 어느 표를 보는지, 새 기록을 어디에 더하는지를 적습니다.

규칙의 정본은 [`packages/db/src/records.ts`](../../packages/db/src/records.ts)의 `RECORDS`입니다. 표마다 종류, 답하는 물음, 행의 번호, 턴 번호의 뜻, 담은 글, 볼 수 있는 사람, 세션을 정리할 때의 처리, 지울 수 있는지, 감사 내보내기에 넣는지를 적습니다. 정의가 실제 열이나 다른 목록과 다르면 [`cleanup-tables.test.ts`](../../packages/db/src/sessions/cleanup-tables.test.ts)가 실패합니다. 표에 쓰는 폴더는 [표 주인](table-owners.md)이 정합니다.

합계, 예약, 대기 중인 일, worker가 이어서 일하는 데 쓰는 상태는 기록이 아닙니다.

## 읽는 순서

물음에 맞는 종류의 표에서 시작하고, 번호로 옮겨 갑니다. 시각이 가깝다고 같은 일로 보지 않습니다.

| 알고 있는 번호 | 처음 볼 곳 | 이어지는 곳 |
| --- | --- | --- |
| 모델 호출 ID(`exchange_id`) | `model_calls` | 비용은 같은 ID의 `provider_usage`나 `conversation_calls`, 세션은 `session_id`, 턴은 `session_id`와 `turn_sequence`로 `turns`, 부른 도구는 `provider_message_id`가 같은 `events`를 거쳐 `tool_calls`, 추적은 `werft.exchange_id`, 서버 로그는 `exchange_id` |
| 도구 호출의 `tool_use_id` | `tool_calls` | 부른 모델 호출은 `use_event_id`의 `events`에 적힌 메시지 번호로 `model_calls` |
| 세션 번호 | `turns` | 한 일은 `events`, 도구는 `tool_calls`, 모델 호출은 `model_calls`, 허락과 접속은 감사 표 |
| 대화 턴 번호 | `conversation_turns` | 비용은 `conversation_calls`, 모델 호출은 그 줄의 `exchange_id`로 `model_calls` |
| HTTP 요청 번호(`request_id`) | `authz_decisions` | 요청의 결과는 `receipts`, 서버 로그는 `request_id` |

모델 호출과 도구는 같은 세션, 같은 시도 안에서 메시지 번호로만 잇습니다([`model-call-tools.ts`](../../packages/db/src/usage/model-call-tools.ts)). 한 시도에 같은 번호의 호출이 둘이면 어느 쪽에도 잇지 않습니다. 이벤트를 보관한 세션은 되돌릴 때까지 이어지지 않습니다.

`model_calls`의 오래된 줄은 파일 저장소로 옮길 수 있고, 어느 날의 줄이 어느 파일에 있는지는 `model_call_archives`가 압니다([`model-call-archives.ts`](../../packages/db/src/limits/model-call-archives.ts)). 읽는 코드는 표와 파일을 함께 읽어야 하므로 `model_calls`를 바로 묻지 않고 [`usage/model-call-parts.ts`](../../packages/db/src/usage/model-call-parts.ts)를 거칩니다.

턴 번호는 표마다 뜻이 다릅니다. 이름이 같은 `turn_id`여도 정의의 `turn`을 먼저 봅니다.

| `turn` | 뜻 |
| --- | --- |
| `sequence` | 세션 안에서 몇 번째 턴인지(`turns.sequence`). 세션 번호와 함께 써야 턴 하나를 가리킴 |
| `row` | 턴의 행 번호(`turns.id`) |
| `conversation` | 대화 턴의 uuid(`conversation_turns.id`) |

## 표

"공개 문서의 줄"은 [저장소와 보존](../../apps/docs/content/docs/run-server/self-hosting/reference/storage.mdx)의 "데이터별 보존"에서 그 표를 설명하는 줄입니다. 공개 문서는 표 이름 대신 말로 적으므로 손으로 맞춥니다.

| 표 | 종류 | 답하는 물음 | 세션을 정리할 때 | 공개 문서의 줄 |
| --- | --- | --- | --- | --- |
| `turns` | 일 | 세션이 무엇을 부탁받았고 턴이 어떻게 끝났나 | 글을 비우고 남김 | 세션·turn·입력·receipt·도구·PR·사용량 원장 |
| `events` | 일 | 턴에서 에이전트가 차례로 한 말과 일 | 지움 | 세션 이벤트 |
| `conversation_turns` | 일 | 대화가 무엇을 물었고 무엇을 답받았나 | 남김 | 대화 턴·허가 |
| `agent_handoffs` | 일 | 어느 에이전트가 누구에게 무슨 일을 맡겼고 어떻게 끝났나 | 글을 비우고 남김 | 맡긴 일과 주고받은 글 |
| `handoff_messages` | 일 | 맡긴 일을 두고 두 에이전트가 무엇을 주고받았나 | 해당 없음 | 맡긴 일과 주고받은 글 |
| `model_calls` | 모델 호출 | 호출이 어떻게 끝났고 얼마나 걸렸나 | 남김 | 모델 호출의 결과와 걸린 시간 |
| `provider_usage` | 비용 | 세션의 호출이 얼마였나 | 남김 | 세션·turn·입력·receipt·도구·PR·사용량 원장 |
| `conversation_calls` | 비용 | 대화의 호출이 얼마였나 | 해당 없음 | 세션·turn·입력·receipt·도구·PR·사용량 원장 |
| `achievement_judgment_usage` | 비용 | 성과를 판정하는 호출이 얼마였나 | 해당 없음 | 세션·turn·입력·receipt·도구·PR·사용량 원장 |
| `tool_calls` | 도구 | 어느 도구를 불렀고 되었나 | 남김 | 세션·turn·입력·receipt·도구·PR·사용량 원장 |
| `package_versions` | 도구 | 공개 패키지의 어느 버전이 언제 처음, 마지막으로 설치되었나 | 해당 없음 | 설치한 공개 패키지의 버전 |
| `session_package_versions` | 도구 | 세션이 공개 패키지의 어느 버전을 설치했나 | 지움 | 설치한 공개 패키지의 버전 |
| `authz_decisions` | 감사 | 누가 무엇을 하려 했고 허락되었나 | 남김 | 권한 판정·도구 감사·바깥 접속 기록 |
| `authz_decision_repeats` | 감사 | 같은 읽기 허용이 한 시간에 몇 번 더 있었나 | 해당 없음 | 권한 판정·도구 감사·바깥 접속 기록 |
| `receipts` | 감사 | 명령이 어떻게 되었나 | 해당 없음 | 세션·turn·입력·receipt·도구·PR·사용량 원장 |
| `tool_call_audits` | 감사 | 도구 호출을 누가 허락했고 왜 돌았거나 안 돌았나 | 남김 | 권한 판정·도구 감사·바깥 접속 기록 |
| `egress_accesses` | 감사 | 세션이 바깥 어디에 닿았나 | 남김 | 권한 판정·도구 감사·바깥 접속 기록 |
| `egress_denials` | 감사 | 세션이 바깥 어디에서 막혔나 | 남김 | 권한 판정·도구 감사·바깥 접속 기록 |
| `egress_requests` | 감사 | 등록한 연결의 key로나 GitHub API로 어떤 요청이 나갔나 | 남김 | 권한 판정·도구 감사·바깥 접속 기록 |
| `launch_plans` | 감사 | 세션의 worker를 어떻게 돌리기로 정했나 | 남김 | worker 실행 결정·에이전트를 움직인 일·Slack 앱을 지운 기록 |
| `inbound_events` | 감사 | 바깥의 무엇이 에이전트를 움직였나 | 남김 | worker 실행 결정·에이전트를 움직인 일·Slack 앱을 지운 기록 |
| `slack_uninstall_purges` | 감사 | Slack 앱을 지울 때 무엇이 지워졌나 | 해당 없음 | worker 실행 결정·에이전트를 움직인 일·Slack 앱을 지운 기록 |

## 모델 호출이 아주 많아지면

대기열(Kafka 등)과 분석용 DB(ClickHouse 등)를 검토합니다. 다음 가운데 하나가 이어질 때입니다.

- 호출을 적는 일이 다른 저장을 늦춘다.
- 인덱스를 맞춘 뒤에도 30일 목록이나 합계가 몇 초씩 걸린다.
- 하루 100만 건을 넘는다. 180일이면 약 180GB다(한 줄 약 1KB로 어림).
- 옮긴 하루의 요약이나 연결 상태가 10초를 넘는다. 하루 100만 건에서 요약 약 10초, 연결 상태 18~20초였다(PGlite, 한 프로세스에서 하나씩 잰 값).

## 채널 대화의 기록을 지울 때

[`removeConversationRecords`](../../packages/db/src/surface/conversation-records.ts)가 한 트랜잭션에서 지웁니다. 지금은 백업을 복원한 뒤 [지운 기록](../../apps/docs/content/docs/run-server/self-hosting/reference/storage.mdx)을 다시 지울 때만 부릅니다. 지운 시각까지 만든 것만 지우고, DM 대화는 지우지 않습니다.

| 지우는 것 | 표 |
| --- | --- |
| 에이전트가 그 채널에서 끼어든 글의 기록 | `conversation_engagements` |
| 채널 요약과 그 이력 | `channel_summaries`와 딸린 줄 |
| 대화 턴과 일을 시작한 루틴 턴. 대기 줄, 주제의 엔진 장부, 그 턴이 받은 작업의 번호, 그 턴이 제안한 작업, 그 턴이 걸어 둔 기다림도 함께 | `conversation_turns`, `conversation_turn_queue`, `conversation_topic_sessions`, `agent_work_reads`, `task_proposals`, `agent_waits` |
| 그 턴이 다른 에이전트에게 맡긴 일의 글. 행은 남기고 맡긴 일은 끝냄 | `agent_handoffs`, `handoff_messages` |
| 둘러보기 루틴이 그 채널에 올렸거나 올릴 제안 | `task_proposals` |
| 위의 턴과 제안이 Slack에 올린 글과 올리려던 글의 발송 줄 | `slack_outbox` |
| 아직 읽지 않은 판단 버퍼 | `conversation_inputs` |
| 끼어들지 판단한 기록 | `conversation_judgments` |

채널 첫 소개(`channel_introductions`)는 행을 남기고 내용만 비웁니다.

| 남기는 것 | 까닭 |
| --- | --- |
| 세션, 세션의 턴·입력·이벤트·체크포인트, 세션이 올린 글의 발송 줄 | 세션의 기록이며 세션을 정리할 때 지움. 지운 글을 출처로 가진 세션은 멈춤 |
| 웹에서 넣은 입력과 그 턴 행 | 입력이 속한 세션과 함께 남음 |
| 비용, 모델 호출, 감사 기록 | 앞의 표에 적은 대로 지우지 않음 |
| 대화 행 | 지운 시각을 적어 둠 |
| 지운 글의 표식(`deleted_sources`) | 그 글을 다시 출처로 쓰지 않게 함. 글 내용은 없음 |
| 루틴과 그 실행 행 | 루틴의 설정과 실행 이력 |
| Slack에 이미 올라간 메시지 | Werft가 지우지 않음 |

채널에 글을 올리는 새 기록을 더할 때는 여기의 지우는 쪽이나 남기는 쪽에 함께 적습니다.

## 숨긴 대화를 삭제할 때

오너가 예약한 삭제는 스레드나 DM 주제 하나를 지웁니다([`conversation-deletion.ts`](../../packages/db/src/surface/conversation-deletion.ts)). 앞의 표에서 "남김"인 `conversation_turns`도 이때는 행째 지우고, 세션은 정리와 같은 길로 비웁니다. 메시지가 많아도 끝나도록 한 번에 1,000줄씩 나누어 지우고, 한 회차가 30초를 넘으면 다음 회차가 이어서 지웁니다. 어느 글이 그 스레드의 것인지는 메시지가 알려 주므로 판단 기록을 다 지운 뒤에 메시지를 지웁니다. 감사, 비용, 모델 호출의 행은 남고 `receipts`의 글만 비웁니다. 열마다 무엇이 남는지는 [`words-at-deletion.ts`](../../packages/db/src/testing/words-at-deletion.ts)가 정하고 시험이 지킵니다. 글을 담는 새 열은 거기에도 적습니다. 둘러보기 제안과 그 발송 줄은 채널 기록을 지울 때와 같은 함수(`deleteLookAroundProposals`)가 지웁니다.

## 새 기록을 더하는 법

1. 이미 있는 표에 열 하나로 되는지 먼저 봅니다. 같은 일을 두 표에 적지 않습니다.
2. 표를 선언한 뒤 `RECORDS`에 한 줄을 더합니다. 다른 기록과 이을 번호(세션, 턴, 시도, 모델 호출)를 열로 두고, 턴 번호는 이름만으로 뜻이 보이게 `turn_sequence`, `conversation_turn_id`처럼 짓습니다.
3. 세션 번호가 있으면 세션 정리는 `RECORDS`의 `onSessionPurge`를 따릅니다. 지우는 것으로 정하면 `cleanup-purge.ts`에 지우는 길도 적습니다. 적지 않으면 컴파일되지 않습니다.
4. 앱이 지울 수 없게 하려면 `app-role.ts`의 `AUDIT_TABLES`에도, 감사 내보내기에 넣으려면 `sessions/audit-exports.ts`의 `AUDIT_EXPORT_TABLES`에도 적습니다. 앞의 것은 설치할 때 그 파일만 따로 돌고, 뒤의 것은 적은 순서가 잠그는 순서여서 각각 제자리에 있습니다.
5. 이 문서의 표와 공개 문서 세 언어의 보존 표에 더합니다.

기록이 아닌데 세션, 턴, 시도, 모델 호출, 대화의 번호를 가진 표는 `cleanup-tables.ts`(세션 번호가 있을 때)나 `cleanup-tables.test.ts`의 `NO_RECORDS`에 적습니다. 어느 쪽에도 없으면 시험이 실패합니다.

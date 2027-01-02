# 잠금 순서

한 거래(transaction)가 여러 표의 줄을 잠글 때 지키는 차례입니다. 두 거래가 같은 줄들을 서로 다른 차례로 잠그면 서로를 기다리다 멈추고(교착), PostgreSQL이 1초 뒤 한쪽을 끊습니다.

차례를 적는 곳은 이 문서 하나입니다. 코드의 주석에는 그 자리에서만 맞는 까닭만 적습니다.

## 지키는 것

1. 아래 [차례](#차례)에서 앞에 있는 표를 먼저 잠급니다. 한 표의 줄이 여럿이면 id 차례로 잠급니다.
2. 앞의 표를 나중에 알게 되는 일은 잠그지 않고 먼저 읽은 뒤, 차례대로 잠그고 다시 확인합니다(예: `lockSessionForControl`은 세션에서 launch를 읽고, launch와 세션을 차례로 잠급니다).
3. 차례를 지킬 수 없는 거래는 `transactionWithBindingRetry`로 엽니다. 교착으로 끊기면 처음부터 다시 하므로 아무도 모릅니다. 거래 안에서 DB 밖에 하는 일이 있으면 다시 해도 되는 일이어야 합니다.
4. 둘 다 아니면 [거꾸로 잡는 짝](#거꾸로-잡는-짝)에 적고, 끊겼을 때 어떻게 되는지를 함께 적습니다.

## 차례

| 묶음 | 표 |
| --- | --- |
| 사람 | `invites`, `users`, `memberships`, `linked_accounts`, `web_sessions`, `api_keys` |
| 루틴 | `routines` |
| 실행 자리 | `worker_launches` |
| 워크스페이스 | `workspaces` |
| 세션 | `session_outcomes`, `sessions` |
| 에이전트와 팀 | `agents`, `agent_usage`, `agent_admins`, `member_teams`, `agent_admin_teams`, `session_shares`, `session_share_targets`, `member_team_members` |
| Slack 연결 | `slack_apps`, `slack_installations`, `agent_identities`, `surface_bindings` |
| 대화 | `conversation_topics`, `conversation_follow_ups`, `conversation_inputs`, `conversation_judgments`, `conversation_turn_permits`, `conversation_turns`, `conversation_turn_queue` |
| 세션의 줄 | `session_links`, `pending_requests`, `turns`, `attempts`, `executions`, `agent_waits`, `queue_messages`, `receipts`, `unassigned_sessions` |
| 보낼 글 | `slack_outbox` |

- **세션의 줄**은 `sessions`의 줄을 잡은 뒤에는 어떤 차례로 잠가도 됩니다. 그 세션의 줄을 고치려는 다른 거래는 `sessions`에서 기다립니다.
- 표에 없는 표는 차례를 정하지 않았습니다. 여러 길이 함께 잠그게 되면 여기에 더합니다.

## 거꾸로 잡는 짝

"끊기면"은 두 가지입니다. 어느 쪽이든 끊긴 거래가 쓴 것은 하나도 남지 않습니다.

- **다시 보냄**: 503을 답합니다. worker는 스스로 다시 묻고, 화면과 API는 같은 요청을 다시 보내면 됩니다.
- **다음 차례**: 배경 일이거나 Slack의 사건입니다. 남아 있다가 다음 차례에 다시 합니다.

| 먼저 잡은 표 | 나중에 잡는 표 | 길 | 끊기면 |
| --- | --- | --- | --- |
| `web_sessions`, `api_keys`, `sessions`, `conversation_follow_ups`, `conversation_turns`, `agent_waits` | `linked_accounts` | 한 사람의 이용을 끝내는 일(`access-ends.ts`). 그 사람의 `users` 줄을 먼저 잡아, 같은 사람의 다른 일은 거기서 기다립니다. | 관리자가 눌렀으면 다시 보냄, Slack이나 로그인 서비스가 알렸으면 다음 차례 |
| `conversation_follow_ups`, `conversation_turns`, `turns`, `queue_messages`, `receipts`, `unassigned_sessions`, `agent_waits` | `member_teams` | 위와 같음 | 위와 같음 |
| `sessions` | `web_sessions`, `api_keys` | 위와 같음. 로그인 계정으로 들어올 때도 그렇습니다. | 위와 같음 |
| `conversation_turns` | `conversation_follow_ups` | 위와 같음 | 위와 같음 |
| `agents`, `agent_usage`, `member_teams`, `agent_admin_teams`, `member_team_members`, `surface_bindings`, `conversation_topics`, `conversation_inputs` | `sessions` | 세션 시작. 권한을 다 본 뒤에 세션의 줄을 넣고 고칩니다. | 다시 보냄. 대화에서 연 것은 다음 차례 |
| `conversation_turns` | `surface_bindings` | 대화의 턴이 일을 시작할 때. 턴의 줄을 먼저 잡아 한 번만 시작합니다. | 다음 차례 |
| `conversation_turns` | `users`, `memberships`, `linked_accounts`, `workspaces`, `sessions`, `agents`, `member_teams`, `agent_admin_teams`, `session_shares`, `member_team_members` | 대화의 턴이 일하던 세션에 글을 보탤 때. 턴의 줄을 먼저 잡아 한 번만 보탭니다. | 다음 차례 |
| `member_team_members` | `session_shares`, `session_share_targets` | 요청한 사람의 권한을 다시 보는 일(`requester-locks.ts`). 팀을 거쳐 온 권한을 본 뒤에 공유를 봅니다. | 다시 보냄 |
| `sessions` | `workspaces` | 세션의 시작, 멈춤, 끝냄. 긴급 정지는 워크스페이스를 먼저 잡습니다. | 다시 보냄 |
| `sessions` | `session_outcomes` | 세션이 연 PR을 적고 끝낼 때 | 다시 보냄 |
| `sessions`, `turns`, `attempts`, `executions`, `queue_messages` | `worker_launches` | 일을 마친 worker의 자리를 다음 세션에 주는 일(`slot-room.ts`)과 미리 띄운 worker를 주는 일(`reservations.ts`) | worker는 다시 보냄, scheduler는 다음 차례 |
| `attempts` | `sessions` | heartbeat. 여럿을 문장 하나로 적습니다. | 다시 보냄 |
| `turns`, `attempts`, `queue_messages` | `conversation_inputs` | worker가 다음 입력을 받을 때 | 다시 보냄 |
| `turns`, `attempts`, `executions`, `queue_messages`, `receipts`, `session_links`, `pending_requests`, `agent_waits` | `conversation_follow_ups` | 사람의 글이나 답이 와서 걸어 둔 "나중에 다시 확인"을 거둘 때 | 다시 보냄 |
| `pending_requests`, `receipts` | `conversation_turn_permits`, `conversation_turns` | 물은 것에 사람이 답할 때. 기다리던 턴을 이어 줍니다. | 다시 보냄 |
| `slack_outbox` | `session_links`, `executions`, `queue_messages`, `receipts` | 턴의 답을 넣은 뒤 그 턴을 끝내는 일과 글을 보내는 일 | worker는 다시 보냄, 보내는 일은 다음 차례 |
| `session_links` | `sessions`, `session_shares`, `conversation_turns` | Slack 스레드에 세션을 잇는 일과 그 스레드에 글을 넣는 일 | 다음 차례 |
| `agent_waits` | `conversation_turn_permits`, `conversation_turns` | 대화의 턴이 기다릴 일을 걸 때 | 다시 보냄 |
| `conversation_inputs`, `conversation_follow_ups`, `conversation_turns`, `conversation_turn_queue` | `conversation_topics` | 온 글이나 쓴 글의 스레드를 정하는 일. 글을 먼저 잡아 한 번만 정합니다. | 화면에서 한 것은 다시 보냄, Slack의 것은 다음 차례 |
| `conversation_topics` | `agents`, `surface_bindings` | Slack의 사건을 다 처리했다고 적는 일(`slack-inbound-events.ts`) | 다음 차례 |
| `conversation_turns`, `conversation_turn_queue` | `conversation_turn_permits` | 대화의 턴을 만들고 집는 일 | 다음 차례 |
| `conversation_turn_permits`, `conversation_turns`, `conversation_turn_queue`, `session_links` | `conversation_inputs` | 대화 기능을 켜고 끄는 일(`conversation-rollout.ts`)과 웹에서 연 일을 마무리하는 일 | 다시 보냄 |
| `session_links` | `conversation_turn_permits`, `conversation_turn_queue` | 대화 기능을 켜고 끄는 일 | 다시 보냄 |
| `surface_bindings` | `agents`, `session_shares` | 채널에 들어온 일과 채널의 종류가 바뀐 일 | 다음 차례 |
| `routines` | `users`, `memberships` | 루틴을 손으로 돌리거나 루틴의 카드에 답할 때 | 다시 보냄 |
| `workspaces` | `users`, `memberships`, `web_sessions` | 설치의 첫 오너, 프라이머리 오너 넘기기, Slack 계정 연결 | 다시 보냄 |
| `web_sessions` | `memberships` | 비밀번호를 다시 정한 뒤의 로그인 | 다시 보냄 |
| `slack_outbox`, `turns` | `conversation_topics`, `conversation_inputs`, `conversation_judgments`, `conversation_turns`, `conversation_turn_queue` | 대화와 세션을 삭제하는 일, 연결을 끊은 Slack 앱이 남긴 것을 지우는 일(`conversation-deletion.ts`, `cleanup-purge.ts`, `slack-apps.ts`) | 배경 일은 다음 차례, 앱 연결 끊기는 다시 보냄 |
| `slack_outbox` | `conversation_follow_ups`, `agent_waits`, `turns`, `attempts` | 위와 같음 | 위와 같음 |
| `turns` | `sessions` | 위와 같음. 지울 줄을 나누어 지웁니다. | 다음 차례 |
| `agent_waits` | `attempts`, `conversation_inputs`, `conversation_judgments`, `conversation_turn_queue` | 위와 같음 | 다음 차례 |
| `conversation_turns`, `conversation_turn_queue` | `conversation_judgments` | 위와 같음 | 다음 차례 |
| `conversation_judgments` | `conversation_inputs` | 위와 같음 | 다음 차례 |
| `conversation_turn_queue` | `conversation_turns` | 위와 같음 | 다음 차례 |

## 잠금을 쥔 채 하지 않는 일

- Docker나 Kubernetes를 부르지 않습니다. 답이 올 때까지 그 세션의 닫기와 메시지가 함께 기다립니다.
- 작업 공간을 지우는 일이 그 예입니다. 첫 시도와 재시도는 launch와 세션을 차례로 잠그고 같은 함수(`openReclaimAttempt`)로 허락을 받은 뒤, 거래를 닫고 나서 지웁니다. 시도가 끝났다고 적는 일과 정산은 잠그지 않고, 허락받은 번호(claim id)를 조건으로 한 UPDATE 하나로 합니다.

## 시험이 보는 것

PGlite로 도는 시험은 제품 코드가 연 거래마다 잠그는 표를 차례대로 봅니다. 위의 차례와 반대이고 목록에도 없으면 그 자리에서 실패합니다(`packages/testkit/src/lock-order.ts`).

시험은 다음을 보지 않습니다.

- 외래 키가 부모 줄에 거는 잠금과 trigger 안의 잠금. 문장에 나오지 않습니다.
- advisory lock(`pg_advisory_xact_lock`). 줄의 잠금이 아닙니다.
- 기다리지 않는 잠금(`SKIP LOCKED`, `NOWAIT`). 교착하지 않습니다.
- 시험이 직접 연 거래와 `transactionWithBindingRetry`로 연 거래.
- 실제로 같은 줄인지. 표만 봅니다.

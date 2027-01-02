# 워크스페이스 권한 판정

에이전트가 채널의 글을 읽고 답할 때의 규칙은 [에이전트가 채널을 읽는 규칙](channel-reading.md)에 있다.

동작별로 누가 할 수 있는지는 사용자 문서의 [역할과 권한](../../apps/docs/content/docs/roles-and-permissions.mdx)에 표로 있다. `tests/docs-permission-tables.test.ts`가 그 표의 칸을 실제 판정 함수의 답과 견준다. 규칙이 바뀌면 `bun scripts/permission-matrix.ts <ko|en|ja>`로 전체 표의 줄을 다시 출력해 옮긴다. 키에 필요한 범위는 `action-rules.ts`에 있다. 예를 들어 멤버에게 `sessions:write`가 있어도 공유받지 않은 세션에는 글을 쓸 수 없다. 대화와 세션을 누가 보는지의 순서는 [대화와 세션을 누가 보나](view-permissions.md)에 있다.

## 역할은 관계다

사람은 팀에 들고, 팀은 에이전트에 지정된다. 역할은 사람에게 붙는 딱지가 아니라 **사람과 대상 하나 사이의 관계**다. 그래서 한 사람이 팀마다, 에이전트마다 다른 역할일 수 있다.

```mermaid
classDiagram
  direction TB
  class Workspace["워크스페이스"]
  class Person["사람"]
  class Team["팀"]
  class Agent["에이전트"]
  class Session["세션"]
  class Routine["루틴"]
  class Membership["워크스페이스의 사람"] {
    역할: 오너 | 멤버
  }
  class TeamMembership["팀의 사람"] {
    역할: 팀 관리자 | 팀 멤버
  }
  Workspace "1" *-- "여럿" Membership
  Person "1" -- "여럿" Membership
  Workspace "1" --> "0..1" Membership : 프라이머리 오너
  Workspace "1" *-- "여럿" Team
  Workspace "1" *-- "여럿" Agent
  Team "1" *-- "여럿" TeamMembership
  Membership "1" -- "여럿" TeamMembership
  Agent "여럿" --> "1" Team : 담당 팀
  Agent "여럿" --> "0..여럿" Team : 추가한 팀
  Agent "여럿" --> "0..여럿" Membership : 에이전트 관리자로 지정
  Agent "여럿" --> "0..여럿" Team : 쓸 수 있는 팀 (고른 팀만 쓰기일 때)
  Session "여럿" --> "0..1" Agent
  Agent "1" *-- "여럿" Routine
  Session "여럿" --> "0..1" Membership : 시작한 사람
  Session "여럿" --> "0..여럿" Membership : 공유받은 사람
  Session "여럿" --> "0..여럿" Team : 공유받은 팀
  Routine "여럿" --> "0..1" Membership : 만든 사람
```

비어 있을 수 있는 곳이 셋 있다. 프라이머리 오너는 첫 계정이 생기기 전과 되살리기를 기다리는 동안 없다. 세션의 에이전트는 에이전트를 두지 않던 옛 판의 세션에 없다. 세션을 시작한 사람은 API 키와 루틴이 시작한 세션에 없다.

판정하는 쪽은 이렇게 나뉜다.

```mermaid
classDiagram
  direction LR
  class Principal["주체"] {
    사람 | API 키 | Slack 앱
  }
  class ResourceKind["대상의 종류"]
  class Resource["대상"]
  class Relation["관계의 종류"] {
    대상의 종류마다 정해진 목록
    무엇을 품는지
  }
  class Action["동작"]
  class Rule["규칙"]
  class CustomRole["만든 역할"] {
    이름
  }
  class Permission["권한"] {
    허용 | 거부
  }
  class Assignment["할당"]
  class Assignee["할당받는 쪽"] {
    사람 | 팀
  }
  Resource "여럿" --> "1" ResourceKind
  Relation "여럿" --> "1" ResourceKind
  Principal "여럿" --> "여럿" Resource : 관계를 읽음 (대상마다 0..여럿)
  Action "여럿" --> "1..여럿" ResourceKind : 할 수 있는 종류
  Action "1" --> "1" Rule
  Rule "여럿" --> "여럿" Relation : 이 가운데 하나면 됨
  Permission "여럿" --> "1" Action : 맡길 수 있는 넷 가운데
  CustomRole "1" *-- "0..여럿" Permission : 동작마다 하나까지
  Assignment "여럿" --> "0..여럿" CustomRole
  Assignment "1" *-- "0..여럿" Permission : 개인 예외
  Assignment "여럿" --> "1" Assignee
```

### 관계와 품는 것

관계마다 무엇을 품는지를 적고 순위 번호는 매기지 않는다. 그래야 "기록은 보지만 답하지 못하는 역할"처럼 한 줄에 서지 않는 역할도 더할 수 있다. 한 사람이 여러 관계를 가지면 할 수 있는 일을 합친다. 정본은 contracts의 `relations.ts`이고, `tests/docs-permission-tables.test.ts`가 이 표와 견준다. 목록에 없는 이름은 아무 관계도 아니다.

| 대상 | 관계 (왼쪽이 오른쪽을 품는다) |
| --- | --- |
| `workspace` | `primary_owner` ⊃ `owner` ⊃ `member` |
| `team` | `manager` ⊃ `member` |
| `agent` | `manager` ⊃ `team_member` ⊃ `member` |

에이전트의 관계는 이렇게 정해진다.

- **지정된 팀**은 담당 팀 하나와 추가한 팀들이다.
- `manager`는 지정된 팀 가운데 하나의 팀 관리자이거나 따로 지정한 사람이다.
- `team_member`는 지정된 팀 가운데 하나의 팀 멤버다.
- `member`는 그 에이전트를 쓸 수 있는 사람이다(에이전트 멤버 설정).
- 워크스페이스 오너는 에이전트의 관계가 아니다. 규칙이 워크스페이스의 관계를 함께 적는다. 그래서 "오너라도 그 에이전트의 관리자여야 한다"(비공개 채널 연결 승인) 같은 규칙도 한 줄로 적힌다.

세션을 시작한 사람과 공유받은 사람, 루틴을 만든 사람은 역할이 아니라 그 세션과 루틴의 기록이다. 공유의 판정(`session-shares.ts`, `agent-reach.ts`)이 읽는다. 루틴의 회차에는 시킨 사람이 없다.

### 꼭 지키는 조건

| 조건 | 지키는 자리 |
| --- | --- |
| 프라이머리 오너는 워크스페이스마다 한 명을 넘지 않고, 활성 오너다. 정해진 뒤에는 비지 않는다 | DB trigger |
| 워크스페이스에는 활성 오너가 한 명 이상 있다 | DB trigger |
| 사람, 팀, 에이전트는 같은 워크스페이스 안에서만 이어진다 | DB 외래 키 |
| 한 사람은 한 팀에 한 번만 들고, 역할은 하나다 | DB 유일 조건 |
| 역할은 정해진 값 가운데 하나다 | DB CHECK |
| 에이전트의 담당 팀은 정확히 하나다 | DB의 빈 값 금지 |
| 추가한 팀은 담당 팀과 겹치지 않는다. 담당 팀이 바뀌어 겹치면 추가한 팀에서 빠진다 | 팀 더하기와 담당 팀 바꾸기가 같은 에이전트 행을 잠그고 확인 |
| 담당 팀이 되는 팀에는 활성 팀 관리자가 있다(만들 때와 바꿀 때) | 같은 서비스가 팀의 행을 잠그고 확인 |
| 사람이 있는 팀에는 활성 팀 관리자가 한 명 이상이다. 계정 비활성화는 예외다 | DB trigger `team_managers_keep_one` |
| 에이전트를 맡은 팀은 비울 수 없다 | DB trigger |
| 동작마다 규칙이 정확히 하나다 | 타입 검사 |
| 할당은 맡길 수 있는 동작 넷에만 된다 | 저장할 때 문서 전체를 거절 |
| 모르는 역할 값은 관계 없음으로 읽는다 | `relationHolds`와 `agentRelationThrough` |
| 역할이나 예외를 할당받은 팀의 사람은 워크스페이스 오너만 넣고 뺀다. 팀 관리자에게는 `team_has_assignment`로 답한다. 팀 관리자를 정하고 이름을 바꾸는 일은 그대로다 | `member-teams.ts`가 팀의 행을 잠그고 확인. 할당을 저장할 때도 같은 행을 잠근다 |
| 멤버의 이메일은 워크스페이스 오너의 답에만 있다. 이름 대신 쓰지도 않는다 | 팀과 에이전트 관리자의 서비스, `user-names.ts`의 `shownName`. 이름에 든 이메일은 `users`의 trigger `users_name_without_email`이 저장할 때 `@` 앞부분만 남긴다. 그래서 이름을 읽는 자리는 따로 확인하지 않는다 |
| 비밀번호가 없는 사람이 처음 비밀번호를 만드는 것은 워크스페이스 오너만 한다(`workspace.manage`). 초대와 재설정 링크로 만드는 길은 따로다 | `reauth.ts`가 시작할 때와 끝낼 때, `login-methods.ts`의 `createPassword`가 잠근 뒤 |
| 거부는 허용보다 앞선다. 프라이머리 오너에게는 거부를 적용하지 않는다 | `permission-policy.ts` |

### 이름

DB의 표와 열 이름은 역할의 이름이 바뀌기 전의 것이 남아 있다. 값과 코드, API는 새 이름을 쓴다.

| 무엇 | 코드 | DB | API |
| --- | --- | --- | --- |
| 워크스페이스 오너, 워크스페이스 멤버 | `WorkspaceRole` = `owner`, `member` | `memberships.role`, `invites.role` | `role` |
| 프라이머리 오너 | 관계 `primary_owner` | `workspaces.primary_owner_user_id` | `primary_owner` |
| 팀 관리자, 팀 멤버 | `TeamMemberRole` = `manager`, `member` | `member_team_members.role` | `role`, 팀 목록의 `managers` |
| 담당 팀 | `managingTeam` | `agents.managing_team_id`, 지난 기간은 `agent_team_periods` | `/v1/agents/{id}/managing-team` |
| 추가한 팀 | `additionalTeams` | `agent_admin_teams` | `/v1/agents/{id}/additional-teams` |
| 개별 지정한 에이전트 관리자 | `agentAdmins` | `agent_admins` | `/v1/agents/{id}/managers` |
| 관리자 없는 에이전트 | `withoutManager` | `agents.ownerless_since` | `/v1/agents-without-manager`, `without_manager` |
| 에이전트 멤버 | `AgentUsageScope` | `agent_usage`, `agent_usage_targets` | `/v1/agents/{id}/usage` |
| 세션의 공유 | `SessionShareScope` | `session_shares`, `session_share_targets` | `share` |
| 할당 | `PermissionPolicy` | `workspace_permission_policies` | `/v1/workspace/permissions` |

- API의 경로와 동작의 이름에는 그 일을 할 수 있는 역할의 이름을 넣지 않는다. 관리자 목록처럼 역할 자체를 다루는 경로는 예외다.
- 옛 이름으로 온 요청은 거절하고 지금 이름을 알려 준다(`apps/control-host/src/api/renamed.ts`, `reason_code: renamed`).
- 지난 감사 기록의 옛 동작 이름은 고치지 않는다.
- 저장된 사용 근거(`UsageBasis`)의 `manager`는 관리자가 아니라 지정된 팀의 팀 멤버를 뜻하고, 읽고 쓰는 한 곳에서 `team_member`로 옮긴다.
- `owner_id`와 `ownerScope`는 데이터를 나누는 칸(워크스페이스)의 이름이고 역할이 아니다.

### 판정하는 순서

판정은 `policy.ts` 한 곳에서 한다.

1. **누구인가.** 사람, 키, Slack 앱을 다시 읽는다. 비활성이면 끝난다.
2. **대상을 볼 수 있는가.** 같은 워크스페이스인지, 그 자리(DM, 비공개 채널, 공유 범위)에 드는지 본다. 아니면 "없음"으로 답한다.
3. **할당에 거부가 있는가.** 있으면 거부한다. 프라이머리 오너에게는 적용하지 않는다.
4. **규칙에 맞는 관계인가.** 맡길 수 있는 동작은 할당의 허용으로도 맞는다.
5. **부른 길이 허락하는가.** 키의 범위와 Slack 앱의 범위를 본다.
6. **상태가 허락하는가.** 요청에 답하는 일이면 답할 사람인지, 세션을 시작하거나 이어 가는 일이면 그 에이전트를 쓸 수 있고 멈춰 있지 않은지 본다.
7. **기록한다.**

규칙의 표는 셋이다. `action-rules.ts`는 동작마다, `approvers.ts`와 `agent-reach.ts`는 자리(DM, 공개 채널, 비공개 채널, 웹, 키, 루틴)마다 답이 다르다. 세 표가 같은 관계 이름을 쓴다. 관계를 DB에서 읽는 일은 `packages/db/src/access-control/relations.ts`가 하고, 목록을 거르는 조회와 잠근 뒤의 재확인도 이 파일의 함수를 쓴다.

화면은 역할을 보고 짐작하지 않는다. 서버가 에이전트와 팀의 답에 그 사람이 할 수 있는 동작을 `actions`로 함께 준다. `actions`는 화면에 무엇을 보일지만 정하고, 요청은 그때 다시 판정한다. 할 수 없는 까닭의 글에만 역할의 이름을 쓴다. 세션을 "담당 팀이 보기"로 둘 때 보게 될 팀의 이름은 에이전트와 세션 공유의 답에 `audience_teams`로 준다. 담당 팀이 먼저이고 추가한 팀이 뒤따른다. 담당 팀이 바뀌기 전에 시작한 세션은 그때의 담당 팀만 준다.

정한 자리 밖에서 역할을 이름과 비교하거나 팀의 사람을 읽으면 `tests/architecture.roles.test.ts`가 실패한다. 할 수 있는지를 가리는 것이 아니라면(알릴 사람의 이름, 센 수) 그 시험의 목록에 까닭과 함께 적는다.

### 새 개념을 더하는 순서

왼쪽부터 차례로 고친다. 빠뜨린 자리는 오른쪽 칸의 검사가 실패해 알려 준다.

| 더하는 것 | 고치는 곳 | 빠뜨리면 실패하는 것 |
| --- | --- | --- |
| 동작 | ① `authorization.ts`의 동작 목록과 `authorization-requests.ts`의 대상 종류 ② `action-rules.ts`의 규칙 한 줄. 키로도 하는 일이면 범위도 ③ 서버의 요청이 이 동작으로 판정을 부른다 ④ 콘솔이 쓰는 세 언어의 이름(`permission.<동작>`)과 권한표의 묶음(`access.tsx`) ⑤ `policy-matrix.test.ts`와 `action-rules.test.ts`의 기대값 ⑥ "역할과 권한" 문서 세 언어의 줄 | ①② 타입 검사 ③ `architecture.roles.test.ts` ④ 타입 검사와 카탈로그 시험 ⑤ 타입 검사와 권한표 시험 ⑥ 문서 표 시험 |
| 관계(역할) | ① `relations.ts`의 관계와 품는 것 ② 저장하는 역할이면 역할의 값 목록, DB의 CHECK와 migration, 정하는 API ③ db의 `relations.ts`. 팀의 역할이면 에이전트에서 무엇이 되는지도 ④ 이 관계로 달라지는 규칙 ⑤ 시험의 사람 목록과 기대값 ⑥ 세 언어의 이름과 고르는 화면 ⑦ 위의 관계 표와 "역할과 권한" 문서 | ① 타입 검사와 `relations.test.ts` ② 값 목록과 CHECK를 견주는 시험(db의 `relations.test.ts`) ③ 타입 검사와 세 길의 답을 견주는 시험 ④⑤ 권한표 시험 ⑥ 타입 검사 ⑦ 문서 표 시험 |
| 대상 | ① `authorization.ts`의 대상의 종류 ② 사람이 관계를 가지면 `relations.ts`와 읽는 함수. 아니면 어느 대상의 관계로 판정하는지 ③ 다른 워크스페이스의 것을 "없음"으로 답하는 확인 ④ 동작과 규칙 ⑤ 목록을 거르는 조회 ⑥ 화면이 단추를 그리면 답의 `actions` ⑦ 문서 | ① 종류만 더하면 아무것도 실패하지 않는다. 동작을 붙일 때 ④의 검사가 시작된다 ② 관계 목록은 타입 검사. 읽는 함수를 빠뜨리면 그 관계로는 아무도 허락되지 않는다 ③ 정책 시험 ④⑦ 위와 같다 |

권한표 시험의 기대값은 규칙에서 만들어 내지 않고 손으로 적는다. 만들어 내면 잘못 쓴 규칙도 통과한다.

### 팀이 여러 개일 때

비용을 세는 팀, 팀 기억의 주인, 기간의 기준은 담당 팀 하나다. 추가한 팀은 오너가 더하고, 빼는 것은 에이전트 관리자도 한다.

| 무엇 | 추가한 팀의 팀 관리자 | 추가한 팀의 팀 멤버 |
| --- | --- | --- |
| 에이전트 부르기, 설정·사용량·비용·기록 보기, 게시 전의 에이전트 보기 | 예 | 예 |
| 설정 바꾸기, 긴급 정지 풀기 | 예 | — |
| 긴급 정지, 루틴 멈추기, 성과 검토 | 예 | 예 |
| 요청에 답하기, 비공개 채널의 세션과 대화 보기 | 예. 비공개 채널이면 그 채널에 있을 때 | 예. 비공개 채널이면 그 채널에 있을 때 |
| 루틴 만들기 | 예 | 예. 고치고 삭제하는 것은 자기가 만든 것 |
| "담당 팀이 보기" 세션, 비용과 사용량 | 지금 담당 팀이 맡은 때의 것 | 지금 담당 팀이 맡은 때의 것 |
| 월 예산 정하기(오너만) | — | — |
| 담당 팀 바꾸기(담당 팀의 관리자도 같다) | 자기가 속한 팀으로만 | — |

추가한 팀을 빼면 다음과 같다.

- 뺀 팀의 사람이 시작한 세션은 시작한 사람이 계속 본다. 그 에이전트를 더 쓸 수 없으면 도는 턴이 멈춘다.
- "담당 팀이 보기" 세션은 뺀 팀에 바로 보이지 않는다.
- 기다리는 요청은 취소하지 않는다. 답하는 순간에 다시 판정하므로 뺀 팀의 사람은 답하지 못한다.
- 연결, 키, 루틴은 에이전트의 것이라 남는다. 만든 사람은 자기 루틴을 멈추고 삭제할 수 있다.

## 정의와 할당

동작의 이름과 대상 종류는 contracts의 `authorization.ts`가 정한다. platform의 `action-rules.ts`는 동작마다 필요한 관계와 판정 방식을 정한다. `permission-policy.ts`의 `ASSIGNABLE_ACTIONS`에 명시한 동작만 할당할 수 있다. 이 목록을 넓힐 때는 서비스와 저장소가 같은 권한을 검사하는지 먼저 확인한다.

워크스페이스별 문서는 오너가 만든 역할(`CustomRole`)과 사용자와 팀에 대한 할당만 담는다. 기본 역할은 관계라서 이 문서에 없고, 문서로 주거나 바꾸거나 없앨 수 없다. 워크스페이스의 역할은 `owner`와 `member`다. 프라이머리 오너는 `workspaces.primary_owner_user_id`가 가리키는 오너다. 멤버 행의 `primary_owner: true`는 그 사람을 표시하고, 권한표의 같은 값은 프라이머리 오너만 할 수 있는 동작을 표시한다. 역할을 추가해도 소유권이나 이전 절차는 바뀌지 않는다. 공유 범위 밖 세션 본문을 감사 목적으로 읽으려면 프라이머리 오너가 사유, 분류와 근거를 제시해야 한다. 역할은 동작마다 허용이나 거부를 바로 담는다. 팀과 사용자에게 역할을 여러 개 주거나 개별 동작을 직접 지정할 수 있다. 팀에 준 역할은 판정하는 순간 그 팀에 든 사람에게 통한다. 역할끼리는 연결할 수 없다.

| 입력 | 결과 | 예 |
| --- | --- | --- |
| 해당 동작에 대한 할당이 없음 | 기존 판정을 유지 | 멤버는 감사 기록 목록을 볼 수 없다. |
| 팀이나 사용자에게 허용만 있음 | 위임 가능한 역할 조건을 충족 | 감사 기록 보기를 허용한 역할을 받은 팀의 사람이 목록을 본다. 감사 보기로 세션 본문을 읽을 권한은 생기지 않는다. |
| 팀에 허용, 개인에게 거부 | 거부 | 같은 팀에서 한 사람만 기록 목록을 볼 수 없다. |
| 역할에 거부, 개인에게 허용 | 거부 | 역할에서 막은 세션 입력은 개인 허용으로 다시 열리지 않는다. |
| 기존 강제 제한과 허용이 충돌 | 강제 제한 유지 | 개인 키의 범위, 다른 워크스페이스, 비공개 채널, 에이전트 이용 조건을 통과해야 한다. |
| 위임할 수 없는 동작이 하나라도 있음 | 문서 전체 거부 | 멤버 관리, API 연결 관리(`api_connection.manage`), 공유 범위 밖 세션 본문 감사 보기, 설치 설정, 에이전트 예산 변경은 부여할 수 없다. |

출처는 대상 종류와 ID, 역할 ID로 표시한다. 이름을 바꾸면 같은 ID의 표시만 바뀐다. 어느 경로에서든 거부가 하나 있으면 허용보다 우선한다. 상속받은 거부를 풀려면 그 출처를 수정하거나 할당을 해제한다.

유일한 예외는 프라이머리 오너다. 개인, 팀, 역할 가운데 어디에서 온 거부도 프라이머리 오너에게는 적용되지 않는다. `permission-policy.ts`의 `permissionSources`가 판정할 때의 `workspaces.primary_owner_user_id`를 보고 거부를 뺀다. 저장된 거부는 지우지 않으므로 다른 사람이 프라이머리 오너가 되면 다시 적용된다. 이 예외로 풀리는 것은 할당의 거부뿐이다. 긴급 정지, 비공개 세션과 에이전트, 비공개 채널, 감사 보기의 사유 입력은 프라이머리 오너에게도 같다.

### 앞선 판의 문서

`v0.7.0`까지는 문서에 권한 그룹(`groups`)이 있었고 역할과 할당이 그룹을 가리켰다. `former-permission-policy.ts`의 `readPolicyShape` 하나가 그 모양을 지금 모양으로 읽는다. 저장된 문서, 그 앞 버전, 올린 파일이 모두 이 함수를 지난다. 옮긴 앞뒤에 모든 사람의 판정이 같고, `former-permission-policy.test.ts`가 앞선 판의 판정을 그대로 옮긴 코드와 견준다.

| 앞선 판에 있던 것 | 읽은 뒤 |
| --- | --- |
| 역할이 담은 그룹 | 그 역할의 권한에 합친다. 같은 동작에 허용과 거부가 함께 있으면 거부다 |
| 팀이나 사람에게 바로 준 그룹 | 이름과 권한이 같은 역할이 되고, 그 팀과 사람이 받는다 |
| 아무 데도 쓰이지 않은 그룹 | 받은 쪽이 없는 역할로 남는다 |
| 이미 있는 역할과 이름이 같은 그룹 | 이름 뒤에 번호를 붙인다 |

저장할 때는 `storedPermissionPolicy`가 빈 `groups`를 넣는다. 앞선 판의 서버는 이 칸이 없는 문서를 거절하고, 그러면 아무도 판정하지 못하기 때문이다. API와 내보낸 파일에는 이 칸이 없다.

### 나중에 더할 때 고치는 곳

지금은 만들지 않는다. 셋 모두 이미 준 역할과 저장된 문서를 바꾸지 않고 더할 수 있다.

| 더하는 것 | 고치는 곳 | 이미 준 것은 |
| --- | --- | --- |
| 받는 쪽으로 "그룹"(팀과 사람을 담음) | ① 할당의 받는 쪽 종류에 `group`을 더한다. `permissionSources`와 저장소가 종류마다 받는 쪽을 적으므로 빠뜨린 곳은 타입 검사가 실패한다 ② 그 사람과 그 사람의 팀이 든 그룹을 읽어 `permissionSources`에 넘긴다 ③ 그룹을 만들고 사람과 팀을 담는 자리를 만든다 | 사람과 팀에 준 할당은 그대로다 |
| 담을 수 있는 권한을 늘림 | ① `ASSIGNABLE`에 동작을 더한다 ② 서비스와 저장소가 그 동작을 할당의 허용과 거부로도 판정하는지 시험한다. 규칙표와 역할의 모양은 그대로다 | 담지 않은 동작은 정하지 않은 것이라 판정이 그대로다 |
| 특정 팀이나 에이전트에만 통하는 역할 | ① 할당에 "어디에"(에이전트나 팀 하나)를 더한다. 없으면 지금처럼 워크스페이스 전체다 ② `permissionSources`가 묻는 대상을 함께 받아 맞는 할당만 고른다 ③ 받는 쪽마다 하나이던 할당이 "받는 쪽과 어디에"마다 하나가 된다 | "어디에"가 없는 할당은 지금처럼 전체에 통한다 |

이렇게 더하려면 다음 셋을 지킨다.

1. 그 사람이 해당하는 받는 쪽을 읽는 곳(`permission-store.ts`)과 할당을 모으는 곳(`permissionSources`)은 하나씩이다. `tests/architecture.roles.test.ts`가 확인한다.
2. 역할에는 권한만 담는다. 누가 받는지와 어디에 통하는지는 할당에 적는다.
3. 모르는 칸이나 모르는 받는 쪽이 든 문서는 통째로 거절한다. "어디에"를 모르는 서버가 그 칸을 버리고 읽으면 권한이 워크스페이스 전체로 넓어진다. 그래서 읽는 코드를 먼저 릴리스하고 쓰는 것은 다음 릴리스에서 켠다.

### 편집할 수 있는 동작

| 동작 | 할당으로 바뀌는 범위 | 그대로 적용하는 조건 |
| --- | --- | --- |
| `audit_log.read` | 워크스페이스 감사 기록 목록과 내보내기를 멤버에게 맡기거나 기존 열람 권한을 제한한다. | 개별 세션의 본문을 감사 목적으로 열 때는 `session.audit_read`를 따로 검사한다. |
| `agent.create` | 에이전트를 만들 수 있는 멤버를 제한한다. | 에이전트 관리 권한과 팀 소속은 별도로 확인한다. |
| `session.submit` | 새 세션 시작, 대화에서 작업 시작, 기존 세션에 입력 보내기를 제한한다. | 공유 범위, 호출 주체의 `sessions:write`, 에이전트 이용 조건과 한도가 적용된다. |
| `session.control` | 세션 일시 정지, 재개, 종료 등 제어 동작을 제한한다. | `sessions:control`, 대상별 접근 조건과 공유 범위 밖 조작에 필요한 사유를 확인한다. |

대화에서 작업을 시작하는 `task.spawn`도 세션에 입력을 보내므로 `session.submit`을 확인한다. 대화에 접근할 수 있어야 하는 조건도 그대로 적용된다. 세션 이름을 바꾸는 `session.rename`은 같은 키 범위인 `sessions:write`를 요구하지만 입력을 보내는 동작은 아니다.

## 다른 에이전트에게 맡긴 일

에이전트가 맡긴 일은 새 권한을 만들지 않는다. 맡은 세션의 요청자는 처음 시킨 사람이고(`sessions.created_by_user_id`), 맡긴 에이전트는 따로 남는다(`sessions.handed_by_agent_id`, `requester_auth.via`). 그래서 아래 판정은 모두 처음 시킨 사람을 본다.

| 때 | 묻는 것 | 자리 |
| --- | --- | --- |
| 맡길 수 있는 세션인가 | 맡은 세션도, 스레드에 붙은 개인 세션도 아닌가. 아니면 맡기는 도구가 나오지 않는다. | `handoff-part.ts`의 `mayHandWorkOn` |
| 맡길 수 있는 턴인가 | 사람이 직접 시켰거나 그런 일의 답이 돌아와 깨어난 턴인가, 계정이 연결됐는가, 자리가 우리 조직만의 것인가, 읽은 것을 그 자리에서 말해도 되는가 | `handoff-rules.ts`의 `handOffRefusal` |
| 누구에게 맡기나 | 처음 시킨 사람이 지금 쓸 수 있는 에이전트인가. 고를 목록도 같은 답이다. | `giving-tools.ts`가 부르는 `listUsableAgents` |
| 맡은 세션을 연다, 되물은 것에 답한다 | 처음 시킨 사람이 그 에이전트에게 일을 시킬 수 있는가. 맡긴 뒤에 권한을 잃었으면 `handoff-pass.ts`가 끝낸다. | 정책의 `session.submit` |
| 맡은 세션의 턴마다 | 다른 세션과 같은 재확인 | 세션의 접수와 claim |
| 돌아온 답으로 맡긴 쪽을 깨운다 | 처음 시킨 사람이 아직 그 자리에서 맡긴 에이전트를 쓸 수 있는가 | `handoff-pass.ts`, 대화는 `handoff-wakes.ts` |

지키는 것은 다음과 같다.

- 맡은 세션은 다시 맡기지 못한다. 그래서 물려받는 권한과 보이는 범위는 한 단계뿐이다.
- 넘어가는 것은 맡긴 에이전트가 쓴 글뿐이다. 연결, 비밀 값, 파일, 기억은 맡은 에이전트의 것도 맡긴 에이전트의 것도 섞이지 않는다. 맡은 쪽은 기억을 받지 않는다.
- 에이전트가 쓴 글은 승인이나 답변이 되지 않는다. 승인은 [승인 요청은 누가 보고 답하나](view-permissions.md)의 표를 따른다.
- 확인할 수 없으면 거절하거나 기다린다. 다른 조직과 함께 쓰는 채널인지 모르면 맡기지 않는다.
- 비용은 일한 에이전트의 예산이 판정한다. 맡긴 에이전트의 예산은 보지 않는다.

맡은 세션을 누가 보는지는 [대화와 세션을 누가 보나](view-permissions.md)에 있다.

### 다른 조직과 함께 쓰는 채널

채널 때문에 막히는지는 `shared-channel-use.ts`의 `sharedChannelRefusal` 하나가 정한다. 할 일의 종류, 채널의 공유 여부, 워크스페이스 설정과 채널 설정을 받는다. 공유 여부를 모르면 함께 쓰는 채널로 본다. 사람과 에이전트의 권한은 이와 따로 판정하므로 둘 다 통과해야 한다. 스위치와 처음 값은 사용자 문서의 [외부 공유 채널](../../apps/docs/content/docs/integrations/slack.mdx#shared-channels)에 있다.

- 세션이 연결한 도구를 쓰는 길(MCP 서버, API 연결의 키, GitHub 도구, push, clone과 fetch, pull request 기다리기)은 모두 `SessionToolsGate`에 묻는다. 맡은 세션은 맡긴 세션의 채널로 판정한다.
- 채널에 다른 조직이 새로 들어온 때는 `surface_bindings.shared_since`다. 그 전에 시작한 스레드는 `linkDetached`로 채널에서 떨어지고 웹에서 이어 간다. 도구는 떨어진 뒤에도 그 채널로 판정한다.
- 저장된 공유 여부를 직접 읽는 곳은 `tests/shared-channel-decisions.test.ts`에 까닭과 함께 적는다.

### Slack 줄에 내용을 넣는 때

맡긴 스레드의 줄은 채널 사람 모두에게 똑같이 보인다. 그래서 제목, 글, 세션 링크는 그 채널을 읽는 사람이 모두 맡은 세션을 볼 수 있을 때만 넣는다. 판정은 `packages/db/src/surface/handoff-lines.ts`의 `seenByAll`이 메시지를 보내는 순간에 하고, 새 규칙을 만들지 않고 콘솔이 쓰는 `sessionVisibleTo`를 사람마다 묻는다.

| 자리 | 모두가 볼 수 있다고 보는 때 |
| --- | --- |
| DM | 그 DM의 사람이 볼 수 있다 |
| 채널 | 우리 조직의 정식 멤버만 읽는 것이 지금 확인됐고, 아래 둘 가운데 하나다 |
| ┗ 이름 없는 멤버 | 아무 관계 없는 멤버도 볼 수 있다. 모두에게 열린 에이전트들의 세션이 여기에 든다. 계정을 연결하지 않은 사람도 이 멤버와 같게 본다 |
| ┗ 한 사람씩 | 채널에 있는 사람이 모두 계정을 연결했고, 저마다 볼 수 있다 |

- 다른 채널의 글을 읽고 맡긴 일은 넣지 않는다. 확인하지 못하면 넣지 않는다.
- 넣지 않은 줄은 누가 몇 번 썼는지와 어떻게 끝났는지(까닭은 정해진 문장)만 말한다. [주고받은 내용 보기]는 누른 사람의 권한으로 읽어 그 사람에게만 창을 연다(`slack-handoff-view.ts`).
- 이미 올린 내용은 다시 판정해서 뺀다. 채널에 사람이 들고 날 때, 멤버가 게스트로 바뀔 때, 세션의 공유 범위가 바뀔 때, 세션이 삭제될 때, 바탕이 된 글이 지워질 때는 바로 하고, 그 밖의 변화는 줄의 나이에 따라 5분에서 하루마다 한다. 볼 수 있는 사람이 다시 늘어난 것만으로는 줄을 고치지 않는다.
- 줄의 글은 outbox와 `handoff_lines`에 남기지 않는다. 보낼 때 읽고, 비밀 값 가리기를 한 번 더 거친다.

## 담당 팀을 바꾸면

사용자 문서의 [담당 팀을 바꾸면](../../apps/docs/content/docs/agents/managers.mdx)과 같은 표다. `tests/docs-permission-tables.test.ts`가 두 표가 같은지 본다.

| 무엇 | 바꾸면 | 옛 팀 | 새 팀 |
| --- | --- | --- | --- |
| 설정, 지침, 스킬, 변경 이력 | 넘어간다 | 볼 수 없다 | 보고 고친다 |
| 이 에이전트에만 붙인 비밀 값과 그 주소, 허용 주소, 저장소, MCP 연결 | 끊는다. 고른 것만 넘긴다 | 볼 수 없다 | 끊긴 것의 이름과 붙는 주소를 보고 다시 연결한다 |
| 워크스페이스가 모든 에이전트에 연 연결과 모델 | 그대로다 | 그대로다 | 그대로다 |
| 추가한 팀과 개별 지정한 에이전트 관리자(만든 사람도) | 뺀다. 고른 것만 남긴다 | 남긴 사람만 관리한다 | 팀 관리자가 관리한다 |
| API 키 | 폐기한다. 고른 것만 남긴다 | 볼 수 없다 | 남은 키를 보고 폐기한다 |
| 루틴 | 넘어가되 멈춘다 | 만든 사람은 자기 것을 멈추고 삭제할 수 있다. 켤 수는 없다 | 내용과 보내는 곳을 보고 다시 켠다 |
| 기다리는 승인, 질문, 주소 허용 요청 | 취소하고 요청한 사람에게 알린다 | 알림을 받는다 | 볼 수 없다 |
| 에이전트의 기억 | 모두의 기억은 넘어가고, 옛 팀의 기억은 잠긴다. 사람과 채널의 기억은 그대로다 | 모두의 기억은 답으로 듣는다. 파일은 볼 수 없다 | 모두의 기억을 보고 고친다. 팀의 기억은 새로 쌓는다 |
| "담당 팀이 보기"였던 지난 세션 | 그때의 팀 것으로 남는다 | 전처럼 본다 | 볼 수 없다 |
| "나만 보기" 세션, 사람이나 팀을 골라 공유한 세션 | 그대로다 | 고른 대로 본다 | 고른 대로 본다 |
| 1:1 대화 | 그대로다 | 본인만 본다 | 볼 수 없다 |
| 팀 대화 | 팀마다 따로 있다. 새 팀은 빈 방에서 시작하고, 전에도 담당 팀이었으면 그때의 대화가 다시 열린다 | 볼 수 없다. 다시 맡으면 그 대화가 다시 열린다 | 자기 팀의 대화만 본다 |
| 채널의 대화와 Slack 채널 연결 | 그대로다 | 채널 규칙대로 본다 | 채널 규칙대로 본다. 볼 수 없는 채널의 이름은 나오지 않는다 |
| 도는 세션 | 계속된다. 끊긴 연결을 쓰려는 일만 실패한다 | 시작한 사람이 계속 본다 | 세션의 공유 범위를 따른다 |
| 에이전트 멤버 | 그대로다 | 목록에 있거나 모두에게 열려 있으면 계속 말을 건다 | 늘 쓴다 |
| 월 예산과 이번 달에 쓴 돈 | 이어진다. 처음부터 다시 세지 않는다 | 볼 수 없다 | 본다. 고치는 것은 워크스페이스 오너만 한다 |
| 지난 사용량과 비용 | 쓴 그때의 팀으로 센다 | 자기 팀 때의 것을 본다 | 바뀐 뒤의 것부터 본다 |
| 루틴의 이번 달 실행 수, 제안 수, 시작 수, 비용 | 지금 담당 팀이 맡은 때부터 센다 | 볼 수 없다 | 센 때와 함께 본다 |
| 막힌 기록과 접속 기록 | 그대로다. 막아 둔 주소도 계속 막는다 | 볼 수 없다 | 바뀐 뒤의 것부터 본다 |
| 감사 기록 | 그대로다 | 워크스페이스 오너만 본다 | 워크스페이스 오너만 본다 |

1. **팀은 ID로 가린다.** 어느 팀이 언제 맡았는지는 `agent_team_periods`에 있고, `agents.managing_team_id`가 바뀌면 trigger가 적는다. 팀 이름을 바꿔도 달라지지 않고, 삭제한 팀과 이름이 같은 새 팀에는 아무것도 열리지 않는다.
2. **돌아와도 되살아나지 않는다.** 원래 팀이 다시 맡아도 그 사이 다른 팀의 세션은 열리지 않고, 끊은 연결과 폐기한 키도 돌아오지 않는다.
3. **삭제한 팀의 세션은 아무에게도 넘어가지 않는다.** 시작한 사람과 이름을 골라 공유한 사람만 본다. 워크스페이스 오너에게도 나오지 않는다.
4. **도는 세션은 멈추지 않는다.** 연결과 주소는 쓰는 순간마다 다시 확인하므로, 끊긴 것을 쓰려는 호출만 까닭과 함께 실패한다. 폐기한 키로 시작한 턴과 더 쓸 수 없게 된 사람이 시작한 턴은 실행 중인 턴의 판정(`submitterStands`)대로 멈춘다.
5. **바꾸기와 끊기는 한 transaction이다.** `managing-team-change.ts`의 `createPostgresManagingTeamStoreWith`가 연결, 키, 관리자, 루틴, 요청(승인, 질문, 주소 허용)을 함께 잠그고 끊는다. 창을 연 뒤 더해진 것도 끊고, `keep`에 적지 않은 것은 모두 끊는다. 같은 순간의 다른 쓰기(키 발급, 비밀 값 등록, 루틴 만들기와 켜기, 답, 세션 공유)는 에이전트나 세션의 잠금에서 차례를 기다린다. 먼저면 끊기고, 나중이면 바뀐 팀으로 다시 판정한다(`managing-team-overlap.integration.test.ts`).
6. **비밀 값과 그 주소는 한 쌍이다.** 함께 넘어가거나 함께 끊긴다.
7. **기간이 끝난 세션은 그 팀에 지금 있는 사람과 워크스페이스 오너가 본다.** 개별 지정한 에이전트 관리자는 지금 기간만 본다. 판정은 `session-team.ts` 하나이고, 세션의 공유(`openedToTeamAt`), 세션 하나의 비용(`sessionMadeAt`), 사용량(`agentSpans`)이 같은 기간을 읽는다. 세션을 다시 "담당 팀이 보기"로 공유하면 그 순간의 팀에 묶인다.
8. **팀의 합계는 쓴 때로 나눈다.** 기간이 바뀐 뒤에도 이어진 세션의 비용, 토큰, 실행 시간은 쓴 때의 팀에 센다(`session-parts.ts`, `usage-parts.ts`). 뒤 기간에 쓴 것을 기록에서 더하고, 나머지를 세션을 만든 때의 팀에 두므로 두 팀의 합은 늘 전체와 같다. 세션 수와 성과는 만든 때의 팀에 센다. 세션 하나의 비용은 나누지 않고 전체를 보이며, 월 예산도 나누지 않는다.
   - 시각이 남지 않은 것은 만든 때의 팀에 센다: 호출마다의 기록이 생기기 전의 비용(`session_pre_metering_cost`)과 비용을 어림한 판정 호출의 수.
   - 새 팀에는 금액과 수만 나온다. 볼 수 없는 세션의 제목과 ID는 어느 사용량 응답에도 없다.
9. **에이전트의 지금 상태에 붙는 기록은 지금 기간의 것만 보인다.** 루틴의 이번 달 숫자(`team_since`부터), 막힌 기록, 접속 기록, 주소 허용 요청이다. 오너는 기록과 요청을 모두 본다. 팀이 돌아와도 그 사이의 것과 그 앞의 것은 나오지 않는다.
10. **전에 만든 API 키는 "보기"로 확인되지 않는다.** 모두 폐기하거나 `keep: true`로 계속 쓴다고 해야 확인할 것에서 빠지고, 누가 했는지는 `keep_agent_api_keys` receipt에 남는다.

## 기록 하나를 번호로 읽기

`GET /v1/receipts/{id}`는 기록이 담은 내용을 그 일이나 설정을 화면에서 볼 수 있는 사람에게만 준다. 읽을 때마다 지금의 권한으로 판정하고, 저장된 기록은 고치지 않는다.

- 종류마다의 판정은 `packages/platform/src/sessions/receipt-readers.ts`의 `RECEIPT_READERS` 한 곳에 있다. 종류를 더하고 여기에 넣지 않으면 타입 검사가 실패한다. 표에 없는 대상과 모르는 모양의 내용은 아무도 읽지 못한다.
- 읽지 못하는 기록은 없는 번호와 똑같이 404로 답한다. 숨기거나 삭제한 세션의 기록도 같다.
- 그 일을 한 사람이나 키는 내용을 볼 권한이 없어져도 결과는 읽는다. 결과는 상태, 시각, 대상의 번호, 오류의 `code`다. `result`는 null이고 `error.message`는 정해진 문장이다.
- `set_workspace_mcp_tools`는 두 곳에서 쓴다. 워크스페이스의 도구 규칙을 바꾼 것(`after`가 있다)은 오너가, 한 사람이 자기 연결의 도구를 켠 것(`subject`가 그 사람이다)은 본인만 읽는다. 어느 쪽인지 알 수 없으면 아무도 읽지 못한다.
- `revoke_mcp_token`은 `subject`로 나눈다. 한 사람의 연결이면 그 사람만, 에이전트나 워크스페이스의 연결이면 오너가 읽는다. `subject`가 없거나 모르는 값이면 아무도 읽지 못한다. 비활성화한 멤버의 토큰을 끊었다고 오너가 누른 기록(`confirm_mcp_token_revoked`)은 그 멤버와 오너가 읽는다.
- Slack이나 GitHub 계정을 연결하고 끊은 기록(`link_account`, `unlink_account`)은 그 계정의 주인만 읽는다. 누른 사람이 아니라 대상의 `user_id`로 정하고, 그것이 없으면 아무도 읽지 못한다.
- 읽는 사람에게도 볼 수 없는 것의 번호는 나오지 않는다. 비공개 채널은 그 채널에 있는 사람에게만(오너와 에이전트 관리자도 같다), 세션과 대화는 그것을 보는 사람에게만 나온다(`receipt-places.ts`). 쓸 수 없는 에이전트의 id도 나오지 않는다(`receipt-agent-refs.ts`).
- 사람의 메일 주소는 기록에 넣지 않는다. 쓸 때, 읽을 때, 내보낼 때가 모두 같다(`receipt-addresses.ts`).
- 감사 기록 목록의 권한(`audit_log.read`)은 목록에 있는 것까지만 보여 준다. 그 번호로 내용을 읽는 권한은 아래 표가 따로 정한다.
- 사람이 자기 계정이나 MCP 서버를 연결하고 끊은 줄은 목록과 내려받기에 누가, 언제, 무엇을 했는지만 나온다. 바깥 계정의 번호와 로그인 이름, 서버 이름은 나오지 않는다. 폐기한 토큰의 서버 이름은 에이전트나 워크스페이스의 연결일 때만 나오고, 누구의 연결인지 모르면 나오지 않는다(`audit-events.ts`의 `tokenRevocation`).
- GitHub에서 에이전트를 부른 기록(`github_mention`)은 부름이 세션으로 갔으면 그 세션을, 에이전트만 정해졌으면 그 에이전트의 설정을 볼 수 있는 사람이 읽고, 둘 다 정해지지 않았으면 워크스페이스를 관리하는 사람이 읽는다. 부른 사람의 GitHub 로그인 이름과 번호는 저장만 하고, 읽은 답, 감사 기록의 목록, 내보내기 어디에도 나오지 않는다(`receipt-addresses.ts`).

"조건부"는 그 세션이나 대화를 볼 수 있을 때, "결과만"은 위의 결과만 읽는다는 뜻이다. "다른 멤버"는 그 일을 하지 않았고 에이전트와 관계가 없는 멤버다. `tests/receipt-readers.test.ts`가 이 표를 실제 판정과 견준다. 규칙이 바뀌면 `bun scripts/receipt-readers.ts`로 표의 줄을 다시 출력해 옮긴다.

| 기록의 종류 | 무엇에 관한 기록 | 프라이머리 오너 | 워크스페이스 오너 | 에이전트 관리자 | 팀 멤버 | 다른 멤버 | 그 일을 한 다른 멤버 | 개인 키 | 에이전트 키 |
| --- | --- | --- | --- | --- | --- | --- | --- | --- | --- |
| `answer`, `interrupt`, `pause`, `close`, `terminate`, `resume`, `recovery_decision`, `revoke_execution`, `share_session`, `rejudge_session`, `review_achievement`, `push`, `open_pull_request`, `update_pull_request`, `comment_pull_request`, `answer_comment`, `close_pull_request`, `attach_repository`, `call_mcp`, `fetch_package`, `fetch_github_package`, `refuse_egress`, `interject_look_around`, `stop_archived_code_channel`, `archive_deleted_code_channel`, `delete_inactive_session`, `restore_inactive_session`, `purge_inactive_session`, `defer_inactive_session`, `hide_conversation`, `restore_conversation`, `schedule_conversation_deletion`, `cancel_conversation_deletion`, `delete_conversation`, `rearm_wait` | 세션 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 |
| `create_session`, `append_message` | 세션 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 |
| ┗ 위와 같음 | 에이전트 | 예 | 예 | 예 | 예 | — | 예 | — | — |
| ┗ 위와 같음 | 워크스페이스 | — | — | — | — | — | 예 | — | — |
| `merge_pull_request`, `review_pull_request`, `dispatch_workflow`, `rerun_workflow`, `mint_github_token` | 세션 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `github_mention` | 세션 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 |
| ┗ 위와 같음 | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `arm_wait`, `hand_off_work` | 세션 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 |
| ┗ 위와 같음 | 대화 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | 조건부 | — | — |
| `create_agent`, `update_agent`, `save_agent_settings`, `create_agent_release`, `activate_agent`, `delete_agent`, `set_agent_managing_team`, `keep_agent_api_keys`, `set_agent_budget_limit`, `set_agent_usage`, `set_agent_caller_limits`, `add_agent_manager`, `remove_agent_manager`, `add_additional_team`, `remove_additional_team`, `assign_agent_manager`, `link_agent_identity`, `revoke_agent_identity`, `start_slack_app_approval`, `approve_slack_app`, `set_agent_github`, `set_agent_mcp`, `set_agent_workspace_mcp`, `set_agent_workspace_mcp_tools`, `set_agent_builtin_tools`, `set_agent_web_search`, `set_agent_public_web_read`, `set_agent_routine_digest`, `set_agent_channel_search`, `set_agent_memory_access`, `set_agent_dm_enabled`, `set_slack_allowed_bots`, `set_conversation_rollout`, `set_agent_proactive`, `emergency_stop_agent`, `reenable_agent`, `revert_memory_file`, `purge_memory_file`, `release_memory_file`, `move_memory_file`, `move_memory_file_back`, `edit_memory_file`, `delete_memory_file_lines`, `erase_memory_revision`, `delete_memory_again`, `cancel_follow_up`, `cancel_wait` | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| `add_auto_mode_allow_rule`, `edit_auto_mode_allow_rule`, `delete_auto_mode_allow_rule` | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `set_surface_binding`, `request_surface_binding`, `resolve_surface_binding`, `emergency_stop_surface_binding` | 채널 연결 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| `delete_slack_app`, `recheck_slack_app_delete`, `recreate_slack_app` | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `set_routine_channels` | 루틴 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| `create_routine`, `pause_routine`, `resume_routine`, `save_routine_instructions`, `edit_routine`, `run_routine`, `delete_routine` | 루틴 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 개인 루틴 | — | — | — | — | — | 예 | — | — |
| `create_api_key`, `revoke_api_key` | 에이전트의 키 | 예 | 예 | 예 | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 다른 사람의 개인 키 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 자기 개인 키 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `set_slack_secret`, `delete_slack_secret`, `install_slack_system_app`, `disconnect_slack_system_app`, `set_github_app`, `delete_github_app`, `set_github_ceiling`, `set_github_setup_skipped`, `set_github_packages_token`, `delete_github_packages_token`, `set_github_packages_allowlist`, `add_repository`, `import_repository`, `resolve_repository`, `remove_repository`, `set_repository_branch`, `set_repository_github_app`, `register_skill_repository`, `remove_skill_repository`, `update_skill_repository_ref`, `update_skill_repository_access`, `set_skill_repository_switch`, `create_workspace_mcp_server`, `delete_workspace_mcp_server`, `set_workspace_mcp_default_install`, `set_workspace_mcp_accepted_auth_kinds`, `set_workspace_mcp_connection_layers`, `decide_egress_request`, `allow_package`, `end_package_allowance`, `resolve_package_alert`, `set_achievement_judge`, `set_web_fetch_preflight`, `set_web_search`, `set_public_web_read`, `set_new_agent_packages`, `set_channel_reading`, `set_shared_channels` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `register_extension`, `approve_extension`, `archive_extension`, `revert_extension`, `set_skill_default_install` | 스킬 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 스킬 묶음 | 예 | 예 | — | — | — | 결과만 | — | — |
| `attach_extension`, `detach_extension` | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 스킬 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 스킬 묶음 | 예 | 예 | — | — | — | 결과만 | — | — |
| `set_workspace_mcp_credential`, `disconnect_workspace_mcp_server`, `read_workspace_mcp_tools` | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 에이전트의 것 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| ┗ 위와 같음 | 워크스페이스, 다른 사람의 것 | — | — | — | — | — | 결과만 | — | — |
| `connect_workspace_mcp_server`, `set_mcp_default_folder` | 에이전트 | 예 | 예 | 예 | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 에이전트의 것 | 예 | 예 | 예 | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| ┗ 위와 같음 | 워크스페이스, 다른 사람의 것 | — | — | — | — | — | 결과만 | — | — |
| `set_workspace_mcp_tools` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 에이전트의 것 | — | — | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| ┗ 위와 같음 | 워크스페이스, 다른 사람의 것 | — | — | — | — | — | 결과만 | — | — |
| `revoke_mcp_token` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| ┗ 위와 같음 | 워크스페이스, 다른 사람의 것 | — | — | — | — | — | 결과만 | — | — |
| `confirm_mcp_token_revoked` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 자기 것 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `create_api_connection`, `update_api_connection`, `set_api_connection_key`, `delete_api_connection` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 에이전트의 것 | 예 | 예 | 예 | — | — | 결과만 | — | — |
| `allow_egress_destination`, `remove_egress_destination` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스, 에이전트의 것 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| `request_egress_destination` | 워크스페이스 | 예 | 예 | — | — | — | 예 | — | — |
| `set_settings_credential` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `create_login_provider`, `update_login_provider`, `refresh_login_provider_discovery`, `set_login_provider_secret`, `test_login_provider`, `enable_login_provider`, `disable_login_provider`, `delete_login_provider`, `connect_login_directory`, `confirm_login_directory`, `disconnect_login_directory`, `set_password_login`, `set_credential_lifetimes`, `apply_credential_lifetimes`, `revoke_conversation_runtime_token`, `delete_conversation_runtime_token`, `enroll_conversation_runtime_token`, `expire_conversation_runtime_token`, `create_egress_ca`, `rotate_egress_ca`, `import_connection`, `create_connection`, `set_connection_models`, `set_connection_model_billing`, `disable_connection`, `enable_connection`, `retry_connection`, `update_installation_config`, `connect_monitoring`, `disconnect_monitoring`, `update_slack_settings`, `update_github_webhook_settings` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `create_achievement_category`, `update_achievement_category`, `archive_achievement_category`, `create_achievement_type`, `update_achievement_type`, `archive_achievement_type`, `create_achievement_rule`, `update_achievement_rule`, `disable_achievement_rule`, `enable_achievement_rule`, `rename_workspace`, `set_memory_ceiling` | 워크스페이스 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `create_team`, `rename_team`, `delete_team` | 팀 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `add_team_member`, `remove_team_member`, `set_team_member_role` | 다른 사람 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `set_team_managing_channel` | 팀 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| `bootstrap_owner`, `recover_owner`, `set_primary_owner`, `transfer_primary_owner`, `set_workspace_permissions` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `disable_member`, `enable_member`, `disable_user`, `enable_user`, `block_member`, `unblock_member`, `finish_disable_member`, `note_slack_deactivation` | 다른 사람 | 예 | 예 | — | — | — | 결과만 | — | — |
| `unlink_company_account`, `change_member_role`, `issue_password_reset`, `reset_password`, `lock_login` | 다른 사람 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 자기 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `link_account`, `unlink_account` | 다른 사람 | — | — | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 자기 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `link_login_method`, `unlink_login_method`, `rename_self` | 워크스페이스 | 예 | 예 | — | — | — | 예 | — | — |
| `invite_member`, `revoke_invite` | 초대 | 예 | 예 | — | — | — | 결과만 | — | — |
| `accept_invite` | 초대 | 예 | 예 | — | — | — | 예 | — | — |
| `resolve_unknown_budget`, `adjust_unknown_budget` | 에이전트 | 예 | 예 | 예 | 예 | — | 결과만 | — | — |
| ┗ 위와 같음 | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 다른 사람 | 예 | 예 | — | — | — | 결과만 | — | — |
| ┗ 위와 같음 | 자기 | 예 | 예 | 예 | 예 | 예 | 예 | — | — |
| `emergency_stop_workspace`, `reenable_workspace` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `release_conversation_deletions` | 워크스페이스 | 예 | 예 | — | — | — | 결과만 | — | — |
| `set_audit_retention` | 워크스페이스 | 예 | — | — | — | — | 결과만 | — | — |
| `set_audit_slack_text` | 워크스페이스 | 예 | — | — | — | — | 결과만 | — | — |
| `set_output_retention` | 워크스페이스 | 예 | — | — | — | — | 결과만 | — | — |
| `delete_departed_memory` | 다른 사람 | 예 | — | — | — | — | 결과만 | — | — |
| `bootstrap_admin`, `recover_admin`, `set_emergency_admin`, `takeover`, `request_push`, `resolve_push`, `decide_push`, `reopen_pull_request`, `revoke_egress_token`, `resolve_session_env`, `reject_session_env`, `resolve_session_engine_settings`, `refuse_hide_request`, `delete_conversation_records`, `set_agent_access_settings`, `set_agent_engine_settings`, `set_agent_pull_request_settings`, `add_agent_admin`, `remove_agent_admin`, `assign_ownerless_agent_admin`, `bind_credential`, `unbind_credential`, `approve_slack_notice`, `revoke_slack_notice`, `set_team_budget_limit`, `set_github_pull_request_settings`, `set_connection_auto_mode`, `import_mcp_server`, `create_mcp_server`, `disable_mcp_server`, `set_mcp_server_workspaces`, `set_personal_mcp_review_all`, `set_agent_api_connection`, `acknowledge_skill_repository_notice`, `update_extension_sync`, `set_workspace_engine_settings`, `set_env_variable`, `delete_env_variable`, `set_env_variable_grants` | 어느 것이든 | — | — | — | — | — | 결과만 | — | — |

마지막 줄은 이제 쓰지 않는 종류다. 전에 저장된 기록이 있어도 내용은 아무에게도 나오지 않는다.

## 자리마다의 답을 정하는 코드

자리마다 쓰는 연결과 기억, 답을 보는 사람은 공개 문서의 [자리마다 쓰는 연결과 기억](../../apps/docs/content/docs/agents/access-by-place.mdx)에 있다. 그 쪽의 표와 그림은 `apps/docs/src/lib/access-by-place.ts`를 읽고, `tests/docs-access-by-place.test.ts`가 같은 데이터를 코드의 답과 견준다. 규칙을 바꾸면 이 데이터를 손으로 고친다. 규칙에서 뽑아내지 않는다.

| 무엇 | 정하는 코드 |
| --- | --- |
| MCP 연결의 차례와 자리·시킨 길마다 빼는 연결 | `access-control/use/mcp-connection-rules.ts`의 표. 누가 보는지는 `session-mcp-audience.ts`가 읽는다 |
| MCP 연결 하나를 고르고 열고 기록하는 일 | `access-control/use/mcp-connection.ts`. 로그인 값을 받는 곳은 여기뿐이다 |
| API 연결의 key와 세션에 빌려주는 GitHub App의 읽기 token | `access-control/use/api-connection.ts`. 여는 함수를 받는 곳은 여기뿐이다 |
| 저장소에 쓸 GitHub App 연결 | `access-control/use/github-connection.ts`. token은 고른 답의 `open`과 `openSession`으로만 연다. 연결 후보는 `github-connection-resolver.ts`가 읽고, 해도 되는 일인지는 `github-gate.ts`가 본다 |
| 채널에서 본인에게 묻기 | `access-control/use/own-account-ask.ts` |
| 연결을 쓰지 않는 자리와 부탁한 사람 | `session-tools-gate.ts`, `access-control/attempt-requesters.ts` |
| 도구의 허용과 차단 | `mcp-tool-decision.ts` |
| 읽고 적는 기억 | `access-control/use/memory-rules.ts`, 자리는 `memory-audience.ts`([기억의 폴더](#기억의-폴더)) |
| Slack에 글을 올릴 곳과 올려도 되는지 | `access-control/use/delivery-rules.ts`. 사실은 `slack-outbox.ts`가 보내기 바로 전에 읽는다 |
| Werft에서 보는 사람 | `session-shares.ts`([대화와 세션을 누가 보나](view-permissions.md)) |
| 내 계정으로 얻은 답 올리기 | `thread-posts.ts` |
| 내 계정을 쓴 뒤 맡기기 | `handoff-confirmation.ts`, `handoff-confirmations.ts` |
| 주소와 공개 웹 읽기 | `egress-forward.ts` |

## 기억의 폴더

에이전트의 기억은 누가 읽을 수 있는지에 따라 폴더로 나뉜다. 턴이 읽고 적는 폴더는 물은 사람이 아니라 답을 볼 수 있는 사람으로 정한다. 정하는 표는 `access-control/use/memory-rules.ts`의 `MEMORY_FOLDER_TABLE` 하나이고, 줄은 읽는 사람의 종류(`MemoryAudience`)다.

1. **자리는 공유 값이 아니라 지금 실제로 보는 사람으로 정한다.** 세션은 `memory-audience.ts`의 `sessionAudiences`가, 대화는 `conversationAudiences`가 답한다. Slack 채널은 `session-slack-place.ts`의 `audiences`가 답한다. 답하는 자리가 여럿이면 읽는 폴더는 모두가 읽을 수 있는 것만이고, 적는 폴더는 모두 같은 자리일 때만 있다.
   - 코드 채널로 옮긴 세션은 떠나온 채널과 코드 채널이 모두 답하는 자리다.
   - 스레드에 붙은 개인 세션은 본인과 그 스레드의 채널이 모두 답하는 자리다. 본인의 폴더와 담당 팀의 폴더를 읽지 않고, 적는 폴더도 없다.
   - 다른 에이전트가 맡긴 일을 하는 세션은 폴더를 받지 않는다.
   - 다시 보기로 한 때 깨어난 대화는 그 대화의 채널로 정하고, 적지 않는다.
2. **답하는 자리를 더하면 표에도 더한다.** 공유 범위, 대화의 종류, 채널의 종류, Slack에 나가는 글의 종류가 `memory-places.test.ts`의 표에 없으면 시험이 실패한다.
3. **적는 폴더는 하나다.** 턴을 내줄 때 정하고 거둘 때 다시 정한다. 그 사이 볼 사람이 바뀌었으면 받지 않는다.
4. **받은 폴더를 적어 둔다.** 턴과 attempt의 `memory_folder_ids`에 남는다. 다음 턴이 읽을 폴더가 다르면 worker를 바꾸고, 앞에서 받은 것을 모두 볼 수 있는 자리에서만 적는다. 보기만 되는 사람도 이 기록으로 정한다([보기만 하는 사람](view-permissions.md#보기만-하는-사람)).
5. **폴더가 생기기 전의 파일은 배운 곳이 하나로 확인될 때만 폴더에 넣는다.** `conversations/sort-memory.ts`가 API가 시작할 때마다 본다. 본문과 판은 바꾸지 않고 `folder_id`와 그때의 마지막 판(`sorted_revision`)만 적는다. 폴더를 모르는 앞 판이 그 뒤에 판을 더하면 다시 어느 폴더에도 없는 파일이 된다.
   - 남은 파일은 오너와 에이전트 관리자가 콘솔에서 옮기거나 삭제한다(`unplaced-files.ts`). 파일이 있다는 것은 기록된 출처를 지금 모두 볼 수 있는 사람에게만 알리고, 확인하지 못한 출처가 있으면 알리지 않는다(`memory-source-readers.ts`의 `oldMemoryToldTo`). 따로 둔 기록도 이 규칙을 따른다.
   - 받지 않은 기록의 줄은 폴더가 있으면 그 폴더를 볼 수 있는 사람에게, 없으면 줄을 남긴 세션과 턴의 출처를 지금 볼 수 있는 사람에게만 보인다(`memoryRefusalToldTo`). 통째로 거절된 턴의 줄은 세션만 본다. 파일이 옮겨졌는지, 삭제됐는지는 보지 않는다. 볼 수 없는 줄이 있다는 것도 알리지 않는다.
   - 파일이나 그 수를 알리는 자리를 더하면 조건을 따로 적지 않고 `memoryFileToldTo`나 `memoryRefusalToldTo`를 쓴다.
   - 비공개 채널에서 나온 것이 섞인 파일과 옛 `MEMORY.md`는 옮길 수 없다(`movable`이 거짓). 옮겨도 본문과 판은 그대로이고, 되돌리기는 옮긴 receipt로 한다.
6. **담당 팀의 폴더는 지금 담당 팀의 것만 읽는다.** 담당 팀이 바뀌면 옛 팀의 폴더는 그 팀 사람과 워크스페이스 오너에게만 있다고 알린다. 담당 팀을 바꾸는 창의 기억 수도 모두의 폴더와 폴더 없는 파일 가운데 창을 연 사람이 볼 수 있는 것만 센다.

## Slack 게스트

이 판에서 Slack 게스트는 에이전트를 쓸 수 없다. 여닫는 자리는 platform의 `guest-use.ts` 하나다. 닫혀 있는 동안 워크스페이스에 저장된 `slack_guest_enabled`는 무엇이든 꺼짐으로 읽히고, 그 값을 바꾸는 API는 없다. 저장된 값은 지우지 않는다. 환경 변수로 여는 길은 없다. `tests/architecture.guest-use.test.ts`가 이 자리를 지킨다.

채널에 게스트가 있는지를 보는 확인(소개 글, 먼저 하는 제안, 다른 채널의 내용)은 이 자리와 무관하게 돈다.

다시 열 때 지킬 규칙은 다음과 같다. 셋이 모두 시험으로 지켜질 때만 연다.

1. 워크스페이스가 게스트를 허용해도 콘솔에서는 지금 들어가 있는 채널의 대화와 세션만 보인다.
2. 게스트가 시킨 일은 연결된 도구와 GitHub를 쓰지 못한다.
3. 게스트는 멤버의 작업을 승인하지 못한다. 에이전트 관리자나 워크스페이스 오너로 임명된 게스트도 같다.
4. Slack에서 게스트나 다른 조직 사람으로 확인된 사람은 에이전트 관리자나 팀 멤버여도 접속 기록, 막힌 기록, 주소 허용 요청을 읽지 못하고 요청을 만들지 못한다. 기록과 요청을 읽는 것은 워크스페이스 오너만 예외다. 규칙은 `action-rules.ts`의 `membersOnly`이다.

## 변경 검토

편집과 JSON·YAML 가져오기는 같은 문서 전체를 검증한다. 내보낸 문서의 `workspace_id`는 현재 워크스페이스와 일치해야 한다. 대상은 이 워크스페이스의 사용자와 팀으로 제한한다. 중복 키, 없는 역할을 가리키는 할당, 같은 대상의 중복 할당, 모르는 필드와 YAML 별칭은 받지 않는다. 기존 항목을 빼고 가져오면 그 항목은 삭제 대상이다. 저장 전에 추가·수정·삭제 목록과 내용을 확인한다.

관리자는 콘솔의 **워크스페이스 설정 > 관리 > 역할과 권한**에서 편집한다. **역할** 탭의 **권한 전체 보기**에서 기본 역할과 할당 가능한 동작을 확인하고 **역할** 탭에서 이름과 규칙을 정한다. **멤버**나 **팀** 탭에서 대상을 고른 뒤 역할과 예외를 함께 지정한다. **변경 검토**에서 대상을 확인하고 저장한다. 멤버의 **최종 권한 보기**는 마지막으로 저장한 정책을 기준으로 표시한다. 대상 확인이 필요한 동작은 실제 리소스에 대한 요청에서 판정이 끝난다.

### 콘솔 API

다섯 요청 모두 로그인한 워크스페이스 오너의 웹 세션이 필요하다. 일반 멤버와 API 키에는 할당 명단을 제공하지 않는다. 정책에는 사용자와 팀 식별자가 들어 있으므로 내보낸 파일도 관리 자료로 취급한다.

| 요청 | 입력과 응답 |
| --- | --- |
| `GET /v1/workspace/permissions` | 현재 버전 `revision`, 정책 `policy`, 기본 권한표, 활성 멤버와 팀 목록을 반환한다. |
| `POST /v1/workspace/permissions/preview` | `revision`과 `document`를 보낸다. 직접 편집한 정책 객체나 가져온 원문 문자열을 받는다. 앞선 판의 모양은 원문 문자열로만 받는다. 정규화한 정책과 변경 목록을 반환하며 저장하지 않는다. |
| `PUT /v1/workspace/permissions` | 검토한 `revision`과 `policy`를 보낸다. 서버가 다시 검증하고 바뀐 경우에만 버전을 올린다. |
| `GET /v1/workspace/permissions/export?format=yaml` | 응답의 `document`가 정책 원문이다. `format=json`으로 JSON을 받을 수 있다. |
| `GET /v1/members/{user_id}/permissions` | 멤버의 기본 역할과 동작별 판정, 할당 출처를 반환한다. 비공개 세션이나 에이전트의 목록은 포함하지 않는다. |

다른 관리자가 먼저 저장하면 `409 REVISION_CONFLICT`가 발생한다. 최신 정책을 다시 읽고 변경을 대조한다. 버전만 높여 다시 전송하면 다른 관리자의 변경이 사라질 수 있다. 삭제하거나 비활성화한 대상은 새로 할당할 수 없다(`unknown_target`). 현재 정책이나 그 직전 버전에 이미 있던 할당은 그대로 저장되고, 대상을 다시 활성화하면 그 허용과 거부가 적용된다. 프라이머리 오너를 직접 지정한 거부는 새로 더하거나 바꿀 수 없다(`primary_owner_denied`). 거부가 든 역할은 할당할 수 있지만 그 거부는 프라이머리 오너에게 적용되지 않는다.

### 저장 뒤 반영 시점

정책을 저장하면 커밋 뒤 해당 워크스페이스에 새로 읽기 신호를 보낸다. 열린 콘솔은 본인의 권한과 현재 워크스페이스의 권한표, 조회 중인 사용자별 판정을 다시 읽는다. 연결 중에는 신호를 놓쳐도 60초마다 다시 조회한다. 네트워크 단절, 백그라운드 탭의 타이머 제한과 응답 시간에 따라 표시가 더 늦어질 수 있다.

실행 중인 턴은 요청한 사람이나 키가 지금도 그 입력을 보낼 수 있는지로 판정한다. 대기 입력을 넘길 때와 같은 함수(`cut-turn-retry.ts`의 `submitterStands`)가 멤버 자격과 `session.submit` 거부, 사용한 키나 Slack 연결, 세션 공유, 에이전트 이용 권한을 본다. 하나라도 잃었으면 변경 알림을 받은 API 서버가 기존 중단 요청을 보낸다. 정책 저장, 역할 변경, 팀의 사람 변경, 에이전트 관리자와 담당 팀 변경, 키 회수, Slack 계정 연결 끊기, 공유 변경, 에이전트 이용 범위 변경, Slack 게스트 설정 변경이 알림을 보낸다. 키 만료는 저장이 아니라서 알림이 없고 조정 작업이 멈춘다. 루틴, Slack 봇, 에이전트가 시작한 턴과 에이전트를 일시 정지한 동안의 턴은 이 판정으로 멈추지 않는다. 세션을 잠근 뒤 같은 턴이 실행 중이고 같은 판정인지 다시 확인한다. 중단 요청이 이미 있으면 추가로 만들지 않는다. 알림을 놓치면 기존 조정 작업이 다시 확인한다. 기본 실행 간격은 10초이며 실행 시간과 잠금 대기, 워커의 요청 수신 시간은 별도다. 조정 작업이 모의 실행 모드이면 중단 요청을 쓰지 않는다.

중단해도 턴이 이미 바깥으로 보낸 것은 되돌릴 수 없다. Slack에 올린 글, MCP 서버에 보낸 호출, GitHub에 올린 push가 그 예다.

API 서버 둘과 가짜 모델로 띄운 개발 스택에서 2026-12-22에 잰 값은 다음과 같다. 저장은 한 서버에 하고 다음 호출은 두 서버에 보냈다. 부하를 준 상태와 알림을 놓친 경우는 재지 못했다.

| 확인한 것 | 걸린 시간 |
| --- | --- |
| 거부를 저장한 뒤 다음 호출이 거절되기까지 | 8~28ms |
| 관리자를 멤버로 내린 뒤 다음 호출이 거절되기까지 | 11ms, 18ms |
| 팀에서 뺀 뒤 다음 호출이 거절되기까지 | 17ms, 24ms |
| 실행 중인 턴에 중단 요청이 쓰이기까지 | 17ms, 26ms |
| 실행 중인 턴이 `interrupted`가 되기까지 | 0.73초, 1.29초 |
| 대기 입력이 취소되기까지 | 약 1초 |

2026-12-24에 API 서버 하나와 가짜 모델로 띄운 개발 스택에서 잰 값은 다음과 같다. 역할과 에이전트 관리자, 담당 팀은 한 번씩, 키 만료는 여덟 번 쟀다.

| 확인한 것 | 걸린 시간 |
| --- | --- |
| 관리자를 멤버로 내린 뒤 실행 중인 턴이 `interrupted`가 되기까지 | 1.24초 |
| 에이전트 관리자에서 뺀 뒤 실행 중인 턴이 `interrupted`가 되기까지 | 0.35초 |
| 담당 팀을 바꾼 뒤 실행 중인 턴이 `interrupted`가 되기까지 | 1.03초 |
| 위 세 저장 뒤 열린 콘솔이 새로 읽기 신호를 받기까지 | 0.11~0.12초 |
| 키가 만료된 뒤 실행 중인 턴이 `interrupted`가 되기까지 | 0.8~10.8초 |

워커가 대기 입력을 처음 받을 때 그 입력의 요청자와 현재 세션 공유 범위를 확인한다. 세션을 만든 사람과 입력을 보낸 사람이 다를 수 있다. 권한이 사라진 입력은 `permission_revoked`로 취소하고 다른 입력은 대기열에 남긴다. 같은 실행의 재전송은 최초 전달 때의 메모리 접근 결정을 유지한다. Slack의 비공개 채널 소속은 최초 요청 시 확인하고, 전달 시 DB 잠금 안에서는 외부 채널 API를 호출하지 않는다.

### 업그레이드와 복구

1. 호환성을 깨는 변경이 허용된 배포에서 적용한다. v0.7.0부터는 v0.6.21까지 올린 설치만 이관한다. 그보다 앞선 설치는 이관이 아무것도 바꾸지 않고 중단된다. 쓰기와 신규 실행을 멈추고 기존 실행을 정리한다. [백업과 복원 훈련](../../apps/docs/content/docs/run-server/self-hosting/backup-and-restore.mdx)에 따라 DB와 체크포인트를 같은 시점에 보존하고 별도 환경에서 복원 가능 여부를 확인한다.
2. 이전 프로세스를 종료하고 새 릴리스의 마이그레이션 단계를 한 번 실행한다. 소스 체크아웃에서 실행하는 명령은 `bun run --cwd packages/db db:migrate`다. 기존 멤버, 팀, 설치 설정과 한도는 변경하지 않는다. 정책이 없는 워크스페이스는 버전 0으로 시작한다.
3. 같은 버전의 서버, 워커와 콘솔을 배포하고 클라이언트도 맞춘다. 할당 전 기존 관리자와 멤버의 판정, 개인 키 범위, 팀 접근을 비교한다. 검사가 끝나면 쓰기와 실행을 재개한다. 정책 변경 전에는 현재 정책을 별도로 내보낸다.
4. 정책만 잘못 바꾼 경우 직전 문서를 가져와 검토하고 새 버전으로 저장한다. 첫 할당 전으로 돌아가려면 같은 `workspace_id`와 `version: 1`을 유지한 채 `roles`와 `assignments`를 빈 배열로 보낸다. 이력과 변경 기록은 남는다. 회수로 이미 중단된 작업은 자동으로 재시작하지 않는다.
5. 이관 도중 오류가 나면 트랜잭션의 롤백을 확인하고 원인을 고친 뒤 다시 이관한다. 릴리스 전체를 되돌릴 때는 쓰기를 중지하고 새 데이터를 별도로 보존한다. 이전 DB와 체크포인트를 격리된 환경에 복원한 뒤 이전 버전으로 판정을 대조한다. 복원 시점 뒤의 쓰기와 할당은 별도 조정 없이 복원되지 않으므로 차이를 확인하기 전에 운영 대상을 전환하지 않는다. 새 정책을 모르는 이전 서버를 새 DB에 연결하거나 적용된 저널을 직접 수정하지 않는다.

## 개발 예시

기존 감사 기록 개수 API와 내보내기 API는 모두 `audit_log.read`를 사용한다. 같은 정보를 다른 형식으로 제공할 때도 서비스에서 실제 워크스페이스에 대해 다음 검사를 거친 뒤 읽는다.

```ts
await requirePermitted(authorization, caller, "audit_log.read", {
  kind: "workspace",
  id: caller.ownerId,
});
```

새 동작이라면 `AUTHORIZATION_ACTION_VALUES`, `ACTION_RESOURCE_KINDS`, `ACTION_RULES`에 이름, 대상, 기본 규칙을 함께 추가한다. 관계가 필요하면 해당 대상 판정을 거친다. 쓰기는 트랜잭션 안에서 다시 검사한다. UI에 메뉴를 보이는 판단으로 서버 검사를 대신할 수 없다.

`bun test packages/platform/src/access-control/{action-rules,policy-roles,permission-policy}.test.ts`는 판정표의 고정값과 실제 역할별 판정, 할당 충돌과 가져오기 거부를 검사한다. 새 동작의 허용과 거부, 다른 워크스페이스, 키로 요청한 경우를 함께 추가한다. 고칠 곳의 순서는 [새 개념을 더하는 순서](#새-개념을-더하는-순서)에 있다.

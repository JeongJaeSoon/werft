# 저장소 내부 문서

코드를 바꾸는 사람과 에이전트가 읽는 문서의 색인입니다. 설치하고 쓰는 사람의 문서는 [문서 사이트](https://jeongjaesoon.github.io/werft/ko/)(`apps/docs`)에 있습니다.

## 원칙

"이 제품은 무엇을 지키는가"의 답입니다. 오너가 정한 것만 적습니다.

| 문서 | 내용 |
| --- | --- |
| [제품 원칙](principles/product.md) | 누구를 위한 것이고 무엇을 하고 하지 않는지 |
| [화면과 말투 원칙](principles/design.md) | 화면, 말투, 낱말 |
| [보안 원칙](principles/security.md) | 지키는 것, 믿는 경계, 막는 위협과 막지 않는 위협 |
| [SECURITY.md](../SECURITY.md) | 취약점을 신고하는 법 |

여기에 답이 없으면 지어내지 말고 오너에게 묻고, 답이 정해지면 그 문서에 더합니다. 설계의 세부와 결정 과정은 저장소 밖 노트에 둡니다.

## 구조와 규칙

| 문서 | 내용 |
| --- | --- |
| [모듈 지도](architecture/modules.md) | 층, import 방향, 이름 규칙, 폴더의 소속 |
| [권한 판정](architecture/permissions.md) | 권한이 정해지는 순서와 동작을 더하는 법 |
| [세션이 가진 것](architecture/session-state.md) | 이어 하기, 갈라서 시작, 새로 시작, 맡기기에서 무엇이 따라가는지, 새 상태를 더하는 법 |
| [대화와 세션을 누가 보나](architecture/view-permissions.md) | 대화와 세션을 볼 수 있는지 정하는 규칙과 그 코드의 자리 |
| [채널 읽기](architecture/channel-reading.md) | 에이전트가 다른 채널의 글을 읽고 답할 때 지키는 규칙 |
| [Slack 앱 권한](architecture/slack-app-permissions.md) | 기능과 Slack 권한을 적는 곳, 다시 승인할 앱을 알아내는 법 |
| [코드 채널](architecture/code-channels.md) | 옮긴 일의 내용이 나갈 수 있는 자리와 자리마다의 판정 |
| [워크스페이스 설정](architecture/settings.md) | 설정의 정의, 새 설정을 더하는 법, 설정 목록 |
| [표 주인](architecture/table-owners.md) | DB 표마다 어느 폴더가 쓰기를 맡는지 |
| [기록](architecture/records.md) | 일어난 일을 남기는 표의 목록, 무엇을 찾을 때 어디를 보는지, 새 기록을 더하는 법 |
| [내부 ID와 token](architecture/wire-values.md) | 부분끼리 주고받는 값의 이름, 모양, 로그에 남겨도 되는지, 새 값을 더하는 규칙 |
| [worker 호출의 속도](architecture/worker-calls.md) | 한 세션의 worker가 server를 부르는 속도를 정한 값과 까닭, 429를 받은 worker가 하는 일 |
| [로그와 오류](architecture/logging.md) | 레벨 넷의 뜻, 로그 줄의 두 가지 모양, 오류 코드 표, 새 오류를 더하는 법 |
| [에이전트가 읽는 오류](architecture/agent-errors.md) | 에이전트의 호출이 실패했을 때 받는 하나의 모양, 나오는 자리, 새 오류를 더하는 법과 문장을 쓰는 법 |
| [Slack 안내](architecture/slack-notices.md) | Werft가 Slack에 올리는 안내의 네 종류, 누가 보고 어떻게 보이는지, 새 안내를 더하는 법 |
| [UI 패키지](../packages/ui/README.md) | 화면 구성 원칙, 토큰, 부품 |
| [코드 규칙](architecture/code-rules.md) | ID 타입(brand ID), 상태 기계를 바꿀 때의 전이 표와 시험 |

## 돌리고 확인하기

| 문서 | 내용 |
| --- | --- |
| [Quickstart](quickstart.md) | 로컬 스택을 띄우고 curl로 세션 한 바퀴 |
| [verify-werft](../.claude/skills/verify-werft/SKILL.md) | 띄운 앱에서 바꾼 것을 확인하는 절차 |
| [기능별 확인 map](../.claude/skills/verify-werft/features/README.md) | 기능마다의 진입점과 확인 방법 |
| [CI check 목록](ci/checks.md) | 필수 check와 그 밖의 gate, push 전에 돌릴 것 |
| [변경 기록 조각](../changelog.d/README.md) | 설치하는 사람이 알아야 할 변경을 적는 법 |
| [main의 예행](ci/main-rehearsal.md) | 릴리스가 commit에 묻는 것을 main에서 미리 돌리는 run. 무엇을 보고, 통과하지 못했을 때 무엇을 하나 |
| [릴리스 조각](ci/release-fragments.md) | 업그레이드 문서의 할 일과 worker 규약 예외를 PR마다 자기 파일에 쓰는 법, 이미 써 둔 브랜치가 옮기는 법 |

# Slack 앱의 권한과 재승인

에이전트마다 Slack 앱이 하나씩 있습니다. 새 기능에 Slack 권한이 더 필요하면 그 앱을 Slack에서 다시 승인해야 합니다. 이 문서는 기능과 권한을 어디에 적는지, 승인이 필요한 앱을 어떻게 알아내는지, 누가 승인하는지를 적습니다.

## 기능 목록

기능마다 필요한 권한은 `packages/contracts/src/surface/slack/slack-features.ts`의 `SLACK_FEATURES`에만 적습니다. 앱 설정, 승인 화면의 주소, 승인이 필요한지의 판단, 기능을 켜고 끄는 판단이 모두 이 목록에서 나옵니다.

| 칸 | 뜻 |
| --- | --- |
| `scopes` | 기능에 필요한 봇 권한 |
| `events` | 기능에 필요한 이벤트 |
| `required` | 앱이 일하는 데 꼭 필요한 기능. `setting`과 `held`를 보지 않고 늘 묻는다 |
| `setting` | 이 설정이 켜진 에이전트의 앱에만 권한을 묻는다 |
| `held` | 코드는 있지만 아직 권한을 묻지 않는 기능. 꺼져 있다 |

지금 있는 기능과 권한은 다음과 같습니다. `tests/slack-reapproval-notice.test.ts`가 이 표를 목록과 견줍니다.

<!-- features:begin -->
| 기능 | 하는 일 | 권한 | 승인하기 전의 동작 |
| --- | --- | --- | --- |
| `base` | Slack에서 글을 읽고 답한다 | `assistant:write`, `app_mentions:read`, `chat:write`, `chat:write.customize`, `im:history`, `channels:history`, `groups:history`, `channels:read`, `groups:read`, `users:read`, `channels:join`, `groups:write` | 빠진 권한이 드는 일만 하지 못한다 |
| `reactions` | 부탁한 글에 일의 상태를 이모지로 단다 | `reactions:write` | 이모지 없이 답한다 |
| `direct_messages` | 웹에서 먼저 쓴 글을 Slack DM에 남기고, 한 사람에게 보내는 알림을 앱의 DM으로 보낸다 | `im:write` | 알림은 Slack의 앱 목록 아래로 가고, 웹에서 쓴 글은 이미 열린 DM에만 남는다 |
| `files` | 글에 붙인 파일을 읽는다 | `files:read` | 읽지 못한 파일의 이름과 까닭을 답에 적는다 |
| `send_files` | 에이전트가 고른 파일을 답 바로 아래에 올린다 | `files:write` | 파일을 올리지 않고, 올릴 수 있다고 말하지 않는다 |
| `quick_asks` | 다른 사람의 글에 붙인 이모지와 메시지의 ⋯ 메뉴로 부탁을 받는다 | `reactions:read`, `commands` | 멘션과 스레드의 글로만 부탁을 받는다 |
| `code_channels` | 사람이 부탁하면 하던 일을 코드 채널로 옮긴다 | `code_channels:manage` | 스레드에서 그대로 일하고, 부탁한 사람에게 까닭을 말한다 |
| `channel_search` | 에이전트가 들어가지 않은 공개 채널의 글도 찾는다 | `search:read.public` | 들어가 있는 채널만 읽는다 |
<!-- features:end -->

지금 `held`인 기능은 없습니다. `channel_search`의 `setting`은 워크스페이스의 "공개 채널 검색"과 에이전트의 "Slack 채널 검색"이 모두 켜져 있을 때 켜집니다. 꺼 둔 에이전트의 앱에는 이 권한을 묻지 않고, 나중에 켜면 그 앱을 한 번 더 승인합니다.

`code_channels:manage`를 묻는 앱의 설정에는 `features.code_channels.enabled`도 들어갑니다.

## 앱마다 필요한 권한

- 앱에 묻는 권한은 `required`인 기능과, 그 에이전트에서 켜져 있고 `held`가 아닌 기능의 권한을 더한 것입니다. 그래서 앱마다 다를 수 있습니다.
- 묻는 권한 가운데 Slack이 허락한 권한(`slack_apps.bot_scopes`)에 없는 것이 있으면 승인이 필요합니다.
- 허락한 권한을 아직 모르면 승인이 필요한 앱으로 세지 않습니다.
- 기능을 꺼도 이미 받은 권한은 돌려주지 않습니다. 묻는 권한보다 많이 가진 앱은 승인이 필요하지 않습니다.
- 기능은 허락된 권한이 모두 있을 때만 켜집니다(`slackAppCan`, SQL에서는 `slackAppCanSql`). 앱 설정에 권한을 적은 것만으로는 켜지지 않습니다.

콘솔의 승인 목록, 현황, 수신함, 에이전트의 Slack 탭은 모두 `missingSlackFeatures`의 답을 씁니다.

"Werft 비서" 앱은 비서의 앱이라 목록이 따로 있습니다(`SLACK_ASSISTANT_FEATURES`). 사람과의 DM에 드는 것뿐이고, 채널을 읽거나 채널에 들어가는 권한과 이벤트는 없습니다. 어느 목록을 쓰는지는 `slackFeaturesOf`가 정하고, 앱 설정과 승인 판단이 모두 그것을 씁니다. 비서를 켜지 않은 워크스페이스에는 이 앱이 없습니다. 앱을 만들 때 `assets/branding/assistant-512.png`를 앱의 아이콘으로 함께 올립니다. 올리지 못해도 앱은 만들어지고 로그에 남으니, 그때는 Slack의 앱 설정(**Basic Information → Display Information**)에서 같은 파일을 올립니다. "Werft 알림" 앱의 아이콘은 비서의 앱에 쓰지 않습니다.

워크스페이스의 "Werft 알림" 앱(`slack_apps.kind = 'link'`)은 에이전트의 앱이 아니어서 이 목록과 승인 목록에 들지 않습니다. 보안 알림을 쓰는 봇 권한 `chat:write` 하나만 묻고, `packages/contracts/src/surface/slack/slack-system-app.ts`의 `SLACK_SYSTEM_BOT_SCOPES`에 적습니다. 전에 만든 앱의 설정에 남은 `chat:write.customize`는 api가 앱의 이름을 맞출 때(시작할 때와 한 시간마다) 함께 뺍니다. 이미 허락받은 설치는 그대로 쓰고 다시 승인받지 않습니다. 워크스페이스 어드민이 설정에서 설치하거나 다시 설치할 때 승인합니다.

## 상태

| 상태 | 언제 |
| --- | --- |
| `needs_approval` | 빠진 권한이 있고, 마지막 승인 뒤로 아무도 Slack에 가지 않았다 |
| `unfinished` | 빠진 권한이 있고, 누군가 Slack에 갔지만 승인을 끝내고 돌아오지 않았다 |
| `approved` | 빠진 권한이 없다 |

창을 닫은 것과 Slack 관리자의 허락을 기다리는 것은 구별하지 않습니다. 둘 다 `unfinished`이고, 같은 단추로 다시 시작합니다.

## 승인하는 길

1. API가 시작할 때 보내는 앱 설정에는 새 권한이 들지 않습니다. 이미 허락된 기능의 이벤트를 더하고, `features` 아래에서 Werft가 만드는 값이 Slack에 있는 것과 다르면 맞춥니다.
2. 사람이 "Slack에서 승인"을 누르면 `POST /v1/agents/{id}/slack/app/approval/start`가 새 권한까지 든 앱 설정을 Slack에 보냅니다. Slack이 받았을 때만 승인 화면의 주소를 돌려줍니다.
3. Slack에서 허락하면 새 봇 토큰과 허락된 권한을 저장하고, 시작한 화면으로 돌아갑니다. 돌아갈 화면은 `approvals`와 `agent` 가운데 하나이고, 주소는 받지 않습니다.
4. 끝내지 않으면 앱은 옛 토큰으로 계속 일합니다. 언제든 다시 시작할 수 있습니다.

승인 화면 하나는 앱 하나에만 통합니다. 그래서 앱마다 한 번씩 승인합니다.

Slack 앱을 만드는 토큰을 쓸 수 없으면 앱 설정을 보내지 못합니다. 이때 콘솔은 승인 단추를 막고 까닭을 보입니다.

시작과 끝은 영수증 `start_slack_app_approval`과 `approve_slack_app`으로 남습니다. 토큰, 서명 비밀, 설치 state는 답에도 로그에도 영수증에도 없습니다.

## 누가 승인하나

| 사람 | 보이는 앱 | 할 수 있는 일 |
| --- | --- | --- |
| 워크스페이스 어드민 | 모든 에이전트의 앱 | 승인, 토큰 바꾸기 |
| 에이전트 관리자 | 자기가 관리하는 에이전트의 앱 | 승인 |
| 그 밖의 구성원 | 없음 | 없음 |

- 서버는 시작할 때와 끝낼 때 각각, 그 사람이 그 앱을 지금 승인할 수 있는지 확인합니다.
- 볼 수 없는 앱은 목록에도, 상태별 수에도, 찾기에도 나오지 않습니다. 볼 수 없는 앱과 없는 앱의 답은 같습니다.
- API 키로는 목록을 읽거나 승인을 시작할 수 없습니다.
- 회사의 Slack이 앱 설치에 관리자 허락을 받게 되어 있으면 Slack 관리자의 허락도 필요합니다. 이것은 Werft의 권한과 별개입니다.

## 새 권한이 필요한 기능을 더할 때

1. `SLACK_FEATURES`에 `held: true`로 더하고, 이름을 `SLACK_FEATURE_ID_VALUES`에도 더합니다. 둘이 다르면 타입 검사가 실패합니다. 이 문서의 표와 콘솔의 글(`apps/web/src/i18n/slack-approvals.ts`)에도 더합니다. 콘솔의 글은 한국어, 영어, 일본어 가운데 하나라도 빠지면 타입 검사가 실패합니다.
2. 기능의 코드는 `slackAppCan`이나 `slackAppCanSql`로만 켜고 끕니다. 권한 이름을 다시 적지 않습니다.
3. 여러 기능의 권한을 묻게 되면 `held`를 PR 하나에서 함께 풉니다. 그러면 사람이 앱마다 한 번만 승인합니다.
4. 그 PR에는 변경 기록의 "운영자가 꼭 할 일"이 있어야 합니다. 새로 묻는 권한과 다시 승인하라는 말이 없으면 `tests/slack-reapproval-notice.test.ts`가 실패합니다.

export const workspaceKo = {
  "workspace.name": "워크스페이스 이름",
  "workspace.id": "워크스페이스 ID",
  "workspace.idHint": "API와 CLI에서 씁니다.",
  "workspace.idCopied": "워크스페이스 ID를 복사했습니다.",
  "workspace.retention": "표시 기간",
  "workspace.retentionDays": "표시 기간(일)",
  "workspace.retentionHint":
    "감사 기록 화면에 허용·거절한 요청을 이 기간만큼 보여 줍니다. 기록은 지우지 않습니다.",
  "workspace.retentionFoot":
    "30일보다 짧게 할 수 없고, 프라이머리 오너만 바꿀 수 있습니다.",
  "workspace.retentionFloor":
    "감사 기록 화면에는 30일보다 짧게 보여 줄 수 없습니다. 30일 이상(최대 3650일)으로 정하세요.",
  "workspace.retentionCeiling":
    "감사 기록 화면에는 최대 {max}일까지 보여 줄 수 있습니다. {max}일 이하로 정하세요.",
  "workspace.retentionWhole":
    "표시 기간은 소수 없이 일 단위의 정수로 정하세요.",
  "workspace.retentionSaved": "감사 기록 화면에 {days}일치를 보여 줍니다.",
  "workspace.save": "저장",
  "workspace.channelReading": "채널 읽기 범위",
  "workspace.channelReadingHint":
    "읽은 글은 볼 수 있는 사람에게만 나가고 저장하지 않습니다.",
  "workspace.channelReadingDays": "처음 읽는 기간",
  "workspace.channelReadingDaysHint":
    "더 필요하면 그 앞의 글도 이어서 읽습니다.",
  "workspace.channelReadingPosts": "한 번에 읽는 글 수",
  "workspace.channelReadingDaysValue": "{count}일",
  "workspace.channelReadingPostsValue": "{count}개",
  "workspace.channelReadingRange": "1부터 {max}까지의 정수로 정하세요.",
  "workspace.channelReadingSaved": "채널 읽기 범위를 저장했습니다.",
  "workspace.channelSearch": "공개 채널 검색",
  "workspace.channelSearchLabel": "공개 채널 검색",
  "workspace.channelSearchDescription":
    "들어가지 않은 공개 채널의 글도 찾아 답합니다.",
  "workspace.channelSearchHint":
    "다른 조직과 공유한 채널, 게스트의 글, 에이전트를 꺼 둔 채널은 찾지 않습니다.",
  "workspace.channelSearchNeeds": "다시 승인해야 하는 앱 {count}개",
  "workspace.channelSearchNeedsHint":
    "{apps}. Slack에 검색 권한을 더해야 합니다. 승인하기 전에는 들어간 채널만 읽습니다.",
  "workspace.channelSearchSaved": "공개 채널 검색을 저장했습니다.",
  "workspace.switchOn": "켜짐",
  "workspace.switchOff": "꺼짐",
  "workspace.webFetchLabel": "WebFetch 전에 Anthropic에 도메인 확인하기",
  "workspace.webFetchHint":
    "기본은 꺼짐입니다. 켜면 WebFetch가 주소를 읽기 전에 api.anthropic.com에 호스트 이름을 묻고, worker가 그 주소에 닿아야 합니다. 모델 연결이 Anthropic이 아니거나 이 주소를 막은 설치에서는 켜면 WebFetch가 실패합니다.",
  "workspace.webFetchSavedOn":
    "이제부터 시작하거나 이어지는 세션은 WebFetch 전에 Anthropic에 도메인을 확인합니다.",
  "workspace.webFetchSavedOff":
    "이제부터 시작하거나 이어지는 세션은 Anthropic 도메인 확인 없이 WebFetch를 씁니다. 가져올 수 있는 주소는 egress 허용 목록이 정합니다.",
  "integrations.sectionNav": "목차",
  "connection.channels": "채널",
  "connection.repositories": "저장소",
  "connection.features": "기능",
  "connection.apps": "앱",
  "connection.app": "앱",
  "connection.recent": "최근 기록",
  "connection.advanced": "고급",
  "connection.fewer": "간단히 보기",
  "connection.times": "{count}번",
  "workspace.basics": "기본 정보",
  "workspace.slackCount": "앱 {count}개",
  "workspace.slackNone": "연결 없음",
  "workspace.slackOverdue.title": "Slack 기록 삭제가 기한을 지났습니다",
  "workspace.slackOverdue.agent": "{agent} 앱 · Slack 워크스페이스 {team}",
  "workspace.slackOverdue.team": "Slack 워크스페이스 {team}",
  "workspace.slackOverdue.note":
    "{install} · 기한 {date}. Werft가 자동으로 다시 시도합니다. 계속 남아 있으면 서버 운영자에게 알려 주세요.",
  "workspace.slackEmpty": "아직 등록된 토큰이 없습니다",
  "workspace.slackEmptyHint":
    "Slack에서 App Configuration Token을 만들어 등록하세요. 등록하면 에이전트의 Slack 화면에서 그 에이전트의 앱을 만들고 설치할 수 있습니다.",
  "workspace.slackApps": "에이전트 앱",
  "workspace.slackAppsList": "앱 목록",
  "workspace.slackAppsEmpty": "이 콘솔이 만든 Slack 앱이 아직 없습니다.",
  "workspace.slackAppsApp": "앱",
  "workspace.slackAppsState": "상태",
  "workspace.slackAppsUpdated": "갱신",
  "workspace.slackAppsMore": "자세히",
  "workspace.slackAppsNoId": "앱 ID 없음",
  "workspace.slackAppsNoAgent": "없음",
  "workspace.slackAppsConnected": "연결됨",
  "workspace.slackAppsNotInstalled": "설치 전",
  "workspace.slackAppsCreating": "만드는 중",
  "workspace.slackAppsDeleting": "삭제 중",
  "workspace.slackAppsAgentDeleted": "에이전트 삭제됨",
  "workspace.slackAppsDeleteTitle": "{name}의 앱을 삭제할까요?",
  "workspace.slackAppsTeamChanged":
    "Slack 워크스페이스 {from}에서 만든 앱: {apps}. 지금 App Configuration Token은 {to}의 것입니다. 이미 설치한 앱은 지금 그대로 일하지만, 설치하거나 다시 설치하거나 앱 설정을 바꿀 수는 없습니다. 그래야 하면 {from}의 토큰을 다시 등록하세요. {to} 워크스페이스로 옮기려면 에이전트의 Slack 화면에서 앱을 삭제하고 다시 만드세요. 삭제하면 새 앱을 설치할 때까지 그 에이전트가 Slack에서 답하지 못합니다.",
  "workspace.slackAppsDeleteWarning":
    "Slack에서 앱을 삭제하고 Werft에 남은 앱의 인증 정보도 삭제합니다. 되돌릴 수 없습니다.",
  "workspace.tokenSubmit": "등록",
  "workspace.tokenStepPaste":
    "만들어진 두 값 중 Refresh Token(xoxe-1-로 시작)을 복사해 아래에 붙여 넣습니다. Access Token이 아닙니다.",
  "workspace.tokenStepGenerate":
    "Your App Configuration Tokens에서 이 Slack 워크스페이스의 Generate Token을 누릅니다.",
  "workspace.tokenStepOpen": "{url} 주소를 엽니다.",
  "workspace.tokenReenter": "토큰 재등록",
  "workspace.tokenUnsetHint":
    "이미 만든 앱은 계속 동작합니다. 새 앱을 만들려면 토큰을 등록하세요.",
  "workspace.tokenSection": "앱 생성 토큰",
  "workspace.token": "App Configuration Token",
  "workspace.tokenUnset": "등록 안 됨",
  "workspace.tokenActive": "확인됨",
  "workspace.tokenNeedsReentry": "재등록 필요",
  "workspace.tokenNeedsReentryHint":
    "저장된 토큰을 사용할 수 없습니다. 새 토큰을 등록해 주세요. 등록할 때까지 새 Slack 앱을 만들 수 없습니다. 이미 만든 앱은 계속 동작합니다.",
  "workspace.tokenAdd": "토큰 등록",
  "workspace.tokenReplace": "토큰 교체",
  "workspace.tokenNew": "Refresh Token",
  "workspace.tokenNewHint":
    "등록하면 Slack에서 바로 새 토큰으로 바꾸므로 붙여 넣은 값은 다시 쓸 수 없습니다. 값은 암호화해 저장하고 다시 보여 주지 않습니다. 이 토큰을 만든 Slack 사용자가 이 콘솔이 만드는 앱의 협업자가 됩니다.",
  "workspace.tokenMissing": "등록하려면 Refresh Token을 붙여 넣어 주세요.",
  "workspace.tokenStored": "App Configuration Token을 등록했습니다.",
  "workspace.tokenRejected":
    "Slack이 이 토큰을 받지 않았습니다. 방금 만든 Refresh Token인지, Access Token을 넣지 않았는지 확인하세요.",
  "workspace.danger": "위험 구역",
  "workspace.tokenDelete": "앱 생성 토큰 삭제",
  "workspace.tokenDeleteHint":
    "새 Slack 앱을 만들 수 없게 됩니다. 이미 만든 앱과 설치는 그대로입니다.",
  "workspace.tokenDeleteTitle": "앱 생성 토큰을 삭제할까요?",
  "workspace.delete": "삭제",
  "workspace.tokenIssuer": "발급자 {id}",
  "workspace.tokenTeam": "팀 {id}",
  "workspace.tokenCheckedAt": "마지막 확인 {at}",
  "workspace.tokenRegisteredBy": "등록한 사람 {by}",
  "workspace.tokenVerified":
    "Slack이 토큰을 확인했습니다. 팀 {team}, 발급자 {user}.",
  "workspace.tokenIssuerChanged":
    "발급자가 바뀌어 앞으로 만드는 앱의 협업자도 바뀝니다.",
  "workspace.tokenStoreUnavailable":
    "비밀 저장소를 사용할 수 없습니다. 운영자에게 저장소 설정을 확인해 달라고 요청하세요.",
  "workspace.tokenDeleted": "앱 생성 토큰을 삭제했습니다.",
  "workspace.addressesTitle": "앱에 등록할 주소",
  "workspace.addressesHint": "직접 만든 Slack 앱에 넣는 주소입니다.",
  "workspace.addressRedirect": "Redirect URL",
  "workspace.addressRedirectHint": "Slack의 Redirect URLs 칸에 넣습니다.",
  "workspace.addressEvents": "이벤트 Request URL",
  "workspace.addressEventsHint":
    "Slack의 Request URL 칸에 넣습니다. {agent_id} 자리에는 에이전트 ID를 적습니다.",
  "workspace.addressCopy": "복사",
  "workspace.addressCopied": "주소를 복사했습니다.",
  "workspace.addressCopyFailed":
    "복사하지 못했습니다. 주소를 직접 선택해 복사하세요.",
  "workspace.addressNoConsole":
    "콘솔의 공개 주소(CONSOLE_ORIGIN)가 설정되지 않아 주소를 만들 수 없습니다. 운영자에게 설정을 요청하세요.",
  "workspace.addressNoHttps":
    "Slack은 https 주소만 부릅니다. 콘솔의 공개 주소가 https가 아니어서 이벤트 주소를 만들 수 없습니다.",
  "workspace.eventsTitle": "수신 주소",
  "workspace.eventsHint":
    "Slack의 알림이 콘솔과 다른 주소로 들어올 때만 적습니다.",
  "workspace.eventsLabel": "https 주소",
  "workspace.eventsScope": "이 서버의 모든 워크스페이스에 적용됩니다.",
  "workspace.eventsConsole": "콘솔 주소 사용",
  "workspace.eventsChange": "변경",
  "workspace.eventsComputed": "비워 두면 쓰는 주소: {url}",
  "workspace.eventsComputedNone":
    "비워 두면 쓸 주소가 없습니다. 콘솔의 공개 주소(CONSOLE_ORIGIN)가 없거나 https가 아닙니다.",
  "workspace.eventsInvalid":
    "https 주소여야 하고 ?·#·계정 정보는 넣을 수 없습니다. 경로(/werft 등)는 넣을 수 있습니다.",
  "workspace.eventsPreview": "저장하면 Slack에 알려 줄 주소",
  "workspace.eventsPreviewNone":
    "보낼 주소가 없어 새로 설치하는 앱은 이벤트를 받지 못합니다.",
  "workspace.eventsSave": "저장",
  "workspace.eventsClear": "비우기",
  "workspace.eventsSaved": "Slack 알림을 받는 주소를 저장했습니다.",
  "workspace.eventsCleared": "Slack 알림을 받는 주소를 비웠습니다.",
  "workspace.eventsSavedApps":
    "Slack 알림을 받는 주소를 저장하고 앱 {count}개에 새 주소를 보냈습니다.",
  "workspace.eventsClearedApps":
    "Slack 알림을 받는 주소를 비우고 앱 {count}개에 콘솔 주소를 보냈습니다.",
  "workspace.eventsClearedNone":
    "Slack 알림을 받는 주소를 비웠습니다. 보낼 주소가 없어 이미 만든 앱은 예전 주소를 그대로 씁니다.",
  "workspace.eventsResults": "앱별 결과",
  "workspace.eventsUpdated": "보냄",
  "workspace.eventsFailed": "보내지 못함",
  "workspace.eventsSending": "답 기다리는 중",
  "workspace.eventsSendingHint":
    "Slack이 아직 답하지 않았습니다. 결과는 에이전트의 Slack 화면에 나옵니다.",
  "workspace.eventsReinstall":
    "Slack이 새 권한도 함께 받았습니다. 에이전트의 Slack 화면에서 앱을 다시 설치하세요.",
  "workspace.eventsFailedHint":
    "보내지 못한 앱은 예전 주소로 이벤트를 받고, 에이전트의 Slack 화면에 갱신 필요로 표시됩니다.",
  "workspace.eventsRetry": "보내지 못한 앱 다시 보내기",
  "workspace.eventsRetried": "남은 앱에 새 주소를 모두 보냈습니다.",
  "workspace.eventsRetryWaiting":
    "Slack의 답을 기다리는 앱이 있습니다. 결과는 에이전트의 Slack 화면에 나옵니다.",
  "workspace.eventsReason.config_token_inactive":
    "App Configuration Token이 활성 상태가 아닙니다. 토큰을 다시 넣은 뒤 다시 보내세요.",
  "workspace.eventsReason.events_url_unset": "보낼 이벤트 주소가 없습니다.",
  "workspace.eventsReason.slack_refused":
    "Slack이 거절했습니다. 요청이 몰렸을 수 있으니 잠시 뒤 다시 보내세요.",
  "workspace.eventsReason.no_answer": "Slack이 답하지 않았습니다.",
  "workspace.eventsReason.not_found": "이 앱은 더 이상 없습니다.",
  "workspace.webSearch": "웹 검색(WebSearch)",
  "workspace.webSearchLabel": "세션에서 웹 검색 쓰기",
  "workspace.webSearchNote":
    "모델 회사가 검색해 결과만 돌려줍니다. 이 스위치로 에이전트가 주소를 직접 열게 되지는 않습니다.",
  "workspace.webSearchOffNote":
    "새 워크스페이스에서는 꺼져 있습니다. 켜면 이 워크스페이스의 모든 에이전트가 쓸 수 있고, 에이전트마다 따로 끌 수 있습니다.",
  "workspace.webSearchSavedOn":
    "이제부터 세션이 웹 검색을 쓸 수 있습니다. {menu.network}에서 끈 에이전트는 쓰지 않습니다.",
  "workspace.webSearchSavedOff":
    "이제부터 세션은 웹 검색을 쓰지 않습니다. 진행 중인 세션도 다음 모델 요청부터 막힙니다.",
  "workspace.webSearchDomains": "검색 도메인 목록",
  "workspace.webSearchDomainsHint":
    "검색 결과를 좁히는 값입니다. 검색어가 밖으로 나가는 것은 막지 않습니다. 허용 주소와 공개 웹 읽기와는 따로입니다.",
  "workspace.webSearchDomainsNone": "목록 없음(모델이 고름)",
  "workspace.webSearchDomainsAllow": "허용 목록: 이 도메인의 결과만",
  "workspace.webSearchDomainsBlock": "차단 목록: 이 도메인의 결과는 빼기",
  "workspace.webSearchDomainsLabel": "도메인",
  "workspace.webSearchDomainsFieldHint":
    "한 줄에 하나씩, example.com이나 example.com/docs처럼 scheme 없이 적습니다. 하위 도메인도 함께 들어갑니다.",
  "workspace.webSearchDomainsSave": "목록 저장",
  "workspace.webSearchDomainsSaved": "검색 도메인 목록을 저장했습니다.",
  "workspace.webSearchDomainsInvalid":
    "이 줄은 도메인으로 읽을 수 없습니다: {domain}",
  "workspace.webSearchDomainsEmpty":
    "도메인을 하나 이상 적거나 '목록 없음'을 고르세요.",
  "workspace.webSearchDomainsTooMany": "도메인은 {max}개까지 적을 수 있습니다.",
};

export const workspaceEn: Record<keyof typeof workspaceKo, string> = {
  "workspace.name": "Workspace name",
  "workspace.id": "Workspace ID",
  "workspace.idHint": "Used in the API and CLI.",
  "workspace.idCopied": "Copied the workspace ID.",
  "workspace.retention": "Shown period",
  "workspace.retentionDays": "Days shown",
  "workspace.retentionHint":
    "The audit log shows allowed and denied requests for this long. Records are never deleted.",
  "workspace.retentionFoot":
    "At least 30 days. Only the primary owner can change this.",
  "workspace.retentionFloor":
    "The audit log must show at least 30 days. Choose a number from 30 to 3650.",
  "workspace.retentionCeiling":
    "The audit log can show at most {max} days. Choose {max} or fewer.",
  "workspace.retentionWhole":
    "Enter the number of days to show as a whole number.",
  "workspace.retentionSaved": "The audit log shows the last {days} days.",
  "workspace.save": "Save",
  "workspace.channelReading": "Reading range",
  "workspace.channelReadingHint":
    "What it reads goes only to people who can see those posts, and is not stored.",
  "workspace.channelReadingDays": "First reading period",
  "workspace.channelReadingDaysHint":
    "It goes on to earlier posts when it needs more.",
  "workspace.channelReadingPosts": "Posts read at a time",
  "workspace.channelReadingDaysValue": "{count} days",
  "workspace.channelReadingPostsValue": "{count} posts",
  "workspace.channelReadingRange": "Enter a whole number from 1 to {max}.",
  "workspace.channelReadingSaved": "Saved the reading range.",
  "workspace.channelSearch": "Public channel search",
  "workspace.channelSearchLabel": "Public channel search",
  "workspace.channelSearchDescription":
    "Agents also find messages in public channels they haven't joined.",
  "workspace.channelSearchHint":
    "Channels shared with other organizations, guests' messages and channels where the agent is turned off are skipped.",
  "workspace.channelSearchNeeds": "Apps that need approval again: {count}",
  "workspace.channelSearchNeedsHint":
    "{apps}. Slack needs to grant a search permission. Until then they read only the channels they have joined.",
  "workspace.channelSearchSaved": "Saved public channel search.",
  "workspace.switchOn": "On",
  "workspace.switchOff": "Off",
  "workspace.webFetchLabel": "Check the domain with Anthropic before WebFetch",
  "workspace.webFetchHint":
    "Off by default. While on, WebFetch sends the host name to api.anthropic.com before it reads an address, and the worker must reach that host. Where the model connection is not Anthropic or that host is blocked, WebFetch fails while this is on.",
  "workspace.webFetchSavedOn":
    "Sessions that start or resume from now on check the domain with Anthropic before WebFetch.",
  "workspace.webFetchSavedOff":
    "Sessions that start or resume from now on use WebFetch without the Anthropic domain check. The egress allowlist still decides which hosts it can reach.",
  "integrations.sectionNav": "On this page",
  "connection.channels": "Channels",
  "connection.repositories": "Repositories",
  "connection.features": "Features",
  "connection.apps": "Apps",
  "connection.app": "App",
  "connection.recent": "Recent activity",
  "connection.advanced": "Advanced",
  "connection.fewer": "Show fewer",
  "connection.times": "{count} times",
  "workspace.basics": "Basics",
  "workspace.slackCount": "Apps: {count}",
  "workspace.slackNone": "Not connected",
  "workspace.slackOverdue.title":
    "A Slack record deletion is past its deadline",
  "workspace.slackOverdue.agent": "{agent} app · Slack workspace {team}",
  "workspace.slackOverdue.team": "Slack workspace {team}",
  "workspace.slackOverdue.note":
    "{install} · due {date}. Werft retries on its own. If this stays, tell the server's operator.",
  "workspace.slackEmpty": "No token registered yet",
  "workspace.slackEmptyHint":
    "Make an App Configuration Token in Slack and register it here. Then each agent's Slack page can make and install that agent's app.",
  "workspace.slackApps": "Agent apps",
  "workspace.slackAppsList": "Apps",
  "workspace.slackAppsEmpty": "This console has not made a Slack app yet.",
  "workspace.slackAppsApp": "App",
  "workspace.slackAppsState": "Status",
  "workspace.slackAppsUpdated": "Updated",
  "workspace.slackAppsMore": "Details",
  "workspace.slackAppsNoId": "No app ID",
  "workspace.slackAppsNoAgent": "None",
  "workspace.slackAppsConnected": "Connected",
  "workspace.slackAppsNotInstalled": "Not installed",
  "workspace.slackAppsCreating": "Creating",
  "workspace.slackAppsDeleting": "Deleting",
  "workspace.slackAppsAgentDeleted": "Agent deleted",
  "workspace.slackAppsDeleteTitle": "Delete the app of {name}?",
  "workspace.slackAppsTeamChanged":
    "Apps made in Slack workspace {from}: {apps}. The App Configuration Token is now {to}'s. Apps already installed keep working as they are, but none of these can be installed, reinstalled or have its settings changed. If you need to, register a token of {from} again. To move to {to}, delete the app on the agent's Slack page and create it again. Once deleted, that agent can't answer in Slack until the new app is installed.",
  "workspace.slackAppsDeleteWarning":
    "Deletes the app in Slack along with its credentials left in Werft. This can't be undone.",
  "workspace.tokenSubmit": "Register",
  "workspace.tokenStepPaste":
    "Of the two values, copy the Refresh Token (starts with xoxe-1-) and paste it below. Not the Access Token.",
  "workspace.tokenStepGenerate":
    "Under Your App Configuration Tokens, click Generate Token for this Slack workspace.",
  "workspace.tokenStepOpen": "Open {url}.",
  "workspace.tokenReenter": "Re-register token",
  "workspace.tokenUnsetHint":
    "Apps already made keep working. Register a token to make new ones.",
  "workspace.tokenSection": "App creation token",
  "workspace.token": "App Configuration Token",
  "workspace.tokenUnset": "Not registered",
  "workspace.tokenActive": "Verified",
  "workspace.tokenNeedsReentry": "Re-register needed",
  "workspace.tokenNeedsReentryHint":
    "The stored token can no longer be used. Register a new token. No new Slack app can be made until then. Apps already made keep working.",
  "workspace.tokenAdd": "Register token",
  "workspace.tokenReplace": "Replace token",
  "workspace.tokenNew": "Refresh Token",
  "workspace.tokenNewHint":
    "Registering exchanges it with Slack at once, so the pasted value cannot be used again. It is stored encrypted and never shown again. The Slack user who made this token becomes a collaborator on the apps this console makes.",
  "workspace.tokenMissing": "Paste the Refresh Token to register.",
  "workspace.tokenStored": "Registered the App Configuration Token.",
  "workspace.tokenRejected":
    "Slack rejected this token. Check that it is a newly made Refresh Token, not the Access Token.",
  "workspace.danger": "Danger zone",
  "workspace.tokenDelete": "Delete the app creation token",
  "workspace.tokenDeleteHint":
    "No new Slack app can be made. Apps already made and their installs stay as they are.",
  "workspace.tokenDeleteTitle": "Delete the app creation token?",
  "workspace.delete": "Delete",
  "workspace.tokenIssuer": "Issuer {id}",
  "workspace.tokenTeam": "Team {id}",
  "workspace.tokenCheckedAt": "Last check {at}",
  "workspace.tokenRegisteredBy": "Registered by {by}",
  "workspace.tokenVerified":
    "Slack verified the token. Team {team}, issuer {user}.",
  "workspace.tokenIssuerChanged":
    "The issuer changed, so apps made from now on get a new collaborator.",
  "workspace.tokenStoreUnavailable":
    "The secret store is unavailable. Ask the server's operator to check its configuration.",
  "workspace.tokenDeleted": "Deleted the app creation token.",
  "workspace.addressesTitle": "Addresses to register",
  "workspace.addressesHint": "Addresses for a Slack app you made yourself.",
  "workspace.addressRedirect": "Redirect URL",
  "workspace.addressRedirectHint": "Goes in Slack's Redirect URLs field.",
  "workspace.addressEvents": "Events Request URL",
  "workspace.addressEventsHint":
    "Goes in Slack's Request URL field. Put the agent's ID where {agent_id} stands.",
  "workspace.addressCopy": "Copy",
  "workspace.addressCopied": "Address copied.",
  "workspace.addressCopyFailed":
    "Could not copy. Select the address and copy it yourself.",
  "workspace.addressNoConsole":
    "The console's public address (CONSOLE_ORIGIN) is not set, so no address can be made. Ask the operator to set it.",
  "workspace.addressNoHttps":
    "Slack only calls https addresses. The console's public address is not https, so no events address can be made.",
  "workspace.eventsTitle": "Receiving address",
  "workspace.eventsHint":
    "Fill this in only when Slack's notifications come in at another address than the console's.",
  "workspace.eventsLabel": "https address",
  "workspace.eventsScope": "Applies to every workspace on this server.",
  "workspace.eventsConsole": "Uses the console address",
  "workspace.eventsChange": "Change",
  "workspace.eventsComputed": "Used while empty: {url}",
  "workspace.eventsComputedNone":
    "Nothing is used while empty: the console's public address (CONSOLE_ORIGIN) is unset or not https.",
  "workspace.eventsInvalid":
    "Use an https address without ?, # or account details. A path (such as /werft) is fine.",
  "workspace.eventsPreview": "Address Slack is told once saved",
  "workspace.eventsPreviewNone":
    "No address to send, so apps installed from now on get no events.",
  "workspace.eventsSave": "Save",
  "workspace.eventsClear": "Clear",
  "workspace.eventsSaved": "Saved the address for Slack notifications.",
  "workspace.eventsCleared": "Cleared the address for Slack notifications.",
  "workspace.eventsSavedApps":
    "Saved the address for Slack notifications and sent it to {count} apps.",
  "workspace.eventsClearedApps":
    "Cleared the address for Slack notifications and sent {count} apps the console's address.",
  "workspace.eventsClearedNone":
    "Cleared the address for Slack notifications. There is no address to send, so apps made before keep their old one.",
  "workspace.eventsResults": "Result per app",
  "workspace.eventsUpdated": "Sent",
  "workspace.eventsFailed": "Not sent",
  "workspace.eventsSending": "Waiting for Slack",
  "workspace.eventsSendingHint":
    "Slack has not answered yet. The result shows on the agent's Slack page.",
  "workspace.eventsReinstall":
    "Slack took new permissions with it too. Install the app again from the agent's Slack page.",
  "workspace.eventsFailedHint":
    "An app not sent keeps receiving events at its old address and shows “Update needed” on the agent's Slack page.",
  "workspace.eventsRetry": "Send the apps not sent again",
  "workspace.eventsRetried": "Sent the new address to the remaining apps.",
  "workspace.eventsRetryWaiting":
    "Some apps are still waiting for Slack. The result shows on the agent's Slack page.",
  "workspace.eventsReason.config_token_inactive":
    "The App Configuration Token is not active. Enter the token again, then send again.",
  "workspace.eventsReason.events_url_unset":
    "There is no events address to send.",
  "workspace.eventsReason.slack_refused":
    "Slack refused. Requests may have piled up; send again in a moment.",
  "workspace.eventsReason.no_answer": "Slack did not answer.",
  "workspace.eventsReason.not_found": "This app no longer exists.",
  "workspace.webSearch": "Web search (WebSearch)",
  "workspace.webSearchLabel": "Let sessions use web search",
  "workspace.webSearchNote":
    "The model company searches and returns only the results. This switch does not let the agent open addresses itself.",
  "workspace.webSearchOffNote":
    "Off in new workspaces. Turned on, every agent in this workspace can use it, and each agent can be turned off on its own.",
  "workspace.webSearchSavedOn":
    "Sessions can use web search from now on, except agents turned off under their {menu.network}.",
  "workspace.webSearchSavedOff":
    "Sessions no longer use web search. Running sessions are refused from their next model call.",
  "workspace.webSearchDomains": "Search domain list",
  "workspace.webSearchDomainsHint":
    "Narrows search results. It does not keep queries from going out, and it is separate from allowed addresses and public web reads.",
  "workspace.webSearchDomainsNone": "No list (the model chooses)",
  "workspace.webSearchDomainsAllow":
    "Allow list: results from these domains only",
  "workspace.webSearchDomainsBlock":
    "Block list: leave out results from these domains",
  "workspace.webSearchDomainsLabel": "Domains",
  "workspace.webSearchDomainsFieldHint":
    "One per line, without a scheme, such as example.com or example.com/docs. Subdomains are included.",
  "workspace.webSearchDomainsSave": "Save list",
  "workspace.webSearchDomainsSaved": "Search domain list saved.",
  "workspace.webSearchDomainsInvalid": "This line is not a domain: {domain}",
  "workspace.webSearchDomainsEmpty":
    "Enter at least one domain, or choose No list.",
  "workspace.webSearchDomainsTooMany": "Enter at most {max} domains.",
};

export const workspaceJa: Record<keyof typeof workspaceKo, string> = {
  "workspace.name": "ワークスペース名",
  "workspace.id": "ワークスペース ID",
  "workspace.idHint": "API と CLI で使います。",
  "workspace.idCopied": "ワークスペース ID をコピーしました。",
  "workspace.retention": "表示期間",
  "workspace.retentionDays": "表示期間（日）",
  "workspace.retentionHint":
    "監査ログの画面に、許可・拒否されたリクエストをこの期間だけ表示します。記録は削除しません。",
  "workspace.retentionFoot":
    "最短 30 日です。変更できるのはプライマリーオーナーのみです。",
  "workspace.retentionFloor":
    "監査ログの画面には 30 日分以上を表示する必要があります。30〜3650 の数値を入力してください。",
  "workspace.retentionCeiling":
    "監査ログの画面に表示できるのは最長 {max} 日分です。{max} 以下の数値を入力してください。",
  "workspace.retentionWhole":
    "表示期間は小数を使わず、日数の整数で入力してください。",
  "workspace.retentionSaved": "監査ログの画面に {days} 日分を表示します。",
  "workspace.save": "保存",
  "workspace.channelReading": "チャンネルの読み取り範囲",
  "workspace.channelReadingHint":
    "読んだ内容は、その投稿を見られる人にだけ届き、保存されません。",
  "workspace.channelReadingDays": "最初に読む期間",
  "workspace.channelReadingDaysHint":
    "さらに必要なら、その前の投稿も続けて読みます。",
  "workspace.channelReadingPosts": "一度に読む投稿数",
  "workspace.channelReadingDaysValue": "{count}日",
  "workspace.channelReadingPostsValue": "{count}件",
  "workspace.channelReadingRange": "1から{max}までの整数で入力してください。",
  "workspace.channelReadingSaved": "チャンネルの読み取り範囲を保存しました。",
  "workspace.channelSearch": "公開チャンネルの検索",
  "workspace.channelSearchLabel": "公開チャンネルの検索",
  "workspace.channelSearchDescription":
    "参加していない公開チャンネルの投稿も探して答えます。",
  "workspace.channelSearchHint":
    "他の組織と共有しているチャンネル、ゲストの投稿、エージェントをオフにしたチャンネルは検索しません。",
  "workspace.channelSearchNeeds": "再承認が必要なアプリ {count} 件",
  "workspace.channelSearchNeedsHint":
    "{apps}。Slack で検索の権限を追加する必要があります。承認するまでは、参加しているチャンネルだけを読みます。",
  "workspace.channelSearchSaved": "公開チャンネルの検索を保存しました。",
  "workspace.switchOn": "オン",
  "workspace.switchOff": "オフ",
  "workspace.webFetchLabel": "WebFetch の前に Anthropic でドメインを確認",
  "workspace.webFetchHint":
    "既定はオフです。オンにすると、WebFetch はアドレスを読む前に api.anthropic.com にホスト名を問い合わせ、worker からそのホストに接続できる必要があります。モデル接続が Anthropic でない環境や、このホストを遮断している環境では、オンのあいだ WebFetch が失敗します。",
  "workspace.webFetchSavedOn":
    "これから開始または再開するセッションは、WebFetch の前に Anthropic でドメインを確認します。",
  "workspace.webFetchSavedOff":
    "これから開始または再開するセッションは、Anthropic のドメイン確認なしで WebFetch を使います。取得できるホストは引き続き egress 許可リストで決まります。",
  "integrations.sectionNav": "目次",
  "connection.channels": "チャンネル",
  "connection.repositories": "リポジトリ",
  "connection.features": "機能",
  "connection.apps": "アプリ",
  "connection.app": "アプリ",
  "connection.recent": "最近の記録",
  "connection.advanced": "詳細設定",
  "connection.fewer": "簡易表示",
  "connection.times": "{count} 回",
  "workspace.basics": "基本情報",
  "workspace.slackCount": "アプリ {count} 件",
  "workspace.slackNone": "未接続",
  "workspace.slackOverdue.title": "Slack の記録の削除が期限を過ぎています",
  "workspace.slackOverdue.agent":
    "{agent} アプリ · Slack ワークスペース {team}",
  "workspace.slackOverdue.team": "Slack ワークスペース {team}",
  "workspace.slackOverdue.note":
    "{install} · 期限 {date}。Werft が自動で再試行します。表示が残り続ける場合は、サーバーの運用者に知らせてください。",
  "workspace.slackEmpty": "登録されたトークンはまだありません",
  "workspace.slackEmptyHint":
    "Slack で App Configuration Token を作成して登録してください。登録すると、各エージェントの Slack 画面でそのエージェントのアプリを作成してインストールできます。",
  "workspace.slackApps": "エージェントのアプリ",
  "workspace.slackAppsList": "アプリ一覧",
  "workspace.slackAppsEmpty":
    "このコンソールが作った Slack アプリはまだありません。",
  "workspace.slackAppsApp": "アプリ",
  "workspace.slackAppsState": "状態",
  "workspace.slackAppsUpdated": "更新",
  "workspace.slackAppsMore": "詳細",
  "workspace.slackAppsNoId": "アプリ ID なし",
  "workspace.slackAppsNoAgent": "なし",
  "workspace.slackAppsConnected": "接続済み",
  "workspace.slackAppsNotInstalled": "未インストール",
  "workspace.slackAppsCreating": "作成中",
  "workspace.slackAppsDeleting": "削除中",
  "workspace.slackAppsAgentDeleted": "エージェント削除済み",
  "workspace.slackAppsDeleteTitle": "{name}のアプリを削除しますか？",
  "workspace.slackAppsTeamChanged":
    "Slack ワークスペース {from} で作成したアプリ: {apps}。現在の App Configuration Token は {to} のものです。インストール済みのアプリは今のまま動作しますが、インストール、再インストール、設定の変更はできません。必要な場合は {from} のトークンを登録し直してください。{to} に移すには、エージェントの Slack 画面でアプリを削除して作成し直してください。削除すると、新しいアプリをインストールするまでそのエージェントは Slack で応答できません。",
  "workspace.slackAppsDeleteWarning":
    "Slack からアプリを削除し、Werft に残っているアプリの認証情報も削除します。元に戻せません。",
  "workspace.tokenSubmit": "登録",
  "workspace.tokenStepPaste":
    "表示された 2 つの値のうち Refresh Token(xoxe-1- で始まる)をコピーして下に貼り付けます。Access Token ではありません。",
  "workspace.tokenStepGenerate":
    "Your App Configuration Tokens で、この Slack ワークスペースの Generate Token を押します。",
  "workspace.tokenStepOpen": "{url} を開きます。",
  "workspace.tokenReenter": "トークンを再登録",
  "workspace.tokenUnsetHint":
    "作成済みのアプリはそのまま動作します。新しいアプリを作成するにはトークンを登録してください。",
  "workspace.tokenSection": "アプリ作成トークン",
  "workspace.token": "App Configuration Token",
  "workspace.tokenUnset": "未登録",
  "workspace.tokenActive": "確認済み",
  "workspace.tokenNeedsReentry": "再登録が必要",
  "workspace.tokenNeedsReentryHint":
    "保存済みのトークンは使用できません。新しいトークンを登録してください。登録するまで新しい Slack アプリは作成できません。作成済みのアプリはそのまま動作します。",
  "workspace.tokenAdd": "トークンを登録",
  "workspace.tokenReplace": "トークンを置き換え",
  "workspace.tokenNew": "Refresh Token",
  "workspace.tokenNewHint":
    "登録するとすぐに Slack で新しいトークンに交換されるため、貼り付けた値は再利用できません。暗号化して保存し、再表示しません。このトークンを作成した Slack ユーザーが、このコンソールが作成するアプリのコラボレーターになります。",
  "workspace.tokenMissing": "登録するには Refresh Token を貼り付けてください。",
  "workspace.tokenStored": "App Configuration Token を登録しました。",
  "workspace.tokenRejected":
    "Slack がこのトークンを受け付けませんでした。新しく作成した Refresh Token か、Access Token を入れていないか確認してください。",
  "workspace.danger": "危険な操作",
  "workspace.tokenDelete": "アプリ作成トークンを削除",
  "workspace.tokenDeleteHint":
    "新しい Slack アプリを作成できなくなります。作成済みのアプリとインストールはそのままです。",
  "workspace.tokenDeleteTitle": "アプリ作成トークンを削除しますか？",
  "workspace.delete": "削除",
  "workspace.tokenIssuer": "発行者 {id}",
  "workspace.tokenTeam": "チーム {id}",
  "workspace.tokenCheckedAt": "最終確認 {at}",
  "workspace.tokenRegisteredBy": "登録した人 {by}",
  "workspace.tokenVerified":
    "Slack がトークンを確認しました。チーム {team}、発行者 {user}。",
  "workspace.tokenIssuerChanged":
    "発行者が変わったため、今後作成するアプリのコラボレーターも変わります。",
  "workspace.tokenStoreUnavailable":
    "秘密情報ストアを利用できません。サーバーの運用者に設定の確認を依頼してください。",
  "workspace.tokenDeleted": "アプリ作成トークンを削除しました。",
  "workspace.addressesTitle": "アプリに登録するアドレス",
  "workspace.addressesHint": "自分で作った Slack アプリに入れるアドレスです。",
  "workspace.addressRedirect": "Redirect URL",
  "workspace.addressRedirectHint": "Slack の Redirect URLs 欄に入れます。",
  "workspace.addressEvents": "イベントの Request URL",
  "workspace.addressEventsHint":
    "Slack の Request URL 欄に入れます。{agent_id} の部分にはエージェント ID を入れます。",
  "workspace.addressCopy": "コピー",
  "workspace.addressCopied": "アドレスをコピーしました。",
  "workspace.addressCopyFailed":
    "コピーできませんでした。アドレスを選択して、自分でコピーしてください。",
  "workspace.addressNoConsole":
    "コンソールの公開アドレス(CONSOLE_ORIGIN)が設定されていないため、アドレスを作れません。運用者に設定を依頼してください。",
  "workspace.addressNoHttps":
    "Slack は https のアドレスにしか接続しません。コンソールの公開アドレスが https ではないため、イベントのアドレスを作れません。",
  "workspace.eventsTitle": "受信アドレス",
  "workspace.eventsHint":
    "Slack の通知がコンソールとは別のアドレスに届くときだけ入力します。",
  "workspace.eventsLabel": "https アドレス",
  "workspace.eventsScope":
    "このサーバーのすべてのワークスペースに適用されます。",
  "workspace.eventsConsole": "コンソールのアドレスを使用",
  "workspace.eventsChange": "変更",
  "workspace.eventsComputed": "空のときに使うアドレス: {url}",
  "workspace.eventsComputedNone":
    "空のときに使うアドレスがありません。コンソールの公開アドレス(CONSOLE_ORIGIN)が未設定か、https ではありません。",
  "workspace.eventsInvalid":
    "https のアドレスにしてください。?・#・アカウント情報は入れられません。パス(/werft など)は入れられます。",
  "workspace.eventsPreview": "保存すると Slack に知らせるアドレス",
  "workspace.eventsPreviewNone":
    "送るアドレスがないため、これからインストールするアプリはイベントを受け取れません。",
  "workspace.eventsSave": "保存",
  "workspace.eventsClear": "クリア",
  "workspace.eventsSaved": "Slack の通知を受け取るアドレスを保存しました。",
  "workspace.eventsCleared": "Slack の通知を受け取るアドレスをクリアしました。",
  "workspace.eventsSavedApps":
    "Slack の通知を受け取るアドレスを保存し、{count} 個のアプリに新しいアドレスを送りました。",
  "workspace.eventsClearedApps":
    "Slack の通知を受け取るアドレスをクリアし、{count} 個のアプリにコンソールのアドレスを送りました。",
  "workspace.eventsClearedNone":
    "Slack の通知を受け取るアドレスをクリアしました。送るアドレスがないため、作成済みのアプリは前のアドレスのままです。",
  "workspace.eventsResults": "アプリごとの結果",
  "workspace.eventsUpdated": "送信済み",
  "workspace.eventsFailed": "送れませんでした",
  "workspace.eventsSending": "応答待ち",
  "workspace.eventsSendingHint":
    "Slack がまだ応答していません。結果はエージェントの Slack 画面に表示されます。",
  "workspace.eventsReinstall":
    "Slack が新しい権限も一緒に受け取りました。エージェントの Slack 画面からアプリをインストールし直してください。",
  "workspace.eventsFailedHint":
    "送れなかったアプリは前のアドレスでイベントを受け取り、エージェントの Slack 画面に「更新が必要」と表示されます。",
  "workspace.eventsRetry": "送れなかったアプリにもう一度送る",
  "workspace.eventsRetried": "残りのアプリに新しいアドレスをすべて送りました。",
  "workspace.eventsRetryWaiting":
    "Slack の応答を待っているアプリがあります。結果はエージェントの Slack 画面に表示されます。",
  "workspace.eventsReason.config_token_inactive":
    "App Configuration Token が有効ではありません。トークンを入れ直してから、もう一度送ってください。",
  "workspace.eventsReason.events_url_unset":
    "送るイベントのアドレスがありません。",
  "workspace.eventsReason.slack_refused":
    "Slack が拒否しました。リクエストが集中した可能性があるため、少し待ってからもう一度送ってください。",
  "workspace.eventsReason.no_answer": "Slack が応答しませんでした。",
  "workspace.eventsReason.not_found": "このアプリはもうありません。",
  "workspace.webSearch": "Web 検索(WebSearch)",
  "workspace.webSearchLabel": "セッションで Web 検索を使う",
  "workspace.webSearchNote":
    "モデル会社が検索し、結果だけを返します。このスイッチで、エージェントが自分でアドレスを開けるようになるわけではありません。",
  "workspace.webSearchOffNote":
    "新しいワークスペースではオフです。オンにするとこのワークスペースのすべてのエージェントが使え、エージェントごとにオフにできます。",
  "workspace.webSearchSavedOn":
    "これからセッションは Web 検索を使えます。{menu.network}でオフにしたエージェントを除きます。",
  "workspace.webSearchSavedOff":
    "これからセッションは Web 検索を使いません。実行中のセッションも次のモデル呼び出しから拒否されます。",
  "workspace.webSearchDomains": "検索ドメインの一覧",
  "workspace.webSearchDomainsHint":
    "検索結果を絞る値です。検索語が外に出ることは止めません。許可するアドレスや公開 Web の読み取りとは別です。",
  "workspace.webSearchDomainsNone": "一覧なし(モデルが選ぶ)",
  "workspace.webSearchDomainsAllow": "許可一覧: これらのドメインの結果だけ",
  "workspace.webSearchDomainsBlock": "拒否一覧: これらのドメインの結果を除く",
  "workspace.webSearchDomainsLabel": "ドメイン",
  "workspace.webSearchDomainsFieldHint":
    "1 行に 1 つ、example.com や example.com/docs のように scheme なしで書きます。サブドメインも含まれます。",
  "workspace.webSearchDomainsSave": "一覧を保存",
  "workspace.webSearchDomainsSaved": "検索ドメインの一覧を保存しました。",
  "workspace.webSearchDomainsInvalid":
    "この行はドメインとして読めません: {domain}",
  "workspace.webSearchDomainsEmpty":
    "ドメインを 1 つ以上書くか、「一覧なし」を選んでください。",
  "workspace.webSearchDomainsTooMany": "ドメインは {max} 個まで書けます。",
};

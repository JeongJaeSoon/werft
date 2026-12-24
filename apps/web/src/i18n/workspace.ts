export const workspaceKo = {
  "workspace.description": "워크스페이스 전체에 적용되는 설정입니다.",
  "workspace.readOnlyMark": "읽기 전용",
  "workspace.name": "워크스페이스 이름",
  "workspace.nameHint": "콘솔과 알림에 보이는 이름입니다.",
  "workspace.nameFoot": "콘솔에서는 아직 바꿀 수 없습니다.",
  "workspace.id": "워크스페이스 ID",
  "workspace.idHint": "API와 CLI에서 이 워크스페이스를 가리킬 때 씁니다.",
  "workspace.idCopied": "워크스페이스 ID를 복사했습니다.",
  "workspace.retention": "감사 기록 보존 기간",
  "workspace.retentionDays": "보여 줄 기간(일)",
  "workspace.retentionUnit": "일",
  "workspace.retentionHint":
    "감사 기록 화면에 허용·거절한 요청을 이 기간만큼 보여 줍니다. 기록은 지우지 않습니다.",
  "workspace.retentionFoot":
    "30일보다 짧게 할 수 없고, 프라이머리 오너만 바꿀 수 있습니다.",
  "workspace.retentionFloor":
    "감사 기록 화면에는 30일보다 짧게 보여 줄 수 없습니다. 30일 이상(최대 3650일)으로 정하세요.",
  "workspace.retentionCeiling":
    "감사 기록 화면에는 최대 {max}일까지 보여 줄 수 있습니다. {max}일 이하로 정하세요.",
  "workspace.retentionWhole":
    "보여 줄 기간은 소수 없이 일 단위의 정수로 정하세요.",
  "workspace.retentionSaved": "감사 기록 화면에 {days}일치를 보여 줍니다.",
  "workspace.save": "저장",
  "workspace.channelReading": "Slack 채널 읽기",
  "workspace.channelReadingHint":
    "대화에서 부르면 에이전트는 들어가 있는 채널의 지난 글을 읽을 수 있습니다. 읽은 글은 그 글을 볼 수 있는 사람에게만 나가고 저장하지 않습니다. 어드민이 바꿀 수 있습니다.",
  "workspace.channelReadingDays": "처음 읽는 기간(일)",
  "workspace.channelReadingDaysHint":
    "처음에는 이만큼 지난 글까지 읽습니다. 더 필요하면 그 앞의 글을 이어서 읽습니다.",
  "workspace.channelReadingPosts": "한 번에 읽는 글(개)",
  "workspace.channelReadingPostsHint":
    "한 번에 이만큼 읽습니다. 더 필요하면 이어서 읽습니다.",
  "workspace.channelReadingRange": "1부터 {max}까지의 정수로 정하세요.",
  "workspace.channelReadingSaved": "Slack 채널 읽기를 저장했습니다.",
  "workspace.channelSearch": "Slack 채널 검색",
  "workspace.channelSearchLabel": "모든 공개 채널에서 찾기",
  "workspace.channelSearchHint":
    "Slack에서 멘션하거나 DM을 보내면 에이전트가 들어가지 않은 공개 채널의 글도 찾아 답합니다. 끄면 들어가 있는 채널만 읽습니다. 에이전트마다 따로 끌 수도 있습니다.",
  "workspace.channelSearchApproval":
    "이 기능 전에 설치한 Slack 앱은 다시 승인해야 검색합니다. 승인하기 전에도 나머지 기능은 그대로 동작합니다.",
  "workspace.channelSearchSaved": "Slack 채널 검색을 저장했습니다.",
  "workspace.switchOn": "켜짐",
  "workspace.switchOff": "꺼짐",
  "workspace.webFetch": "WebFetch 사전 도메인 확인(Anthropic)",
  "workspace.webFetchLabel": "WebFetch 전에 Anthropic에 도메인 확인하기",
  "workspace.webFetchHint":
    "기본은 꺼짐입니다. 켜면 WebFetch가 주소를 읽기 전에 api.anthropic.com에 호스트 이름을 묻고, worker가 그 주소에 닿아야 합니다. 모델 연결이 Anthropic이 아니거나 이 주소를 막은 설치에서는 켜면 WebFetch가 실패합니다.",
  "workspace.webFetchSavedOn":
    "이제부터 시작하거나 이어지는 세션은 WebFetch 전에 Anthropic에 도메인을 확인합니다.",
  "workspace.webFetchSavedOff":
    "이제부터 시작하거나 이어지는 세션은 Anthropic 도메인 확인 없이 WebFetch를 씁니다. 가져올 수 있는 주소는 egress 허용 목록이 정합니다.",
  "workspace.personalReview": "개인 계정 MCP 결과 검토",
  "workspace.personalReviewLabel":
    "개인 계정으로 얻은 결과는 모두 검토 뒤 올리기",
  "workspace.personalReviewHint":
    "켜면 채널에서 자기 계정으로 연결한 MCP 서버를 쓴 결과는 그 사람이 검토한 뒤에만 스레드에 올라가고, 물음 카드에 [허락]이 없습니다. DM과 나만 보기 세션은 바뀌지 않습니다. 어드민이 바꿀 수 있습니다.",
  "workspace.personalReviewSavedOn":
    "이제 개인 계정으로 얻은 결과는 모두 본인이 검토한 뒤 올라갑니다.",
  "workspace.personalReviewSavedOff":
    "이제 개인 계정으로 얻은 결과에 [허락]을 고를 수 있습니다.",
  "workspace.general": "일반",
  "integrations.nav": "앱 연동",
  "integrations.title": "앱 연동",
  "integrations.tabs": "연동 종류",
  "integrations.sectionNav": "이 쪽의 구역",
  "integrations.tab.slack": "Slack",
  "integrations.tab.github": "GitHub",
  "workspace.basics": "기본 정보",
  "workspace.slackDescription":
    "에이전트를 Slack에서 쓸 수 있게 이 콘솔이 Slack 앱을 만들 때 쓰는 연결입니다. 에이전트마다 앱 설치와 채널은 에이전트의 Slack 탭에서 정합니다.",
  "workspace.slackCardHint":
    "이 콘솔이 계정 연결 앱과 에이전트마다 쓸 Slack 앱을 만듭니다. 앱을 만들려면 Slack의 App Configuration Token이 있어야 합니다.",
  "workspace.slackCount": "앱 {count}개",
  "workspace.slackNone": "연결 없음",
  "workspace.slackOverdue.title": "Slack 기록 삭제가 기한을 지났습니다",
  "workspace.slackOverdue.agent": "{agent} 앱 · Slack 워크스페이스 {team}",
  "workspace.slackOverdue.team": "Slack 워크스페이스 {team}",
  "workspace.slackOverdue.note":
    "{install} · 기한 {date}. Werft가 자동으로 다시 시도합니다. 계속 남아 있으면 서버 운영자에게 알려 주세요.",
  "workspace.slackOverdue.open": "Slack 연결 보기",
  "workspace.slackEmpty": "아직 등록된 토큰이 없습니다",
  "workspace.slackEmptyHint":
    "Slack에서 App Configuration Token을 만들어 등록하세요. 등록하면 에이전트의 Slack 탭에서 그 에이전트의 앱을 만들고 설치할 수 있습니다.",
  "workspace.tokenMenu": "App Configuration Token 메뉴",
  "workspace.slackApps": "자동으로 만든 Slack 앱",
  "workspace.slackAppsList": "앱 목록",
  "workspace.slackAppsHint":
    "여기서는 앱의 상태만 봅니다. 에이전트 앱의 설치, 연결 해제, 삭제는 그 에이전트의 Slack 탭에서 합니다.",
  "workspace.slackAppsNoSecret": "비밀값 없음",
  "workspace.slackAppsEmpty": "이 콘솔이 만든 Slack 앱이 아직 없습니다.",
  "workspace.slackAppsApp": "앱",
  "workspace.slackAppsAgent": "에이전트",
  "workspace.slackAppsState": "상태",
  "workspace.slackAppsUpdated": "갱신",
  "workspace.slackAppsMore": "자세히",
  "workspace.slackAppsLinkApp": "계정 연결 앱",
  "workspace.slackAppsAgentApp": "{name} 앱",
  "workspace.slackAppsNoId": "앱 ID 없음",
  "workspace.slackAppsNoAgent": "없음",
  "workspace.slackAppsConnected": "연결됨",
  "workspace.slackAppsNotInstalled": "설치 전",
  "workspace.slackAppsCreating": "만드는 중",
  "workspace.slackAppsDeleting": "삭제 중",
  "workspace.slackAppsSignIn": "Sign in with Slack",
  "workspace.tokenSubmit": "등록",
  "workspace.tokenStepPaste":
    "만들어진 두 값 중 Refresh Token(xoxe-1-로 시작)을 복사해 아래에 붙여 넣습니다. Access Token이 아닙니다.",
  "workspace.tokenStepGenerate":
    "Your App Configuration Tokens에서 이 Slack 워크스페이스의 Generate Token을 누릅니다.",
  "workspace.tokenStepOpen": "{url}를 엽니다.",
  "workspace.tokenReenter": "토큰 재등록",
  "workspace.tokenUnsetHint":
    "이미 만든 앱은 계속 동작합니다. 새 앱을 만들려면 토큰을 등록하세요.",
  "workspace.tokenSection": "Slack 앱 생성",
  "workspace.tokenSectionHint":
    "이 콘솔이 Slack 앱을 만들 때 쓰는 토큰입니다. 워크스페이스에 하나만 둡니다.",
  "workspace.token": "App Configuration Token",
  "workspace.tokenHint":
    "마지막 토큰 확인은 등록이나 자동 갱신 때 Slack이 토큰을 받은 시각입니다.",
  "workspace.tokenUnset": "등록 안 됨",
  "workspace.tokenActive": "토큰 확인됨",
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
  "workspace.tokenDelete": "App Configuration Token 삭제",
  "workspace.tokenDeleteHint":
    "새 Slack 앱을 만들 수 없게 됩니다. 이미 만든 앱과 설치는 그대로입니다.",
  "workspace.tokenDeleteTitle": "App Configuration Token을 삭제할까요?",
  "workspace.delete": "삭제",
  "workspace.tokenIssuer": "발급자 {id}",
  "workspace.tokenTeam": "팀 {id}",
  "workspace.tokenCheckedAt": "마지막 토큰 확인 {at}",
  "workspace.tokenRegisteredBy": "마지막 등록자 {by}",
  "workspace.tokenVerified":
    "Slack이 토큰을 확인했습니다. 팀 {team}, 발급자 {user}.",
  "workspace.tokenIssuerChanged":
    "발급자가 바뀌어 앞으로 만드는 앱의 협업자도 바뀝니다.",
  "workspace.tokenStoreUnavailable":
    "비밀 저장소를 사용할 수 없습니다. 관리자에게 저장소 설정을 확인해 달라고 요청하세요.",
  "workspace.tokenDeleted": "App Configuration Token을 삭제했습니다.",
  "workspace.addressesTitle": "Slack 앱에 넣을 주소",
  "workspace.addressesHint":
    "콘솔의 공개 주소(CONSOLE_ORIGIN)에서 계산한 주소입니다. 이벤트 입구 주소를 저장했으면 이벤트 주소는 그것을 씁니다. 콘솔이 만드는 앱에는 자동으로 들어가므로, Slack 앱을 직접 만들었을 때만 복사해서 넣으세요.",
  "workspace.addressRedirect": "Sign in with Slack 리디렉션 URL",
  "workspace.addressEvents": "이벤트 요청 URL",
  "workspace.addressEventsHint":
    "에이전트마다 다릅니다. {agent_id} 자리에 에이전트 ID를 넣으세요.",
  "workspace.addressCopy": "복사",
  "workspace.addressCopied": "주소를 복사했습니다.",
  "workspace.addressCopyFailed":
    "복사하지 못했습니다. 칸의 주소를 직접 선택해 복사하세요.",
  "workspace.addressNoConsole":
    "콘솔의 공개 주소(CONSOLE_ORIGIN)가 설정되지 않아 주소를 만들 수 없습니다. 운영자에게 설정을 요청하세요.",
  "workspace.addressNoHttps":
    "Slack은 https 주소만 부릅니다. 콘솔의 공개 주소가 https가 아니어서 이벤트 주소를 만들 수 없습니다.",
  "workspace.eventsTitle": "이벤트 입구 주소",
  "workspace.eventsHint":
    "Slack의 이벤트·버튼 요청이 콘솔과 다른 입구(인터넷 쪽 Ingress, 터널 등)로 들어올 때만 적습니다. 비우면 콘솔의 공개 주소(CONSOLE_ORIGIN)를 씁니다. 이 설치의 모든 워크스페이스에 적용됩니다.",
  "workspace.eventsLabel": "입구의 https 주소 (선택)",
  "workspace.eventsComputed": "비워 두면 쓰는 주소: {url}",
  "workspace.eventsComputedNone":
    "비워 두면 쓸 주소가 없습니다. 콘솔의 공개 주소(CONSOLE_ORIGIN)가 없거나 https가 아닙니다.",
  "workspace.eventsInvalid":
    "https 주소여야 하고 ?·#·계정 정보는 넣을 수 없습니다. 경로(/werft 등)는 넣을 수 있습니다.",
  "workspace.eventsPreview": "저장하면 Slack에 보낼 이벤트 요청 URL",
  "workspace.eventsPreviewNone":
    "보낼 주소가 없어 새로 설치하는 앱은 이벤트를 받지 못합니다.",
  "workspace.eventsSave": "저장",
  "workspace.eventsClear": "비우기",
  "workspace.eventsSaved": "이벤트 입구 주소를 저장했습니다.",
  "workspace.eventsCleared": "이벤트 입구 주소를 비웠습니다.",
  "workspace.eventsSavedApps":
    "이벤트 입구 주소를 저장하고 앱 {count}개에 새 주소를 보냈습니다.",
  "workspace.eventsClearedApps":
    "이벤트 입구 주소를 비우고 앱 {count}개에 콘솔의 공개 주소를 보냈습니다.",
  "workspace.eventsClearedNone":
    "이벤트 입구 주소를 비웠습니다. 보낼 주소가 없어 이미 만든 앱은 예전 주소를 그대로 씁니다.",
  "workspace.eventsResults": "앱별 결과",
  "workspace.eventsUpdated": "보냄",
  "workspace.eventsFailed": "보내지 못함",
  "workspace.eventsSending": "답 기다리는 중",
  "workspace.eventsSendingHint":
    "Slack이 아직 답하지 않았습니다. 결과는 에이전트의 Slack 탭에 나옵니다.",
  "workspace.eventsReinstall":
    "Slack이 새 권한도 함께 받았습니다. 에이전트의 Slack 탭에서 앱을 다시 설치하세요.",
  "workspace.eventsFailedHint":
    "보내지 못한 앱은 예전 주소로 이벤트를 받고, 에이전트의 Slack 탭에 갱신 필요로 표시됩니다.",
  "workspace.eventsRetry": "보내지 못한 앱 다시 보내기",
  "workspace.eventsRetried": "남은 앱에 새 주소를 모두 보냈습니다.",
  "workspace.eventsRetryWaiting":
    "Slack의 답을 기다리는 앱이 있습니다. 결과는 에이전트의 Slack 탭에 나옵니다.",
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
    "모델 제공사가 검색하고 결과를 에이전트에게 돌려줍니다. 에이전트가 주소를 직접 여는 것(WebFetch, curl 등)은 이 스위치와 관계없이 허용 주소 표와 공개 웹 읽기를 따릅니다.",
  "workspace.webSearchOffNote":
    "새 워크스페이스에서는 꺼져 있습니다. 켜면 이 워크스페이스의 모든 에이전트가 쓸 수 있고, 에이전트마다 따로 끌 수 있습니다.",
  "workspace.webSearchSavedOn":
    "이제부터 세션이 웹 검색을 쓸 수 있습니다. 에이전트의 연결 탭에서 끈 에이전트는 쓰지 않습니다.",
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
  "workspace.description": "Settings that apply to the whole workspace.",
  "workspace.readOnlyMark": "Read-only",
  "workspace.name": "Workspace name",
  "workspace.nameHint": "The name shown in the console and in notifications.",
  "workspace.nameFoot": "It can't be changed from the console yet.",
  "workspace.id": "Workspace ID",
  "workspace.idHint":
    "Use this ID to identify the workspace in the API and CLI.",
  "workspace.idCopied": "Copied the workspace ID.",
  "workspace.retention": "Audit log retention",
  "workspace.retentionDays": "Show for (days)",
  "workspace.retentionUnit": "days",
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
  "workspace.channelReading": "Slack channel reading",
  "workspace.channelReadingHint":
    "Called in a conversation, an agent can read past posts of the channels it is in. What it reads goes only to people who can see those posts, and is not stored. Admins can change this.",
  "workspace.channelReadingDays": "Days to read first",
  "workspace.channelReadingDaysHint":
    "It first reads posts this many days back, and goes on to earlier ones when it needs more.",
  "workspace.channelReadingPosts": "Posts to read at a time",
  "workspace.channelReadingPostsHint":
    "It reads this many at once, and goes on when it needs more.",
  "workspace.channelReadingRange": "Enter a whole number from 1 to {max}.",
  "workspace.channelReadingSaved": "Saved Slack channel reading.",
  "workspace.channelSearch": "Slack channel search",
  "workspace.channelSearchLabel": "Search every public channel",
  "workspace.channelSearchHint":
    "Mentioned or sent a DM in Slack, an agent also finds posts in public channels it is not in. While off, agents read only the channels they are in. It can also be turned off for one agent.",
  "workspace.channelSearchApproval":
    "A Slack app installed before this feature searches once it is approved again. Everything else works as before until then.",
  "workspace.channelSearchSaved": "Saved Slack channel search.",
  "workspace.switchOn": "On",
  "workspace.switchOff": "Off",
  "workspace.webFetch": "WebFetch domain pre-check (Anthropic)",
  "workspace.webFetchLabel": "Check the domain with Anthropic before WebFetch",
  "workspace.webFetchHint":
    "Off by default. While on, WebFetch sends the host name to api.anthropic.com before it reads an address, and the worker must reach that host. Where the model connection is not Anthropic or that host is blocked, WebFetch fails while this is on.",
  "workspace.webFetchSavedOn":
    "Sessions that start or resume from now on check the domain with Anthropic before WebFetch.",
  "workspace.webFetchSavedOff":
    "Sessions that start or resume from now on use WebFetch without the Anthropic domain check. The egress allowlist still decides which hosts it can reach.",
  "workspace.personalReview": "Review of personal account MCP results",
  "workspace.personalReviewLabel":
    "Review every personal account result before posting",
  "workspace.personalReviewHint":
    "While on, a result from an MCP server someone connected with their own account in a channel is posted to the thread only after they review it, and the question card no longer offers [Allow]. DMs and sessions only they can see are not affected. An admin can change this.",
  "workspace.personalReviewSavedOn":
    "Every personal account result is now reviewed by its owner before it is posted.",
  "workspace.personalReviewSavedOff":
    "People can now choose [Allow] for their personal account results.",
  "workspace.general": "General",
  "integrations.nav": "App integrations",
  "integrations.title": "App integrations",
  "integrations.tabs": "Integration types",
  "integrations.sectionNav": "On this page",
  "integrations.tab.slack": "Slack",
  "integrations.tab.github": "GitHub",
  "workspace.basics": "Basics",
  "workspace.slackDescription":
    "The Slack connection this console uses to make Slack apps, so agents can be used from Slack. Each agent's app install and channels are set in its own Slack tab.",
  "workspace.slackCardHint":
    "This console makes the account linking app and a Slack app for each agent. Making them takes a Slack App Configuration Token.",
  "workspace.slackCount": "Apps: {count}",
  "workspace.slackNone": "Not connected",
  "workspace.slackOverdue.title":
    "A Slack record deletion is past its deadline",
  "workspace.slackOverdue.agent": "{agent} app · Slack workspace {team}",
  "workspace.slackOverdue.team": "Slack workspace {team}",
  "workspace.slackOverdue.note":
    "{install} · due {date}. Werft retries on its own. If this stays, tell whoever runs the server.",
  "workspace.slackOverdue.open": "Open the Slack connection",
  "workspace.slackEmpty": "No token registered yet",
  "workspace.slackEmptyHint":
    "Make an App Configuration Token in Slack and register it here. Then each agent's Slack tab can make and install that agent's app.",
  "workspace.tokenMenu": "App Configuration Token menu",
  "workspace.slackApps": "Slack apps made here",
  "workspace.slackAppsList": "Apps",
  "workspace.slackAppsHint":
    "This page only shows each app's state. Install, disconnect and delete an agent app in that agent's Slack tab.",
  "workspace.slackAppsNoSecret": "No secret",
  "workspace.slackAppsEmpty": "This console has not made a Slack app yet.",
  "workspace.slackAppsApp": "App",
  "workspace.slackAppsAgent": "Agent",
  "workspace.slackAppsState": "Status",
  "workspace.slackAppsUpdated": "Updated",
  "workspace.slackAppsMore": "Details",
  "workspace.slackAppsLinkApp": "Account linking app",
  "workspace.slackAppsAgentApp": "{name} app",
  "workspace.slackAppsNoId": "No app ID",
  "workspace.slackAppsNoAgent": "None",
  "workspace.slackAppsConnected": "Connected",
  "workspace.slackAppsNotInstalled": "Not installed",
  "workspace.slackAppsCreating": "Creating",
  "workspace.slackAppsDeleting": "Deleting",
  "workspace.slackAppsSignIn": "Sign in with Slack",
  "workspace.tokenSubmit": "Register",
  "workspace.tokenStepPaste":
    "Of the two values, copy the Refresh Token (starts with xoxe-1-) and paste it below. Not the Access Token.",
  "workspace.tokenStepGenerate":
    "Under Your App Configuration Tokens, click Generate Token for this Slack workspace.",
  "workspace.tokenStepOpen": "Open {url}.",
  "workspace.tokenReenter": "Re-register token",
  "workspace.tokenUnsetHint":
    "Apps already made keep working. Register a token to make new ones.",
  "workspace.tokenSection": "Slack app creation",
  "workspace.tokenSectionHint":
    "The token this console uses to create Slack apps. A workspace holds one.",
  "workspace.token": "App Configuration Token",
  "workspace.tokenHint":
    "Last token check is when Slack last accepted the token, on registering or an automatic refresh.",
  "workspace.tokenUnset": "Not registered",
  "workspace.tokenActive": "Token verified",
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
  "workspace.tokenDelete": "Delete App Configuration Token",
  "workspace.tokenDeleteHint":
    "No new Slack app can be made. Apps already made and their installs stay as they are.",
  "workspace.tokenDeleteTitle": "Delete the App Configuration Token?",
  "workspace.delete": "Delete",
  "workspace.tokenIssuer": "Issuer {id}",
  "workspace.tokenTeam": "Team {id}",
  "workspace.tokenCheckedAt": "Last token check {at}",
  "workspace.tokenRegisteredBy": "Last registered by {by}",
  "workspace.tokenVerified":
    "Slack verified the token. Team {team}, issuer {user}.",
  "workspace.tokenIssuerChanged":
    "The issuer changed, so apps made from now on get a new collaborator.",
  "workspace.tokenStoreUnavailable":
    "The secret store is unavailable. Ask an administrator to check its configuration.",
  "workspace.tokenDeleted": "Deleted the App Configuration Token.",
  "workspace.addressesTitle": "Addresses for a Slack app",
  "workspace.addressesHint":
    "Computed from the console's public address (CONSOLE_ORIGIN); the events address uses the events entrance when one is saved. Apps the console makes get them automatically; copy them only for a Slack app you made yourself.",
  "workspace.addressRedirect": "Sign in with Slack redirect URL",
  "workspace.addressEvents": "Events Request URL",
  "workspace.addressEventsHint":
    "One per agent. Put the agent's ID where {agent_id} stands.",
  "workspace.addressCopy": "Copy",
  "workspace.addressCopied": "Address copied.",
  "workspace.addressCopyFailed":
    "Could not copy. Select the address in the field and copy it yourself.",
  "workspace.addressNoConsole":
    "The console's public address (CONSOLE_ORIGIN) is not set, so no address can be made. Ask the operator to set it.",
  "workspace.addressNoHttps":
    "Slack only calls https addresses. The console's public address is not https, so no events address can be made.",
  "workspace.eventsTitle": "Events entrance",
  "workspace.eventsHint":
    "Fill this in only when Slack's event and button requests enter apart from the console (an internet-facing ingress, a tunnel). Empty, the console's public address (CONSOLE_ORIGIN) is used. It applies to every workspace of this installation.",
  "workspace.eventsLabel": "The entrance's https address (optional)",
  "workspace.eventsComputed": "Used while empty: {url}",
  "workspace.eventsComputedNone":
    "Nothing is used while empty: the console's public address (CONSOLE_ORIGIN) is unset or not https.",
  "workspace.eventsInvalid":
    "Use an https address without ?, # or account details. A path (such as /werft) is fine.",
  "workspace.eventsPreview": "Events Request URL Slack is sent once saved",
  "workspace.eventsPreviewNone":
    "No address to send, so apps installed from now on get no events.",
  "workspace.eventsSave": "Save",
  "workspace.eventsClear": "Clear",
  "workspace.eventsSaved": "Saved the events entrance.",
  "workspace.eventsCleared": "Cleared the events entrance.",
  "workspace.eventsSavedApps":
    "Saved the events entrance and sent the new address to {count} apps.",
  "workspace.eventsClearedApps":
    "Cleared the events entrance and sent {count} apps the console's public address.",
  "workspace.eventsClearedNone":
    "Cleared the events entrance. There is no address to send, so apps made before keep their old one.",
  "workspace.eventsResults": "Result per app",
  "workspace.eventsUpdated": "Sent",
  "workspace.eventsFailed": "Not sent",
  "workspace.eventsSending": "Waiting for Slack",
  "workspace.eventsSendingHint":
    "Slack has not answered yet. The result shows on the agent's Slack tab.",
  "workspace.eventsReinstall":
    "Slack took new permissions with it too. Install the app again from the agent's Slack tab.",
  "workspace.eventsFailedHint":
    "An app not sent keeps receiving events at its old address and shows “Update needed” on the agent's Slack tab.",
  "workspace.eventsRetry": "Send the apps not sent again",
  "workspace.eventsRetried": "Sent the new address to the remaining apps.",
  "workspace.eventsRetryWaiting":
    "Some apps are still waiting for Slack. The result shows on the agent's Slack tab.",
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
    "The model provider searches and returns the results to the agent. Addresses the agent opens itself (WebFetch, curl and so on) follow the allowed-address table and public web reading, whatever this switch says.",
  "workspace.webSearchOffNote":
    "Off in new workspaces. Turned on, every agent in this workspace can use it, and each agent can be turned off on its own.",
  "workspace.webSearchSavedOn":
    "Sessions can use web search from now on, except agents turned off in their Connections tab.",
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
  "workspace.description": "ワークスペース全体に適用される設定です。",
  "workspace.readOnlyMark": "読み取り専用",
  "workspace.name": "ワークスペース名",
  "workspace.nameHint": "コンソールと通知に表示される名前です。",
  "workspace.nameFoot": "コンソールからはまだ変更できません。",
  "workspace.id": "ワークスペース ID",
  "workspace.idHint": "API や CLI でこのワークスペースを指すときに使います。",
  "workspace.idCopied": "ワークスペース ID をコピーしました。",
  "workspace.retention": "監査ログの保存期間",
  "workspace.retentionDays": "表示日数",
  "workspace.retentionUnit": "日",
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
  "workspace.channelReading": "Slack チャンネルの読み取り",
  "workspace.channelReadingHint":
    "会話で呼ばれたエージェントは、参加しているチャンネルの過去の投稿を読めます。読んだ内容は、その投稿を見られる人にだけ届き、保存されません。管理者が変更できます。",
  "workspace.channelReadingDays": "最初に読む日数",
  "workspace.channelReadingDaysHint":
    "最初はこの日数分の投稿を読みます。さらに必要なら、その前の投稿を続けて読みます。",
  "workspace.channelReadingPosts": "一度に読む投稿数",
  "workspace.channelReadingPostsHint":
    "一度にこの数だけ読みます。さらに必要なら続けて読みます。",
  "workspace.channelReadingRange": "1から{max}までの整数で入力してください。",
  "workspace.channelReadingSaved": "Slack チャンネルの読み取りを保存しました。",
  "workspace.channelSearch": "Slack チャンネルの検索",
  "workspace.channelSearchLabel": "すべての公開チャンネルから探す",
  "workspace.channelSearchHint":
    "Slack でメンションするか DM を送ると、エージェントは参加していない公開チャンネルの投稿も探して答えます。オフにすると、参加しているチャンネルだけを読みます。エージェントごとにオフにすることもできます。",
  "workspace.channelSearchApproval":
    "この機能より前にインストールした Slack アプリは、再承認すると検索できます。承認前でも、ほかの機能はそのまま使えます。",
  "workspace.channelSearchSaved": "Slack チャンネルの検索を保存しました。",
  "workspace.switchOn": "オン",
  "workspace.switchOff": "オフ",
  "workspace.webFetch": "WebFetch の事前ドメイン確認(Anthropic)",
  "workspace.webFetchLabel": "WebFetch の前に Anthropic でドメインを確認",
  "workspace.webFetchHint":
    "既定はオフです。オンにすると、WebFetch はアドレスを読む前に api.anthropic.com にホスト名を問い合わせ、worker からそのホストに接続できる必要があります。モデル接続が Anthropic でない環境や、このホストを遮断している環境では、オンのあいだ WebFetch が失敗します。",
  "workspace.webFetchSavedOn":
    "これから開始または再開するセッションは、WebFetch の前に Anthropic でドメインを確認します。",
  "workspace.webFetchSavedOff":
    "これから開始または再開するセッションは、Anthropic のドメイン確認なしで WebFetch を使います。取得できるホストは引き続き egress 許可リストで決まります。",
  "workspace.personalReview": "個人アカウントの MCP 結果の確認",
  "workspace.personalReviewLabel":
    "個人アカウントで得た結果はすべて確認してから投稿",
  "workspace.personalReviewHint":
    "オンの場合、チャンネルで自分のアカウントを接続した MCP サーバーを使った結果は、本人が確認してからでないとスレッドに投稿されず、質問カードに[許可]が表示されません。DM と自分だけが見られるセッションは変わりません。変更できるのは管理者です。",
  "workspace.personalReviewSavedOn":
    "個人アカウントで得た結果は、すべて本人が確認してから投稿されるようになりました。",
  "workspace.personalReviewSavedOff":
    "個人アカウントで得た結果に[許可]を選べるようになりました。",
  "workspace.general": "一般",
  "integrations.nav": "アプリ連携",
  "integrations.title": "アプリ連携",
  "integrations.tabs": "連携の種類",
  "integrations.sectionNav": "このページの項目",
  "integrations.tab.slack": "Slack",
  "integrations.tab.github": "GitHub",
  "workspace.basics": "基本情報",
  "workspace.slackDescription":
    "エージェントを Slack で使えるように、このコンソールが Slack アプリを作るときに使う連携です。エージェントごとのアプリのインストールとチャンネルは、エージェントの Slack タブで設定します。",
  "workspace.slackCardHint":
    "このコンソールがアカウント連携アプリとエージェントごとの Slack アプリを作成します。作成には Slack の App Configuration Token が必要です。",
  "workspace.slackCount": "アプリ {count} 件",
  "workspace.slackNone": "未接続",
  "workspace.slackOverdue.title": "Slack の記録の削除が期限を過ぎています",
  "workspace.slackOverdue.agent":
    "{agent} アプリ · Slack ワークスペース {team}",
  "workspace.slackOverdue.team": "Slack ワークスペース {team}",
  "workspace.slackOverdue.note":
    "{install} · 期限 {date}。Werft が自動で再試行します。表示が残り続ける場合は、サーバーの運用担当者に知らせてください。",
  "workspace.slackOverdue.open": "Slack の接続を開く",
  "workspace.slackEmpty": "登録されたトークンはまだありません",
  "workspace.slackEmptyHint":
    "Slack で App Configuration Token を作成して登録してください。登録すると、各エージェントの Slack タブでそのエージェントのアプリを作成してインストールできます。",
  "workspace.tokenMenu": "App Configuration Token のメニュー",
  "workspace.slackApps": "自動で作った Slack アプリ",
  "workspace.slackAppsList": "アプリ一覧",
  "workspace.slackAppsHint":
    "ここではアプリの状態だけを確認します。エージェントのアプリのインストール・連携解除・削除は、そのエージェントの Slack タブで行います。",
  "workspace.slackAppsNoSecret": "シークレットなし",
  "workspace.slackAppsEmpty":
    "このコンソールが作った Slack アプリはまだありません。",
  "workspace.slackAppsApp": "アプリ",
  "workspace.slackAppsAgent": "エージェント",
  "workspace.slackAppsState": "状態",
  "workspace.slackAppsUpdated": "更新",
  "workspace.slackAppsMore": "詳細",
  "workspace.slackAppsLinkApp": "アカウント連携アプリ",
  "workspace.slackAppsAgentApp": "{name} アプリ",
  "workspace.slackAppsNoId": "アプリ ID なし",
  "workspace.slackAppsNoAgent": "なし",
  "workspace.slackAppsConnected": "接続済み",
  "workspace.slackAppsNotInstalled": "未インストール",
  "workspace.slackAppsCreating": "作成中",
  "workspace.slackAppsDeleting": "削除中",
  "workspace.slackAppsSignIn": "Sign in with Slack",
  "workspace.tokenSubmit": "登録",
  "workspace.tokenStepPaste":
    "表示された 2 つの値のうち Refresh Token(xoxe-1- で始まる)をコピーして下に貼り付けます。Access Token ではありません。",
  "workspace.tokenStepGenerate":
    "Your App Configuration Tokens で、この Slack ワークスペースの Generate Token を押します。",
  "workspace.tokenStepOpen": "{url} を開きます。",
  "workspace.tokenReenter": "トークンを再登録",
  "workspace.tokenUnsetHint":
    "作成済みのアプリはそのまま動作します。新しいアプリを作成するにはトークンを登録してください。",
  "workspace.tokenSection": "Slack アプリの作成",
  "workspace.tokenSectionHint":
    "このコンソールが Slack アプリを作るときに使うトークンです。ワークスペースに 1 つだけ置きます。",
  "workspace.token": "App Configuration Token",
  "workspace.tokenHint":
    "最終トークン確認は、登録または自動更新で Slack がトークンを受け付けた日時です。",
  "workspace.tokenUnset": "未登録",
  "workspace.tokenActive": "トークン確認済み",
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
  "workspace.tokenDelete": "App Configuration Token を削除",
  "workspace.tokenDeleteHint":
    "新しい Slack アプリを作成できなくなります。作成済みのアプリとインストールはそのままです。",
  "workspace.tokenDeleteTitle": "App Configuration Token を削除しますか?",
  "workspace.delete": "削除",
  "workspace.tokenIssuer": "発行者 {id}",
  "workspace.tokenTeam": "チーム {id}",
  "workspace.tokenCheckedAt": "最終トークン確認 {at}",
  "workspace.tokenRegisteredBy": "最終登録者 {by}",
  "workspace.tokenVerified":
    "Slack がトークンを確認しました。チーム {team}、発行者 {user}。",
  "workspace.tokenIssuerChanged":
    "発行者が変わったため、今後作成するアプリのコラボレーターも変わります。",
  "workspace.tokenStoreUnavailable":
    "秘密情報ストアを利用できません。管理者に設定の確認を依頼してください。",
  "workspace.tokenDeleted": "App Configuration Token を削除しました。",
  "workspace.addressesTitle": "Slack アプリに入れるアドレス",
  "workspace.addressesHint":
    "コンソールの公開アドレス(CONSOLE_ORIGIN)から計算したアドレスです。イベントの入口アドレスを保存していれば、イベントのアドレスはそれを使います。コンソールが作るアプリには自動で入ります。Slack アプリを自分で作った場合だけ、コピーして入れてください。",
  "workspace.addressRedirect": "Sign in with Slack のリダイレクト URL",
  "workspace.addressEvents": "イベントのリクエスト URL",
  "workspace.addressEventsHint":
    "エージェントごとに異なります。{agent_id} の部分にエージェント ID を入れてください。",
  "workspace.addressCopy": "コピー",
  "workspace.addressCopied": "アドレスをコピーしました。",
  "workspace.addressCopyFailed":
    "コピーできませんでした。欄のアドレスを選択して、自分でコピーしてください。",
  "workspace.addressNoConsole":
    "コンソールの公開アドレス(CONSOLE_ORIGIN)が設定されていないため、アドレスを作れません。運用者に設定を依頼してください。",
  "workspace.addressNoHttps":
    "Slack は https のアドレスにしか接続しません。コンソールの公開アドレスが https ではないため、イベントのアドレスを作れません。",
  "workspace.eventsTitle": "イベントの入口アドレス",
  "workspace.eventsHint":
    "Slack のイベント・ボタンのリクエストがコンソールとは別の入口(インターネット側の Ingress、トンネルなど)から入るときだけ入力します。空のままならコンソールの公開アドレス(CONSOLE_ORIGIN)を使います。このインストールのすべてのワークスペースに適用されます。",
  "workspace.eventsLabel": "入口の https アドレス(任意)",
  "workspace.eventsComputed": "空のときに使うアドレス: {url}",
  "workspace.eventsComputedNone":
    "空のときに使うアドレスがありません。コンソールの公開アドレス(CONSOLE_ORIGIN)が未設定か、https ではありません。",
  "workspace.eventsInvalid":
    "https のアドレスにしてください。?・#・アカウント情報は入れられません。パス(/werft など)は入れられます。",
  "workspace.eventsPreview": "保存すると Slack に送るイベントのリクエスト URL",
  "workspace.eventsPreviewNone":
    "送るアドレスがないため、これからインストールするアプリはイベントを受け取れません。",
  "workspace.eventsSave": "保存",
  "workspace.eventsClear": "クリア",
  "workspace.eventsSaved": "イベントの入口アドレスを保存しました。",
  "workspace.eventsCleared": "イベントの入口アドレスをクリアしました。",
  "workspace.eventsSavedApps":
    "イベントの入口アドレスを保存し、{count} 個のアプリに新しいアドレスを送りました。",
  "workspace.eventsClearedApps":
    "イベントの入口アドレスをクリアし、{count} 個のアプリにコンソールの公開アドレスを送りました。",
  "workspace.eventsClearedNone":
    "イベントの入口アドレスをクリアしました。送るアドレスがないため、作成済みのアプリは前のアドレスのままです。",
  "workspace.eventsResults": "アプリごとの結果",
  "workspace.eventsUpdated": "送信済み",
  "workspace.eventsFailed": "送れませんでした",
  "workspace.eventsSending": "応答待ち",
  "workspace.eventsSendingHint":
    "Slack がまだ応答していません。結果はエージェントの Slack タブに表示されます。",
  "workspace.eventsReinstall":
    "Slack が新しい権限も一緒に受け取りました。エージェントの Slack タブからアプリをインストールし直してください。",
  "workspace.eventsFailedHint":
    "送れなかったアプリは前のアドレスでイベントを受け取り、エージェントの Slack タブに「更新が必要」と表示されます。",
  "workspace.eventsRetry": "送れなかったアプリにもう一度送る",
  "workspace.eventsRetried": "残りのアプリに新しいアドレスをすべて送りました。",
  "workspace.eventsRetryWaiting":
    "Slack の応答を待っているアプリがあります。結果はエージェントの Slack タブに表示されます。",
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
    "モデル提供元が検索し、結果をエージェントに返します。エージェントが自分でアドレスを開くこと（WebFetch、curl など）は、このスイッチと関係なく、許可するアドレスの表と公開 Web の読み取りに従います。",
  "workspace.webSearchOffNote":
    "新しいワークスペースではオフです。オンにするとこのワークスペースのすべてのエージェントが使え、エージェントごとにオフにできます。",
  "workspace.webSearchSavedOn":
    "これからセッションは Web 検索を使えます。エージェントの接続タブでオフにしたエージェントを除きます。",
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

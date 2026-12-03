export const agentsKo = {
  "agents.title": "에이전트",
  "agents.new": "새 에이전트",
  "agents.intro":
    "에이전트는 카드·릴리스·관리자를 가진 작업자입니다. 관리자는 그 에이전트 세션의 요청에 답합니다.",
  "agents.column.name": "이름",
  "agents.column.engine": "엔진",
  "agents.column.channels": "연결 채널",
  "agents.column.running": "실행 중인 세션",
  "agents.channel.slack": "Slack",
  "agents.channel.github": "GitHub",
  "agents.column.state": "상태",
  "agents.slackActionShort": "Slack 조치 필요",
  "agents.listWithheld":
    "전체 에이전트 목록은 오너와 어드민만 봅니다. 새 에이전트를 만들면 아래 '내가 관리하는 에이전트'에 나옵니다.",
  "agent.notFound.title": "에이전트를 찾을 수 없습니다",
  "agent.notFound.body":
    "지워졌거나, 주소가 틀렸거나, 볼 수 없는 에이전트입니다.",
  "agent.notFound.back": "에이전트 목록으로",
  "agents.empty": "아직 에이전트가 없습니다.",
  "agents.search": "이름이나 식별자로 찾기",
  "agents.noMatch": "검색어에 맞는 에이전트가 없습니다",
  "agents.noMatchHint": "다른 이름이나 식별자로 찾아 보세요.",
  "agents.clearSearch": "검색어 지우기",
  "agents.shown": "{count}개 표시",
  "agents.tabs.label": "보여 줄 에이전트",
  "agents.tabs.all": "전체",
  "agents.tabs.administered": "관리하는 에이전트",
  "agents.cards.credentials": "자격 증명",
  "agents.cards.credentialsNone": "필요 없음",
  "agents.cards.credentialsMissing": "연결 필요 {count}개",
  "agents.cards.credentialsBound": "연결됨 {count}개",
  "agents.cards.unavailable": "불러오지 못함",
  "agents.slackAction": "Slack 조치 필요: {reason}",
  "agents.slackAction.events_failed": "이벤트 주소 등록 실패",
  "agents.slackAction.events_unverified": "이벤트 주소 확인 대기",
  "agents.slackAction.install": "앱 설치 대기",
  "agents.slackAction.reinstall": "다시 설치 필요",
  "agents.slackAction.home_unset": "홈 채널 지정 필요",
  "agents.slackAction.channel_pending": "채널 승인 대기",
  "agents.state.draft": "미게시",
  "agents.state.published": "게시됨",
  "agents.state.released": "릴리스",
  "agents.status.active": "활성",
  "agents.status.paused": "일시 정지",
  "agents.status.archived": "보관됨",
  "agents.newTitle": "새 에이전트",
  "agents.newIntro":
    "네 단계로 만듭니다. '하는 일'에서 저장한 뒤 미리 써 보고, 게시하면 담당 팀이 씁니다. 게시하기 전에는 관리자만 이 에이전트를 봅니다.",
  "agents.name": "이름",
  "agents.slug": "식별자",
  "agents.description": "설명",
  "agents.descriptionOptional": "설명 (선택)",
  "agents.descriptionHint":
    "목록과 상세 화면에 보입니다. 모델에게는 전해지지 않습니다.",
  "agents.slugHint":
    "영문 소문자·숫자·하이픈(-). 워크스페이스에서 겹칠 수 없고, 저장한 뒤에는 바꿀 수 없습니다.",
  "agents.slugFromName": "이름에서: {slug}",
  "agents.slugLocked": "저장해 식별자는 더 바꿀 수 없습니다",
  "agents.slugTaken":
    "이 식별자는 다른 에이전트가 이미 씁니다. '이름' 단계로 돌아가 식별자를 바꾸세요.",
  "agents.flow.label": "에이전트 만들기 단계",
  "agents.flow.name": "이름",
  "agents.flow.job": "하는 일",
  "agents.flow.next": "다음",
  "agents.flow.jobIntro":
    "에이전트가 쓸 모델 연결과 모델을 정합니다. 저장하면 이 연결로 첫 릴리스가 만들어지고, 게시하기 전에 미리 써 볼 수 있습니다. 동작 지시는 저장소의 CLAUDE.md나 AGENTS.md에 적습니다.",
  "agents.flow.saveNext": "저장하고 미리 써 보기",
  "agents.flow.saving": "저장하는 중…",
  "agents.flow.releaseFailed":
    "에이전트는 저장했지만 첫 릴리스를 만들지 못했습니다: {reason}. 저장을 다시 누르면 같은 에이전트를 고쳐 다시 시도합니다.",
  "agents.flow.later": "나중에 하기",
  "agents.flow.done":
    "{name}을(를) 게시했습니다. 이제 담당 팀 {team}이(가) 이 에이전트를 씁니다.",
  "agents.flow.leaveTitle": "저장하지 않고 나갈까요?",
  "agents.flow.leaveConsequence":
    "여기서 쓰고 저장하지 않은 내용은 사라집니다. 남기려면 '저장하고 미리 써 보기'를 누르세요.",
  "agents.flow.leave": "나가기",
  "agents.flow.stay": "계속 쓰기",
  "agents.flow.preview": "미리 써 보기",
  "agents.flow.back": "이전",
  "agents.flow.editSettings": "설정 고치기",
  "agents.flow.publishLater": "나중에 게시",
  "agents.preview.unpublished":
    "아직 게시하지 않았습니다. 이 에이전트의 관리자와 워크스페이스 관리자만 이 에이전트를 봅니다.",
  "agents.preview.empty":
    "메시지를 보내면 미리보기 세션이 시작됩니다. 미리보기 세션은 나만 봅니다.",
  "agents.preview.message": "보낼 메시지",
  "agents.preview.send": "보내기",
  "agents.preview.sending": "보내는 중…",
  "agents.preview.openSession": "세션 열기",
  "agents.preview.needsInput":
    "에이전트가 답을 기다립니다. 세션을 열어 답하세요.",
  "agents.preview.dialogTitle": "미리 써 보기: {release}",
  "agents.preview.dialogDescription":
    "이 릴리스를 켜기 전에 미리보기 세션으로 써 봅니다. 미리보기 세션은 나만 봅니다.",
  "agents.publish.title": "이 에이전트를 게시할까요?",
  "agents.publish.consequence":
    "게시하면 담당 팀 {team}이(가) 이 에이전트를 쓸 수 있습니다.",
  "agents.publish.confirm": "게시",
  "agents.publish.publishing": "게시하는 중…",
  "agents.summary.title": "만드는 에이전트",
  "agents.summary.none": "아직 없음",
  "agents.summary.state": "상태",
  "agents.summary.next.name":
    "다음: 하는 일을 정하고 저장합니다. 저장해도 게시되지 않습니다.",
  "agents.summary.next.job": "다음: 저장한 설정을 미리보기 세션으로 써 봅니다.",
  "agents.summary.next.preview":
    "다음: 게시하면 담당 팀이 이 에이전트를 쓰고, 채널을 연결할 수 있습니다.",
  "agents.summary.next.channels":
    "Slack을 연결하면 채널에서 이 에이전트를 부릅니다. 나중에 에이전트 화면에서 해도 됩니다.",
  "agent.unpublished.title": "아직 게시하지 않았습니다",
  "agent.unpublished.body":
    "이 에이전트의 관리자와 워크스페이스 관리자만 이 에이전트를 봅니다. 미리 써 본 뒤 게시하면 담당 팀이 씁니다.",
  "agent.unpublished.failed":
    "마지막으로 저장한 설정으로 릴리스를 만들지 못했습니다: {reason}. 상세 설정에서 다시 저장하면 미리 써 볼 수 있습니다.",
  "agent.published":
    "게시했습니다. 이제 담당 팀 {team}이(가) 이 에이전트를 씁니다.",
  "agent.releases.preview": "미리 써 보기",
  "agent.releases.previewFor": "미리 써 보기: {release}",
  "agent.draftPending.title": "켜지 않은 변경이 있습니다",
  "agent.draftPending.body":
    "저장만 한 설정은 아직 켜지 않았습니다. 미리 써 본 뒤 아래에서 그 릴리스를 켜세요.",
  "agent.card.saveOnly": "저장만 하고 미리 써 보기",
  "agent.save.savedOnly":
    "저장했습니다 — 버전 {version}. 아직 켜지 않았습니다.",
  "agentCard.language": "답변 언어",
  "agentCard.language.followUser": "사용자 언어 따라가기",
  "agentCard.language.hint":
    "사용자 언어 따라가기는 사용자가 쓴 언어로 답합니다. 언어를 고르면 사용자가 다른 언어로 써도 그 언어로만 답합니다. 새 릴리스부터 적용되고 이미 시작한 세션은 그대로입니다.",
  "agentCard.model": "모델",
  "agentCard.modelHint": "고른 연결이 제공하는 모델 중에서 고릅니다",
  "agent.created":
    "에이전트를 만들었습니다(버전 1). 세션에서 쓰려면 상세 설정에서 모델 연결과 모델을 골라 저장하세요. 저장하면 첫 릴리스가 만들어집니다.",
  "agent.noActive": "없음",
  "agent.releaseLabel": "릴리스 {release} · {connection}",
  "agent.versionLabel": "버전 {version}",
  "agent.versionShort": "v{version}",
  "agent.saved":
    "저장했습니다 — 버전 {version}. 새 세션이 쓰는 값은 바뀌지 않았습니다.",
  "agent.savedExisting":
    "저장했습니다. 같은 카드가 이미 있어(버전 {version}) 새 버전은 생기지 않았습니다.",
  "agent.savedNoChange":
    "저장했습니다. 카드 내용이 같아 새 버전은 생기지 않았습니다.",
  "agent.identitySaved":
    "이름과 설명을 저장했습니다. 바로 반영되고 새 버전은 생기지 않았습니다.",
  "agent.alreadyActive": "이미 활성 릴리스입니다. 바뀐 것은 없습니다.",
  "agent.conflict.title": "다른 곳에서 활성 릴리스를 먼저 바꿨습니다",
  "agent.conflict.body":
    "이 화면을 연 뒤 다른 사람이나 다른 탭에서 활성 릴리스를 바꿨기 때문에 덮어쓰지 않고 멈췄습니다. 최신 상태를 불러와 무엇이 바뀌었는지 확인한 뒤 다시 정하세요.",
  "agent.conflict.reload": "최신 상태 불러오기",
  "agent.conflict.reloaded":
    "보던 화면의 활성 릴리스: {seen}. 지금 활성 릴리스: {now}. 아래 차이를 확인하고 필요하면 다시 활성화하세요.",
  "agent.card.title": "상세 설정",
  "agent.card.intro":
    "이름과 설명은 저장하면 바로 바뀝니다. 실행 설정은 새 버전으로 저장되고, 에이전트가 쓰는 값이 달라지면 릴리스를 만들어 바로 적용합니다.",
  "agent.card.identity": "이름과 설명",
  "agent.card.identityHint":
    "새 버전이나 릴리스 없이 바로 바뀝니다. 이름과 설명은 사람이 보는 값이고 모델에게는 전해지지 않습니다. 맡을 일과 행동 방식은 저장소의 CLAUDE.md나 AGENTS.md에 적으세요.",
  "agent.card.run": "실행 설정",
  "agent.card.runHint":
    "저장하면 새 버전이 생기고, 에이전트가 쓰는 값이 달라지면 릴리스를 만들어 바로 적용합니다. 값이 같으면 릴리스는 만들지 않습니다.",
  "agent.card.save": "저장",
  "agent.card.saving": "저장하는 중…",
  "agent.card.stale":
    "다른 곳에서 카드를 저장해 최신이 버전 {version}입니다. 고치던 내용은 그대로 두었습니다. 이대로 저장하면 이 내용이 다음 버전이 됩니다.",
  "agent.card.takeLatest": "최신 카드 불러오기",
  "agent.save.applied":
    "저장하고 새 세션에 적용했습니다. 카드는 버전 {version}입니다.",
  "agent.save.failed": "저장했지만 적용하지 못했습니다: {reason}",
  "agent.save.failedVersion":
    "저장했습니다 — 버전 {version}. 새 세션에는 적용하지 못했습니다: {reason}",
  "agent.save.superseded":
    "더 나중의 저장이 먼저 적용되어 이 저장은 반영되지 않았습니다. 카드는 저장되어 있습니다.",
  "agent.save.reason.credential_unbound": "자격 증명이 연결되지 않았습니다",
  "agent.save.reason.release_refused":
    "연결이나 저장소 조건을 만족하지 못했습니다",
  "agent.save.reason.retries_exhausted":
    "여러 번 시도했지만 적용하지 못했습니다",
  "agent.save.reason.revision_conflict": "다른 저장과 겹쳐 적용하지 못했습니다",
  "agent.save.reason.release_unreadable":
    "활성 릴리스를 이 판이 읽을 수 없습니다 — 이 판보다 새 판으로 올리거나 다른 릴리스를 활성으로 바꾸세요",
  "agent.save.reason.other": "이유를 알 수 없습니다",
  "agent.effective.title": "새 세션에 적용되는 값",
  "agent.effective.hint":
    "지금 활성 릴리스 기준입니다. 이미 시작한 세션은 시작할 때의 값을 그대로 씁니다.",
  "agent.effective.none": "아직 릴리스가 없어 적용되는 값이 없습니다.",
  "agent.draft.pendingTitle": "적용 대기",
  "agent.draft.failedTitle": "적용 실패",
  "agent.draft.pending":
    "저장했지만 아직 켜지 않은 내용입니다. 다시 시도하면 켜지 않고 저장하니, 미리 써 본 뒤 켜세요.",
  "agent.draft.saved":
    "저장만 한 설정은 아직 켜지 않았습니다. 미리 써 본 뒤 그 릴리스를 켜세요.",
  "agent.draft.retry": "다시 시도",
  "agent.draft.discard": "버리기",
  "agent.draft.done": "적용했습니다.",
  "agent.versions.title": "버전 기록",
  "agent.versions.active": "활성",
  "agent.versions.before": "비교 기준",
  "agent.versions.after": "비교 대상",
  "agent.releases.title": "릴리스",
  "agent.releases.auto":
    "릴리스는 연결이나 카드가 바뀌면 자동으로 만들어집니다.",
  "agent.releases.colVersion": "버전",
  "agent.releases.colStatus": "상태",
  "agent.releases.colBy": "만든 사람",
  "agent.releases.colActivated": "활성화 시각",
  "agent.releases.activePeriod": "{from} ~ {to}",
  "agent.releases.noteNone": "—",
  "agent.releases.instructionsTruncated":
    "지침이 4KB를 넘어 앞부분만 대화 판단에 씁니다. 판단에 쓸 규칙은 파일 앞쪽에 두세요.",
  "agent.releases.instructionsReadFailed":
    "저장소의 지침 파일을 읽지 못해 대화 판단은 고정 기준만 씁니다. 새 릴리스를 만들면 다시 읽습니다.",
  "agent.releases.instructionsRefused":
    "저장소의 지침 파일을 쓸 수 없어 대화 판단은 고정 기준만 씁니다.",
  "agent.releases.colActions": "동작",
  "agent.releases.previous": "이전",
  "agent.releases.never": "활성화 전",
  "agent.releases.byMember": "구성원",
  "agent.releases.emptyBody":
    "연결이나 카드를 바꿔 저장하면 릴리스가 여기에 쌓입니다.",
  "agent.releases.access": "접근 변경",
  "agent.releases.accessNoRelease":
    "저장소와 GitHub 설정 변경입니다. 새 릴리스를 만들지 않습니다.",
  "agent.releases.accessNoReleaseMcp": "새 릴리스를 만들지 않습니다.",
  "agent.releases.rollback": "되돌리기",
  "agent.releases.rollbackFor": "{release}(으)로 되돌리기",
  "agent.releases.rollingBack": "되돌리는 중…",
  "agent.releases.turnOn": "켜기",
  "agent.releases.turnOnFor": "{release} 켜기",
  "agent.releases.turningOn": "켜는 중…",
  "agent.rollback.title": "{release}(으)로 되돌릴까요?",
  "agent.turnOn.title": "{release}을(를) 켤까요?",
  "agent.rollback.content":
    "새 세션이 이 릴리스의 모델·지시·도구로 시작합니다.",
  "agent.rollback.settingsKept": "저장소와 GitHub 설정은 지금 그대로입니다.",
  "agent.rollback.mayRefuse":
    "연결이 꺼졌거나 그 모델이 연결에서 빠졌거나, 자격 증명이 연결되지 않았으면 거절되고 지금 설정이 유지됩니다.",
  "agent.rollback.kept": "되돌리지 않았습니다. 지금 설정이 유지됩니다.",
  "agent.rollback.unknown":
    "{release}(으)로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고 상태도 다시 읽지 못했습니다. 릴리스 목록에서 활성 릴리스를 확인하세요.",
  "agent.rollback.movedMeanwhile":
    "{release}(으)로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고, 그 사이 활성 릴리스가 다른 릴리스로 바뀌었습니다. 릴리스 목록에서 지금 활성 릴리스를 확인하세요.",
  "agent.rolledBack": "{release}(으)로 되돌렸습니다.",
  "agent.turnedOn": "{release}을(를) 켰습니다.",
  "agent.turnedOn.unchecked":
    "{release}을(를) 켰습니다. 켠 뒤 설정을 다시 읽지 못해 결과는 확인하지 못했습니다.",
  "agent.rolledBack.unchecked":
    "{release}(으)로 되돌렸습니다. 되돌린 뒤 설정을 다시 읽지 못해 결과는 확인하지 못했습니다.",
  "agent.releases.empty": "아직 릴리스가 없습니다.",
  "agent.releases.unreadable":
    "이 판이 읽을 수 없는 릴리스 {release}가 있습니다. 더 새 판이 만든 릴리스라 목록에 보이지 않고, 활성으로 바꾸거나 세션을 시작할 수 없습니다.",
  "agent.releases.unreadableActive":
    "활성 릴리스 {release}를 이 판이 읽을 수 없어 세션을 시작할 수 없습니다. 이 판보다 새 판으로 올리거나 다른 릴리스를 활성으로 바꾸세요.",
  "release.copyId": "릴리스 ID 복사",
  "newSession.releaseUnreadable":
    "릴리스 {release}를 이 판이 읽을 수 없어 세션을 시작하지 못했습니다. 이 판보다 새 판으로 올리거나 다른 릴리스를 활성으로 바꾸세요.",
  "agent.releases.active": "활성",
  "agent.releases.byUnknown": "작성자 정보 없음",
  "agent.releases.changesFirst": "첫 릴리스",
  "agent.releases.changesNone": "직전 릴리스와 같음",
  "agent.releases.changesSummary": "바뀐 것: {areas}",
  "agent.releases.changesTitle": "{release}에서 바뀐 것",
  "agent.releases.changesAgainst":
    "직전 릴리스 {previous}와 비교 · {by} · {at}",
  "agent.releases.area.repositories": "허용 저장소",
  "agent.releases.area.model": "모델",
  "agent.releases.area.tools": "도구·MCP",
  "agent.releases.area.settings": "설정 값",
  "agent.releases.area.secrets": "자격 증명",
  "agent.releases.field.repositories": "허용 저장소",
  "agent.releases.field.model": "모델",
  "agent.releases.field.tools": "쓸 수 있는 도구",
  "agent.releases.field.toolPolicy": "도구별 정책",
  "agent.releases.field.actionsAllow": "허용한 워크플로",
  "agent.releases.field.rules": "카드 규칙",
  "agent.releases.field.language": "카드 언어",
  "agent.releases.field.card": "카드의 다른 칸",
  "agent.releases.absent.none": "없음",
  "agent.releases.added": "+ {item}",
  "agent.releases.removed": "− {item}",
  "agent.releases.valueChange": "{before} → {after}",
  "agent.releases.changed": "변경됨",
  "agent.releases.changesClose": "닫기",
  "agent.releases.secretsHidden":
    "자격 증명은 값을 보이지 않고 바뀐 것만 알립니다.",
  "agent.credentials.title": "자격 증명 연결",
  "agent.credentials.intro":
    "위 에이전트 설정이 필요하다고 적은 자격 증명의 이름을 이 에이전트에 연결합니다. 연결되지 않은 이름이 있으면 릴리스를 활성화할 수 없고 새 세션도 시작하지 않습니다. 여기서는 이름만 다루고 값은 다루지 않습니다.",
  "agent.credentials.unboundList": "연결되지 않은 자격",
  "agent.credentials.boundList": "연결된 자격",
  "agent.credentials.neededToActivate": "활성화에 필요 · 연결 안 됨",
  "agent.credentials.namedByCard": "에이전트 설정이 씀 · 연결 안 됨",
  "agent.credentials.empty": "아직 연결된 자격이 없습니다.",
  "agent.credentials.noneNamed":
    "에이전트 설정이 쓰는 자격이 없어 연결할 것이 없습니다.",
  "agent.credentials.running": "실행 중인 세션 {count}개",
  "agent.credentials.bind": "연결",
  "agent.credentials.bindFor": "{name} 연결",
  "agent.credentials.bound": "{name}을(를) 연결했습니다.",
  "agent.credentials.alreadyBound": "{name}은(는) 이미 연결되어 있습니다.",
  "agent.credentials.inUse":
    "이 자격 이름은 이미 다른 곳(에이전트 또는 Slack 앱 연결)에 묶여 있어 쓸 수 없습니다. 다른 이름을 고르세요.",
  "agent.credentials.revoke": "연결 해제",
  "agent.credentials.revokeFor": "{name} 연결 해제",
  "agent.credentials.revokeTitle": "{name}의 연결을 해제할까요?",
  "agent.credentials.revokeConsequence":
    "이 이름을 쓰는 릴리스는 다음 세션부터 시작하지 못하고, 실행 중인 세션도 다음 메시지부터 막힙니다. 원격 MCP 호출은 30초 안에 끊기지만 이미 보낸 호출은 끝까지 실행되니, 값 자체는 외부 서비스에서 폐기하세요.",
  "agent.credentials.revokeRunning":
    "지금 실행 중인 세션이 {count}개 있습니다.",
  "agent.credentials.revoked": "{name}의 연결을 해제했습니다.",
  "agent.unbound.title": "연결되지 않은 자격이 있어 활성화하지 못했습니다",
  "agent.unbound.body":
    "이 릴리스가 쓰는 자격 증명 {names}이(가) 에이전트에 연결되어 있지 않습니다. 자격 증명 연결에서 연결한 뒤 다시 활성화하세요.",
  "agent.unbound.bodyUnnamed":
    "이 릴리스가 쓰는 자격 증명 중 연결되지 않은 것이 있습니다. 자격 증명 연결에서 연결한 뒤 다시 활성화하세요.",
  "agent.unbound.go": "자격 증명 연결로 가기",
  "agent.tabs.label": "에이전트 상세",
  "agent.tabs.overview": "개요",
  "agent.tabs.card": "상세 설정",
  "agent.tabs.release": "릴리스",
  "agent.tabs.admins": "관리자",
  "agent.tabs.toRelease": "릴리스 탭으로",
  "agent.back": "에이전트 목록",
  "agent.delete": "에이전트 삭제",
  "agent.deleteHint":
    "새 세션을 더 받지 않고, Slack 연결과 에이전트 API 키도 함께 끊깁니다. 지난 세션은 그대로 볼 수 있습니다.",
  "agent.deleteTitle": "다음 에이전트를 삭제할까요? {name}",
  "agent.deleteConsequence":
    "되돌릴 수 없습니다. 같은 식별자는 새 에이전트에 다시 쓸 수 있습니다.",
  "agent.panel.none": "없음",
  "agent.card.releasedAt": "릴리스 {at}",
  "agent.overview.notActive":
    "아직 게시하지 않았습니다. 저장한 릴리스를 미리 써 본 뒤 게시하면 담당 팀의 새 세션이 이 에이전트를 씁니다.",
  "agent.overview.newerVersion":
    "최신 버전 {latest}은(는) 아직 쓰이지 않습니다. 새 세션은 버전 {active}(으)로 시작합니다.",
  "agent.overview.upToDate": "새 세션은 최신 버전으로 시작합니다.",
  "agent.newSession": "이 에이전트로 새 세션",
  "agent.newSession.title": "새 세션 시작",
  "agent.newSession.description":
    "활성 릴리스로 세션을 시작하고 세션 화면으로 이동합니다.",
  "agent.newSession.message": "첫 메시지",
  "agent.newSession.messageRequired": "메시지를 입력하세요.",
  "agent.newSession.messageTooLong":
    "메시지가 너무 깁니다. {max}KB(UTF-8) 이하로 줄이세요. 한글은 한 글자가 3바이트입니다.",
  "agent.newSession.cancel": "취소",
  "agent.newSession.submit": "세션 시작",
  "agent.newSession.submitting": "시작하는 중…",
  "agent.newSession.blocked.archived":
    "보관된 에이전트라 세션을 시작할 수 없습니다.",
  "agent.newSession.blocked.paused":
    "일시 정지된 에이전트라 세션을 시작할 수 없습니다.",
  "agent.newSession.blocked.noRelease":
    "게시하기 전에는 세션을 시작할 수 없습니다. 미리 써 본 뒤 게시하면 시작할 수 있습니다.",
  "agent.glance.label": "에이전트 현황",
  "agent.glance.cost": "최근 7일 비용",
  "agent.glance.waiting": "답변 대기",
  "agent.glance.waitingNote": "담당자가 답할 요청",
  "agent.glance.running": "작업 중",
  "agent.glance.runningNote": "지금 실행 중인 세션",
  "agent.glance.countsWithheld": "오너와 어드민만 볼 수 있음",
  "agent.glance.costWithheld": "오너·어드민과 에이전트 관리자만 볼 수 있음",
  "agent.glance.costPartial": "일부 미집계",
  "agent.ready.title": "켜기까지",
  "agent.ready.on": "켜짐",
  "agent.ready.todo": "할 일 있음",
  "agent.ready.stepDone": "(완료)",
  "agent.ready.stepTodo": "(할 일)",
  "agent.ready.credentials": "자격 증명 연결",
  "agent.ready.credentialsNone": "이 카드는 자격 증명이 필요 없습니다.",
  "agent.ready.credentialsBound": "필요한 {count}개를 모두 연결했습니다.",
  "agent.ready.credentialsMissing": "연결이 필요합니다: {names}",
  "agent.ready.credentialsUnknown": "연결 상태를 불러오지 못했습니다.",
  "agent.ready.release": "릴리스",
  "agent.ready.releaseDone": "릴리스 {count}개가 있습니다.",
  "agent.ready.releaseTodo":
    "카드 탭에서 모델 연결과 모델을 골라 저장하면 첫 릴리스가 만들어집니다.",
  "agent.ready.activate": "활성화",
  "agent.ready.notRunnable":
    "에이전트가 {status} 상태라 새 세션이 이 에이전트를 쓰지 않습니다.",
  "agent.sessions.title": "최근 세션",
  "agent.sessions.empty":
    "이 에이전트로 만든 세션 중 볼 수 있는 세션이 없습니다.",
  "agent.sessions.release": "릴리스",
  "agent.sessions.open": "세션 열기: {name}",
  "agent.sessions.all": "모든 세션",
  "agent.card.summaryTitle": "에이전트 카드",
  "agent.card.subActive": "새 세션에 쓰이는 버전입니다. 읽기 전용.",
  "agent.card.subDraft":
    "아직 릴리스를 만들지 않은 최신 버전입니다. 읽기 전용.",
  "agent.card.subReleased":
    "릴리스는 만들었지만 아직 켜지 않은 버전입니다. 읽기 전용.",
  "agent.card.subStopped":
    "활성 릴리스의 버전이지만 에이전트가 {status} 상태라 새 세션은 쓰지 않습니다. 읽기 전용.",
  "agent.card.raw": "카드 원문",
  "agent.card.rawSub": "최신 버전 기준 · 읽기 전용",
  "agent.card.rawSubActive": "릴리스된 버전 기준 · 읽기 전용",
  "agent.card.edit": "상세 설정 편집",
  "agent.card.copy": "복사",
  "agent.card.copied": "복사했습니다",
  "agent.card.copyFailed":
    "복사하지 못했습니다. 원문을 직접 선택해 복사하세요.",
  "diff.caption": "{before} → {after}",
  "diff.added": "추가: ",
  "diff.removed": "삭제: ",
  "diff.same": "두 버전의 카드가 같습니다.",

  "agentAdmins.title": "에이전트 관리자",
  "agentAdmins.intro":
    "담당 팀과 별개로, 여기에 추가한 사람이나 팀이 이 에이전트의 카드·릴리스·자격 증명 연결과 에이전트 키를 관리합니다. 팀을 추가하면 그 팀 구성원 모두가 관리자가 됩니다.",
  "agentAdmins.empty":
    "아직 에이전트 관리자가 없습니다. 워크스페이스 오너와 어드민은 여기에 추가하지 않아도 모든 에이전트를 관리할 수 있습니다.",
  "agentAdmins.person": "사람",
  "agentAdmins.team": "팀",
  "agentAdmins.remove": "빼기",
  "agentAdmins.removeFor": "{name}을(를) 관리자에서 빼기",
  "agentAdmins.removeTitle": "{name}을(를) 관리자에서 뺄까요?",
  "agentAdmins.removeConsequence":
    "관리자로 받은 이 에이전트의 관리 권한이 없어집니다. 다시 관리자로 추가하면 돌아옵니다.",
  "agentAdmins.removeSelfConsequence":
    "나 자신을 빼면 관리 권한을 잃습니다. 내가 속한 팀이 관리자가 아니면 이 에이전트를 더 바꿀 수 없고, 나를 다시 추가할 수도 없습니다.",
  "agentAdmins.pick": "관리자로 추가할 사람이나 팀",
  "agentAdmins.pickPlaceholder": "이름·이메일·팀 이름으로 찾기",
  "agentAdmins.pickPeoplePlaceholder": "이름·이메일로 찾기",
  "agentAdmins.pickLoading": "사람과 팀을 불러오는 중…",
  "agentAdmins.pickMyTeams":
    "내가 속한 팀의 사람만 고를 수 있습니다. 팀을 관리자로 붙이려면 팀 관리 권한이 필요합니다.",
  "agentAdmins.pickEmpty": "맞는 사람이나 팀이 없습니다.",
  "agentAdmins.pickCount": "{count}개가 있습니다.",
  "agentAdmins.alsoManaging": "담당 팀",
  "agentAdmins.alsoManagingNote":
    "담당 팀이기도 합니다. 담당 팀 구성원은 이 줄이 없어도 모두 관리자입니다",
  "agentAdmins.nothingLeft":
    "추가할 수 있는 사람이나 팀이 없습니다. 활성 구성원과 팀이 모두 이미 관리자입니다.",
  "agentAdmins.nothingLeftMyTeams":
    "추가할 수 있는 사람이 없습니다. 내가 속한 팀의 활성 구성원이 모두 이미 관리자입니다.",
  "agentAdmins.since": "{date}부터 관리자",
  "agentAdmins.added": "{name}을(를) 관리자로 추가했습니다.",
  "agentAdmins.removed": "{name}을(를) 관리자에서 뺐습니다.",
  "agentAdmins.mine.title": "내가 관리하는 에이전트",
  "agentAdmins.mine.intro":
    "직접 또는 팀을 통해 관리자로 지정된 에이전트입니다. 열어서 카드와 관리자를 관리합니다.",
  "agentAdmins.mine.empty": "아직 관리자로 지정된 에이전트가 없습니다.",
  "agentAdmins.mine.truncated": "처음 {count}개만 보입니다.",

  "managingTeam.title": "담당 팀",
  "managingTeam.intro":
    "담당 팀 구성원 모두가 이 에이전트를 관리합니다. 담당 팀은 늘 하나이고 바꿀 수만 있으며, 활성 구성원이 한 명 이상 있어야 합니다.",
  "managingTeam.noActiveMember":
    "이 담당 팀에는 활성 구성원이 없어 이 에이전트를 관리할 사람이 없습니다. 팀에 구성원을 추가하세요.",
  "managingTeam.pick": "담당 팀으로 정할 팀",
  "managingTeam.pickPlaceholder": "팀 고르기",
  "managingTeam.change": "바꾸기",
  "managingTeam.holding":
    "보관용으로 만들어진 팀이라 담당 팀으로 고를 수 없습니다. 다른 팀을 고르세요.",
  "managingTeam.saving": "저장하는 중…",
  "managingTeam.audience":
    "담당 팀 밖 사람에게는 이 에이전트가 보이지 않고, 이 에이전트의 세션 가운데 자기 세션과 공유받은 것만 보입니다.",
  "managingTeam.saved": "담당 팀을 {name}(으)로 정했습니다.",
  "managingTeam.notAllowed": "내가 속한 팀만 담당 팀으로 정할 수 있습니다.",
  "managingTeam.noChoices": "담당 팀으로 고를 수 있는 다른 팀이 없습니다.",
  "agent.ownerless.badge": "관리자 없음",
  "agent.ownerless.title": "이 에이전트를 관리할 사람이 없습니다",
  "agent.ownerless.keepsRunning":
    "관리자가 없다는 이유로 새 세션이 막히지는 않습니다. 관리자를 지정해 이 에이전트를 맡을 사람을 정하세요.",
  "agent.ownerless.toAdmins": "관리자 지정하기",
  "agent.noApprover.toAdmins": "관리자 보기",
  "agent.ownerless.takeoverHint":
    "요청자가 비활성화된 기존 세션은 따로 인계해야 할 수 있습니다.",
  "agent.takeovers.title": "인계를 기다리는 세션이 있습니다",
  "agent.takeovers.count": "인계를 기다리는 세션 {count}개",
  "agent.takeovers.since": "{at}부터 대기",
  "agent.takeovers.oldestOnly": "가장 오래 기다린 {shown}개만 보입니다.",
  "agent.takeovers.failed": "인계를 기다리는 세션을 불러오지 못했습니다.",
  "agents.ownerless.alert": "관리자가 없는 에이전트 {count}개",
  "agents.ownerless.alertText":
    "관리자가 없다는 이유로 실행이 막히지는 않습니다. 에이전트마다 관리자를 지정하세요.",
  "agents.ownerless.show": "모아 보기",
  "agents.ownerless.assign": "관리자 지정하기",
  "ownerlessAgents.nav": "관리자 없는 에이전트",
  "ownerlessAgents.title": "관리자 없는 에이전트",
  "ownerlessAgents.description":
    "활성 관리자가 한 명도 없는 에이전트입니다. 관리자가 모두 비활성이거나, 관리자 팀에 활성 구성원이 없거나, 관리자가 아예 없는 경우입니다. 보관된 에이전트는 보이지 않습니다.",
  "ownerlessAgents.empty": "관리자가 없는 에이전트가 없습니다.",
  "ownerlessAgents.emptyHint": "모든 에이전트에 활성 관리자가 있습니다.",
  "ownerlessAgents.reason.no_admin": "관리자 없음",
  "ownerlessAgents.reason.admins_inactive": "관리자 비활성",
  "ownerlessAgents.since": "{at}부터 관리자 없음",
  "ownerlessAgents.sinceUnknown": "시작 시각 확인 중",
  "ownerlessAgents.truncated":
    "가장 오래된 {shown}개만 보입니다. 모두 {count}개입니다.",
  "ownerlessAgents.assign": "관리자 지정",
  "ownerlessAgents.assignFor": "{name}의 관리자 지정",
  "ownerlessAgents.assignDescription":
    "활성 구성원 한 명이나 활성 구성원이 있는 팀을 고르세요. 지정하면 이 에이전트는 목록에서 빠지고 명령 기록이 남습니다.",
  "ownerlessAgents.assigning": "지정하는 중…",
  "ownerlessAgents.assigned": "{agent}의 관리자로 {name}을(를) 지정했습니다.",
  "agents.tabs.ownerless": "관리자 없음",
  "agent.readOnly":
    "이 에이전트의 설정을 볼 수만 있습니다. 바꾸는 것은 담당 팀 구성원과 에이전트 관리자입니다.",
  "agents.flow.team": "담당 팀",
  "agents.flow.teamHint":
    "이 팀의 구성원 모두가 에이전트를 관리합니다. 활성 구성원이 없는 팀은 고를 수 없습니다.",
  "agents.flow.teamRequired": "담당 팀을 고르세요.",
  "agents.flow.teamLocked": "만든 뒤에는 관리자 탭에서 바꿉니다.",
  "agents.flow.noTeam":
    "속한 팀이 없어 에이전트를 만들 수 없습니다. 워크스페이스 어드민에게 팀에 넣어 달라고 요청하세요.",
  "agents.flow.noTeamAdmin":
    "팀이 없어 에이전트를 만들 수 없습니다. 팀 화면에서 먼저 팀을 만드세요.",
  "agents.flow.toTeams": "팀으로",
  "slack.notConnectedReadOnly": "이 에이전트는 Slack에 연결되지 않았습니다.",
  "agents.flow.noConnection": "고른 연결은 이 모델을 제공하지 않습니다",
  "agentCard.connection": "모델 연결",
  "agentCard.connectionPick": "연결을 고르세요",
  "agentCard.connectionGone": "{id} (꺼졌거나 없어진 연결)",
  "agentCard.connectionHint":
    "에이전트가 모델을 부를 연결입니다. 저장하면 이 연결로 새 릴리스가 만들어집니다.",
  "agentCard.connectionNone":
    "켜진 모델 연결이 없습니다. 설치 owner가 설정 > 에이전트 연결 > 모델 연결에서 연결과 모델을 추가해야 합니다.",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch": "{connection} (이 모델을 제공하지 않음)",
  "agent.save.reason.model_not_in_connection":
    "연결이 제공하지 않는 모델입니다",
  "agent.save.reason.connection_unknown": "켜진 연결이 아닙니다",
  "agent.save.reason.runtime_unsupported":
    "이 연결을 돌릴 런타임이 설치에 없습니다",
  "agent.effective.connection": "모델 연결",
  "agent.rollback.connection": "모델 연결: {connection}",
  "agent.releases.field.connection": "모델 연결",
  "agent.releases.absent.workspaceRepositories":
    "워크스페이스가 허용하는 저장소 전체",
  "agent.newSession.blocked.connection":
    "활성 릴리스의 모델 연결이 꺼졌거나 그 모델이 연결에서 빠져 세션을 시작할 수 없습니다. 쓸 수 있는 연결과 모델로 다시 릴리스하세요.",
  "agent.packages.title": "패키지 레지스트리",
  "agent.packages.description":
    "켜면 이 에이전트의 세션이 공개 npm·RubyGems·Go 레지스트리에서 패키지를 받습니다. 끄면 다음 요청부터 거절합니다.",
  "agent.packages.switch": "공개 레지스트리에서 받기",
  "agent.packages.newDefault": "새 에이전트 기본: 꺼짐",
  "agent.packages.on": "켜짐",
  "agent.packages.off": "꺼짐",
};

export const agentsEn: Record<keyof typeof agentsKo, string> = {
  "agents.title": "Agents",
  "agents.new": "New agent",
  "agents.intro":
    "An agent is a worker with a card, a release and admins. Its admins answer the requests from its sessions.",
  "agents.column.name": "Name",
  "agents.column.engine": "Engine",
  "agents.column.channels": "Channels",
  "agents.column.running": "Running sessions",
  "agents.channel.slack": "Slack",
  "agents.channel.github": "GitHub",
  "agents.column.state": "Status",
  "agents.slackActionShort": "Slack needs attention",
  "agents.listWithheld":
    "Only owners and admins can see the full agent list. Agents you create appear under 'Agents I manage' below.",
  "agent.notFound.title": "Agent not found",
  "agent.notFound.body":
    "It was deleted, the address is wrong, or you cannot see it.",
  "agent.notFound.back": "Back to agents",
  "agents.empty": "No agents yet.",
  "agents.search": "Find by name or identifier",
  "agents.noMatch": "No agents match",
  "agents.noMatchHint": "Try another name or identifier.",
  "agents.clearSearch": "Clear search",
  "agents.shown": "{count} shown",
  "agents.tabs.label": "Agents to show",
  "agents.tabs.all": "All",
  "agents.tabs.administered": "Agents I manage",
  "agents.cards.credentials": "Credentials",
  "agents.cards.credentialsNone": "None needed",
  "agents.cards.credentialsMissing": "{count} to connect",
  "agents.cards.credentialsBound": "{count} connected",
  "agents.cards.unavailable": "Could not load",
  "agents.slackAction": "Slack needs attention: {reason}",
  "agents.slackAction.events_failed": "events URL failed",
  "agents.slackAction.events_unverified": "events URL not verified yet",
  "agents.slackAction.install": "app not installed",
  "agents.slackAction.reinstall": "reinstall needed",
  "agents.slackAction.home_unset": "pick a home channel",
  "agents.slackAction.channel_pending": "channel awaiting approval",
  "agents.state.draft": "Unpublished",
  "agents.state.published": "Published",
  "agents.state.released": "Released",
  "agents.status.active": "Active",
  "agents.status.paused": "Paused",
  "agents.status.archived": "Archived",
  "agents.newTitle": "New agent",
  "agents.newIntro":
    "Create an agent in four steps. Save in 'What it does', try it in a preview, then publish it for the responsible team. Until it is published, only admins see it.",
  "agents.name": "Name",
  "agents.slug": "Identifier",
  "agents.description": "Description",
  "agents.descriptionOptional": "Description (optional)",
  "agents.descriptionHint":
    "It shows in the list and on the agent's page; the model does not see it.",
  "agents.slugHint":
    "Lowercase letters, digits and hyphens (-). Unique in the workspace; it cannot be changed once saved.",
  "agents.slugFromName": "From the name: {slug}",
  "agents.slugLocked":
    "The agent is saved, so the identifier can no longer change",
  "agents.slugTaken":
    "Another agent already uses this identifier. Go back to the Name step and change it.",
  "agents.flow.label": "Steps to make an agent",
  "agents.flow.name": "Name",
  "agents.flow.job": "What it does",
  "agents.flow.next": "Next",
  "agents.flow.jobIntro":
    "Choose the model connection and model the agent uses. Saving makes the first release on that connection, which you can try before you publish it. Instructions for how it works go in the repository's CLAUDE.md or AGENTS.md.",
  "agents.flow.saveNext": "Save and preview",
  "agents.flow.saving": "Saving…",
  "agents.flow.releaseFailed":
    "The agent was saved, but its first release could not be made: {reason}. Saving again edits the same agent and tries again.",
  "agents.flow.later": "Do this later",
  "agents.flow.done":
    "{name} is published. The responsible team {team} now uses this agent.",
  "agents.flow.leaveTitle": "Leave without saving?",
  "agents.flow.leaveConsequence":
    "What you typed here and did not save is lost. To keep it, press 'Save and preview'.",
  "agents.flow.leave": "Leave",
  "agents.flow.stay": "Keep editing",
  "agents.flow.preview": "Preview",
  "agents.flow.back": "Back",
  "agents.flow.editSettings": "Change settings",
  "agents.flow.publishLater": "Publish later",
  "agents.preview.unpublished":
    "Not published yet. Only this agent's admins and the workspace's admins see this agent.",
  "agents.preview.empty":
    "Sending a message starts a preview session. Only you see preview sessions.",
  "agents.preview.message": "Message",
  "agents.preview.send": "Send",
  "agents.preview.sending": "Sending…",
  "agents.preview.openSession": "Open session",
  "agents.preview.needsInput":
    "The agent is waiting for an answer. Open the session to answer.",
  "agents.preview.dialogTitle": "Preview: {release}",
  "agents.preview.dialogDescription":
    "Try this release in a preview session before turning it on. Only you see preview sessions.",
  "agents.publish.title": "Publish this agent?",
  "agents.publish.consequence":
    "Once published, the responsible team {team} can use this agent.",
  "agents.publish.confirm": "Publish",
  "agents.publish.publishing": "Publishing…",
  "agents.summary.title": "Agent being made",
  "agents.summary.none": "Not yet",
  "agents.summary.state": "State",
  "agents.summary.next.name":
    "Next: set what it does and save. Saving does not publish it.",
  "agents.summary.next.job":
    "Next: try the saved settings in a preview session.",
  "agents.summary.next.preview":
    "Next: once published, the responsible team uses this agent and channels can be connected.",
  "agents.summary.next.channels":
    "Connect Slack to call this agent from a channel. You can also do it later on the agent's page.",
  "agent.unpublished.title": "Not published yet",
  "agent.unpublished.body":
    "Only this agent's admins and the workspace's admins see this agent. Try it, then publish it for the responsible team.",
  "agent.unpublished.failed":
    "The settings saved last could not be released: {reason}. Save them again in Settings to try the agent.",
  "agent.published":
    "Published. The responsible team {team} now uses this agent.",
  "agent.releases.preview": "Preview",
  "agent.releases.previewFor": "Preview: {release}",
  "agent.draftPending.title": "There are changes not turned on",
  "agent.draftPending.body":
    "Settings that were only saved are not on yet. Try them, then turn that release on below.",
  "agent.card.saveOnly": "Save only and preview",
  "agent.save.savedOnly": "Saved version {version}. It is not on yet.",
  "agentCard.language": "Reply language",
  "agentCard.language.followUser": "Follow the user's language",
  "agentCard.language.hint":
    "Follow the user's language answers in whatever language the person writes. A chosen language is always used, even when the person writes in another one. It applies from the next release; sessions already started keep theirs.",
  "agentCard.model": "Model",
  "agentCard.modelHint": "Choose among the models the chosen connection offers",
  "agent.created":
    "Agent created as version 1. To use it in sessions, choose a model connection and model in Settings and save. Saving makes the first release.",
  "agent.noActive": "None",
  "agent.releaseLabel": "Release {release} · {connection}",
  "agent.versionLabel": "Version {version}",
  "agent.versionShort": "v{version}",
  "agent.saved":
    "Saved as version {version}. The values new sessions run with did not change.",
  "agent.savedExisting":
    "Saved. This card matches version {version}, so no new version was created.",
  "agent.savedNoChange":
    "Saved. Nothing changed, so no new version was created.",
  "agent.identitySaved":
    "Name and description saved. They apply now; no new version was created.",
  "agent.alreadyActive": "That release is already active. Nothing changed.",
  "agent.conflict.title": "Someone else changed the active release first",
  "agent.conflict.body":
    "Someone else, or another tab, changed the active release after this page loaded, so nothing was overwritten. Load the latest state, check what changed, then decide again.",
  "agent.conflict.reload": "Load the latest state",
  "agent.conflict.reloaded":
    "This page showed {seen} as active; it is now {now}. Check the difference below and activate again if you still want to.",
  "agent.card.title": "Settings",
  "agent.card.intro":
    "Name and description change as soon as you save. Run settings are saved as a new version, and when the values the agent runs with change, a release is made and applied at once.",
  "agent.card.identity": "Name and description",
  "agent.card.identityHint":
    "They change at once, with no new version or release. The name and description are for people; the model does not see them. Put what it does and how it behaves in the repository's CLAUDE.md or AGENTS.md.",
  "agent.card.run": "Run settings",
  "agent.card.runHint":
    "Saving creates a new version, and when the values the agent runs with change, a release is made and applied at once. If they are the same, no release is made.",
  "agent.card.save": "Save",
  "agent.card.saving": "Saving…",
  "agent.card.stale":
    "Someone else saved this card; the latest is now version {version}. Your edits are kept, and saving now makes them the next version.",
  "agent.card.takeLatest": "Load the latest card",
  "agent.save.applied":
    "Saved and applied to new sessions. The card is version {version}.",
  "agent.save.failed": "Saved, but it could not be applied: {reason}",
  "agent.save.failedVersion":
    "Saved as version {version}. Not applied to new sessions: {reason}",
  "agent.save.superseded":
    "A later save was applied first, so this one did not take effect. The card is saved.",
  "agent.save.reason.credential_unbound": "a credential is not connected",
  "agent.save.reason.release_refused":
    "the connection or repository conditions are not met",
  "agent.save.reason.retries_exhausted":
    "it was tried several times and could not be applied",
  "agent.save.reason.revision_conflict": "it overlapped with another save",
  "agent.save.reason.release_unreadable":
    "this version can't read the active release — upgrade to a newer version than this one, or activate another release",
  "agent.save.reason.other": "the reason is unknown",
  "agent.effective.title": "Values for new sessions",
  "agent.effective.hint":
    "Read from the active release. Sessions already started keep the values they started with.",
  "agent.effective.none": "There is no release yet, so no values apply.",
  "agent.draft.pendingTitle": "Waiting to apply",
  "agent.draft.failedTitle": "Could not apply",
  "agent.draft.pending":
    "This was saved but is not on yet. Try again saves it without turning it on, so try it first, then turn it on.",
  "agent.draft.saved":
    "Settings that were only saved are not on yet. Try them, then turn that release on.",
  "agent.draft.retry": "Try again",
  "agent.draft.discard": "Discard",
  "agent.draft.done": "Applied.",
  "agent.versions.title": "Version history",
  "agent.versions.active": "Active",
  "agent.versions.before": "Compare from",
  "agent.versions.after": "Compare to",
  "agent.releases.title": "Releases",
  "agent.releases.auto":
    "Releases are made automatically when the connection or the card changes.",
  "agent.releases.colVersion": "Version",
  "agent.releases.colStatus": "Status",
  "agent.releases.colBy": "Created by",
  "agent.releases.colActivated": "Activated",
  "agent.releases.activePeriod": "{from} – {to}",
  "agent.releases.noteNone": "—",
  "agent.releases.instructionsTruncated":
    "The instructions are over 4 KB, so conversation judgments use only their start. Put the rules judgments need near the top of the file.",
  "agent.releases.instructionsReadFailed":
    "The repository's instruction file could not be read, so conversation judgments use the fixed criteria only. A new release reads it again.",
  "agent.releases.instructionsRefused":
    "The repository's instruction file cannot be used, so conversation judgments use the fixed criteria only.",
  "agent.releases.colActions": "Actions",
  "agent.releases.previous": "Previous",
  "agent.releases.never": "Never active",
  "agent.releases.byMember": "A member",
  "agent.releases.emptyBody":
    "Releases appear here once you save a change to the connection or the card.",
  "agent.releases.access": "Access change",
  "agent.releases.accessNoRelease":
    "A change to repositories and GitHub settings. It makes no new release.",
  "agent.releases.accessNoReleaseMcp": "It makes no new release.",
  "agent.releases.rollback": "Roll back",
  "agent.releases.rollbackFor": "Roll back to {release}",
  "agent.releases.rollingBack": "Rolling back…",
  "agent.releases.turnOn": "Turn on",
  "agent.releases.turnOnFor": "Turn on {release}",
  "agent.releases.turningOn": "Turning on…",
  "agent.rollback.title": "Roll back to {release}?",
  "agent.turnOn.title": "Turn on {release}?",
  "agent.rollback.content":
    "New sessions start with this release's model, instructions and tools.",
  "agent.rollback.settingsKept":
    "Repository and GitHub settings stay as they are now.",
  "agent.rollback.mayRefuse":
    "A disabled connection, a model taken off it, or credentials that are not connected refuse the rollback and the current settings stay.",
  "agent.rollback.kept": "Nothing was rolled back. The current settings stay.",
  "agent.rollback.unknown":
    "Could not confirm whether it was rolled back to {release}. No answer came back and the state could not be read again. Check the active release in the list.",
  "agent.rollback.movedMeanwhile":
    "Could not confirm whether it was rolled back to {release}. No answer came back, and the active release has changed to a different one since. Check the active release in the list.",
  "agent.rolledBack": "Rolled back to {release}.",
  "agent.turnedOn": "Turned on {release}.",
  "agent.turnedOn.unchecked":
    "Turned on {release}. The settings could not be read again, so the result is not checked.",
  "agent.rolledBack.unchecked":
    "Rolled back to {release}. The settings could not be read again, so the result is not checked.",
  "agent.releases.empty": "No releases yet.",
  "agent.releases.unreadable":
    "Release {release} can't be read by this version. A newer version made it, so it isn't listed and can't be activated or start sessions.",
  "agent.releases.unreadableActive":
    "The active release {release} can't be read by this version, so sessions can't start. Upgrade to a newer version than this one, or activate another release.",
  "release.copyId": "Copy release ID",
  "newSession.releaseUnreadable":
    "The session couldn't start because this version can't read release {release}. Upgrade to a newer version than this one, or activate another release.",
  "agent.releases.active": "Active",
  "agent.releases.byUnknown": "Author not recorded",
  "agent.releases.changesFirst": "First release",
  "agent.releases.changesNone": "Same as the previous release",
  "agent.releases.changesSummary": "Changed: {areas}",
  "agent.releases.changesTitle": "What changed in {release}",
  "agent.releases.changesAgainst":
    "Compared with the previous release {previous} · {by} · {at}",
  "agent.releases.area.repositories": "Allowed repositories",
  "agent.releases.area.model": "Model",
  "agent.releases.area.tools": "Tools and MCP",
  "agent.releases.area.settings": "Settings",
  "agent.releases.area.secrets": "Credentials",
  "agent.releases.field.repositories": "Allowed repositories",
  "agent.releases.field.model": "Model",
  "agent.releases.field.tools": "Available tools",
  "agent.releases.field.toolPolicy": "Per-tool policy",
  "agent.releases.field.actionsAllow": "Allowed workflows",
  "agent.releases.field.rules": "Card rules",
  "agent.releases.field.language": "Card language",
  "agent.releases.field.card": "Other card fields",
  "agent.releases.absent.none": "None",
  "agent.releases.added": "+ {item}",
  "agent.releases.removed": "− {item}",
  "agent.releases.valueChange": "{before} → {after}",
  "agent.releases.changed": "Changed",
  "agent.releases.changesClose": "Close",
  "agent.releases.secretsHidden":
    "Credentials show only that they changed, never their values.",
  "agent.credentials.title": "Credentials",
  "agent.credentials.intro":
    "Connect the credential names the agent settings above list to this agent. While a listed name is unconnected, a release cannot be activated and no new session starts. Only names are handled here, never values.",
  "agent.credentials.unboundList": "Not connected",
  "agent.credentials.boundList": "Connected",
  "agent.credentials.neededToActivate": "Needed to activate · not connected",
  "agent.credentials.namedByCard":
    "Named by the agent settings · not connected",
  "agent.credentials.empty": "No credentials connected yet.",
  "agent.credentials.noneNamed":
    "The agent settings name no credentials, so there is nothing to connect.",
  "agent.credentials.running": "{count} running sessions",
  "agent.credentials.bind": "Connect",
  "agent.credentials.bindFor": "Connect {name}",
  "agent.credentials.bound": "Connected {name}.",
  "agent.credentials.alreadyBound": "{name} was already connected.",
  "agent.credentials.inUse":
    "This credential name is already tied to something else (an agent or a Slack app connection). Pick another name.",
  "agent.credentials.revoke": "Disconnect",
  "agent.credentials.revokeFor": "Disconnect {name}",
  "agent.credentials.revokeTitle": "Disconnect {name}?",
  "agent.credentials.revokeConsequence":
    "Releases that name it will not start their next session, and running sessions take no further message. Remote MCP calls are cut within 30 seconds, but a call already sent still finishes; revoke the value itself at the external service.",
  "agent.credentials.revokeRunning": "{count} sessions are running now.",
  "agent.credentials.revoked": "Disconnected {name}.",
  "agent.unbound.title": "Could not activate: a credential is not connected",
  "agent.unbound.body":
    "This release uses {names}, which is not connected to the agent. Connect it under Credentials, then activate again.",
  "agent.unbound.bodyUnnamed":
    "This release uses a credential that is not connected to the agent. Connect it under Credentials, then activate again.",
  "agent.unbound.go": "Go to Credentials",
  "agent.tabs.label": "Agent details",
  "agent.tabs.overview": "Overview",
  "agent.tabs.card": "Settings",
  "agent.tabs.release": "Release",
  "agent.tabs.admins": "Admins",
  "agent.tabs.toRelease": "Go to the Release tab",
  "agent.back": "Agents",
  "agent.delete": "Delete agent",
  "agent.deleteHint":
    "It takes no new sessions, and its Slack connection and agent API keys are cut too. Past sessions stay readable.",
  "agent.deleteTitle": "Delete agent {name}?",
  "agent.deleteConsequence":
    "This cannot be undone. A new agent can use the same identifier.",
  "agent.panel.none": "None",
  "agent.card.releasedAt": "Released {at}",
  "agent.overview.notActive":
    "Not published yet. Try a saved release, then publish it, and the responsible team's new sessions will use this agent.",
  "agent.overview.newerVersion":
    "Version {latest}, the latest, is not in use yet. New sessions start on version {active}.",
  "agent.overview.upToDate": "New sessions start on the latest version.",
  "agent.newSession": "New session with this agent",
  "agent.newSession.title": "Start a new session",
  "agent.newSession.description":
    "Starts a session on the active release and opens it.",
  "agent.newSession.message": "First message",
  "agent.newSession.messageRequired": "Enter a message.",
  "agent.newSession.messageTooLong":
    "The message is too long. Keep it within {max} KB of UTF-8; letters outside ASCII take 2 to 4 bytes each.",
  "agent.newSession.cancel": "Cancel",
  "agent.newSession.submit": "Start session",
  "agent.newSession.submitting": "Starting…",
  "agent.newSession.blocked.archived":
    "This agent is archived, so no session can start.",
  "agent.newSession.blocked.paused":
    "This agent is paused, so no session can start.",
  "agent.newSession.blocked.noRelease":
    "No session can start before the agent is published. Try it, then publish it to start one.",
  "agent.glance.label": "Agent at a glance",
  "agent.glance.cost": "Cost, last 7 days",
  "agent.glance.waiting": "Waiting for an answer",
  "agent.glance.waitingNote": "Requests for managers to answer",
  "agent.glance.running": "Working",
  "agent.glance.runningNote": "Sessions running now",
  "agent.glance.countsWithheld": "Only owners and admins can see this",
  "agent.glance.costWithheld":
    "Only owners, admins and the agent's admins can see this",
  "agent.glance.costPartial": "Partial",
  "agent.ready.title": "Before it runs",
  "agent.ready.on": "On",
  "agent.ready.todo": "Steps left",
  "agent.ready.stepDone": "(done)",
  "agent.ready.stepTodo": "(to do)",
  "agent.ready.credentials": "Connect credentials",
  "agent.ready.credentialsNone": "This card needs no credentials.",
  "agent.ready.credentialsBound": "All {count} it needs are connected.",
  "agent.ready.credentialsMissing": "Still to connect: {names}",
  "agent.ready.credentialsUnknown": "Could not load the connections.",
  "agent.ready.release": "Release",
  "agent.ready.releaseDone": "Releases made: {count}.",
  "agent.ready.releaseTodo":
    "On the Card tab, pick a model connection and model and save to make the first release.",
  "agent.ready.activate": "Activate",
  "agent.ready.notRunnable":
    "The agent is {status}, so new sessions do not use it.",
  "agent.sessions.title": "Recent sessions",
  "agent.sessions.empty": "No sessions from this agent are available to you.",
  "agent.sessions.release": "Release",
  "agent.sessions.open": "Open session: {name}",
  "agent.sessions.all": "All sessions",
  "agent.card.summaryTitle": "Agent card",
  "agent.card.subActive": "The version new sessions use. Read-only.",
  "agent.card.subDraft": "The latest version, not released yet. Read-only.",
  "agent.card.subReleased": "Released but not activated yet. Read-only.",
  "agent.card.subStopped":
    "The active release's version, but the agent is {status}, so new sessions do not use it. Read-only.",
  "agent.card.raw": "Card source",
  "agent.card.rawSub": "Latest version · read-only",
  "agent.card.rawSubActive": "Released version · read-only",
  "agent.card.edit": "Edit settings",
  "agent.card.copy": "Copy",
  "agent.card.copied": "Copied",
  "agent.card.copyFailed":
    "Could not copy. Select the source and copy it yourself.",
  "diff.caption": "{before} → {after}",
  "diff.added": "Added: ",
  "diff.removed": "Removed: ",
  "diff.same": "Both versions have the same card.",

  "agentAdmins.title": "Agent admins",
  "agentAdmins.intro":
    "Apart from the responsible team, the people and teams added here manage this agent's card, releases, linked credentials and agent keys. Adding a team makes all of its members admins.",
  "agentAdmins.empty":
    "No agent admins yet. Workspace owners and admins can manage every agent without being added here.",
  "agentAdmins.person": "Person",
  "agentAdmins.team": "Team",
  "agentAdmins.remove": "Remove",
  "agentAdmins.removeFor": "Remove {name} as an admin",
  "agentAdmins.removeTitle": "Remove {name} as an admin?",
  "agentAdmins.removeConsequence":
    "They lose the permission granted by this admin assignment to manage the agent. Adding them again restores that permission.",
  "agentAdmins.removeSelfConsequence":
    "Removing yourself takes away your admin rights. Unless a team you are in is an admin, you can no longer change this agent or add yourself back.",
  "agentAdmins.pick": "Person or team to add as admin",
  "agentAdmins.pickPlaceholder": "Search by name, email or team",
  "agentAdmins.pickPeoplePlaceholder": "Search by name or email",
  "agentAdmins.pickLoading": "Loading people and teams…",
  "agentAdmins.pickMyTeams":
    "You can pick people from the teams you belong to. Adding a team as an admin needs team management permission.",
  "agentAdmins.pickEmpty": "No person or team matches.",
  "agentAdmins.pickCount": "{count} found.",
  "agentAdmins.alsoManaging": "Responsible team",
  "agentAdmins.alsoManagingNote":
    "Also the responsible team: its members are all admins even without this row",
  "agentAdmins.nothingLeft":
    "There is no one left to add. Every active member and team is already an admin.",
  "agentAdmins.nothingLeftMyTeams":
    "There is no one left to add. Every active member of your teams is already an admin.",
  "agentAdmins.since": "Admin since {date}",
  "agentAdmins.added": "Added {name} as an admin.",
  "agentAdmins.removed": "{name} is no longer an admin.",
  "agentAdmins.mine.title": "Agents I manage",
  "agentAdmins.mine.intro":
    "You were named their admin directly or through a team. Open one to manage its card and admins.",
  "agentAdmins.mine.empty": "You are not named an admin of any agent yet.",
  "agentAdmins.mine.truncated": "Showing the first {count}.",

  "managingTeam.title": "Responsible team",
  "managingTeam.intro":
    "Every member of the responsible team manages this agent. An agent always has one responsible team, which can be changed but not cleared, and that team must keep at least one active member.",
  "managingTeam.noActiveMember":
    "This responsible team has no active member, so no one manages this agent. Add a member to the team.",
  "managingTeam.pick": "Team to make the responsible team",
  "managingTeam.pickPlaceholder": "Pick a team",
  "managingTeam.change": "Change",
  "managingTeam.holding":
    "This team was made to hold unassigned agents and cannot be picked. Pick another team.",
  "managingTeam.saving": "Saving…",
  "managingTeam.audience":
    "People outside the responsible team do not see this agent, and of its sessions they see only their own and the ones shared with them.",
  "managingTeam.saved": "The responsible team is now {name}.",
  "managingTeam.notAllowed": "You can only pick a team you are in.",
  "managingTeam.noChoices": "There is no other team you can pick.",
  "agent.ownerless.badge": "No admin",
  "agent.ownerless.title": "No one administers this agent",
  "agent.ownerless.keepsRunning":
    "Having no admin does not block new sessions. Name an admin so someone looks after this agent.",
  "agent.ownerless.toAdmins": "Name an admin",
  "agent.noApprover.toAdmins": "View admins",
  "agent.ownerless.takeoverHint":
    "Existing sessions whose requester was disabled may need to be taken over separately.",
  "agent.takeovers.title": "Sessions are waiting for a takeover",
  "agent.takeovers.count": "Sessions waiting for a takeover: {count}",
  "agent.takeovers.since": "Waiting since {at}",
  "agent.takeovers.oldestOnly": "Showing the {shown} that have waited longest.",
  "agent.takeovers.failed":
    "Could not load the sessions waiting for a takeover.",
  "agents.ownerless.alert": "{count} agents have no admin",
  "agents.ownerless.alertText":
    "Having no admin does not block their runs. Name an admin for each one.",
  "agents.ownerless.show": "Show them",
  "agents.ownerless.assign": "Name admins",
  "ownerlessAgents.nav": "Agents without admins",
  "ownerlessAgents.title": "Agents without admins",
  "ownerlessAgents.description":
    "Agents with no active admin: every admin is disabled, the admin teams have no active member, or there is no admin at all. Archived agents are not shown.",
  "ownerlessAgents.empty": "No agent is without an admin.",
  "ownerlessAgents.emptyHint": "Every agent has an active admin.",
  "ownerlessAgents.reason.no_admin": "No admin",
  "ownerlessAgents.reason.admins_inactive": "Admins inactive",
  "ownerlessAgents.since": "Without an admin since {at}",
  "ownerlessAgents.sinceUnknown": "Start time being checked",
  "ownerlessAgents.truncated": "Only the {shown} oldest are shown, of {count}.",
  "ownerlessAgents.assign": "Name admin",
  "ownerlessAgents.assignFor": "Name an admin of {name}",
  "ownerlessAgents.assignDescription":
    "Pick an active member, or a team with an active member. The agent then leaves this list, and a receipt is written.",
  "ownerlessAgents.assigning": "Naming…",
  "ownerlessAgents.assigned": "Named {name} admin of {agent}.",
  "agents.tabs.ownerless": "No admin",
  "agent.readOnly":
    "You can see this agent's settings but not change them. The responsible team's members and the agent's admins change them.",
  "agents.flow.team": "Responsible team",
  "agents.flow.teamHint":
    "Every member of this team manages the agent. A team with no active member can't be picked.",
  "agents.flow.teamRequired": "Pick a responsible team.",
  "agents.flow.teamLocked": "Once made, change it on the Admins tab.",
  "agents.flow.noTeam":
    "You are in no team, so you cannot make an agent. Ask a workspace admin to add you to a team.",
  "agents.flow.noTeamAdmin":
    "There are no teams, so no agent can be made. Make a team on the Teams screen first.",
  "agents.flow.toTeams": "Go to Teams",
  "slack.notConnectedReadOnly": "This agent is not connected to Slack.",
  "agents.flow.noConnection": "The chosen connection does not offer this model",
  "agentCard.connection": "Model connection",
  "agentCard.connectionPick": "Choose a connection",
  "agentCard.connectionGone": "{id} (disabled or gone)",
  "agentCard.connectionHint":
    "Where the agent calls its model. Saving makes a new release on this connection.",
  "agentCard.connectionNone":
    "No model connection is enabled. The installation owner adds connections and their models under Settings > Agent connections > Model connections.",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch": "{connection} (does not offer this model)",
  "agent.save.reason.model_not_in_connection":
    "the connection does not offer this model",
  "agent.save.reason.connection_unknown": "the connection is not enabled",
  "agent.save.reason.runtime_unsupported":
    "this installation has no runtime for that connection",
  "agent.effective.connection": "Model connection",
  "agent.rollback.connection": "Model connection: {connection}",
  "agent.releases.field.connection": "Model connection",
  "agent.releases.absent.workspaceRepositories":
    "Every repository the workspace allows",
  "agent.newSession.blocked.connection":
    "The active release's model connection was disabled or its model left the connection, so no session can start. Release it again on a usable connection and model.",
  "agent.packages.title": "Package registries",
  "agent.packages.description":
    "On, this agent's sessions fetch packages from the public npm, RubyGems and Go registries. Off, the next request is refused.",
  "agent.packages.switch": "Fetch from public registries",
  "agent.packages.newDefault": "Default for new agents: off",
  "agent.packages.on": "On",
  "agent.packages.off": "Off",
};

export const agentsJa: Record<keyof typeof agentsKo, string> = {
  "agents.title": "エージェント",
  "agents.new": "新規エージェント",
  "agents.listWithheld":
    "すべてのエージェントの一覧を見られるのはオーナーとアドミンのみです。新しく作成したエージェントは、下の「管理しているエージェント」に表示されます。",
  "agent.notFound.title": "エージェントが見つかりません",
  "agent.notFound.body":
    "削除されたか、アドレスが間違っているか、閲覧できないエージェントです。",
  "agent.notFound.back": "エージェント一覧へ",
  "agents.empty": "エージェントはまだありません。",
  "agents.search": "名前や識別子で探す",
  "agents.noMatch": "検索語に合うエージェントはありません",
  "agents.noMatchHint": "別の名前や識別子で探してみてください。",
  "agents.clearSearch": "検索語をクリア",
  "agents.shown": "{count}件を表示",
  "agents.tabs.label": "表示するエージェント",
  "agents.tabs.all": "すべて",
  "agents.tabs.administered": "管理しているエージェント",
  "agents.cards.credentials": "認証情報",
  "agents.cards.credentialsNone": "不要",
  "agents.cards.credentialsMissing": "接続が必要 {count} 件",
  "agents.cards.credentialsBound": "接続済み {count} 件",
  "agents.cards.unavailable": "読み込めません",
  "agents.slackAction": "Slack の対応が必要: {reason}",
  "agents.slackAction.events_failed": "イベント URL の登録に失敗",
  "agents.slackAction.events_unverified": "イベント URL の確認待ち",
  "agents.slackAction.install": "アプリのインストール待ち",
  "agents.slackAction.reinstall": "再インストールが必要",
  "agents.slackAction.home_unset": "ホームチャンネルの設定が必要",
  "agents.slackAction.channel_pending": "チャンネルの承認待ち",
  "agents.state.draft": "未公開",
  "agents.state.published": "公開済み",
  "agents.state.released": "リリース済み",
  "agents.status.active": "有効",
  "agents.status.paused": "一時停止",
  "agents.status.archived": "アーカイブ済み",
  "agents.newTitle": "新規エージェント",
  "agents.newIntro":
    "4ステップで作成します。「役割」で保存したあとプレビューで試し、公開すると担当チームが使えます。公開するまでは管理者だけがこのエージェントを見られます。",
  "agents.name": "名前",
  "agents.slug": "識別子",
  "agents.description": "説明",
  "agents.descriptionOptional": "説明（任意）",
  "agents.descriptionHint":
    "一覧と詳細画面に表示されます。モデルには渡されません。",
  "agents.slugHint":
    "英小文字・数字・ハイフン（-）。ワークスペース内で重複できず、保存後は変更できません。",
  "agents.slugFromName": "名前から: {slug}",
  "agents.slugLocked": "保存したため、識別子は変更できません",
  "agents.slugTaken":
    "この識別子はほかのエージェントがすでに使っています。「名前」ステップに戻って変更してください。",
  "agents.flow.label": "エージェント作成のステップ",
  "agents.flow.name": "名前",
  "agents.flow.job": "役割",
  "agents.flow.next": "次へ",
  "agents.flow.jobIntro":
    "エージェントが使うモデル接続とモデルを選びます。保存するとその接続で最初のリリースが作成され、公開する前に試せます。動作の指示は、リポジトリの CLAUDE.md や AGENTS.md に書きます。",
  "agents.flow.saveNext": "保存してプレビュー",
  "agents.flow.saving": "保存中…",
  "agents.flow.releaseFailed":
    "エージェントは保存しましたが、最初のリリースを作成できませんでした: {reason}。もう一度保存すると、同じエージェントを更新して再試行します。",
  "agents.flow.later": "あとで設定",
  "agents.flow.done":
    "{name}を公開しました。担当チーム {team} がこのエージェントを使えます。",
  "agents.flow.leaveTitle": "保存せずに移動しますか？",
  "agents.flow.leaveConsequence":
    "ここで入力して保存していない内容は失われます。残すには「保存してプレビュー」を押してください。",
  "agents.flow.leave": "移動する",
  "agents.flow.stay": "編集を続ける",
  "agents.flow.preview": "プレビュー",
  "agents.flow.back": "戻る",
  "agents.flow.editSettings": "設定を直す",
  "agents.flow.publishLater": "あとで公開",
  "agents.preview.unpublished":
    "まだ公開していません。このエージェントの管理者とワークスペースの管理者だけがこのエージェントを見られます。",
  "agents.preview.empty":
    "メッセージを送るとプレビューセッションが始まります。プレビューセッションは自分だけが見られます。",
  "agents.preview.message": "メッセージ",
  "agents.preview.send": "送信",
  "agents.preview.sending": "送信中…",
  "agents.preview.openSession": "セッションを開く",
  "agents.preview.needsInput":
    "エージェントが回答を待っています。セッションを開いて回答してください。",
  "agents.preview.dialogTitle": "プレビュー: {release}",
  "agents.preview.dialogDescription":
    "このリリースを有効にする前に、プレビューセッションで試します。プレビューセッションは自分だけが見られます。",
  "agents.publish.title": "このエージェントを公開しますか？",
  "agents.publish.consequence":
    "公開すると、担当チーム {team} がこのエージェントを使えます。",
  "agents.publish.confirm": "公開",
  "agents.publish.publishing": "公開中…",
  "agents.summary.title": "作成中のエージェント",
  "agents.summary.none": "未設定",
  "agents.summary.state": "状態",
  "agents.summary.next.name":
    "次: 役割を決めて保存します。保存しても公開はされません。",
  "agents.summary.next.job":
    "次: 保存した設定をプレビューセッションで試します。",
  "agents.summary.next.preview":
    "次: 公開すると担当チームがこのエージェントを使え、チャンネルを接続できます。",
  "agents.summary.next.channels":
    "Slack を接続するとチャンネルからこのエージェントを呼べます。あとでエージェント画面から接続してもかまいません。",
  "agent.unpublished.title": "まだ公開していません",
  "agent.unpublished.body":
    "このエージェントの管理者とワークスペースの管理者だけがこのエージェントを見られます。試してから公開すると担当チームが使えます。",
  "agent.unpublished.failed":
    "最後に保存した設定でリリースを作れませんでした: {reason}。詳細設定で保存し直すと試せます。",
  "agent.published":
    "公開しました。担当チーム {team} がこのエージェントを使えます。",
  "agent.releases.preview": "プレビュー",
  "agent.releases.previewFor": "プレビュー: {release}",
  "agent.draftPending.title": "有効にしていない変更があります",
  "agent.draftPending.body":
    "保存だけした設定はまだ有効ではありません。試してから、下でそのリリースを有効にしてください。",
  "agent.card.saveOnly": "保存だけしてプレビュー",
  "agent.save.savedOnly":
    "バージョン {version} を保存しました。まだ有効にしていません。",
  "agentCard.language": "回答言語",
  "agentCard.language.followUser": "ユーザーの言語に合わせる",
  "agentCard.language.hint":
    "「ユーザーの言語に合わせる」は相手が書いた言語で答えます。言語を選ぶと、相手が別の言語で書いてもその言語だけで答えます。次のリリースから適用され、開始済みのセッションは変わりません。",
  "agentCard.model": "モデル",
  "agentCard.modelHint": "選んだ接続が提供するモデルから選びます",
  "agent.created":
    "エージェントを作成しました（バージョン 1）。セッションで使うには、「詳細設定」でモデル接続とモデルを選んで保存してください。保存すると最初のリリースが作成されます。",
  "agent.noActive": "なし",
  "agent.releaseLabel": "リリース {release} · {connection}",
  "agent.versionLabel": "バージョン {version}",
  "agent.versionShort": "v{version}",
  "agent.saved":
    "バージョン {version} として保存しました。新しいセッションが使う値は変わっていません。",
  "agent.savedExisting":
    "保存しました。このカードはバージョン {version} と同じため、新しいバージョンは作成していません。",
  "agent.savedNoChange":
    "保存しました。変更がないため、新しいバージョンは作成していません。",
  "agent.identitySaved":
    "名前と説明を保存しました。すぐに反映され、新しいバージョンは作成していません。",
  "agent.alreadyActive": "すでに有効なリリースです。変更はありません。",
  "agent.conflict.title": "ほかの場所で有効なリリースが先に変更されました",
  "agent.conflict.body":
    "このページを開いたあと、ほかの人または別のタブで有効なリリースが変更されたため、上書きせずに中断しました。最新の状態を読み込み、変更内容を確認してから、あらためて判断してください。",
  "agent.conflict.reload": "最新の状態を読み込む",
  "agent.conflict.reloaded":
    "このページでは {seen} が有効と表示されていましたが、現在は {now} です。下の差分を確認し、必要であれば再度有効化してください。",
  "agent.card.title": "詳細設定",
  "agent.card.intro":
    "名前と説明は保存するとすぐに変わります。実行設定は新しいバージョンとして保存され、エージェントが使う値が変わるときはリリースを作成してすぐに適用します。",
  "agent.card.identity": "名前と説明",
  "agent.card.identityHint":
    "新しいバージョンやリリースなしですぐに変わります。名前と説明は人が見るための値で、モデルには渡されません。任せる仕事と振る舞い方はリポジトリの CLAUDE.md や AGENTS.md に書いてください。",
  "agent.card.run": "実行設定",
  "agent.card.runHint":
    "保存すると新しいバージョンが作成され、エージェントが使う値が変わるときはリリースを作成してすぐに適用します。値が同じなら、リリースは作成しません。",
  "agent.card.save": "保存",
  "agent.card.saving": "保存中…",
  "agent.card.stale":
    "ほかの人がこのカードを保存し、最新はバージョン {version} になりました。編集内容は残っており、このまま保存すると次のバージョンになります。",
  "agent.card.takeLatest": "最新のカードを読み込む",
  "agent.save.applied":
    "保存し、新しいセッションに適用しました。カードはバージョン {version} です。",
  "agent.save.failed": "保存しましたが適用できませんでした: {reason}",
  "agent.save.failedVersion":
    "バージョン {version} として保存しました。新しいセッションには適用できませんでした: {reason}",
  "agent.save.superseded":
    "後の保存が先に適用されたため、この保存は反映されていません。カードは保存されています。",
  "agent.save.reason.credential_unbound": "認証情報が接続されていません",
  "agent.save.reason.release_refused":
    "接続またはリポジトリの条件を満たしていません",
  "agent.save.reason.retries_exhausted":
    "何度か試しましたが適用できませんでした",
  "agent.save.reason.revision_conflict":
    "ほかの保存と重なって適用できませんでした",
  "agent.save.reason.release_unreadable":
    "有効なリリースをこのバージョンでは読み取れません — このバージョンより新しいバージョンに上げるか、別のリリースを有効にしてください",
  "agent.save.reason.other": "理由は不明です",
  "agent.effective.title": "新しいセッションに適用される値",
  "agent.effective.hint":
    "有効なリリースの値です。すでに開始したセッションは開始時の値のまま動きます。",
  "agent.effective.none": "まだリリースがないため、適用される値はありません。",
  "agent.draft.pendingTitle": "適用待ち",
  "agent.draft.failedTitle": "適用失敗",
  "agent.draft.pending":
    "保存しましたが、まだ有効にしていない内容です。再試行しても有効にせずに保存するので、試してから有効にしてください。",
  "agent.draft.saved":
    "保存だけした設定はまだ有効ではありません。試してから、そのリリースを有効にしてください。",
  "agent.draft.retry": "再試行",
  "agent.draft.discard": "破棄",
  "agent.draft.done": "適用しました。",
  "agent.versions.title": "バージョン履歴",
  "agent.versions.active": "有効",
  "agent.versions.before": "比較元",
  "agent.versions.after": "比較先",
  "agent.releases.title": "リリース",
  "agent.releases.auto":
    "リリースは、接続やカードが変わると自動で作成されます。",
  "agent.releases.colVersion": "バージョン",
  "agent.releases.colStatus": "状態",
  "agent.releases.colBy": "作成者",
  "agent.releases.colActivated": "有効化日時",
  "agent.releases.activePeriod": "{from}〜{to}",
  "agent.releases.noteNone": "—",
  "agent.releases.instructionsTruncated":
    "指示が4KBを超えるため、会話の判断には先頭部分だけを使います。判断に使うルールはファイルの先頭に置いてください。",
  "agent.releases.instructionsReadFailed":
    "リポジトリの指示ファイルを読めなかったため、会話の判断は固定の基準だけを使います。新しいリリースを作ると読み直します。",
  "agent.releases.instructionsRefused":
    "リポジトリの指示ファイルを使えないため、会話の判断は固定の基準だけを使います。",
  "agent.releases.colActions": "操作",
  "agent.releases.previous": "以前",
  "agent.releases.never": "有効化前",
  "agent.releases.byMember": "メンバー",
  "agent.releases.emptyBody":
    "接続やカードの変更を保存すると、リリースがここに表示されます。",
  "agent.releases.access": "アクセスの変更",
  "agent.releases.accessNoRelease":
    "リポジトリと GitHub 設定の変更です。新しいリリースは作成しません。",
  "agent.releases.accessNoReleaseMcp": "新しいリリースは作成しません。",
  "agent.releases.rollback": "元に戻す",
  "agent.releases.rollbackFor": "{release}に戻す",
  "agent.releases.rollingBack": "戻しています…",
  "agent.releases.turnOn": "有効にする",
  "agent.releases.turnOnFor": "{release}を有効にする",
  "agent.releases.turningOn": "有効にしています…",
  "agent.rollback.title": "{release}に戻しますか？",
  "agent.turnOn.title": "{release}を有効にしますか？",
  "agent.rollback.content":
    "新しいセッションは、このリリースのモデル・指示・ツールで始まります。",
  "agent.rollback.settingsKept": "リポジトリと GitHub の設定は現在のままです。",
  "agent.rollback.mayRefuse":
    "接続が無効、モデルが接続から外れた、または資格情報が未接続の場合は拒否され、現在の設定が維持されます。",
  "agent.rollback.kept": "戻していません。現在の設定が維持されます。",
  "agent.rollback.unknown":
    "{release}に戻したか確認できませんでした。応答を受け取れず、状態も再読み込みできませんでした。一覧で有効なリリースを確認してください。",
  "agent.rollback.movedMeanwhile":
    "{release}に戻したか確認できませんでした。応答を受け取れず、その間に有効なリリースが別のものに変わりました。一覧で現在有効なリリースを確認してください。",
  "agent.rolledBack": "{release}に戻しました。",
  "agent.turnedOn": "{release}を有効にしました。",
  "agent.turnedOn.unchecked":
    "{release}を有効にしました。設定を読み直せなかったため、結果は確認できていません。",
  "agent.rolledBack.unchecked":
    "{release}に戻しました。設定を読み直せなかったため、結果は確認できていません。",
  "agent.releases.empty": "リリースはまだありません。",
  "agent.releases.unreadable":
    "このバージョンでは読み取れないリリース {release} があります。より新しいバージョンが作ったリリースのため一覧に表示されず、有効化やセッションの開始もできません。",
  "agent.releases.unreadableActive":
    "有効なリリース {release} をこのバージョンでは読み取れないため、セッションを開始できません。このバージョンより新しいバージョンに上げるか、別のリリースを有効にしてください。",
  "release.copyId": "リリース ID をコピー",
  "newSession.releaseUnreadable":
    "このバージョンではリリース {release} を読み取れないため、セッションを開始できませんでした。このバージョンより新しいバージョンに上げるか、別のリリースを有効にしてください。",
  "agent.releases.active": "有効",
  "agent.releases.byUnknown": "作成者の記録なし",
  "agent.releases.changesFirst": "最初のリリース",
  "agent.releases.changesNone": "直前のリリースと同じ",
  "agent.releases.changesSummary": "変更: {areas}",
  "agent.releases.changesTitle": "{release}の変更内容",
  "agent.releases.changesAgainst":
    "直前のリリース {previous} との比較 · {by} · {at}",
  "agent.releases.area.repositories": "許可リポジトリ",
  "agent.releases.area.model": "モデル",
  "agent.releases.area.tools": "ツール・MCP",
  "agent.releases.area.settings": "設定値",
  "agent.releases.area.secrets": "認証情報",
  "agent.releases.field.repositories": "許可リポジトリ",
  "agent.releases.field.model": "モデル",
  "agent.releases.field.tools": "使えるツール",
  "agent.releases.field.toolPolicy": "ツールごとのポリシー",
  "agent.releases.field.actionsAllow": "許可したワークフロー",
  "agent.releases.field.rules": "カードのルール",
  "agent.releases.field.language": "カードの言語",
  "agent.releases.field.card": "カードのその他の項目",
  "agent.releases.absent.none": "なし",
  "agent.releases.added": "+ {item}",
  "agent.releases.removed": "− {item}",
  "agent.releases.valueChange": "{before} → {after}",
  "agent.releases.changed": "変更あり",
  "agent.releases.changesClose": "閉じる",
  "agent.releases.secretsHidden":
    "認証情報は値を表示せず、変わったことだけを示します。",
  "agent.credentials.title": "認証情報",
  "agent.credentials.intro":
    "上のエージェント設定が必要とする認証情報の名前を、このエージェントに接続します。未接続の名前がある間は、リリースを有効化できず、新しいセッションも開始しません。ここでは名前のみを扱い、値は扱いません。",
  "agent.credentials.unboundList": "未接続",
  "agent.credentials.boundList": "接続済み",
  "agent.credentials.neededToActivate": "有効化に必要 · 未接続",
  "agent.credentials.namedByCard": "エージェント設定で指定 · 未接続",
  "agent.credentials.empty": "接続済みの認証情報はまだありません。",
  "agent.credentials.noneNamed":
    "エージェント設定で指定された認証情報がないため、接続するものはありません。",
  "agent.credentials.running": "実行中のセッション {count}件",
  "agent.credentials.bind": "接続",
  "agent.credentials.bindFor": "{name}を接続",
  "agent.credentials.bound": "{name}を接続しました。",
  "agent.credentials.alreadyBound": "{name}はすでに接続されています。",
  "agent.credentials.inUse":
    "この認証情報の名前は、すでにほかのもの（エージェントまたは Slack アプリ連携）に紐付いています。別の名前を選んでください。",
  "agent.credentials.revoke": "接続解除",
  "agent.credentials.revokeFor": "{name}の接続を解除",
  "agent.credentials.revokeTitle": "{name}の接続を解除しますか？",
  "agent.credentials.revokeConsequence":
    "この認証情報を使うリリースでは新しいセッションを開始できなくなり、実行中のセッションも次のメッセージから受け付けなくなります。リモート MCP 呼び出しは30秒以内に遮断されますが、送信済みの呼び出しは最後まで実行されます。認証情報そのものは外部サービスで失効させてください。",
  "agent.credentials.revokeRunning": "現在 {count}件のセッションが実行中です。",
  "agent.credentials.revoked": "{name}の接続を解除しました。",
  "agent.unbound.title": "有効化できませんでした: 認証情報が接続されていません",
  "agent.unbound.body":
    "このリリースは {names} を使いますが、エージェントに接続されていません。「認証情報」で接続してから、再度有効化してください。",
  "agent.unbound.bodyUnnamed":
    "このリリースは、エージェントに接続されていない認証情報を使います。「認証情報」で接続してから、再度有効化してください。",
  "agent.unbound.go": "認証情報へ移動",
  "agent.tabs.label": "エージェント詳細",
  "agent.tabs.overview": "概要",
  "agent.tabs.card": "詳細設定",
  "agent.tabs.release": "リリース",
  "agent.tabs.admins": "管理者",
  "agent.tabs.toRelease": "「リリース」タブへ移動",
  "agent.overview.notActive":
    "まだ公開していません。保存したリリースを試してから公開すると、担当チームの新しいセッションでこのエージェントが使われます。",
  "agent.overview.newerVersion":
    "最新のバージョン {latest} はまだ使われていません。新しいセッションはバージョン {active} で開始します。",
  "agent.overview.upToDate": "新しいセッションは最新バージョンで開始します。",
  "agent.newSession": "このエージェントで新しいセッション",
  "agent.newSession.title": "新しいセッションを開始",
  "agent.newSession.description":
    "有効なリリースでセッションを開始し、セッション画面に移動します。",
  "agent.newSession.message": "最初のメッセージ",
  "agent.newSession.messageRequired": "メッセージを入力してください。",
  "agent.newSession.messageTooLong":
    "メッセージが長すぎます。UTF-8 で {max}KB 以内にしてください。日本語は 1 文字 3 バイトです。",
  "agent.newSession.cancel": "キャンセル",
  "agent.newSession.submit": "セッションを開始",
  "agent.newSession.submitting": "開始しています…",
  "agent.newSession.blocked.archived":
    "アーカイブ済みのエージェントのため、セッションを開始できません。",
  "agent.newSession.blocked.paused":
    "一時停止中のエージェントのため、セッションを開始できません。",
  "agent.newSession.blocked.noRelease":
    "公開する前はセッションを開始できません。試してから公開すると開始できます。",
  "agent.glance.label": "エージェントの状況",
  "agent.glance.cost": "直近7日のコスト",
  "agent.glance.waiting": "回答待ち",
  "agent.glance.waitingNote": "担当者が回答するリクエスト",
  "agent.glance.running": "作業中",
  "agent.glance.runningNote": "いま実行中のセッション",
  "agent.glance.countsWithheld": "オーナーとアドミンのみ表示できます",
  "agent.glance.costWithheld":
    "オーナー・アドミンとエージェント管理者のみ表示できます",
  "agent.glance.costPartial": "一部未集計",
  "agent.ready.title": "有効にするまで",
  "agent.ready.on": "有効",
  "agent.ready.todo": "残りの手順あり",
  "agent.ready.stepDone": "(完了)",
  "agent.ready.stepTodo": "(未完了)",
  "agent.ready.credentials": "認証情報の接続",
  "agent.ready.credentialsNone": "このカードに認証情報は必要ありません。",
  "agent.ready.credentialsBound": "必要な{count}件をすべて接続しました。",
  "agent.ready.credentialsMissing": "接続が必要です: {names}",
  "agent.ready.credentialsUnknown": "接続状態を読み込めませんでした。",
  "agent.ready.release": "リリース",
  "agent.ready.releaseDone": "リリースが{count}件あります。",
  "agent.ready.releaseTodo":
    "カードタブでモデル接続とモデルを選んで保存すると、最初のリリースが作成されます。",
  "agent.ready.activate": "有効化",
  "agent.ready.notRunnable":
    "エージェントが「{status}」のため、新しいセッションはこのエージェントを使いません。",
  "agent.sessions.title": "最近のセッション",
  "agent.sessions.empty":
    "このエージェントで作られたセッションのうち、表示できるものはありません。",
  "agent.sessions.release": "リリース",
  "agent.sessions.open": "セッションを開く: {name}",
  "agent.sessions.all": "すべてのセッション",
  "agent.card.summaryTitle": "エージェントカード",
  "agent.card.subActive":
    "新しいセッションで使われるバージョンです。読み取り専用。",
  "agent.card.subDraft":
    "まだリリースしていない最新バージョンです。読み取り専用。",
  "agent.card.subReleased":
    "リリースは作成済みですが、まだ有効にしていないバージョンです。読み取り専用。",
  "agent.card.subStopped":
    "有効なリリースのバージョンですが、エージェントが「{status}」のため新しいセッションでは使われません。読み取り専用。",
  "agent.card.raw": "カードの原文",
  "agent.card.rawSub": "最新バージョン · 読み取り専用",
  "agent.card.rawSubActive": "リリース済みバージョン · 読み取り専用",
  "agent.card.edit": "詳細設定を編集",
  "agent.card.copy": "コピー",
  "agent.card.copied": "コピーしました",
  "agent.card.copyFailed":
    "コピーできませんでした。原文を選択して手動でコピーしてください。",
  "diff.caption": "{before} → {after}",
  "diff.added": "追加: ",
  "diff.removed": "削除: ",
  "diff.same": "2 つのバージョンのカードは同じです。",

  "agentAdmins.title": "エージェント管理者",
  "agentAdmins.intro":
    "担当チームとは別に、ここに追加した人やチームがこのエージェントのカード・リリース・接続した認証情報・エージェントキーを管理します。チームを追加すると、そのチームのメンバー全員が管理者になります。",
  "agentAdmins.empty":
    "エージェント管理者はまだいません。ワークスペースのオーナーとアドミンは、ここに追加しなくてもすべてのエージェントを管理できます。",
  "agentAdmins.person": "人",
  "agentAdmins.team": "チーム",
  "agentAdmins.remove": "外す",
  "agentAdmins.removeFor": "{name}を管理者から外す",
  "agentAdmins.removeTitle": "{name}を管理者から外しますか？",
  "agentAdmins.removeConsequence":
    "管理者として持っていた、このエージェントを管理する権限がなくなります。再び追加すると元に戻ります。",
  "agentAdmins.removeSelfConsequence":
    "自分を外すと、管理者権限がなくなります。所属チームが管理者でない限り、このエージェントを変更することも、自分を再追加することもできなくなります。",
  "agentAdmins.pick": "管理者に追加する人またはチーム",
  "agentAdmins.pickPlaceholder": "名前・メール・チーム名で検索",
  "agentAdmins.pickPeoplePlaceholder": "名前・メールで検索",
  "agentAdmins.pickLoading": "人とチームを読み込み中…",
  "agentAdmins.pickMyTeams":
    "所属しているチームの人だけ選べます。チームを管理者に追加するには、チーム管理の権限が必要です。",
  "agentAdmins.pickEmpty": "一致する人やチームはいません。",
  "agentAdmins.pickCount": "{count}件見つかりました。",
  "agentAdmins.alsoManaging": "担当チーム",
  "agentAdmins.alsoManagingNote":
    "担当チームでもあり、担当チームのメンバーはこの行がなくても全員が管理者です",
  "agentAdmins.nothingLeft":
    "追加できる人やチームがいません。有効なメンバーとチームはすべて管理者です。",
  "agentAdmins.nothingLeftMyTeams":
    "追加できる人がいません。所属しているチームの有効なメンバーはすべて管理者です。",
  "agentAdmins.since": "{date}から管理者",
  "agentAdmins.added": "{name}を管理者に追加しました。",
  "agentAdmins.removed": "{name}を管理者から外しました。",
  "agentAdmins.mine.title": "管理しているエージェント",
  "agentAdmins.mine.intro":
    "直接、またはチームを通じて管理者に指定されたエージェントです。開くとカードと管理者を管理できます。",
  "agentAdmins.mine.empty":
    "管理者に指定されているエージェントはまだありません。",
  "agentAdmins.mine.truncated": "最初の {count}件を表示しています。",
  "agents.intro":
    "エージェントは、カード・リリース・管理者を持つ作業者です。管理者はそのエージェントのセッションからのリクエストに回答します。",
  "agents.column.name": "名前",
  "agents.column.engine": "エンジン",
  "agents.column.channels": "接続チャネル",
  "agents.column.running": "実行中のセッション",
  "agents.channel.slack": "Slack",
  "agents.channel.github": "GitHub",
  "agents.column.state": "状態",
  "agents.slackActionShort": "Slack の対応が必要",
  "agent.back": "エージェント一覧",
  "agent.delete": "エージェントを削除",
  "agent.deleteHint":
    "新しいセッションを受け付けなくなり、Slack の接続とエージェントの API キーも切れます。過去のセッションはそのまま見られます。",
  "agent.deleteTitle": "エージェント「{name}」を削除しますか？",
  "agent.deleteConsequence":
    "元に戻せません。同じ識別子は新しいエージェントで使えます。",
  "agent.panel.none": "なし",
  "agent.card.releasedAt": "リリース {at}",

  "managingTeam.title": "担当チーム",
  "managingTeam.intro":
    "担当チームのメンバー全員がこのエージェントを管理します。担当チームは常に1つで、変更のみでき、有効なメンバーが1人以上必要です。",
  "managingTeam.noActiveMember":
    "この担当チームには有効なメンバーがいないため、このエージェントを管理する人がいません。チームにメンバーを追加してください。",
  "managingTeam.pick": "担当チームにするチーム",
  "managingTeam.pickPlaceholder": "チームを選ぶ",
  "managingTeam.change": "変更",
  "managingTeam.holding":
    "保管用に作られたチームなので、担当チームには選べません。ほかのチームを選んでください。",
  "managingTeam.saving": "保存中…",
  "managingTeam.audience":
    "担当チーム外の人にはこのエージェントが表示されず、このエージェントのセッションのうち自分のセッションと共有されたものだけが見えます。",
  "managingTeam.saved": "担当チームを「{name}」にしました。",
  "managingTeam.notAllowed": "自分が所属するチームだけを担当チームにできます。",
  "managingTeam.noChoices": "担当チームに選べるほかのチームがありません。",
  "agent.ownerless.badge": "管理者なし",
  "agent.ownerless.title": "このエージェントを管理する人がいません",
  "agent.ownerless.keepsRunning":
    "管理者がいないことで新しいセッションが止まることはありません。管理者を指定して、このエージェントを管理する人を決めてください。",
  "agent.ownerless.toAdmins": "管理者を指定",
  "agent.noApprover.toAdmins": "管理者を見る",
  "agent.ownerless.takeoverHint":
    "依頼者が無効化された既存のセッションは、別途引き継ぎが必要な場合があります。",
  "agent.takeovers.title": "引き継ぎを待つセッションがあります",
  "agent.takeovers.count": "引き継ぎを待つセッション {count}件",
  "agent.takeovers.since": "{at}から待機中",
  "agent.takeovers.oldestOnly": "待ち時間の長い{shown}件だけを表示しています。",
  "agent.takeovers.failed": "引き継ぎを待つセッションを読み込めませんでした。",
  "agents.ownerless.alert": "管理者がいないエージェント {count}件",
  "agents.ownerless.alertText":
    "管理者がいないことで実行が止まることはありません。エージェントごとに管理者を指定してください。",
  "agents.ownerless.show": "まとめて見る",
  "agents.ownerless.assign": "管理者を指定する",
  "ownerlessAgents.nav": "管理者のいないエージェント",
  "ownerlessAgents.title": "管理者のいないエージェント",
  "ownerlessAgents.description":
    "有効な管理者が一人もいないエージェントです。管理者が全員無効、管理者チームに有効なメンバーがいない、または管理者がまったくいない場合です。アーカイブしたエージェントは表示されません。",
  "ownerlessAgents.empty": "管理者のいないエージェントはありません。",
  "ownerlessAgents.emptyHint": "すべてのエージェントに有効な管理者がいます。",
  "ownerlessAgents.reason.no_admin": "管理者なし",
  "ownerlessAgents.reason.admins_inactive": "管理者が無効",
  "ownerlessAgents.since": "{at}から管理者なし",
  "ownerlessAgents.sinceUnknown": "開始時刻を確認中",
  "ownerlessAgents.truncated":
    "古い順に{shown}件だけ表示しています。全部で{count}件です。",
  "ownerlessAgents.assign": "管理者を指定",
  "ownerlessAgents.assignFor": "{name}の管理者を指定",
  "ownerlessAgents.assignDescription":
    "有効なメンバー一人か、有効なメンバーがいるチームを選んでください。指定するとこのエージェントは一覧から外れ、コマンド記録が残ります。",
  "ownerlessAgents.assigning": "指定しています…",
  "ownerlessAgents.assigned": "{agent}の管理者に{name}を指定しました。",
  "agents.tabs.ownerless": "管理者なし",
  "agent.readOnly":
    "このエージェントの設定は見るだけです。変更するのは担当チームのメンバーとエージェント管理者です。",
  "agents.flow.team": "担当チーム",
  "agents.flow.teamHint":
    "このチームのメンバー全員がエージェントを管理します。有効なメンバーがいないチームは選べません。",
  "agents.flow.teamRequired": "担当チームを選んでください。",
  "agents.flow.teamLocked": "作成後は管理者タブで変更します。",
  "agents.flow.noTeam":
    "所属するチームがないため、エージェントを作成できません。ワークスペースのアドミンにチームへの追加を依頼してください。",
  "agents.flow.noTeamAdmin":
    "チームがないため、エージェントを作成できません。先にチーム画面でチームを作成してください。",
  "agents.flow.toTeams": "チームへ",
  "slack.notConnectedReadOnly": "このエージェントはSlackに接続されていません。",
  "agents.flow.noConnection": "選んだ接続はこのモデルを提供していません",
  "agentCard.connection": "モデル接続",
  "agentCard.connectionPick": "接続を選んでください",
  "agentCard.connectionGone": "{id}（無効またはなくなった接続）",
  "agentCard.connectionHint":
    "エージェントがモデルを呼ぶ接続です。保存するとこの接続で新しいリリースが作成されます。",
  "agentCard.connectionNone":
    "有効なモデル接続がありません。インストールの owner が「設定 > エージェント接続 > モデル接続」で接続とモデルを追加する必要があります。",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch":
    "{connection}（このモデルを提供していません）",
  "agent.save.reason.model_not_in_connection": "接続が提供していないモデルです",
  "agent.save.reason.connection_unknown": "有効な接続ではありません",
  "agent.save.reason.runtime_unsupported":
    "この接続を動かすランタイムがインストールにありません",
  "agent.effective.connection": "モデル接続",
  "agent.rollback.connection": "モデル接続: {connection}",
  "agent.releases.field.connection": "モデル接続",
  "agent.releases.absent.workspaceRepositories":
    "ワークスペースが許可するすべてのリポジトリ",
  "agent.newSession.blocked.connection":
    "有効なリリースのモデル接続が無効になったか、そのモデルが接続から外れたため、セッションを開始できません。使える接続とモデルでリリースし直してください。",
  "agent.packages.title": "パッケージレジストリ",
  "agent.packages.description":
    "オンにすると、このエージェントのセッションが公開の npm・RubyGems・Go レジストリからパッケージを取得します。オフにすると次のリクエストから拒否します。",
  "agent.packages.switch": "公開レジストリから取得",
  "agent.packages.newDefault": "新しいエージェントの既定: オフ",
  "agent.packages.on": "オン",
  "agent.packages.off": "オフ",
};

export const githubKo = {
  "github.newTab": "(새 탭에서 열림)",
  "github.copied": "복사했습니다",
  "github.card.counts": "App {apps}개 · 계정 {accounts}곳",
  "github.card.none": "연결 없음",
  "github.card.addAccount": "조직 추가",
  "github.card.install": "{name} 설치",
  "github.empty.title": "아직 연결된 GitHub App이 없습니다",
  "github.empty.hint":
    "GitHub에서 App을 만들면 콘솔이 키를 받아 보관합니다. 만든 뒤 조직에 설치하면 여기 표에 나옵니다.",
  "github.empty.create": "GitHub App 만들기",
  "github.role.author": "작성용",
  "github.role.authorHint": "clone·push·PR을 이 App으로 합니다.",
  "github.role.reviewer": "리뷰 승인용",
  "github.role.reviewerHint":
    "PR에 리뷰를 남깁니다. GitHub는 PR을 연 App의 승인을 받지 않으므로 작성용과 다른 App이어야 합니다.",
  "github.apps.title": "GitHub App",
  "github.apps.idLine": "App ID {id}",
  "github.apps.hint":
    "에이전트가 GitHub에 접근할 때 쓰는 App입니다. 여기서 연결한 App만 에이전트가 쓸 수 있습니다.",
  "github.apps.label": "워크스페이스에 연결한 GitHub App",
  "github.apps.removeRow": "{name} 연결 해제",
  "github.apps.removeRowHint":
    "이 워크스페이스에서 App을 뗍니다. GitHub의 App과 설치는 그대로 남습니다.",
  "github.apps.keyLine": "App ID {id} · 키 {at} {by} 저장",
  "github.apps.keyLineAt": "App ID {id} · 키 {at} 저장",
  "github.apps.state.ok": "연결됨",
  "github.apps.state.short": "권한 추가 필요",
  "github.apps.state.pending": "승인 대기 {count}곳",
  "github.apps.state.rejected": "GitHub 인증 실패",
  "github.apps.state.unknown": "확인 못 함",
  "github.apps.menu": "{name} 메뉴",
  "github.apps.newKey": "새 키 등록",
  "github.apps.remove": "연결 해제",
  "github.apps.add": "App 추가",
  "github.apps.wide": "안내보다 넓은 권한",
  "github.apps.wideBody":
    "{list}. 플랫폼은 이 권한으로 토큰을 발급하지 않지만, 키가 새면 GitHub에서는 쓸 수 있습니다.",
  "github.apps.need":
    "{features} 기능을 쓰려면 이 App에 {permissions} 권한이 필요합니다. 더하면 GitHub가 설치한 계정마다 owner에게 승인을 요청합니다. 다시 설치하지 않아도 됩니다.",
  "github.apps.addPermissions": "GitHub에서 권한 추가",
  "github.apps.copyOwnerNote": "App 소유자에게 보낼 안내 복사",
  "github.apps.ownerNote":
    "GitHub App {name}에 권한을 더해 주세요: {permissions}.\n권한 설정: {url}\n저장하면 GitHub가 이 App을 설치한 계정마다 owner에게 승인을 요청합니다. 다시 설치하지 않아도 됩니다.",
  "github.apps.pendingLine":
    "{accounts}의 owner가 승인하면 그 계정 저장소에서도 이 App의 권한이 모두 동작합니다. 기다리는 승인: {permissions}",
  "github.apps.pendingSome": "새 권한",
  "github.apps.copyInstallNote": "owner에게 보낼 안내 복사",
  "github.apps.installNote":
    "GitHub App {name}의 권한 승인이 필요합니다: {permissions}.\n계정마다 설치 설정에서 승인해 주세요.\n{lines}",
  "github.follow.need":
    "에이전트가 연 PR의 리뷰와 CI 소식을 바로 받으려면 이 App에 아래를 더해 주세요. 더하기 전에도 조금 늦게 이어서 일합니다.",
  "github.follow.permissions": "권한: {permissions}",
  "github.follow.events": "이벤트: {events}",
  "github.follow.add": "GitHub에서 더하기",
  "github.apps.rejected":
    "GitHub가 이 App의 키를 받지 않습니다. 키가 지워졌다면 ⋯ 메뉴에서 새 키를 등록하고, App이 삭제됐다면 새 App을 추가해 저장소 고정을 옮기세요. 고정이 없는 저장소의 요청도 실패합니다.",
  "github.apps.removeTitle": "App 연결을 해제할까요?",
  "github.apps.removeUsage":
    "이 App에 고정된 저장소 {pinned}개, 지금 설정에서 쓰는 에이전트 {agents}, 끝나지 않은 세션 {sessions}개가 있습니다.",
  "github.apps.removeAgents.exact": "{count}개",
  "github.apps.removeAgents.atLeast": "적어도 {count}개",
  "github.apps.removeAgents.unknown": "(다 세지 못함)",
  "github.apps.removeUserLink":
    "멤버가 새로 GitHub 계정을 연결할 수 없게 됩니다(이미 연결한 계정은 그대로입니다).",
  "github.apps.removeHint":
    "고정된 저장소의 요청은 다른 App으로 고정을 옮길 때까지 거절됩니다. 같은 App을 다시 더하면 이 고정이 되살아납니다. GitHub의 App과 설치는 그대로 남습니다.",
  "github.apps.removeHeld":
    "멤버 GitHub 계정 연결이 이 App을 씁니다. 멤버 계정 연결을 다른 작성용 App으로 바꾼 뒤 해제할 수 있습니다.",
  "github.apps.removeUsageFailed":
    "이 App을 쓰는 저장소·에이전트·세션을 읽지 못해 해제할 수 없습니다. 창을 닫고 다시 여세요.",
  "github.apps.removed": "{name} 연결을 해제했습니다.",
  "github.add.title": "App 추가",
  "github.add.hint":
    "GitHub에서 새 App을 만들거나, 이미 있는 App을 App ID와 개인 키로 연결합니다.",
  "github.add.existing": "이미 있는 App 연결",
  "github.add.existingHint":
    "App ID와 개인 키 파일로 연결합니다. GitHub는 키의 공개 부분만 보관해서 예전에 받은 .pem을 다시 내려받을 수 없습니다. 파일이 없으면 App 설정 > Private keys에서 새로 만드세요.",
  "github.add.role": "App 용도",
  "github.add.riskTitle": "같은 에이전트의 작성과 승인",
  "github.add.risk":
    "같은 에이전트가 작성용 App으로 연 PR을 이 App으로 승인할 수 있고, 플랫폼은 이를 막지 않습니다. 승인은 PR에 보이지만, 권장 권한(Contents 읽기)인 App의 승인은 GitHub가 필수 리뷰로 세지 않습니다. 그래서 브랜치 규칙이 리뷰를 요구하면 병합에는 GitHub가 인정하는 다른 승인(보통 쓰기 권한이 있는 사람의 승인)이 필요합니다. 그런 규칙이 없는 저장소는 승인 없이도 병합할 수 있으니, 사람 리뷰가 꼭 필요하면 GitHub에서 필수 리뷰를 요구하세요.",
  "github.add.saved": "GitHub App을 연결했습니다.",
  "github.add.sameApp":
    "이미 다른 역할로 연결된 App입니다. 작성용과 리뷰 승인용은 다른 App이어야 합니다.",
  "github.add.noAuthorApp":
    "리뷰 승인용 App을 연결하려면 작성용 App이 먼저 있어야 합니다.",
  "github.newKey.title": "{name}의 새 키 등록",
  "github.newKey.hint":
    "GitHub의 App 설정 > Private keys에서 새 키를 만들어 여기에 저장합니다. 새 키로 동작하는 것을 확인한 뒤 GitHub에서 옛 키를 지우세요.",
  "github.newKey.saved": "새 키를 저장했습니다.",
  "github.appId": "App ID",
  "github.appIdHint": "GitHub App 설정 페이지 위쪽에 있는 숫자입니다.",
  "github.appIdMissing": "App ID를 숫자로 넣어 주세요.",
  "github.appIdRange":
    "App ID가 올바르지 않습니다. GitHub App 설정 페이지의 'App ID' 숫자를 넣어 주세요.",
  "github.key": "Private key (.pem)",
  "github.keyHint":
    "키는 GitHub에서 확인한 뒤 암호화해 저장하고, 저장한 뒤에는 다시 보여 주지 않습니다. 저장했으면 내려받은 파일은 지우세요.",
  "github.keyMissing": ".pem 파일을 골라 주세요.",
  "github.privateKeysLink": "GitHub 문서: 개인 키 관리",
  "github.save": "확인하고 저장",
  "github.connect": "연결",
  "github.invalidKey":
    "이 파일은 RSA private key가 아닙니다. GitHub App 페이지의 Private keys에서 받은 .pem 파일을 고르세요.",
  "github.rejected":
    "GitHub가 이 App ID와 키를 받지 않았습니다. App ID와, 그 App에서 받은 키인지 확인하세요.",
  "github.saveUnreachable":
    "GitHub에 연결하지 못해 저장하지 않았습니다. 잠시 뒤 다시 시도하세요.",
  "github.saveRefused":
    "GitHub가 App 확인 요청을 거절해 저장하지 않았습니다. 다시 해도 낫지 않습니다. App의 키와 권한, GitHub의 IP allow list 등을 확인하세요.",
  "github.saveApiBase":
    "GitHub가 App을 찾지 못해 저장하지 않았습니다. 설치의 GitHub API 주소와 그 App에 대한 접근 권한을 확인하세요.",
  "github.newApp": "새 App 만들기",
  "github.newAppHint":
    "GitHub에서 Create를 한 번 누르면 콘솔이 App ID·개인 키·client secret을 받아 저장합니다. pem 파일을 다루지 않습니다.",
  "github.newApp.owner": "App 소유자",
  "github.newApp.org": "조직",
  "github.newApp.orgHint": "조직 소유자만 만들 수 있습니다.",
  "github.newApp.orgLogin": "조직 이름",
  "github.newApp.orgLoginMissing":
    "GitHub 조직 이름(영문·숫자·하이픈, 39자 이하)을 적어 주세요.",
  "github.newApp.user": "내 개인 계정",
  "github.newApp.userHint":
    "계정 주인이 떠나도 App은 그 개인 계정에 남습니다. 시험용에만 권합니다.",
  "github.newApp.scope": "설치 범위",
  "github.newApp.private": "이 계정에서만 (비공개 App)",
  "github.newApp.privateHint": "App을 소유한 계정에만 설치할 수 있습니다.",
  "github.newApp.public": "여러 조직에서 (공개 App)",
  "github.newApp.publicHint":
    "다른 조직도 설치할 수 있게 됩니다. 콘솔은 에이전트가 고른 저장소에만 토큰을 받습니다.",
  "github.newApp.actions": "workflow 실행 권한 포함",
  "github.newApp.actionsHint":
    "workflow 파일 수정(workflows 쓰기)과 CI 결과 보기(actions·checks 읽기)는 늘 받습니다. 체크하면 에이전트가 workflow를 직접 실행할 수 있게 actions 쓰기를 받습니다. 나중에 더해도 다시 설치할 필요는 없습니다.",
  "github.newApp.next":
    "GitHub로 이동해 이름을 확인하고 Create를 누릅니다. 콘솔로 돌아오면 키가 저장됩니다(1시간 안에 마쳐야 합니다). 그다음 설치 화면에서 저장소를 고릅니다.",
  "github.newApp.submit": "GitHub에서 만들기",
  "github.newApp.blocked":
    "CONSOLE_ORIGIN이 설정되지 않아 GitHub가 콘솔로 돌아올 주소가 없습니다. 운영자에게 콘솔 주소 설정을 요청하거나 '이미 있는 App 연결'을 쓰세요.",
  "github.newApp.working": "GitHub에서 만든 App을 저장하는 중…",
  "github.newApp.done": "App을 저장했습니다. 설치 화면으로 이동합니다.",
  "github.newApp.stateInvalid":
    "이 링크는 만료되었거나 이미 쓰였습니다. {menu.workspaceSettings} > {menu.group.connections} > {menu.github}에서 다시 시작하세요.",
  "github.newApp.codeRejected":
    "GitHub가 이 요청을 받지 않았습니다(만료되었거나 이미 쓰였습니다). 다시 시작하세요.",
  "github.newApp.changed":
    "그사이 다른 App이 등록되어 이 App은 저장하지 않았습니다. GitHub에 만들어진 App은 필요 없으면 지우세요.",
  "github.newApp.storeFailed":
    "App은 GitHub에 만들어졌지만 키를 저장하지 못했습니다. App 설정에서 새 개인 키를 만들어 '이미 있는 App 연결'로 연결하세요.",
  "github.newApp.openApp": "GitHub에서 App 열기",
  "github.newApp.back": "{menu.github} 설정으로",
  "github.newApp.webhookFailed":
    "App을 저장했지만 webhook URL을 GitHub에 넣지 못했습니다",
  "github.newApp.webhookFailedHint":
    "GitHub에는 이 App을 만들 때의 webhook URL이 남아 있습니다. 다시 시도하거나, 설치를 이어간 뒤 {menu.workspaceSettings} > {menu.group.connections} > {menu.github}의 '수신 주소'를 비웠다가 다시 저장하세요.",
  "github.newApp.webhookFailedHintMember":
    "GitHub에는 이 App을 만들 때의 webhook URL이 남아 있습니다. 설치는 이어갈 수 있습니다. 오너에게 {menu.workspaceSettings} > {menu.group.connections} > {menu.github}의 '수신 주소'를 비웠다가 다시 저장해 달라고 하세요.",
  "github.newApp.install": "GitHub에 설치하기",
  "github.newApp.retryFailed": "다시 시도했지만 이번에도 넣지 못했습니다.",
  "github.install.done": "GitHub 설치를 연결했습니다.",
  "github.install.stateInvalid":
    "설치는 GitHub에 있지만, 시작한 지 1시간이 지났거나 이미 쓰인 링크라 연결한 사람을 기록하지 않았습니다.",
  "github.install.notRecorded":
    "설치는 GitHub에 있지만 연결한 사람을 기록하지 못했습니다.",
  "github.table.title": "설치된 계정",
  "github.table.label": "GitHub App을 설치한 조직과 개인 계정",
  "github.table.hint":
    "App을 설치한 조직과 개인 계정입니다. 어느 저장소까지 열지는 설치할 때 GitHub에서 정합니다.",
  "github.table.name": "이름",
  "github.table.type": "유형",
  "github.table.repositories": "저장소",
  "github.table.app": "App",
  "github.table.connectedBy": "연결한 사람",
  "github.table.connected": "연결",
  "github.table.connectedAt": "연결 {at}",
  "github.table.status": "상태",
  "github.table.menu": "메뉴",
  "github.table.type.organization": "조직",
  "github.table.type.user": "개인 계정",
  "github.table.reposAll": "전체 {count}개",
  "github.table.reposAllUnknown": "전체",
  "github.table.reposSelected": "{count}개 선택",
  "github.table.reposSelectedUnknown": "골라서",
  "github.table.installedAt": "설치 {at}",
  "github.table.connectedLine": "연결: {by}",
  "github.table.state.active": "연결됨",
  "github.table.state.approval_pending": "승인 대기",
  "github.table.state.suspended": "중지됨",
  "github.table.state.unknown": "확인 못 함",
  "github.table.rowMenu": "{name} 메뉴",
  "github.table.manage": "GitHub에서 관리",
  "github.table.approve": "GitHub에서 승인",
  "github.table.empty": "아직 GitHub App을 설치한 계정이 없습니다.",
  "github.table.readAt": "GitHub에서 읽음",
  "github.ownApps.title": "자기 App을 쓰는 저장소",
  "github.ownApps.hint":
    "설정 파일로 가져온 저장소 중 자기 GitHub App으로 GitHub에 연결하는 저장소입니다. 키를 바꿔도 저장소와 App, 설치는 그대로이고 실행 중인 세션은 멈추지 않습니다.",
  "github.ownApps.app": "App ID {app} · 설치 ID {installation}",
  "github.ownApps.stored": "개인 키 저장됨",
  "github.ownApps.replace": "개인 키 바꾸기",
  "github.repos.title": "저장소",
  "github.repos.hint":
    "설치마다 GitHub가 허용한 저장소와, 브랜치와 저장소를 맡을 App을 정합니다.",
  "github.repos.empty": "에이전트가 고른 저장소가 없습니다.",
  "github.repos.lastUsed": "마지막 사용",
  "github.repos.neverUsed": "없음",
  "github.repos.manage": "저장소 관리",
  "github.sheet.title": "저장소",
  "github.sheet.close": "닫기",
  "github.sheet.hint":
    "설치마다 GitHub가 허용한 저장소입니다. 브랜치와 저장소를 맡을 App은 행 메뉴에서 바꿉니다.",
  "github.sheet.installation": "{account} · {app} ({count}개)",
  "github.sheet.tableOf": "{account} · {app} 설치의 저장소",
  "github.sheet.col.repository": "저장소",
  "github.sheet.col.agents": "에이전트",
  "github.sheet.col.status": "상태",
  "github.sheet.col.menu": "메뉴",
  "github.sheet.rowMenu": "{name} 메뉴",
  "github.sheet.branch": "기본 브랜치 바꾸기",
  "github.sheet.branchTitle": "{name}의 기본 브랜치",
  "github.sheet.pins": "맡을 App 바꾸기",
  "github.sheet.pinsTitle": "{name} 저장소를 맡을 App",
  "github.sheet.pinsHint":
    "이 저장소의 토큰은 고른 App이 발급합니다. 이 저장소에 닿지 않는 App을 고르면 그 App을 저장소에 설치할 때까지 요청이 거절됩니다.",
  "github.sheet.pinsSaved": "{name} 저장소를 맡을 App을 바꿨습니다.",
  "github.sheet.unpinned": "고정 안 함",
  "github.sheet.notReaching": "{name} (이 저장소에 설치 안 됨)",
  "github.sheet.outside": "접근할 수 없는 저장소",
  "github.sheet.outsideHint":
    "에이전트가 골랐지만 지금 어느 설치도 닿지 않는 저장소입니다. 설치가 사라져도 여기 남습니다.",
  "github.sheet.outsideBadge": "설치 밖",
  "github.repo.pickHint":
    "GitHub가 App 설치에 허용한 저장소입니다. 목록에 없으면 GitHub에서 App 설치에 저장소를 더하세요.",
  "github.repo.pickEmpty": "이 설치에 허용된 저장소가 없습니다.",
  "github.repo.pickNoApp": "작성용 App을 먼저 연결하세요.",
  "github.repo.pickNameHeld":
    "같은 이름을 쓰던 다른 저장소의 항목이 남아 있습니다. GitHub에서 이름이 바뀐 그 저장소를 먼저 한 번 고르면 항목이 새 이름으로 바뀝니다.",
  "github.repo.notPublished":
    "먼저 에이전트를 게시해야 GitHub 저장소를 켤 수 있습니다.",
  "github.repo.pickNoInstallation":
    "App이 아직 어디에도 설치되지 않았습니다. GitHub에서 App을 설치하세요.",
  "github.repo.installationReviewer": "{account} (리뷰 승인용 App)",
  "github.repo.installationChoose": "설치를 고르세요",
  "github.repo.installation": "설치된 계정",
  "github.repo.private": "비공개",
  "github.repo.branch": "기본 브랜치",
  "github.repo.branchHint":
    "세션이 이 브랜치에서 시작합니다. 바꾸면 이 저장소에서 실행 중인 세션은 다음 저장소 요청부터 거절됩니다.",
  "github.repo.branchInvalid":
    "브랜치 이름이 올바르지 않습니다. 공백과 ~ ^ : ? * [ \\ 없이 {max}자까지 쓰고, .. @{ // /.를 넣거나 - / .로 시작하거나 / .lock으로 끝낼 수 없습니다.",
  "github.repo.branchMissing":
    "GitHub의 이 저장소에 그런 브랜치가 없습니다. 이름을 확인하세요.",
  "github.repo.branchUnread":
    "작성용 App이 이 저장소에 설치되어 있지 않아 브랜치를 확인할 수 없습니다. GitHub에서 App을 설치한 뒤 다시 저장하세요.",
  "github.repo.save": "저장",
  "github.repo.saved": "{name}의 기본 브랜치를 바꿨습니다: {branch}",
  "github.repo.conflict":
    "다른 곳에서 이 저장소를 먼저 바꿨습니다. 새로 읽은 값을 확인하고 다시 저장하세요.",
  "github.feature.base": "PR 작성·수정",
  "github.feature.baseHint": "clone, push, PR 열기와 코멘트",
  "github.feature.actions": "workflow 실행",
  "github.feature.actionsHint":
    "에이전트가 스스로 허용 목록의 workflow를 실행하고, 다시 돌리고, 취소합니다.",
  "github.feature.actionsHelp":
    "push와 PR로 도는 CI는 이 스위치와 상관없이 GitHub가 돌립니다.",
  "github.feature.workflows": "workflow 수정·CI 조회",
  "github.feature.workflowsHelp":
    ".github/workflows 아래 파일을 바꾼 commit도 push합니다. CI 결과는 세션 저장소의 것만 읽습니다.",
  "github.feature.workflowsHint":
    "에이전트가 스스로 workflow 파일을 고쳐 push하고, CI 결과를 읽습니다.",
  "github.feature.review": "PR 리뷰 승인",
  "github.feature.reviewHint":
    "PR에 코멘트·변경 요청·승인 리뷰를 남깁니다. 리뷰 승인용 App이 있어야 켤 수 있습니다.",
  "github.feature.merge": "PR 병합",
  "github.feature.mergeHint":
    "사람이 부탁하면 누가 연 PR이든 병합합니다. 필요한 검사와 리뷰는 저장소의 규칙이 정합니다. 에이전트의 GitHub 화면에서도 켜야 합니다.",
  "github.ceiling.hint":
    "에이전트마다 켜는 것은 에이전트의 GitHub 화면에서 합니다. 여기서 끄면 하던 세션도 다음 GitHub 요청부터 따릅니다.",
  "github.ceiling.always": "항상 켬",
  "github.ceiling.agentsUsing": "지금 설정에서 켠 에이전트 {count}개",
  "github.ceiling.viaApp": "{name} App으로 · {using}",
  "github.ceiling.appShort": "App 권한 필요",
  "github.ceiling.pending": "일부 계정 승인 대기",
  "github.ceiling.saving": "{feature} 저장하는 중…",
  "github.ceiling.saved": "{feature} 저장했습니다",
  "github.ceiling.failed": "저장하지 못해 스위치를 저장된 값으로 되돌렸습니다.",
  "github.ceiling.conflict":
    "다른 곳에서 먼저 바꿨습니다. 스위치를 지금 저장된 값으로 되돌렸습니다.",
  "github.ceiling.lowerTitle": "기능을 끌까요?",
  "github.ceiling.lowerBody":
    "{feature} 기능을 끕니다(지금 설정에서 켠 에이전트 {count}개). 앞 설정으로 도는 세션도 다음 GitHub 요청부터 거절됩니다.",
  "github.ceiling.lowerBodyNoCount":
    "{feature} 기능을 끕니다. 앞 설정으로 도는 세션도 다음 GitHub 요청부터 병합이 거절됩니다.",
  "github.ceiling.lowerConfirm": "끄기",
  "github.permissions.level.read": "읽기",
  "github.permissions.level.write": "쓰기",
  "github.permissions.level.admin": "관리",
  "github.permissions.name.contents": "Contents",
  "github.permissions.name.pull_requests": "Pull requests",
  "github.permissions.name.metadata": "Metadata",
  "github.permissions.name.actions": "Actions",
  "github.permissions.name.checks": "Checks",
  "github.permissions.name.issues": "Issues",
  "github.permissions.name.workflows": "Workflows",
  "github.permissions.name.administration": "Administration",
  "github.permissions.name.vulnerability_alerts": "Dependabot alerts",
  "github.webhook.title": "수신 주소",
  "github.webhook.hint":
    "저장소에 새 변경이 올라오면 GitHub가 이 주소(웹훅)로 알립니다. 비우면 스킬 저장소의 새 버전을 하루 한 번만 확인합니다.",
  "github.webhook.scope": "이 서버의 모든 워크스페이스에 적용됩니다.",
  "github.webhook.invalid":
    "https 주소여야 하고 ?·#·계정 정보는 넣을 수 없습니다. 경로(/werft 등)는 넣을 수 있습니다.",
  "github.webhook.preview": "GitHub App의 webhook URL",
  "github.webhook.previewNone":
    "주소가 없어 GitHub App은 webhook을 받지 않습니다.",
  "github.webhook.apps":
    "저장하면 아래 GitHub App {count}개의 webhook URL을 GitHub에서 이 주소로 바꿉니다.",
  "github.webhook.appsNone":
    "webhook secret이 저장된 GitHub App이 없어 GitHub에서 바꿀 App은 없습니다.",
  "github.webhook.appShared": "{name} (다른 워크스페이스 {count}곳에도 연결됨)",
  "github.webhook.otherWorkspaces":
    "다른 워크스페이스에 연결된 App도 함께 바뀝니다. 그 워크스페이스에 webhook이 들어오는 주소도 이 주소가 됩니다.",
  "github.webhook.save": "저장",
  "github.webhook.clear": "비우기",
  "github.webhook.saved": "GitHub 알림을 받는 주소를 저장했습니다.",
  "github.webhook.savedApps":
    "GitHub 알림을 받는 주소를 저장하고 GitHub App {count}개의 webhook URL을 바꿨습니다.",
  "github.webhook.cleared":
    "GitHub 알림을 받는 주소를 비웠습니다. GitHub App에 걸린 webhook URL은 바꾸지 않았습니다.",
  "github.webhook.failedTitle": "webhook URL을 바꾸지 못한 App이 있습니다",
  "github.webhook.failedHint":
    "주소는 저장되었습니다. 아래 App에는 GitHub에 예전 URL이 남아 있습니다.",
  "github.webhook.failedLine": "{name}: {reason}",
  "github.webhook.retry": "다시 시도",
  "github.webhook.retried": "남은 App의 webhook URL을 모두 바꿨습니다.",
  "github.webhook.unset": "저장된 주소가 없습니다. 먼저 주소를 저장하세요.",
  "github.webhook.reason.githubRejected":
    "GitHub가 App의 키를 받지 않았습니다. 키가 폐기되었거나 App이 삭제되었습니다.",
  "github.webhook.reason.urlRefused":
    "GitHub가 이 주소를 받지 않았습니다. 인터넷에서 닿는 https 주소인지 확인하세요.",
  "github.webhook.reason.githubUnreachable":
    "GitHub가 응답하지 않았습니다. 잠시 뒤 다시 시도하세요.",
  "github.webhook.reason.keyUnreadable":
    "이 서버의 마스터 키로 App의 키를 열 수 없습니다.",
  "github.webhook.reason.notFound":
    "더 이상 이 설치의 webhook을 받는 App이 아닙니다.",
};

export const githubEn: Record<keyof typeof githubKo, string> = {
  "github.newTab": "(opens in a new tab)",
  "github.copied": "Copied",
  "github.card.counts": "{apps} Apps · {accounts} accounts",
  "github.card.none": "Not connected",
  "github.card.addAccount": "Add organization",
  "github.card.install": "Install {name}",
  "github.empty.title": "No GitHub App connected yet",
  "github.empty.hint":
    "Create an App on GitHub and the console receives and keeps its key. Install it on an organization and it shows in the table here.",
  "github.empty.create": "Create a GitHub App",
  "github.role.author": "Author",
  "github.role.authorHint": "Clones, pushes and opens pull requests.",
  "github.role.reviewer": "Reviewer",
  "github.role.reviewerHint":
    "Reviews pull requests. GitHub refuses an approval from the App that opened the pull request, so it must be another App.",
  "github.apps.title": "GitHub Apps",
  "github.apps.idLine": "App ID {id}",
  "github.apps.hint":
    "The Apps agents reach GitHub with. Agents can use only the Apps connected here.",
  "github.apps.label": "GitHub Apps connected to the workspace",
  "github.apps.removeRow": "Disconnect {name}",
  "github.apps.removeRowHint":
    "Removes the App from this workspace. The App and its installations stay on GitHub.",
  "github.apps.keyLine": "App ID {id} · key saved {at} by {by}",
  "github.apps.keyLineAt": "App ID {id} · key saved {at}",
  "github.apps.state.ok": "Connected",
  "github.apps.state.short": "Needs permissions",
  "github.apps.state.pending": "Pending at {count}",
  "github.apps.state.rejected": "GitHub auth failed",
  "github.apps.state.unknown": "Not checked",
  "github.apps.menu": "{name} menu",
  "github.apps.newKey": "Register a new key",
  "github.apps.remove": "Disconnect",
  "github.apps.add": "Add App",
  "github.apps.wide": "Wider than guided",
  "github.apps.wideBody":
    "{list}. The platform issues no token with these, but a leaked key could use them on GitHub.",
  "github.apps.need":
    "{features} needs {permissions} on this App. Once added, GitHub asks the owner of each account it is installed on to approve. No reinstall is needed.",
  "github.apps.addPermissions": "Add permissions on GitHub",
  "github.apps.copyOwnerNote": "Copy a note for the App owner",
  "github.apps.ownerNote":
    "Please add permissions to the GitHub App {name}: {permissions}.\nPermissions: {url}\nOnce saved, GitHub asks the owner of each account it is installed on to approve. No reinstall is needed.",
  "github.apps.pendingLine":
    "Once the owners of {accounts} approve {permissions}, all of this App's permissions work in those accounts' repositories too.",
  "github.apps.pendingSome": "the new permissions",
  "github.apps.copyInstallNote": "Copy a note for the owners",
  "github.apps.installNote":
    "The GitHub App {name} is waiting for approval of: {permissions}.\nPlease approve it in each account's installation settings.\n{lines}",
  "github.follow.need":
    "To hear of reviews and CI on the pull requests agents open right away, add these to this App. Agents carry on without them too, a little later.",
  "github.follow.permissions": "Permissions: {permissions}",
  "github.follow.events": "Events: {events}",
  "github.follow.add": "Add on GitHub",
  "github.apps.rejected":
    "GitHub does not accept this App's key. If the key was deleted, register a new one from the ⋯ menu; if the App was deleted, add a new App and move the repository pins to it. Requests for repositories without a pin fail too.",
  "github.apps.removeTitle": "Disconnect this App?",
  "github.apps.removeUsage":
    "Repositories pinned to it: {pinned}. Agents using it in their current settings: {agents}. Sessions on it not ended: {sessions}.",
  "github.apps.removeAgents.exact": "{count}",
  "github.apps.removeAgents.atLeast": "at least {count}",
  "github.apps.removeAgents.unknown": "not all could be counted",
  "github.apps.removeUserLink":
    "Members can no longer link new GitHub accounts (accounts already linked stay).",
  "github.apps.removeHint":
    "Requests for pinned repositories are refused until their pins move to another App. Adding the same App again brings these pins back. The App and its installations stay on GitHub.",
  "github.apps.removeHeld":
    "Member GitHub account linking uses this App. Switch it to another author App, then disconnect this one.",
  "github.apps.removeUsageFailed":
    "Could not read the repositories, agents and sessions that use this App, so it cannot be disconnected. Close this and open it again.",
  "github.apps.removed": "Disconnected {name}.",
  "github.add.title": "Add App",
  "github.add.hint":
    "Create a new App on GitHub, or connect one that exists with its App ID and private key.",
  "github.add.existing": "Connect an existing App",
  "github.add.existingHint":
    "Connect with the App ID and a private key file. GitHub keeps only the public part of a key, so a .pem downloaded before cannot be downloaded again. Without the file, generate a new one under the App's settings > Private keys.",
  "github.add.role": "App purpose",
  "github.add.riskTitle": "One agent opening and approving",
  "github.add.risk":
    "An agent can approve, with this App, a pull request it opened with the author App; the platform does not stop it. The approval shows on the pull request, but GitHub does not count an approval from an App with the recommended permission (Contents read) toward required reviews. So where a branch rule requires a review, merging still needs another approval GitHub counts, usually from a person with write access. A repository with no such rule can merge without any approval; if a person's review must be required, require reviews on GitHub.",
  "github.add.saved": "Connected the GitHub App.",
  "github.add.sameApp":
    "This App is already connected in another role. The author and reviewer Apps must differ.",
  "github.add.noAuthorApp": "Connect an author App before a reviewer App.",
  "github.newKey.title": "New key for {name}",
  "github.newKey.hint":
    "Generate a new key under the App's settings > Private keys on GitHub and save it here. Once the new key works, delete the old one on GitHub.",
  "github.newKey.saved": "Saved the new key.",
  "github.appId": "App ID",
  "github.appIdHint":
    "The number at the top of the GitHub App's settings page.",
  "github.appIdMissing": "Enter the App ID as a number.",
  "github.appIdRange":
    "This is not a valid App ID. Enter the 'App ID' number from the GitHub App settings page.",
  "github.key": "Private key (.pem)",
  "github.keyHint":
    "The key is checked with GitHub, then stored encrypted and never shown again. Delete the downloaded file once it is saved.",
  "github.keyMissing": "Choose the .pem file.",
  "github.privateKeysLink": "GitHub docs: managing private keys",
  "github.save": "Check and save",
  "github.connect": "Connect",
  "github.invalidKey":
    "This file is not an RSA private key. Choose the .pem file from the GitHub App's Private keys.",
  "github.rejected":
    "GitHub did not accept this App ID and key. Check the App ID and that the key belongs to that App.",
  "github.saveUnreachable":
    "GitHub could not be reached, so nothing was saved. Try again shortly.",
  "github.saveRefused":
    "GitHub refused the request to check the App, so nothing was saved. Trying again does not help. Check the App's key and permissions, GitHub's IP allow list and the like.",
  "github.saveApiBase":
    "GitHub did not find the App, so nothing was saved. Check this installation's GitHub API address and the access to that App.",
  "github.newApp": "Create a new App",
  "github.newAppHint":
    "Click Create once on GitHub and the console receives and stores the App ID, private key and client secret. No .pem file to handle.",
  "github.newApp.owner": "App owner",
  "github.newApp.org": "An organization",
  "github.newApp.orgHint": "Only organization owners can create it.",
  "github.newApp.orgLogin": "Organization name",
  "github.newApp.orgLoginMissing":
    "Enter the GitHub organization name (letters, digits and hyphens, up to 39).",
  "github.newApp.user": "My personal account",
  "github.newApp.userHint":
    "The App stays tied to the account if its owner leaves. Use it for trials only.",
  "github.newApp.scope": "Installation scope",
  "github.newApp.private": "This account only (private App)",
  "github.newApp.privateHint":
    "It can be installed only on the account that owns it.",
  "github.newApp.public": "Several organizations (public App)",
  "github.newApp.publicHint":
    "Other organizations can install it too. The console gets tokens only for the repositories agents pick.",
  "github.newApp.actions": "Include permission to run workflows",
  "github.newApp.actionsHint":
    "Editing workflow files (workflows write) and seeing CI results (actions and checks read) are always asked for. Checking this asks for actions write, so agents can run workflows directly. Adding it later needs no reinstall.",
  "github.newApp.next":
    "On GitHub, check the name and click Create. Back in the console the key is stored (finish within an hour). Then pick repositories on the install screen.",
  "github.newApp.submit": "Create on GitHub",
  "github.newApp.blocked":
    "CONSOLE_ORIGIN is not set, so GitHub has no console address to come back to. Ask the operator to set it, or use 'Connect an existing App'.",
  "github.newApp.working": "Saving the App created on GitHub…",
  "github.newApp.done": "Saved the App. Going to the install screen.",
  "github.newApp.stateInvalid":
    "This link has expired or was already used. Start again from {menu.workspaceSettings} > {menu.group.connections} > {menu.github}.",
  "github.newApp.codeRejected":
    "GitHub did not accept this request (it expired or was already used). Start again.",
  "github.newApp.changed":
    "Another App was registered in the meantime, so this one was not stored. Delete the App GitHub created if you do not need it.",
  "github.newApp.storeFailed":
    "The App was created on GitHub but its key could not be stored. Generate a new private key in the App's settings and connect it with 'Connect an existing App'.",
  "github.newApp.openApp": "Open the App on GitHub",
  "github.newApp.back": "Back to {menu.github} settings",
  "github.newApp.webhookFailed":
    "Saved the App, but its webhook URL could not be set on GitHub",
  "github.newApp.webhookFailedHint":
    "GitHub keeps the webhook URL the App was made with. Retry, or go on to install and later clear and save again the Receiving address in {menu.workspaceSettings} > {menu.group.connections} > {menu.github}.",
  "github.newApp.webhookFailedHintMember":
    "GitHub keeps the webhook URL the App was made with. You can still install it. Ask an owner to clear and save again the Receiving address in {menu.workspaceSettings} > {menu.group.connections} > {menu.github}.",
  "github.newApp.install": "Install on GitHub",
  "github.newApp.retryFailed":
    "Retried, and it could not be set this time either.",
  "github.install.done": "Connected the GitHub installation.",
  "github.install.stateInvalid":
    "The installation is on GitHub, but the link was over an hour old or already used, so who connected it was not recorded.",
  "github.install.notRecorded":
    "The installation is on GitHub, but who connected it could not be recorded.",
  "github.table.title": "Installed accounts",
  "github.table.label":
    "Organizations and personal accounts the GitHub Apps are installed on",
  "github.table.hint":
    "Organizations and personal accounts the App is installed on. Which repositories open is set in GitHub when installing.",
  "github.table.name": "Name",
  "github.table.type": "Type",
  "github.table.repositories": "Repositories",
  "github.table.app": "App",
  "github.table.connectedBy": "Connected by",
  "github.table.connected": "Connection",
  "github.table.connectedAt": "Connected {at}",
  "github.table.status": "Status",
  "github.table.menu": "Menu",
  "github.table.type.organization": "Organization",
  "github.table.type.user": "Personal",
  "github.table.reposAll": "All {count}",
  "github.table.reposAllUnknown": "All",
  "github.table.reposSelected": "{count} selected",
  "github.table.reposSelectedUnknown": "Selected",
  "github.table.installedAt": "Installed {at}",
  "github.table.connectedLine": "Connected: {by}",
  "github.table.state.active": "Connected",
  "github.table.state.approval_pending": "Pending",
  "github.table.state.suspended": "Suspended",
  "github.table.state.unknown": "Not checked",
  "github.table.rowMenu": "{name} menu",
  "github.table.manage": "Manage on GitHub",
  "github.table.approve": "Approve on GitHub",
  "github.table.empty": "No account has installed a GitHub App yet.",
  "github.table.readAt": "Read from GitHub",
  "github.ownApps.title": "Repositories with their own App",
  "github.ownApps.hint":
    "Repositories from a settings file that connect to GitHub with an App of their own. Replacing the key keeps the repository, its App and its installation, and stops no running session.",
  "github.ownApps.app": "App ID {app} · installation ID {installation}",
  "github.ownApps.stored": "private key saved",
  "github.ownApps.replace": "Replace private key",
  "github.repos.title": "Repositories",
  "github.repos.hint":
    "The repositories GitHub allows on each installation, and which App handles their branches.",
  "github.repos.empty": "No agent has picked a repository.",
  "github.repos.lastUsed": "Last used",
  "github.repos.neverUsed": "Never",
  "github.repos.manage": "Manage repositories",
  "github.sheet.title": "Repositories",
  "github.sheet.close": "Close",
  "github.sheet.hint":
    "What GitHub lets each installation reach. Change a branch or the App that handles a repository from its row menu.",
  "github.sheet.installation": "{account} · {app} ({count})",
  "github.sheet.tableOf": "Repositories of the {account} · {app} installation",
  "github.sheet.col.repository": "Repository",
  "github.sheet.col.agents": "Agents",
  "github.sheet.col.status": "Status",
  "github.sheet.col.menu": "Menu",
  "github.sheet.rowMenu": "{name} menu",
  "github.sheet.branch": "Change default branch",
  "github.sheet.branchTitle": "Default branch of {name}",
  "github.sheet.pins": "Change handling App",
  "github.sheet.pinsTitle": "App that handles {name}",
  "github.sheet.pinsHint":
    "The chosen App issues this repository's tokens. Choosing one that does not reach the repository refuses requests until it is installed there.",
  "github.sheet.pinsSaved": "Changed the App that handles {name}.",
  "github.sheet.unpinned": "Not pinned",
  "github.sheet.notReaching": "{name} (not installed on this repository)",
  "github.sheet.outside": "Repositories without access",
  "github.sheet.outsideHint":
    "Repositories agents picked that no installation reaches now. They stay here when an installation goes away.",
  "github.sheet.outsideBadge": "Outside",
  "github.repo.pickHint":
    "The repositories GitHub lets the App's installation reach. If one is missing, add it to the App's installation on GitHub.",
  "github.repo.pickEmpty": "This installation reaches no repository.",
  "github.repo.pickNoApp": "Connect an author App first.",
  "github.repo.pickNameHeld":
    "Another repository's entry still holds this name. Pick that repository, renamed on GitHub, once first and its entry takes the new name.",
  "github.repo.notPublished":
    "Publish the agent first to turn on a GitHub repository.",
  "github.repo.pickNoInstallation":
    "The App is not installed anywhere yet. Install it on GitHub.",
  "github.repo.installationReviewer": "{account} (reviewer App)",
  "github.repo.installationChoose": "Choose an installation",
  "github.repo.installation": "Installed account",
  "github.repo.private": "Private",
  "github.repo.branch": "Default branch",
  "github.repo.branchHint":
    "Sessions start from this branch. A change refuses the next repository request of sessions running on it.",
  "github.repo.branchInvalid":
    "That is not a valid branch name. Use up to {max} characters without spaces or ~ ^ : ? * [ \\; it cannot contain .. @{ // or /., start with - / or ., or end with / or .lock.",
  "github.repo.branchMissing":
    "This repository has no such branch on GitHub. Check the name.",
  "github.repo.branchUnread":
    "The author App is not installed on this repository, so its branches cannot be checked. Install the App on GitHub and save again.",
  "github.repo.save": "Save",
  "github.repo.saved": "{name} now starts from {branch}.",
  "github.repo.conflict":
    "Someone changed this repository first. Check the values just read and save again.",
  "github.feature.base": "Create and update PRs",
  "github.feature.baseHint": "Clone, push, open PRs and comment",
  "github.feature.actions": "Run workflows",
  "github.feature.actionsHint":
    "The agent itself runs, reruns and cancels the workflows on its allow-list.",
  "github.feature.actionsHelp":
    "GitHub runs CI on pushes and PRs whatever this is set to.",
  "github.feature.workflows": "Edit workflows and read CI results",
  "github.feature.workflowsHelp":
    "Commits that change files under .github/workflows are pushed too. Only CI results of the session's repository are read.",
  "github.feature.workflowsHint":
    "The agent itself edits and pushes workflow files, and reads CI results.",
  "github.feature.review": "Approve PRs",
  "github.feature.reviewHint":
    "Leave comments, change requests and approvals on pull requests. Needs a reviewer App.",
  "github.feature.merge": "Merge PRs",
  "github.feature.mergeHint":
    "Merges any PR when a person asks. The repository's rules decide on checks and reviews. The agent's GitHub page must have it on too.",
  "github.ceiling.hint":
    "Each agent turns features on in its own GitHub page. When turned off here, running sessions follow from their next GitHub request.",
  "github.ceiling.always": "Always on",
  "github.ceiling.agentsUsing":
    "{count} agents turn it on in their current settings",
  "github.ceiling.viaApp": "With {name} · {using}",
  "github.ceiling.appShort": "App needs permission",
  "github.ceiling.pending": "Some accounts pending",
  "github.ceiling.saving": "Saving {feature}…",
  "github.ceiling.saved": "Saved {feature}",
  "github.ceiling.failed":
    "Could not save, so the switch is back to the saved value.",
  "github.ceiling.conflict":
    "Someone changed this first. The switches show what is saved now.",
  "github.ceiling.lowerTitle": "Turn this feature off?",
  "github.ceiling.lowerBody":
    "Turns off {feature} ({count} agents turn it on in their current settings). Sessions still on earlier settings are refused from their next GitHub request too.",
  "github.ceiling.lowerBodyNoCount":
    "Turns off {feature}. Sessions still on earlier settings are refused a merge from their next GitHub request.",
  "github.ceiling.lowerConfirm": "Turn off",
  "github.permissions.level.read": "read",
  "github.permissions.level.write": "write",
  "github.permissions.level.admin": "admin",
  "github.permissions.name.contents": "Contents",
  "github.permissions.name.pull_requests": "Pull requests",
  "github.permissions.name.metadata": "Metadata",
  "github.permissions.name.actions": "Actions",
  "github.permissions.name.checks": "Checks",
  "github.permissions.name.issues": "Issues",
  "github.permissions.name.workflows": "Workflows",
  "github.permissions.name.administration": "Administration",
  "github.permissions.name.vulnerability_alerts": "Dependabot alerts",
  "github.webhook.title": "Receiving address",
  "github.webhook.hint":
    "GitHub tells this address (a webhook) when a repository gets a new change. Left empty, skill repositories are checked for new versions once a day.",
  "github.webhook.scope": "Applies to every workspace on this server.",
  "github.webhook.invalid":
    "It must be an https address without ?, # or account details. A path (such as /werft) is allowed.",
  "github.webhook.preview": "GitHub Apps' webhook URL",
  "github.webhook.previewNone": "With no address, GitHub Apps get no webhook.",
  "github.webhook.apps":
    "Saving changes the webhook URL of the {count} GitHub Apps below on GitHub to this address.",
  "github.webhook.appsNone":
    "No GitHub App has a stored webhook secret, so no App is changed on GitHub.",
  "github.webhook.appShared":
    "{name} (also connected in {count} other workspaces)",
  "github.webhook.otherWorkspaces":
    "Apps connected in other workspaces change too. Their webhooks then enter at this address for those workspaces as well.",
  "github.webhook.save": "Save",
  "github.webhook.clear": "Clear",
  "github.webhook.saved": "Saved the address that receives GitHub events.",
  "github.webhook.savedApps":
    "Saved the address that receives GitHub events and changed the webhook URL of {count} GitHub Apps.",
  "github.webhook.cleared":
    "Cleared the address that receives GitHub events. The webhook URLs set on the GitHub Apps were left as they are.",
  "github.webhook.failedTitle": "Some Apps' webhook URL was not changed",
  "github.webhook.failedHint":
    "The address is saved. GitHub still has the old URL for the Apps below.",
  "github.webhook.failedLine": "{name}: {reason}",
  "github.webhook.retry": "Retry",
  "github.webhook.retried": "Changed the webhook URL of the remaining Apps.",
  "github.webhook.unset": "No address is saved. Save one first.",
  "github.webhook.reason.githubRejected":
    "GitHub did not accept the App's key. The key was revoked or the App deleted.",
  "github.webhook.reason.urlRefused":
    "GitHub did not accept this address. Check that it is an https address reachable from the internet.",
  "github.webhook.reason.githubUnreachable":
    "GitHub did not answer. Try again in a moment.",
  "github.webhook.reason.keyUnreadable":
    "The App's key does not open with this server's master key.",
  "github.webhook.reason.notFound":
    "The App no longer gets this installation's webhooks.",
};

export const githubJa: Record<keyof typeof githubKo, string> = {
  "github.newTab": "(新しいタブで開きます)",
  "github.copied": "コピーしました",
  "github.card.counts": "App {apps} 件 · アカウント {accounts} 件",
  "github.card.none": "未接続",
  "github.card.addAccount": "組織を追加",
  "github.card.install": "{name} をインストール",
  "github.empty.title": "接続された GitHub App はまだありません",
  "github.empty.hint":
    "GitHub で App を作成すると、コンソールが鍵を受け取って保管します。作成後に組織へインストールすると、ここの表に表示されます。",
  "github.empty.create": "GitHub App を作成",
  "github.role.author": "作成用",
  "github.role.authorHint": "clone・push・PR をこの App で行います。",
  "github.role.reviewer": "レビュー承認用",
  "github.role.reviewerHint":
    "PR にレビューを残します。GitHub は PR を開いた App の承認を受け付けないため、作成用とは別の App にしてください。",
  "github.apps.title": "GitHub App",
  "github.apps.idLine": "App ID {id}",
  "github.apps.hint":
    "エージェントが GitHub にアクセスするときに使う App です。ここで接続した App だけをエージェントが使えます。",
  "github.apps.label": "ワークスペースに接続した GitHub App",
  "github.apps.removeRow": "{name} の接続を解除",
  "github.apps.removeRowHint":
    "このワークスペースから App を外します。GitHub の App とインストールはそのまま残ります。",
  "github.apps.keyLine": "App ID {id} · 鍵 {at} {by} が保存",
  "github.apps.keyLineAt": "App ID {id} · 鍵 {at} 保存",
  "github.apps.state.ok": "接続済み",
  "github.apps.state.short": "権限の追加が必要",
  "github.apps.state.pending": "承認待ち {count} 件",
  "github.apps.state.rejected": "GitHub 認証失敗",
  "github.apps.state.unknown": "確認できず",
  "github.apps.menu": "{name} のメニュー",
  "github.apps.newKey": "新しい鍵を登録",
  "github.apps.remove": "接続を解除",
  "github.apps.add": "App を追加",
  "github.apps.wide": "案内より広い権限",
  "github.apps.wideBody":
    "{list}。プラットフォームはこの権限でトークンを発行しませんが、鍵が漏れると GitHub では使えます。",
  "github.apps.need":
    "{features} を使うには、この App に {permissions} の権限が必要です。追加すると、GitHub がインストール先のアカウントごとに owner へ承認を依頼します。再インストールは不要です。",
  "github.apps.addPermissions": "GitHub で権限を追加",
  "github.apps.copyOwnerNote": "App の所有者に送る案内をコピー",
  "github.apps.ownerNote":
    "GitHub App {name} に権限を追加してください: {permissions}。\n権限の設定: {url}\n保存すると、GitHub がこの App のインストール先アカウントごとに owner へ承認を依頼します。再インストールは不要です。",
  "github.apps.pendingLine":
    "{accounts} の owner が {permissions} を承認すると、そのアカウントのリポジトリでもこの App の権限がすべて使えます。",
  "github.apps.pendingSome": "新しい権限",
  "github.apps.copyInstallNote": "owner に送る案内をコピー",
  "github.apps.installNote":
    "GitHub App {name} が権限の承認を待っています: {permissions}。\nアカウントごとにインストール設定で承認してください。\n{lines}",
  "github.follow.need":
    "エージェントが開いた PR のレビューや CI の知らせをすぐに受け取るには、この App に次を追加してください。追加する前でも、少し遅れて続けます。",
  "github.follow.permissions": "権限: {permissions}",
  "github.follow.events": "イベント: {events}",
  "github.follow.add": "GitHub で追加",
  "github.apps.rejected":
    "GitHub がこの App の鍵を受け付けません。鍵が削除された場合は ⋯ メニューから新しい鍵を登録し、App が削除された場合は新しい App を追加してリポジトリの固定を移してください。固定のないリポジトリのリクエストも失敗します。",
  "github.apps.removeTitle": "App の接続を解除しますか?",
  "github.apps.removeUsage":
    "この App に固定されたリポジトリ {pinned} 件、現在の設定で使うエージェント {agents}、終わっていないセッション {sessions} 件があります。",
  "github.apps.removeAgents.exact": "{count} 件",
  "github.apps.removeAgents.atLeast": "少なくとも {count} 件",
  "github.apps.removeAgents.unknown": "(数えきれず)",
  "github.apps.removeUserLink":
    "メンバーは新しく GitHub アカウントを連携できなくなります (連携済みのアカウントはそのままです)。",
  "github.apps.removeHint":
    "固定されたリポジトリのリクエストは、固定を別の App に移すまで拒否されます。同じ App をもう一度追加すると、この固定が戻ります。GitHub の App とインストールはそのまま残ります。",
  "github.apps.removeHeld":
    "メンバーの GitHub アカウント連携がこの App を使っています。アカウント連携を別の作成用 App に切り替えてから解除できます。",
  "github.apps.removeUsageFailed":
    "この App を使うリポジトリ・エージェント・セッションを読めなかったため、解除できません。閉じてからもう一度開いてください。",
  "github.apps.removed": "{name} の接続を解除しました。",
  "github.add.title": "App を追加",
  "github.add.hint":
    "GitHub で新しい App を作成するか、既存の App を App ID と秘密鍵で接続します。",
  "github.add.existing": "既存の App を接続",
  "github.add.existingHint":
    "App ID と秘密鍵ファイルで接続します。GitHub は鍵の公開部分しか保管しないため、以前取得した .pem を再ダウンロードすることはできません。ファイルがなければ App 設定 > Private keys で新しく作成してください。",
  "github.add.role": "App の用途",
  "github.add.riskTitle": "同じエージェントによる作成と承認",
  "github.add.risk":
    "同じエージェントが作成用 App で開いた PR を、この App で承認できます。プラットフォームはこれを止めません。承認は PR に表示されますが、推奨する権限(Contents 読み取り)の App による承認を GitHub は必須レビューに数えません。そのため、ブランチのルールがレビューを求める場合、マージには GitHub が数える別の承認(通常は書き込み権限を持つ人の承認)が必要です。そのようなルールがないリポジトリは承認なしでもマージできるため、人のレビューが必ず必要なら GitHub で必須レビューを求めてください。",
  "github.add.saved": "GitHub App を接続しました。",
  "github.add.sameApp":
    "すでに別の役割で接続されている App です。作成用とレビュー承認用は別の App にしてください。",
  "github.add.noAuthorApp":
    "レビュー承認用 App を接続するには、先に作成用 App が必要です。",
  "github.newKey.title": "{name} の新しい鍵を登録",
  "github.newKey.hint":
    "GitHub の App 設定 > Private keys で新しい鍵を作成し、ここに保存します。新しい鍵で動くことを確かめてから、GitHub で古い鍵を削除してください。",
  "github.newKey.saved": "新しい鍵を保存しました。",
  "github.appId": "App ID",
  "github.appIdHint": "GitHub App の設定ページ上部にある数字です。",
  "github.appIdMissing": "App ID を数字で入力してください。",
  "github.appIdRange":
    "App ID が正しくありません。GitHub App の設定ページにある「App ID」の数字を入力してください。",
  "github.key": "Private key (.pem)",
  "github.keyHint":
    "鍵は GitHub で確認してから暗号化して保存し、保存後は二度と表示しません。保存したら、ダウンロードしたファイルは削除してください。",
  "github.keyMissing": ".pem ファイルを選んでください。",
  "github.privateKeysLink": "GitHub ドキュメント: 秘密鍵の管理",
  "github.save": "確認して保存",
  "github.connect": "接続",
  "github.invalidKey":
    "このファイルは RSA private key ではありません。GitHub App の Private keys から取得した .pem ファイルを選んでください。",
  "github.rejected":
    "GitHub がこの App ID と鍵を受け付けませんでした。App ID と、その App の鍵かどうかを確認してください。",
  "github.saveUnreachable":
    "GitHub に接続できなかったため、保存しませんでした。しばらくしてから再試行してください。",
  "github.saveRefused":
    "GitHub が App の確認要求を拒否したため、保存しませんでした。再試行しても解決しません。App の鍵と権限、GitHub の IP allow list などを確認してください。",
  "github.saveApiBase":
    "GitHub が App を見つけられなかったため、保存しませんでした。このインストールの GitHub API アドレスと、その App へのアクセス権限を確認してください。",
  "github.newApp": "新しい App を作成",
  "github.newAppHint":
    "GitHub で Create を一度押すと、コンソールが App ID・秘密鍵・client secret を受け取って保存します。pem ファイルを扱う必要はありません。",
  "github.newApp.owner": "App の所有者",
  "github.newApp.org": "組織",
  "github.newApp.orgHint": "組織のオーナーだけが作成できます。",
  "github.newApp.orgLogin": "組織名",
  "github.newApp.orgLoginMissing":
    "GitHub の組織名 (英数字とハイフン、39 文字以内) を入力してください。",
  "github.newApp.user": "自分の個人アカウント",
  "github.newApp.userHint":
    "アカウントの持ち主が離れても App はそのアカウントに残ります。試用にだけおすすめします。",
  "github.newApp.scope": "インストール範囲",
  "github.newApp.private": "このアカウントだけ (非公開 App)",
  "github.newApp.privateHint":
    "App を所有するアカウントにだけインストールできます。",
  "github.newApp.public": "複数の組織 (公開 App)",
  "github.newApp.publicHint":
    "ほかの組織もインストールできるようになります。コンソールはエージェントが選んだリポジトリにだけトークンを取得します。",
  "github.newApp.actions": "ワークフローの実行権限を含める",
  "github.newApp.actionsHint":
    "ワークフローファイルの変更 (workflows の書き込み) と CI 結果の確認 (actions・checks の読み取り) は常に取得します。チェックすると、エージェントがワークフローを直接実行できるよう actions の書き込みを取得します。あとで追加しても再インストールは不要です。",
  "github.newApp.next":
    "GitHub で名前を確認して Create を押します。コンソールに戻ると鍵が保存されます (1 時間以内に完了してください)。続いてインストール画面でリポジトリを選びます。",
  "github.newApp.submit": "GitHub で作成",
  "github.newApp.blocked":
    "CONSOLE_ORIGIN が設定されていないため、GitHub がコンソールに戻る先がありません。運用者にコンソールのアドレス設定を依頼するか、「既存の App を接続」を使ってください。",
  "github.newApp.working": "GitHub で作成した App を保存中…",
  "github.newApp.done": "App を保存しました。インストール画面に移動します。",
  "github.newApp.stateInvalid":
    "このリンクは期限切れか、すでに使われています。{menu.workspaceSettings} > {menu.group.connections} > {menu.github} からやり直してください。",
  "github.newApp.codeRejected":
    "GitHub がこのリクエストを受け付けませんでした (期限切れか使用済み)。やり直してください。",
  "github.newApp.changed":
    "その間に別の App が登録されたため、この App は保存しませんでした。GitHub に作成された App が不要なら削除してください。",
  "github.newApp.storeFailed":
    "App は GitHub に作成されましたが、鍵を保存できませんでした。App 設定で新しい秘密鍵を作成し、「既存の App を接続」で接続してください。",
  "github.newApp.openApp": "GitHub で App を開く",
  "github.newApp.back": "{menu.github} 設定に戻る",
  "github.newApp.webhookFailed":
    "App を保存しましたが、webhook URL を GitHub に設定できませんでした",
  "github.newApp.webhookFailedHint":
    "GitHub には App を作成したときの webhook URL が残っています。再試行するか、インストールを続けたあとで {menu.workspaceSettings} > {menu.group.connections} > {menu.github} の「受信アドレス」を空にしてからもう一度保存してください。",
  "github.newApp.webhookFailedHintMember":
    "GitHub には App を作成したときの webhook URL が残っています。インストールは続けられます。オーナーに {menu.workspaceSettings} > {menu.group.connections} > {menu.github} の「受信アドレス」を空にしてからもう一度保存するよう依頼してください。",
  "github.newApp.install": "GitHub にインストール",
  "github.newApp.retryFailed": "再試行しましたが、今回も設定できませんでした。",
  "github.install.done": "GitHub のインストールを接続しました。",
  "github.install.stateInvalid":
    "インストールは GitHub にありますが、開始から 1 時間が過ぎたか使用済みのリンクのため、接続した人を記録しませんでした。",
  "github.install.notRecorded":
    "インストールは GitHub にありますが、接続した人を記録できませんでした。",
  "github.table.title": "インストール先アカウント",
  "github.table.label": "GitHub App をインストールした組織と個人アカウント",
  "github.table.hint":
    "App をインストールした組織と個人アカウントです。どのリポジトリまで開くかは、インストール時に GitHub で決めます。",
  "github.table.name": "名前",
  "github.table.type": "種類",
  "github.table.repositories": "リポジトリ",
  "github.table.app": "App",
  "github.table.connectedBy": "接続した人",
  "github.table.connected": "接続",
  "github.table.connectedAt": "接続 {at}",
  "github.table.status": "状態",
  "github.table.menu": "メニュー",
  "github.table.type.organization": "組織",
  "github.table.type.user": "個人",
  "github.table.reposAll": "すべて {count} 件",
  "github.table.reposAllUnknown": "すべて",
  "github.table.reposSelected": "{count} 件を選択",
  "github.table.reposSelectedUnknown": "選択",
  "github.table.installedAt": "インストール {at}",
  "github.table.connectedLine": "接続: {by}",
  "github.table.state.active": "接続済み",
  "github.table.state.approval_pending": "承認待ち",
  "github.table.state.suspended": "停止中",
  "github.table.state.unknown": "確認できず",
  "github.table.rowMenu": "{name} のメニュー",
  "github.table.manage": "GitHub で管理",
  "github.table.approve": "GitHub で承認",
  "github.table.empty":
    "GitHub App をインストールしたアカウントはまだありません。",
  "github.table.readAt": "GitHub から読み取り",
  "github.ownApps.title": "独自の App を使うリポジトリ",
  "github.ownApps.hint":
    "設定ファイルから取り込んだリポジトリのうち、独自の GitHub App で GitHub に接続するものです。キーを替えてもリポジトリと App、インストールはそのままで、実行中のセッションは止まりません。",
  "github.ownApps.app": "App ID {app} · インストール ID {installation}",
  "github.ownApps.stored": "秘密鍵は保存済み",
  "github.ownApps.replace": "秘密鍵を変更",
  "github.repos.title": "リポジトリ",
  "github.repos.hint":
    "インストールごとに GitHub が許可したリポジトリと、ブランチとリポジトリを担当する App を決めます。",
  "github.repos.empty": "エージェントが選んだリポジトリはありません。",
  "github.repos.lastUsed": "最終使用",
  "github.repos.neverUsed": "なし",
  "github.repos.manage": "リポジトリを管理",
  "github.sheet.title": "リポジトリ",
  "github.sheet.close": "閉じる",
  "github.sheet.hint":
    "インストールごとに GitHub が許可したリポジトリです。ブランチと担当する App は行のメニューで変更します。",
  "github.sheet.installation": "{account} · {app} ({count} 件)",
  "github.sheet.tableOf": "{account} · {app} のインストールのリポジトリ",
  "github.sheet.col.repository": "リポジトリ",
  "github.sheet.col.agents": "エージェント",
  "github.sheet.col.status": "状態",
  "github.sheet.col.menu": "メニュー",
  "github.sheet.rowMenu": "{name} のメニュー",
  "github.sheet.branch": "デフォルトブランチを変更",
  "github.sheet.branchTitle": "{name} のデフォルトブランチ",
  "github.sheet.pins": "担当する App を変更",
  "github.sheet.pinsTitle": "{name} を担当する App",
  "github.sheet.pinsHint":
    "このリポジトリのトークンは選んだ App が発行します。このリポジトリに届かない App を選ぶと、その App をリポジトリにインストールするまでリクエストは拒否されます。",
  "github.sheet.pinsSaved": "{name} を担当する App を変更しました。",
  "github.sheet.unpinned": "固定しない",
  "github.sheet.notReaching": "{name} (このリポジトリに未インストール)",
  "github.sheet.outside": "アクセスできないリポジトリ",
  "github.sheet.outsideHint":
    "エージェントが選んだものの、いまどのインストールも届かないリポジトリです。インストールがなくなってもここに残ります。",
  "github.sheet.outsideBadge": "インストール外",
  "github.repo.pickHint":
    "GitHub が App のインストールに許可したリポジトリです。一覧にない場合は GitHub で App のインストールにリポジトリを加えてください。",
  "github.repo.pickEmpty":
    "このインストールで許可されたリポジトリはありません。",
  "github.repo.pickNoApp": "先に作成用 App を接続してください。",
  "github.repo.pickNameHeld":
    "同じ名前を使っていた別のリポジトリの項目が残っています。GitHub で名前が変わったそのリポジトリを先に一度選ぶと、項目が新しい名前になります。",
  "github.repo.notPublished":
    "先にエージェントを公開しないと GitHub リポジトリをオンにできません。",
  "github.repo.pickNoInstallation":
    "App はまだどこにもインストールされていません。GitHub で App をインストールしてください。",
  "github.repo.installationReviewer": "{account}(レビュー承認用 App)",
  "github.repo.installationChoose": "インストール先を選んでください",
  "github.repo.installation": "インストール先アカウント",
  "github.repo.private": "非公開",
  "github.repo.branch": "デフォルトブランチ",
  "github.repo.branchHint":
    "セッションはこのブランチから始まります。変えると、このリポジトリで実行中のセッションは次のリポジトリ要求から拒否されます。",
  "github.repo.branchInvalid":
    "ブランチ名が正しくありません。空白と ~ ^ : ? * [ \\ を使わず {max} 文字までで書き、.. @{ // /. を含めたり、- / . で始めたり、/ .lock で終えたりはできません。",
  "github.repo.branchMissing":
    "GitHub のこのリポジトリに、その名前のブランチはありません。名前を確かめてください。",
  "github.repo.branchUnread":
    "作成用 App がこのリポジトリにインストールされていないため、ブランチを確かめられません。GitHub で App をインストールしてから、もう一度保存してください。",
  "github.repo.save": "保存",
  "github.repo.saved": "{name} のデフォルトブランチを {branch} に変えました。",
  "github.repo.conflict":
    "ほかの場所で先にこのリポジトリが変更されました。読み直した値を確かめて、もう一度保存してください。",
  "github.feature.base": "PR の作成・更新",
  "github.feature.baseHint": "clone、push、PR の作成とコメント",
  "github.feature.actions": "ワークフローの実行",
  "github.feature.actionsHint":
    "エージェントが自分で、許可リストのワークフローを実行・再実行・キャンセルします。",
  "github.feature.actionsHelp":
    "push と PR で動く CI は、この設定に関係なく GitHub が実行します。",
  "github.feature.workflows": "ワークフローの編集と CI 結果の確認",
  "github.feature.workflowsHelp":
    ".github/workflows 以下のファイルを変えた commit も push します。CI の結果はセッションのリポジトリのものだけを読みます。",
  "github.feature.workflowsHint":
    "エージェントが自分でワークフローのファイルを直して push し、CI の結果を読みます。",
  "github.feature.review": "PR のレビュー承認",
  "github.feature.reviewHint":
    "PR にコメント・変更依頼・承認のレビューを残します。レビュー承認用 App があると有効にできます。",
  "github.feature.merge": "PR のマージ",
  "github.feature.mergeHint":
    "人に頼まれると、だれが開いた PR でもマージします。必須チェックとレビューはリポジトリのルールが決めます。エージェントの GitHub 画面でもオンにする必要があります。",
  "github.ceiling.hint":
    "エージェントごとのオンは、エージェントの GitHub 画面で行います。ここでオフにすると、実行中のセッションも次の GitHub リクエストから従います。",
  "github.ceiling.always": "常にオン",
  "github.ceiling.agentsUsing": "現在の設定で有効にしたエージェント {count} 件",
  "github.ceiling.viaApp": "{name} で · {using}",
  "github.ceiling.appShort": "App の権限が必要",
  "github.ceiling.pending": "一部のアカウントが承認待ち",
  "github.ceiling.saving": "{feature} を保存中…",
  "github.ceiling.saved": "{feature} を保存しました",
  "github.ceiling.failed":
    "保存できなかったため、スイッチを保存済みの値に戻しました。",
  "github.ceiling.conflict":
    "ほかの場所で先に変更されました。スイッチをいま保存されている値に戻しました。",
  "github.ceiling.lowerTitle": "機能を無効にしますか?",
  "github.ceiling.lowerBody":
    "{feature} を無効にします (現在の設定で有効にしたエージェント {count} 件)。以前の設定で動いているセッションも、次の GitHub リクエストから拒否されます。",
  "github.ceiling.lowerBodyNoCount":
    "{feature} をオフにします。以前の設定で動いているセッションも、次の GitHub リクエストからマージが拒否されます。",
  "github.ceiling.lowerConfirm": "無効にする",
  "github.permissions.level.read": "読み取り",
  "github.permissions.level.write": "書き込み",
  "github.permissions.level.admin": "管理",
  "github.permissions.name.contents": "Contents",
  "github.permissions.name.pull_requests": "Pull requests",
  "github.permissions.name.metadata": "Metadata",
  "github.permissions.name.actions": "Actions",
  "github.permissions.name.checks": "Checks",
  "github.permissions.name.issues": "Issues",
  "github.permissions.name.workflows": "Workflows",
  "github.permissions.name.administration": "Administration",
  "github.permissions.name.vulnerability_alerts": "Dependabot alerts",
  "github.webhook.title": "受信アドレス",
  "github.webhook.hint":
    "リポジトリに新しい変更が入ると、GitHub がこのアドレス(Webhook)に知らせます。空にすると、スキルリポジトリの新しいバージョンは 1 日 1 回だけ確認します。",
  "github.webhook.scope":
    "このサーバーのすべてのワークスペースに適用されます。",
  "github.webhook.invalid":
    "https アドレスで、?・#・アカウント情報は入れられません。パス(/werft など)は入れられます。",
  "github.webhook.preview": "GitHub App の webhook URL",
  "github.webhook.previewNone":
    "アドレスがないため、GitHub App は webhook を受け取りません。",
  "github.webhook.apps":
    "保存すると、下の GitHub App {count} 個の webhook URL を GitHub 上でこのアドレスに変えます。",
  "github.webhook.appsNone":
    "webhook secret が保存された GitHub App がないため、GitHub で変える App はありません。",
  "github.webhook.appShared":
    "{name}(ほかのワークスペース {count} か所にも接続)",
  "github.webhook.otherWorkspaces":
    "ほかのワークスペースに接続された App も一緒に変わります。そのワークスペースの webhook もこのアドレスに届くようになります。",
  "github.webhook.save": "保存",
  "github.webhook.clear": "空にする",
  "github.webhook.saved": "GitHub の通知を受け取るアドレスを保存しました。",
  "github.webhook.savedApps":
    "GitHub の通知を受け取るアドレスを保存し、GitHub App {count} 個の webhook URL を変えました。",
  "github.webhook.cleared":
    "GitHub の通知を受け取るアドレスを空にしました。GitHub App に設定された webhook URL は変えていません。",
  "github.webhook.failedTitle": "webhook URL を変えられなかった App があります",
  "github.webhook.failedHint":
    "アドレスは保存されました。下の App は GitHub に古い URL が残っています。",
  "github.webhook.failedLine": "{name}: {reason}",
  "github.webhook.retry": "再試行",
  "github.webhook.retried": "残りの App の webhook URL をすべて変えました。",
  "github.webhook.unset":
    "保存されたアドレスがありません。先にアドレスを保存してください。",
  "github.webhook.reason.githubRejected":
    "GitHub が App の鍵を受け付けませんでした。鍵が失効したか、App が削除されています。",
  "github.webhook.reason.urlRefused":
    "GitHub がこのアドレスを受け付けませんでした。インターネットから届く https アドレスか確認してください。",
  "github.webhook.reason.githubUnreachable":
    "GitHub が応答しませんでした。しばらくしてから再試行してください。",
  "github.webhook.reason.keyUnreadable":
    "このサーバーのマスターキーで App の鍵を開けません。",
  "github.webhook.reason.notFound":
    "この App はもうこのインストールの webhook を受け取る App ではありません。",
};

export const skillsKo = {
  "skills.nav": "스킬 라이브러리",
  "skills.title": "스킬 라이브러리",
  "skills.description":
    "에이전트에 주는 스킬입니다. 새 버전은 등록한 사람이 아닌 다른 오너나 어드민이 내용을 보고 승인한 뒤에만 에이전트에 지정할 수 있습니다. 관리자가 한 명뿐인 워크스페이스에서는 그 사람이 승인합니다. 자동 연동을 켠 GitHub 스킬은 고정 규칙 검사를 통과한 버전이 사람의 승인 없이 승인됩니다.",
  "skills.readOnly":
    "보기만 할 수 있습니다. 등록과 승인은 오너와 어드민이 합니다.",
  "skills.empty": "등록한 스킬이 없습니다.",
  "skills.upload": "업로드",
  "skills.addGitHub": "GitHub에서 추가",
  "skills.source.upload": "웹에서 업로드",
  "skills.source.github": "GitHub에서 가져옴",
  "skills.column.name": "이름",
  "skills.column.latest": "최근 버전",
  "skills.column.pending": "승인 대기",
  "skills.column.workspace": "워크스페이스 지정",
  "skills.versionLabel": "v{version} · {digest}",
  "skills.legacyVersion": "이전 번들 · {digest}",
  "skills.pendingCount": "{count}개",
  "skills.noPending": "없음",
  "skills.notAttached": "지정 안 함",
  "skills.mode.required": "필수",
  "skills.mode.optional": "선택",
  "skills.mode.forbidden": "금지",
  "skills.pendingMarker": "승인 대기 {count}개",
  "skills.updateMarker": "스킬 업데이트 알림 {count}개",
  "skills.notFound": "이 이름의 스킬이 없습니다.",
  "skills.tabs.label": "스킬 화면",
  "skills.tabs.library": "라이브러리",
  "skills.tabs.repositories": "저장소",
  "skills.repos.description":
    "GitHub 저장소(비공개 저장소는 Werft GitHub App을 설치한 뒤)를 추가하면 그 안의 스킬이 모두 나열되고 전부 꺼져 있습니다. 스위치를 켠 스킬은 자동 검사를 통과한 버전을 관리자가 승인하면 에이전트 설정 화면에 보이고, 쓸지는 에이전트마다 고릅니다. 새 버전도 승인해야 현재 버전이 됩니다.",
  "skills.repos.add": "저장소 추가",
  "skills.repos.empty": "추가한 저장소가 없습니다.",
  "skills.repos.table": "스킬 저장소",
  "skills.repos.column.repository": "저장소",
  "skills.repos.column.skills": "스킬",
  "skills.repos.column.lastSync": "마지막 확인",
  "skills.repos.column.state": "상태",
  "skills.repos.state.active": "따라가는 중",
  "skills.repos.state.removed": "제거됨",
  "skills.repos.refValue": "ref {ref}",
  "skills.repos.sourceValue": "스킬 이름 {source}:<스킬>",
  "skills.repos.neverSynced": "확인한 적 없음",
  "skills.repos.syncValue": "{trigger} · {result}",
  "skills.repos.sync.listed": "목록을 읽음",
  "skills.repos.sync.github_unavailable": "GitHub를 읽지 못함",
  "skills.repos.sync.source_missing": "저장소나 ref가 없거나 공개가 아님",
  "skills.repos.sync.rejected": "목록을 거절함",
  "skills.repos.sync.owner_changed": "소유자가 바뀜",
  "skills.repos.sync.access_lost": "App 설치로 읽지 못함",
  "skills.repos.sync.access_changed": "App 설치가 저장소를 덮음",
  "skills.repos.sync.unknown": "알 수 없는 상태",
  "skills.repos.trigger.register": "추가",
  "skills.repos.trigger.manual": "지금 확인",
  "skills.repos.trigger.ref": "ref 변경",
  "skills.repos.trigger.daily": "하루 확인",
  "skills.repos.trigger.enable": "스킬 켜기",
  "skills.repos.addDialog.title": "스킬 저장소 추가",
  "skills.repos.addDialog.description":
    "추가가 곧 승인입니다. 저장소의 스킬이 모두 나열되고 전부 꺼진 채로 시작합니다. github.com의 공개 저장소를 추가할 수 있습니다. 비공개 저장소는 Werft GitHub App을 그 저장소에 설치한 뒤 추가할 수 있습니다.",
  "skills.repos.addDialog.repository": "GitHub 저장소",
  "skills.repos.addDialog.repositoryHint":
    "owner/name 또는 https://github.com/owner/name 주소를 적습니다. 예: anthropics/skills",
  "skills.repos.addDialog.ref": "ref",
  "skills.repos.addDialog.refHint":
    "브랜치, 태그 또는 40자 커밋입니다. 비우면 저장소의 기본 브랜치를 따라갑니다.",
  "skills.repos.addDialog.submit": "추가",
  "skills.repos.addDialog.pending": "추가하는 중…",
  "skills.repos.addDialog.badAddress":
    "저장소는 owner/name 또는 https://github.com/owner/name 꼴로 적습니다.",
  "skills.repos.refused.no_installation":
    "이 워크스페이스의 GitHub App이 설치된 곳이 없어 GitHub를 읽을 수 없습니다. 워크스페이스 설정 > 연동 > GitHub에서 작성자 역할의 App을 계정이나 조직 한 곳에 설치한 뒤 다시 추가합니다. 추가하려는 저장소에 설치할 필요는 없습니다.",
  "skills.repos.refused.repository_not_reachable":
    "이 주소의 저장소를 읽지 못했습니다. 비공개 저장소라면 Werft GitHub App이 그 저장소에 설치되어 있어야 합니다. GitHub에서 App 설치에 이 저장소를 더한 뒤 다시 추가합니다. 공개 저장소라면 owner와 이름을 확인합니다.",
  "skills.repos.refused.repository_not_found":
    "GitHub에서 그 주소의 공개 저장소를 찾지 못했습니다. owner와 이름을 확인합니다.",
  "skills.repos.refused.access_changed":
    "이제 이 워크스페이스의 App 설치가 저장소를 덮습니다. 먼저 App 설치로 읽기를 누릅니다.",
  "skills.repos.refused.owner_changed":
    "저장소 소유자가 추가할 때와 다릅니다. 저장소를 제거한 뒤 다시 추가합니다.",
  "skills.repos.install.app": "설치할 App: {name}",
  "skills.repos.install.open": "GitHub에서 App 설치 열기",
  "skills.repos.install.settings": "연동 > GitHub 열기",
  "skills.repos.refused.repository_not_public":
    "App이 설치되지 않은 저장소는 공개 저장소만 따라갈 수 있습니다. 비공개 저장소는 Werft GitHub App을 그 저장소에 설치한 뒤 추가합니다.",
  "skills.repos.refused.listing_refused":
    "저장소의 skill 목록을 읽을 수 없습니다.",
  "skills.repos.refused.repository_already_registered":
    "이 워크스페이스가 이미 따라가는 저장소입니다. ref를 바꾸려면 그 저장소 화면에서 바꿉니다.",
  "skills.repos.refused.source_name_taken":
    "워크스페이스의 다른 저장소들이 이 저장소의 이름과 '<owner>-<이름>'을 모두 스킬 이름 앞에 쓰고 있어 따라갈 수 없습니다.",
  "skills.repos.refused.source_name_holders": "이름을 쥔 저장소: {holders}.",
  "skills.repos.refused.skill_listing_refused":
    "목록 검사가 이 디렉터리를 거절해서 켤 수 없습니다. 이유는 표에 보입니다.",
  "skills.repos.refused.skill_missing":
    "원본 저장소에서 이 디렉터리가 사라져서 켤 수 없습니다.",
  "skills.repos.refused.repository_removed":
    "제거된 저장소입니다. 같은 GitHub 저장소를 다시 추가하면 되살아납니다.",
  "skills.repos.refused.skill_name_conflict":
    "워크스페이스의 다른 스킬이 이 이름을 이미 쓰고 있어 켤 수 없습니다. 이름은 먼저 가진 스킬의 것입니다.",
  "skills.repos.refused.repository_changed":
    "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.",
  "skills.repos.breadcrumb": "저장소",
  "skills.repos.notFound": "이 저장소가 없습니다.",
  "skills.repos.removedNotice":
    "제거된 저장소입니다. 스킬은 모두 회수되어 새 세션이 받지 못하고, 이미 시작한 세션은 고정한 버전을 끝까지 씁니다. 저장소 목록에서 같은 GitHub 저장소를 다시 추가하면 되살아나며, 스위치는 모두 꺼진 채로 시작합니다.",
  "skills.repos.info.title": "저장소 정보",
  "skills.repos.info.ref": "따라가는 ref",
  "skills.repos.info.changeRef": "ref 바꾸기",
  "skills.repos.info.commit": "마지막으로 읽은 커밋",
  "skills.repos.info.noCommit": "아직 없음",
  "skills.repos.info.access": "읽는 방법",
  "skills.repos.access.public": "공개 저장소",
  "skills.repos.access.installation": "App 설치",
  "skills.repos.access.read": "App 설치로 읽기",
  "skills.repos.access.pending": "App 설치로 읽는 중…",
  "skills.repos.access.changed":
    "이제 App 설치로 읽습니다. 새로 읽은 내용은 승인을 기다립니다.",
  "skills.repos.info.license": "저장소 라이선스",
  "skills.repos.info.noLicense": "GitHub가 알려 주는 라이선스가 없습니다.",
  "skills.repos.info.discovery": "찾는 방법",
  "skills.repos.discovery.marketplace": "marketplace.json",
  "skills.repos.discovery.folders": "SKILL.md 폴더",
  "skills.repos.discovery.unknown": "모름",
  "skills.repos.plugins.unlisted": "marketplace.json에 없음",
  "skills.repos.plugins.external":
    "저장소 밖 출처의 플러그인은 받지 않습니다: {names}",
  "skills.repos.info.lastSync": "마지막 확인",
  "skills.repos.info.checkNow": "지금 확인",
  "skills.repos.info.checking": "확인하는 중…",
  "skills.repos.check.checked": "확인이 끝났습니다. 결과: {result}",
  "skills.repos.check.observed":
    "마지막 확인이 새로 기록됐습니다. 결과: {result}",
  "skills.repos.check.queued":
    "이미 도는 확인이 있어, 그 확인이 끝나면 한 번 더 읽습니다.",
  "skills.repos.check.lease_lost":
    "다른 확인이 이 저장소를 넘겨받았습니다. 그 확인이 결과를 기록하면 마지막 확인에 보입니다.",
  "skills.repos.syncAlert.github_unavailable":
    "마지막 확인에서 GitHub를 읽지 못했습니다. 스킬은 그대로입니다. 지금 확인을 누르거나 다음 확인 때 다시 읽습니다.",
  "skills.repos.syncAlert.source_missing":
    "저장소나 ref가 사라졌거나 공개가 아니게 됐습니다. 유효한 버전은 계속 쓰고, 새 버전은 받지 않습니다.",
  "skills.repos.syncAlert.owner_changed":
    "저장소 소유자가 추가할 때와 달라 업데이트를 멈췄습니다. 유효한 버전은 계속 씁니다. 다시 받으려면 저장소를 제거한 뒤 다시 추가합니다.",
  "skills.repos.syncAlert.rejected":
    "저장소의 skill 목록을 읽을 수 없어, 마지막 확인이 목록을 읽지 않았습니다.",
  "skills.repos.syncAlert.access_lost":
    "App 설치에서 이 저장소가 빠졌거나, 설치가 지워졌거나 정지됐거나, 내용 읽기 권한이 없습니다. 아무것도 읽지 않았습니다. 이미 승인한 버전은 계속 쓰고, 승인을 기다리는 버전은 승인할 수 없습니다.",
  "skills.repos.syncAlert.access_changed":
    "이제 이 워크스페이스의 App 설치가 저장소를 덮어, 공개 저장소로는 읽지 않았습니다. 유효한 버전은 계속 씁니다. App 설치로 읽기를 누르면 그 설치로 읽고, 새 내용은 승인을 기다립니다.",
  "skills.repos.syncAlert.unknown":
    "마지막 확인의 결과를 이 화면이 알지 못합니다. 웹과 API를 같은 판으로 올립니다.",
  "skills.repos.refDialog.title": "ref 바꾸기",
  "skills.repos.refDialog.description":
    "바꾸면 목록을 새 ref에서 다시 읽고, 켠 스킬은 새 ref의 내용으로 다시 자동 검사를 받습니다.",
  "skills.repos.refDialog.submit": "바꾸기",
  "skills.repos.refDialog.pending": "바꾸는 중…",
  "skills.repos.refChanged": "따라가는 ref를 바꿨습니다: {ref}",
  "skills.repos.refUnchanged": "이미 그 ref를 따라가고 있습니다.",
  "skills.repos.skills.title": "스킬",
  "skills.repos.skills.description":
    "스위치를 켜면 그 스킬의 모든 파일을 받아 자동 검사를 돌리고, 통과한 버전만 저장해 에이전트 설정 화면에 보입니다. 검사에 막힌 내용은 저장하지 않으며, 사람이 눌러 통과시키는 길은 없습니다. 원본이 고쳐지면 다음 확인이 다시 검사합니다.",
  "skills.repos.skills.empty":
    "이 저장소에서 SKILL.md가 든 디렉터리를 찾지 못했습니다.",
  "skills.repos.skills.column.skill": "스킬",
  "skills.repos.skills.column.content": "내용",
  "skills.repos.skills.column.status": "상태",
  "skills.repos.skills.column.use": "켜기",
  "skills.repos.skills.unnamed": "이름을 읽지 못함",
  "skills.repos.skills.root": "저장소 루트",
  "skills.repos.skills.unreadName": "{path} 디렉터리(등록 이름 확인 전)",
  "skills.repos.skills.listedAs": "SKILL.md의 이름: {name}",
  "skills.repos.skills.files": "파일 {count}개 · {size}",
  "skills.repos.skills.scripts": "스크립트 있음",
  "skills.repos.skills.license": "라이선스: {license}",
  "skills.repos.skills.noLicense": "라이선스 표시 없음",
  "skills.repos.skills.warnings": "경고 {count}개: {rules}",
  "skills.repos.status.off": "꺼짐",
  "skills.repos.status.unavailable": "켤 수 없음",
  "skills.repos.status.conflict": "이름 겹침",
  "skills.repos.status.checking": "검사 중",
  "skills.repos.status.on": "유효",
  "skills.repos.status.failed": "실패",
  "skills.repos.status.awaiting_approval": "승인 대기",
  "skills.repos.status.withdrawn": "회수됨",
  "skills.repos.switch.onKept":
    "{name} 스킬을 켰습니다. 현재 버전이 에이전트 설정 화면에 보입니다. 새 내용을 검사하면 그 결과가 표의 이 행에 보입니다.",
  "skills.repos.switch.onHeld":
    "{name} 스킬을 켰습니다. 현재 버전을 계속 씁니다. 마지막 검사는 통과하지 못했고, 이유는 표에 보입니다.",
  "skills.repos.switch.onTurnedOff":
    "{name} 스킬의 스위치가 다시 꺼졌습니다. 검사가 껐으면 그 이유가 표에 보입니다.",
  "skills.repos.refused.unanswered":
    "요청이 끝까지 처리됐는지 알 수 없습니다. 적용됐을 수 있으니, 화면에 보이는 상태를 확인한 뒤 필요하면 다시 시도합니다.",
  "skills.repos.wait.expired":
    "화면이 다시 읽기를 멈췄습니다. 확인이나 검사가 아직 끝나지 않았을 수 있습니다. 지금 보이는 것은 마지막으로 읽은 상태이고, 화면을 다시 열면 새로 읽습니다.",
  "skills.repos.reason.noVersion":
    "현재 버전이 없습니다. 통과한 버전이 있었다면 관리자가 거절하거나 보관한 것입니다. 원본이 바뀌어 다음 확인이 통과하면 새 버전이 생깁니다.",
  "skills.repos.issue.name_changed":
    "SKILL.md의 이름이 켤 때의 이름과 달라 스위치를 껐습니다. 다시 켜면 지금 보이는 이름으로 켜집니다.",
  "skills.repos.issue.tree_truncated":
    "GitHub가 저장소의 파일 목록을 다 주지 않았습니다.",
  "skills.repos.issue.too_many_skills": "스킬 디렉터리가 너무 많습니다.",
  "skills.repos.issue.path_too_long": "스킬 디렉터리의 경로가 너무 깁니다.",
  "skills.repos.issue.listing_too_large": "SKILL.md 파일의 합이 너무 큽니다.",
  "skills.repos.refDialog.refHint": "브랜치, 태그 또는 40자 커밋입니다.",
  "skills.repos.tag.updateHeld": "업데이트 막힘",
  "skills.repos.tag.gone": "원본에서 사라짐",
  "skills.repos.reason.updateHeld":
    "마지막 검사가 통과하지 못해 현재 버전을 계속 씁니다.",
  "skills.repos.reason.gone":
    "원본 저장소에서 이 디렉터리가 사라졌습니다. 새 버전은 오지 않습니다.",
  "skills.repos.reason.conflict.upload":
    "업로드한 스킬이 이 이름을 쓰고 있습니다. 이름은 먼저 가진 스킬의 것입니다.",
  "skills.repos.reason.conflict.github":
    "GitHub에서 가져온 다른 스킬이 이 이름을 쓰고 있습니다. 이름은 먼저 가진 스킬의 것입니다.",
  "skills.repos.reason.conflict.unknown":
    "워크스페이스의 다른 스킬이 이 이름을 쓰고 있습니다.",
  "skills.repos.reason.nameShared":
    "나열된 다른 디렉터리에도 같은 이름이 있습니다. 먼저 유효해진 쪽이 이름을 가집니다.",
  "skills.repos.reason.checking": "켠 뒤 아직 검사한 기록이 없습니다.",
  "skills.repos.result.blocked":
    "자동 검사가 내용을 막았습니다. 이 내용은 저장하지 않았습니다.",
  "skills.repos.result.rejected": "검사기가 스킬의 구조를 거절했습니다.",
  "skills.repos.result.source_missing":
    "확인한 커밋에서 이 디렉터리를 읽지 못했습니다. 디렉터리가 사라졌거나 저장소를 더는 읽을 수 없습니다.",
  "skills.repos.result.github_unavailable":
    "GitHub를 읽지 못했습니다. 다음 확인 때 다시 검사합니다.",
  "skills.repos.result.gate_unavailable":
    "자동 검사가 답하지 못했습니다(바쁨, 시간 초과, 실패). 통과로 치지 않으며 다음 확인 때 다시 검사합니다.",
  "skills.repos.result.withheld":
    "관리자가 거절했거나 보관한 버전과 같은 내용이라 들이지 않습니다.",
  "skills.repos.result.baseline_changed":
    "검사하는 동안 이 스킬의 다른 버전이 승인되거나 거절됐습니다. 다음 확인 때 다시 판정합니다.",
  "skills.repos.result.name_conflict":
    "워크스페이스의 다른 스킬이 먼저 이 이름을 가져가서 스위치를 껐습니다.",
  "skills.repos.result.name_conflict_update":
    "이번 업데이트는 워크스페이스의 다른 스킬과 겹쳐 쓰지 않았습니다. 스위치는 켜진 채로 둡니다.",
  "skills.repos.rule.file_type":
    "허용하지 않는 파일 종류(실행 파일, 압축 파일, 알 수 없는 이진 파일)",
  "skills.repos.rule.hidden_override":
    "화면에 보이지 않는 Unicode 문자(tag 문자, 방향 덮어쓰기)",
  "skills.repos.rule.secret": "비밀 값으로 보이는 문자열",
  "skills.repos.rule.hidden_unicode": "보이지 않는 Unicode 문자",
  "skills.repos.rule.instruction_like": "지시처럼 보이는 문장",
  "skills.repos.rule.host_not_allowlisted": "허용 목록에 없는 host",
  "skills.repos.rule.network_call": "패키지 설치나 네트워크 호출",
  "skills.repos.rule.license_missing": "라이선스 없음",
  "skills.repos.rule.license_unclassified": "분류하지 못한 라이선스",
  "skills.repos.rule.license_notice_missing":
    "저장소의 라이선스 고지 파일이 스킬 안에 없음",
  "skills.repos.finding": "{rule}: {paths}",
  "skills.repos.findingMore": "{rule}: {paths} 외 {count}개",
  "skills.repos.issue.bad_frontmatter":
    "SKILL.md 앞머리(frontmatter)가 규칙에 맞지 않습니다.",
  "skills.repos.issue.disallowed_frontmatter_key":
    "SKILL.md 앞머리에 허용하지 않는 키가 있습니다.",
  "skills.repos.issue.dynamic_context":
    "명령을 실행해 내용을 채우는 dynamic context는 받지 않습니다.",
  "skills.repos.issue.denied_path":
    "코드를 실행하거나 권한을 넓힐 수 있는 경로는 받지 않습니다.",
  "skills.repos.issue.path_not_allowed": "스킬에 둘 수 없는 경로입니다.",
  "skills.repos.issue.unsafe_path": "안전하지 않은 경로입니다.",
  "skills.repos.issue.unsupported_entry_kind":
    "symlink와 submodule은 받지 않습니다.",
  "skills.repos.issue.missing_skill_file": "SKILL.md가 없거나 읽지 못했습니다.",
  "skills.repos.issue.marketplace_too_large":
    "marketplace.json이 너무 큽니다(64 KiB 초과).",
  "skills.repos.issue.marketplace_invalid":
    "marketplace.json의 형식이 맞지 않습니다.",
  "skills.repos.issue.external_source": "저장소 밖 출처는 받지 않습니다.",
  "skills.repos.issue.path_outside_repository":
    "marketplace.json이 저장소 밖 경로를 가리킵니다.",
  "skills.repos.issue.too_many_files": "파일이 너무 많습니다.",
  "skills.repos.issue.file_too_large": "파일이 너무 큽니다.",
  "skills.repos.issue.bundle_too_large": "스킬 전체가 너무 큽니다.",
  "skills.repos.issueDetail": "{path}: {message}",
  "skills.repos.switch.on":
    "{name} 스킬을 켰습니다. 자동 검사를 통과해 에이전트 설정 화면에 보입니다.",
  "skills.repos.switch.onAwaiting":
    "{name} 스킬을 켰습니다. 자동 검사를 통과한 버전이 승인 대기에 올라왔습니다. 아래 승인 대기에서 승인하면 에이전트 설정 화면에 보입니다.",
  "skills.repos.switch.onAwaitingRefused":
    "{name} 스킬을 켰습니다. 승인 대기에 오른 버전은 지금은 승인할 수 없습니다. 아래 승인 대기에 이유가 보입니다.",
  "skills.repos.switch.onWithPending":
    "{name} 스킬을 켰습니다. 현재 버전이 에이전트 설정 화면에 보이고, 새 버전은 아래 승인 대기에서 승인을 기다립니다.",
  "skills.repos.switch.onFailed":
    "{name} 스킬을 켰지만 쓸 수 있는 버전이 없습니다. 이유는 표에 보입니다. 스위치는 켜진 채입니다.",
  "skills.repos.switch.onChecking":
    "{name} 스킬을 켰습니다. 검사가 끝나면 상태가 바뀝니다.",
  "skills.repos.switch.onUnchecked":
    "{name} 스킬을 켰습니다. 켜면서 한 확인은 이 스킬까지 검사하지 못했습니다. 지금 확인을 누르면 저장소 확인을 다시 시도합니다.",
  "skills.repos.switch.onConflict":
    "{name} 스킬은 워크스페이스의 다른 스킬이 먼저 이름을 가져가서 켜지 못했습니다.",
  "skills.repos.switch.off":
    "{name} 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
  "skills.repos.switch.offTurnedOn":
    "{name} 스킬을 껐지만 그사이 다시 켜졌습니다. 지금 스위치는 켜져 있습니다.",
  "skills.repos.switch.changed":
    "그사이 {name} 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
  "skills.repos.switch.detached":
    "원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 {count}개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 접근 탭에서 다시 지정합니다.",
  "skills.repos.offDialog.title": "스킬 끄기",
  "skills.repos.offDialog.consequence":
    "끄면 이 스킬은 에이전트 설정 화면에서 숨겨지고, 새 세션은 이 스킬 없이 시작합니다. 에이전트가 필수로 지정했어도 세션은 거절되지 않고 스킬만 빠집니다. 이미 시작한 세션은 시작할 때 고정한 버전을 끝까지 씁니다. 버전과 에이전트의 지정은 지워지지 않고, 다시 켜면 이어집니다.",
  "skills.repos.offDialog.confirm": "끄기",
  "skills.repos.remove.row": "저장소 제거",
  "skills.repos.remove.rowDescription":
    "이 저장소의 스킬을 모두 회수합니다. 같은 GitHub 저장소를 다시 추가하면 되살릴 수 있습니다.",
  "skills.repos.remove.action": "제거",
  "skills.repos.remove.consequence":
    "제거하면 이 저장소의 스킬이 모두 회수됩니다. 지금 켜 둔 스킬은 {count}개입니다. 새 세션은 이 저장소의 스킬을 받지 못하고, 에이전트가 필수로 지정했어도 스킬 없이 시작합니다. 이미 시작한 세션은 고정한 버전을 끝까지 쓰며, Slack 스레드가 이어지는 세션은 오래 갈 수 있습니다. 버전과 에이전트의 지정은 지워지지 않습니다. 같은 저장소를 다시 추가하면 되살아나고, 스위치는 모두 꺼진 채로 시작합니다.",
  "skills.repos.removed":
    "{repository} 저장소를 제거했습니다. 스킬이 모두 회수됐습니다.",
  "skills.repos.info.usage": "쓰는 곳",
  "skills.repos.usageValue":
    "지정된 에이전트 {agents}개 · 끝나지 않은 세션 {sessions}개",
  "skills.repos.usage.remove":
    "지금 이 저장소의 스킬이 지정된 에이전트는 {agents}개이고, 이 저장소의 스킬을 고정한 끝나지 않은 세션은 {sessions}개입니다.",
  "skills.repos.usage.off":
    "지금 이 스킬이 지정된 에이전트는 {agents}개이고, 이 스킬을 고정한 끝나지 않은 세션은 {sessions}개입니다.",
  "skills.repos.usage.loading":
    "스킬이 지정된 에이전트와 세션 수를 읽는 중입니다.",
  "skills.repos.usage.failed":
    "스킬이 지정된 에이전트와 세션 수를 읽지 못했습니다.",
  "skills.repos.onDialog.title": "스킬 켜기",
  "skills.repos.onDialog.consequence":
    "켜면 이 스킬을 지정해 둔 에이전트 {count}개에 다시 적용됩니다. 그 에이전트의 새 세션은 관리자가 승인한 현재 버전을 받고, 이미 시작한 세션은 그대로입니다.",
  "skills.repos.onDialog.unknown":
    "켜면 이 스킬을 지정해 둔 에이전트가 있으면 그 에이전트에 다시 적용됩니다. 그 에이전트의 새 세션은 관리자가 승인한 현재 버전을 받고, 이미 시작한 세션은 그대로입니다.",
  "skills.repos.onDialog.confirm": "켜기",
  "skills.repos.approvals.title": "승인 대기",
  "skills.repos.approvals.description":
    "자동 검사를 통과한 새 버전은 관리자가 승인해야 현재 버전이 됩니다. 승인하기 전까지 에이전트는 지금의 버전을 그대로 씁니다. 거절하려면 버전 기록에서 그 버전을 엽니다.",
  "skills.repos.approval.title": "{name} v{version} 승인 대기",
  "skills.repos.approval.first":
    "첫 버전입니다. 승인하면 이 스킬의 현재 버전이 됩니다.",
  "skills.repos.approval.since": "승인된 v{version}에서 바뀐 내용입니다.",
  "skills.repos.approval.noFindings":
    "자동 검사가 알릴 변화를 찾지 못했습니다.",
  "skills.repos.approval.compare": "GitHub에서 바뀐 내용 보기",
  "skills.repos.approval.review": "검토하고 승인",
  "skills.repos.approval.reviewFor": "{name} v{version} 검토하고 승인",
  "skills.repos.approval.dialogTitle": "{name} v{version}을(를) 승인할까요?",
  "skills.repos.approval.dialogConsequence":
    "승인하면 이 버전이 현재 버전이 되고, 이 스킬을 쓰는 에이전트의 새 세션이 이 버전을 받습니다. 이미 시작한 세션은 그대로입니다.",
  "skills.repos.approval.confirm": "승인",
  "skills.repos.approval.approving": "승인하는 중…",
  "skills.repos.approval.approved": "{name} v{version}을(를) 승인했습니다.",
  "skills.repos.approval.refusal.baseline_changed":
    "자동 검사의 기준이던 승인 버전이 그사이 바뀌었습니다. 지금 확인을 눌러 새 기준으로 다시 검사한 뒤 승인합니다.",
  "skills.repos.approval.refusal.repository_changed":
    "검사한 뒤 저장소의 ref나 연결이 바뀌었습니다. 지금 확인을 눌러 다시 검사한 뒤 승인합니다.",
  "skills.repos.approval.refusal.repository_unreadable":
    "지금은 이 저장소를 읽을 수 없어 승인하지 않습니다. 저장소의 공개 여부와 App 연결을 확인한 뒤 지금 확인을 누릅니다.",
  "skills.repos.approval.refusal.not_latest":
    "이 버전보다 새 버전이 기다리고 있습니다. 화면을 다시 읽은 뒤 가장 새 버전을 승인합니다.",
  "skills.repos.rule.license_changed": "라이선스 변경",
  "skills.repos.rule.binary_added": "이진 파일 추가",
  "skills.repoSkill.title": "스킬 저장소",
  "skills.repoSkill.description":
    "이 스킬은 등록한 GitHub 스킬 저장소의 한 디렉터리입니다. 저장소 확인에서 자동 검사를 통과한 새 버전은 관리자가 승인해야 현재 버전이 됩니다. 켜고 끄기와 지금 확인, 승인은 저장소 화면에서 하고, 현재 버전을 거절하려면 버전 기록에서 그 버전을 엽니다.",
  "skills.repoSkill.repository": "저장소",
  "skills.repoSkill.path": "디렉터리",
  "skills.repoSkill.open": "저장소 화면 열기",
  "skills.workspace.repositorySkill":
    "저장소 스킬은 워크스페이스 범위에 지정하지 않습니다. 에이전트 설정 화면에서 에이전트마다 지정합니다.",
  "skills.reviewPage.repositorySkill":
    "저장소 스킬의 버전입니다. 자동 검사가 알린 변화를 보고 승인하는 일은 저장소 화면의 승인 대기에서 합니다.",
  "skills.review.pending": "승인 대기",
  "skills.review.approved": "승인됨",
  "skills.review.rejected": "거절됨",
  "skills.review.superseded": "대체됨",
  "skills.archived": "보관됨",
  "skills.versions.title": "버전 기록",
  "skills.versions.description":
    "등록한 순서대로 붙는 번호와 내용 digest의 앞 12자로 버전을 구분합니다.",
  "skills.versions.column.version": "버전",
  "skills.versions.column.source": "출처",
  "skills.versions.column.review": "승인",
  "skills.versions.column.registered": "등록",
  "skills.versions.column.actions": "동작",
  "skills.versions.review": "검토",
  "skills.versions.reviewFor": "{version} 검토",
  "skills.versions.files": "파일 보기",
  "skills.versions.filesFor": "{version} 파일 보기",
  "skills.versions.upload": "업로드",
  "skills.versions.commit": "커밋 {commit}",
  "skills.sync.title": "GitHub 동기화",
  "skills.sync.description":
    "push가 오거나 하루 한 번 확인할 때 ref를 다시 읽고, 내용이 바뀌었으면 새 버전을 만듭니다. 새 버전은 승인 대기로 들어오고, 자동 연동이 켜져 있으면 고정 규칙 검사를 통과한 버전은 바로 승인됩니다.",
  "skills.sync.source": "가져오는 곳",
  "skills.sync.sourceValue": "{repository} · {path} · {ref}",
  "skills.sync.root": "저장소 루트",
  "skills.sync.state": "동기화",
  "skills.sync.on": "켜짐",
  "skills.sync.paused": "멈춤",
  "skills.sync.pausedHint":
    "멈춘 동안 push와 하루 한 번 확인이 이 스킬을 건너뜁니다. 지금 확인은 됩니다.",
  "skills.sync.pause": "멈춤",
  "skills.sync.resume": "다시 켬",
  "skills.sync.pausing": "멈추는 중…",
  "skills.sync.resuming": "다시 켜는 중…",
  "skills.sync.paused.done": "동기화를 멈췄습니다.",
  "skills.sync.resumed.done": "동기화를 다시 켜고 한 번 확인했습니다.",
  "skills.sync.lastCheck": "마지막 확인",
  "skills.sync.never": "아직 확인하지 않았습니다.",
  "skills.sync.lastCheckValue": "{trigger} · {result}",
  "skills.sync.checkNow": "지금 확인",
  "skills.sync.checking": "확인하는 중…",
  "skills.sync.checked": "확인했습니다: {result}",
  "skills.sync.queued":
    "다른 확인이 도는 중이라, 그 확인이 끝난 뒤 한 번 더 확인합니다.",
  "skills.sync.trigger.register": "등록",
  "skills.sync.trigger.webhook": "push",
  "skills.sync.trigger.daily": "하루 한 번 확인",
  "skills.sync.trigger.manual": "지금 확인",
  "skills.sync.trigger.resume": "다시 켬",
  "skills.sync.trigger.auto_approve": "자동 연동 켬",
  "skills.sync.result.created": "새 버전을 만듦",
  "skills.sync.result.unchanged": "바뀐 내용 없음",
  "skills.sync.result.source_missing": "ref나 경로가 없음",
  "skills.sync.result.rejected": "검사에서 거절됨",
  "skills.sync.result.github_unavailable": "GitHub에 닿지 못함",
  "skills.sync.result.paused": "멈춰서 쓰지 않음",
  "skills.sync.webhook.no_public_url":
    "이 설치는 GitHub가 닿는 공개 주소가 없어 push webhook을 받지 못합니다. 하루 한 번 확인과 지금 확인으로만 새 버전을 찾습니다.",
  "skills.sync.webhook.no_secret":
    "GitHub App의 webhook secret이 저장되어 있지 않아 push webhook을 받지 못합니다. 하루 한 번 확인과 지금 확인으로만 새 버전을 찾습니다.",
  "skills.sync.webhook.not_installed":
    "App이 설치되지 않은 공개 저장소라 push webhook을 받지 못합니다. 하루 한 번 확인과 지금 확인으로만 새 버전을 찾습니다.",
  "skills.workspace.title": "워크스페이스 지정",
  "skills.workspace.scope": "모든 에이전트",
  "skills.workspace.description":
    "워크스페이스에 지정하면 모든 에이전트의 새 세션에 적용됩니다. 필수와 금지는 에이전트가 바꿀 수 없습니다.",
  "skills.workspace.value": "{mode} · {version}",
  "skills.workspace.follows": "현재 버전 따라감",
  "skills.workspace.none": "워크스페이스 범위에는 지정하지 않았습니다.",
  "skills.reviewPage.title": "{name} {version}",
  "skills.reviewPage.against": "앞 승인 버전 {version}과 비교합니다.",
  "skills.reviewPage.first":
    "앞 승인 버전이 없어 모든 파일이 새로 추가된 것으로 보입니다.",
  "skills.reviewPage.trigger": "{trigger}로 들어온 커밋 {commit}",
  "skills.reviewPage.files": "파일 {count}개",
  "skills.reviewPage.filesDescription":
    "저장될 트리의 모든 파일입니다. scripts/ 아래 파일과 실행 비트가 있는 파일을 먼저 보입니다.",
  "skills.reviewPage.change.added": "추가",
  "skills.reviewPage.change.changed": "바뀜",
  "skills.reviewPage.change.unchanged": "같음",
  "skills.reviewPage.executable": "실행 파일",
  "skills.reviewPage.binary": "이진 파일 · {size} · sha256 {sha}",
  "skills.reviewPage.diff": "바뀐 줄",
  "skills.reviewPage.diffOf": "{path}의 바뀐 줄",
  "skills.reviewPage.contentOf": "{path}의 전체 내용",
  "skills.reviewPage.noDiff":
    "바뀐 줄을 보일 수 없습니다. 실행 비트만 바뀌었거나 바뀐 부분이 너무 큽니다. 아래 전체 내용을 확인하세요.",
  "skills.reviewPage.content": "전체 내용",
  "skills.reviewPage.removed": "이 버전에서 빠진 파일",
  "skills.checks.title": "고정 규칙 검사",
  "skills.checks.description":
    "앞 승인 버전과 비교해 코드가 정해진 규칙으로 봅니다. 규칙은 우회될 수 있어, 걸린 것이 없어도 바뀐 줄을 읽어야 합니다.",
  "skills.checks.none": "걸린 규칙이 없습니다.",
  "skills.checks.failed":
    "규칙 {count}개에 걸렸습니다. 규칙에 걸린 버전은 자동 연동이 켜져 있어도 자동으로 승인되지 않고, 사람이 승인해야 합니다.",
  "skills.checks.paths": "파일",
  "skills.checks.samples": "걸린 값",
  "skills.checks.lines": "바뀐 줄 {count}줄",
  "skills.checks.tooLarge": "너무 커서 비교하지 못함",
  "skills.checks.unreadable": "너무 크거나 렌더링하지 못해 읽지 못함",
  "skills.checks.rule.scripts_added": "스크립트 추가",
  "skills.checks.rule.large_change": "큰 변경",
  "skills.checks.rule.new_url": "새 URL",
  "skills.checks.rule.hidden_unicode": "숨은 유니코드",
  "skills.checks.rule.instruction_like": "지시처럼 보이는 문장",
  "skills.checks.rule.description_changed": "description 변경",
  "skills.checks.why.scripts_added":
    "앞 승인 버전에서 실행되지 않던 파일이 실행될 수 있습니다. scripts/ 아래 파일, 실행 비트가 있는 파일, 문서가 아닌 파일입니다.",
  "skills.checks.why.large_change":
    "바뀐 줄이 300줄을 넘거나, 너무 커서 비교하지 못했습니다.",
  "skills.checks.why.new_url":
    "앞 승인 버전 어디에도 없던 호스트를 가리키는 줄이 추가됐습니다.",
  "skills.checks.why.hidden_unicode":
    "화면에 보이지 않는 문자(제어 문자, zero-width, 방향 표시·제어, 태그 문자)가 추가됐습니다.",
  "skills.checks.why.instruction_like":
    "지시를 무시하라, 비밀 값을 보내라, 사용자에게 숨기라 같은 문장이 추가됐습니다.",
  "skills.checks.why.description_changed":
    "스킬이 언제 불릴지 정하는 description이 바뀌었습니다.",
  "skills.autoSync.title": "자동 연동",
  "skills.autoSync.on": "켜짐",
  "skills.autoSync.off": "꺼짐",
  "skills.autoSync.hintOff":
    "꺼져 있으면 새 버전은 승인 대기로 들어옵니다. 켜면 고정 규칙 검사를 통과한 버전은 사람의 승인 없이 승인되어 현재 버전이 됩니다. 이 브랜치에 push할 수 있는 사람은 누구나 그렇게 스킬을 바꿀 수 있습니다. 업그레이드 전에 켠 자동 승인은 꺼졌으니, 쓰려면 다시 켭니다.",
  "skills.autoSync.hintOn":
    "고정 규칙 검사를 통과한 버전은 사람의 승인 없이 승인되어 현재 버전이 됩니다. 규칙에 걸린 버전만 승인 대기로 남습니다. 이 브랜치에 push할 수 있는 사람은 누구나 그렇게 스킬을 바꿀 수 있습니다.",
  "skills.autoSync.hintPaused":
    "켜져 있지만 동기화가 멈춰 있어 아무것도 승인하지 않습니다. 동기화를 다시 켜면 한 번 확인합니다.",
  "skills.autoSync.turnOn": "켬",
  "skills.autoSync.turnOff": "끔",
  "skills.autoSync.turningOn": "켜는 중…",
  "skills.autoSync.turningOff": "끄는 중…",
  "skills.autoSync.turnedOn": "자동 연동을 켰습니다.",
  "skills.autoSync.turnedOff": "자동 연동을 껐습니다.",
  "skills.sync.autoApproval": "자동 승인",
  "skills.sync.autoApproval.approved": "자동 승인함",
  "skills.sync.autoApproval.pending": "승인 대기",
  "skills.sync.autoApproval.review": "검토 화면에서 보기",
  "skills.sync.autoApproval.reason.checks_failed":
    "고정 규칙 검사에 걸려 자동 승인하지 않았습니다: {rules}",
  "skills.sync.autoApproval.reason.baseline_changed":
    "검사하는 동안 다른 버전이 승인되어 자동 승인하지 않았습니다. 다음 확인 때 다시 검사합니다.",
  "skills.reviewPage.approve": "승인",
  "skills.reviewPage.reject": "거절",
  "skills.reviewPage.approving": "승인하는 중…",
  "skills.reviewPage.rejecting": "거절하는 중…",
  "skills.reviewPage.approved": "{version}을(를) 승인했습니다.",
  "skills.reviewPage.rejected": "{version}을(를) 거절했습니다.",
  "skills.reviewPage.rejectTitle": "{version}을(를) 거절할까요?",
  "skills.reviewPage.rejectDescription":
    "거절한 버전은 에이전트에 지정할 수 없습니다. 이미 지정된 버전이면, 필수 지정은 세션 시작을 막고 선택 지정은 빠집니다.",
  "skills.refused.self_review":
    "직접 등록한 버전은 다른 어드민이 승인하거나 거절합니다.",
  "skills.refused.version_archived": "보관된 버전입니다.",
  "skills.refused.name_taken": "다른 출처로 이미 등록한 이름입니다.",
  "skills.refused.source_mismatch":
    "이 스킬은 출처가 다릅니다. 출처를 바꾸려면 다른 이름으로 등록하세요.",
  "skills.refused.skill_invalid": "스킬 내용이 검사를 지나지 못했습니다.",
  "skills.refused.moreIssues": "외 {count}개",
  "skills.refused.ref_not_found": "저장소에서 그 ref를 찾지 못했습니다.",
  "skills.refused.connection_required":
    "작성 App이 여럿이라 읽을 App을 골라야 합니다.",
  "skills.refused.connection_not_found":
    "고른 GitHub App이 이 워크스페이스에 없습니다. 연동 > GitHub에서 확인하세요.",
  "skills.refused.repository_not_installed":
    "App이 이 저장소에 설치되어 있지 않아 읽지 못했습니다. 연동 > GitHub에서 설치를 확인하세요.",
  "skills.refused.path_not_found": "그 ref에 이 경로가 없습니다.",
  "skills.refused.github_unreachable": "GitHub에 닿지 못했습니다.",
  "skills.refused.github_rejected": "GitHub가 App의 요청을 거절했습니다.",
  "skills.refused.not_approved": "승인된 버전만 지정할 수 있습니다.",
  "skills.refused.version_not_approved": "승인된 버전만 지정할 수 있습니다.",
  "skills.refused.not_branch":
    "자동 연동은 브랜치에서만 켤 수 있습니다. 태그와 커밋은 자동으로 승인하지 않습니다.",
  "skills.refused.outranked":
    "워크스페이스가 이미 정한 지정은 바꿀 수 없습니다.",
  "skills.uploadDialog.title": "스킬 업로드",
  "skills.uploadDialog.description":
    "SKILL.md가 든 디렉터리 하나를 고릅니다. 128 KiB까지 받습니다. 올린 버전은 승인 대기로 들어갑니다.",
  "skills.uploadDialog.name": "이름",
  "skills.uploadDialog.nameHint":
    "영어 소문자·숫자·대시. SKILL.md frontmatter의 name과 같아야 합니다.",
  "skills.uploadDialog.files": "스킬 디렉터리",
  "skills.uploadDialog.filesHint":
    "디렉터리를 고르면 그 아래 파일을 모두 올립니다. 디렉터리 이름은 경로에서 뺍니다. 첫 줄이 #!인 파일은 실행 파일로 올립니다.",
  "skills.uploadDialog.noFiles": "디렉터리를 고르세요.",
  "skills.uploadDialog.tooLarge": "128 KiB보다 큽니다.",
  "skills.uploadDialog.tooMany": "파일은 {max}개까지 올릴 수 있습니다.",
  "skills.uploadDialog.readFailed":
    "고른 파일을 읽지 못했습니다. 디렉터리를 다시 골라 주세요.",
  "skills.uploadDialog.submit": "업로드",
  "skills.uploadDialog.pending": "올리는 중…",
  "skills.uploaded": "{name} v{version}을(를) 올렸습니다. 승인 대기입니다.",
  "skills.alreadyRegistered": "{name}에 같은 내용의 버전이 이미 있습니다.",
  "skills.githubDialog.title": "GitHub에서 추가",
  "skills.githubDialog.description":
    "워크스페이스의 GitHub App으로 저장소를 읽습니다. 등록한 뒤에는 이 스킬의 새 버전이 동기화로만 들어옵니다.",
  "skills.githubDialog.connection": "읽을 GitHub App",
  "skills.githubDialog.repository": "저장소",
  "skills.githubDialog.repositoryHint": "owner/name",
  "skills.githubDialog.path": "경로",
  "skills.githubDialog.pathHint":
    "SKILL.md가 든 디렉터리. 저장소 루트면 비워 둡니다.",
  "skills.githubDialog.ref": "ref",
  "skills.githubDialog.refHint":
    "브랜치, 태그 또는 40자 커밋. 커밋은 움직이지 않아 동기화하지 않습니다.",
  "skills.githubDialog.submit": "추가",
  "skills.githubDialog.pending": "읽는 중…",
  "skills.githubAdded":
    "{name} v{version}을(를) 가져왔습니다. 승인 대기입니다.",
  "skills.home.title": "스킬 승인 대기 {count}개",
  "skills.home.note": "내용을 보고 승인해야 에이전트에 지정할 수 있습니다.",
  "skills.home.cta": "검토",
  "skills.home.ctaName": "스킬 승인 대기 검토",
  "agentSkills.title": "스킬",
  "agentSkills.description":
    "이 에이전트의 세션이 쓰는 스킬입니다. 워크스페이스가 준 것은 여기서 바꿀 수 없고, 이 에이전트에 더하거나 좁힐 수 있습니다.",
  "agentSkills.empty": "이 에이전트에 닿는 스킬이 없습니다.",
  "agentSkills.fromWorkspace": "워크스페이스",
  "agentSkills.fromAgent": "이 에이전트",
  "agentSkills.locked": "워크스페이스가 준 지정이라 바꿀 수 없습니다.",
  "agentSkills.noVersion": "현재 버전 없음",
  "agentSkills.remove": "빼기",
  "agentSkills.removeFor": "{name} 빼기",
  "agentSkills.removed": "{name}을(를) 뺐습니다.",
  "agentSkills.add": "스킬 지정",
  "agentSkills.skill": "스킬",
  "agentSkills.version": "버전",
  "agentSkills.mode": "모드",
  "agentSkills.pick": "고르세요",
  "agentSkills.noApproved": "승인된 버전이 있는 스킬이 없습니다.",
  "agentSkills.save": "지정",
  "agentSkills.saving": "지정하는 중…",
  "agentSkills.saved": "{name}을(를) 지정했습니다.",
  "agentSkills.hidden": "관리자가 숨김",
  "agentSkills.hiddenNote":
    "이 스킬은 워크스페이스 설정에서 꺼져 있습니다. 새 세션은 이 스킬 없이 시작합니다.",
  "agentSkills.withdrawn": "회수됨",
  "agentSkills.withdrawnNote":
    "이 스킬의 저장소가 제거되었습니다. 새 세션은 이 스킬 없이 시작합니다.",
  "agentSkills.unsupported": "지원 안 됨",
  "agentSkills.engineUnsupported":
    "이 에이전트의 엔진은 스킬을 받지 않습니다. 스킬을 지정할 수 없습니다.",
  "newSession.skillsEngineUnsupported":
    "이 에이전트의 엔진은 스킬을 받지 않아 선택 스킬을 켤 수 없습니다.",
  "newSession.skillRequiredUnsupported":
    "이 에이전트의 엔진은 스킬을 받지 않는데 {name} 스킬이 필수로 지정되어 있습니다. 에이전트나 워크스페이스의 스킬 지정에서 {name}을(를) 빼야 세션을 시작할 수 있습니다.",
  "newSession.skills": "선택 스킬",
  "newSession.skillsHint": "켠 스킬만 이 세션에 들어갑니다.",
  "newSession.skillsLimit":
    "한 세션에 {max}개까지 켤 수 있습니다. 다른 스킬을 켜려면 하나를 끄세요.",
  "newSession.skillToggle": "{name} 켜기",
  "newSession.skillRefused":
    "{name} 스킬의 지정이 바뀌어 이 선택으로는 시작할 수 없습니다. 목록을 다시 읽었으니 확인하고 다시 보내세요.",
  "newSession.skillsUnsupported":
    "이 에이전트의 실행 환경은 스킬을 지원하지 않습니다. 스킬을 끄고 보내세요.",
  "newSession.skillToolMissing":
    "{name} 스킬을 쓰려면 릴리스의 도구에 Skill이 있어야 합니다. 이 스킬을 끄거나 에이전트 카드의 도구에 Skill을 더해 새 릴리스를 만드세요.",
} as const;

export const skillsEn = {
  "skills.nav": "Skill library",
  "skills.title": "Skill library",
  "skills.description":
    "Skills you give agents. A new version can be attached only after an owner or admin other than the one who registered it reads and approves it. In a workspace with a single manager, that person approves. A GitHub skill with auto-sync on has the versions that pass the fixed-rule checks approved with no person's review.",
  "skills.readOnly":
    "You can only view these. Owners and admins register and approve.",
  "skills.empty": "No skills are registered.",
  "skills.upload": "Upload",
  "skills.addGitHub": "Add from GitHub",
  "skills.source.upload": "Uploaded on the web",
  "skills.source.github": "From GitHub",
  "skills.column.name": "Name",
  "skills.column.latest": "Latest version",
  "skills.column.pending": "Awaiting review",
  "skills.column.workspace": "Workspace",
  "skills.versionLabel": "v{version} · {digest}",
  "skills.legacyVersion": "Earlier bundle · {digest}",
  "skills.pendingCount": "{count}",
  "skills.noPending": "None",
  "skills.notAttached": "Not attached",
  "skills.mode.required": "Required",
  "skills.mode.optional": "Optional",
  "skills.mode.forbidden": "Forbidden",
  "skills.pendingMarker": "{count} awaiting review",
  "skills.updateMarker": "{count} skill update notices",
  "skills.notFound": "There is no skill with this name.",
  "skills.tabs.label": "Skill pages",
  "skills.tabs.library": "Library",
  "skills.tabs.repositories": "Repositories",
  "skills.repos.description":
    "Add a GitHub repository (a private one once the Werft GitHub App is installed on it) and every skill in it is listed, switched off. A skill you switch on shows in agent settings once a manager approves a version that passed the automatic check, and whoever sets an agent up chooses, agent by agent, whether it uses the skill. Each new version becomes current only once approved.",
  "skills.repos.add": "Add repository",
  "skills.repos.empty": "No repository has been added.",
  "skills.repos.table": "Skill repositories",
  "skills.repos.column.repository": "Repository",
  "skills.repos.column.skills": "Skills",
  "skills.repos.column.lastSync": "Last check",
  "skills.repos.column.state": "State",
  "skills.repos.state.active": "Followed",
  "skills.repos.state.removed": "Removed",
  "skills.repos.refValue": "ref {ref}",
  "skills.repos.sourceValue": "Skill names {source}:<skill>",
  "skills.repos.neverSynced": "Never checked",
  "skills.repos.syncValue": "{trigger} · {result}",
  "skills.repos.sync.listed": "Listing read",
  "skills.repos.sync.github_unavailable": "GitHub could not be read",
  "skills.repos.sync.source_missing":
    "Repository or ref gone, or no longer public",
  "skills.repos.sync.rejected": "Listing refused",
  "skills.repos.sync.owner_changed": "Owner changed",
  "skills.repos.sync.access_lost": "The App's installation no longer reads it",
  "skills.repos.sync.access_changed": "The App's installation covers it",
  "skills.repos.sync.unknown": "Unknown result",
  "skills.repos.trigger.register": "Added",
  "skills.repos.trigger.manual": "Check now",
  "skills.repos.trigger.ref": "Ref change",
  "skills.repos.trigger.daily": "Daily check",
  "skills.repos.trigger.enable": "Skill switched on",
  "skills.repos.addDialog.title": "Add a skill repository",
  "skills.repos.addDialog.description":
    "Adding is the approval. Every skill in the repository is listed and starts switched off. Public repositories on github.com can be added. A private repository can be added once the Werft GitHub App is installed on it.",
  "skills.repos.addDialog.repository": "GitHub repository",
  "skills.repos.addDialog.repositoryHint":
    "Enter owner/name or the address https://github.com/owner/name. Example: anthropics/skills",
  "skills.repos.addDialog.ref": "Ref",
  "skills.repos.addDialog.refHint":
    "A branch, a tag or a 40-character commit. Left empty, the repository's default branch is followed.",
  "skills.repos.addDialog.submit": "Add",
  "skills.repos.addDialog.pending": "Adding…",
  "skills.repos.addDialog.badAddress":
    "Write the repository as owner/name or https://github.com/owner/name.",
  "skills.repos.refused.no_installation":
    "No GitHub App of this workspace is installed anywhere, so GitHub cannot be read. Install the author App on an account or organization under Workspace settings > Integrations > GitHub, then add the repository again. It does not have to be installed on the repository you add.",
  "skills.repos.refused.repository_not_reachable":
    "The repository at this address could not be read. A private repository needs the Werft GitHub App installed on it: add this repository to the App's installation on GitHub, then add it again. For a public repository, check the owner and the name.",
  "skills.repos.refused.repository_not_found":
    "GitHub shows no public repository at that address. Check the owner and the name.",
  "skills.repos.refused.access_changed":
    "An installation of this workspace's App covers the repository now. Choose Read with the App installation first.",
  "skills.repos.refused.owner_changed":
    "The repository's owner is not the one it had when it was added. Remove the repository and add it again.",
  "skills.repos.install.app": "App to install: {name}",
  "skills.repos.install.open": "Open the App's installation on GitHub",
  "skills.repos.install.settings": "Open Integrations > GitHub",
  "skills.repos.refused.repository_not_public":
    "A repository the App is not installed on can be followed only if it is public. For a private repository, install the Werft GitHub App on it, then add it.",
  "skills.repos.refused.listing_refused":
    "The repository's skill listing cannot be read.",
  "skills.repos.refused.repository_already_registered":
    "The workspace already follows that repository. To change its ref, change it on the repository's page.",
  "skills.repos.refused.source_name_taken":
    "Other repositories of the workspace already put both this repository's name and '<owner>-<name>' before their skill names, so it cannot be followed.",
  "skills.repos.refused.source_name_holders":
    "Repositories holding them: {holders}.",
  "skills.repos.refused.skill_listing_refused":
    "The listing check refuses this directory, so it cannot be switched on. The table shows why.",
  "skills.repos.refused.skill_missing":
    "The directory is gone from the repository, so it cannot be switched on.",
  "skills.repos.refused.repository_removed":
    "The repository is removed. Adding the same GitHub repository again brings it back.",
  "skills.repos.refused.skill_name_conflict":
    "Another skill of the workspace already holds this name, so it cannot be switched on. A name belongs to the skill that held it first.",
  "skills.repos.refused.repository_changed":
    "The repository changed meanwhile (removed, brought back or given another ref). Read the page again, then try again.",
  "skills.repos.breadcrumb": "Repositories",
  "skills.repos.notFound": "There is no such repository.",
  "skills.repos.removedNotice":
    "This repository is removed. Its skills are withdrawn: a new session does not get them, and a session that already started keeps the version it pinned to the end. Adding the same GitHub repository again from the repository list brings it back, with every switch off.",
  "skills.repos.info.title": "Repository",
  "skills.repos.info.ref": "Ref followed",
  "skills.repos.info.changeRef": "Change ref",
  "skills.repos.info.commit": "Last commit read",
  "skills.repos.info.noCommit": "None yet",
  "skills.repos.info.access": "Read with",
  "skills.repos.access.public": "Public repository",
  "skills.repos.access.installation": "App installation",
  "skills.repos.access.read": "Read with the App installation",
  "skills.repos.access.pending": "Switching to the App installation…",
  "skills.repos.access.changed":
    "It is read with the App installation now. Content read anew waits for approval.",
  "skills.repos.info.license": "Repository license",
  "skills.repos.info.noLicense": "GitHub names no license.",
  "skills.repos.info.discovery": "Discovery",
  "skills.repos.discovery.marketplace": "marketplace.json",
  "skills.repos.discovery.folders": "SKILL.md folders",
  "skills.repos.discovery.unknown": "Unknown",
  "skills.repos.plugins.unlisted": "Not in marketplace.json",
  "skills.repos.plugins.external":
    "Plugins from outside the repository are not accepted: {names}",
  "skills.repos.info.lastSync": "Last check",
  "skills.repos.info.checkNow": "Check now",
  "skills.repos.info.checking": "Checking…",
  "skills.repos.check.checked": "The check has ended. Result: {result}",
  "skills.repos.check.observed": "A new check was recorded. Result: {result}",
  "skills.repos.check.queued":
    "A check is already running; the listing is read once more when it ends.",
  "skills.repos.check.lease_lost":
    "Another check took this repository over. What it records shows under Last check.",
  "skills.repos.syncAlert.github_unavailable":
    "The last check could not read GitHub. The skills stay as they are. Check now, or the next check, reads again.",
  "skills.repos.syncAlert.source_missing":
    "The repository or its ref is gone, or it is no longer public. Active versions stay in use, and no new version comes in.",
  "skills.repos.syncAlert.owner_changed":
    "The repository's owner is not the one it had when it was added, so updates have stopped. Active versions stay in use. To take updates again, remove the repository and add it again.",
  "skills.repos.syncAlert.rejected":
    "The repository's skill listing cannot be read, so the last check did not read it.",
  "skills.repos.syncAlert.access_lost":
    "The repository left the App's installation, the installation was removed or suspended, or it lacks the contents permission. Nothing was read. Approved versions stay in use; a version waiting for approval cannot be approved.",
  "skills.repos.syncAlert.access_changed":
    "An installation of this workspace's App covers the repository now, so it was not read as a public repository. The current version stays in use. Choose Read with the App installation to read it through that installation; new content waits for approval.",
  "skills.repos.syncAlert.unknown":
    "This screen does not know the last check's result. Upgrade the web console and the API to the same release.",
  "skills.repos.refDialog.title": "Change the ref",
  "skills.repos.refDialog.description":
    "The listing is read again at the new ref, and each skill that is switched on goes through the automatic check again with the content there.",
  "skills.repos.refDialog.submit": "Change",
  "skills.repos.refDialog.pending": "Changing…",
  "skills.repos.refChanged": "The ref followed is now {ref}.",
  "skills.repos.refUnchanged": "The repository already follows that ref.",
  "skills.repos.skills.title": "Skills",
  "skills.repos.skills.description":
    "Switching a skill on fetches all its files and runs the automatic check; only a version that passes is stored and shown in agent settings. Content the check blocks is not stored, and no person can wave it through. Once the source is fixed, the next check runs again.",
  "skills.repos.skills.empty":
    "No directory holding SKILL.md was found in this repository.",
  "skills.repos.skills.column.skill": "Skill",
  "skills.repos.skills.column.content": "Content",
  "skills.repos.skills.column.status": "Status",
  "skills.repos.skills.column.use": "On",
  "skills.repos.skills.unnamed": "Name not read",
  "skills.repos.skills.root": "Repository root",
  "skills.repos.skills.unreadName": "{path} (registered name not read)",
  "skills.repos.skills.listedAs": "Name in SKILL.md: {name}",
  "skills.repos.skills.files": "{count} files · {size}",
  "skills.repos.skills.scripts": "Has scripts",
  "skills.repos.skills.license": "License: {license}",
  "skills.repos.skills.noLicense": "No license stated",
  "skills.repos.skills.warnings": "{count} warnings: {rules}",
  "skills.repos.status.off": "Off",
  "skills.repos.status.unavailable": "Cannot be switched on",
  "skills.repos.status.conflict": "Name taken",
  "skills.repos.status.checking": "Checking",
  "skills.repos.status.on": "Active",
  "skills.repos.status.failed": "Failed",
  "skills.repos.status.awaiting_approval": "Awaiting approval",
  "skills.repos.status.withdrawn": "Withdrawn",
  "skills.repos.switch.onKept":
    "{name} is switched on. Its current version shows in agent settings. When its new content is checked, the result shows in its row.",
  "skills.repos.switch.onHeld":
    "{name} is switched on. Its current version stays in use. The last check did not pass; the table shows why.",
  "skills.repos.switch.onTurnedOff":
    "The switch of {name} is off again. If a check turned it off, the table shows why.",
  "skills.repos.refused.unanswered":
    "It is not known whether the request went through. It may have been applied: look at the state the page shows, then try again if needed.",
  "skills.repos.wait.expired":
    "The page stopped reading again. A check may not have ended yet. What shows is the state last read; opening the page again reads it anew.",
  "skills.repos.reason.noVersion":
    "There is no current version. If one passed before, a manager rejected or archived it. A new one comes once the source changes and a check passes.",
  "skills.repos.issue.name_changed":
    "SKILL.md no longer names the skill it was switched on as, so the switch was turned off. Switched on again, it goes by the name it shows now.",
  "skills.repos.issue.tree_truncated":
    "GitHub did not return the repository's whole file list.",
  "skills.repos.issue.too_many_skills": "Too many skill directories.",
  "skills.repos.issue.path_too_long": "A skill directory's path is too long.",
  "skills.repos.issue.listing_too_large":
    "The SKILL.md files are too large together.",
  "skills.repos.refDialog.refHint": "A branch, a tag or a 40-character commit.",
  "skills.repos.tag.updateHeld": "Update held back",
  "skills.repos.tag.gone": "Gone from the source",
  "skills.repos.reason.updateHeld":
    "The last check did not pass, so the current version stays in use.",
  "skills.repos.reason.gone":
    "The directory is gone from the repository. No new version comes in.",
  "skills.repos.reason.conflict.upload":
    "An uploaded skill holds this name. A name belongs to the skill that held it first.",
  "skills.repos.reason.conflict.github":
    "Another skill taken from GitHub holds this name. A name belongs to the skill that held it first.",
  "skills.repos.reason.conflict.unknown":
    "Another skill of the workspace holds this name.",
  "skills.repos.reason.nameShared":
    "Another listed directory reads the same name. The first to become active takes the name.",
  "skills.repos.reason.checking":
    "No check has been recorded since it was switched on.",
  "skills.repos.result.blocked":
    "The automatic check blocked the content. None of it was stored.",
  "skills.repos.result.rejected": "The checker refused the skill's structure.",
  "skills.repos.result.source_missing":
    "The directory could not be read at the commit that was checked: it is gone, or the repository can no longer be read.",
  "skills.repos.result.github_unavailable":
    "GitHub could not be read. The next check tries again.",
  "skills.repos.result.gate_unavailable":
    "The automatic check gave no answer (busy, out of time or failed). That is not a pass; the next check runs it again.",
  "skills.repos.result.withheld":
    "The content is a version a manager rejected or archived, so it stays out.",
  "skills.repos.result.baseline_changed":
    "Another version of this skill was approved or rejected while the check ran. The next check judges again.",
  "skills.repos.result.name_conflict":
    "Another skill of the workspace took this name first, so the switch was turned off.",
  "skills.repos.result.name_conflict_update":
    "This update overlaps another skill of the workspace and was not taken. The switch stays on.",
  "skills.repos.rule.file_type":
    "A file type that is not accepted (an executable, an archive or an unknown binary)",
  "skills.repos.rule.hidden_override":
    "Unicode characters that do not show (tag characters, direction overrides)",
  "skills.repos.rule.secret": "A string that looks like a secret",
  "skills.repos.rule.hidden_unicode": "Invisible Unicode characters",
  "skills.repos.rule.instruction_like": "Text that reads like an instruction",
  "skills.repos.rule.host_not_allowlisted": "A host not on the allowlist",
  "skills.repos.rule.network_call": "A package install or a network call",
  "skills.repos.rule.license_missing": "No license",
  "skills.repos.rule.license_unclassified":
    "A license that could not be classified",
  "skills.repos.rule.license_notice_missing":
    "The repository's license notice file is not inside the skill",
  "skills.repos.finding": "{rule}: {paths}",
  "skills.repos.findingMore": "{rule}: {paths} and {count} more",
  "skills.repos.issue.bad_frontmatter":
    "The SKILL.md frontmatter does not follow the rules.",
  "skills.repos.issue.disallowed_frontmatter_key":
    "The SKILL.md frontmatter holds a key that is not accepted.",
  "skills.repos.issue.dynamic_context":
    "Dynamic context, which runs a command to fill in content, is not accepted.",
  "skills.repos.issue.denied_path":
    "A path that can run code or widen permissions is not accepted.",
  "skills.repos.issue.path_not_allowed": "A path a skill cannot hold.",
  "skills.repos.issue.unsafe_path": "An unsafe path.",
  "skills.repos.issue.unsupported_entry_kind":
    "Symlinks and submodules are not accepted.",
  "skills.repos.issue.missing_skill_file":
    "SKILL.md is missing or could not be read.",
  "skills.repos.issue.marketplace_too_large":
    "marketplace.json is too large (over 64 KiB).",
  "skills.repos.issue.marketplace_invalid":
    "marketplace.json is not in the expected form.",
  "skills.repos.issue.external_source":
    "Sources outside the repository are not accepted.",
  "skills.repos.issue.path_outside_repository":
    "marketplace.json points to a path outside the repository.",
  "skills.repos.issue.too_many_files": "Too many files.",
  "skills.repos.issue.file_too_large": "A file is too large.",
  "skills.repos.issue.bundle_too_large": "The skill is too large as a whole.",
  "skills.repos.issueDetail": "{path}: {message}",
  "skills.repos.switch.on":
    "{name} is switched on. It passed the automatic check and shows in agent settings.",
  "skills.repos.switch.onAwaiting":
    "{name} is switched on. A version passed the automatic check and is awaiting approval; approved under Awaiting approval below, it shows in agent settings.",
  "skills.repos.switch.onAwaitingRefused":
    "{name} is switched on. Its version awaiting approval cannot be approved now; Awaiting approval below shows why.",
  "skills.repos.switch.onWithPending":
    "{name} is switched on. Its current version shows in agent settings, and a new version waits for approval under Awaiting approval below.",
  "skills.repos.switch.onFailed":
    "{name} is switched on but has no version to use. The table shows why. The switch stays on.",
  "skills.repos.switch.onChecking":
    "{name} is switched on. Its status changes when the check ends.",
  "skills.repos.switch.onUnchecked":
    "{name} was switched on. The check that ran with it did not get to this skill. Check now tries the repository's check again.",
  "skills.repos.switch.onConflict":
    "{name} could not be switched on: another skill of the workspace took the name first.",
  "skills.repos.switch.off":
    "{name} is switched off. A new session starts without it.",
  "skills.repos.switch.offTurnedOn":
    "{name} was switched off, but it was switched on again meanwhile. Its switch is on now.",
  "skills.repos.switch.changed":
    "{name} changed meanwhile, so its switch was not changed. Check the row as it is now and choose again.",
  "skills.repos.switch.detached":
    "The skill moved here from a path gone from the repository, and was taken from the agents that had it (agents: {count}). To keep them using it, give it to each again on its Access tab.",
  "skills.repos.offDialog.title": "Switch the skill off",
  "skills.repos.offDialog.consequence":
    "Off, the skill is hidden from agent settings and a new session starts without it. Where an agent requires it, the session is not refused: it only leaves the skill out. A session that already started keeps the version it pinned to the end. Its versions and the agents' attachments stay, and switching it on again takes up where it was.",
  "skills.repos.offDialog.confirm": "Switch off",
  "skills.repos.remove.row": "Remove the repository",
  "skills.repos.remove.rowDescription":
    "Withdraws every skill of this repository. Adding the same GitHub repository again brings it back.",
  "skills.repos.remove.action": "Remove",
  "skills.repos.remove.consequence":
    "Removing withdraws every skill of this repository; {count} are switched on now. A new session does not get them, and where an agent requires one the session starts without it. A session that already started keeps the version it pinned to the end, and one whose Slack thread goes on can last long. The versions and the agents' attachments stay. Adding the same repository again brings it back, with every switch off.",
  "skills.repos.removed": "{repository} is removed. Its skills are withdrawn.",
  "skills.repos.info.usage": "In use",
  "skills.repos.usageValue":
    "{agents} agents attached · {sessions} unfinished sessions",
  "skills.repos.usage.remove":
    "Right now {agents} agents have this repository's skills attached, and {sessions} unfinished sessions hold a version of one.",
  "skills.repos.usage.off":
    "Right now {agents} agents have this skill attached, and {sessions} unfinished sessions hold a version of it.",
  "skills.repos.usage.loading":
    "Reading how many agents have it attached and how many sessions hold it.",
  "skills.repos.usage.failed":
    "Could not read how many agents have it attached and how many sessions hold it.",
  "skills.repos.onDialog.title": "Switch skill on",
  "skills.repos.onDialog.consequence":
    "Switched on, this skill applies again to the {count} agents it is attached to. Their new sessions take the current version a manager approved; sessions already started stay as they are.",
  "skills.repos.onDialog.unknown":
    "Switched on, this skill applies again to any agents it is attached to. Their new sessions take the current version a manager approved; sessions already started stay as they are.",
  "skills.repos.onDialog.confirm": "Switch on",
  "skills.repos.approvals.title": "Awaiting approval",
  "skills.repos.approvals.description":
    "A new version that passed the automatic check becomes the current version only once a manager approves it. Until then, agents keep using the version they have. To reject one, open it in the version history.",
  "skills.repos.approval.title": "{name} v{version} awaiting approval",
  "skills.repos.approval.first":
    "The first version. Approved, it becomes this skill's current version.",
  "skills.repos.approval.since": "Changes since the approved v{version}.",
  "skills.repos.approval.noFindings":
    "The automatic check found no change to point out.",
  "skills.repos.approval.compare": "See the changes on GitHub",
  "skills.repos.approval.review": "Review and approve",
  "skills.repos.approval.reviewFor": "Review and approve {name} v{version}",
  "skills.repos.approval.dialogTitle": "Approve {name} v{version}?",
  "skills.repos.approval.dialogConsequence":
    "Approved, this version becomes the current version, and new sessions of agents using this skill take it. Sessions already started stay as they are.",
  "skills.repos.approval.confirm": "Approve",
  "skills.repos.approval.approving": "Approving…",
  "skills.repos.approval.approved": "Approved {name} v{version}.",
  "skills.repos.approval.refusal.baseline_changed":
    "The approved version the automatic check measured from changed meanwhile. Select Check now to check it again against the new one, then approve.",
  "skills.repos.approval.refusal.repository_changed":
    "The repository's ref or connection changed after the check. Select Check now to check it again, then approve.",
  "skills.repos.approval.refusal.repository_unreadable":
    "This repository cannot be read now, so nothing is approved. Make sure it is public and the App connection works, then select Check now.",
  "skills.repos.approval.refusal.not_latest":
    "A newer version is waiting. Read the page again and approve the newest one.",
  "skills.repos.rule.license_changed": "License changed",
  "skills.repos.rule.binary_added": "Binary file added",
  "skills.repoSkill.title": "Skill repository",
  "skills.repoSkill.description":
    "This skill is a directory of a registered GitHub skill repository. A new version that passed the automatic check when the repository was checked becomes the current version once a manager approves it. Switch it on or off, check it and approve it on the repository page; to reject the current version, open it in the version history.",
  "skills.repoSkill.repository": "Repository",
  "skills.repoSkill.path": "Directory",
  "skills.repoSkill.open": "Open the repository page",
  "skills.workspace.repositorySkill":
    "A repository skill is not attached at the workspace scope. Attach it to each agent in the agent's settings.",
  "skills.reviewPage.repositorySkill":
    "A repository skill's version. It is approved under Awaiting approval on the repository page, with what the automatic check pointed out.",
  "skills.review.pending": "Awaiting review",
  "skills.review.approved": "Approved",
  "skills.review.rejected": "Rejected",
  "skills.review.superseded": "Superseded",
  "skills.archived": "Archived",
  "skills.versions.title": "Versions",
  "skills.versions.description":
    "A version is its registration number and the first 12 characters of its content digest.",
  "skills.versions.column.version": "Version",
  "skills.versions.column.source": "Source",
  "skills.versions.column.review": "Review",
  "skills.versions.column.registered": "Registered",
  "skills.versions.column.actions": "Actions",
  "skills.versions.review": "Review",
  "skills.versions.reviewFor": "Review {version}",
  "skills.versions.files": "View files",
  "skills.versions.filesFor": "View files of {version}",
  "skills.versions.upload": "Upload",
  "skills.versions.commit": "Commit {commit}",
  "skills.sync.title": "GitHub sync",
  "skills.sync.description":
    "On a push or the daily check the ref is read again; changed content becomes a new version. It waits for review, or, with auto-sync on, is approved at once when it passes the fixed-rule checks.",
  "skills.sync.source": "Source",
  "skills.sync.sourceValue": "{repository} · {path} · {ref}",
  "skills.sync.root": "repository root",
  "skills.sync.state": "Sync",
  "skills.sync.on": "On",
  "skills.sync.paused": "Paused",
  "skills.sync.pausedHint":
    "While paused, pushes and the daily check skip this skill. Check now still works.",
  "skills.sync.pause": "Pause",
  "skills.sync.resume": "Resume",
  "skills.sync.pausing": "Pausing…",
  "skills.sync.resuming": "Resuming…",
  "skills.sync.paused.done": "Sync is paused.",
  "skills.sync.resumed.done": "Sync is back on and was checked once.",
  "skills.sync.lastCheck": "Last check",
  "skills.sync.never": "Not checked yet.",
  "skills.sync.lastCheckValue": "{trigger} · {result}",
  "skills.sync.checkNow": "Check now",
  "skills.sync.checking": "Checking…",
  "skills.sync.checked": "Checked: {result}",
  "skills.sync.queued":
    "Another check is running; it checks once more when that one ends.",
  "skills.sync.trigger.register": "Registration",
  "skills.sync.trigger.webhook": "Push",
  "skills.sync.trigger.daily": "Daily check",
  "skills.sync.trigger.manual": "Check now",
  "skills.sync.trigger.resume": "Resume",
  "skills.sync.trigger.auto_approve": "Auto-sync turned on",
  "skills.sync.result.created": "new version",
  "skills.sync.result.unchanged": "no change",
  "skills.sync.result.source_missing": "ref or path is gone",
  "skills.sync.result.rejected": "refused by the checker",
  "skills.sync.result.github_unavailable": "GitHub unreachable",
  "skills.sync.result.paused": "paused, nothing written",
  "skills.sync.webhook.no_public_url":
    "This installation has no public address GitHub can reach, so it gets no push webhooks. New versions are found only by the daily check and Check now.",
  "skills.sync.webhook.no_secret":
    "The GitHub App's webhook secret is not stored, so this installation gets no push webhooks. New versions are found only by the daily check and Check now.",
  "skills.sync.webhook.not_installed":
    "The App is not installed on this public repository, so it gets no push webhooks. New versions are found only by the daily check and Check now.",
  "skills.workspace.title": "Workspace attachment",
  "skills.workspace.scope": "All agents",
  "skills.workspace.description":
    "Attached to the workspace, it applies to new sessions of every agent. An agent cannot change a required or forbidden attachment.",
  "skills.workspace.value": "{mode} · {version}",
  "skills.workspace.follows": "follows the current version",
  "skills.workspace.none": "Not attached at the workspace scope.",
  "skills.reviewPage.title": "{name} {version}",
  "skills.reviewPage.against": "Compared with the previous approved {version}.",
  "skills.reviewPage.first":
    "There is no previous approved version, so every file shows as added.",
  "skills.reviewPage.trigger": "Commit {commit}, by {trigger}",
  "skills.reviewPage.files": "{count} files",
  "skills.reviewPage.filesDescription":
    "Every file of the tree to be stored. Files under scripts/ and files with the execute bit come first.",
  "skills.reviewPage.change.added": "Added",
  "skills.reviewPage.change.changed": "Changed",
  "skills.reviewPage.change.unchanged": "Unchanged",
  "skills.reviewPage.executable": "Executable",
  "skills.reviewPage.binary": "Binary · {size} · sha256 {sha}",
  "skills.reviewPage.diff": "Changed lines",
  "skills.reviewPage.diffOf": "Changed lines of {path}",
  "skills.reviewPage.contentOf": "Full content of {path}",
  "skills.reviewPage.noDiff":
    "Changed lines cannot be shown: only the execute bit changed, or the change is too large. Read the full content below.",
  "skills.reviewPage.content": "Full content",
  "skills.reviewPage.removed": "Files this version drops",
  "skills.checks.title": "Fixed-rule checks",
  "skills.checks.description":
    "Code reads the change from the previous approved version against fixed rules. Rules can be evaded, so read the changed lines even when nothing is caught.",
  "skills.checks.none": "No rule caught anything.",
  "skills.checks.failed":
    "{count} rules caught this version. A version a rule catches is not approved automatically even with auto-sync on; a person has to approve it.",
  "skills.checks.paths": "Files",
  "skills.checks.samples": "Caught",
  "skills.checks.lines": "{count} changed lines",
  "skills.checks.tooLarge": "too large to compare",
  "skills.checks.unreadable": "unread: too large or could not be rendered",
  "skills.checks.rule.scripts_added": "Script added",
  "skills.checks.rule.large_change": "Large change",
  "skills.checks.rule.new_url": "New URL",
  "skills.checks.rule.hidden_unicode": "Hidden Unicode",
  "skills.checks.rule.instruction_like": "Instruction-like sentence",
  "skills.checks.rule.description_changed": "Description changed",
  "skills.checks.why.scripts_added":
    "A file the previous approved version did not run can now run: a file under scripts/, one with the execute bit, or one that is not a document.",
  "skills.checks.why.large_change":
    "More than 300 lines changed, or the change was too large to compare.",
  "skills.checks.why.new_url":
    "An added line points to a host no file of the previous approved version names.",
  "skills.checks.why.hidden_unicode":
    "Characters you cannot see (control characters, zero-width, direction marks and controls, tag characters) were added.",
  "skills.checks.why.instruction_like":
    "A sentence like ignore your instructions, send the credentials, or hide this from the user was added.",
  "skills.checks.why.description_changed":
    "The description, which decides when the skill is used, changed.",
  "skills.autoSync.title": "Auto-sync",
  "skills.autoSync.on": "On",
  "skills.autoSync.off": "Off",
  "skills.autoSync.hintOff":
    "While off, a new version waits for review. Turn it on and a version that passes the fixed-rule checks is approved with no person's review and becomes the current version. Anyone who can push to this branch can change the skill that way. Auto-approve turned on before the upgrade was turned off; turn it on again to use it.",
  "skills.autoSync.hintOn":
    "A version that passes the fixed-rule checks is approved with no person's review and becomes the current version. Only a version a rule catches waits for review. Anyone who can push to this branch can change the skill that way.",
  "skills.autoSync.hintPaused":
    "It is on, but sync is paused, so nothing is approved. Resuming sync checks once.",
  "skills.autoSync.turnOn": "Turn on",
  "skills.autoSync.turnOff": "Turn off",
  "skills.autoSync.turningOn": "Turning on…",
  "skills.autoSync.turningOff": "Turning off…",
  "skills.autoSync.turnedOn": "Auto-sync is on.",
  "skills.autoSync.turnedOff": "Auto-sync is off.",
  "skills.sync.autoApproval": "Auto-approve",
  "skills.sync.autoApproval.approved": "Approved",
  "skills.sync.autoApproval.pending": "Pending",
  "skills.sync.autoApproval.review": "Open the review",
  "skills.sync.autoApproval.reason.checks_failed":
    "Not approved: fixed-rule checks caught {rules}",
  "skills.sync.autoApproval.reason.baseline_changed":
    "Not approved: another version was approved while the checks ran. The next check judges it again.",
  "skills.reviewPage.approve": "Approve",
  "skills.reviewPage.reject": "Reject",
  "skills.reviewPage.approving": "Approving…",
  "skills.reviewPage.rejecting": "Rejecting…",
  "skills.reviewPage.approved": "Approved {version}.",
  "skills.reviewPage.rejected": "Rejected {version}.",
  "skills.reviewPage.rejectTitle": "Reject {version}?",
  "skills.reviewPage.rejectDescription":
    "A rejected version cannot be attached. If it is attached already, a required attachment stops sessions from starting and an optional one is left out.",
  "skills.refused.self_review":
    "Another admin approves or rejects a version you registered.",
  "skills.refused.version_archived": "This version is archived.",
  "skills.refused.name_taken":
    "This name is already registered from another source.",
  "skills.refused.source_mismatch":
    "This skill has another source. To change the source, register it under another name.",
  "skills.refused.skill_invalid": "The skill did not pass the checks.",
  "skills.refused.moreIssues": "and {count} more",
  "skills.refused.ref_not_found": "The ref was not found in the repository.",
  "skills.refused.connection_required":
    "There are several author Apps; choose the one to read with.",
  "skills.refused.connection_not_found":
    "The chosen GitHub App is not in this workspace. Check Integrations > GitHub.",
  "skills.refused.repository_not_installed":
    "The App is not installed on this repository, so it could not read it. Check the installation in Integrations > GitHub.",
  "skills.refused.path_not_found": "This path does not exist at that ref.",
  "skills.refused.github_unreachable": "GitHub could not be reached.",
  "skills.refused.github_rejected": "GitHub refused the App's request.",
  "skills.refused.not_approved": "Only an approved version can be attached.",
  "skills.refused.version_not_approved":
    "Only an approved version can be attached.",
  "skills.refused.not_branch":
    "Auto-sync can be turned on for a branch only. A tag or a commit is never approved automatically.",
  "skills.refused.outranked":
    "The workspace already set this attachment; it cannot be changed here.",
  "skills.uploadDialog.title": "Upload a skill",
  "skills.uploadDialog.description":
    "Pick one directory holding SKILL.md, up to 128 KiB. The uploaded version awaits review.",
  "skills.uploadDialog.name": "Name",
  "skills.uploadDialog.nameHint":
    "Lowercase letters, digits and dashes; the same as the name in the SKILL.md frontmatter.",
  "skills.uploadDialog.files": "Skill directory",
  "skills.uploadDialog.filesHint":
    "Every file under the directory you pick is uploaded, without the directory's own name. A file whose first line starts with #! is uploaded as executable.",
  "skills.uploadDialog.noFiles": "Pick a directory.",
  "skills.uploadDialog.tooLarge": "It is larger than 128 KiB.",
  "skills.uploadDialog.tooMany": "Up to {max} files can be uploaded.",
  "skills.uploadDialog.readFailed":
    "The chosen files could not be read. Choose the directory again.",
  "skills.uploadDialog.submit": "Upload",
  "skills.uploadDialog.pending": "Uploading…",
  "skills.uploaded": "Uploaded {name} v{version}. It awaits review.",
  "skills.alreadyRegistered": "{name} already has a version with this content.",
  "skills.githubDialog.title": "Add from GitHub",
  "skills.githubDialog.description":
    "The workspace's GitHub App reads the repository. Once added, new versions of this skill come only from sync.",
  "skills.githubDialog.connection": "GitHub App to read with",
  "skills.githubDialog.repository": "Repository",
  "skills.githubDialog.repositoryHint": "owner/name",
  "skills.githubDialog.path": "Path",
  "skills.githubDialog.pathHint":
    "The directory holding SKILL.md. Leave it empty for the repository root.",
  "skills.githubDialog.ref": "Ref",
  "skills.githubDialog.refHint":
    "A branch, a tag or a 40-character commit. A commit never moves, so it is never synced.",
  "skills.githubDialog.submit": "Add",
  "skills.githubDialog.pending": "Reading…",
  "skills.githubAdded": "Added {name} v{version}. It awaits review.",
  "skills.home.title": "{count} skill versions awaiting review",
  "skills.home.note":
    "A version can be attached once its content is read and approved.",
  "skills.home.cta": "Review",
  "skills.home.ctaName": "Review skills awaiting review",
  "agentSkills.title": "Skills",
  "agentSkills.description":
    "The skills this agent's sessions use. What the workspace gives cannot be changed here; you can add to it or narrow it for this agent.",
  "agentSkills.empty": "No skill reaches this agent.",
  "agentSkills.fromWorkspace": "Workspace",
  "agentSkills.fromAgent": "This agent",
  "agentSkills.locked": "Set by the workspace; it cannot be changed here.",
  "agentSkills.noVersion": "No current version",
  "agentSkills.remove": "Remove",
  "agentSkills.removeFor": "Remove {name}",
  "agentSkills.removed": "Removed {name}.",
  "agentSkills.add": "Attach a skill",
  "agentSkills.skill": "Skill",
  "agentSkills.version": "Version",
  "agentSkills.mode": "Mode",
  "agentSkills.pick": "Choose",
  "agentSkills.noApproved": "No skill has an approved version.",
  "agentSkills.save": "Attach",
  "agentSkills.saving": "Attaching…",
  "agentSkills.saved": "Attached {name}.",
  "agentSkills.hidden": "Hidden by an admin",
  "agentSkills.hiddenNote":
    "This skill is off in the workspace settings. New sessions start without it.",
  "agentSkills.withdrawn": "Withdrawn",
  "agentSkills.withdrawnNote":
    "This skill's repository was removed. New sessions start without it.",
  "agentSkills.unsupported": "Not supported",
  "agentSkills.engineUnsupported":
    "This agent's engine takes no skills, so none can be attached.",
  "newSession.skillsEngineUnsupported":
    "This agent's engine takes no skills, so optional skills cannot be turned on.",
  "newSession.skillRequiredUnsupported":
    "This agent's engine takes no skills, but {name} is attached as required. Remove {name} from the agent's or the workspace's skill attachments to start a session.",
  "newSession.skills": "Optional skills",
  "newSession.skillsHint": "Only the skills you turn on go into this session.",
  "newSession.skillsLimit":
    "A session can turn on up to {max}. Turn one off to turn on another.",
  "newSession.skillToggle": "Turn on {name}",
  "newSession.skillRefused":
    "The {name} skill's attachment changed, so the session cannot start with this choice. The list was read again; check it and send again.",
  "newSession.skillsUnsupported":
    "This agent's runtime does not support skills. Turn the skills off and send again.",
  "newSession.skillToolMissing":
    "The {name} skill needs the Skill tool in the release's tools. Turn the skill off, or add Skill to the agent card's tools and make a new release.",
} as const satisfies Record<keyof typeof skillsKo, string>;

export const skillsJa = {
  "skills.nav": "スキルライブラリ",
  "skills.title": "スキルライブラリ",
  "skills.description":
    "エージェントに渡すスキルです。新しいバージョンは、登録した人とは別のオーナーかアドミンが内容を確認して承認した後にのみエージェントに指定できます。管理者が 1 人だけのワークスペースでは、その人が承認します。自動連携をオンにした GitHub スキルは、固定ルール検査を通過したバージョンが人の承認なしで承認されます。",
  "skills.readOnly":
    "閲覧のみできます。登録と承認はオーナーとアドミンが行います。",
  "skills.empty": "登録したスキルはありません。",
  "skills.upload": "アップロード",
  "skills.addGitHub": "GitHub から追加",
  "skills.source.upload": "Web でアップロード",
  "skills.source.github": "GitHub から取得",
  "skills.column.name": "名前",
  "skills.column.latest": "最新バージョン",
  "skills.column.pending": "承認待ち",
  "skills.column.workspace": "ワークスペースの指定",
  "skills.versionLabel": "v{version} · {digest}",
  "skills.legacyVersion": "以前のバンドル · {digest}",
  "skills.pendingCount": "{count} 件",
  "skills.noPending": "なし",
  "skills.notAttached": "指定なし",
  "skills.mode.required": "必須",
  "skills.mode.optional": "任意",
  "skills.mode.forbidden": "禁止",
  "skills.pendingMarker": "承認待ち {count} 件",
  "skills.updateMarker": "スキル更新のお知らせ {count} 件",
  "skills.notFound": "この名前のスキルはありません。",
  "skills.tabs.label": "スキルの画面",
  "skills.tabs.library": "ライブラリ",
  "skills.tabs.repositories": "リポジトリ",
  "skills.repos.description":
    "GitHub のリポジトリ（非公開リポジトリは Werft GitHub App をインストールしてから）を追加すると、その中のスキルがすべて一覧に出て、すべてオフになっています。オンにしたスキルは、自動検査を通ったバージョンを管理者が承認するとエージェントの設定画面に表示され、使うかどうかはエージェントごとに選びます。新しいバージョンも承認して初めて現在のバージョンになります。",
  "skills.repos.add": "リポジトリを追加",
  "skills.repos.empty": "追加したリポジトリはありません。",
  "skills.repos.table": "スキルリポジトリ",
  "skills.repos.column.repository": "リポジトリ",
  "skills.repos.column.skills": "スキル",
  "skills.repos.column.lastSync": "最後の確認",
  "skills.repos.column.state": "状態",
  "skills.repos.state.active": "追従中",
  "skills.repos.state.removed": "登録解除済み",
  "skills.repos.refValue": "ref {ref}",
  "skills.repos.sourceValue": "スキル名 {source}:<スキル>",
  "skills.repos.neverSynced": "未確認",
  "skills.repos.syncValue": "{trigger} · {result}",
  "skills.repos.sync.listed": "一覧を読み込み",
  "skills.repos.sync.github_unavailable": "GitHub を読めず",
  "skills.repos.sync.source_missing": "リポジトリか ref がない、または非公開",
  "skills.repos.sync.rejected": "一覧を拒否",
  "skills.repos.sync.owner_changed": "所有者が変わった",
  "skills.repos.sync.access_lost": "App のインストールで読めず",
  "skills.repos.sync.access_changed": "App のインストールがリポジトリを含む",
  "skills.repos.sync.unknown": "不明な状態",
  "skills.repos.trigger.register": "追加",
  "skills.repos.trigger.manual": "今すぐ確認",
  "skills.repos.trigger.ref": "ref の変更",
  "skills.repos.trigger.daily": "日次確認",
  "skills.repos.trigger.enable": "スキルをオン",
  "skills.repos.addDialog.title": "スキルリポジトリを追加",
  "skills.repos.addDialog.description":
    "追加がそのまま承認です。リポジトリのスキルがすべて一覧に出て、すべてオフの状態で始まります。github.com の公開リポジトリを追加できます。非公開リポジトリは、Werft GitHub App をそのリポジトリにインストールしてから追加できます。",
  "skills.repos.addDialog.repository": "GitHub リポジトリ",
  "skills.repos.addDialog.repositoryHint":
    "owner/name または https://github.com/owner/name のアドレスを入力します。例: anthropics/skills",
  "skills.repos.addDialog.ref": "ref",
  "skills.repos.addDialog.refHint":
    "ブランチ、タグ、または 40 文字のコミットです。空欄にすると、リポジトリのデフォルトブランチに追従します。",
  "skills.repos.addDialog.submit": "追加",
  "skills.repos.addDialog.pending": "追加中…",
  "skills.repos.addDialog.badAddress":
    "リポジトリは owner/name または https://github.com/owner/name の形式で入力します。",
  "skills.repos.refused.no_installation":
    "このワークスペースの GitHub App がどこにもインストールされていないため、GitHub を読めません。ワークスペース設定 > 連携 > GitHub で作成者ロールの App をアカウントまたは組織のいずれかにインストールしてから、もう一度追加します。追加するリポジトリにインストールする必要はありません。",
  "skills.repos.refused.repository_not_reachable":
    "このアドレスのリポジトリを読めませんでした。非公開リポジトリなら、Werft GitHub App がそのリポジトリにインストールされている必要があります。GitHub で App のインストールにこのリポジトリを加えてから、もう一度追加します。公開リポジトリなら owner と名前を確認します。",
  "skills.repos.refused.repository_not_found":
    "GitHub にそのアドレスの公開リポジトリが見つかりませんでした。owner と名前を確認します。",
  "skills.repos.refused.access_changed":
    "このワークスペースの App のインストールがリポジトリを含むようになりました。先に「App のインストールで読む」を押します。",
  "skills.repos.refused.owner_changed":
    "リポジトリの所有者が追加したときと異なります。リポジトリを削除してから、もう一度追加します。",
  "skills.repos.install.app": "インストールする App: {name}",
  "skills.repos.install.open": "GitHub で App のインストールを開く",
  "skills.repos.install.settings": "連携 > GitHub を開く",
  "skills.repos.refused.repository_not_public":
    "App がインストールされていないリポジトリは、公開リポジトリだけを追従できます。非公開リポジトリは、Werft GitHub App をそのリポジトリにインストールしてから追加します。",
  "skills.repos.refused.listing_refused":
    "リポジトリのスキル一覧を読めません。",
  "skills.repos.refused.repository_already_registered":
    "このワークスペースがすでに追従しているリポジトリです。ref を変えるには、そのリポジトリの画面で変更します。",
  "skills.repos.refused.source_name_taken":
    "ワークスペースの別のリポジトリが、このリポジトリの名前と '<owner>-<名前>' の両方をスキル名の前にすでに使っているため、追従できません。",
  "skills.repos.refused.source_name_holders":
    "その名前を持つリポジトリ: {holders}。",
  "skills.repos.refused.skill_listing_refused":
    "一覧の検査がこのディレクトリを拒否したため、オンにできません。理由は表に表示されます。",
  "skills.repos.refused.skill_missing":
    "元のリポジトリからこのディレクトリがなくなったため、オンにできません。",
  "skills.repos.refused.repository_removed":
    "登録を解除したリポジトリです。同じ GitHub リポジトリをもう一度追加すると元に戻ります。",
  "skills.repos.refused.skill_name_conflict":
    "ワークスペースの別のスキルがすでにこの名前を使っているため、オンにできません。名前は先に持っていたスキルのものです。",
  "skills.repos.refused.repository_changed":
    "その間にリポジトリが変わりました（登録解除、再追加、ref の変更）。画面を読み直してから、もう一度試します。",
  "skills.repos.breadcrumb": "リポジトリ",
  "skills.repos.notFound": "このリポジトリはありません。",
  "skills.repos.removedNotice":
    "登録を解除したリポジトリです。スキルはすべて回収され、新しいセッションには渡されません。すでに始まったセッションは、固定したバージョンを最後まで使います。リポジトリ一覧で同じ GitHub リポジトリをもう一度追加すると元に戻り、スイッチはすべてオフの状態で始まります。",
  "skills.repos.info.title": "リポジトリ情報",
  "skills.repos.info.ref": "追従する ref",
  "skills.repos.info.changeRef": "ref を変更",
  "skills.repos.info.commit": "最後に読んだコミット",
  "skills.repos.info.noCommit": "まだありません",
  "skills.repos.info.access": "読み取り方法",
  "skills.repos.access.public": "公開リポジトリ",
  "skills.repos.access.installation": "App のインストール",
  "skills.repos.access.read": "App のインストールで読む",
  "skills.repos.access.pending": "App のインストールに切り替え中…",
  "skills.repos.access.changed":
    "App のインストールで読むようになりました。新たに読んだ内容は承認を待ちます。",
  "skills.repos.info.license": "リポジトリのライセンス",
  "skills.repos.info.noLicense": "GitHub が示すライセンスはありません。",
  "skills.repos.info.discovery": "検出方法",
  "skills.repos.discovery.marketplace": "marketplace.json",
  "skills.repos.discovery.folders": "SKILL.md フォルダー",
  "skills.repos.discovery.unknown": "不明",
  "skills.repos.plugins.unlisted": "marketplace.json にない",
  "skills.repos.plugins.external":
    "リポジトリ外のソースのプラグインは受け付けません: {names}",
  "skills.repos.info.lastSync": "最後の確認",
  "skills.repos.info.checkNow": "今すぐ確認",
  "skills.repos.info.checking": "確認中…",
  "skills.repos.check.checked": "確認が終わりました。結果: {result}",
  "skills.repos.check.observed": "新しい確認が記録されました。結果: {result}",
  "skills.repos.check.queued":
    "すでに実行中の確認があるため、それが終わったらもう一度読みます。",
  "skills.repos.check.lease_lost":
    "別の確認がこのリポジトリを引き継ぎました。その確認が結果を記録すると「最後の確認」に表示されます。",
  "skills.repos.syncAlert.github_unavailable":
    "最後の確認で GitHub を読めませんでした。スキルはそのままです。「今すぐ確認」を押すか、次の確認でもう一度読みます。",
  "skills.repos.syncAlert.source_missing":
    "リポジトリか ref がなくなったか、公開ではなくなりました。有効なバージョンは引き続き使われ、新しいバージョンは受け取りません。",
  "skills.repos.syncAlert.owner_changed":
    "リポジトリの所有者が追加時と異なるため、更新を止めました。有効なバージョンは引き続き使われます。再び受け取るには、リポジトリの登録を解除してから追加し直します。",
  "skills.repos.syncAlert.rejected":
    "リポジトリのスキル一覧を読めないため、最後の確認では一覧を読みませんでした。",
  "skills.repos.syncAlert.access_lost":
    "リポジトリが App のインストールから外れたか、インストールが削除または停止されたか、内容の読み取り権限がありません。何も読みませんでした。承認済みのバージョンは引き続き使い、承認待ちのバージョンは承認できません。",
  "skills.repos.syncAlert.access_changed":
    "このワークスペースの App のインストールがリポジトリを含むようになったため、公開リポジトリとしては読みませんでした。有効なバージョンは引き続き使います。「App のインストールで読む」を押すとそのインストールで読み、新しい内容は承認を待ちます。",
  "skills.repos.syncAlert.unknown":
    "この画面は最後の確認の結果を知りません。Web と API を同じリリースに上げます。",
  "skills.repos.refDialog.title": "ref を変更",
  "skills.repos.refDialog.description":
    "変更すると、新しい ref で一覧を読み直し、オンのスキルは新しい ref の内容でもう一度自動検査を受けます。",
  "skills.repos.refDialog.submit": "変更",
  "skills.repos.refDialog.pending": "変更中…",
  "skills.repos.refChanged": "追従する ref を変更しました: {ref}",
  "skills.repos.refUnchanged": "すでにその ref に追従しています。",
  "skills.repos.skills.title": "スキル",
  "skills.repos.skills.description":
    "スイッチをオンにすると、そのスキルの全ファイルを取得して自動検査を行い、通ったバージョンだけを保存してエージェントの設定画面に表示します。検査で止められた内容は保存されず、人が操作して通す方法はありません。元のリポジトリが修正されると、次の確認でもう一度検査します。",
  "skills.repos.skills.empty":
    "このリポジトリに SKILL.md を含むディレクトリは見つかりませんでした。",
  "skills.repos.skills.column.skill": "スキル",
  "skills.repos.skills.column.content": "内容",
  "skills.repos.skills.column.status": "状態",
  "skills.repos.skills.column.use": "オン",
  "skills.repos.skills.unnamed": "名前を読めません",
  "skills.repos.skills.root": "リポジトリのルート",
  "skills.repos.skills.unreadName": "{path} ディレクトリ（登録名は未確認）",
  "skills.repos.skills.listedAs": "SKILL.md の名前: {name}",
  "skills.repos.skills.files": "ファイル {count} 件 · {size}",
  "skills.repos.skills.scripts": "スクリプトあり",
  "skills.repos.skills.license": "ライセンス: {license}",
  "skills.repos.skills.noLicense": "ライセンスの記載なし",
  "skills.repos.skills.warnings": "警告 {count} 件: {rules}",
  "skills.repos.status.off": "オフ",
  "skills.repos.status.unavailable": "オンにできません",
  "skills.repos.status.conflict": "名前が重複",
  "skills.repos.status.checking": "検査中",
  "skills.repos.status.on": "有効",
  "skills.repos.status.failed": "失敗",
  "skills.repos.status.awaiting_approval": "承認待ち",
  "skills.repos.status.withdrawn": "回収済み",
  "skills.repos.switch.onKept":
    "{name} スキルをオンにしました。現在のバージョンがエージェントの設定画面に表示されます。新しい内容を検査すると、その結果が表のこの行に表示されます。",
  "skills.repos.switch.onHeld":
    "{name} スキルをオンにしました。現在のバージョンを引き続き使います。最後の検査は通らず、理由は表に表示されます。",
  "skills.repos.switch.onTurnedOff":
    "{name} スキルのスイッチが再びオフになりました。検査がオフにした場合は、理由が表に表示されます。",
  "skills.repos.refused.unanswered":
    "リクエストが最後まで処理されたか分かりません。適用された可能性があるため、画面に表示された状態を確認し、必要ならもう一度試します。",
  "skills.repos.wait.expired":
    "画面は読み直しを止めました。確認や検査がまだ終わっていない可能性があります。表示されているのは最後に読んだ状態で、画面を開き直すと新しく読みます。",
  "skills.repos.reason.noVersion":
    "現在のバージョンがありません。以前に通ったバージョンがあったなら、管理者が却下またはアーカイブしたものです。元の内容が変わり、次の確認が通ると新しいバージョンができます。",
  "skills.repos.issue.name_changed":
    "SKILL.md の名前がオンにしたときの名前と違うため、スイッチをオフにしました。もう一度オンにすると、現在表示されている名前でオンになります。",
  "skills.repos.issue.tree_truncated":
    "GitHub がリポジトリのファイル一覧をすべては返しませんでした。",
  "skills.repos.issue.too_many_skills": "スキルディレクトリが多すぎます。",
  "skills.repos.issue.path_too_long": "スキルディレクトリのパスが長すぎます。",
  "skills.repos.issue.listing_too_large":
    "SKILL.md ファイルの合計が大きすぎます。",
  "skills.repos.refDialog.refHint":
    "ブランチ、タグ、または 40 文字のコミットです。",
  "skills.repos.tag.updateHeld": "更新を保留",
  "skills.repos.tag.gone": "元から消失",
  "skills.repos.reason.updateHeld":
    "最後の検査が通らなかったため、現在のバージョンを引き続き使います。",
  "skills.repos.reason.gone":
    "元のリポジトリからこのディレクトリがなくなりました。新しいバージョンは届きません。",
  "skills.repos.reason.conflict.upload":
    "アップロードしたスキルがこの名前を使っています。名前は先に持っていたスキルのものです。",
  "skills.repos.reason.conflict.github":
    "GitHub から取り込んだ別のスキルがこの名前を使っています。名前は先に持っていたスキルのものです。",
  "skills.repos.reason.conflict.unknown":
    "ワークスペースの別のスキルがこの名前を使っています。",
  "skills.repos.reason.nameShared":
    "一覧にある別のディレクトリにも同じ名前があります。先に有効になった側が名前を持ちます。",
  "skills.repos.reason.checking":
    "オンにしてから、まだ検査の記録がありません。",
  "skills.repos.result.blocked":
    "自動検査が内容を止めました。この内容は保存していません。",
  "skills.repos.result.rejected": "検査がスキルの構造を拒否しました。",
  "skills.repos.result.source_missing":
    "確認したコミットでこのディレクトリを読めませんでした。ディレクトリがなくなったか、リポジトリを読めなくなりました。",
  "skills.repos.result.github_unavailable":
    "GitHub を読めませんでした。次の確認でもう一度検査します。",
  "skills.repos.result.gate_unavailable":
    "自動検査が結果を返せませんでした（混雑、時間切れ、失敗）。通過とは扱わず、次の確認でもう一度検査します。",
  "skills.repos.result.withheld":
    "管理者が却下またはアーカイブしたバージョンと同じ内容のため、取り込みません。",
  "skills.repos.result.baseline_changed":
    "検査の間に、このスキルの別のバージョンが承認または却下されました。次の確認でもう一度判定します。",
  "skills.repos.result.name_conflict":
    "ワークスペースの別のスキルが先にこの名前を取ったため、スイッチをオフにしました。",
  "skills.repos.result.name_conflict_update":
    "今回の更新はワークスペースの別のスキルと重なるため使いませんでした。スイッチはオンのままです。",
  "skills.repos.rule.file_type":
    "受け付けないファイル種別（実行ファイル、圧縮ファイル、不明なバイナリ）",
  "skills.repos.rule.hidden_override":
    "画面に見えない Unicode 文字（tag 文字、方向の上書き）",
  "skills.repos.rule.secret": "シークレットに見える文字列",
  "skills.repos.rule.hidden_unicode": "見えない Unicode 文字",
  "skills.repos.rule.instruction_like": "指示のように読める文",
  "skills.repos.rule.host_not_allowlisted": "許可リストにない host",
  "skills.repos.rule.network_call":
    "パッケージのインストールまたはネットワーク呼び出し",
  "skills.repos.rule.license_missing": "ライセンスなし",
  "skills.repos.rule.license_unclassified": "分類できないライセンス",
  "skills.repos.rule.license_notice_missing":
    "リポジトリのライセンス告知ファイルがスキル内にない",
  "skills.repos.finding": "{rule}: {paths}",
  "skills.repos.findingMore": "{rule}: {paths} ほか {count} 件",
  "skills.repos.issue.bad_frontmatter":
    "SKILL.md の frontmatter が規則に合っていません。",
  "skills.repos.issue.disallowed_frontmatter_key":
    "SKILL.md の frontmatter に受け付けないキーがあります。",
  "skills.repos.issue.dynamic_context":
    "コマンドを実行して内容を埋める dynamic context は受け付けません。",
  "skills.repos.issue.denied_path":
    "コードを実行したり権限を広げたりできるパスは受け付けません。",
  "skills.repos.issue.path_not_allowed": "スキルに置けないパスです。",
  "skills.repos.issue.unsafe_path": "安全でないパスです。",
  "skills.repos.issue.unsupported_entry_kind":
    "symlink と submodule は受け付けません。",
  "skills.repos.issue.missing_skill_file":
    "SKILL.md がないか、読めませんでした。",
  "skills.repos.issue.marketplace_too_large":
    "marketplace.json が大きすぎます（64 KiB 超）。",
  "skills.repos.issue.marketplace_invalid":
    "marketplace.json の形式が正しくありません。",
  "skills.repos.issue.external_source":
    "リポジトリ外のソースは受け付けません。",
  "skills.repos.issue.path_outside_repository":
    "marketplace.json がリポジトリ外のパスを指しています。",
  "skills.repos.issue.too_many_files": "ファイルが多すぎます。",
  "skills.repos.issue.file_too_large": "ファイルが大きすぎます。",
  "skills.repos.issue.bundle_too_large": "スキル全体が大きすぎます。",
  "skills.repos.issueDetail": "{path}: {message}",
  "skills.repos.switch.on":
    "{name} スキルをオンにしました。自動検査を通り、エージェントの設定画面に表示されます。",
  "skills.repos.switch.onAwaiting":
    "{name} スキルをオンにしました。自動検査を通ったバージョンが承認待ちになりました。下の承認待ちで承認すると、エージェントの設定画面に表示されます。",
  "skills.repos.switch.onAwaitingRefused":
    "{name} スキルをオンにしました。承認待ちのバージョンは今は承認できません。理由は下の承認待ちに表示されます。",
  "skills.repos.switch.onWithPending":
    "{name} スキルをオンにしました。現在のバージョンがエージェントの設定画面に表示され、新しいバージョンは下の承認待ちで承認を待っています。",
  "skills.repos.switch.onFailed":
    "{name} スキルをオンにしましたが、使えるバージョンがありません。理由は表に表示されます。スイッチはオンのままです。",
  "skills.repos.switch.onChecking":
    "{name} スキルをオンにしました。検査が終わると状態が変わります。",
  "skills.repos.switch.onUnchecked":
    "{name} スキルをオンにしました。オンにしたときの確認は、このスキルまで検査できませんでした。「今すぐ確認」を押すと、リポジトリの確認をもう一度試します。",
  "skills.repos.switch.onConflict":
    "{name} スキルは、ワークスペースの別のスキルが先に名前を取ったため、オンにできませんでした。",
  "skills.repos.switch.off":
    "{name} スキルをオフにしました。新しいセッションはこのスキルなしで始まります。",
  "skills.repos.switch.offTurnedOn":
    "{name} スキルをオフにしましたが、その間に再びオンになりました。いまスイッチはオンです。",
  "skills.repos.switch.changed":
    "その間に {name} スキルが変わったため、スイッチは変えていません。今の行を確かめてから、もう一度選びます。",
  "skills.repos.switch.detached":
    "元のリポジトリから消えたパスのスキルをこのパスに移し、このスキルを使っていたエージェント {count} 個から割り当てを外しました。引き続き使わせるには、各エージェントのアクセスタブで割り当て直します。",
  "skills.repos.offDialog.title": "スキルをオフにする",
  "skills.repos.offDialog.consequence":
    "オフにすると、このスキルはエージェントの設定画面から隠れ、新しいセッションはこのスキルなしで始まります。エージェントが必須に指定していても、セッションは拒否されず、スキルだけが外れます。すでに始まったセッションは、開始時に固定したバージョンを最後まで使います。バージョンとエージェントの指定は消えず、もう一度オンにすると元の状態から続きます。",
  "skills.repos.offDialog.confirm": "オフにする",
  "skills.repos.remove.row": "リポジトリの登録を解除",
  "skills.repos.remove.rowDescription":
    "このリポジトリのスキルをすべて回収します。同じ GitHub リポジトリをもう一度追加すると元に戻せます。",
  "skills.repos.remove.action": "解除",
  "skills.repos.remove.consequence":
    "登録を解除すると、このリポジトリのスキルがすべて回収されます。現在オンのスキルは {count} 件です。新しいセッションはこのリポジトリのスキルを受け取らず、エージェントが必須に指定していてもスキルなしで始まります。すでに始まったセッションは固定したバージョンを最後まで使い、Slack スレッドが続くセッションは長く続くことがあります。バージョンとエージェントの指定は消えません。同じリポジトリをもう一度追加すると元に戻り、スイッチはすべてオフの状態で始まります。",
  "skills.repos.removed":
    "{repository} リポジトリの登録を解除しました。スキルはすべて回収されました。",
  "skills.repos.info.usage": "利用状況",
  "skills.repos.usageValue":
    "指定しているエージェント {agents} 件 · 終わっていないセッション {sessions} 件",
  "skills.repos.usage.remove":
    "いまこのリポジトリのスキルを指定しているエージェントは {agents} 件、そのスキルを固定した終わっていないセッションは {sessions} 件です。",
  "skills.repos.usage.off":
    "いまこのスキルを指定しているエージェントは {agents} 件、このスキルを固定した終わっていないセッションは {sessions} 件です。",
  "skills.repos.usage.loading":
    "指定しているエージェントとセッションの数を読み込んでいます。",
  "skills.repos.usage.failed":
    "指定しているエージェントとセッションの数を読み込めませんでした。",
  "skills.repos.onDialog.title": "スキルをオンにする",
  "skills.repos.onDialog.consequence":
    "オンにすると、このスキルを指定しているエージェント {count} 件に再び適用されます。そのエージェントの新しいセッションは管理者が承認した現在のバージョンを受け取り、すでに始まったセッションはそのままです。",
  "skills.repos.onDialog.unknown":
    "オンにすると、このスキルを指定しているエージェントがあれば、そのエージェントに再び適用されます。そのエージェントの新しいセッションは管理者が承認した現在のバージョンを受け取り、すでに始まったセッションはそのままです。",
  "skills.repos.onDialog.confirm": "オンにする",
  "skills.repos.approvals.title": "承認待ち",
  "skills.repos.approvals.description":
    "自動検査を通過した新しいバージョンは、管理者が承認して初めて現在のバージョンになります。承認するまで、エージェントは今のバージョンをそのまま使います。却下するには、バージョン履歴からそのバージョンを開きます。",
  "skills.repos.approval.title": "{name} v{version} 承認待ち",
  "skills.repos.approval.first":
    "最初のバージョンです。承認すると、このスキルの現在のバージョンになります。",
  "skills.repos.approval.since": "承認済みの v{version} からの変更です。",
  "skills.repos.approval.noFindings":
    "自動検査が知らせる変化は見つかりませんでした。",
  "skills.repos.approval.compare": "GitHub で変更を見る",
  "skills.repos.approval.review": "確認して承認",
  "skills.repos.approval.reviewFor": "{name} v{version} を確認して承認",
  "skills.repos.approval.dialogTitle": "{name} v{version} を承認しますか？",
  "skills.repos.approval.dialogConsequence":
    "承認すると、このバージョンが現在のバージョンになり、このスキルを使うエージェントの新しいセッションがこのバージョンを受け取ります。すでに始まったセッションはそのままです。",
  "skills.repos.approval.confirm": "承認",
  "skills.repos.approval.approving": "承認中…",
  "skills.repos.approval.approved": "{name} v{version} を承認しました。",
  "skills.repos.approval.refusal.baseline_changed":
    "自動検査の基準だった承認済みのバージョンがその間に変わりました。今すぐ確認を押して新しい基準で検査し直してから承認します。",
  "skills.repos.approval.refusal.repository_changed":
    "検査の後にリポジトリの ref または接続が変わりました。今すぐ確認を押して検査し直してから承認します。",
  "skills.repos.approval.refusal.repository_unreadable":
    "今はこのリポジトリを読めないため、承認しません。リポジトリが公開されているか、App の接続を確かめてから今すぐ確認を押します。",
  "skills.repos.approval.refusal.not_latest":
    "このバージョンより新しいバージョンが待っています。画面を読み直してから、いちばん新しいバージョンを承認します。",
  "skills.repos.rule.license_changed": "ライセンスの変更",
  "skills.repos.rule.binary_added": "バイナリファイルの追加",
  "skills.repoSkill.title": "スキルリポジトリ",
  "skills.repoSkill.description":
    "このスキルは登録した GitHub スキルリポジトリの 1 つのディレクトリです。リポジトリの確認で自動検査を通過した新しいバージョンは、管理者が承認すると現在のバージョンになります。オン・オフと今すぐ確認、承認はリポジトリの画面で行い、現在のバージョンを却下するにはバージョン履歴からそのバージョンを開きます。",
  "skills.repoSkill.repository": "リポジトリ",
  "skills.repoSkill.path": "ディレクトリ",
  "skills.repoSkill.open": "リポジトリの画面を開く",
  "skills.workspace.repositorySkill":
    "リポジトリのスキルはワークスペースの範囲には指定しません。エージェントの設定画面でエージェントごとに指定します。",
  "skills.reviewPage.repositorySkill":
    "リポジトリのスキルのバージョンです。自動検査が知らせた変化を見て承認するのは、リポジトリの画面の承認待ちです。",
  "skills.review.pending": "承認待ち",
  "skills.review.approved": "承認済み",
  "skills.review.rejected": "却下",
  "skills.review.superseded": "置き換え済み",
  "skills.archived": "アーカイブ済み",
  "skills.versions.title": "バージョン履歴",
  "skills.versions.description":
    "登録順の番号と内容 digest の先頭 12 文字でバージョンを区別します。",
  "skills.versions.column.version": "バージョン",
  "skills.versions.column.source": "出所",
  "skills.versions.column.review": "承認",
  "skills.versions.column.registered": "登録",
  "skills.versions.column.actions": "操作",
  "skills.versions.review": "確認",
  "skills.versions.reviewFor": "{version} を確認",
  "skills.versions.files": "ファイルを表示",
  "skills.versions.filesFor": "{version} のファイルを表示",
  "skills.versions.upload": "アップロード",
  "skills.versions.commit": "コミット {commit}",
  "skills.sync.title": "GitHub 同期",
  "skills.sync.description":
    "push が来たときや 1 日 1 回の確認で ref を読み直し、内容が変わっていれば新しいバージョンを作ります。新しいバージョンは承認待ちになり、自動連携がオンなら固定ルール検査を通過したものはすぐに承認されます。",
  "skills.sync.source": "取得元",
  "skills.sync.sourceValue": "{repository} · {path} · {ref}",
  "skills.sync.root": "リポジトリのルート",
  "skills.sync.state": "同期",
  "skills.sync.on": "オン",
  "skills.sync.paused": "一時停止",
  "skills.sync.pausedHint":
    "一時停止中は push と 1 日 1 回の確認がこのスキルを飛ばします。今すぐ確認は使えます。",
  "skills.sync.pause": "一時停止",
  "skills.sync.resume": "再開",
  "skills.sync.pausing": "一時停止しています…",
  "skills.sync.resuming": "再開しています…",
  "skills.sync.paused.done": "同期を一時停止しました。",
  "skills.sync.resumed.done": "同期を再開し、1 回確認しました。",
  "skills.sync.lastCheck": "最後の確認",
  "skills.sync.never": "まだ確認していません。",
  "skills.sync.lastCheckValue": "{trigger} · {result}",
  "skills.sync.checkNow": "今すぐ確認",
  "skills.sync.checking": "確認しています…",
  "skills.sync.checked": "確認しました: {result}",
  "skills.sync.queued":
    "別の確認が実行中のため、それが終わった後にもう一度確認します。",
  "skills.sync.trigger.register": "登録",
  "skills.sync.trigger.webhook": "push",
  "skills.sync.trigger.daily": "1 日 1 回の確認",
  "skills.sync.trigger.manual": "今すぐ確認",
  "skills.sync.trigger.resume": "再開",
  "skills.sync.trigger.auto_approve": "自動連携をオン",
  "skills.sync.result.created": "新しいバージョンを作成",
  "skills.sync.result.unchanged": "変更なし",
  "skills.sync.result.source_missing": "ref かパスがない",
  "skills.sync.result.rejected": "検査で却下",
  "skills.sync.result.github_unavailable": "GitHub に届かない",
  "skills.sync.result.paused": "一時停止中のため書き込みなし",
  "skills.sync.webhook.no_public_url":
    "このインストールには GitHub から届く公開アドレスがないため、push webhook を受け取れません。新しいバージョンは 1 日 1 回の確認と今すぐ確認でのみ見つけます。",
  "skills.sync.webhook.no_secret":
    "GitHub App の webhook secret が保存されていないため、push webhook を受け取れません。新しいバージョンは 1 日 1 回の確認と今すぐ確認でのみ見つけます。",
  "skills.sync.webhook.not_installed":
    "App がインストールされていない公開リポジトリのため、push webhook を受け取れません。新しいバージョンは 1 日 1 回の確認と今すぐ確認でのみ見つけます。",
  "skills.workspace.title": "ワークスペースの指定",
  "skills.workspace.scope": "すべてのエージェント",
  "skills.workspace.description":
    "ワークスペースに指定すると、すべてのエージェントの新しいセッションに適用されます。必須と禁止はエージェント側で変えられません。",
  "skills.workspace.value": "{mode} · {version}",
  "skills.workspace.follows": "現在のバージョンに追従",
  "skills.workspace.none": "ワークスペースの範囲には指定していません。",
  "skills.reviewPage.title": "{name} {version}",
  "skills.reviewPage.against": "前の承認済みバージョン {version} と比べます。",
  "skills.reviewPage.first":
    "前の承認済みバージョンがないため、すべてのファイルが追加として表示されます。",
  "skills.reviewPage.trigger": "{trigger} で入ったコミット {commit}",
  "skills.reviewPage.files": "ファイル {count} 件",
  "skills.reviewPage.filesDescription":
    "保存されるツリーのすべてのファイルです。scripts/ 以下のファイルと実行ビットのあるファイルを先に表示します。",
  "skills.reviewPage.change.added": "追加",
  "skills.reviewPage.change.changed": "変更",
  "skills.reviewPage.change.unchanged": "同じ",
  "skills.reviewPage.executable": "実行ファイル",
  "skills.reviewPage.binary": "バイナリ · {size} · sha256 {sha}",
  "skills.reviewPage.diff": "変更された行",
  "skills.reviewPage.diffOf": "{path} の変更された行",
  "skills.reviewPage.contentOf": "{path} の全体の内容",
  "skills.reviewPage.noDiff":
    "変更行を表示できません。実行ビットだけが変わったか、変更が大きすぎます。下の全体の内容を確認してください。",
  "skills.reviewPage.content": "全体の内容",
  "skills.reviewPage.removed": "このバージョンで削除されたファイル",
  "skills.checks.title": "固定ルール検査",
  "skills.checks.description":
    "前の承認済みバージョンとの差分を、コードが決まったルールで調べます。ルールは回避できるため、何も検出されなくても変更行を読んでください。",
  "skills.checks.none": "検出されたルールはありません。",
  "skills.checks.failed":
    "{count}件のルールで検出されました。ルールで検出されたバージョンは、自動連携がオンでも自動では承認されず、人が承認する必要があります。",
  "skills.checks.paths": "ファイル",
  "skills.checks.samples": "検出した値",
  "skills.checks.lines": "変更行 {count}行",
  "skills.checks.tooLarge": "大きすぎて比較できません",
  "skills.checks.unreadable": "大きすぎるか描画できず読めません",
  "skills.checks.rule.scripts_added": "スクリプトの追加",
  "skills.checks.rule.large_change": "大きな変更",
  "skills.checks.rule.new_url": "新しい URL",
  "skills.checks.rule.hidden_unicode": "見えない Unicode",
  "skills.checks.rule.instruction_like": "指示のような文",
  "skills.checks.rule.description_changed": "description の変更",
  "skills.checks.why.scripts_added":
    "前の承認済みバージョンでは実行されなかったファイルが実行される可能性があります。scripts/ の下のファイル、実行ビットのあるファイル、文書ではないファイルです。",
  "skills.checks.why.large_change":
    "変更行が300行を超えたか、大きすぎて比較できませんでした。",
  "skills.checks.why.new_url":
    "前の承認済みバージョンのどこにもないホストを指す行が追加されました。",
  "skills.checks.why.hidden_unicode":
    "画面に見えない文字（制御文字、ゼロ幅、方向マーク・方向制御、タグ文字）が追加されました。",
  "skills.checks.why.instruction_like":
    "指示を無視せよ、秘密の値を送れ、ユーザーに隠せ、のような文が追加されました。",
  "skills.checks.why.description_changed":
    "スキルがいつ呼ばれるかを決める description が変わりました。",
  "skills.autoSync.title": "自動連携",
  "skills.autoSync.on": "オン",
  "skills.autoSync.off": "オフ",
  "skills.autoSync.hintOff":
    "オフの間、新しいバージョンは承認待ちになります。オンにすると、固定ルール検査を通過したバージョンは人の承認なしで承認され、現在のバージョンになります。このブランチに push できる人は誰でも、その方法でスキルを変更できます。アップグレード前にオンにした自動承認はオフになりました。使う場合はもう一度オンにします。",
  "skills.autoSync.hintOn":
    "固定ルール検査を通過したバージョンは人の承認なしで承認され、現在のバージョンになります。ルールで検出されたバージョンだけが承認待ちに残ります。このブランチに push できる人は誰でも、その方法でスキルを変更できます。",
  "skills.autoSync.hintPaused":
    "オンですが、同期が停止しているため何も承認しません。同期を再開すると 1 回確認します。",
  "skills.autoSync.turnOn": "オンにする",
  "skills.autoSync.turnOff": "オフにする",
  "skills.autoSync.turningOn": "オンにしています…",
  "skills.autoSync.turningOff": "オフにしています…",
  "skills.autoSync.turnedOn": "自動連携をオンにしました。",
  "skills.autoSync.turnedOff": "自動連携をオフにしました。",
  "skills.sync.autoApproval": "自動承認",
  "skills.sync.autoApproval.approved": "自動承認済み",
  "skills.sync.autoApproval.pending": "承認待ち",
  "skills.sync.autoApproval.review": "レビュー画面で見る",
  "skills.sync.autoApproval.reason.checks_failed":
    "固定ルール検査で検出されたため自動承認しませんでした: {rules}",
  "skills.sync.autoApproval.reason.baseline_changed":
    "検査中に別のバージョンが承認されたため自動承認しませんでした。次の確認でもう一度検査します。",
  "skills.reviewPage.approve": "承認",
  "skills.reviewPage.reject": "却下",
  "skills.reviewPage.approving": "承認しています…",
  "skills.reviewPage.rejecting": "却下しています…",
  "skills.reviewPage.approved": "{version} を承認しました。",
  "skills.reviewPage.rejected": "{version} を却下しました。",
  "skills.reviewPage.rejectTitle": "{version} を却下しますか?",
  "skills.reviewPage.rejectDescription":
    "却下したバージョンはエージェントに指定できません。すでに指定されている場合、必須の指定はセッションの開始を止め、任意の指定は外れます。",
  "skills.refused.self_review":
    "自分で登録したバージョンは別のアドミンが承認または却下します。",
  "skills.refused.version_archived": "アーカイブ済みのバージョンです。",
  "skills.refused.name_taken": "別の出所ですでに登録した名前です。",
  "skills.refused.source_mismatch":
    "このスキルは出所が異なります。出所を変えるには別の名前で登録してください。",
  "skills.refused.skill_invalid": "スキルの内容が検査を通りませんでした。",
  "skills.refused.moreIssues": "ほか {count} 件",
  "skills.refused.ref_not_found":
    "リポジトリにその ref が見つかりませんでした。",
  "skills.refused.connection_required":
    "作成用 App が複数あるため、読み取りに使う App を選んでください。",
  "skills.refused.connection_not_found":
    "選んだ GitHub App はこのワークスペースにありません。連携 > GitHub で確認してください。",
  "skills.refused.repository_not_installed":
    "App がこのリポジトリにインストールされていないため読めませんでした。連携 > GitHub でインストールを確認してください。",
  "skills.refused.path_not_found": "その ref にこのパスはありません。",
  "skills.refused.github_unreachable": "GitHub に届きませんでした。",
  "skills.refused.github_rejected":
    "GitHub が App のリクエストを拒否しました。",
  "skills.refused.not_approved": "承認済みのバージョンのみ指定できます。",
  "skills.refused.version_not_approved":
    "承認済みのバージョンのみ指定できます。",
  "skills.refused.not_branch":
    "自動連携はブランチでのみオンにできます。タグとコミットは自動で承認しません。",
  "skills.refused.outranked":
    "ワークスペースがすでに決めた指定のため変更できません。",
  "skills.uploadDialog.title": "スキルをアップロード",
  "skills.uploadDialog.description":
    "SKILL.md を含むディレクトリを 1 つ選びます。128 KiB まで受け付けます。アップロードしたバージョンは承認待ちになります。",
  "skills.uploadDialog.name": "名前",
  "skills.uploadDialog.nameHint":
    "英小文字・数字・ダッシュ。SKILL.md の frontmatter の name と同じにします。",
  "skills.uploadDialog.files": "スキルのディレクトリ",
  "skills.uploadDialog.filesHint":
    "選んだディレクトリ以下のファイルをすべてアップロードします。ディレクトリ名はパスから除きます。1 行目が #! のファイルは実行ファイルとしてアップロードします。",
  "skills.uploadDialog.noFiles": "ディレクトリを選んでください。",
  "skills.uploadDialog.tooLarge": "128 KiB を超えています。",
  "skills.uploadDialog.tooMany":
    "アップロードできるファイルは {max} 個までです。",
  "skills.uploadDialog.readFailed":
    "選んだファイルを読めませんでした。ディレクトリを選び直してください。",
  "skills.uploadDialog.submit": "アップロード",
  "skills.uploadDialog.pending": "アップロードしています…",
  "skills.uploaded": "{name} v{version} をアップロードしました。承認待ちです。",
  "skills.alreadyRegistered":
    "{name} には同じ内容のバージョンがすでにあります。",
  "skills.githubDialog.title": "GitHub から追加",
  "skills.githubDialog.description":
    "ワークスペースの GitHub App でリポジトリを読みます。追加した後、このスキルの新しいバージョンは同期でのみ入ります。",
  "skills.githubDialog.connection": "読み取りに使う GitHub App",
  "skills.githubDialog.repository": "リポジトリ",
  "skills.githubDialog.repositoryHint": "owner/name",
  "skills.githubDialog.path": "パス",
  "skills.githubDialog.pathHint":
    "SKILL.md を含むディレクトリ。リポジトリのルートなら空にします。",
  "skills.githubDialog.ref": "ref",
  "skills.githubDialog.refHint":
    "ブランチ、タグ、または 40 文字のコミット。コミットは動かないため同期しません。",
  "skills.githubDialog.submit": "追加",
  "skills.githubDialog.pending": "読み込んでいます…",
  "skills.githubAdded": "{name} v{version} を取得しました。承認待ちです。",
  "skills.home.title": "スキルの承認待ち {count} 件",
  "skills.home.note": "内容を確認して承認すると、エージェントに指定できます。",
  "skills.home.cta": "確認",
  "skills.home.ctaName": "スキルの承認待ちを確認",
  "agentSkills.title": "スキル",
  "agentSkills.description":
    "このエージェントのセッションが使うスキルです。ワークスペースが渡したものはここでは変えられず、このエージェントで追加したり絞ったりできます。",
  "agentSkills.empty": "このエージェントに届くスキルはありません。",
  "agentSkills.fromWorkspace": "ワークスペース",
  "agentSkills.fromAgent": "このエージェント",
  "agentSkills.locked": "ワークスペースの指定のため変更できません。",
  "agentSkills.noVersion": "現在のバージョンなし",
  "agentSkills.remove": "外す",
  "agentSkills.removeFor": "{name} を外す",
  "agentSkills.removed": "{name} を外しました。",
  "agentSkills.add": "スキルを指定",
  "agentSkills.skill": "スキル",
  "agentSkills.version": "バージョン",
  "agentSkills.mode": "モード",
  "agentSkills.pick": "選択してください",
  "agentSkills.noApproved": "承認済みのバージョンがあるスキルはありません。",
  "agentSkills.save": "指定",
  "agentSkills.saving": "指定しています…",
  "agentSkills.saved": "{name} を指定しました。",
  "agentSkills.hidden": "管理者が非表示",
  "agentSkills.hiddenNote":
    "このスキルはワークスペースの設定でオフになっています。新しいセッションはこのスキルなしで始まります。",
  "agentSkills.withdrawn": "回収済み",
  "agentSkills.withdrawnNote":
    "このスキルのリポジトリは削除されました。新しいセッションはこのスキルなしで始まります。",
  "agentSkills.unsupported": "非対応",
  "agentSkills.engineUnsupported":
    "このエージェントのエンジンはスキルを受け取りません。スキルは指定できません。",
  "newSession.skillsEngineUnsupported":
    "このエージェントのエンジンはスキルを受け取らないため、任意のスキルはオンにできません。",
  "newSession.skillRequiredUnsupported":
    "このエージェントのエンジンはスキルを受け取りませんが、{name} が必須に指定されています。セッションを始めるには、エージェントかワークスペースのスキル指定から {name} を外してください。",
  "newSession.skills": "任意のスキル",
  "newSession.skillsHint": "オンにしたスキルだけがこのセッションに入ります。",
  "newSession.skillsLimit":
    "1 つのセッションでオンにできるのは {max} 個までです。別のスキルをオンにするには 1 つをオフにしてください。",
  "newSession.skillToggle": "{name} をオン",
  "newSession.skillRefused":
    "{name} スキルの指定が変わったため、この選択では開始できません。一覧を読み直したので、確認してから送り直してください。",
  "newSession.skillsUnsupported":
    "このエージェントの実行環境はスキルに対応していません。スキルをオフにして送ってください。",
  "newSession.skillToolMissing":
    "{name} スキルを使うには、リリースのツールに Skill が必要です。このスキルをオフにするか、エージェントカードのツールに Skill を加えて新しいリリースを作ってください。",
} as const satisfies Record<keyof typeof skillsKo, string>;

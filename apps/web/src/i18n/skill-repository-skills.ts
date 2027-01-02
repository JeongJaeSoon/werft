export const skillRepositorySkillsKo = {
  "skills.repos.skills.title": "스킬",
  "skills.repos.skills.description":
    "스위치를 켜면 그 스킬의 모든 파일을 받아 스킬 및 플러그인 보안 스캔을 돌리고, 통과한 버전만 저장해 에이전트의 스킬 화면에 보입니다. 스캔이 막은 내용은 저장하지 않으며, 사람이 눌러 통과시키는 길은 없습니다. 원본이 고쳐지면 다음 확인이 다시 스캔합니다.",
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
  "skills.repos.status.checking": "스캔 중",
  "skills.repos.status.on": "유효",
  "skills.repos.status.failed": "실패",
  "skills.repos.status.awaiting_approval": "승인 대기",
  "skills.repos.status.withdrawn": "회수됨",
  "skills.repos.switch.onKept":
    "{name} 스킬을 켰습니다. 현재 버전이 에이전트의 스킬 화면에 보입니다. 새 내용을 스캔하면 그 결과가 표의 이 행에 보입니다.",
  "skills.repos.switch.onHeld":
    "{name} 스킬을 켰습니다. 현재 버전을 계속 씁니다. 마지막 스캔은 통과하지 못했고, 이유는 표에 보입니다.",
  "skills.repos.switch.onTurnedOff":
    "{name} 스킬의 스위치가 다시 꺼졌습니다. 확인이 껐으면 그 이유가 표에 보입니다.",
  "skills.repos.wait.expired":
    "화면이 다시 읽기를 멈췄습니다. 확인이나 스캔이 아직 끝나지 않았을 수 있습니다. 지금 보이는 것은 마지막으로 읽은 상태이고, 화면을 다시 열면 새로 읽습니다.",
  "skills.repos.reason.noVersion":
    "현재 버전이 없습니다. 통과한 버전이 있었다면 오너가 거절하거나 사용 종료한 것입니다. 원본이 바뀌어 다음 확인이 통과하면 새 버전이 생깁니다.",
  "skills.repos.reason.currentUnchecked":
    "마지막 보안 스캔은 현재 버전이 아닌 다른 버전의 것이라 결과를 보이지 않습니다. 다음 확인에서 현재 버전을 스캔합니다.",
  "skills.repos.issue.name_changed":
    "SKILL.md의 이름이 켤 때의 이름과 달라 스위치를 껐습니다. 다시 켜면 지금 보이는 이름으로 켜집니다.",
  "skills.repos.issue.tree_truncated":
    "GitHub가 저장소의 파일 목록을 다 주지 않았습니다.",
  "skills.repos.issue.too_many_skills":
    "이전 판 API가 스킬 디렉터리 수 때문에 읽지 못했다고 알렸습니다. 지금 판은 스킬을 세지 않습니다.",
  "skills.repos.issue.path_too_long": "스킬 디렉터리의 경로가 너무 깁니다.",
  "skills.repos.issue.listing_too_large": "SKILL.md 파일의 합이 너무 큽니다.",
  "skills.repos.tag.updateHeld": "업데이트 막힘",
  "skills.repos.tag.gone": "원본에서 사라짐",
  "skills.repos.reason.updateHeld":
    "마지막 스캔이 통과하지 못해 현재 버전을 계속 씁니다.",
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
  "skills.repos.reason.checking": "켠 뒤 아직 스캔한 기록이 없습니다.",
  "skills.repos.result.blocked":
    "보안 스캔 결과: 실패. 스캔이 내용을 막았고, 이 내용은 저장하지 않았습니다.",
  "skills.repos.result.rejected": "검사기가 스킬의 구조를 거절했습니다.",
  "skills.repos.result.source_missing":
    "확인한 커밋에서 이 디렉터리를 읽지 못했습니다. 디렉터리가 사라졌거나 저장소를 더는 읽을 수 없습니다.",
  "skills.repos.result.github_unavailable":
    "GitHub를 읽지 못했습니다. 다음 확인 때 다시 스캔합니다.",
  "skills.repos.result.gate_unavailable":
    "보안 스캔이 답하지 못했습니다(시간 초과, 오류). 통과로 치지 않으며 다음 확인 때 다시 스캔합니다.",
  "skills.repos.result.withheld":
    "오너가 거절했거나 사용 종료한 버전과 같은 내용이라 들이지 않습니다.",
  "skills.repos.result.baseline_changed":
    "스캔하는 동안 이 스킬의 다른 버전이 승인되거나 거절됐습니다. 다음 확인 때 다시 판정합니다.",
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
  "skills.repos.rule.media_run": "이미지나 글꼴 같은 파일을 실행하는 명령",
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
    "{name} 스킬을 켰습니다. 보안 스캔을 통과해 에이전트의 스킬 화면에 보입니다.",
  "skills.repos.switch.onAwaiting":
    "{name} 스킬을 켰습니다. 보안 스캔을 통과한 버전이 승인 대기에 올라왔습니다. 아래 승인 대기에서 승인하면 에이전트의 스킬 화면에 보입니다.",
  "skills.repos.switch.onAwaitingRefused":
    "{name} 스킬을 켰습니다. 승인 대기에 오른 버전은 지금은 승인할 수 없습니다. 아래 승인 대기에 이유가 보입니다.",
  "skills.repos.switch.onWithPending":
    "{name} 스킬을 켰습니다. 현재 버전이 에이전트의 스킬 화면에 보이고, 새 버전은 아래 승인 대기에서 승인을 기다립니다.",
  "skills.repos.switch.onFailed":
    "{name} 스킬을 켰지만 쓸 수 있는 버전이 없습니다. 이유는 표에 보입니다. 스위치는 켜진 채입니다.",
  "skills.repos.switch.onChecking":
    "{name} 스킬을 켰습니다. 스캔이 끝나면 상태가 바뀝니다.",
  "skills.repos.switch.onRunning":
    "{name} 스킬을 켰습니다. 스캔이 길어져 먼저 답합니다. 스캔은 계속하고 있고, 끝나면 표의 이 행에 결과가 보입니다.",
  "skills.repos.switch.onUnchecked":
    "{name} 스킬을 켰습니다. 켜면서 한 확인은 이 스킬까지 스캔하지 못했습니다. 지금 확인을 누르면 저장소 확인을 다시 시도합니다.",
  "skills.repos.switch.onConflict":
    "{name} 스킬은 워크스페이스의 다른 스킬이 먼저 이름을 가져가서 켜지 못했습니다.",
  "skills.repos.switch.off":
    "{name} 스킬을 껐습니다. 새 세션은 이 스킬 없이 시작합니다.",
  "skills.repos.switch.offTurnedOn":
    "{name} 스킬을 껐지만 그사이 다시 켜졌습니다. 지금 스위치는 켜져 있습니다.",
  "skills.repos.switch.changed":
    "그사이 {name} 스킬이 바뀌어 스위치를 바꾸지 않았습니다. 지금의 행을 확인한 뒤 다시 고릅니다.",
  "skills.repos.switch.detached":
    "원본에서 사라진 경로의 스킬을 이 경로로 옮겼고, 이 스킬을 쓰던 에이전트 {count}개에서 지정을 지웠습니다. 계속 쓰게 하려면 각 에이전트의 스킬에서 다시 지정합니다.",
  "skills.repos.offDialog.title": "스킬 끄기",
  "skills.repos.offDialog.consequence":
    "끄면 이 스킬은 에이전트의 스킬 화면에서 숨겨지고, 새 세션은 이 스킬 없이 시작합니다. 에이전트가 필수로 지정했어도 세션은 거절되지 않고 스킬만 빠집니다. 이미 시작한 세션도 다음 턴부터 이 스킬 없이 돕니다. 버전과 에이전트의 지정은 지워지지 않고, 다시 켜면 이어집니다.",
  "skills.repos.offDialog.confirm": "끄기",
  "skills.repos.onDialog.title": "스킬 켜기",
  "skills.repos.onDialog.consequence":
    "켜면 이 스킬을 지정해 둔 에이전트 {count}개에 다시 적용됩니다. 그 에이전트의 새 세션은 오너가 승인한 현재 버전을 받고, 이미 시작한 세션도 다음 턴부터 받습니다.",
  "skills.repos.onDialog.unknown":
    "켜면 이 스킬을 지정해 둔 에이전트가 있으면 그 에이전트에 다시 적용됩니다. 그 에이전트의 새 세션은 오너가 승인한 현재 버전을 받고, 이미 시작한 세션도 다음 턴부터 받습니다.",
  "skills.repos.onDialog.confirm": "켜기",
  "skills.repos.approvals.title": "승인 대기",
  "skills.repos.approvals.description":
    "보안 스캔을 통과한 새 버전은 오너가 승인해야 현재 버전이 됩니다. 승인하기 전까지 에이전트는 지금의 버전을 그대로 씁니다. 거절하려면 버전 기록에서 그 버전을 엽니다.",
  "skills.repos.approval.title": "{name} v{version} 승인 대기",
  "skills.repos.approval.first":
    "첫 버전입니다. 승인하면 이 스킬의 현재 버전이 됩니다.",
  "skills.repos.approval.since": "승인된 v{version}에서 바뀐 내용입니다.",
  "skills.repos.approval.whole":
    "이 버전보다 앞선 승인 버전이 없어 보안 스캔은 내용 전체를 봤습니다.",
  "skills.repos.approval.replaces":
    "승인하면 지금 에이전트가 받는 v{version} 대신 이 버전이 현재 버전이 됩니다.",
  "skills.repos.approval.noFindings":
    "보안 스캔이 알릴 변화를 찾지 못했습니다.",
  "skills.repos.approval.compare": "GitHub에서 바뀐 내용 보기",
  "skills.repos.approval.review": "검토하고 승인",
  "skills.repos.approval.reviewFor": "{name} v{version} 검토하고 승인",
  "skills.repos.approval.dialogTitle": "{name} v{version} 버전을 승인할까요?",
  "skills.repos.approval.dialogConsequence":
    "승인하면 이 버전이 현재 버전이 되고, 이 스킬을 쓰는 에이전트의 새 세션이 이 버전을 받습니다. 이미 시작한 세션도 다음 턴부터 이 버전을 받습니다.",
  "skills.repos.approval.confirm": "승인",
  "skills.repos.approval.approving": "승인하는 중…",
  "skills.repos.approval.approved": "{name} v{version} 버전을 승인했습니다.",
  "skills.repos.approval.refusal.baseline_changed":
    "보안 스캔의 기준이던 승인 버전이 그사이 바뀌었습니다. 지금 확인을 눌러 새 기준으로 다시 스캔한 뒤 승인합니다.",
  "skills.repos.approval.refusal.repository_changed":
    "스캔한 뒤 저장소의 ref나 연결이 바뀌었습니다. 지금 확인을 눌러 다시 스캔한 뒤 승인합니다.",
  "skills.repos.approval.refusal.repository_unreadable":
    "지금은 이 저장소를 읽을 수 없어 승인하지 않습니다. 저장소의 공개 여부와 App 연결을 확인한 뒤 지금 확인을 누릅니다.",
  "skills.repos.approval.refusal.not_latest":
    "이 버전보다 새 버전이 기다리고 있습니다. 화면을 다시 읽은 뒤 가장 새 버전을 승인합니다.",
  "skills.repos.rule.license_changed": "라이선스 변경",
  "skills.repos.rule.binary_added": "이진 파일 추가",
  "skills.repos.rule.module_missing": "실행 환경에 없는 모듈",
  "skills.repos.rule.modules_unjudged":
    "실행 환경의 패키지 목록이 없거나 스크립트를 읽을 수 없어 모듈을 판정하지 않음",
} as const;

export const skillRepositorySkillsEn = {
  "skills.repos.skills.title": "Skills",
  "skills.repos.skills.description":
    "Switching a skill on fetches all its files and runs skill and plugin security scanning; only a version that passes is stored and shown on the agents' Skills pages. Content the scan blocks is not stored, and no person can wave it through. Once the source is fixed, the next check scans it again.",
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
  "skills.repos.status.checking": "Scanning",
  "skills.repos.status.on": "Active",
  "skills.repos.status.failed": "Failed",
  "skills.repos.status.awaiting_approval": "Awaiting approval",
  "skills.repos.status.withdrawn": "Withdrawn",
  "skills.repos.switch.onKept":
    "{name} is switched on. Its current version shows on the agents' Skills pages. When its new content is scanned, the result shows in its row.",
  "skills.repos.switch.onHeld":
    "{name} is switched on. Its current version stays in use. The last scan did not pass; the table shows why.",
  "skills.repos.switch.onTurnedOff":
    "The switch of {name} is off again. If a check turned it off, the table shows why.",
  "skills.repos.wait.expired":
    "The page stopped reading again. A check or a scan may not have ended yet. What shows is the state last read; opening the page again reads it anew.",
  "skills.repos.reason.noVersion":
    "There is no current version. If one passed before, an owner rejected or retired it. A new one comes once the source changes and a scan passes.",
  "skills.repos.reason.currentUnchecked":
    "The last security scan was of another version, not the current one, so its result is not shown. The next check scans the current version.",
  "skills.repos.issue.name_changed":
    "SKILL.md no longer names the skill it was switched on as, so the switch was turned off. Switched on again, it goes by the name it shows now.",
  "skills.repos.issue.tree_truncated":
    "GitHub did not return the repository's whole file list.",
  "skills.repos.issue.too_many_skills":
    "An older API reported that it could not read this because of the number of skill directories. This version does not count skills.",
  "skills.repos.issue.path_too_long": "A skill directory's path is too long.",
  "skills.repos.issue.listing_too_large":
    "The SKILL.md files are too large together.",
  "skills.repos.tag.updateHeld": "Update held back",
  "skills.repos.tag.gone": "Gone from the source",
  "skills.repos.reason.updateHeld":
    "The last scan did not pass, so the current version stays in use.",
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
    "No scan has been recorded since it was switched on.",
  "skills.repos.result.blocked":
    "Security scan result: Failed. The scan blocked the content, and none of it was stored.",
  "skills.repos.result.rejected": "The checker refused the skill's structure.",
  "skills.repos.result.source_missing":
    "The directory could not be read at the commit that was checked: it is gone, or the repository can no longer be read.",
  "skills.repos.result.github_unavailable":
    "GitHub could not be read. The next check tries again.",
  "skills.repos.result.gate_unavailable":
    "The security scan gave no answer (out of time or an error). That is not a pass; the next check runs it again.",
  "skills.repos.result.withheld":
    "The content is a version an owner rejected or retired, so it stays out.",
  "skills.repos.result.baseline_changed":
    "Another version of this skill was approved or rejected while the scan ran. The next check judges again.",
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
  "skills.repos.rule.media_run":
    "A command that runs an image, a font or another media file",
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
    "{name} is switched on. It passed the security scan and shows on the agents' Skills pages.",
  "skills.repos.switch.onAwaiting":
    "{name} is switched on. A version passed the security scan and is awaiting approval; approved under Awaiting approval below, it shows on the agents' Skills pages.",
  "skills.repos.switch.onAwaitingRefused":
    "{name} is switched on. Its version awaiting approval cannot be approved now; Awaiting approval below shows why.",
  "skills.repos.switch.onWithPending":
    "{name} is switched on. Its current version shows on the agents' Skills pages, and a new version waits for approval under Awaiting approval below.",
  "skills.repos.switch.onFailed":
    "{name} is switched on but has no version to use. The table shows why. The switch stays on.",
  "skills.repos.switch.onChecking":
    "{name} is switched on. Its status changes when the scan ends.",
  "skills.repos.switch.onRunning":
    "{name} is switched on. Its scan is taking long, so this answers first. The scan goes on, and its result shows in its row when it ends.",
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
    "The skill moved here from a path gone from the repository, and was taken from the agents that had it (agents: {count}). To keep them using it, give it to each again on its Skills page.",
  "skills.repos.offDialog.title": "Switch the skill off",
  "skills.repos.offDialog.consequence":
    "Off, the skill is hidden from the agents' Skills pages and a new session starts without it. Where an agent requires it, the session is not refused: it only leaves the skill out. A session that already started goes on without it from its next turn. Its versions and the agents' attachments stay, and switching it on again takes up where it was.",
  "skills.repos.offDialog.confirm": "Switch off",
  "skills.repos.onDialog.title": "Switch skill on",
  "skills.repos.onDialog.consequence":
    "Switched on, this skill applies again to the {count} agents it is attached to. Their new sessions take the current version an owner approved; sessions already started take it from their next turn.",
  "skills.repos.onDialog.unknown":
    "Switched on, this skill applies again to any agents it is attached to. Their new sessions take the current version an owner approved; sessions already started take it from their next turn.",
  "skills.repos.onDialog.confirm": "Switch on",
  "skills.repos.approvals.title": "Awaiting approval",
  "skills.repos.approvals.description":
    "A new version that passed the security scan becomes the current version only once an owner approves it. Until then, agents keep using the version they have. To reject one, open it in the version history.",
  "skills.repos.approval.title": "{name} v{version} awaiting approval",
  "skills.repos.approval.first":
    "The first version. Approved, it becomes this skill's current version.",
  "skills.repos.approval.since": "Changes since the approved v{version}.",
  "skills.repos.approval.whole":
    "No approved version comes before this one, so the security scan read all of its content.",
  "skills.repos.approval.replaces":
    "Approved, it becomes the current version in place of v{version}, the one agents get now.",
  "skills.repos.approval.noFindings":
    "The security scan found no change to point out.",
  "skills.repos.approval.compare": "See the changes on GitHub",
  "skills.repos.approval.review": "Review and approve",
  "skills.repos.approval.reviewFor": "Review and approve {name} v{version}",
  "skills.repos.approval.dialogTitle": "Approve {name} v{version}?",
  "skills.repos.approval.dialogConsequence":
    "Approved, this version becomes the current version, and new sessions of agents using this skill take it. Sessions already started take it from their next turn.",
  "skills.repos.approval.confirm": "Approve",
  "skills.repos.approval.approving": "Approving…",
  "skills.repos.approval.approved": "Approved {name} v{version}.",
  "skills.repos.approval.refusal.baseline_changed":
    "The approved version the security scan measured from changed meanwhile. Select Check now to scan it again against the new one, then approve.",
  "skills.repos.approval.refusal.repository_changed":
    "The repository's ref or connection changed after the scan. Select Check now to scan it again, then approve.",
  "skills.repos.approval.refusal.repository_unreadable":
    "This repository cannot be read now, so nothing is approved. Make sure it is public and the App connection works, then select Check now.",
  "skills.repos.approval.refusal.not_latest":
    "A newer version is waiting. Read the page again and approve the newest one.",
  "skills.repos.rule.license_changed": "License changed",
  "skills.repos.rule.binary_added": "Binary file added",
  "skills.repos.rule.module_missing": "Modules missing from the runtime",
  "skills.repos.rule.modules_unjudged":
    "Modules not checked: no runtime package list, or a script that cannot be read",
} as const satisfies Record<keyof typeof skillRepositorySkillsKo, string>;

export const skillRepositorySkillsJa = {
  "skills.repos.skills.title": "スキル",
  "skills.repos.skills.description":
    "スイッチをオンにすると、そのスキルの全ファイルを取得してスキルとプラグインのセキュリティスキャンを行い、合格したバージョンだけを保存してエージェントのスキル画面に表示します。スキャンで止められた内容は保存されず、人が操作して通す方法はありません。元のリポジトリが修正されると、次の確認でもう一度スキャンします。",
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
  "skills.repos.status.checking": "スキャン中",
  "skills.repos.status.on": "有効",
  "skills.repos.status.failed": "失敗",
  "skills.repos.status.awaiting_approval": "承認待ち",
  "skills.repos.status.withdrawn": "回収済み",
  "skills.repos.switch.onKept":
    "{name} スキルをオンにしました。現在のバージョンがエージェントのスキル画面に表示されます。新しい内容をスキャンすると、その結果が表のこの行に表示されます。",
  "skills.repos.switch.onHeld":
    "{name} スキルをオンにしました。現在のバージョンを引き続き使います。最後のスキャンには合格せず、理由は表に表示されます。",
  "skills.repos.switch.onTurnedOff":
    "{name} スキルのスイッチが再びオフになりました。確認がオフにした場合は、理由が表に表示されます。",
  "skills.repos.wait.expired":
    "画面は読み直しを止めました。確認やスキャンがまだ終わっていない可能性があります。表示されているのは最後に読んだ状態で、画面を開き直すと新しく読みます。",
  "skills.repos.reason.noVersion":
    "現在のバージョンがありません。以前に合格したバージョンがあったなら、オーナーが却下したか利用終了にしたものです。元の内容が変わり、次の確認で合格すると新しいバージョンができます。",
  "skills.repos.reason.currentUnchecked":
    "最後のセキュリティスキャンは現在のバージョンではなく別のバージョンのものなので、結果を表示しません。次の確認で現在のバージョンをスキャンします。",
  "skills.repos.issue.name_changed":
    "SKILL.md の名前がオンにしたときの名前と違うため、スイッチをオフにしました。もう一度オンにすると、現在表示されている名前でオンになります。",
  "skills.repos.issue.tree_truncated":
    "GitHub がリポジトリのファイル一覧をすべては返しませんでした。",
  "skills.repos.issue.too_many_skills":
    "古い版の API が、スキルディレクトリの数のため読み取れなかったと伝えました。この版はスキルを数えません。",
  "skills.repos.issue.path_too_long": "スキルディレクトリのパスが長すぎます。",
  "skills.repos.issue.listing_too_large":
    "SKILL.md ファイルの合計が大きすぎます。",
  "skills.repos.tag.updateHeld": "更新を保留",
  "skills.repos.tag.gone": "元から消失",
  "skills.repos.reason.updateHeld":
    "最後のスキャンに合格しなかったため、現在のバージョンを引き続き使います。",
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
    "オンにしてから、まだスキャンの記録がありません。",
  "skills.repos.result.blocked":
    "セキュリティスキャンの結果: 不合格。スキャンが内容を止めました。この内容は保存していません。",
  "skills.repos.result.rejected": "検査がスキルの構造を拒否しました。",
  "skills.repos.result.source_missing":
    "確認したコミットでこのディレクトリを読めませんでした。ディレクトリがなくなったか、リポジトリを読めなくなりました。",
  "skills.repos.result.github_unavailable":
    "GitHub を読めませんでした。次の確認でもう一度スキャンします。",
  "skills.repos.result.gate_unavailable":
    "セキュリティスキャンが結果を返せませんでした（時間切れ、エラー）。合格とは扱わず、次の確認でもう一度スキャンします。",
  "skills.repos.result.withheld":
    "オーナーが却下したか利用終了にしたバージョンと同じ内容のため、取り込みません。",
  "skills.repos.result.baseline_changed":
    "スキャンの間に、このスキルの別のバージョンが承認または却下されました。次の確認でもう一度判定します。",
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
  "skills.repos.rule.media_run":
    "画像やフォントなどのファイルを実行するコマンド",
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
    "{name} スキルをオンにしました。セキュリティスキャンに合格し、エージェントのスキル画面に表示されます。",
  "skills.repos.switch.onAwaiting":
    "{name} スキルをオンにしました。セキュリティスキャンに合格したバージョンが承認待ちになりました。下の承認待ちで承認すると、エージェントのスキル画面に表示されます。",
  "skills.repos.switch.onAwaitingRefused":
    "{name} スキルをオンにしました。承認待ちのバージョンは今は承認できません。理由は下の承認待ちに表示されます。",
  "skills.repos.switch.onWithPending":
    "{name} スキルをオンにしました。現在のバージョンがエージェントのスキル画面に表示され、新しいバージョンは下の承認待ちで承認を待っています。",
  "skills.repos.switch.onFailed":
    "{name} スキルをオンにしましたが、使えるバージョンがありません。理由は表に表示されます。スイッチはオンのままです。",
  "skills.repos.switch.onChecking":
    "{name} スキルをオンにしました。スキャンが終わると状態が変わります。",
  "skills.repos.switch.onRunning":
    "{name} スキルをオンにしました。スキャンに時間がかかっているため、先に応答します。スキャンは続いており、終わると表のこの行に結果が表示されます。",
  "skills.repos.switch.onUnchecked":
    "{name} スキルをオンにしました。オンにしたときの確認は、このスキルまでスキャンできませんでした。「今すぐ確認」を押すと、リポジトリの確認をもう一度試します。",
  "skills.repos.switch.onConflict":
    "{name} スキルは、ワークスペースの別のスキルが先に名前を取ったため、オンにできませんでした。",
  "skills.repos.switch.off":
    "{name} スキルをオフにしました。新しいセッションはこのスキルなしで始まります。",
  "skills.repos.switch.offTurnedOn":
    "{name} スキルをオフにしましたが、その間に再びオンになりました。いまスイッチはオンです。",
  "skills.repos.switch.changed":
    "その間に {name} スキルが変わったため、スイッチは変えていません。今の行を確かめてから、もう一度選びます。",
  "skills.repos.switch.detached":
    "元のリポジトリから消えたパスのスキルをこのパスに移し、このスキルを使っていたエージェント {count} 個から割り当てを外しました。引き続き使わせるには、各エージェントのスキルで割り当て直します。",
  "skills.repos.offDialog.title": "スキルをオフにする",
  "skills.repos.offDialog.consequence":
    "オフにすると、このスキルはエージェントのスキル画面から隠れ、新しいセッションはこのスキルなしで始まります。エージェントが必須に指定していても、セッションは拒否されず、スキルだけが外れます。すでに始まったセッションも、次のターンからこのスキルなしで動きます。バージョンとエージェントの指定は消えず、もう一度オンにすると元の状態から続きます。",
  "skills.repos.offDialog.confirm": "オフにする",
  "skills.repos.onDialog.title": "スキルをオンにする",
  "skills.repos.onDialog.consequence":
    "オンにすると、このスキルを指定しているエージェント {count} 件に再び適用されます。そのエージェントの新しいセッションはオーナーが承認した現在のバージョンを受け取り、すでに始まったセッションも次のターンから受け取ります。",
  "skills.repos.onDialog.unknown":
    "オンにすると、このスキルを指定しているエージェントがあれば、そのエージェントに再び適用されます。そのエージェントの新しいセッションはオーナーが承認した現在のバージョンを受け取り、すでに始まったセッションも次のターンから受け取ります。",
  "skills.repos.onDialog.confirm": "オンにする",
  "skills.repos.approvals.title": "承認待ち",
  "skills.repos.approvals.description":
    "セキュリティスキャンに合格した新しいバージョンは、オーナーが承認して初めて現在のバージョンになります。承認するまで、エージェントは今のバージョンをそのまま使います。却下するには、バージョン履歴からそのバージョンを開きます。",
  "skills.repos.approval.title": "{name} v{version} 承認待ち",
  "skills.repos.approval.first":
    "最初のバージョンです。承認すると、このスキルの現在のバージョンになります。",
  "skills.repos.approval.since": "承認済みの v{version} からの変更です。",
  "skills.repos.approval.whole":
    "このバージョンより前に承認済みのバージョンがないため、セキュリティスキャンは内容全体を確認しました。",
  "skills.repos.approval.replaces":
    "承認すると、いまエージェントが受け取っている v{version} に代わって、このバージョンが現在のバージョンになります。",
  "skills.repos.approval.noFindings":
    "セキュリティスキャンが知らせる変化は見つかりませんでした。",
  "skills.repos.approval.compare": "GitHub で変更を見る",
  "skills.repos.approval.review": "確認して承認",
  "skills.repos.approval.reviewFor": "{name} v{version} を確認して承認",
  "skills.repos.approval.dialogTitle": "{name} v{version} を承認しますか？",
  "skills.repos.approval.dialogConsequence":
    "承認すると、このバージョンが現在のバージョンになり、このスキルを使うエージェントの新しいセッションがこのバージョンを受け取ります。すでに始まったセッションも次のターンからこのバージョンを受け取ります。",
  "skills.repos.approval.confirm": "承認",
  "skills.repos.approval.approving": "承認中…",
  "skills.repos.approval.approved": "{name} v{version} を承認しました。",
  "skills.repos.approval.refusal.baseline_changed":
    "セキュリティスキャンの基準だった承認済みのバージョンがその間に変わりました。今すぐ確認を押して新しい基準でスキャンし直してから承認します。",
  "skills.repos.approval.refusal.repository_changed":
    "スキャンの後にリポジトリの ref または接続が変わりました。今すぐ確認を押してスキャンし直してから承認します。",
  "skills.repos.approval.refusal.repository_unreadable":
    "今はこのリポジトリを読めないため、承認しません。リポジトリが公開されているか、App の接続を確かめてから今すぐ確認を押します。",
  "skills.repos.approval.refusal.not_latest":
    "このバージョンより新しいバージョンが待っています。画面を読み直してから、いちばん新しいバージョンを承認します。",
  "skills.repos.rule.license_changed": "ライセンスの変更",
  "skills.repos.rule.binary_added": "バイナリファイルの追加",
  "skills.repos.rule.module_missing": "実行環境にないモジュール",
  "skills.repos.rule.modules_unjudged":
    "実行環境のパッケージ一覧がないか、スクリプトを読み取れないため、モジュールを判定していません",
} as const satisfies Record<keyof typeof skillRepositorySkillsKo, string>;

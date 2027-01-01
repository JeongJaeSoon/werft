export const skillReviewKo = {
  "skills.repoSkill.title": "스킬 저장소",
  "skills.repoSkill.description":
    "이 스킬은 등록한 GitHub 스킬 저장소의 한 디렉터리입니다. 저장소 확인에서 보안 스캔을 통과한 새 버전은 오너가 승인해야 현재 버전이 됩니다. 켜고 끄기와 지금 확인, 승인은 저장소 화면에서 하고, 현재 버전을 거절하려면 버전 기록에서 그 버전을 엽니다.",
  "skills.repoSkill.repository": "저장소",
  "skills.repoSkill.path": "디렉터리",
  "skills.repoSkill.open": "저장소 화면 열기",
  "skills.workspace.repositorySkill":
    "저장소 스킬은 워크스페이스 범위에 지정하지 않습니다. 에이전트의 스킬 화면에서 에이전트마다 지정합니다.",
  "skills.reviewPage.repositorySkill":
    "저장소 스킬의 버전입니다. 보안 스캔이 알린 변화를 보고 승인하는 일은 저장소 화면의 승인 대기에서 합니다.",
  "skills.review.pending": "승인 대기",
  "skills.review.approved": "승인됨",
  "skills.review.rejected": "거절됨",
  "skills.review.superseded": "대체됨",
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
  "skills.versions.upload": "업로드",
  "skills.versions.commit": "커밋 {commit}",
  "skills.versions.current": "현재",
  "skills.change.menu": "{version} 메뉴",
  "skills.change.revert": "v{version} 버전으로 되돌리기",
  "skills.change.revertAny": "이전 버전으로 되돌리기",
  "skills.change.revertNone": "이전에 승인된 버전이 없습니다",
  "skills.change.revertRepository": "저장소의 스킬은 저장소에서 되돌립니다",
  "skills.change.revertTitle": "v{version} 버전으로 되돌릴까요?",
  "skills.change.revertConfirm": "되돌리기",
  "skills.change.reverted": "v{version} 버전으로 되돌렸습니다",
  "skills.change.forward": "현재 버전으로 쓰기",
  "skills.change.forwardTitle": "v{version} 버전을 현재 버전으로 쓸까요?",
  "skills.change.forwardConfirm": "바꾸기",
  "skills.change.forwarded": "v{version} 버전을 현재 버전으로 바꿨습니다",
  "skills.change.agents":
    "다음 턴부터 에이전트 {count}개가 이 버전을 씁니다: {names}",
  "skills.change.agentsAll": "다음 턴부터 모든 에이전트가 이 버전을 씁니다.",
  "skills.change.agentsNone":
    "지금 이 스킬의 현재 버전을 따라가는 에이전트는 없습니다.",
  "skills.change.pinned": "버전을 고정해 바뀌지 않는 에이전트: {names}",
  "skills.change.pinnedAll":
    "워크스페이스가 v{version} 버전으로 고정해, 모든 에이전트가 그 버전을 계속 씁니다.",
  "skills.change.retire": "사용 종료",
  "skills.change.retireTitle": "v{version} 버전을 사용 종료할까요?",
  "skills.change.retireConsequence":
    "더는 고를 수 없고, 되돌릴 수 없습니다. 기록은 남습니다.",
  "skills.change.retired": "v{version} 버전을 사용 종료했습니다",
  "skills.change.retireCurrent":
    "이전 버전으로 되돌린 뒤 사용 종료할 수 있습니다",
  "skills.change.retireOnly": "새 버전을 등록한 뒤 사용 종료할 수 있습니다",
  "skills.change.retirePinned":
    "{names}의 스킬에서 버전을 바꾼 뒤 사용 종료할 수 있습니다",
  "skills.change.retirePinnedAll":
    "워크스페이스 지정에서 버전을 바꾼 뒤 사용 종료할 수 있습니다",
  "skills.change.inUse":
    "이 버전으로 시작한 세션 {count}개가 끝나지 않았습니다. 세션이 끝난 뒤 사용 종료해 주세요.",
  "skills.sync.trigger.register": "등록",
  "skills.sync.trigger.webhook": "push",
  "skills.sync.trigger.daily": "하루 한 번 확인",
  "skills.sync.trigger.manual": "지금 확인",
  "skills.sync.trigger.resume": "다시 켬",
  "skills.sync.trigger.auto_approve": "자동 연동 켬",
  "skills.workspace.title": "워크스페이스 지정",
  "skills.workspace.scope": "모든 에이전트",
  "skills.workspace.description":
    "워크스페이스에 지정하면 모든 에이전트의 새 세션에 적용됩니다. 필수와 금지는 에이전트가 바꿀 수 없습니다.",
  "skills.workspace.value": "{mode} · {version}",
  "skills.workspace.follows": "현재 버전 따라감",
  "skills.workspace.none": "워크스페이스 범위에는 지정하지 않았습니다.",
  "skills.reviewPage.title": "{name} {version}",
  "skills.reviewPage.against": "앞 승인 버전({version})과 비교합니다.",
  "skills.reviewPage.first":
    "앞 승인 버전이 없어 모든 파일이 새로 추가된 것으로 보입니다.",
  "skills.reviewPage.trigger": "커밋 {commit} · 들어온 계기: {trigger}",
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
  "skills.checks.title": "규칙 검사",
  "skills.checks.description":
    "앞 승인 버전과 비교해 코드가 정해진 규칙으로 봅니다. 규칙은 우회될 수 있어, 걸린 것이 없어도 바뀐 줄을 읽어야 합니다.",
  "skills.checks.none": "걸린 규칙이 없습니다.",
  "skills.checks.failed": "규칙 {count}개에 걸렸습니다.",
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
  "skills.reviewPage.approve": "승인",
  "skills.reviewPage.reject": "거절",
  "skills.reviewPage.approving": "승인하는 중…",
  "skills.reviewPage.rejecting": "거절하는 중…",
  "skills.reviewPage.approved": "{version} 버전을 승인했습니다.",
  "skills.reviewPage.rejected": "{version} 버전을 거절했습니다.",
  "skills.reviewPage.rejectTitle": "{version} 버전을 거절할까요?",
  "skills.reviewPage.rejectDescription":
    "거절한 버전은 에이전트에 지정할 수 없습니다. 이미 지정된 버전이면 세션 시작을 막습니다.",
  "skills.refused.self_review":
    "직접 등록한 버전은 다른 오너가 승인하거나 거절합니다.",
  "skills.refused.version_archived": "사용 종료한 버전입니다.",
  "skills.refused.version_attached":
    "이 버전으로 고정한 곳이 있습니다. 그곳의 버전을 바꾼 뒤 다시 시도해 주세요.",
  "skills.refused.version_moved":
    "다른 사람이 먼저 바꿨습니다. 새로고침한 뒤 다시 시도해 주세요.",
  "skills.refused.name_taken": "다른 출처로 이미 등록한 이름입니다.",
  "skills.refused.source_mismatch":
    "이 스킬은 출처가 다릅니다. 출처를 바꾸려면 다른 이름으로 등록하세요.",
  "skills.refused.name_retired":
    "경로로 등록했다가 지운 GitHub 스킬의 이름입니다. 다른 이름으로 올리세요.",
  "skills.refused.skill_invalid": "스킬 내용이 검사를 지나지 못했습니다.",
  "skills.refused.moreIssues": "외 {count}개",
  "skills.refused.placeholder":
    "비밀 값이면 그 줄에서 빼고, 자리표시라면 <your-token>처럼 적으세요.",
  "skills.refused.ref_not_found": "저장소에서 그 ref를 찾지 못했습니다.",
  "skills.refused.github_unreachable": "GitHub에 닿지 못했습니다.",
  "skills.refused.gate_unavailable":
    "보안 스캔이 응답하지 않아 아무것도 바뀌지 않았습니다. 잠시 뒤 다시 시도하세요.",
  "skills.refused.github_rejected": "GitHub가 App의 요청을 거절했습니다.",
  "skills.refused.not_approved": "승인된 버전만 지정할 수 있습니다.",
  "skills.refused.version_not_approved": "승인된 버전만 지정할 수 있습니다.",
  "skills.refused.outranked":
    "워크스페이스가 이미 정한 지정은 바꿀 수 없습니다.",
  "skills.refused.settings_changed":
    "다른 곳에서 이 스킬의 지정을 먼저 바꿔서 덮어쓰지 않고 멈췄습니다. 지금 지정을 확인하고 다시 정하세요.",
} as const;

export const skillReviewEn = {
  "skills.repoSkill.title": "Skill repository",
  "skills.repoSkill.description":
    "This skill is a directory of a registered GitHub skill repository. A new version that passed the security scan when the repository was checked becomes the current version once an owner approves it. Switch it on or off, check it and approve it on the repository page; to reject the current version, open it in the version history.",
  "skills.repoSkill.repository": "Repository",
  "skills.repoSkill.path": "Directory",
  "skills.repoSkill.open": "Open the repository page",
  "skills.workspace.repositorySkill":
    "A repository skill is not attached at the workspace scope. Attach it to each agent on its Skills page.",
  "skills.reviewPage.repositorySkill":
    "A repository skill's version. It is approved under Awaiting approval on the repository page, with what the security scan pointed out.",
  "skills.review.pending": "Awaiting review",
  "skills.review.approved": "Approved",
  "skills.review.rejected": "Rejected",
  "skills.review.superseded": "Superseded",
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
  "skills.versions.upload": "Upload",
  "skills.versions.commit": "Commit {commit}",
  "skills.versions.current": "Current",
  "skills.change.menu": "Menu for {version}",
  "skills.change.revert": "Go back to v{version}",
  "skills.change.revertAny": "Go back a version",
  "skills.change.revertNone": "No earlier approved version",
  "skills.change.revertRepository":
    "Revert a repository’s skill in its repository",
  "skills.change.revertTitle": "Go back to v{version}?",
  "skills.change.revertConfirm": "Go back",
  "skills.change.reverted": "Went back to v{version}",
  "skills.change.forward": "Use as current version",
  "skills.change.forwardTitle": "Use v{version} as the current version?",
  "skills.change.forwardConfirm": "Use",
  "skills.change.forwarded": "v{version} is now the current version",
  "skills.change.agents":
    "Agents that use this version from the next turn ({count}): {names}",
  "skills.change.agentsAll":
    "Every agent uses this version from the next turn.",
  "skills.change.agentsNone":
    "No agent follows this skill’s current version now.",
  "skills.change.pinned": "Agents pinned to a version, unchanged: {names}",
  "skills.change.pinnedAll":
    "The workspace pins v{version}, so every agent keeps using it.",
  "skills.change.retire": "Retire",
  "skills.change.retireTitle": "Retire v{version}?",
  "skills.change.retireConsequence":
    "It can no longer be chosen, and this cannot be undone. Its history stays.",
  "skills.change.retired": "Retired v{version}",
  "skills.change.retireCurrent": "Go back a version first",
  "skills.change.retireOnly": "Register a new version first",
  "skills.change.retirePinned":
    "Change the version in the skills of {names} first",
  "skills.change.retirePinnedAll":
    "Change the version in the workspace attachment first",
  "skills.change.inUse":
    "Sessions that started with this version and have not ended: {count}. Retire it once they end.",
  "skills.sync.trigger.register": "Registration",
  "skills.sync.trigger.webhook": "Push",
  "skills.sync.trigger.daily": "Daily check",
  "skills.sync.trigger.manual": "Check now",
  "skills.sync.trigger.resume": "Resume",
  "skills.sync.trigger.auto_approve": "Auto-sync turned on",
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
  "skills.checks.title": "Rule checks",
  "skills.checks.description":
    "Code reads the change from the previous approved version against fixed rules. Rules can be evaded, so read the changed lines even when nothing is caught.",
  "skills.checks.none": "No rule caught anything.",
  "skills.checks.failed": "{count} rules caught this version.",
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
  "skills.reviewPage.approve": "Approve",
  "skills.reviewPage.reject": "Reject",
  "skills.reviewPage.approving": "Approving…",
  "skills.reviewPage.rejecting": "Rejecting…",
  "skills.reviewPage.approved": "Approved {version}.",
  "skills.reviewPage.rejected": "Rejected {version}.",
  "skills.reviewPage.rejectTitle": "Reject {version}?",
  "skills.reviewPage.rejectDescription":
    "A rejected version cannot be attached. If it is attached already, it stops sessions from starting.",
  "skills.refused.self_review":
    "Another owner approves or rejects a version you registered.",
  "skills.refused.version_archived": "This version is retired.",
  "skills.refused.version_attached":
    "This version is pinned somewhere. Change the version there, then try again.",
  "skills.refused.version_moved":
    "Someone else changed it first. Reload and try again.",
  "skills.refused.name_taken":
    "This name is already registered from another source.",
  "skills.refused.source_mismatch":
    "This skill has another source. To change the source, register it under another name.",
  "skills.refused.name_retired":
    "This name belonged to a GitHub skill registered by path, which was removed. Upload under another name.",
  "skills.refused.skill_invalid": "The skill did not pass the checks.",
  "skills.refused.moreIssues": "and {count} more",
  "skills.refused.placeholder":
    "Take a secret out of that line; write a placeholder as <your-token>.",
  "skills.refused.ref_not_found": "The ref was not found in the repository.",
  "skills.refused.github_unreachable": "GitHub could not be reached.",
  "skills.refused.gate_unavailable":
    "The security scan did not answer, so nothing changed. Try again in a moment.",
  "skills.refused.github_rejected": "GitHub refused the App's request.",
  "skills.refused.not_approved": "Only an approved version can be attached.",
  "skills.refused.version_not_approved":
    "Only an approved version can be attached.",
  "skills.refused.outranked":
    "The workspace already set this attachment; it cannot be changed here.",
  "skills.refused.settings_changed":
    "This skill's attachment was changed elsewhere first, so nothing was overwritten. Check it as it is now, then decide again.",
} as const satisfies Record<keyof typeof skillReviewKo, string>;

export const skillReviewJa = {
  "skills.repoSkill.title": "スキルリポジトリ",
  "skills.repoSkill.description":
    "このスキルは登録した GitHub スキルリポジトリの 1 つのディレクトリです。リポジトリの確認でセキュリティスキャンに合格した新しいバージョンは、オーナーが承認すると現在のバージョンになります。オン・オフと今すぐ確認、承認はリポジトリの画面で行い、現在のバージョンを却下するにはバージョン履歴からそのバージョンを開きます。",
  "skills.repoSkill.repository": "リポジトリ",
  "skills.repoSkill.path": "ディレクトリ",
  "skills.repoSkill.open": "リポジトリの画面を開く",
  "skills.workspace.repositorySkill":
    "リポジトリのスキルはワークスペースの範囲には指定しません。エージェントのスキル画面でエージェントごとに指定します。",
  "skills.reviewPage.repositorySkill":
    "リポジトリのスキルのバージョンです。セキュリティスキャンが知らせた変化を見て承認するのは、リポジトリの画面の承認待ちです。",
  "skills.review.pending": "承認待ち",
  "skills.review.approved": "承認済み",
  "skills.review.rejected": "却下",
  "skills.review.superseded": "置き換え済み",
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
  "skills.versions.upload": "アップロード",
  "skills.versions.commit": "コミット {commit}",
  "skills.versions.current": "現在",
  "skills.change.menu": "{version} のメニュー",
  "skills.change.revert": "v{version} に戻す",
  "skills.change.revertAny": "前のバージョンに戻す",
  "skills.change.revertNone": "前に承認されたバージョンがありません",
  "skills.change.revertRepository": "リポジトリのスキルはリポジトリで戻します",
  "skills.change.revertTitle": "v{version} に戻しますか？",
  "skills.change.revertConfirm": "戻す",
  "skills.change.reverted": "v{version} に戻しました",
  "skills.change.forward": "現在のバージョンにする",
  "skills.change.forwardTitle": "v{version} を現在のバージョンにしますか？",
  "skills.change.forwardConfirm": "変更",
  "skills.change.forwarded": "v{version} が現在のバージョンです",
  "skills.change.agents":
    "次のターンからエージェント {count} 個がこのバージョンを使います: {names}",
  "skills.change.agentsAll":
    "次のターンからすべてのエージェントがこのバージョンを使います。",
  "skills.change.agentsNone":
    "このスキルの現在のバージョンに追従しているエージェントはありません。",
  "skills.change.pinned":
    "バージョンを固定していて変わらないエージェント: {names}",
  "skills.change.pinnedAll":
    "ワークスペースが v{version} に固定しているため、すべてのエージェントがそのバージョンを使い続けます。",
  "skills.change.retire": "利用終了",
  "skills.change.retireTitle": "v{version} を利用終了にしますか？",
  "skills.change.retireConsequence":
    "以後は選べなくなり、元に戻せません。記録は残ります。",
  "skills.change.retired": "v{version} を利用終了にしました",
  "skills.change.retireCurrent": "前のバージョンに戻してから利用終了にできます",
  "skills.change.retireOnly":
    "新しいバージョンを登録してから利用終了にできます",
  "skills.change.retirePinned":
    "{names}のスキルでバージョンを変更してから利用終了にできます",
  "skills.change.retirePinnedAll":
    "ワークスペースの指定でバージョンを変更してから利用終了にできます",
  "skills.change.inUse":
    "このバージョンで始めたセッション {count} 件が終わっていません。終わってから利用終了にしてください。",
  "skills.sync.trigger.register": "登録",
  "skills.sync.trigger.webhook": "push",
  "skills.sync.trigger.daily": "1 日 1 回の確認",
  "skills.sync.trigger.manual": "今すぐ確認",
  "skills.sync.trigger.resume": "再開",
  "skills.sync.trigger.auto_approve": "自動連携をオン",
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
  "skills.checks.title": "ルール検査",
  "skills.checks.description":
    "前の承認済みバージョンとの差分を、コードが決まったルールで調べます。ルールは回避できるため、何も検出されなくても変更行を読んでください。",
  "skills.checks.none": "検出されたルールはありません。",
  "skills.checks.failed": "{count}件のルールで検出されました。",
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
  "skills.reviewPage.approve": "承認",
  "skills.reviewPage.reject": "却下",
  "skills.reviewPage.approving": "承認しています…",
  "skills.reviewPage.rejecting": "却下しています…",
  "skills.reviewPage.approved": "{version} を承認しました。",
  "skills.reviewPage.rejected": "{version} を却下しました。",
  "skills.reviewPage.rejectTitle": "{version} を却下しますか?",
  "skills.reviewPage.rejectDescription":
    "却下したバージョンはエージェントに指定できません。すでに指定されている場合は、セッションの開始を止めます。",
  "skills.refused.self_review":
    "自分で登録したバージョンは別のオーナーが承認または却下します。",
  "skills.refused.version_archived": "利用終了したバージョンです。",
  "skills.refused.version_attached":
    "このバージョンに固定している場所があります。そこでバージョンを変更してからもう一度お試しください。",
  "skills.refused.version_moved":
    "ほかの人が先に変更しました。再読み込みしてからもう一度お試しください。",
  "skills.refused.name_taken": "別の出所ですでに登録した名前です。",
  "skills.refused.source_mismatch":
    "このスキルは出所が異なります。出所を変えるには別の名前で登録してください。",
  "skills.refused.name_retired":
    "パスで登録して削除した GitHub スキルの名前です。別の名前でアップロードしてください。",
  "skills.refused.skill_invalid": "スキルの内容が検査を通りませんでした。",
  "skills.refused.moreIssues": "ほか {count} 件",
  "skills.refused.placeholder":
    "シークレットならその行から取り除き、見本の値なら <your-token> のように書いてください。",
  "skills.refused.ref_not_found":
    "リポジトリにその ref が見つかりませんでした。",
  "skills.refused.github_unreachable": "GitHub に届きませんでした。",
  "skills.refused.gate_unavailable":
    "セキュリティスキャンが応答しなかったため、何も変わっていません。しばらくしてからもう一度お試しください。",
  "skills.refused.github_rejected":
    "GitHub が App のリクエストを拒否しました。",
  "skills.refused.not_approved": "承認済みのバージョンのみ指定できます。",
  "skills.refused.version_not_approved":
    "承認済みのバージョンのみ指定できます。",
  "skills.refused.outranked":
    "ワークスペースがすでに決めた指定のため変更できません。",
  "skills.refused.settings_changed":
    "このスキルの指定が別の場所で先に変更されたため、上書きせずに中断しました。現在の指定を確認してから、あらためて決めてください。",
} as const satisfies Record<keyof typeof skillReviewKo, string>;

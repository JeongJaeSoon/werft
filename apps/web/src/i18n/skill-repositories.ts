export const skillRepositoriesKo = {
  "skills.repos.description":
    "GitHub 저장소(비공개 저장소는 Werft GitHub App을 설치한 뒤)를 추가하면 그 안의 스킬이 모두 나열되고 전부 꺼져 있습니다. 스위치를 켠 스킬은 스킬 및 플러그인 보안 스캔을 통과한 버전을 오너가 승인하면 에이전트의 스킬 화면에 보이고, 쓸지는 에이전트마다 고릅니다. 새 버전도 승인해야 현재 버전이 됩니다.",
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
  "skills.repos.trigger.push": "push",
  "skills.repos.trigger.unknown": "확인",
  "skills.repos.addDialog.title": "스킬 저장소 추가",
  "skills.repos.addDialog.description":
    "저장소의 스킬이 모두 나열되고 전부 꺼진 채로 시작합니다. 스킬을 켜면 보안 스캔을 통과한 버전이 오너의 승인을 기다리고, 승인한 뒤부터 쓸 수 있습니다. github.com의 공개 저장소를 추가할 수 있습니다. 비공개 저장소는 Werft GitHub App을 그 저장소에 설치한 뒤 추가할 수 있습니다.",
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
    "이 워크스페이스의 GitHub App이 설치된 곳이 없어 GitHub를 읽을 수 없습니다. {menu.workspaceSettings} > {menu.group.connections} > {menu.github}에서 작성자 역할의 App을 계정이나 조직 한 곳에 설치한 뒤 다시 추가합니다. 추가하려는 저장소에 설치할 필요는 없습니다.",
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
  "skills.repos.install.settings": "워크스페이스의 {menu.github} 설정 열기",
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
  "skills.repos.refused.repository_was_removed":
    "요청을 보낸 때 저장소가 제거되어 있어 적용하지 않았습니다.",
  "skills.repos.refused.skill_name_conflict":
    "워크스페이스의 다른 스킬이 이 이름을 이미 쓰고 있어 켤 수 없습니다. 이름은 먼저 가진 스킬의 것입니다.",
  "skills.repos.refused.repository_changed":
    "그사이 저장소가 바뀌었습니다(제거, 되살리기, ref 변경). 화면을 다시 읽은 뒤 다시 시도합니다.",
  "skills.repos.refused.unanswered":
    "요청이 끝까지 처리됐는지 알 수 없습니다. 적용됐을 수 있으니, 화면에 보이는 상태를 확인한 뒤 필요하면 다시 시도합니다.",
} as const;

export const skillRepositoriesEn = {
  "skills.repos.description":
    "Add a GitHub repository (a private one once the Werft GitHub App is installed on it) and every skill in it is listed, switched off. A skill you switch on shows on the agents' Skills pages once an owner approves a version that passed skill and plugin security scanning, and whoever sets an agent up chooses, agent by agent, whether it uses the skill. Each new version becomes current only once approved.",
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
  "skills.repos.trigger.push": "Push",
  "skills.repos.trigger.unknown": "Check",
  "skills.repos.addDialog.title": "Add a skill repository",
  "skills.repos.addDialog.description":
    "Every skill in the repository is listed and starts switched off. When you switch one on, the version that passes the security scan waits for an owner's approval and can be used once approved. Public repositories on github.com can be added. A private repository can be added once the Werft GitHub App is installed on it.",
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
    "No GitHub App of this workspace is installed anywhere, so GitHub cannot be read. Install the author App on an account or organization under {menu.workspaceSettings} > {menu.group.connections} > {menu.github}, then add the repository again. It does not have to be installed on the repository you add.",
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
  "skills.repos.install.settings":
    "Open the workspace's {menu.github} settings",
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
  "skills.repos.refused.repository_was_removed":
    "The repository was removed when you sent this, so it was not applied.",
  "skills.repos.refused.skill_name_conflict":
    "Another skill of the workspace already holds this name, so it cannot be switched on. A name belongs to the skill that held it first.",
  "skills.repos.refused.repository_changed":
    "The repository changed meanwhile (removed, brought back or given another ref). Read the page again, then try again.",
  "skills.repos.refused.unanswered":
    "It is not known whether the request went through. It may have been applied: look at the state the page shows, then try again if needed.",
} as const satisfies Record<keyof typeof skillRepositoriesKo, string>;

export const skillRepositoriesJa = {
  "skills.repos.description":
    "GitHub のリポジトリ（非公開リポジトリは Werft GitHub App をインストールしてから）を追加すると、その中のスキルがすべて一覧に出て、すべてオフになっています。オンにしたスキルは、スキルとプラグインのセキュリティスキャンに合格したバージョンをオーナーが承認するとエージェントのスキル画面に表示され、使うかどうかはエージェントごとに選びます。新しいバージョンも承認して初めて現在のバージョンになります。",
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
  "skills.repos.trigger.push": "push",
  "skills.repos.trigger.unknown": "確認",
  "skills.repos.addDialog.title": "スキルリポジトリを追加",
  "skills.repos.addDialog.description":
    "リポジトリのスキルがすべて一覧に出て、すべてオフの状態で始まります。スキルをオンにすると、セキュリティスキャンに合格したバージョンがオーナーの承認を待ち、承認されると使えるようになります。github.com の公開リポジトリを追加できます。非公開リポジトリは、Werft GitHub App をそのリポジトリにインストールしてから追加できます。",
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
    "このワークスペースの GitHub App がどこにもインストールされていないため、GitHub を読めません。{menu.workspaceSettings} > {menu.group.connections} > {menu.github} で作成者ロールの App をアカウントまたは組織のいずれかにインストールしてから、もう一度追加します。追加するリポジトリにインストールする必要はありません。",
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
  "skills.repos.install.settings": "ワークスペースの {menu.github} 設定を開く",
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
  "skills.repos.refused.repository_was_removed":
    "リクエストを送った時点でリポジトリの登録が解除されていたため、適用していません。",
  "skills.repos.refused.skill_name_conflict":
    "ワークスペースの別のスキルがすでにこの名前を使っているため、オンにできません。名前は先に持っていたスキルのものです。",
  "skills.repos.refused.repository_changed":
    "その間にリポジトリが変わりました（登録解除、再追加、ref の変更）。画面を読み直してから、もう一度試します。",
  "skills.repos.refused.unanswered":
    "リクエストが最後まで処理されたか分かりません。適用された可能性があるため、画面に表示された状態を確認し、必要ならもう一度試します。",
} as const satisfies Record<keyof typeof skillRepositoriesKo, string>;

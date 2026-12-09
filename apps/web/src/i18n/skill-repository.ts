export const skillRepositoryKo = {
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
  "skills.repos.check.running":
    "확인이 길어져 먼저 답합니다. 확인은 계속하고 있고, 끝나면 마지막 확인에 결과가 보입니다.",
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
  "skills.repos.refDialog.refHint": "브랜치, 태그 또는 40자 커밋입니다.",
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
} as const;

export const skillRepositoryEn = {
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
  "skills.repos.check.running":
    "The check is taking long, so this answers first. The check goes on, and its result shows under Last check when it ends.",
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
  "skills.repos.refDialog.refHint": "A branch, a tag or a 40-character commit.",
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
} as const satisfies Record<keyof typeof skillRepositoryKo, string>;

export const skillRepositoryJa = {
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
  "skills.repos.check.running":
    "確認に時間がかかっているため、先に応答します。確認は続いており、終わると「最後の確認」に結果が表示されます。",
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
  "skills.repos.refDialog.refHint":
    "ブランチ、タグ、または 40 文字のコミットです。",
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
} as const satisfies Record<keyof typeof skillRepositoryKo, string>;

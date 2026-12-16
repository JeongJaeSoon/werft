export const agentReleasesKo = {
  "agent.releases.preview": "시험",
  "agent.releases.previewFor": "시험: {release}",
  "agent.releaseLabel": "{release} · {connection}",
  "agent.versionLabel": "버전 {version}",
  "agent.versionShort": "v{version}",
  "agent.releases.title": "변경 이력",
  "agent.releases.auto":
    "연결이나 카드를 바꿔 저장할 때마다 그 설정이 여기에 남습니다.",
  "agent.releases.colVersion": "버전",
  "agent.releases.colStatus": "상태",
  "agent.releases.colBy": "만든 사람",
  "agent.releases.colActivated": "쓴 기간",
  "agent.releases.activePeriod": "{from} ~ {to}",
  "agent.releases.noteNone": "—",
  "agent.releases.instructionsTruncated":
    "지침이 4KB를 넘어 앞부분만 대화 판단에 씁니다. 판단에 쓸 규칙은 파일 앞쪽에 두세요.",
  "agent.releases.instructionsLong":
    "지침 파일이 {length}자로 {warn}자를 넘습니다. 지침은 실행마다 모델에 들어가므로, 길면 실행마다 비용이 늘고 성능에 영향이 있습니다. 이 설정과 세션은 막지 않습니다.",
  "agent.releases.instructionsReadFailed":
    "저장소의 지침 파일을 읽지 못해 대화 판단은 고정 기준만 씁니다. 설정을 바꿔 저장하면 다시 읽습니다.",
  "agent.releases.instructionsRefused":
    "저장소의 지침 파일을 쓸 수 없습니다({size} KiB를 넘는 파일, 저장소 밖을 가리키는 링크 등). 대화 판단은 고정 기준만 쓰고, 파일이 그대로면 세션도 시작하지 않습니다.",
  "agent.releases.colActions": "동작",
  "agent.releases.previous": "이전",
  "agent.releases.never": "쓴 적 없음",
  "agent.releases.byMember": "구성원",
  "agent.releases.emptyBody":
    "연결이나 카드를 바꿔 저장하면 저장한 설정이 여기에 쌓입니다.",
  "agent.releases.access": "접근 변경",
  "agent.releases.accessNoRelease":
    "저장소와 GitHub 설정 변경입니다. 새 버전을 만들지 않습니다.",
  "agent.releases.accessNoReleaseMcp": "새 버전을 만들지 않습니다.",
  "agent.releases.rollback": "이 설정으로 되돌리기",
  "agent.releases.rollbackFor": "{release}의 설정으로 되돌리기",
  "agent.releases.rollingBack": "되돌리는 중…",
  "agent.releases.turnOn": "이 설정 쓰기",
  "agent.releases.turnOnFor": "{release}의 설정 쓰기",
  "agent.releases.turningOn": "바꾸는 중…",
  "agent.rollback.title": "{release}의 설정으로 되돌릴까요?",
  "agent.turnOn.title": "{release}의 설정을 쓸까요?",
  "agent.rollback.content":
    "새 세션은 바로, 진행 중인 세션은 다음 턴부터 이 설정의 모델·지시·도구를 씁니다.",
  "agent.rollback.settingsKept": "저장소와 GitHub 설정은 지금 그대로입니다.",
  "agent.rollback.mayRefuse":
    "연결이 꺼졌거나 그 모델이 연결에서 빠졌거나, 자격 증명이 연결되지 않았으면 거절되고 지금 설정이 유지됩니다.",
  "agent.rollback.kept": "되돌리지 않았습니다. 지금 설정이 유지됩니다.",
  "agent.rollback.unknown":
    "{release}의 설정으로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고 상태도 다시 읽지 못했습니다. 변경 이력에서 지금 설정을 확인하세요.",
  "agent.rollback.movedMeanwhile":
    "{release}의 설정으로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고, 그 사이 지금 설정이 다른 설정으로 바뀌었습니다. 변경 이력에서 지금 설정을 확인하세요.",
  "agent.rolledBack": "{release}의 설정으로 되돌렸습니다.",
  "agent.turnedOn": "이제 {release}의 설정을 씁니다.",
  "agent.turnedOn.unchecked":
    "이제 {release}의 설정을 씁니다. 바꾼 뒤 설정을 다시 읽지 못해 결과는 확인하지 못했습니다.",
  "agent.rolledBack.unchecked":
    "{release}의 설정으로 되돌렸습니다. 되돌린 뒤 설정을 다시 읽지 못해 결과는 확인하지 못했습니다.",
  "agent.releases.empty": "아직 저장한 설정이 없습니다.",
  "agent.releases.unreadable":
    "이 판이 읽을 수 없는 설정 {release}가 있습니다. 더 새 판이 저장한 설정이라 목록에 보이지 않고, 지금 설정으로 쓰거나 세션을 시작할 수 없습니다.",
  "agent.releases.unreadableActive":
    "지금 설정 {release}를 이 판이 읽을 수 없어 세션을 시작할 수 없습니다. 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요.",
  "release.copyId": "설정 ID 복사",
  "newSession.releaseUnreadable":
    "설정 {release}를 이 판이 읽을 수 없어 세션을 시작하지 못했습니다. 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요.",
  "agent.releases.active": "지금 설정",
  "agent.releases.byUnknown": "작성자 정보 없음",
  "agent.releases.changesFirst": "첫 설정",
  "agent.releases.changesNone": "직전 설정과 같음",
  "agent.releases.changesSummary": "바뀐 것: {areas}",
  "agent.releases.changesTitle": "{release}에서 바뀐 것",
  "agent.releases.changesAgainst": "직전 설정 {previous}와 비교 · {by} · {at}",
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
  "diff.caption": "{before} → {after}",
  "diff.added": "추가: ",
  "diff.removed": "삭제: ",
  "diff.same": "두 버전의 카드가 같습니다.",

  "agent.rollback.connection": "모델 연결: {connection}",
  "agent.releases.field.connection": "모델 연결",
  "agent.releases.absent.workspaceRepositories":
    "워크스페이스가 허용하는 저장소 전체",
};

export const agentReleasesEn: Record<keyof typeof agentReleasesKo, string> = {
  "agent.releases.preview": "Test",
  "agent.releases.previewFor": "Test: {release}",
  "agent.releaseLabel": "{release} · {connection}",
  "agent.versionLabel": "Version {version}",
  "agent.versionShort": "v{version}",
  "agent.releases.title": "Change history",
  "agent.releases.auto":
    "Each time you save a change to the connection or the card, those settings are kept here.",
  "agent.releases.colVersion": "Version",
  "agent.releases.colStatus": "Status",
  "agent.releases.colBy": "Created by",
  "agent.releases.colActivated": "In use",
  "agent.releases.activePeriod": "{from} – {to}",
  "agent.releases.noteNone": "—",
  "agent.releases.instructionsTruncated":
    "The instructions are over 4 KB, so conversation judgments use only their start. Put the rules judgments need near the top of the file.",
  "agent.releases.instructionsLong":
    "The instruction file is {length} characters, over {warn}. It goes to the model on every run, so a long file costs more on every run and affects performance. These settings and their sessions are not blocked.",
  "agent.releases.instructionsReadFailed":
    "The repository's instruction file could not be read, so conversation judgments use the fixed criteria only. Saving a change to the settings reads it again.",
  "agent.releases.instructionsRefused":
    "The repository's instruction file cannot be used (a file over {size} KiB, a link out of the repository, and the like). Conversation judgments use the fixed criteria only, and while the file stays so, sessions do not start either.",
  "agent.releases.colActions": "Actions",
  "agent.releases.previous": "Previous",
  "agent.releases.never": "Never used",
  "agent.releases.byMember": "A member",
  "agent.releases.emptyBody":
    "Saved settings appear here once you save a change to the connection or the card.",
  "agent.releases.access": "Access change",
  "agent.releases.accessNoRelease":
    "A change to repositories and GitHub settings. It makes no new version.",
  "agent.releases.accessNoReleaseMcp": "It makes no new version.",
  "agent.releases.rollback": "Go back to these settings",
  "agent.releases.rollbackFor": "Go back to the settings of {release}",
  "agent.releases.rollingBack": "Going back…",
  "agent.releases.turnOn": "Use these settings",
  "agent.releases.turnOnFor": "Use the settings of {release}",
  "agent.releases.turningOn": "Switching…",
  "agent.rollback.title": "Go back to the settings of {release}?",
  "agent.turnOn.title": "Use the settings of {release}?",
  "agent.rollback.content":
    "New sessions use these settings' model, instructions and tools at once, and sessions under way from their next turn.",
  "agent.rollback.settingsKept":
    "Repository and GitHub settings stay as they are now.",
  "agent.rollback.mayRefuse":
    "A disabled connection, a model taken off it, or credentials that are not connected refuse the rollback and the current settings stay.",
  "agent.rollback.kept": "Nothing was rolled back. The current settings stay.",
  "agent.rollback.unknown":
    "Could not confirm whether it went back to the settings of {release}. No answer came back and the state could not be read again. Check the current settings in the change history.",
  "agent.rollback.movedMeanwhile":
    "Could not confirm whether it went back to the settings of {release}. No answer came back, and the current settings have changed to other settings since. Check the current settings in the change history.",
  "agent.rolledBack": "Went back to the settings of {release}.",
  "agent.turnedOn": "Now using the settings of {release}.",
  "agent.turnedOn.unchecked":
    "Now using the settings of {release}. The settings could not be read again, so the result is not checked.",
  "agent.rolledBack.unchecked":
    "Went back to the settings of {release}. The settings could not be read again, so the result is not checked.",
  "agent.releases.empty": "No saved settings yet.",
  "agent.releases.unreadable":
    "Settings {release} can't be read by this version. A newer version saved them, so they aren't listed and can't become the current settings or start sessions.",
  "agent.releases.unreadableActive":
    "The current settings {release} can't be read by this version, so sessions can't start. Upgrade to a newer version than this one, or use other settings from the change history.",
  "release.copyId": "Copy settings ID",
  "newSession.releaseUnreadable":
    "The session couldn't start because this version can't read settings {release}. Upgrade to a newer version than this one, or use other settings from the change history.",
  "agent.releases.active": "Current",
  "agent.releases.byUnknown": "Author not recorded",
  "agent.releases.changesFirst": "First settings",
  "agent.releases.changesNone": "Same as the previous settings",
  "agent.releases.changesSummary": "Changed: {areas}",
  "agent.releases.changesTitle": "What changed in {release}",
  "agent.releases.changesAgainst":
    "Compared with the previous settings {previous} · {by} · {at}",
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
  "diff.caption": "{before} → {after}",
  "diff.added": "Added: ",
  "diff.removed": "Removed: ",
  "diff.same": "Both versions have the same card.",

  "agent.rollback.connection": "Model connection: {connection}",
  "agent.releases.field.connection": "Model connection",
  "agent.releases.absent.workspaceRepositories":
    "Every repository the workspace allows",
};

export const agentReleasesJa: Record<keyof typeof agentReleasesKo, string> = {
  "agent.releases.preview": "テスト",
  "agent.releases.previewFor": "テスト: {release}",
  "agent.releaseLabel": "{release} · {connection}",
  "agent.versionLabel": "バージョン {version}",
  "agent.versionShort": "v{version}",
  "agent.releases.title": "変更履歴",
  "agent.releases.auto":
    "接続やカードを変更して保存するたびに、その設定がここに残ります。",
  "agent.releases.colVersion": "バージョン",
  "agent.releases.colStatus": "状態",
  "agent.releases.colBy": "作成者",
  "agent.releases.colActivated": "使用期間",
  "agent.releases.activePeriod": "{from}〜{to}",
  "agent.releases.noteNone": "—",
  "agent.releases.instructionsTruncated":
    "指示が4KBを超えるため、会話の判断には先頭部分だけを使います。判断に使うルールはファイルの先頭に置いてください。",
  "agent.releases.instructionsLong":
    "指示ファイルが{length}文字で、{warn}文字を超えています。指示は実行のたびにモデルに渡るため、長いと実行ごとの費用が増え、性能にも影響します。この設定とセッションは止めません。",
  "agent.releases.instructionsReadFailed":
    "リポジトリの指示ファイルを読めなかったため、会話の判断は固定の基準だけを使います。設定を変更して保存すると読み直します。",
  "agent.releases.instructionsRefused":
    "リポジトリの指示ファイルを使えません（{size} KiB を超えるファイル、リポジトリ外を指すリンクなど）。会話の判断は固定の基準だけを使い、ファイルがこのままならセッションも始まりません。",
  "agent.releases.colActions": "操作",
  "agent.releases.previous": "以前",
  "agent.releases.never": "未使用",
  "agent.releases.byMember": "メンバー",
  "agent.releases.emptyBody":
    "接続やカードの変更を保存すると、保存した設定がここに表示されます。",
  "agent.releases.access": "アクセスの変更",
  "agent.releases.accessNoRelease":
    "リポジトリと GitHub 設定の変更です。新しいバージョンは作成しません。",
  "agent.releases.accessNoReleaseMcp": "新しいバージョンは作成しません。",
  "agent.releases.rollback": "この設定に戻す",
  "agent.releases.rollbackFor": "{release}の設定に戻す",
  "agent.releases.rollingBack": "戻しています…",
  "agent.releases.turnOn": "この設定を使う",
  "agent.releases.turnOnFor": "{release}の設定を使う",
  "agent.releases.turningOn": "切り替えています…",
  "agent.rollback.title": "{release}の設定に戻しますか？",
  "agent.turnOn.title": "{release}の設定を使いますか？",
  "agent.rollback.content":
    "新しいセッションはすぐに、進行中のセッションは次のターンから、この設定のモデル・指示・ツールを使います。",
  "agent.rollback.settingsKept": "リポジトリと GitHub の設定は現在のままです。",
  "agent.rollback.mayRefuse":
    "接続が無効、モデルが接続から外れた、または資格情報が未接続の場合は拒否され、現在の設定が維持されます。",
  "agent.rollback.kept": "戻していません。現在の設定が維持されます。",
  "agent.rollback.unknown":
    "{release}の設定に戻したか確認できませんでした。応答を受け取れず、状態も再読み込みできませんでした。変更履歴で現在の設定を確認してください。",
  "agent.rollback.movedMeanwhile":
    "{release}の設定に戻したか確認できませんでした。応答を受け取れず、その間に現在の設定が別の設定に変わりました。変更履歴で現在の設定を確認してください。",
  "agent.rolledBack": "{release}の設定に戻しました。",
  "agent.turnedOn": "{release}の設定を使い始めました。",
  "agent.turnedOn.unchecked":
    "{release}の設定を使い始めました。設定を読み直せなかったため、結果は確認できていません。",
  "agent.rolledBack.unchecked":
    "{release}の設定に戻しました。設定を読み直せなかったため、結果は確認できていません。",
  "agent.releases.empty": "保存した設定はまだありません。",
  "agent.releases.unreadable":
    "このバージョンでは読み取れない設定 {release} があります。より新しいバージョンが保存した設定のため一覧に表示されず、現在の設定にすることもセッションの開始もできません。",
  "agent.releases.unreadableActive":
    "現在の設定 {release} をこのバージョンでは読み取れないため、セッションを開始できません。このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください。",
  "release.copyId": "設定 ID をコピー",
  "newSession.releaseUnreadable":
    "このバージョンでは設定 {release} を読み取れないため、セッションを開始できませんでした。このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください。",
  "agent.releases.active": "現在の設定",
  "agent.releases.byUnknown": "作成者の記録なし",
  "agent.releases.changesFirst": "最初の設定",
  "agent.releases.changesNone": "直前の設定と同じ",
  "agent.releases.changesSummary": "変更: {areas}",
  "agent.releases.changesTitle": "{release}の変更内容",
  "agent.releases.changesAgainst":
    "直前の設定 {previous} との比較 · {by} · {at}",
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
  "diff.caption": "{before} → {after}",
  "diff.added": "追加: ",
  "diff.removed": "削除: ",
  "diff.same": "2 つのバージョンのカードは同じです。",

  "agent.rollback.connection": "モデル接続: {connection}",
  "agent.releases.field.connection": "モデル接続",
  "agent.releases.absent.workspaceRepositories":
    "ワークスペースが許可するすべてのリポジトリ",
};

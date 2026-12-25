export const agentReleasesKo = {
  "agent.releaseLabel": "{release} · {connection}",
  "agent.releases.title": "변경 이력",
  "agent.releases.auto":
    "에이전트가 쓴 설정이 여기에 남습니다. 지금 설정이 아닌 줄은 그 설정으로 되돌릴 수 있습니다.",
  "agent.releases.colWhen": "언제",
  "agent.releases.colBy": "누가",
  "agent.releases.colWhat": "무엇",
  "agent.releases.instructionsTruncated":
    "지침이 4KB를 넘어 앞부분만 대화 판단에 씁니다. 판단에 쓸 규칙은 파일 앞쪽에 두세요.",
  "agent.releases.instructionsLong":
    "지침 파일이 {length}자로 {warn}자를 넘습니다. 지침은 실행마다 모델에 들어가므로, 길면 실행마다 비용이 늘고 성능에 영향이 있습니다. 이 설정과 세션은 막지 않습니다.",
  "agent.releases.instructionsSecret":
    "비밀처럼 보이는 줄이 있습니다({file} {lines}번째 줄). 비밀은 연결 설정에 넣으세요.",
  "agent.releases.instructionsReadFailed":
    "저장소의 지침 파일을 읽지 못해 대화 판단은 고정 기준만 씁니다. 설정을 바꿔 저장하면 다시 읽습니다.",
  "agent.releases.instructionsRefused":
    "저장소의 지침 파일을 쓸 수 없습니다({size} KiB를 넘는 파일, 저장소 밖을 가리키는 링크 등). 대화 판단은 고정 기준만 쓰고, 파일이 그대로면 세션도 시작하지 않습니다.",
  "agent.releases.colActions": "되돌리기",
  "agent.releases.byMember": "구성원",
  "agent.releases.emptyBody": "저장한 설정을 쓰기 시작하면 여기에 남습니다.",
  "agent.releases.accessKept": "되돌리기에 들지 않음",
  "agent.releases.rollback": "이 설정으로 되돌리기",
  "agent.releases.rollbackFor": "{release}의 설정으로 되돌리기",
  "agent.releases.rollingBack": "되돌리는 중…",
  "agent.rollback.title": "{release}의 설정으로 되돌릴까요?",
  "agent.rollback.content":
    "새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정의 모델·지시·도구를 씁니다.",
  "agent.rollback.settingsKept":
    "저장소, GitHub, MCP 서버는 지금 그대로입니다.",
  "agent.rollback.mayRefuse":
    "연결이 꺼졌거나 그 모델이 연결에서 빠졌으면 거절되고 지금 설정이 유지됩니다.",
  "agent.rollback.kept": "되돌리지 않았습니다. 지금 설정이 유지됩니다.",
  "agent.rollback.unknown":
    "{release}의 설정으로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고 상태도 다시 읽지 못했습니다. 변경 이력에서 지금 설정을 확인하세요.",
  "agent.rollback.movedMeanwhile":
    "{release}의 설정으로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고, 그 사이 지금 설정이 다른 설정으로 바뀌었습니다. 변경 이력에서 지금 설정을 확인하세요.",
  "agent.rolledBack": "{release}의 설정으로 되돌렸습니다.",
  "agent.rolledBack.unchecked":
    "{release}의 설정으로 되돌렸습니다. 되돌린 뒤 설정을 다시 읽지 못해 결과는 확인하지 못했습니다.",
  "agent.releases.empty": "아직 쓴 설정이 없습니다.",
  "agent.releases.unreadable":
    "이 판이 읽을 수 없는 설정 {release}가 있습니다. 더 새 판이 저장한 설정이라 목록에 보이지 않고, 지금 설정으로 쓰거나 세션을 시작할 수 없습니다.",
  "agent.releases.unreadableActive":
    "지금 설정 {release}를 이 판이 읽을 수 없어 세션을 시작할 수 없습니다. 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요.",
  "release.copyId": "설정 ID 복사",
  "newSession.releaseUnreadable":
    "설정 {release}를 이 판이 읽을 수 없어 세션을 시작하지 못했습니다. 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요.",
  "agent.releases.active": "지금 쓰는 설정",
  "agent.releases.byUnknown": "작성자 정보 없음",
  "agent.releases.changesFirst": "첫 설정",
  "agent.releases.changesNone": "직전 설정과 같음",
  "agent.releases.changesSummary": "바뀐 것: {areas}",
  "agent.releases.changesTitle": "{release}에서 바뀐 것",
  "agent.releases.changesAgainst": "직전 설정 {previous}와 비교 · {by} · {at}",
  "agent.releases.area.repositories": "허용 저장소",
  "agent.releases.area.model": "모델",
  "agent.releases.area.instructions": "에이전트 지침",
  "agent.releases.area.tools": "도구·MCP",
  "agent.releases.area.settings": "설정 값",
  "agent.releases.area.secrets": "자격 증명",
  "agent.releases.field.repositories": "허용 저장소",
  "agent.releases.field.model": "모델",
  "agent.releases.field.tools": "쓸 수 있는 도구",
  "agent.releases.field.toolPolicy": "도구별 정책",
  "agent.releases.field.actionsAllow": "허용한 워크플로",
  "agent.releases.field.rules": "규칙",
  "agent.releases.field.language": "답변 언어",
  "agent.releases.field.card": "그 밖의 설정",
  "agent.releases.field.permissionMode": "도구 호출을 스스로 판단해 허용",
  "agent.releases.field.providerKind": "모델 연결의 종류",
  "agent.releases.field.providerEndpoint": "모델 연결의 주소",
  "agent.releases.field.runtime": "실행 엔진",
  "agent.releases.field.repositoryFile": "저장소의 지침 파일 읽기",
  "agent.releases.field.builtinPolicy": "기본 도구를 부를 때",
  "agent.releases.field.mcpPolicy": "MCP 도구를 부를 때",
  "agent.releases.field.credential": "연결에 쓰는 자격 증명",
  "agent.releases.policy.allow": "허용",
  "agent.releases.policy.ask": "묻기",
  "agent.releases.policy.deny": "막기",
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
  "diff.same": "두 설정의 글이 같습니다.",

  "agent.releases.field.connection": "모델 연결",
  "agent.releases.absent.workspaceRepositories":
    "워크스페이스가 허용하는 저장소 전체",
};

export const agentReleasesEn: Record<keyof typeof agentReleasesKo, string> = {
  "agent.releaseLabel": "{release} · {connection}",
  "agent.releases.title": "Change history",
  "agent.releases.auto":
    "Settings the agent has run on are kept here. You can go back to the settings of any row that is not the current one.",
  "agent.releases.colWhen": "When",
  "agent.releases.colBy": "Who",
  "agent.releases.colWhat": "What",
  "agent.releases.instructionsTruncated":
    "The instructions are over 4 KB, so conversation judgments use only their start. Put the rules judgments need near the top of the file.",
  "agent.releases.instructionsLong":
    "The instruction file is {length} characters, over {warn}. It goes to the model on every run, so a long file costs more on every run and affects performance. These settings and their sessions are not blocked.",
  "agent.releases.instructionsSecret":
    "{file} has lines that look like secrets (line {lines}). Put secrets in the connection settings.",
  "agent.releases.instructionsReadFailed":
    "The repository's instruction file could not be read, so conversation judgments use the fixed criteria only. Saving a change to the settings reads it again.",
  "agent.releases.instructionsRefused":
    "The repository's instruction file cannot be used (a file over {size} KiB, a link out of the repository, and the like). Conversation judgments use the fixed criteria only, and while the file stays so, sessions do not start either.",
  "agent.releases.colActions": "Go back",
  "agent.releases.byMember": "A member",
  "agent.releases.emptyBody":
    "Saved settings appear here once the agent starts using them.",
  "agent.releases.accessKept": "Not part of a rollback",
  "agent.releases.rollback": "Go back to these settings",
  "agent.releases.rollbackFor": "Go back to the settings of {release}",
  "agent.releases.rollingBack": "Going back…",
  "agent.rollback.title": "Go back to the settings of {release}?",
  "agent.rollback.content":
    "New sessions use these settings' model, instructions and tools at once, and sessions under way from their next turn.",
  "agent.rollback.settingsKept":
    "Repositories, GitHub and MCP servers stay as they are.",
  "agent.rollback.mayRefuse":
    "A disabled connection or a model taken off it refuses the rollback and the current settings stay.",
  "agent.rollback.kept": "Nothing was rolled back. The current settings stay.",
  "agent.rollback.unknown":
    "Could not confirm whether it went back to the settings of {release}. No answer came back and the state could not be read again. Check the current settings in the change history.",
  "agent.rollback.movedMeanwhile":
    "Could not confirm whether it went back to the settings of {release}. No answer came back, and the current settings have changed to other settings since. Check the current settings in the change history.",
  "agent.rolledBack": "Went back to the settings of {release}.",
  "agent.rolledBack.unchecked":
    "Went back to the settings of {release}. The settings could not be read again, so the result is not checked.",
  "agent.releases.empty": "No settings used yet.",
  "agent.releases.unreadable":
    "Settings {release} can't be read by this version. A newer version saved them, so they aren't listed and can't become the current settings or start sessions.",
  "agent.releases.unreadableActive":
    "The current settings {release} can't be read by this version, so sessions can't start. Upgrade to a newer version than this one, or use other settings from the change history.",
  "release.copyId": "Copy settings ID",
  "newSession.releaseUnreadable":
    "The session couldn't start because this version can't read settings {release}. Upgrade to a newer version than this one, or use other settings from the change history.",
  "agent.releases.active": "In use now",
  "agent.releases.byUnknown": "Author not recorded",
  "agent.releases.changesFirst": "First settings",
  "agent.releases.changesNone": "Same as the previous settings",
  "agent.releases.changesSummary": "Changed: {areas}",
  "agent.releases.changesTitle": "What changed in {release}",
  "agent.releases.changesAgainst":
    "Compared with the previous settings {previous} · {by} · {at}",
  "agent.releases.area.repositories": "Allowed repositories",
  "agent.releases.area.model": "Model",
  "agent.releases.area.instructions": "Agent instructions",
  "agent.releases.area.tools": "Tools and MCP",
  "agent.releases.area.settings": "Settings",
  "agent.releases.area.secrets": "Credentials",
  "agent.releases.field.repositories": "Allowed repositories",
  "agent.releases.field.model": "Model",
  "agent.releases.field.tools": "Available tools",
  "agent.releases.field.toolPolicy": "Per-tool policy",
  "agent.releases.field.actionsAllow": "Allowed workflows",
  "agent.releases.field.rules": "Rules",
  "agent.releases.field.language": "Reply language",
  "agent.releases.field.card": "Other settings",
  "agent.releases.field.permissionMode":
    "Allows tool calls by its own judgment",
  "agent.releases.field.providerKind": "Kind of model connection",
  "agent.releases.field.providerEndpoint": "Model connection's address",
  "agent.releases.field.runtime": "Engine",
  "agent.releases.field.repositoryFile":
    "Reads the repository's instruction file",
  "agent.releases.field.builtinPolicy": "When it calls a built-in tool",
  "agent.releases.field.mcpPolicy": "When it calls an MCP tool",
  "agent.releases.field.credential": "Credential of a connection",
  "agent.releases.policy.allow": "Allow",
  "agent.releases.policy.ask": "Ask",
  "agent.releases.policy.deny": "Block",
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
  "diff.same": "Both settings have the same text.",

  "agent.releases.field.connection": "Model connection",
  "agent.releases.absent.workspaceRepositories":
    "Every repository the workspace allows",
};

export const agentReleasesJa: Record<keyof typeof agentReleasesKo, string> = {
  "agent.releaseLabel": "{release} · {connection}",
  "agent.releases.title": "変更履歴",
  "agent.releases.auto":
    "エージェントが使った設定がここに残ります。現在の設定でない行は、その設定に戻せます。",
  "agent.releases.colWhen": "日時",
  "agent.releases.colBy": "変更した人",
  "agent.releases.colWhat": "内容",
  "agent.releases.instructionsTruncated":
    "指示が4KBを超えるため、会話の判断には先頭部分だけを使います。判断に使うルールはファイルの先頭に置いてください。",
  "agent.releases.instructionsLong":
    "指示ファイルが{length}文字で、{warn}文字を超えています。指示は実行のたびにモデルに渡るため、長いと実行ごとの費用が増え、性能にも影響します。この設定とセッションは止めません。",
  "agent.releases.instructionsSecret":
    "秘密に見える行があります（{file} の{lines}行目）。秘密は接続設定に入れてください。",
  "agent.releases.instructionsReadFailed":
    "リポジトリの指示ファイルを読めなかったため、会話の判断は固定の基準だけを使います。設定を変更して保存すると読み直します。",
  "agent.releases.instructionsRefused":
    "リポジトリの指示ファイルを使えません（{size} KiB を超えるファイル、リポジトリ外を指すリンクなど）。会話の判断は固定の基準だけを使い、ファイルがこのままならセッションも始まりません。",
  "agent.releases.colActions": "元に戻す",
  "agent.releases.byMember": "メンバー",
  "agent.releases.emptyBody":
    "保存した設定を使い始めると、ここに表示されます。",
  "agent.releases.accessKept": "元に戻す対象外",
  "agent.releases.rollback": "この設定に戻す",
  "agent.releases.rollbackFor": "{release}の設定に戻す",
  "agent.releases.rollingBack": "戻しています…",
  "agent.rollback.title": "{release}の設定に戻しますか？",
  "agent.rollback.content":
    "新しいセッションはすぐに、未完了のセッションは次のターンから、この設定のモデル・指示・ツールを使います。",
  "agent.rollback.settingsKept":
    "リポジトリ、GitHub、MCP サーバーは今のままです。",
  "agent.rollback.mayRefuse":
    "接続が無効、またはモデルが接続から外れた場合は拒否され、現在の設定が維持されます。",
  "agent.rollback.kept": "戻していません。現在の設定が維持されます。",
  "agent.rollback.unknown":
    "{release}の設定に戻したか確認できませんでした。応答を受け取れず、状態も再読み込みできませんでした。変更履歴で現在の設定を確認してください。",
  "agent.rollback.movedMeanwhile":
    "{release}の設定に戻したか確認できませんでした。応答を受け取れず、その間に現在の設定が別の設定に変わりました。変更履歴で現在の設定を確認してください。",
  "agent.rolledBack": "{release}の設定に戻しました。",
  "agent.rolledBack.unchecked":
    "{release}の設定に戻しました。設定を読み直せなかったため、結果は確認できていません。",
  "agent.releases.empty": "使った設定はまだありません。",
  "agent.releases.unreadable":
    "このバージョンでは読み取れない設定 {release} があります。より新しいバージョンが保存した設定のため一覧に表示されず、現在の設定にすることもセッションの開始もできません。",
  "agent.releases.unreadableActive":
    "現在の設定 {release} をこのバージョンでは読み取れないため、セッションを開始できません。このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください。",
  "release.copyId": "設定 ID をコピー",
  "newSession.releaseUnreadable":
    "このバージョンでは設定 {release} を読み取れないため、セッションを開始できませんでした。このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください。",
  "agent.releases.active": "今使っている設定",
  "agent.releases.byUnknown": "作成者の記録なし",
  "agent.releases.changesFirst": "最初の設定",
  "agent.releases.changesNone": "直前の設定と同じ",
  "agent.releases.changesSummary": "変更: {areas}",
  "agent.releases.changesTitle": "{release}の変更内容",
  "agent.releases.changesAgainst":
    "直前の設定 {previous} との比較 · {by} · {at}",
  "agent.releases.area.repositories": "許可リポジトリ",
  "agent.releases.area.model": "モデル",
  "agent.releases.area.instructions": "エージェントへの指示",
  "agent.releases.area.tools": "ツール・MCP",
  "agent.releases.area.settings": "設定値",
  "agent.releases.area.secrets": "認証情報",
  "agent.releases.field.repositories": "許可リポジトリ",
  "agent.releases.field.model": "モデル",
  "agent.releases.field.tools": "使えるツール",
  "agent.releases.field.toolPolicy": "ツールごとのポリシー",
  "agent.releases.field.actionsAllow": "許可したワークフロー",
  "agent.releases.field.rules": "ルール",
  "agent.releases.field.language": "回答言語",
  "agent.releases.field.card": "その他の設定",
  "agent.releases.field.permissionMode": "ツールの呼び出しを自ら判断して許可",
  "agent.releases.field.providerKind": "モデル接続の種類",
  "agent.releases.field.providerEndpoint": "モデル接続のアドレス",
  "agent.releases.field.runtime": "実行エンジン",
  "agent.releases.field.repositoryFile": "リポジトリの指示ファイルを読む",
  "agent.releases.field.builtinPolicy": "基本ツールを呼び出すとき",
  "agent.releases.field.mcpPolicy": "MCP ツールを呼び出すとき",
  "agent.releases.field.credential": "接続に使う認証情報",
  "agent.releases.policy.allow": "許可",
  "agent.releases.policy.ask": "確認",
  "agent.releases.policy.deny": "拒否",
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
  "diff.same": "2 つの設定の文章は同じです。",

  "agent.releases.field.connection": "モデル接続",
  "agent.releases.absent.workspaceRepositories":
    "ワークスペースが許可するすべてのリポジトリ",
};

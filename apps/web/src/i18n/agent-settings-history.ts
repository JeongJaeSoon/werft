export const agentSettingsHistoryKo = {
  "agent.settingsLabel": "{settings} · {connection}",
  "agent.settingsHistory.title": "변경 이력",
  "agent.settingsHistory.auto":
    "에이전트가 쓴 설정이 여기에 남습니다. 지금 설정이 아닌 줄은 그 설정으로 되돌릴 수 있습니다.",
  "agent.settingsHistory.colWhen": "저장 시각",
  "agent.settingsHistory.colBy": "만든 사람",
  "agent.settingsHistory.colWhat": "바뀐 것",
  "agent.settingsHistory.instructionsTruncated":
    "지침이 4KB를 넘어 앞부분만 대화 판단에 씁니다. 판단에 쓸 규칙은 파일 앞쪽에 두세요.",
  "agent.settingsHistory.instructionsLong":
    "지침 파일이 {length}자로 {warn}자를 넘습니다. 지침은 실행마다 모델에 들어가므로, 길면 실행마다 비용이 늘고 성능에 영향이 있습니다. 이 설정과 세션은 막지 않습니다.",
  "agent.settingsHistory.instructionsSecret":
    "비밀처럼 보이는 줄이 있습니다({file} {lines}번째 줄). 비밀은 연결 설정에 넣으세요.",
  "agent.settingsHistory.instructionsReadFailed":
    "저장소의 지침 파일을 읽지 못해 대화 판단은 고정 기준만 씁니다. 설정을 바꿔 저장하면 다시 읽습니다.",
  "agent.settingsHistory.instructionsRefused":
    "저장소의 지침 파일을 쓸 수 없습니다({size} KiB를 넘는 파일, 저장소 밖을 가리키는 링크 등). 대화 판단은 고정 기준만 쓰고, 파일이 그대로면 세션도 시작하지 않습니다.",
  "agent.settingsHistory.colActions": "되돌리기",
  "agent.settingsHistory.byMember": "구성원",
  "agent.settingsHistory.emptyBody":
    "저장한 설정을 쓰기 시작하면 여기에 남습니다.",
  "agent.settingsHistory.accessKept": "되돌리기에 들지 않음",
  "agent.settingsHistory.rollback": "이 설정으로 되돌리기",
  "agent.settingsHistory.rollbackFor": "{settings}의 설정으로 되돌리기",
  "agent.settingsHistory.rollingBack": "되돌리는 중…",
  "agent.rollback.title": "{settings}의 설정으로 되돌릴까요?",
  "agent.rollback.content":
    "새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정의 모델·지시·도구를 씁니다.",
  "agent.rollback.settingsKept":
    "저장소, GitHub, MCP 서버는 지금 그대로입니다.",
  "agent.rollback.mayRefuse":
    "연결이 꺼졌거나 그 모델이 연결에서 빠졌으면 거절되고 지금 설정이 유지됩니다.",
  "agent.rollback.kept": "되돌리지 않았습니다. 지금 설정이 유지됩니다.",
  "agent.rollback.unknown":
    "{settings}의 설정으로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고 상태도 다시 읽지 못했습니다. 변경 이력에서 지금 설정을 확인하세요.",
  "agent.rollback.movedMeanwhile":
    "{settings}의 설정으로 되돌렸는지 확인하지 못했습니다. 응답을 받지 못했고, 그 사이 지금 설정이 다른 설정으로 바뀌었습니다. 변경 이력에서 지금 설정을 확인하세요.",
  "agent.rolledBack": "{settings}의 설정으로 되돌렸습니다.",
  "agent.rolledBack.unchecked":
    "{settings}의 설정으로 되돌렸습니다. 되돌린 뒤 설정을 다시 읽지 못해 결과는 확인하지 못했습니다.",
  "agent.settingsHistory.empty": "아직 쓴 설정이 없습니다.",
  "agent.settingsHistory.unreadable":
    "이 판이 읽을 수 없는 설정({settings})이 있습니다. 더 새 판이 저장한 설정이라 목록에 보이지 않고, 지금 설정으로 쓰거나 세션을 시작할 수 없습니다.",
  "agent.settingsHistory.unreadableActive":
    "지금 설정({settings})을 이 판이 읽을 수 없어 세션을 시작할 수 없습니다. 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요.",
  "agent.settingsId.copy": "설정 ID 복사",
  "newSession.settingsUnreadable":
    "설정({settings})을 이 판이 읽을 수 없어 세션을 시작하지 못했습니다. 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요.",
  "agent.settingsHistory.active": "지금 쓰는 설정",
  "agent.settingsHistory.byUnknown": "작성자 정보 없음",
  "agent.settingsHistory.changesFirst": "첫 설정",
  "agent.settingsHistory.changesNone": "직전 설정과 같음",
  "agent.settingsHistory.changesSummary": "바뀐 것: {areas}",
  "agent.settingsHistory.changesTitle": "{settings}에서 바뀐 것",
  "agent.settingsHistory.changesAgainst":
    "직전 설정({previous})과 비교 · {by} · {at}",
  "agent.settingsHistory.area.repositories": "허용 저장소",
  "agent.settingsHistory.area.model": "모델",
  "agent.settingsHistory.area.instructions": "에이전트 지침",
  "agent.settingsHistory.area.tools": "도구·MCP",
  "agent.settingsHistory.area.settings": "설정 값",
  "agent.settingsHistory.area.secrets": "자격 증명",
  "agent.settingsHistory.field.repositories": "허용 저장소",
  "agent.settingsHistory.field.model": "모델",
  "agent.settingsHistory.field.tools": "쓸 수 있는 도구",
  "agent.settingsHistory.field.toolPolicy": "도구별 정책",
  "agent.settingsHistory.field.actionsAllow": "허용한 워크플로",
  "agent.settingsHistory.field.rules": "규칙",
  "agent.settingsHistory.field.language": "답변 언어",
  "agent.settingsHistory.field.card": "그 밖의 설정",
  "agent.settingsHistory.field.permissionMode":
    "도구 호출을 스스로 판단해 허용",
  "agent.settingsHistory.field.providerKind": "모델 연결의 종류",
  "agent.settingsHistory.field.providerEndpoint": "모델 연결의 주소",
  "agent.settingsHistory.field.runtime": "실행 엔진",
  "agent.settingsHistory.field.repositoryFile": "저장소의 지침 파일 읽기",
  "agent.settingsHistory.field.builtinPolicy": "기본 도구를 부를 때",
  "agent.settingsHistory.field.mcpPolicy": "MCP 도구를 부를 때",
  "agent.settingsHistory.field.credential": "연결에 쓰는 자격 증명",
  "agent.settingsHistory.policy.allow": "허용",
  "agent.settingsHistory.policy.ask": "묻기",
  "agent.settingsHistory.policy.deny": "막기",
  "agent.settingsHistory.absent.none": "없음",
  "agent.settingsHistory.added": "+ {item}",
  "agent.settingsHistory.removed": "− {item}",
  "agent.settingsHistory.valueChange": "{before} → {after}",
  "agent.settingsHistory.changed": "변경됨",
  "agent.settingsHistory.changesClose": "닫기",
  "agent.settingsHistory.secretsHidden":
    "자격 증명은 값을 보이지 않고 바뀐 것만 알립니다.",
  "diff.caption": "{before} → {after}",
  "diff.added": "추가: ",
  "diff.removed": "삭제: ",
  "diff.same": "두 설정의 글이 같습니다.",

  "agent.settingsHistory.field.connection": "모델 연결",
  "agent.settingsHistory.absent.workspaceRepositories":
    "워크스페이스가 허용하는 저장소 전체",
};

export const agentSettingsHistoryEn: Record<
  keyof typeof agentSettingsHistoryKo,
  string
> = {
  "agent.settingsLabel": "{settings} · {connection}",
  "agent.settingsHistory.title": "Change history",
  "agent.settingsHistory.auto":
    "Settings the agent has run on are kept here. You can go back to the settings of any row that is not the current one.",
  "agent.settingsHistory.colWhen": "Saved",
  "agent.settingsHistory.colBy": "Saved by",
  "agent.settingsHistory.colWhat": "Changed",
  "agent.settingsHistory.instructionsTruncated":
    "The instructions are over 4 KB, so conversation judgments use only their start. Put the rules judgments need near the top of the file.",
  "agent.settingsHistory.instructionsLong":
    "The instruction file is {length} characters, over {warn}. It goes to the model on every run, so a long file costs more on every run and affects performance. These settings and their sessions are not blocked.",
  "agent.settingsHistory.instructionsSecret":
    "{file} has lines that look like secrets (line {lines}). Put secrets in the connection settings.",
  "agent.settingsHistory.instructionsReadFailed":
    "The repository's instruction file could not be read, so conversation judgments use the fixed criteria only. Saving a change to the settings reads it again.",
  "agent.settingsHistory.instructionsRefused":
    "The repository's instruction file cannot be used (a file over {size} KiB, a link out of the repository, and the like). Conversation judgments use the fixed criteria only, and while the file stays so, sessions do not start either.",
  "agent.settingsHistory.colActions": "Go back",
  "agent.settingsHistory.byMember": "A member",
  "agent.settingsHistory.emptyBody":
    "Saved settings appear here once the agent starts using them.",
  "agent.settingsHistory.accessKept": "Not part of a rollback",
  "agent.settingsHistory.rollback": "Go back to these settings",
  "agent.settingsHistory.rollbackFor": "Go back to the settings of {settings}",
  "agent.settingsHistory.rollingBack": "Going back…",
  "agent.rollback.title": "Go back to the settings of {settings}?",
  "agent.rollback.content":
    "New sessions use these settings' model, instructions and tools at once, and sessions under way from their next turn.",
  "agent.rollback.settingsKept":
    "Repositories, GitHub and MCP servers stay as they are.",
  "agent.rollback.mayRefuse":
    "A disabled connection or a model taken off it refuses the rollback and the current settings stay.",
  "agent.rollback.kept": "Nothing was rolled back. The current settings stay.",
  "agent.rollback.unknown":
    "Could not confirm whether it went back to the settings of {settings}. No answer came back and the state could not be read again. Check the current settings in the change history.",
  "agent.rollback.movedMeanwhile":
    "Could not confirm whether it went back to the settings of {settings}. No answer came back, and the current settings have changed to other settings since. Check the current settings in the change history.",
  "agent.rolledBack": "Went back to the settings of {settings}.",
  "agent.rolledBack.unchecked":
    "Went back to the settings of {settings}. The settings could not be read again, so the result is not checked.",
  "agent.settingsHistory.empty": "No settings used yet.",
  "agent.settingsHistory.unreadable":
    "Settings {settings} can't be read by this version. A newer version saved them, so they aren't listed and can't become the current settings or start sessions.",
  "agent.settingsHistory.unreadableActive":
    "The current settings {settings} can't be read by this version, so sessions can't start. Upgrade to a newer version than this one, or use other settings from the change history.",
  "agent.settingsId.copy": "Copy settings ID",
  "newSession.settingsUnreadable":
    "The session couldn't start because this version can't read settings {settings}. Upgrade to a newer version than this one, or use other settings from the change history.",
  "agent.settingsHistory.active": "In use now",
  "agent.settingsHistory.byUnknown": "Author not recorded",
  "agent.settingsHistory.changesFirst": "First settings",
  "agent.settingsHistory.changesNone": "Same as the previous settings",
  "agent.settingsHistory.changesSummary": "Changed: {areas}",
  "agent.settingsHistory.changesTitle": "What changed in {settings}",
  "agent.settingsHistory.changesAgainst":
    "Compared with the previous settings {previous} · {by} · {at}",
  "agent.settingsHistory.area.repositories": "Allowed repositories",
  "agent.settingsHistory.area.model": "Model",
  "agent.settingsHistory.area.instructions": "Agent instructions",
  "agent.settingsHistory.area.tools": "Tools and MCP",
  "agent.settingsHistory.area.settings": "Settings",
  "agent.settingsHistory.area.secrets": "Credentials",
  "agent.settingsHistory.field.repositories": "Allowed repositories",
  "agent.settingsHistory.field.model": "Model",
  "agent.settingsHistory.field.tools": "Available tools",
  "agent.settingsHistory.field.toolPolicy": "Per-tool policy",
  "agent.settingsHistory.field.actionsAllow": "Allowed workflows",
  "agent.settingsHistory.field.rules": "Rules",
  "agent.settingsHistory.field.language": "Reply language",
  "agent.settingsHistory.field.card": "Other settings",
  "agent.settingsHistory.field.permissionMode":
    "Allows tool calls by its own judgment",
  "agent.settingsHistory.field.providerKind": "Kind of model connection",
  "agent.settingsHistory.field.providerEndpoint": "Model connection's address",
  "agent.settingsHistory.field.runtime": "Engine",
  "agent.settingsHistory.field.repositoryFile":
    "Reads the repository's instruction file",
  "agent.settingsHistory.field.builtinPolicy": "When it calls a built-in tool",
  "agent.settingsHistory.field.mcpPolicy": "When it calls an MCP tool",
  "agent.settingsHistory.field.credential": "Credential of a connection",
  "agent.settingsHistory.policy.allow": "Allow",
  "agent.settingsHistory.policy.ask": "Ask",
  "agent.settingsHistory.policy.deny": "Block",
  "agent.settingsHistory.absent.none": "None",
  "agent.settingsHistory.added": "+ {item}",
  "agent.settingsHistory.removed": "− {item}",
  "agent.settingsHistory.valueChange": "{before} → {after}",
  "agent.settingsHistory.changed": "Changed",
  "agent.settingsHistory.changesClose": "Close",
  "agent.settingsHistory.secretsHidden":
    "Credentials show only that they changed, never their values.",
  "diff.caption": "{before} → {after}",
  "diff.added": "Added: ",
  "diff.removed": "Removed: ",
  "diff.same": "Both settings have the same text.",

  "agent.settingsHistory.field.connection": "Model connection",
  "agent.settingsHistory.absent.workspaceRepositories":
    "Every repository the workspace allows",
};

export const agentSettingsHistoryJa: Record<
  keyof typeof agentSettingsHistoryKo,
  string
> = {
  "agent.settingsLabel": "{settings} · {connection}",
  "agent.settingsHistory.title": "変更履歴",
  "agent.settingsHistory.auto":
    "エージェントが使った設定がここに残ります。現在の設定でない行は、その設定に戻せます。",
  "agent.settingsHistory.colWhen": "保存日時",
  "agent.settingsHistory.colBy": "保存した人",
  "agent.settingsHistory.colWhat": "変更点",
  "agent.settingsHistory.instructionsTruncated":
    "指示が4KBを超えるため、会話の判断には先頭部分だけを使います。判断に使うルールはファイルの先頭に置いてください。",
  "agent.settingsHistory.instructionsLong":
    "指示ファイルが{length}文字で、{warn}文字を超えています。指示は実行のたびにモデルに渡るため、長いと実行ごとの費用が増え、性能にも影響します。この設定とセッションは止めません。",
  "agent.settingsHistory.instructionsSecret":
    "秘密に見える行があります（{file} の{lines}行目）。秘密は接続設定に入れてください。",
  "agent.settingsHistory.instructionsReadFailed":
    "リポジトリの指示ファイルを読めなかったため、会話の判断は固定の基準だけを使います。設定を変更して保存すると読み直します。",
  "agent.settingsHistory.instructionsRefused":
    "リポジトリの指示ファイルを使えません（{size} KiB を超えるファイル、リポジトリ外を指すリンクなど）。会話の判断は固定の基準だけを使い、ファイルがこのままならセッションも始まりません。",
  "agent.settingsHistory.colActions": "元に戻す",
  "agent.settingsHistory.byMember": "メンバー",
  "agent.settingsHistory.emptyBody":
    "保存した設定を使い始めると、ここに表示されます。",
  "agent.settingsHistory.accessKept": "元に戻す対象外",
  "agent.settingsHistory.rollback": "この設定に戻す",
  "agent.settingsHistory.rollbackFor": "{settings}の設定に戻す",
  "agent.settingsHistory.rollingBack": "戻しています…",
  "agent.rollback.title": "{settings}の設定に戻しますか？",
  "agent.rollback.content":
    "新しいセッションはすぐに、未完了のセッションは次のターンから、この設定のモデル・指示・ツールを使います。",
  "agent.rollback.settingsKept":
    "リポジトリ、GitHub、MCP サーバーは今のままです。",
  "agent.rollback.mayRefuse":
    "接続が無効、またはモデルが接続から外れた場合は拒否され、現在の設定が維持されます。",
  "agent.rollback.kept": "戻していません。現在の設定が維持されます。",
  "agent.rollback.unknown":
    "{settings}の設定に戻したか確認できませんでした。応答を受け取れず、状態も再読み込みできませんでした。変更履歴で現在の設定を確認してください。",
  "agent.rollback.movedMeanwhile":
    "{settings}の設定に戻したか確認できませんでした。応答を受け取れず、その間に現在の設定が別の設定に変わりました。変更履歴で現在の設定を確認してください。",
  "agent.rolledBack": "{settings}の設定に戻しました。",
  "agent.rolledBack.unchecked":
    "{settings}の設定に戻しました。設定を読み直せなかったため、結果は確認できていません。",
  "agent.settingsHistory.empty": "使った設定はまだありません。",
  "agent.settingsHistory.unreadable":
    "このバージョンでは読み取れない設定 {settings} があります。より新しいバージョンが保存した設定のため一覧に表示されず、現在の設定にすることもセッションの開始もできません。",
  "agent.settingsHistory.unreadableActive":
    "現在の設定 {settings} をこのバージョンでは読み取れないため、セッションを開始できません。このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください。",
  "agent.settingsId.copy": "設定 ID をコピー",
  "newSession.settingsUnreadable":
    "このバージョンでは設定 {settings} を読み取れないため、セッションを開始できませんでした。このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください。",
  "agent.settingsHistory.active": "今使っている設定",
  "agent.settingsHistory.byUnknown": "作成者の記録なし",
  "agent.settingsHistory.changesFirst": "最初の設定",
  "agent.settingsHistory.changesNone": "直前の設定と同じ",
  "agent.settingsHistory.changesSummary": "変更: {areas}",
  "agent.settingsHistory.changesTitle": "{settings}の変更内容",
  "agent.settingsHistory.changesAgainst":
    "直前の設定 {previous} との比較 · {by} · {at}",
  "agent.settingsHistory.area.repositories": "許可リポジトリ",
  "agent.settingsHistory.area.model": "モデル",
  "agent.settingsHistory.area.instructions": "エージェントへの指示",
  "agent.settingsHistory.area.tools": "ツール・MCP",
  "agent.settingsHistory.area.settings": "設定値",
  "agent.settingsHistory.area.secrets": "認証情報",
  "agent.settingsHistory.field.repositories": "許可リポジトリ",
  "agent.settingsHistory.field.model": "モデル",
  "agent.settingsHistory.field.tools": "使えるツール",
  "agent.settingsHistory.field.toolPolicy": "ツールごとのポリシー",
  "agent.settingsHistory.field.actionsAllow": "許可したワークフロー",
  "agent.settingsHistory.field.rules": "ルール",
  "agent.settingsHistory.field.language": "回答言語",
  "agent.settingsHistory.field.card": "その他の設定",
  "agent.settingsHistory.field.permissionMode":
    "ツールの呼び出しを自ら判断して許可",
  "agent.settingsHistory.field.providerKind": "モデル接続の種類",
  "agent.settingsHistory.field.providerEndpoint": "モデル接続のアドレス",
  "agent.settingsHistory.field.runtime": "実行エンジン",
  "agent.settingsHistory.field.repositoryFile":
    "リポジトリの指示ファイルを読む",
  "agent.settingsHistory.field.builtinPolicy": "基本ツールを呼び出すとき",
  "agent.settingsHistory.field.mcpPolicy": "MCP ツールを呼び出すとき",
  "agent.settingsHistory.field.credential": "接続に使う認証情報",
  "agent.settingsHistory.policy.allow": "許可",
  "agent.settingsHistory.policy.ask": "確認",
  "agent.settingsHistory.policy.deny": "拒否",
  "agent.settingsHistory.absent.none": "なし",
  "agent.settingsHistory.added": "+ {item}",
  "agent.settingsHistory.removed": "− {item}",
  "agent.settingsHistory.valueChange": "{before} → {after}",
  "agent.settingsHistory.changed": "変更あり",
  "agent.settingsHistory.changesClose": "閉じる",
  "agent.settingsHistory.secretsHidden":
    "認証情報は値を表示せず、変わったことだけを示します。",
  "diff.caption": "{before} → {after}",
  "diff.added": "追加: ",
  "diff.removed": "削除: ",
  "diff.same": "2 つの設定の文章は同じです。",

  "agent.settingsHistory.field.connection": "モデル接続",
  "agent.settingsHistory.absent.workspaceRepositories":
    "ワークスペースが許可するすべてのリポジトリ",
};

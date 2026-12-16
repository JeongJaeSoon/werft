export const agentSettingsKo = {
  "agent.unpublished.title": "아직 게시하지 않았습니다",
  "agent.unpublished.body":
    "이 에이전트의 관리자와 워크스페이스 관리자만 이 에이전트를 봅니다. 시험해 본 뒤 게시하면 담당 팀이 씁니다.",
  "agent.unpublished.failed":
    "마지막으로 저장한 설정으로는 시험할 수 없습니다: {reason}. 상세 설정에서 고쳐 다시 저장하면 시험할 수 있습니다.",
  "agent.published":
    "게시했습니다. 이제 담당 팀 {team}이(가) 이 에이전트를 씁니다.",
  "agent.draftPending.title": "아직 쓰지 않는 변경이 있습니다",
  "agent.draftPending.body":
    "저장만 한 설정은 아직 쓰지 않습니다. 시험해 본 뒤 아래에서 그 설정을 쓰세요.",
  "agent.card.saveOnly": "저장만 하고 시험하기",
  "agent.save.savedOnly":
    "저장했습니다 — 버전 {version}. 아직 이 설정을 쓰지 않습니다.",
  "agentCard.language": "답변 언어",
  "agentCard.language.followUser": "사용자 언어 따라가기",
  "agentCard.language.hint":
    "사용자 언어 따라가기는 사용자가 쓴 언어로 답합니다. 언어를 고르면 사용자가 다른 언어로 써도 그 언어로만 답합니다. 이 설정을 쓰면 새 세션은 바로, 진행 중인 세션은 다음 턴부터 따릅니다.",
  "agentCard.model": "모델",
  "agentCard.modelHint": "고른 연결이 제공하는 모델 중에서 고릅니다",
  "agent.noActive": "없음",
  "agent.saved":
    "저장했습니다 — 버전 {version}. 새 세션이 쓰는 값은 바뀌지 않았습니다.",
  "agent.savedExisting":
    "저장했습니다. 같은 카드가 이미 있어(버전 {version}) 새 버전은 생기지 않았습니다.",
  "agent.savedNoChange":
    "저장했습니다. 카드 내용이 같아 새 버전은 생기지 않았습니다.",
  "agent.identitySaved":
    "이름과 설명을 저장했습니다. 바로 반영되고 새 버전은 생기지 않았습니다.",
  "agent.alreadyActive": "이미 지금 설정입니다. 바뀐 것은 없습니다.",
  "agent.conflict.title": "다른 곳에서 지금 설정을 먼저 바꿨습니다",
  "agent.conflict.body":
    "이 화면을 연 뒤 다른 사람이나 다른 탭에서 지금 설정을 바꿨기 때문에 덮어쓰지 않고 멈췄습니다. 최신 상태를 불러와 무엇이 바뀌었는지 확인한 뒤 다시 정하세요.",
  "agent.conflict.reload": "최신 상태 불러오기",
  "agent.conflict.reloaded":
    "보던 화면의 설정: {seen}. 지금 설정: {now}. 아래 차이를 확인하고 필요하면 다시 그 설정을 쓰세요.",
  "agent.card.title": "상세 설정",
  "agent.card.intro":
    "이름과 설명은 저장하면 바로 바뀝니다. 실행 설정은 새 버전으로 저장되고, 에이전트가 쓰는 값이 달라지면 바로 그 설정을 씁니다.",
  "agent.card.identity": "이름과 설명",
  "agent.card.identityHint":
    "새 버전 없이 바로 바뀝니다. 이름과 설명은 사람이 보는 값이고 모델에게는 전해지지 않습니다. 맡을 일과 행동 방식은 저장소의 CLAUDE.md나 AGENTS.md에 적으세요.",
  "agent.card.run": "실행 설정",
  "agent.card.runHint":
    "저장하면 새 버전이 생기고, 에이전트가 쓰는 값이 달라지면 바로 그 설정을 씁니다. 값이 같으면 바뀌지 않습니다.",
  "agent.card.save": "저장",
  "agent.card.saving": "저장하는 중…",
  "agent.card.stale":
    "다른 곳에서 카드를 저장해 최신이 버전 {version}입니다. 고치던 내용은 그대로 두었습니다. 이대로 저장하면 이 내용이 다음 버전이 됩니다.",
  "agent.card.takeLatest": "최신 카드 불러오기",
  "agent.save.applied":
    "저장했습니다. 새 세션은 바로, 진행 중인 세션은 다음 턴부터 이 설정을 씁니다. 카드는 버전 {version}입니다.",
  "agent.save.failed": "저장했지만 지금 설정으로 쓰지 못했습니다: {reason}",
  "agent.save.failedVersion":
    "저장했습니다 — 버전 {version}. 지금 설정으로 쓰지 못했습니다: {reason}",
  "agent.save.failedSaveOnly":
    "저장했습니다 — 버전 {version}. 이 설정으로는 시험할 수 없습니다: {reason}",
  "agent.save.superseded":
    "더 나중의 저장이 먼저 지금 설정이 되어 이 저장은 쓰지 않았습니다. 카드는 저장되어 있습니다.",
  "agent.save.envUnused":
    "이 카드의 capabilities.env는 더는 쓰이지 않습니다. 그대로 저장되지만 새 세션에 변수는 전달되지 않습니다.",
  "agent.save.reason.credential_unbound": "자격 증명이 연결되지 않았습니다",
  "agent.save.reason.release_refused":
    "연결이나 저장소 조건을 만족하지 못했습니다",
  "agent.save.reason.retries_exhausted": "여러 번 시도했지만 쓰지 못했습니다",
  "agent.save.reason.revision_conflict": "다른 저장과 겹쳐 쓰지 못했습니다",
  "agent.save.reason.release_unreadable":
    "지금 설정을 이 판이 읽을 수 없습니다 — 이 판보다 새 판으로 올리거나 변경 이력에서 다른 설정을 쓰세요",
  "agent.save.reason.other": "이유를 알 수 없습니다",
  "agent.effective.title": "지금 쓰는 값",
  "agent.effective.hint":
    "지금 설정 기준입니다. 진행 중인 턴은 앞 값으로 끝나고, 다음 턴부터 이 값을 씁니다.",
  "agent.effective.none": "아직 지금 설정이 없어 쓰는 값이 없습니다.",
  "agent.draft.pendingTitle": "아직 쓰지 않는 설정",
  "agent.draft.failedTitle": "쓰지 못한 설정",
  "agent.draft.pending":
    "저장했지만 아직 쓰지 않는 내용입니다. 다시 시도해도 저장만 하니, 시험해 본 뒤 그 설정을 쓰세요.",
  "agent.draft.saved":
    "저장만 한 설정은 아직 쓰지 않습니다. 시험해 본 뒤 그 설정을 쓰세요.",
  "agent.draft.retry": "다시 시도",
  "agent.draft.discard": "버리기",
  "agent.draft.done": "이제 이 설정을 씁니다.",
  "agent.card.releasedAt": "{at}부터",
  "agent.card.summaryTitle": "에이전트 카드",
  "agent.card.subActive": "지금 설정의 버전입니다. 읽기 전용.",
  "agent.card.subDraft": "변경 이력에 아직 없는 최신 버전입니다. 읽기 전용.",
  "agent.card.subReleased":
    "변경 이력에 있지만 아직 쓰지 않는 버전입니다. 읽기 전용.",
  "agent.card.subStopped":
    "지금 설정의 버전이지만 에이전트가 {status} 상태라 새 세션은 쓰지 않습니다. 읽기 전용.",
  "agent.card.raw": "카드 원문",
  "agent.card.rawSub": "최신 버전 기준 · 읽기 전용",
  "agent.card.rawSubActive": "지금 설정의 버전 기준 · 읽기 전용",
  "agent.card.edit": "상세 설정 편집",
  "agent.card.copy": "복사",
  "agent.card.copied": "복사했습니다",
  "agent.card.copyFailed":
    "복사하지 못했습니다. 원문을 직접 선택해 복사하세요.",
  "agent.readOnly":
    "이 에이전트의 설정을 볼 수만 있습니다. 바꾸는 것은 담당 팀 구성원과 에이전트 관리자입니다.",
  "agentCard.connection": "모델 연결",
  "agentCard.connectionPick": "연결을 고르세요",
  "agentCard.connectionGone": "{id} (꺼졌거나 없어진 연결)",
  "agentCard.connectionHint":
    "에이전트가 모델을 부를 연결입니다. 저장하면 이 연결로 바뀝니다.",
  "agentCard.connectionNone":
    "켜진 모델 연결이 없습니다. 어드민이 설정 > 에이전트 연결 > 모델 연결에서 연결과 모델을 추가해야 합니다.",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch": "{connection} (이 모델을 제공하지 않음)",
  "agent.save.reason.model_not_in_connection":
    "연결이 제공하지 않는 모델입니다",
  "agent.save.reason.connection_unknown": "켜진 연결이 아닙니다",
  "agent.save.reason.runtime_unsupported":
    "이 연결을 돌릴 런타임이 설치에 없습니다",
  "agent.effective.connection": "모델 연결",
};

export const agentSettingsEn: Record<keyof typeof agentSettingsKo, string> = {
  "agent.unpublished.title": "Not published yet",
  "agent.unpublished.body":
    "Only this agent's admins and the workspace's admins see this agent. Test it, then publish it for the responsible team.",
  "agent.unpublished.failed":
    "The settings saved last can't be tested: {reason}. Fix them in Settings and save again to test the agent.",
  "agent.published":
    "Published. The responsible team {team} now uses this agent.",
  "agent.draftPending.title": "There are changes not in use yet",
  "agent.draftPending.body":
    "Settings that were only saved are not in use yet. Test them, then use them below.",
  "agent.card.saveOnly": "Save only and test",
  "agent.save.savedOnly": "Saved version {version}. It is not in use yet.",
  "agentCard.language": "Reply language",
  "agentCard.language.followUser": "Follow the user's language",
  "agentCard.language.hint":
    "Follow the user's language answers in whatever language the person writes. A chosen language is always used, even when the person writes in another one. Once these settings are in use, new sessions follow it at once and sessions under way from their next turn.",
  "agentCard.model": "Model",
  "agentCard.modelHint": "Choose among the models the chosen connection offers",
  "agent.noActive": "None",
  "agent.saved":
    "Saved as version {version}. The values new sessions run with did not change.",
  "agent.savedExisting":
    "Saved. This card matches version {version}, so no new version was created.",
  "agent.savedNoChange":
    "Saved. Nothing changed, so no new version was created.",
  "agent.identitySaved":
    "Name and description saved. They apply now; no new version was created.",
  "agent.alreadyActive":
    "Those are already the current settings. Nothing changed.",
  "agent.conflict.title": "Someone else changed the current settings first",
  "agent.conflict.body":
    "Someone else, or another tab, changed the current settings after this page loaded, so nothing was overwritten. Load the latest state, check what changed, then decide again.",
  "agent.conflict.reload": "Load the latest state",
  "agent.conflict.reloaded":
    "This page showed {seen} as the current settings; they are now {now}. Check the difference below and use those settings again if you still want to.",
  "agent.card.title": "Settings",
  "agent.card.intro":
    "Name and description change as soon as you save. Run settings are saved as a new version, and when the values the agent runs with change, those settings are used at once.",
  "agent.card.identity": "Name and description",
  "agent.card.identityHint":
    "They change at once, with no new version. The name and description are for people; the model does not see them. Put what it does and how it behaves in the repository's CLAUDE.md or AGENTS.md.",
  "agent.card.run": "Run settings",
  "agent.card.runHint":
    "Saving creates a new version, and when the values the agent runs with change, those settings are used at once. If they are the same, nothing changes.",
  "agent.card.save": "Save",
  "agent.card.saving": "Saving…",
  "agent.card.stale":
    "Someone else saved this card; the latest is now version {version}. Your edits are kept, and saving now makes them the next version.",
  "agent.card.takeLatest": "Load the latest card",
  "agent.save.applied":
    "Saved. New sessions use these settings at once, and sessions under way from their next turn. The card is version {version}.",
  "agent.save.failed":
    "Saved, but could not use it as the current settings: {reason}",
  "agent.save.failedVersion":
    "Saved as version {version}. Could not use it as the current settings: {reason}",
  "agent.save.failedSaveOnly":
    "Saved as version {version}. These settings can't be tested: {reason}",
  "agent.save.superseded":
    "A later save became the current settings first, so this one is not in use. The card is saved.",
  "agent.save.envUnused":
    "This card's capabilities.env is no longer used. It is saved as written, but no variable reaches a new session.",
  "agent.save.reason.credential_unbound": "a credential is not connected",
  "agent.save.reason.release_refused":
    "the connection or repository conditions are not met",
  "agent.save.reason.retries_exhausted":
    "it was tried several times and could not be used",
  "agent.save.reason.revision_conflict": "it overlapped with another save",
  "agent.save.reason.release_unreadable":
    "this version can't read the current settings — upgrade to a newer version than this one, or use other settings from the change history",
  "agent.save.reason.other": "the reason is unknown",
  "agent.effective.title": "Values in use now",
  "agent.effective.hint":
    "Read from the current settings. A turn under way ends on the earlier values, and the next turn uses these.",
  "agent.effective.none":
    "There are no current settings yet, so no values are in use.",
  "agent.draft.pendingTitle": "Settings not in use yet",
  "agent.draft.failedTitle": "Settings that could not be used",
  "agent.draft.pending":
    "This was saved but is not in use yet. Try again only saves it, so test it first, then use it.",
  "agent.draft.saved":
    "Settings that were only saved are not in use yet. Test them, then use them.",
  "agent.draft.retry": "Try again",
  "agent.draft.discard": "Discard",
  "agent.draft.done": "These settings are now in use.",
  "agent.card.releasedAt": "Since {at}",
  "agent.card.summaryTitle": "Agent card",
  "agent.card.subActive": "The version in the current settings. Read-only.",
  "agent.card.subDraft":
    "The latest version, not in the change history yet. Read-only.",
  "agent.card.subReleased":
    "In the change history but not in use yet. Read-only.",
  "agent.card.subStopped":
    "The current settings' version, but the agent is {status}, so new sessions do not use it. Read-only.",
  "agent.card.raw": "Card source",
  "agent.card.rawSub": "Latest version · read-only",
  "agent.card.rawSubActive": "Current settings' version · read-only",
  "agent.card.edit": "Edit settings",
  "agent.card.copy": "Copy",
  "agent.card.copied": "Copied",
  "agent.card.copyFailed":
    "Could not copy. Select the source and copy it yourself.",
  "agent.readOnly":
    "You can see this agent's settings but not change them. The responsible team's members and the agent's admins change them.",
  "agentCard.connection": "Model connection",
  "agentCard.connectionPick": "Choose a connection",
  "agentCard.connectionGone": "{id} (disabled or gone)",
  "agentCard.connectionHint":
    "Where the agent calls its model. Saving switches it to this connection.",
  "agentCard.connectionNone":
    "No model connection is enabled. An admin adds connections and their models under Settings > Agent connections > Model connections.",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch": "{connection} (does not offer this model)",
  "agent.save.reason.model_not_in_connection":
    "the connection does not offer this model",
  "agent.save.reason.connection_unknown": "the connection is not enabled",
  "agent.save.reason.runtime_unsupported":
    "this installation has no runtime for that connection",
  "agent.effective.connection": "Model connection",
};

export const agentSettingsJa: Record<keyof typeof agentSettingsKo, string> = {
  "agent.unpublished.title": "まだ公開していません",
  "agent.unpublished.body":
    "このエージェントの管理者とワークスペースの管理者だけがこのエージェントを見られます。テストしてから公開すると担当チームが使えます。",
  "agent.unpublished.failed":
    "最後に保存した設定ではテストできません: {reason}。詳細設定で直して保存し直すとテストできます。",
  "agent.published":
    "公開しました。担当チーム {team} がこのエージェントを使えます。",
  "agent.draftPending.title": "まだ使っていない変更があります",
  "agent.draftPending.body":
    "保存だけした設定はまだ使われていません。テストしてから、下でその設定を使ってください。",
  "agent.card.saveOnly": "保存だけしてテスト",
  "agent.save.savedOnly":
    "バージョン {version} を保存しました。まだこの設定は使っていません。",
  "agentCard.language": "回答言語",
  "agentCard.language.followUser": "ユーザーの言語に合わせる",
  "agentCard.language.hint":
    "「ユーザーの言語に合わせる」は相手が書いた言語で答えます。言語を選ぶと、相手が別の言語で書いてもその言語だけで答えます。この設定を使うと、新しいセッションはすぐに、進行中のセッションは次のターンから従います。",
  "agentCard.model": "モデル",
  "agentCard.modelHint": "選んだ接続が提供するモデルから選びます",
  "agent.noActive": "なし",
  "agent.saved":
    "バージョン {version} として保存しました。新しいセッションが使う値は変わっていません。",
  "agent.savedExisting":
    "保存しました。このカードはバージョン {version} と同じため、新しいバージョンは作成していません。",
  "agent.savedNoChange":
    "保存しました。変更がないため、新しいバージョンは作成していません。",
  "agent.identitySaved":
    "名前と説明を保存しました。すぐに反映され、新しいバージョンは作成していません。",
  "agent.alreadyActive": "すでに現在の設定です。変更はありません。",
  "agent.conflict.title": "ほかの場所で現在の設定が先に変更されました",
  "agent.conflict.body":
    "このページを開いたあと、ほかの人または別のタブで現在の設定が変更されたため、上書きせずに中断しました。最新の状態を読み込み、変更内容を確認してから、あらためて判断してください。",
  "agent.conflict.reload": "最新の状態を読み込む",
  "agent.conflict.reloaded":
    "このページでは {seen} が現在の設定と表示されていましたが、現在は {now} です。下の差分を確認し、必要であれば再度その設定を使ってください。",
  "agent.card.title": "詳細設定",
  "agent.card.intro":
    "名前と説明は保存するとすぐに変わります。実行設定は新しいバージョンとして保存され、エージェントが使う値が変わるときはすぐにその設定を使います。",
  "agent.card.identity": "名前と説明",
  "agent.card.identityHint":
    "新しいバージョンなしですぐに変わります。名前と説明は人が見るための値で、モデルには渡されません。任せる仕事と振る舞い方はリポジトリの CLAUDE.md や AGENTS.md に書いてください。",
  "agent.card.run": "実行設定",
  "agent.card.runHint":
    "保存すると新しいバージョンが作成され、エージェントが使う値が変わるときはすぐにその設定を使います。値が同じなら、何も変わりません。",
  "agent.card.save": "保存",
  "agent.card.saving": "保存中…",
  "agent.card.stale":
    "ほかの人がこのカードを保存し、最新はバージョン {version} になりました。編集内容は残っており、このまま保存すると次のバージョンになります。",
  "agent.card.takeLatest": "最新のカードを読み込む",
  "agent.save.applied":
    "保存しました。新しいセッションはすぐに、進行中のセッションは次のターンからこの設定を使います。カードはバージョン {version} です。",
  "agent.save.failed":
    "保存しましたが、現在の設定として使えませんでした: {reason}",
  "agent.save.failedVersion":
    "バージョン {version} として保存しました。現在の設定として使えませんでした: {reason}",
  "agent.save.failedSaveOnly":
    "バージョン {version} として保存しました。この設定ではテストできません: {reason}",
  "agent.save.superseded":
    "後の保存が先に現在の設定になったため、この保存は使われていません。カードは保存されています。",
  "agent.save.envUnused":
    "このカードの capabilities.env はもう使われません。そのまま保存されますが、変数は新しいセッションに渡されません。",
  "agent.save.reason.credential_unbound": "認証情報が接続されていません",
  "agent.save.reason.release_refused":
    "接続またはリポジトリの条件を満たしていません",
  "agent.save.reason.retries_exhausted": "何度か試しましたが使えませんでした",
  "agent.save.reason.revision_conflict": "ほかの保存と重なって使えませんでした",
  "agent.save.reason.release_unreadable":
    "現在の設定をこのバージョンでは読み取れません — このバージョンより新しいバージョンに上げるか、変更履歴で別の設定を使ってください",
  "agent.save.reason.other": "理由は不明です",
  "agent.effective.title": "今使っている値",
  "agent.effective.hint":
    "現在の設定の値です。実行中のターンは前の値のまま終わり、次のターンからこの値を使います。",
  "agent.effective.none":
    "まだ現在の設定がないため、使っている値はありません。",
  "agent.draft.pendingTitle": "まだ使っていない設定",
  "agent.draft.failedTitle": "使えなかった設定",
  "agent.draft.pending":
    "保存しましたが、まだ使っていない内容です。再試行しても保存だけするので、テストしてからその設定を使ってください。",
  "agent.draft.saved":
    "保存だけした設定はまだ使われていません。テストしてから、その設定を使ってください。",
  "agent.draft.retry": "再試行",
  "agent.draft.discard": "破棄",
  "agent.draft.done": "この設定を使い始めました。",
  "agent.card.summaryTitle": "エージェントカード",
  "agent.card.subActive": "現在の設定のバージョンです。読み取り専用。",
  "agent.card.subDraft": "変更履歴にまだない最新バージョンです。読み取り専用。",
  "agent.card.subReleased":
    "変更履歴にありますが、まだ使っていないバージョンです。読み取り専用。",
  "agent.card.subStopped":
    "現在の設定のバージョンですが、エージェントが「{status}」のため新しいセッションでは使われません。読み取り専用。",
  "agent.card.raw": "カードの原文",
  "agent.card.rawSub": "最新バージョン · 読み取り専用",
  "agent.card.rawSubActive": "現在の設定のバージョン基準 · 読み取り専用",
  "agent.card.edit": "詳細設定を編集",
  "agent.card.copy": "コピー",
  "agent.card.copied": "コピーしました",
  "agent.card.copyFailed":
    "コピーできませんでした。原文を選択して手動でコピーしてください。",
  "agent.card.releasedAt": "{at}から",

  "agent.readOnly":
    "このエージェントの設定は見るだけです。変更するのは担当チームのメンバーとエージェント管理者です。",
  "agentCard.connection": "モデル接続",
  "agentCard.connectionPick": "接続を選んでください",
  "agentCard.connectionGone": "{id}（無効またはなくなった接続）",
  "agentCard.connectionHint":
    "エージェントがモデルを呼ぶ接続です。保存するとこの接続に切り替わります。",
  "agentCard.connectionNone":
    "有効なモデル接続がありません。アドミン が「設定 > エージェント接続 > モデル接続」で接続とモデルを追加する必要があります。",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch":
    "{connection}（このモデルを提供していません）",
  "agent.save.reason.model_not_in_connection": "接続が提供していないモデルです",
  "agent.save.reason.connection_unknown": "有効な接続ではありません",
  "agent.save.reason.runtime_unsupported":
    "この接続を動かすランタイムがインストールにありません",
  "agent.effective.connection": "モデル接続",
};

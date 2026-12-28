export const agentSettingsKo = {
  "agent.unpublished.title": "아직 게시하지 않았습니다",
  "agent.unpublished.body":
    "이 에이전트의 관리자와 워크스페이스 오너만 이 에이전트를 봅니다. 시험해 본 뒤 게시하면 담당 팀이 씁니다.",
  "agent.unpublished.failed":
    "마지막으로 저장한 설정으로는 시험할 수 없습니다: {reason}. 설정 탭에서 고치면 시험할 수 있습니다.",
  "agent.published":
    "게시했습니다. 이제 담당 팀 {team}의 사람이 이 에이전트를 씁니다.",
  "agent.save.savedOnly": "저장했습니다. 아직 이 설정을 쓰지 않습니다.",
  "agentCard.language": "답변 언어",
  "agentCard.language.followUser": "사용자 언어 따라가기",
  "agentCard.language.hint":
    "언어를 고르면 늘 그 언어로 답합니다. 사용자 언어 따라가기는 지침에 답할 언어가 적혀 있으면 그 언어로, 없으면 사용자의 마지막 글과 같은 언어로 답합니다.",
  "agentCard.model": "모델",
  "agentCard.modelHint": "고른 연결이 제공하는 모델 중에서 고릅니다",
  "agent.noActive": "없음",
  "agent.savedNoChange": "저장했습니다. 설정 내용이 같아 바뀐 것은 없습니다.",
  "agent.identitySaved": "저장했습니다. 바로 반영됩니다.",
  "agent.alreadyActive": "이미 지금 설정입니다. 바뀐 것은 없습니다.",
  "agent.conflict.title": "다른 곳에서 지금 설정을 먼저 바꿨습니다",
  "agent.conflict.body":
    "이 화면을 연 뒤 다른 사람이나 다른 탭에서 지금 설정을 바꿨기 때문에 덮어쓰지 않고 멈췄습니다. 최신 상태를 불러와 무엇이 바뀌었는지 확인한 뒤 다시 정하세요.",
  "agent.conflict.reload": "최신 상태 불러오기",
  "agent.conflict.reloaded":
    "보던 화면의 설정: {seen}. 지금 설정: {now}. 아래 차이를 확인하고 필요하면 다시 그 설정을 쓰세요.",
  "agent.settings.others": "그 밖",
  "agent.basic.title": "기본",
  "agent.basic.intro":
    "저장하면 바로 적용됩니다. 하던 세션도 다음 메시지부터 새 설정을 씁니다. 게시하기 전이면 게시한 뒤부터 씁니다.",
  "agent.basic.change": "변경",
  "agent.basic.changeOf": "{setting} 변경",
  "agent.basic.character": "캐릭터",
  "agent.basic.characterHint":
    "이름 옆에 보이는 그림입니다. 에이전트를 만들 때 자동으로 정해집니다.",
  "agent.basic.characterNext": "다른 캐릭터",
  "agent.basic.slugHint":
    "API와 Slack 초대에 쓰는 이름입니다. 바꿀 수 없습니다.",
  "agent.basic.copySlug": "복사",
  "agent.basic.modelHint": "AI 모델에 등록한 연결 가운데 고릅니다.",
  "agent.basic.judgmentHint":
    "채널 글을 지켜보다가 답할지 정하고 채널 요약을 줄이는 모델입니다. 저렴한 모델을 고르면 비용이 줄어듭니다.",
  "agent.basic.judgmentSame": "위의 모델과 같게",
  "agent.card.identityHint":
    "저장하면 바로 바뀝니다. 이름과 설명은 사람이 보는 값이고 모델에게는 전해지지 않습니다. 맡을 일과 행동 방식은 저장소의 CLAUDE.md나 AGENTS.md에 적으세요.",
  "agent.card.save": "저장",
  "agent.card.saving": "저장하는 중…",
  "agent.save.applied":
    "저장했습니다. 새 세션은 바로, 끝나지 않은 세션은 다음 턴부터 이 설정을 씁니다.",
  "agent.save.failed": "저장했지만 지금 설정으로 쓰지 못했습니다: {reason}",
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
  "agent.draft.saved": "저장한 설정을 아직 쓰지 않습니다.",
  "agent.draft.previous": "지금은 앞 설정으로 움직입니다.",
  "agent.draft.retry": "다시 시도",
  "agent.draft.discard": "버리기",
  "agent.draft.done": "이제 이 설정을 씁니다.",
  "agent.card.copied": "복사했습니다",
  "agent.card.copyFailed": "복사하지 못했습니다. 직접 선택해 복사하세요.",
  "agent.readOnly":
    "보기만 할 수 있습니다. 설정은 에이전트 관리자와 오너만 바꿀 수 있습니다.",
  "agent.readOnly.ask": "바꾸려면 에이전트 관리자에게 부탁하세요: {names}",
  "agentCard.connection": "모델 연결",
  "agentCard.connectionPick": "연결을 고르세요",
  "agentCard.connectionGone": "{id} (꺼졌거나 없어진 연결)",
  "agentCard.connectionHint":
    "에이전트가 모델을 부를 연결입니다. 저장하면 이 연결로 바뀝니다.",
  "agentCard.connectionNone":
    "켜진 모델 연결이 없습니다. 오너가 설정 > 시스템 설정 > AI 모델에서 연결과 모델을 추가해야 합니다.",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch": "{connection} (이 모델을 제공하지 않음)",
  "agent.save.reason.model_not_in_connection":
    "연결이 제공하지 않는 모델입니다",
  "agent.save.reason.connection_unknown": "켜진 연결이 아닙니다",
  "agent.save.reason.runtime_unsupported":
    "이 연결을 돌릴 런타임이 설치에 없습니다",
};

export const agentSettingsEn: Record<keyof typeof agentSettingsKo, string> = {
  "agent.unpublished.title": "Not published yet",
  "agent.unpublished.body":
    "Only this agent's managers and the workspace's owners see this agent. Test it, then publish it for the responsible team.",
  "agent.unpublished.failed":
    "The settings saved last can't be tested: {reason}. Fix them on the Settings tab to test the agent.",
  "agent.published":
    "Published. The responsible team {team} now uses this agent.",
  "agent.save.savedOnly": "Saved. These settings are not in use yet.",
  "agentCard.language": "Reply language",
  "agentCard.language.followUser": "Follow the user's language",
  "agentCard.language.hint":
    "A chosen language is always used. Follow the user's language answers in the language the instructions name, or, when they name none, in the language of the user's last message.",
  "agentCard.model": "Model",
  "agentCard.modelHint": "Choose among the models the chosen connection offers",
  "agent.noActive": "None",
  "agent.savedNoChange":
    "Saved. The settings are the same, so nothing changed.",
  "agent.identitySaved": "Saved. It applies now.",
  "agent.alreadyActive":
    "Those are already the current settings. Nothing changed.",
  "agent.conflict.title": "Someone else changed the current settings first",
  "agent.conflict.body":
    "Someone else, or another tab, changed the current settings after this page loaded, so nothing was overwritten. Load the latest state, check what changed, then decide again.",
  "agent.conflict.reload": "Load the latest state",
  "agent.conflict.reloaded":
    "This page showed {seen} as the current settings; they are now {now}. Check the difference below and use those settings again if you still want to.",
  "agent.settings.others": "Other",
  "agent.basic.title": "Basics",
  "agent.basic.intro":
    "Saved changes apply at once. Sessions under way use them from their next message. Before the agent is published, they are used once it is.",
  "agent.basic.change": "Change",
  "agent.basic.changeOf": "Change: {setting}",
  "agent.basic.character": "Character",
  "agent.basic.characterHint":
    "The picture beside its name. It is chosen automatically when the agent is made.",
  "agent.basic.characterNext": "Another character",
  "agent.basic.slugHint":
    "Used in the API and in Slack invites. It cannot be changed.",
  "agent.basic.copySlug": "Copy",
  "agent.basic.modelHint": "Pick from the connections under AI models.",
  "agent.basic.judgmentHint":
    "Watches channel messages, decides whether to answer and shortens channel summaries. A cheaper model lowers the cost.",
  "agent.basic.judgmentSame": "Same as the model above",
  "agent.card.identityHint":
    "They change as soon as you save. The name and description are for people; the model does not see them. Put what it does and how it behaves in the repository's CLAUDE.md or AGENTS.md.",
  "agent.card.save": "Save",
  "agent.card.saving": "Saving…",
  "agent.save.applied":
    "Saved. New sessions use these settings at once, and sessions under way from their next turn.",
  "agent.save.failed":
    "Saved, but could not use it as the current settings: {reason}",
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
  "agent.draft.saved": "The saved settings are not in use yet.",
  "agent.draft.previous": "The agent runs on the previous settings.",
  "agent.draft.retry": "Try again",
  "agent.draft.discard": "Discard",
  "agent.draft.done": "These settings are now in use.",
  "agent.card.copied": "Copied",
  "agent.card.copyFailed": "Could not copy. Select it and copy it yourself.",
  "agent.readOnly":
    "You can only view this. Only its managers and workspace owners can change the settings.",
  "agent.readOnly.ask": "To change it, ask the agent's managers: {names}",
  "agentCard.connection": "Model connection",
  "agentCard.connectionPick": "Choose a connection",
  "agentCard.connectionGone": "{id} (disabled or gone)",
  "agentCard.connectionHint":
    "Where the agent calls its model. Saving switches it to this connection.",
  "agentCard.connectionNone":
    "No model connection is enabled. An owner adds connections and their models under Settings > System > AI models.",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch": "{connection} (does not offer this model)",
  "agent.save.reason.model_not_in_connection":
    "the connection does not offer this model",
  "agent.save.reason.connection_unknown": "the connection is not enabled",
  "agent.save.reason.runtime_unsupported":
    "this installation has no runtime for that connection",
};

export const agentSettingsJa: Record<keyof typeof agentSettingsKo, string> = {
  "agent.unpublished.title": "まだ公開していません",
  "agent.unpublished.body":
    "このエージェントの管理者とワークスペースオーナーだけがこのエージェントを見られます。テストしてから公開すると担当チームが使えます。",
  "agent.unpublished.failed":
    "最後に保存した設定ではテストできません: {reason}。設定タブで直すとテストできます。",
  "agent.published":
    "公開しました。担当チーム {team} がこのエージェントを使えます。",
  "agent.save.savedOnly": "保存しました。まだこの設定は使っていません。",
  "agentCard.language": "回答言語",
  "agentCard.language.followUser": "ユーザーの言語に合わせる",
  "agentCard.language.hint":
    "言語を選ぶと、いつもその言語で答えます。「ユーザーの言語に合わせる」は、指示に答える言語が書かれていればその言語で、なければユーザーの最後のメッセージと同じ言語で答えます。",
  "agentCard.model": "モデル",
  "agentCard.modelHint": "選んだ接続が提供するモデルから選びます",
  "agent.noActive": "なし",
  "agent.savedNoChange":
    "保存しました。設定の内容が同じため、変更はありません。",
  "agent.identitySaved": "保存しました。すぐに反映されます。",
  "agent.alreadyActive": "すでに現在の設定です。変更はありません。",
  "agent.conflict.title": "ほかの場所で現在の設定が先に変更されました",
  "agent.conflict.body":
    "このページを開いたあと、ほかの人または別のタブで現在の設定が変更されたため、上書きせずに中断しました。最新の状態を読み込み、変更内容を確認してから、あらためて判断してください。",
  "agent.conflict.reload": "最新の状態を読み込む",
  "agent.conflict.reloaded":
    "このページでは {seen} が現在の設定と表示されていましたが、現在は {now} です。下の差分を確認し、必要であれば再度その設定を使ってください。",
  "agent.settings.others": "その他",
  "agent.basic.title": "基本",
  "agent.basic.intro":
    "保存するとすぐに適用されます。進行中のセッションも次のメッセージから新しい設定を使います。公開前なら公開してから使います。",
  "agent.basic.change": "変更",
  "agent.basic.changeOf": "{setting}を変更",
  "agent.basic.character": "キャラクター",
  "agent.basic.characterHint":
    "名前の横に出る絵です。エージェントを作ったときに自動で決まります。",
  "agent.basic.characterNext": "別のキャラクター",
  "agent.basic.slugHint": "API と Slack の招待で使う名前です。変更できません。",
  "agent.basic.copySlug": "コピー",
  "agent.basic.modelHint": "AI モデルに登録した接続から選びます。",
  "agent.basic.judgmentHint":
    "チャンネルの投稿を見て答えるかどうかを決め、チャンネルの要約を短くするモデルです。安価なモデルを選ぶと費用を抑えられます。",
  "agent.basic.judgmentSame": "上のモデルと同じ",
  "agent.card.identityHint":
    "保存するとすぐに変わります。名前と説明は人が見るための値で、モデルには渡されません。任せる仕事と振る舞い方はリポジトリの CLAUDE.md や AGENTS.md に書いてください。",
  "agent.card.save": "保存",
  "agent.card.saving": "保存中…",
  "agent.save.applied":
    "保存しました。新しいセッションはすぐに、未完了のセッションは次のターンからこの設定を使います。",
  "agent.save.failed":
    "保存しましたが、現在の設定として使えませんでした: {reason}",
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
  "agent.draft.saved": "保存した設定はまだ使われていません。",
  "agent.draft.previous": "今は前の設定で動いています。",
  "agent.draft.retry": "再試行",
  "agent.draft.discard": "破棄",
  "agent.draft.done": "この設定を使い始めました。",
  "agent.card.copied": "コピーしました",
  "agent.card.copyFailed":
    "コピーできませんでした。選択して手動でコピーしてください。",
  "agent.readOnly":
    "閲覧のみできます。設定を変更できるのはエージェント管理者とオーナーだけです。",
  "agent.readOnly.ask": "変更はエージェント管理者に依頼してください: {names}",
  "agentCard.connection": "モデル接続",
  "agentCard.connectionPick": "接続を選んでください",
  "agentCard.connectionGone": "{id}（無効またはなくなった接続）",
  "agentCard.connectionHint":
    "エージェントがモデルを呼ぶ接続です。保存するとこの接続に切り替わります。",
  "agentCard.connectionNone":
    "有効なモデル接続がありません。オーナーが「設定 > システム設定 > AI モデル」で接続とモデルを追加する必要があります。",
  "agent.connection.option": "{id} · {kind}",
  "agent.connection.optionMismatch":
    "{connection}（このモデルを提供していません）",
  "agent.save.reason.model_not_in_connection": "接続が提供していないモデルです",
  "agent.save.reason.connection_unknown": "有効な接続ではありません",
  "agent.save.reason.runtime_unsupported":
    "この接続を動かすランタイムがインストールにありません",
};

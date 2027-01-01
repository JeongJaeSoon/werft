/** What owners write for auto mode, in the workspace's settings and an agent's. */
export const allowRulesKo = {
  "allowRules.title": "자동 모드 허용 규칙",
  "allowRules.what":
    "자동 모드가 여기에 적은 작업을 허용된 것으로 보고 판단합니다. 워크스페이스의 규칙도 함께 적용됩니다.",
  "allowRules.whatAll":
    "자동 모드가 여기에 적은 작업을 허용된 것으로 보고 판단합니다. 모든 에이전트에 적용됩니다.",
  "allowRules.otherModel":
    "이 에이전트의 모델은 자동 모드로 움직이지 않아 규칙이 적용되지 않습니다. 확인할 일은 사람에게 묻습니다.",
  "allowRules.ownerOnly": "오너만 바꿀 수 있습니다.",
  "allowRules.add": "규칙 추가",
  "allowRules.none": "아직 없음",
  "allowRules.noneHint":
    "늘 하는 작업을 자동 모드가 자꾸 막으면 규칙을 추가합니다. 예: {example}",
  "allowRules.example":
    "스테이징 클러스터(stg-)에 배포해도 됩니다. 프로덕션과 떨어져 있습니다.",
  "allowRules.workspace": "워크스페이스",
  "allowRules.by": "{name} · {at}",
  "allowRules.menuOf": "메뉴: {name}",
  "allowRules.edit": "수정",
  "allowRules.delete": "삭제",
  "allowRules.addAll": "모든 에이전트의 허용 규칙 추가",
  "allowRules.addOne": "이 에이전트의 허용 규칙 추가",
  "allowRules.editTitle": "허용 규칙 수정",
  "allowRules.field": "허용 규칙",
  "allowRules.how": "무엇을 어디에 해도 되는지 적으세요. 예: {example}",
  "allowRules.warn":
    "규칙에 맞는 작업은 사람에게 묻지 않고 할 수 있으니 대상을 좁게 적으세요.",
  "allowRules.tooLong": "{max}자까지 적을 수 있습니다. {over}자를 줄이세요.",
  "allowRules.tooLongAll":
    "규칙을 모두 더해 {total}자까지라서 여기에는 {max}자까지 적을 수 있습니다. {over}자를 줄이세요.",
  "allowRules.tooMany":
    "규칙은 {max}개까지 둘 수 있습니다. {over}개를 삭제한 뒤 추가하세요.",
  "allowRules.save": "저장",
  "allowRules.saving": "저장 중",
  "allowRules.saved":
    "저장했습니다. 돌고 있는 세션에는 다음 요청부터 적용됩니다.",
  "allowRules.deleted":
    "삭제했습니다. 돌고 있는 세션에는 다음 요청부터 적용됩니다.",
  "allowRules.undo": "되돌리기",
  "allowRules.close": "닫기",
  "allowRules.toWorkspace": "워크스페이스 설정",
  "allowRules.changed.added": "자동 모드 허용 규칙을 추가했습니다",
  "allowRules.changed.edited": "자동 모드 허용 규칙을 수정했습니다",
  "allowRules.changed.deleted": "자동 모드 허용 규칙을 삭제했습니다",
};

export const allowRulesEn: Record<keyof typeof allowRulesKo, string> = {
  "allowRules.title": "Auto mode allow rules",
  "allowRules.what":
    "Auto mode treats the work described here as allowed when it decides. Workspace rules apply too.",
  "allowRules.whatAll":
    "Auto mode treats the work described here as allowed when it decides. Applies to every agent.",
  "allowRules.otherModel":
    "Not used: this agent's model does not run in auto mode. A person is asked instead.",
  "allowRules.ownerOnly": "Only owners can change this.",
  "allowRules.add": "Add rule",
  "allowRules.none": "None yet",
  "allowRules.noneHint":
    "If auto mode keeps blocking routine work, add a rule. Example: {example}",
  "allowRules.example":
    "Deploying to the staging cluster (stg-) is allowed. It is separate from production.",
  "allowRules.workspace": "Workspace",
  "allowRules.by": "{name} · {at}",
  "allowRules.menuOf": "Menu: {name}",
  "allowRules.edit": "Edit",
  "allowRules.delete": "Delete",
  "allowRules.addAll": "Add an allow rule for every agent",
  "allowRules.addOne": "Add an allow rule for this agent",
  "allowRules.editTitle": "Edit allow rule",
  "allowRules.field": "Allow rule",
  "allowRules.how": "Say what may be done and where. Example: {example}",
  "allowRules.warn":
    "Work that matches a rule can go ahead without asking anyone, so name a narrow target.",
  "allowRules.tooLong": "Up to {max} characters. Shorten it by {over}.",
  "allowRules.tooLongAll":
    "All rules together hold {total} characters, so up to {max} fit here. Shorten it by {over}.",
  "allowRules.tooMany":
    "Up to {max} rules fit here. Delete {over} before adding another.",
  "allowRules.save": "Save",
  "allowRules.saving": "Saving",
  "allowRules.saved":
    "Saved. Running sessions follow it from their next request.",
  "allowRules.deleted":
    "Deleted. Running sessions follow this from their next request.",
  "allowRules.undo": "Undo",
  "allowRules.close": "Close",
  "allowRules.toWorkspace": "Workspace settings",
  "allowRules.changed.added": "Added an auto mode allow rule",
  "allowRules.changed.edited": "Edited an auto mode allow rule",
  "allowRules.changed.deleted": "Deleted an auto mode allow rule",
};

export const allowRulesJa: Record<keyof typeof allowRulesKo, string> = {
  "allowRules.title": "オートモードの許可ルール",
  "allowRules.what":
    "オートモードは、ここに書いた作業を許可済みとして判断します。ワークスペースのルールも適用されます。",
  "allowRules.whatAll":
    "オートモードは、ここに書いた作業を許可済みとして判断します。すべてのエージェントに適用されます。",
  "allowRules.otherModel":
    "このエージェントのモデルはオートモードで動作しないため、ルールは適用されません。確認が必要な作業は人に尋ねます。",
  "allowRules.ownerOnly": "オーナーのみ変更できます。",
  "allowRules.add": "ルールを追加",
  "allowRules.none": "まだありません",
  "allowRules.noneHint":
    "いつもの作業がオートモードで何度も止まるときは、ルールを追加します。例: {example}",
  "allowRules.example":
    "ステージングクラスター(stg-)へのデプロイは許可します。本番環境とは分かれています。",
  "allowRules.workspace": "ワークスペース",
  "allowRules.by": "{name} · {at}",
  "allowRules.menuOf": "メニュー: {name}",
  "allowRules.edit": "編集",
  "allowRules.delete": "削除",
  "allowRules.addAll": "すべてのエージェントの許可ルールを追加",
  "allowRules.addOne": "このエージェントの許可ルールを追加",
  "allowRules.editTitle": "許可ルールを編集",
  "allowRules.field": "許可ルール",
  "allowRules.how": "何をどこに行ってよいかを書きます。例: {example}",
  "allowRules.warn":
    "ルールに合う作業は人に尋ねずに実行できるため、対象は狭く書いてください。",
  "allowRules.tooLong":
    "{max}文字まで入力できます。{over}文字減らしてください。",
  "allowRules.tooLongAll":
    "ルール全体で{total}文字までのため、ここには{max}文字まで入力できます。{over}文字減らしてください。",
  "allowRules.tooMany":
    "ルールは{max}件まで置けます。{over}件削除してから追加してください。",
  "allowRules.save": "保存",
  "allowRules.saving": "保存中",
  "allowRules.saved":
    "保存しました。実行中のセッションには次の依頼から適用されます。",
  "allowRules.deleted":
    "削除しました。実行中のセッションには次の依頼から適用されます。",
  "allowRules.undo": "元に戻す",
  "allowRules.close": "閉じる",
  "allowRules.toWorkspace": "ワークスペース設定",
  "allowRules.changed.added": "オートモードの許可ルールを追加しました",
  "allowRules.changed.edited": "オートモードの許可ルールを編集しました",
  "allowRules.changed.deleted": "オートモードの許可ルールを削除しました",
};

export const achievementRulesKo = {
  "achievementRules.description":
    "세션이 한 일 가운데 무엇을 성과로 셀지 정합니다.",
  "achievementRules.addRule": "규칙 추가",
  "achievementRules.save": "저장",
  "decisionModel.setup": "판정 모델 설정",
  "decisionModel.title": "판정 모델",
  "decisionModel.description":
    "성과를 판정하는 AI인 Luna가 부르는 OpenAI Decisions API 연결입니다. 켜진 연결이 하나도 없으면 성과 규칙을 바꿀 수 없고, 어떤 세션도 판정하지 않습니다.",
  "decisionModel.add": "판정 모델 연결 추가",
  "decisionModel.addConnection": "연결 추가",
  "decisionModel.model": "모델",
  "decisionModel.lock.title": "사용할 수 없음",
  "decisionModel.lock.body": "판정 모델을 설정해야 성과 규칙을 쓸 수 있습니다",
  "decisionModel.lockedReason":
    "판정 모델을 설정해야 성과 규칙을 바꿀 수 있습니다.",
  "achievementRules.judge.title": "AI 판정 설정",
  "achievementRules.judge.description":
    "언제 판정하고 얼마까지 쓸지는 AI 판정 규칙에만 적용됩니다. 바로 인정 규칙은 비용이 없지만 판정 모델의 연결은 있어야 합니다.",
  "achievementRules.judge.judge": "판정하는 AI",
  "achievementRules.judge.judgeHint":
    "Luna (gpt-6-luna). 예·아니오와 확률만 답합니다. PR 제목·저장소 이름과, 규칙에 따라 결과 파일 앞부분이 OpenAI로 갑니다. 대화는 아래에서 고른 만큼만 갑니다.",
  "achievementRules.judge.noConnection":
    "연결 없음 · AI 판정 규칙은 판정하지 않습니다",
  "achievementRules.judge.unavailable": "{id} · 쓸 수 없음",
  "achievementRules.judge.onEvidence": "근거가 생기거나 바뀔 때 판정",
  "achievementRules.judge.onEvidenceHint":
    "PR 열림·병합, 리뷰 제출, 결과 파일. 근거가 없는 세션은 판정하지 않습니다.",
  "achievementRules.judge.turns": "주고받기 횟수",
  "achievementRules.judge.everyTurns": "주고받기 몇 번마다 판정",
  "achievementRules.judge.onIdle": "세션이 멈출 때 판정",
  "achievementRules.judge.onIdleHint": "대기, 일시 정지, 종료",
  "achievementRules.judge.transcript": "대화 보내기",
  "achievementRules.judge.transcriptHint":
    "근거 종류가 대화인 규칙을 판정할 때만 보냅니다.",
  "achievementRules.judge.transcriptNone": "보내지 않음",
  "achievementRules.judge.transcriptRecent":
    "최근 20번 (최대 16,000토큰, 도구 결과 제외)",
  "achievementRules.judge.dailyBudget": "하루에 쓸 판정 비용 (달러)",
  "achievementRules.judge.dailyBudgetHint":
    "판정 비용은 세션 비용과 따로 셉니다.",
  "achievementRules.judge.maxPerSession": "세션당 최대 판정 횟수",
  "achievementRules.judge.outOfRange":
    "주고받기 횟수는 5~100, 하루 판정 비용은 0 이상, 세션당 판정 횟수는 1 이상의 정수로 적으세요.",
  "achievementRules.judge.cost":
    "오늘 판정 비용 {today} / {budget} · 이번 달 {month} · 1회 약 $0.00025 (근거 요약만)",
  "achievementRules.judge.saved": "AI 판정 설정을 저장했습니다.",
  "achievementRules.category.title": "구분",
  "achievementRules.category.description":
    "규칙을 묶는 큰 분류입니다. 규칙이 남은 구분은 보관할 수 없습니다.",
  "achievementRules.category.renameHint":
    "이름을 바꾸면 지난 성과도 새 이름 아래 보입니다.",
  "achievementRules.category.rules": "규칙 {count}",
  "achievementRules.category.rename": "이름 바꾸기",
  "achievementRules.category.renameOf": "{name} 이름 바꾸기",
  "achievementRules.category.add": "구분 추가",
  "achievementRules.category.name": "이름",
  "achievementRules.category.archive": "보관",
  "achievementRules.category.inUse": "규칙이 남은 구분은 보관할 수 없습니다.",
  "achievementRules.nameTaken": "같은 이름이 이미 있습니다.",
  "achievementRules.typeLimit":
    "보관하지 않은 성과 종류는 {max}개까지입니다. 종류 하나를 보관한 뒤 다시 하세요.",
  "achievementRules.ruleLimit":
    "사용 중인 규칙은 {max}개까지입니다. 규칙 하나의 사용을 멈춘 뒤 다시 하세요.",
  "achievementRules.type.title": "성과 종류",
  "achievementRules.type.description":
    "성과 종류(type) 하나는 규칙 하나에만 씁니다. 식별 이름(key)과 근거 종류는 만든 뒤 바꿀 수 없습니다.",
  "achievementRules.type.name": "이름",
  "achievementRules.type.key": "식별자",
  "achievementRules.type.evidence": "근거 종류",
  "achievementRules.type.fields": "저장되는 칸: {fields}",
  "achievementRules.type.rules": "쓰는 규칙: {rules}",
  "achievementRules.type.builtin": "기본 제공",
  "achievementRules.type.pull_request": "GitHub PR",
  "achievementRules.type.code_review": "코드 리뷰",
  "achievementRules.type.document": "문서",
  "achievementRules.type.rename": "이름 바꾸기",
  "achievementRules.type.renameOf": "{name} 이름 바꾸기",
  "achievementRules.type.add": "종류 추가",
  "achievementRules.type.keyRule":
    "식별 이름(key)은 영어 소문자로 시작하고, 영어 소문자·숫자·밑줄(_)로 2~41자입니다.",
  "achievementRules.type.keyTaken": "같은 식별 이름(key)이 이미 있습니다.",
  "achievementRules.evidence.github_pull_request": "PR",
  "achievementRules.evidence.github_review": "리뷰",
  "achievementRules.evidence.out_file": "결과 파일",
  "achievementRules.evidence.conversation": "대화",
  "achievementRules.fields.pull_request":
    "공통 + 저장소·번호·상태·병합 시각·바뀐 줄 수",
  "achievementRules.fields.code_review": "공통 + 저장소·번호·리뷰 결과·커밋",
  "achievementRules.fields.document": "공통 + 경로·크기",
  "achievementRules.fields.custom": "공통 (제목·링크·근거)",
  "achievementRules.rules.title": "규칙",
  "achievementRules.rules.description":
    "고치면 새 버전이 생깁니다. 이미 센 성과는 그때 버전으로 남습니다.",
  "achievementRules.rules.recent": "지난 30일 {count}건",
  "achievementRules.rules.useOf": "{title} 사용",
  "achievementRules.rules.luna": "AI 판정",
  "achievementRules.rules.always": "바로 인정",
  "achievementRules.rules.review": "사람 확인",
  "achievementRules.rules.waiting": "확인 대기 {count}",
  "achievementRules.rules.typeInUse": "이 종류를 쓰는 다른 규칙이 있습니다.",
  "achievementRules.edit.title": "규칙 편집 — {title}",
  "achievementRules.edit.meta": "v{version} · {date}",
  "achievementRules.edit.metaBy": "v{version} · {date} {name} 님이 만듦",
  "achievementRules.edit.category": "구분",
  "achievementRules.edit.ruleTitle": "제목",
  "achievementRules.edit.type": "성과 종류",
  "achievementRules.edit.typeOption": "{key} — {name} (근거: {evidence})",
  "achievementRules.edit.newType": "새 종류 만들기…",
  "achievementRules.edit.typeHint":
    "다른 규칙이 쓰지 않는 종류만 고를 수 있습니다. 저장되는 칸: {fields}.",
  "achievementRules.edit.customFields": "제목, 링크, 근거({evidence})",
  "achievementRules.edit.prStateHint": "PR 상태는 근거에서 읽어 보입니다.",
  "achievementRules.edit.definition": "성과 정의",
  "achievementRules.edit.length": "{count} / {max}자",
  "achievementRules.edit.prDefinitionHint":
    'AI는 PR 제목·저장소·상태·변경 규모만 봅니다. PR 본문과 대화는 보내지 않습니다. "병합된 PR만"처럼 상태 조건도 여기에 씁니다.',
  "achievementRules.edit.judge": "인정 방식",
  "achievementRules.edit.always":
    "바로 인정 — 근거가 생기면 조건 없이 셉니다. 비용 없음",
  "achievementRules.edit.luna":
    "AI 판정 — 위 정의를 읽고 근거마다 예·아니오를 정합니다. 근거가 바뀌면 다시 판정합니다",
  "achievementRules.edit.agents": "적용 에이전트",
  "achievementRules.edit.allAgents": "모든 에이전트",
  "achievementRules.edit.agentsLater": "에이전트별 규칙은 나중에 열립니다.",
  "achievementRules.edit.nextVersion":
    "저장하면 새 버전({version})이 생깁니다.",
  "achievementRules.edit.saveVersion": "새 버전 저장",
  "achievementRules.edit.saved": "저장했습니다: {title} v{version}",
};

export const achievementRulesEn: Record<
  keyof typeof achievementRulesKo,
  string
> = {
  "achievementRules.description":
    "Decide which of the things sessions do count as achievements.",
  "achievementRules.addRule": "Add rule",
  "achievementRules.save": "Save",
  "decisionModel.setup": "Set up decision model",
  "decisionModel.title": "Decision model",
  "decisionModel.description":
    "The OpenAI Decisions API connection called by Luna, the AI that judges achievements. While no connection is enabled, achievement rules can't change and no session is judged.",
  "decisionModel.add": "Add decision model connection",
  "decisionModel.addConnection": "Add connection",
  "decisionModel.model": "Model",
  "decisionModel.lock.title": "Unavailable",
  "decisionModel.lock.body": "Set up a decision model to use achievement rules",
  "decisionModel.lockedReason":
    "Set up a decision model to change achievement rules.",
  "achievementRules.judge.title": "AI judging",
  "achievementRules.judge.description":
    "When to judge and how much to spend apply only to rules judged by AI. Rules that count at once cost nothing, but still need a decision model connection.",
  "achievementRules.judge.judge": "AI that judges",
  "achievementRules.judge.judgeHint":
    "Luna (gpt-6-luna). It answers only yes or no, with a probability. Pull request titles and repository names go to OpenAI, and, depending on the rules, the start of result files. The conversation goes only as far as you choose below.",
  "achievementRules.judge.noConnection":
    "No connection · AI rules are not judged",
  "achievementRules.judge.unavailable": "{id} · unavailable",
  "achievementRules.judge.onEvidence": "Judge when evidence appears or changes",
  "achievementRules.judge.onEvidenceHint":
    "Pull request opened or merged, review submitted, result files. Sessions without evidence are not judged.",
  "achievementRules.judge.turns": "Number of turns",
  "achievementRules.judge.everyTurns": "Judge every few turns",
  "achievementRules.judge.onIdle": "Judge when the session stops",
  "achievementRules.judge.onIdleHint": "Waiting, paused, closed",
  "achievementRules.judge.transcript": "Send the conversation",
  "achievementRules.judge.transcriptHint":
    "Sent only when judging a rule whose evidence is the conversation.",
  "achievementRules.judge.transcriptNone": "Don't send",
  "achievementRules.judge.transcriptRecent":
    "Last 20 turns (up to 16,000 tokens, tool results left out)",
  "achievementRules.judge.dailyBudget": "Judging cost per day (USD)",
  "achievementRules.judge.dailyBudgetHint":
    "Judging cost is counted apart from session cost.",
  "achievementRules.judge.maxPerSession": "Most judgments per session",
  "achievementRules.judge.outOfRange":
    "Turns go from 5 to 100, the cost per day from 0, and judgments per session from 1, in whole numbers.",
  "achievementRules.judge.cost":
    "Judging cost today {today} / {budget} · this month {month} · about $0.00025 per judgment (evidence summary only)",
  "achievementRules.judge.saved": "AI judging settings saved.",
  "achievementRules.category.title": "Categories",
  "achievementRules.category.description":
    "The groups rules sit under. A category with rules left can't be archived.",
  "achievementRules.category.renameHint":
    "Past achievements show under the new name too.",
  "achievementRules.category.rules": "{count} rules",
  "achievementRules.category.rename": "Rename",
  "achievementRules.category.renameOf": "Rename {name}",
  "achievementRules.category.add": "Add category",
  "achievementRules.category.name": "Name",
  "achievementRules.category.archive": "Archive",
  "achievementRules.category.inUse":
    "A category with rules left can't be archived.",
  "achievementRules.nameTaken": "That name is already taken.",
  "achievementRules.typeLimit":
    "A workspace keeps at most {max} achievement types that are not archived. Archive one, then try again.",
  "achievementRules.ruleLimit":
    "A workspace has at most {max} rules in use. Stop using one, then try again.",
  "achievementRules.type.title": "Achievement types",
  "achievementRules.type.description":
    "Each type is used by one rule only. A type's key and evidence kind can't change once it is made.",
  "achievementRules.type.name": "Name",
  "achievementRules.type.key": "Identifier",
  "achievementRules.type.evidence": "Evidence kind",
  "achievementRules.type.fields": "Fields kept: {fields}",
  "achievementRules.type.rules": "Used by {rules}",
  "achievementRules.type.builtin": "Built-in",
  "achievementRules.type.pull_request": "GitHub pull request",
  "achievementRules.type.code_review": "Code review",
  "achievementRules.type.document": "Document",
  "achievementRules.type.rename": "Rename",
  "achievementRules.type.renameOf": "Rename {name}",
  "achievementRules.type.add": "Add type",
  "achievementRules.type.keyRule":
    "A key starts with a lowercase letter and has 2 to 41 lowercase letters, digits or underscores (_).",
  "achievementRules.type.keyTaken": "That key is already taken.",
  "achievementRules.evidence.github_pull_request": "Pull request",
  "achievementRules.evidence.github_review": "Review",
  "achievementRules.evidence.out_file": "Result files",
  "achievementRules.evidence.conversation": "Conversation",
  "achievementRules.fields.pull_request":
    "Common + repository, number, state, merge time, lines changed",
  "achievementRules.fields.code_review":
    "Common + repository, number, review result, commit",
  "achievementRules.fields.document": "Common + path, size",
  "achievementRules.fields.custom": "Common (title, link, evidence)",
  "achievementRules.rules.title": "Rules",
  "achievementRules.rules.description":
    "Editing makes a new version. Achievements already counted stay with the version of the time.",
  "achievementRules.rules.recent": "{count} in the last 30 days",
  "achievementRules.rules.useOf": "Use {title}",
  "achievementRules.rules.luna": "Judged by AI",
  "achievementRules.rules.always": "Counted at once",
  "achievementRules.rules.review": "Needs review",
  "achievementRules.rules.waiting": "{count} awaiting review",
  "achievementRules.rules.typeInUse": "Another rule uses this type.",
  "achievementRules.edit.title": "Edit rule — {title}",
  "achievementRules.edit.meta": "v{version} · {date}",
  "achievementRules.edit.metaBy": "v{version} · made {date} by {name}",
  "achievementRules.edit.category": "Category",
  "achievementRules.edit.ruleTitle": "Title",
  "achievementRules.edit.type": "Achievement type",
  "achievementRules.edit.typeOption": "{key} — {name} (evidence: {evidence})",
  "achievementRules.edit.newType": "Make a new type…",
  "achievementRules.edit.typeHint":
    "Only types no other rule uses can be picked. Fields kept: {fields}.",
  "achievementRules.edit.customFields": "title, link, evidence ({evidence})",
  "achievementRules.edit.prStateHint":
    "The pull request's state is read from the evidence.",
  "achievementRules.edit.definition": "Definition",
  "achievementRules.edit.length": "{count} / {max} characters",
  "achievementRules.edit.prDefinitionHint":
    'The AI sees only the pull request\'s title, repository, state and size of change. Its body and the conversation are not sent. Write state conditions such as "merged pull requests only" here too.',
  "achievementRules.edit.judge": "How it is judged",
  "achievementRules.edit.always":
    "Count at once — counts evidence as it appears, with no condition. No cost",
  "achievementRules.edit.luna":
    "Judged by AI — reads the definition above and decides yes or no for each piece of evidence. Judges again when the evidence changes",
  "achievementRules.edit.agents": "Agents",
  "achievementRules.edit.allAgents": "All agents",
  "achievementRules.edit.agentsLater": "Rules per agent come later.",
  "achievementRules.edit.nextVersion": "Saving makes {version}.",
  "achievementRules.edit.saveVersion": "Save new version",
  "achievementRules.edit.saved": "Saved {title} v{version}.",
};

export const achievementRulesJa: Record<
  keyof typeof achievementRulesKo,
  string
> = {
  "achievementRules.description":
    "セッションがしたことのうち、何を成果として数えるかを決めます。",
  "achievementRules.addRule": "ルールを追加",
  "achievementRules.save": "保存",
  "decisionModel.setup": "判定モデルを設定",
  "decisionModel.title": "判定モデル",
  "decisionModel.description":
    "成果を判定する AI の Luna が呼び出す OpenAI Decisions API の接続です。有効な接続が 1 つもない間は、成果ルールを変更できず、どのセッションも判定しません。",
  "decisionModel.add": "判定モデルの接続を追加",
  "decisionModel.addConnection": "接続を追加",
  "decisionModel.model": "モデル",
  "decisionModel.lock.title": "利用できません",
  "decisionModel.lock.body": "判定モデルを設定すると成果ルールを使えます",
  "decisionModel.lockedReason":
    "判定モデルを設定すると成果ルールを変更できます。",
  "achievementRules.judge.title": "AI 判定の設定",
  "achievementRules.judge.description":
    "いつ判定し、いくらまで使うかは AI 判定のルールにだけ適用されます。そのまま認定のルールは費用がかかりませんが、判定モデルの接続は必要です。",
  "achievementRules.judge.judge": "判定する AI",
  "achievementRules.judge.judgeHint":
    "Luna（gpt-6-luna）。はい・いいえと確率だけを答えます。PR のタイトル・リポジトリ名と、ルールに応じて結果ファイルの冒頭が OpenAI に送られます。会話は下で選んだ分だけ送られます。",
  "achievementRules.judge.noConnection":
    "接続なし · AI 判定のルールは判定しません",
  "achievementRules.judge.unavailable": "{id} · 使用不可",
  "achievementRules.judge.onEvidence": "根拠ができたとき・変わったときに判定",
  "achievementRules.judge.onEvidenceHint":
    "PR のオープン・マージ、レビューの提出、結果ファイル。根拠のないセッションは判定しません。",
  "achievementRules.judge.turns": "やり取りの回数",
  "achievementRules.judge.everyTurns": "やり取り何回ごとに判定",
  "achievementRules.judge.onIdle": "セッションが止まったときに判定",
  "achievementRules.judge.onIdleHint": "待機、一時停止、終了",
  "achievementRules.judge.transcript": "会話を送る",
  "achievementRules.judge.transcriptHint":
    "根拠の種類が「会話」のルールを判定するときだけ送ります。",
  "achievementRules.judge.transcriptNone": "送らない",
  "achievementRules.judge.transcriptRecent":
    "最近の 20 回（最大 16,000 トークン、ツール結果を除く）",
  "achievementRules.judge.dailyBudget": "1 日に使う判定費用（ドル）",
  "achievementRules.judge.dailyBudgetHint":
    "判定費用はセッション費用とは別に数えます。",
  "achievementRules.judge.maxPerSession": "セッションごとの最大判定回数",
  "achievementRules.judge.outOfRange":
    "やり取りの回数は 5〜100、1 日の判定費用は 0 以上、セッションごとの判定回数は 1 以上の整数で入力してください。",
  "achievementRules.judge.cost":
    "今日の判定費用 {today} / {budget} · 今月 {month} · 判定 1 回あたり約 $0.00025（根拠の要約のみ）",
  "achievementRules.judge.saved": "AI 判定の設定を保存しました。",
  "achievementRules.category.title": "区分",
  "achievementRules.category.description":
    "ルールをまとめる大分類です。ルールが残っている区分はアーカイブできません。",
  "achievementRules.category.renameHint":
    "名前を変えると、過去の成果も新しい名前で表示されます。",
  "achievementRules.category.rules": "ルール {count}",
  "achievementRules.category.rename": "名前を変更",
  "achievementRules.category.renameOf": "{name} の名前を変更",
  "achievementRules.category.add": "区分を追加",
  "achievementRules.category.name": "名前",
  "achievementRules.category.archive": "アーカイブ",
  "achievementRules.category.inUse":
    "ルールが残っている区分はアーカイブできません。",
  "achievementRules.nameTaken": "同じ名前がすでにあります。",
  "achievementRules.typeLimit":
    "アーカイブしていない成果の種類は {max} 個までです。種類を 1 つアーカイブしてから、もう一度お試しください。",
  "achievementRules.ruleLimit":
    "使用中のルールは {max} 個までです。ルールを 1 つ使用停止してから、もう一度お試しください。",
  "achievementRules.type.title": "成果の種類",
  "achievementRules.type.description":
    "成果の種類（type）1 つは 1 つのルールにだけ使います。識別名（key）と根拠の種類は作成後に変更できません。",
  "achievementRules.type.name": "名前",
  "achievementRules.type.key": "識別子",
  "achievementRules.type.evidence": "根拠の種類",
  "achievementRules.type.fields": "保存される項目: {fields}",
  "achievementRules.type.rules": "使っているルール: {rules}",
  "achievementRules.type.builtin": "組み込み",
  "achievementRules.type.pull_request": "GitHub PR",
  "achievementRules.type.code_review": "コードレビュー",
  "achievementRules.type.document": "文書",
  "achievementRules.type.rename": "名前を変更",
  "achievementRules.type.renameOf": "{name} の名前を変更",
  "achievementRules.type.add": "種類を追加",
  "achievementRules.type.keyRule":
    "識別名（key）は英小文字で始め、英小文字・数字・アンダースコア（_）で 2〜41 文字です。",
  "achievementRules.type.keyTaken": "同じ識別名（key）がすでにあります。",
  "achievementRules.evidence.github_pull_request": "PR",
  "achievementRules.evidence.github_review": "レビュー",
  "achievementRules.evidence.out_file": "結果ファイル",
  "achievementRules.evidence.conversation": "会話",
  "achievementRules.fields.pull_request":
    "共通 + リポジトリ・番号・状態・マージ時刻・変更行数",
  "achievementRules.fields.code_review":
    "共通 + リポジトリ・番号・レビュー結果・コミット",
  "achievementRules.fields.document": "共通 + パス・サイズ",
  "achievementRules.fields.custom": "共通（タイトル・リンク・根拠）",
  "achievementRules.rules.title": "ルール",
  "achievementRules.rules.description":
    "変更すると新しいバージョンができます。すでに数えた成果はその時のバージョンのまま残ります。",
  "achievementRules.rules.recent": "過去 30 日 {count} 件",
  "achievementRules.rules.useOf": "{title} を使用",
  "achievementRules.rules.luna": "AI 判定",
  "achievementRules.rules.always": "そのまま認定",
  "achievementRules.rules.review": "人の確認",
  "achievementRules.rules.waiting": "確認待ち {count}",
  "achievementRules.rules.typeInUse": "この種類を使う別のルールがあります。",
  "achievementRules.edit.title": "ルールを編集 — {title}",
  "achievementRules.edit.meta": "v{version} · {date}",
  "achievementRules.edit.metaBy": "v{version} · {date} {name} が作成",
  "achievementRules.edit.category": "区分",
  "achievementRules.edit.ruleTitle": "タイトル",
  "achievementRules.edit.type": "成果の種類",
  "achievementRules.edit.typeOption": "{key} — {name}（根拠: {evidence}）",
  "achievementRules.edit.newType": "新しい種類を作る…",
  "achievementRules.edit.typeHint":
    "他のルールが使っていない種類だけを選べます。保存される項目: {fields}。",
  "achievementRules.edit.customFields": "タイトル、リンク、根拠（{evidence}）",
  "achievementRules.edit.prStateHint": "PR の状態は根拠から読んで表示します。",
  "achievementRules.edit.definition": "成果の定義",
  "achievementRules.edit.length": "{count} / {max} 文字",
  "achievementRules.edit.prDefinitionHint":
    "AI が見るのは PR のタイトル・リポジトリ・状態・変更規模だけです。PR の本文と会話は送りません。「マージされた PR のみ」のような状態の条件もここに書きます。",
  "achievementRules.edit.judge": "判定方式",
  "achievementRules.edit.always":
    "そのまま認定 — 根拠ができたら条件なしで数えます。費用なし",
  "achievementRules.edit.luna":
    "AI 判定 — 上の定義を読んで根拠ごとにはい・いいえを決めます。根拠が変わると判定し直します",
  "achievementRules.edit.agents": "対象エージェント",
  "achievementRules.edit.allAgents": "すべてのエージェント",
  "achievementRules.edit.agentsLater":
    "エージェント別のルールは今後対応します。",
  "achievementRules.edit.nextVersion": "保存すると {version} ができます。",
  "achievementRules.edit.saveVersion": "新しいバージョンを保存",
  "achievementRules.edit.saved": "{title} v{version} を保存しました。",
};

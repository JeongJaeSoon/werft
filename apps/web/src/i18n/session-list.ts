export const sessionListKo = {
  "sessionList.column.title": "제목",
  "sessionList.column.agent": "에이전트",
  "sessionList.column.channel": "채널",
  "sessionList.column.started": "시작 시각",
  "sessionList.column.duration": "소요 시간",
  "sessionList.inProgress": "끝나지 않음",
  "sessionList.admin.running": "진행 중",
  "sessionList.admin.turnTimeHint": "끝난 턴의 합, 지금 도는 턴은 빠짐",
  "sessionList.filter.label": "상태로 보기",
  "sessionList.filter.all": "전체",
  "sessionList.filter.empty": "이 상태의 세션이 없습니다.",
  "sessionList.search": "제목이나 ID로 찾기",
  "sessionList.noMatch": "조건에 맞는 세션이 없습니다",
  "sessionList.noMatchHint": "필터나 검색어를 바꿔 보세요.",
  "sessionList.clearFilters": "필터 지우기",
  "sessionList.column.status": "상태",
  "sessionList.relation.label": "관계",
  "sessionList.relation.all": "모든 관계",
  "sessionList.relation.started": "내가 시작",
  "sessionList.relation.shared": "공유받음",
  "sessionList.relation.administered": "관리하는 에이전트",
  "sessionList.open": "세션 열기: {name}",
  "sessionList.unknown": "—",
  "sessionList.agentNone": "에이전트 없음",
  "sessionList.agentHidden": "볼 수 없는 에이전트",
  "sessionList.agentArchived": "보관됨",
  "sessionList.hidden":
    "볼 수 없는 세션 {count}개: 남의 DM과 비공개 세션, 내가 들어가 있지 않은 비공개 채널의 세션",
  "sessionList.hidden.one":
    "볼 수 없는 세션 1개: 남의 DM이나 비공개 세션, 또는 내가 들어가 있지 않은 비공개 채널의 세션",
  "sessionList.adminTitle": "세션 관리",
  "sessionList.admin.requester": "요청자",
  "sessionList.admin.source": "시작한 곳",
  "sessionList.admin.id": "ID",
  "sessionList.admin.started": "시작",
  "sessionList.admin.duration": "걸린 시간",
  "sessionList.admin.cost": "비용",
  "sessionList.admin.costSum": "비용 합계",
  "sessionList.admin.pageCount": "이 쪽 {count}개",
  "session.takeover.notice":
    "요청자가 비활성화되어 이 세션은 인계를 기다립니다. 인계하면 내가 요청자가 되고, 쌓인 입력이 다시 실행됩니다.",
  "session.takeover.open": "세션 인계하기",
  "session.takeover.title": "이 세션을 인계할까요?",
  "session.takeover.description": "사유는 감사 기록에 남습니다.",
  "session.takeover.reason": "사유",
  "session.takeover.reasonOptional": "사유 (선택)",
  "session.takeover.reasonRequired":
    "나에게 공유되지 않은 세션이라 사유가 필요합니다.",
  "session.takeover.reasonTooLong": "사유는 {max}자까지 쓸 수 있습니다.",
  "session.takeover.cancel": "취소",
  "session.takeover.submit": "인계하기",
  "session.takeover.submitting": "인계하는 중…",
  "session.takeover.done": "세션을 인계했습니다. 이제 내가 요청자입니다.",
  "sessionList.adminStop": "관리자 종료",
  "sessionList.adminStop.label": "관리자 종료: {name}",
  "session.adminStop.what":
    "이 세션을 바로 멈춥니다. 도는 턴이 있으면 실패로 끝나고, 기다리던 승인과 질문은 취소됩니다. 바깥에 이미 한 일은 되돌리지 않습니다.",
  "session.adminStop.undo":
    "요청자는 멈춘 세션을 재개할 수 없고, 이어서 하려면 이 에이전트로 새 세션을 엽니다.",
  "session.adminStop.reason": "이유",
  "session.adminStop.reasonHint":
    "감사 기록에 남고, 멈춘 이유로 요청자에게도 보입니다. {max}자까지.",
  "session.adminStop.reasonRequired": "이유를 입력하세요.",
  "session.adminStop.reasonTooLong": "이유는 {max}자까지 쓸 수 있습니다.",
  "session.adminStop.cancel": "취소",
  "session.adminStop.submitting": "멈추는 중…",
  "session.adminStop.notice": "관리자가 이 세션을 멈췄습니다. 이유: {reason}",
  "session.adminStop.meta": "관리자 종료 · {at}",
  "session.adminStop.refused":
    "관리자가 종료한 세션이라 이어 갈 수 없습니다. 새 세션을 시작하세요.",
  "session.shareChange": "바꾸기",
  "session.shareChange.label": "누가 보나 바꾸기",
  "session.shareChange.title": "누가 보나",
  "session.shareChange.description":
    "이 세션을 볼 사람을 고릅니다. 저장하면 바로 바뀝니다.",
  "session.shareChange.workspace": "팀이 보기",
  "session.shareChange.team": "고른 팀",
  "session.shareChange.people": "지정한 사람 {count}명(그대로)",
  "session.shareChange.people.one": "지정한 사람 1명(그대로)",
  "session.shareChange.private": "나만 보기",
  "session.shareChange.workspaceHint": "워크스페이스 모두가 봅니다.",
  "session.shareChange.workspaceLimitedHint": "이 에이전트의 팀 사람이 봅니다.",
  "session.shareChange.teamHint":
    "고른 팀의 지금 구성원이 봅니다. 내가 속한 팀에서 고릅니다.",
  "session.shareChange.peopleHint":
    "지정한 사람을 그대로 둡니다. 이 창에서는 사람을 더하거나 빼지 않습니다.",
  "session.shareChange.privateWarning":
    "좁히면 다시 넓힐 수 없습니다. 이 세션은 나만 보게 되고, 팀과 이어가려면 새 팀 세션을 엽니다.",
  "session.shareChange.leavesSlack":
    "저장하면 Slack 스레드에는 더 올리지 않고 웹에서만 이어 갑니다. 다시 넓혀도 스레드에 이어지지 않으며, 이미 올라간 글은 채널에 남습니다.",
  "session.shareChange.teams": "팀",
  "session.shareChange.teamsLoading": "내 팀을 읽는 중…",
  "session.shareChange.teamsFailed": "내 팀 목록을 읽지 못했습니다.",
  "session.shareChange.teamsNone": "내가 속한 팀이 없습니다.",
  "session.shareChange.teamsOther":
    "내가 속하지 않은 팀 {count}개는 그대로 둡니다.",
  "session.shareChange.teamsOther.one":
    "내가 속하지 않은 팀 1개는 그대로 둡니다.",
  "session.shareChange.teamsRequired": "팀을 하나 이상 고르세요.",
  "session.shareChange.cancel": "취소",
  "session.shareChange.submit": "저장",
  "session.shareChange.narrow": "나만 보기로 좁히기",
  "session.shareChange.submitting": "저장하는 중…",
  "session.shareChange.privateRefused":
    "나만 보는 세션은 넓힐 수 없습니다. 팀과 이어가려면 새 팀 세션을 엽니다.",
  "session.shareChange.conflict":
    "그사이 누가 보나가 바뀌었습니다. 창을 닫고 지금 값을 확인한 뒤 다시 하세요.",
};

export const sessionListEn: Record<keyof typeof sessionListKo, string> = {
  "sessionList.column.title": "Title",
  "sessionList.column.agent": "Agent",
  "sessionList.column.channel": "Channel",
  "sessionList.column.started": "Started",
  "sessionList.column.duration": "Duration",
  "sessionList.inProgress": "Not finished",
  "sessionList.admin.running": "In progress",
  "sessionList.admin.turnTimeHint":
    "Sum of finished turns; the turn running now is not counted",
  "sessionList.filter.label": "Show by status",
  "sessionList.filter.all": "All",
  "sessionList.filter.empty": "No sessions in this status.",
  "sessionList.search": "Find by title or ID",
  "sessionList.noMatch": "No sessions match",
  "sessionList.noMatchHint": "Try another filter or search.",
  "sessionList.clearFilters": "Clear filters",
  "sessionList.column.status": "Status",
  "sessionList.relation.label": "Relation",
  "sessionList.relation.all": "Any relation",
  "sessionList.relation.started": "Started by me",
  "sessionList.relation.shared": "Shared with me",
  "sessionList.relation.administered": "Agents I manage",
  "sessionList.open": "Open session: {name}",
  "sessionList.unknown": "—",
  "sessionList.agentNone": "No agent",
  "sessionList.agentHidden": "Agent you can't view",
  "sessionList.agentArchived": "Archived",
  "sessionList.hidden":
    "{count} sessions you can't see: others' DMs and private sessions, and sessions in private channels you are not in",
  "sessionList.hidden.one":
    "1 session you can't see: another person's DM or private session, or one in a private channel you are not in",
  "sessionList.adminTitle": "Sessions",
  "sessionList.admin.requester": "Requested by",
  "sessionList.admin.source": "Started from",
  "sessionList.admin.id": "ID",
  "sessionList.admin.started": "Started",
  "sessionList.admin.duration": "Duration",
  "sessionList.admin.cost": "Cost",
  "sessionList.admin.costSum": "Total cost",
  "sessionList.admin.pageCount": "{count} on this page",
  "session.takeover.notice":
    "This session's requester was disabled, so it waits for a takeover. Take it over to become its requester; its queued input then runs again.",
  "session.takeover.open": "Take over session",
  "session.takeover.title": "Take over this session?",
  "session.takeover.description": "The reason is kept in the audit log.",
  "session.takeover.reason": "Reason",
  "session.takeover.reasonOptional": "Reason (optional)",
  "session.takeover.reasonRequired":
    "This session is not shared with you, so a reason is required.",
  "session.takeover.reasonTooLong":
    "The reason can be at most {max} characters.",
  "session.takeover.cancel": "Cancel",
  "session.takeover.submit": "Take over",
  "session.takeover.submitting": "Taking over…",
  "session.takeover.done":
    "You took over the session and are now its requester.",
  "sessionList.adminStop": "Admin stop",
  "sessionList.adminStop.label": "Admin stop: {name}",
  "session.adminStop.what":
    "Stops this session at once. A running turn ends as failed, and pending approvals and questions are cancelled. What was already done outside is not undone.",
  "session.adminStop.undo":
    "The requester cannot resume it; to go on, they start a new session with this agent.",
  "session.adminStop.reason": "Reason",
  "session.adminStop.reasonHint":
    "Kept in the audit log and shown to the requester as the stop reason. Up to {max} characters.",
  "session.adminStop.reasonRequired": "Enter a reason.",
  "session.adminStop.reasonTooLong":
    "The reason can be at most {max} characters.",
  "session.adminStop.cancel": "Cancel",
  "session.adminStop.submitting": "Stopping…",
  "session.adminStop.notice": "An admin stopped this session. Reason: {reason}",
  "session.adminStop.meta": "Admin stop · {at}",
  "session.adminStop.refused":
    "An admin stopped this session, so it cannot go on. Start a new session.",
  "session.shareChange": "Change",
  "session.shareChange.label": "Change who can see it",
  "session.shareChange.title": "Who can see it",
  "session.shareChange.description":
    "Choose who sees this session. Saving changes it at once.",
  "session.shareChange.workspace": "Team",
  "session.shareChange.team": "Chosen teams",
  "session.shareChange.people": "{count} named people (as they are)",
  "session.shareChange.people.one": "1 named person (as they are)",
  "session.shareChange.private": "Only me",
  "session.shareChange.workspaceHint": "Everyone in the workspace can see it.",
  "session.shareChange.workspaceLimitedHint":
    "People on this agent's team can see it.",
  "session.shareChange.teamHint":
    "Current members of the chosen teams can see it. Choose from teams you are in.",
  "session.shareChange.peopleHint":
    "The named people stay as they are; this window does not add or remove anyone.",
  "session.shareChange.privateWarning":
    "Once narrowed, it cannot be widened again. Only you will see this session; to carry on with your team, open a new team session.",
  "session.shareChange.leavesSlack":
    "Once saved, nothing more is posted to the Slack thread and the session continues only on the web. Widening it later does not reconnect the thread, and messages already posted stay in the channel.",
  "session.shareChange.teams": "Teams",
  "session.shareChange.teamsLoading": "Reading your teams…",
  "session.shareChange.teamsFailed": "Could not read your teams.",
  "session.shareChange.teamsNone": "You are not in any team.",
  "session.shareChange.teamsOther":
    "{count} teams you are not in stay as they are.",
  "session.shareChange.teamsOther.one": "1 team you are not in stays as it is.",
  "session.shareChange.teamsRequired": "Choose at least one team.",
  "session.shareChange.cancel": "Cancel",
  "session.shareChange.submit": "Save",
  "session.shareChange.narrow": "Narrow to only me",
  "session.shareChange.submitting": "Saving…",
  "session.shareChange.privateRefused":
    "A session only you see cannot be widened. To carry on with your team, open a new team session.",
  "session.shareChange.conflict":
    "Who can see it changed meanwhile. Close this, check the current value and try again.",
};

export const sessionListJa: Record<keyof typeof sessionListKo, string> = {
  "sessionList.column.title": "タイトル",
  "sessionList.column.agent": "エージェント",
  "sessionList.column.channel": "チャネル",
  "sessionList.column.started": "開始",
  "sessionList.column.duration": "所要時間",
  "sessionList.inProgress": "未完了",
  "sessionList.admin.running": "進行中",
  "sessionList.admin.turnTimeHint":
    "終わったターンの合計。今動いているターンは含みません",
  "sessionList.filter.label": "状態で表示",
  "sessionList.filter.all": "すべて",
  "sessionList.filter.empty": "この状態のセッションはありません。",
  "sessionList.search": "タイトルやIDで探す",
  "sessionList.noMatch": "条件に合うセッションはありません",
  "sessionList.noMatchHint": "フィルターや検索語を変えてみてください。",
  "sessionList.clearFilters": "フィルターをクリア",
  "sessionList.column.status": "状態",
  "sessionList.relation.label": "関係",
  "sessionList.relation.all": "すべての関係",
  "sessionList.relation.started": "自分が開始",
  "sessionList.relation.shared": "共有されたもの",
  "sessionList.relation.administered": "管理するエージェント",
  "sessionList.open": "セッションを開く: {name}",
  "sessionList.unknown": "—",
  "sessionList.agentNone": "エージェントなし",
  "sessionList.agentHidden": "表示できないエージェント",
  "sessionList.agentArchived": "アーカイブ済み",
  "sessionList.hidden":
    "見られないセッション {count}件: 他の人のDMと非公開セッション、参加していない非公開チャンネルのセッション",
  "sessionList.hidden.one":
    "見られないセッション 1件: 他の人のDMか非公開セッション、または参加していない非公開チャンネルのセッション",
  "sessionList.adminTitle": "セッション管理",
  "sessionList.admin.requester": "依頼者",
  "sessionList.admin.source": "開始元",
  "sessionList.admin.id": "ID",
  "sessionList.admin.started": "開始",
  "sessionList.admin.duration": "所要時間",
  "sessionList.admin.cost": "費用",
  "sessionList.admin.costSum": "費用合計",
  "sessionList.admin.pageCount": "このページ {count}件",
  "session.takeover.notice":
    "依頼者が無効化されたため、このセッションは引き継ぎを待っています。引き継ぐとあなたが依頼者になり、たまっている入力がまた実行されます。",
  "session.takeover.open": "セッションを引き継ぐ",
  "session.takeover.title": "このセッションを引き継ぎますか？",
  "session.takeover.description": "理由は監査記録に残ります。",
  "session.takeover.reason": "理由",
  "session.takeover.reasonOptional": "理由（任意）",
  "session.takeover.reasonRequired":
    "あなたに共有されていないセッションのため、理由が必要です。",
  "session.takeover.reasonTooLong": "理由は{max}文字までです。",
  "session.takeover.cancel": "キャンセル",
  "session.takeover.submit": "引き継ぐ",
  "session.takeover.submitting": "引き継ぎ中…",
  "session.takeover.done":
    "セッションを引き継ぎました。あなたが依頼者になりました。",
  "sessionList.adminStop": "管理者による終了",
  "sessionList.adminStop.label": "管理者による終了: {name}",
  "session.adminStop.what":
    "このセッションをすぐに止めます。実行中のターンは失敗で終わり、待っていた承認と質問は取り消されます。外部で済んだことは元に戻りません。",
  "session.adminStop.undo":
    "依頼者は止めたセッションを再開できません。続けるには、このエージェントで新しいセッションを開きます。",
  "session.adminStop.reason": "理由",
  "session.adminStop.reasonHint":
    "監査ログに残り、停止理由として依頼者にも表示されます。{max} 文字まで。",
  "session.adminStop.reasonRequired": "理由を入力してください。",
  "session.adminStop.reasonTooLong": "理由は{max}文字までです。",
  "session.adminStop.cancel": "キャンセル",
  "session.adminStop.submitting": "停止中…",
  "session.adminStop.notice":
    "管理者がこのセッションを停止しました。理由: {reason}",
  "session.adminStop.meta": "管理者による終了 · {at}",
  "session.adminStop.refused":
    "管理者が終了したセッションのため、続けられません。新しいセッションを開始してください。",
  "session.shareChange": "変更",
  "session.shareChange.label": "表示できる人を変更",
  "session.shareChange.title": "表示できる人",
  "session.shareChange.description":
    "このセッションを見られる人を選びます。保存するとすぐに変わります。",
  "session.shareChange.workspace": "チーム",
  "session.shareChange.team": "選んだチーム",
  "session.shareChange.people": "指定した人 {count} 人（そのまま）",
  "session.shareChange.people.one": "指定した人 1 人（そのまま）",
  "session.shareChange.private": "自分だけ",
  "session.shareChange.workspaceHint": "ワークスペースの全員が見られます。",
  "session.shareChange.workspaceLimitedHint":
    "このエージェントのチームの人が見られます。",
  "session.shareChange.teamHint":
    "選んだチームの現在のメンバーが見られます。自分が所属するチームから選びます。",
  "session.shareChange.peopleHint":
    "指定した人はそのままにします。この画面では人を追加・削除しません。",
  "session.shareChange.privateWarning":
    "狭めると再び広げられません。このセッションは自分だけが見られるようになり、チームと続けるには新しいチームのセッションを開きます。",
  "session.shareChange.leavesSlack":
    "保存すると、Slack のスレッドにはこれ以上投稿されず、Web だけで続きます。あとで広げてもスレッドにはつながらず、投稿済みのメッセージはチャンネルに残ります。",
  "session.shareChange.teams": "チーム",
  "session.shareChange.teamsLoading": "自分のチームを読み込んでいます…",
  "session.shareChange.teamsFailed": "自分のチーム一覧を読み込めませんでした。",
  "session.shareChange.teamsNone": "所属しているチームがありません。",
  "session.shareChange.teamsOther":
    "所属していないチーム {count} 件はそのままにします。",
  "session.shareChange.teamsOther.one":
    "所属していないチーム 1 件はそのままにします。",
  "session.shareChange.teamsRequired": "チームを 1 つ以上選んでください。",
  "session.shareChange.cancel": "キャンセル",
  "session.shareChange.submit": "保存",
  "session.shareChange.narrow": "自分だけに狭める",
  "session.shareChange.submitting": "保存しています…",
  "session.shareChange.privateRefused":
    "自分だけのセッションは広げられません。チームと続けるには新しいチームのセッションを開きます。",
  "session.shareChange.conflict":
    "その間に表示できる人が変わりました。閉じて現在の値を確認し、もう一度行ってください。",
};

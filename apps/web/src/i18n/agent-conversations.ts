export const agentConversationsKo = {
  "agent.tabs.conversations": "대화",
  "agent.conversations.title": "대화",
  "agent.conversations.hint":
    "이 에이전트가 받은 대화 턴을 최근 것부터 봅니다. 언제, 누구의 요청으로, 어떻게 끝났고 얼마가 들었는지 보입니다. 줄을 누르면 주고받은 글을 봅니다. 비공개 채널과 DM의 턴도 함께 보이지만, 그 글과 판단 까닭은 대화에 참여한 사람만 봅니다.",
  "agent.conversations.forbidden":
    "대화 기록은 워크스페이스 어드민과 이 에이전트의 관리자만 봅니다.",
  "agent.conversations.dm.title": "개인 대화",
  "agent.conversations.dm.hint":
    "켜면 이 에이전트를 쓸 수 있는 사람이 에이전트와 1:1로 대화할 수 있습니다. 웹 콘솔과 Slack DM에 함께 적용됩니다.",
  "agent.conversations.dm.on": "켜짐",
  "agent.conversations.dm.off": "꺼짐",
  "agent.conversations.dm.saved": "개인 대화 설정을 저장했습니다.",
  "agent.conversations.loading": "대화를 불러오는 중",
  "agent.conversations.empty": "아직 대화가 없습니다",
  "agent.conversations.emptyHint":
    "Slack이나 웹에서 이 에이전트를 부르면 대화 턴이 여기에 쌓입니다.",
  "agent.conversations.initiator.label": "시작한 쪽",
  "agent.conversations.initiator.all": "전체",
  "agent.conversations.initiator.person": "사람",
  "agent.conversations.initiator.agent": "에이전트",
  "agent.conversations.column.started": "시작",
  "agent.conversations.column.requester": "요청자",
  "agent.conversations.column.outcome": "결과",
  "agent.conversations.column.model": "모델",
  "agent.conversations.column.tokens": "토큰",
  "agent.conversations.column.cost": "비용",
  "agent.conversations.column.links": "링크",
  "agent.conversations.endedAt": "종료",
  "agent.conversations.notEnded": "아직 끝나지 않음",
  "agent.conversations.requester.user": "사용자 {id}",
  "agent.conversations.requester.slack_user": "Slack 사용자",
  "agent.conversations.requester.slack_bot": "Slack 봇",
  "agent.conversations.requester.operator": "운영자",
  "agent.conversations.requester.unknown": "알 수 없음",
  "agent.conversations.decision.reply": "답하기",
  "agent.conversations.decision.route_to_task": "작업 세션으로 넘김",
  "agent.conversations.decision.spawn_task": "새 작업 세션 시작",
  "agent.conversations.decision.no_reply": "답하지 않음",
  "agent.conversations.decision.propose_task": "작업 제안",
  "agent.conversations.state.running": "진행 중",
  "agent.conversations.state.decided": "결정함",
  "agent.conversations.state.no_decision": "결정 없이 끝남",
  "agent.conversations.state.voided_by_delete": "메시지 삭제로 무효",
  "agent.conversations.limit.model_call_limit": "모델 호출 한도",
  "agent.conversations.limit.tool_call_limit": "도구 호출 한도",
  "agent.conversations.limit.time_limit": "시간 한도",
  "agent.conversations.limitBy.runner": "런타임",
  "agent.conversations.limitBy.server": "서버",
  "agent.conversations.limitReached": "{limit}에 닿음 ({by})",
  "agent.conversations.refusal.budget":
    "이번 달 예산 한도에 닿아 모델을 부르지 못함",
  "agent.conversations.refusal.budgetReserve":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산 기준을 넘어 모델을 부르지 않음",
  "agent.conversations.refusal.unknown_price_tokens":
    "단가 미상 모델이라(또는 이번 달 이 예산에 비용을 셀 수 없는 호출이 있어서) 비용을 셀 수 없어 모델을 부르지 않음",
  "agent.conversations.noModel": "없음",
  "agent.conversations.tokensIn": "입력 {count}",
  "agent.conversations.tokensOut": "출력 {count}",
  "agent.conversations.unpriced": "집계 전 호출 {count}건",
  "agent.conversations.slackThread": "Slack 스레드",
  "agent.conversations.taskSession": "스레드의 작업 세션",
  "agent.conversations.details": "자세히",
  "agent.conversations.detailsOf": "{time}에 시작한 대화 턴 자세히 보기",
  "agent.conversations.withheld":
    "이 대화의 내용은 참여한 사람만 볼 수 있습니다",
  "agent.conversations.readTools": "읽은 것: {tools}",
  "agent.conversations.tool.read_thread": "Slack 스레드",
  "agent.conversations.tool.read_channel_summary": "채널 요약",
  "agent.conversations.tool.read_turns": "지난 대화",
  "agent.conversations.tool.list_open_tasks": "열린 작업",
  "agent.conversations.tool.read_task_progress": "스레드 작업 진행",
  "agent.conversations.detail.title": "대화 턴",
  "agent.conversations.detail.description":
    "에이전트가 받은 글과 판단, 답을 봅니다.",
  "agent.conversations.detail.loading": "대화 턴을 불러오는 중",
  "agent.conversations.detail.reason": "판단 까닭",
  "agent.conversations.detail.noReason": "남긴 까닭이 없습니다",
  "agent.conversations.detail.tools": "읽은 것",
  "agent.conversations.detail.noTools": "읽은 것이 없습니다",
  "agent.conversations.detail.toolsUnknown":
    "읽은 것을 기록하기 전의 턴이라 알 수 없습니다",
  "agent.conversations.detail.message": "받은 글",
  "agent.conversations.detail.noMessage": "글로 받은 요청이 아닙니다",
  "agent.conversations.detail.slackOnlyMessage":
    "Slack에서 받은 글입니다. 본문은 Slack에서 봅니다.",
  "agent.conversations.detail.source.web": "웹 콘솔",
  "agent.conversations.detail.source.slack": "Slack",
  "agent.conversations.detail.answer": "에이전트 답",
  "agent.conversations.detail.proposalText": "제안 글",
  "agent.conversations.detail.proposal": "작업 제안",
  "agent.conversations.proposal.pending": "처리 전",
  "agent.conversations.proposal.effect.proposed": "제안함",
  "agent.conversations.proposal.effect.open_proposal":
    "열린 제안이 있어 내지 않음",
  "agent.conversations.proposal.effect.open_work":
    "진행 중인 작업이 있어 내지 않음",
  "agent.conversations.proposal.effect.expired_without_new_signal":
    "만료된 제안 뒤 새 글이 없어 내지 않음",
  "agent.conversations.proposal.effect.rollout_not_on":
    "부르면 답하기가 꺼져 있어 내지 않음",
  "agent.conversations.proposal.effect.no_thread":
    "올릴 스레드가 없어 내지 않음",
  "agent.conversations.proposal.state.open": "열려 있음",
  "agent.conversations.proposal.state.withdrawn": "원문이 지워져 거둠",
  "agent.conversations.proposal.result.started": "시작됨",
  "agent.conversations.proposal.result.ignored": "무시됨",
  "agent.conversations.proposal.result.expired": "만료됨",
  "agent.conversations.proposal.result.completed": "완료됨",
  "agent.conversations.proposal.result.failed": "실패함",
  "agent.conversations.proposal.start": "시작",
  "agent.conversations.proposal.start.started": "작업을 시작했습니다.",
  "agent.conversations.proposal.start.already_started": "이미 시작되었습니다.",
  "agent.conversations.proposal.start.expired":
    "만료됨: 기한이 지나 시작하지 않았습니다.",
  "agent.conversations.proposal.start.refused":
    "이 채널에서 작업을 요청할 권한이 없어 시작하지 않았습니다.",
  "agent.conversations.proposal.start.unavailable":
    "지금은 시작할 수 없습니다.",
  "agent.conversations.proposal.start.unlinked":
    "Slack 계정을 연결해야 시작할 수 있습니다.",
  "agent.conversations.detail.body.loading":
    "Slack에서 글을 불러오는 중입니다. 잠시 뒤 다시 엽니다.",
  "agent.conversations.detail.body.not_loaded":
    "스레드가 길어 이 글까지 읽지 못했습니다. Slack에서 봅니다.",
  "agent.conversations.detail.body.unavailable": "글을 불러오지 못했습니다",
  "agent.conversations.detail.body.deleted": "Slack에서 지워진 글입니다",
  "agent.conversations.detail.openInSlack": "Slack에서 보기",
  "agent.conversations.detail.close": "닫기",
} as const;

export const agentConversationsEn: Record<
  keyof typeof agentConversationsKo,
  string
> = {
  "agent.tabs.conversations": "Conversations",
  "agent.conversations.title": "Conversations",
  "agent.conversations.hint":
    "The conversation turns this agent took, newest first: when, at whose request, how each ended and what it cost. Open a row to read what was said. Turns in private channels and DMs are listed too, but their messages and reasons are shown only to the people in that conversation.",
  "agent.conversations.forbidden":
    "Only workspace admins and this agent's admins see its conversations.",
  "agent.conversations.dm.title": "One-to-one conversations",
  "agent.conversations.dm.hint":
    "When on, people who can use this agent can talk with it one to one. This applies to the web console and Slack DMs alike.",
  "agent.conversations.dm.on": "On",
  "agent.conversations.dm.off": "Off",
  "agent.conversations.dm.saved": "One-to-one conversation setting saved.",
  "agent.conversations.loading": "Loading conversations",
  "agent.conversations.empty": "No conversations yet",
  "agent.conversations.emptyHint":
    "Conversation turns appear here once someone calls this agent in Slack or on the web.",
  "agent.conversations.initiator.label": "Started by",
  "agent.conversations.initiator.all": "All",
  "agent.conversations.initiator.person": "Person",
  "agent.conversations.initiator.agent": "Agent",
  "agent.conversations.column.started": "Started",
  "agent.conversations.column.requester": "Requester",
  "agent.conversations.column.outcome": "Outcome",
  "agent.conversations.column.model": "Model",
  "agent.conversations.column.tokens": "Tokens",
  "agent.conversations.column.cost": "Cost",
  "agent.conversations.column.links": "Links",
  "agent.conversations.endedAt": "Ended",
  "agent.conversations.notEnded": "Not ended yet",
  "agent.conversations.requester.user": "User {id}",
  "agent.conversations.requester.slack_user": "Slack user",
  "agent.conversations.requester.slack_bot": "Slack bot",
  "agent.conversations.requester.operator": "Operator",
  "agent.conversations.requester.unknown": "Unknown",
  "agent.conversations.decision.reply": "Reply",
  "agent.conversations.decision.route_to_task": "Handed to a task session",
  "agent.conversations.decision.spawn_task": "Started a task session",
  "agent.conversations.decision.no_reply": "No reply",
  "agent.conversations.decision.propose_task": "Proposed a task",
  "agent.conversations.state.running": "Running",
  "agent.conversations.state.decided": "Decided",
  "agent.conversations.state.no_decision": "Ended without a decision",
  "agent.conversations.state.voided_by_delete": "Void: a message was deleted",
  "agent.conversations.limit.model_call_limit": "model call limit",
  "agent.conversations.limit.tool_call_limit": "tool call limit",
  "agent.conversations.limit.time_limit": "time limit",
  "agent.conversations.limitBy.runner": "runtime",
  "agent.conversations.limitBy.server": "server",
  "agent.conversations.limitReached": "Reached the {limit} ({by})",
  "agent.conversations.refusal.budget":
    "The model wasn't called: this month's budget limit was reached",
  "agent.conversations.refusal.budgetReserve":
    "The model wasn't called: this call's highest expected cost ({cost}) goes past what is left of the budget",
  "agent.conversations.refusal.unknown_price_tokens":
    "The model wasn't called: it has no known price (or this budget had a call this month whose cost could not be counted), so the cost can't be counted",
  "agent.conversations.noModel": "None",
  "agent.conversations.tokensIn": "In {count}",
  "agent.conversations.tokensOut": "Out {count}",
  "agent.conversations.unpriced": "{count} calls not counted yet",
  "agent.conversations.slackThread": "Slack thread",
  "agent.conversations.taskSession": "Task session in the thread",
  "agent.conversations.details": "Details",
  "agent.conversations.detailsOf": "Details of the turn started {time}",
  "agent.conversations.withheld":
    "Only the people in this conversation can see what was said",
  "agent.conversations.readTools": "Read: {tools}",
  "agent.conversations.tool.read_thread": "Slack thread",
  "agent.conversations.tool.read_channel_summary": "Channel summary",
  "agent.conversations.tool.read_turns": "Earlier turns",
  "agent.conversations.tool.list_open_tasks": "Open tasks",
  "agent.conversations.tool.read_task_progress": "Thread task progress",
  "agent.conversations.detail.title": "Conversation turn",
  "agent.conversations.detail.description":
    "What the agent was sent, how it decided and what it answered.",
  "agent.conversations.detail.loading": "Loading the conversation turn",
  "agent.conversations.detail.reason": "Reason",
  "agent.conversations.detail.noReason": "No reason was left",
  "agent.conversations.detail.tools": "Read",
  "agent.conversations.detail.noTools": "Nothing was read",
  "agent.conversations.detail.toolsUnknown":
    "Not known: this turn is from before reads were recorded",
  "agent.conversations.detail.message": "Message",
  "agent.conversations.detail.noMessage": "This request was not a message",
  "agent.conversations.detail.slackOnlyMessage":
    "This message came from Slack. Read its text in Slack.",
  "agent.conversations.detail.source.web": "Web console",
  "agent.conversations.detail.source.slack": "Slack",
  "agent.conversations.detail.answer": "Agent's answer",
  "agent.conversations.detail.proposalText": "Proposal text",
  "agent.conversations.detail.proposal": "Task proposal",
  "agent.conversations.proposal.pending": "Not handled yet",
  "agent.conversations.proposal.effect.proposed": "Proposed",
  "agent.conversations.proposal.effect.open_proposal":
    "Not posted: a proposal is already open",
  "agent.conversations.proposal.effect.open_work":
    "Not posted: work is already open",
  "agent.conversations.proposal.effect.expired_without_new_signal":
    "Not posted: nothing new since a proposal expired",
  "agent.conversations.proposal.effect.rollout_not_on":
    "Not posted: answer when called is off",
  "agent.conversations.proposal.effect.no_thread":
    "Not posted: no thread to post in",
  "agent.conversations.proposal.state.open": "Open",
  "agent.conversations.proposal.state.withdrawn":
    "Withdrawn: its message was deleted",
  "agent.conversations.proposal.result.started": "Started",
  "agent.conversations.proposal.result.ignored": "Ignored",
  "agent.conversations.proposal.result.expired": "Expired",
  "agent.conversations.proposal.result.completed": "Completed",
  "agent.conversations.proposal.result.failed": "Failed",
  "agent.conversations.proposal.start": "Start",
  "agent.conversations.proposal.start.started": "Task started.",
  "agent.conversations.proposal.start.already_started": "Already started.",
  "agent.conversations.proposal.start.expired":
    "Expired: past its time, so it did not start.",
  "agent.conversations.proposal.start.refused":
    "You may not ask for a task in this channel, so it did not start.",
  "agent.conversations.proposal.start.unavailable": "It cannot start now.",
  "agent.conversations.proposal.start.unlinked":
    "Link your Slack account to start it.",
  "agent.conversations.detail.body.loading":
    "Loading the message from Slack. Open it again shortly.",
  "agent.conversations.detail.body.not_loaded":
    "The thread is too long to read as far as this message. View it in Slack.",
  "agent.conversations.detail.body.unavailable":
    "The message could not be loaded",
  "agent.conversations.detail.body.deleted":
    "This message was deleted in Slack",
  "agent.conversations.detail.openInSlack": "View in Slack",
  "agent.conversations.detail.close": "Close",
};

export const agentConversationsJa: Record<
  keyof typeof agentConversationsKo,
  string
> = {
  "agent.tabs.conversations": "会話",
  "agent.conversations.title": "会話",
  "agent.conversations.hint":
    "このエージェントが受けた会話ターンを新しい順に表示します。いつ、誰の依頼で、どう終わり、いくらかかったかを表示します。行を開くとやり取りした内容を見られます。プライベートチャンネルとDMのターンも含みますが、その内容と判断の理由は会話の参加者だけが見られます。",
  "agent.conversations.forbidden":
    "会話の記録は、ワークスペースの adminとこのエージェントの管理者だけが見られます。",
  "agent.conversations.dm.title": "1対1の会話",
  "agent.conversations.dm.hint":
    "オンにすると、このエージェントを使える人が1対1で会話できます。ウェブコンソールと Slack の DM の両方に適用されます。",
  "agent.conversations.dm.on": "オン",
  "agent.conversations.dm.off": "オフ",
  "agent.conversations.dm.saved": "1対1の会話の設定を保存しました。",
  "agent.conversations.loading": "会話を読み込み中",
  "agent.conversations.empty": "まだ会話はありません",
  "agent.conversations.emptyHint":
    "Slackやウェブでこのエージェントを呼ぶと、会話ターンがここに表示されます。",
  "agent.conversations.initiator.label": "開始した側",
  "agent.conversations.initiator.all": "すべて",
  "agent.conversations.initiator.person": "人",
  "agent.conversations.initiator.agent": "エージェント",
  "agent.conversations.column.started": "開始",
  "agent.conversations.column.requester": "依頼者",
  "agent.conversations.column.outcome": "結果",
  "agent.conversations.column.model": "モデル",
  "agent.conversations.column.tokens": "トークン",
  "agent.conversations.column.cost": "コスト",
  "agent.conversations.column.links": "リンク",
  "agent.conversations.endedAt": "終了",
  "agent.conversations.notEnded": "まだ終わっていません",
  "agent.conversations.requester.user": "ユーザー {id}",
  "agent.conversations.requester.slack_user": "Slackユーザー",
  "agent.conversations.requester.slack_bot": "Slackボット",
  "agent.conversations.requester.operator": "オペレーター",
  "agent.conversations.requester.unknown": "不明",
  "agent.conversations.decision.reply": "返信",
  "agent.conversations.decision.route_to_task": "作業セッションに引き継ぎ",
  "agent.conversations.decision.spawn_task": "作業セッションを開始",
  "agent.conversations.decision.no_reply": "返信しない",
  "agent.conversations.decision.propose_task": "作業を提案",
  "agent.conversations.state.running": "実行中",
  "agent.conversations.state.decided": "決定済み",
  "agent.conversations.state.no_decision": "決定せずに終了",
  "agent.conversations.state.voided_by_delete": "メッセージ削除で無効",
  "agent.conversations.limit.model_call_limit": "モデル呼び出しの上限",
  "agent.conversations.limit.tool_call_limit": "ツール呼び出しの上限",
  "agent.conversations.limit.time_limit": "時間の上限",
  "agent.conversations.limitBy.runner": "ランタイム",
  "agent.conversations.limitBy.server": "サーバー",
  "agent.conversations.limitReached": "{limit}に到達（{by}）",
  "agent.conversations.refusal.budget":
    "今月の予算上限に達したため、モデルを呼び出せませんでした",
  "agent.conversations.refusal.budgetReserve":
    "この呼び出しの最大見込み費用（{cost}）が予算の残りの基準を超えるため、モデルを呼び出しませんでした",
  "agent.conversations.refusal.unknown_price_tokens":
    "単価不明のモデルのため（または今月この予算に費用を数えられない呼び出しがあったため）費用を数えられず、モデルを呼び出しませんでした",
  "agent.conversations.noModel": "なし",
  "agent.conversations.tokensIn": "入力 {count}",
  "agent.conversations.tokensOut": "出力 {count}",
  "agent.conversations.unpriced": "未集計の呼び出し {count}件",
  "agent.conversations.slackThread": "Slackスレッド",
  "agent.conversations.taskSession": "スレッドの作業セッション",
  "agent.conversations.details": "詳細",
  "agent.conversations.detailsOf": "{time}に開始した会話ターンの詳細",
  "agent.conversations.withheld": "この会話の内容は参加者だけが見られます",
  "agent.conversations.readTools": "読んだもの: {tools}",
  "agent.conversations.tool.read_thread": "Slackスレッド",
  "agent.conversations.tool.read_channel_summary": "チャンネルの要約",
  "agent.conversations.tool.read_turns": "過去の会話",
  "agent.conversations.tool.list_open_tasks": "開いている作業",
  "agent.conversations.tool.read_task_progress": "スレッドの作業の進捗",
  "agent.conversations.detail.title": "会話ターン",
  "agent.conversations.detail.description":
    "エージェントが受け取ったメッセージ、判断、返信を表示します。",
  "agent.conversations.detail.loading": "会話ターンを読み込み中",
  "agent.conversations.detail.reason": "判断の理由",
  "agent.conversations.detail.noReason": "理由は残されていません",
  "agent.conversations.detail.tools": "読んだもの",
  "agent.conversations.detail.noTools": "読んだものはありません",
  "agent.conversations.detail.toolsUnknown":
    "記録を始める前のターンのため、わかりません",
  "agent.conversations.detail.message": "受け取ったメッセージ",
  "agent.conversations.detail.noMessage": "メッセージによる依頼ではありません",
  "agent.conversations.detail.slackOnlyMessage":
    "Slackで受け取ったメッセージです。本文はSlackで見てください。",
  "agent.conversations.detail.source.web": "ウェブコンソール",
  "agent.conversations.detail.source.slack": "Slack",
  "agent.conversations.detail.answer": "エージェントの返信",
  "agent.conversations.detail.proposalText": "提案文",
  "agent.conversations.detail.proposal": "作業の提案",
  "agent.conversations.proposal.pending": "処理前",
  "agent.conversations.proposal.effect.proposed": "提案済み",
  "agent.conversations.proposal.effect.open_proposal":
    "開いている提案があるため出さず",
  "agent.conversations.proposal.effect.open_work":
    "進行中の作業があるため出さず",
  "agent.conversations.proposal.effect.expired_without_new_signal":
    "期限切れの提案以後に新しい投稿がないため出さず",
  "agent.conversations.proposal.effect.rollout_not_on":
    "「呼ばれたら答える」がオフのため出さず",
  "agent.conversations.proposal.effect.no_thread":
    "投稿するスレッドがないため出さず",
  "agent.conversations.proposal.state.open": "受付中",
  "agent.conversations.proposal.state.withdrawn": "元の投稿が削除され取り下げ",
  "agent.conversations.proposal.result.started": "開始済み",
  "agent.conversations.proposal.result.ignored": "無視",
  "agent.conversations.proposal.result.expired": "期限切れ",
  "agent.conversations.proposal.result.completed": "完了",
  "agent.conversations.proposal.result.failed": "失敗",
  "agent.conversations.proposal.start": "開始",
  "agent.conversations.proposal.start.started": "作業を開始しました。",
  "agent.conversations.proposal.start.already_started":
    "すでに開始されています。",
  "agent.conversations.proposal.start.expired":
    "期限切れ: 期限が過ぎたため開始しませんでした。",
  "agent.conversations.proposal.start.refused":
    "このチャンネルで作業を依頼する権限がないため開始しませんでした。",
  "agent.conversations.proposal.start.unavailable": "今は開始できません。",
  "agent.conversations.proposal.start.unlinked":
    "開始するには Slack アカウントの連携が必要です。",
  "agent.conversations.detail.body.loading":
    "Slackからメッセージを読み込み中です。少し後でもう一度開いてください。",
  "agent.conversations.detail.body.not_loaded":
    "スレッドが長く、このメッセージまで読めませんでした。Slackで見てください。",
  "agent.conversations.detail.body.unavailable":
    "メッセージを読み込めませんでした",
  "agent.conversations.detail.body.deleted": "Slackで削除されたメッセージです",
  "agent.conversations.detail.openInSlack": "Slackで見る",
  "agent.conversations.detail.close": "閉じる",
};

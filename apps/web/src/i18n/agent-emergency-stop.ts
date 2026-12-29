export const agentEmergencyStopKo = {
  "agent.estop.status": "긴급 정지됨",
  "agent.estop.statusShort": "긴급 정지됨",
  "agent.estop.by": "{who}님이 {at}에 멈췄습니다. 이유: {reason}",
  "agent.estop.byUnknown": "{at}에 멈췄습니다. 이유: {reason}",
  "agent.estop.row": "에이전트 긴급 정지",
  "agent.estop.rowHint":
    "열린 세션을 모두 바로 멈추고, 다시 켤 때까지 새 세션과 대화를 받지 않습니다. 이 에이전트의 관리자, 담당 팀과 추가한 팀의 팀 멤버, 워크스페이스 오너가 누를 수 있습니다.",
  "agent.estop.action": "긴급 정지",
  "agent.estop.title": "{agent} 긴급 정지",
  "agent.estop.what":
    "열린 세션을 모두 바로 멈추고, 기다리던 승인과 질문은 취소합니다.",
  "agent.estop.whatOpen":
    "열린 세션 {open}개를 바로 멈추고, 기다리던 승인과 질문은 취소합니다.",
  "agent.estop.turns": "하던 일 {turns}개는 실패로 끝납니다.",
  "agent.estop.turnsOne": "하던 일 1개는 실패로 끝납니다.",
  "agent.estop.turnsNone": "지금 하던 일은 없습니다.",
  "agent.estop.new":
    "다시 켤 때까지 새 세션과 대화를 받지 않습니다. Slack 채널과 루틴에서 오는 것도 받지 않습니다.",
  "agent.estop.undo":
    "되돌리기: 이 에이전트의 관리자나 워크스페이스 오너가 [다시 켜기]를 누르면 새 세션을 다시 받습니다. 멈춘 세션은 저절로 이어지지 않고, 세션에 쓸 수 있는 사람이 [다시 시작]으로 재개합니다. 바깥에 이미 한 일(push 등)은 되돌리지 않습니다.",
  "agent.estop.reason": "이유",
  "agent.estop.reasonHint":
    "감사 기록에 남고, 이 에이전트를 쓰는 사람에게도 보입니다. 500자까지.",
  "agent.estop.notice": "세션 요청자에게 보이는 글",
  "agent.estop.noticeText":
    "에이전트 관리자나 팀 멤버, 오너가 이 에이전트를 긴급 정지해 세션이 멈췄습니다.",
  "agent.estop.reasonRequired": "이유를 입력하세요.",
  "agent.estop.reasonTooLong": "이유는 {max}자 이하로 입력하세요.",
  "agent.estop.submitting": "멈추는 중",
  "agent.estop.done":
    "긴급 정지했습니다. 입력을 받던 세션 {sessions}개와 턴 {turns}개를 멈추고, 보내지 않은 게시물 {posts}개를 취소했습니다.",
  "agent.estop.resumeAction": "다시 켜기",
  "agent.estop.resumeTitle": "{agent} 다시 켜기",
  "agent.estop.resumeBody":
    "다시 켜면 새 세션과 대화를 다시 받습니다. 저장본이 있던 세션은 일시 정지된 채 저절로 이어지지 않으니, 세션을 제어할 수 있는 사람이 [다시 시작]으로 이어 가야 합니다. 저장본이 없던 세션은 바로 새 글을 받습니다.",
  "agent.estop.resumeReasonHint": "감사 기록에 남습니다. 500자까지.",
  "agent.estop.resumeSubmitting": "켜는 중",
  "agent.estop.resumed": "다시 켰습니다. 새 세션과 대화를 다시 받습니다.",
  "agent.estop.sessionWhy": "에이전트가 긴급 정지됨",
  "agent.estop.sessionOff":
    "에이전트가 긴급 정지되어 이 세션이 멈췄습니다. 에이전트 관리자나 오너가 에이전트를 다시 켠 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
  "agent.estop.sessionOffOpen":
    "에이전트가 긴급 정지되어 이 세션은 새 글을 받지 않습니다. 에이전트 관리자나 오너가 에이전트를 다시 켜면 바로 다시 받습니다.",
  "agent.estop.sessionOffOn":
    "에이전트가 다시 켜졌습니다. 이 세션은 저절로 이어지지 않으니, [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
  "agent.estop.onAgain": "에이전트가 다시 켜졌습니다.",
  "agent.estop.sessionOffTold":
    "이 세션은 멈춰 있습니다. 다시 시작할 수 있는 사람이 [다시 시작]을 누르면 이어서 쓸 수 있습니다.",
  "agent.estop.channel":
    "#{channel} 채널에서 에이전트가 긴급 정지되어 이 세션이 멈췄습니다.",
  "agent.estop.channelPrivate":
    "비공개 채널에서 에이전트가 긴급 정지되어 이 세션이 멈췄습니다.",
  "agent.estop.channelOff":
    "채널의 긴급 정지를 푼 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
  "agent.estop.channelOffOpen":
    "채널의 긴급 정지를 풀면 바로 새 글을 보낼 수 있습니다.",
  "agent.estop.channelOthers":
    "다른 긴급 정지도 함께 걸려 있습니다. 모두 풀린 뒤 [다시 시작]을 누르면 이어서 쓸 수 있습니다. 저절로 이어지지는 않습니다.",
  "agent.estop.channelOthersOpen":
    "다른 긴급 정지도 함께 걸려 있습니다. 모두 풀리면 바로 새 글을 보낼 수 있습니다.",
  "agent.estop.channelWhy": "채널에서 에이전트가 긴급 정지됨",
  "agent.estop.sessionLine": "긴급 정지 · {who} · {at} · 이유: {reason}",
  "agent.estop.sessionLineUnknown": "긴급 정지 · {at} · 이유: {reason}",
  "agent.estop.sessionLineAt": "긴급 정지 · {at}",
  "agent.estop.newSessionBlocked":
    "긴급 정지된 에이전트라 세션을 시작할 수 없습니다. 에이전트 관리자나 오너가 다시 켜면 시작할 수 있습니다.",
  "agent.estop.stepNotRunnable":
    "에이전트가 긴급 정지되어 새 세션이 이 에이전트를 쓰지 않습니다. 에이전트 관리자나 오너가 다시 켜면 쓰입니다.",
};

export const agentEmergencyStopEn: Record<
  keyof typeof agentEmergencyStopKo,
  string
> = {
  "agent.estop.status": "Emergency stop",
  "agent.estop.statusShort": "E-stop",
  "agent.estop.by": "Stopped by {who}, {at}. Reason: {reason}",
  "agent.estop.byUnknown": "Stopped {at}. Reason: {reason}",
  "agent.estop.row": "Emergency-stop the agent",
  "agent.estop.rowHint":
    "Stops every open session at once and takes no new session or conversation until it is turned on again. This agent's managers, the team members of its managing team and additional teams, and workspace owners can press it.",
  "agent.estop.action": "Emergency stop",
  "agent.estop.title": "Emergency-stop {agent}",
  "agent.estop.what":
    "Stops all its open sessions at once and cancels pending approvals and questions.",
  "agent.estop.whatOpen":
    "Stops its {open} open sessions at once and cancels pending approvals and questions.",
  "agent.estop.turns": "{turns} pieces of work under way end as failed.",
  "agent.estop.turnsOne": "The 1 piece of work under way ends as failed.",
  "agent.estop.turnsNone": "No work is under way.",
  "agent.estop.new":
    "Until it is turned on again it takes no new session or conversation, from Slack channels and routines included.",
  "agent.estop.undo":
    "To undo: one of this agent's managers or a workspace owner presses Turn on, and it takes new sessions again. Stopped sessions do not go on by themselves; someone who can write to a session presses Resume on it. What was already done outside (a push, say) is not undone.",
  "agent.estop.reason": "Reason",
  "agent.estop.reasonHint":
    "Kept in the audit log and shown to people who use this agent. Up to 500 characters.",
  "agent.estop.notice": "What the session's requester sees",
  "agent.estop.noticeText":
    "An agent manager, a team member or an owner emergency-stopped this agent, so the session stopped.",
  "agent.estop.reasonRequired": "Enter a reason.",
  "agent.estop.reasonTooLong": "Keep the reason to {max} characters or fewer.",
  "agent.estop.submitting": "Stopping",
  "agent.estop.done":
    "Emergency-stopped: stopped {turns} turns and {sessions} sessions that were taking input, and cancelled {posts} unsent posts.",
  "agent.estop.resumeAction": "Turn on",
  "agent.estop.resumeTitle": "Turn {agent} on again",
  "agent.estop.resumeBody":
    "Once it is on, it takes new sessions and conversations again. A session that had a checkpoint stays paused and does not go on by itself: someone who can control the session presses Resume on it. A session with no checkpoint takes new messages straight away.",
  "agent.estop.resumeReasonHint":
    "Kept in the audit log. Up to 500 characters.",
  "agent.estop.resumeSubmitting": "Turning on",
  "agent.estop.resumed":
    "Turned on again. It takes new sessions and conversations again.",
  "agent.estop.sessionWhy": "The agent is emergency-stopped",
  "agent.estop.sessionOff":
    "The agent was emergency-stopped, so this session stopped. Once an agent manager or an owner turns the agent on again, press Resume to write here again. It does not go on by itself.",
  "agent.estop.sessionOffOpen":
    "The agent is emergency-stopped, so this session takes no new messages. It takes them again as soon as an agent manager or an owner turns the agent on.",
  "agent.estop.sessionOffOn":
    "The agent is on again. This session does not go on by itself: press Resume to write here again.",
  "agent.estop.onAgain": "The agent is on again.",
  "agent.estop.sessionOffTold":
    "This session is on hold. You can write here again once someone who can resume it presses Resume.",
  "agent.estop.channel":
    "The agent was emergency-stopped in #{channel}, so this session stopped.",
  "agent.estop.channelPrivate":
    "The agent was emergency-stopped in a private channel, so this session stopped.",
  "agent.estop.channelOff":
    "Once the channel's emergency stop is lifted, press Resume to write here again. It does not continue on its own.",
  "agent.estop.channelOffOpen":
    "You can send new messages as soon as the channel's emergency stop is lifted.",
  "agent.estop.channelOthers":
    "Another emergency stop is also in effect. Once all of them are lifted, press Resume to write here again. It does not go on by itself.",
  "agent.estop.channelOthersOpen":
    "Another emergency stop is also in effect. You can send new messages as soon as all of them are lifted.",
  "agent.estop.channelWhy": "The agent is emergency-stopped in the channel",
  "agent.estop.sessionLine": "Emergency stop · {who} · {at} · Reason: {reason}",
  "agent.estop.sessionLineUnknown": "Emergency stop · {at} · Reason: {reason}",
  "agent.estop.sessionLineAt": "Emergency stop · {at}",
  "agent.estop.newSessionBlocked":
    "This agent is emergency-stopped, so no session can start. It can once an agent manager or an owner turns it on.",
  "agent.estop.stepNotRunnable":
    "The agent is emergency-stopped, so new sessions do not use it. They do once an agent manager or an owner turns it on again.",
};

export const agentEmergencyStopJa: Record<
  keyof typeof agentEmergencyStopKo,
  string
> = {
  "agent.estop.status": "緊急停止中",
  "agent.estop.statusShort": "緊急停止中",
  "agent.estop.by": "{who} が {at} に停止しました。理由: {reason}",
  "agent.estop.byUnknown": "{at} に停止しました。理由: {reason}",
  "agent.estop.row": "エージェントを緊急停止",
  "agent.estop.rowHint":
    "開いているセッションをすべてすぐに止め、再びオンにするまで新しいセッションと会話を受け付けません。このエージェントの管理者、担当チームと追加したチームのチームメンバー、ワークスペースオーナーが押せます。",
  "agent.estop.action": "緊急停止",
  "agent.estop.title": "{agent} を緊急停止",
  "agent.estop.what":
    "開いているセッションをすべてすぐに止め、待っていた承認と質問は取り消します。",
  "agent.estop.whatOpen":
    "開いているセッション {open} 件をすぐに止め、待っていた承認と質問は取り消します。",
  "agent.estop.turns": "進行中の作業 {turns} 件は失敗で終わります。",
  "agent.estop.turnsOne": "進行中の作業 1 件は失敗で終わります。",
  "agent.estop.turnsNone": "進行中の作業はありません。",
  "agent.estop.new":
    "再びオンにするまで、新しいセッションと会話を受け付けません。Slack チャンネルとルーティンからのものも受け付けません。",
  "agent.estop.undo":
    "元に戻す: このエージェントの管理者かワークスペースオーナーが [オンにする] を押すと、新しいセッションを再び受け付けます。止めたセッションは自動では続かず、セッションに書き込める人が [再開] で再開します。外部で済んだこと（push など）は元に戻りません。",
  "agent.estop.reason": "理由",
  "agent.estop.reasonHint":
    "監査ログに残り、このエージェントを使う人にも表示されます。500 文字まで。",
  "agent.estop.notice": "セッションの依頼者に表示される文",
  "agent.estop.noticeText":
    "エージェント管理者、チームメンバー、オーナーのいずれかがこのエージェントを緊急停止したため、セッションが止まりました。",
  "agent.estop.reasonRequired": "理由を入力してください。",
  "agent.estop.reasonTooLong": "理由は {max} 文字以内で入力してください。",
  "agent.estop.submitting": "停止中",
  "agent.estop.done":
    "緊急停止しました。入力を受け付けていたセッション {sessions} 件とターン {turns} 件を止め、未送信の投稿 {posts} 件を取り消しました。",
  "agent.estop.resumeAction": "オンにする",
  "agent.estop.resumeTitle": "{agent} を再びオンにする",
  "agent.estop.resumeBody":
    "オンにすると、新しいセッションと会話を再び受け付けます。チェックポイントのあったセッションは一時停止したまま自動では続かないため、セッションを操作できる人が [再開] で続けます。チェックポイントのなかったセッションはすぐに新しいメッセージを受け付けます。",
  "agent.estop.resumeReasonHint": "監査ログに残ります。500 文字まで。",
  "agent.estop.resumeSubmitting": "オンにしています",
  "agent.estop.resumed":
    "再びオンにしました。新しいセッションと会話を再び受け付けます。",
  "agent.estop.sessionWhy": "エージェントが緊急停止中",
  "agent.estop.sessionOff":
    "エージェントが緊急停止されたため、このセッションは止まりました。エージェント管理者かオーナーがエージェントを再びオンにした後、[再開] を押すと続けて書けます。自動では続きません。",
  "agent.estop.sessionOffOpen":
    "エージェントが緊急停止中のため、このセッションは新しいメッセージを受け付けません。エージェント管理者かオーナーがエージェントを再びオンにすると、すぐにまた受け付けます。",
  "agent.estop.sessionOffOn":
    "エージェントは再びオンになりました。このセッションは自動では続かないため、[再開] を押すと続けて書けます。",
  "agent.estop.onAgain": "エージェントは再びオンになりました。",
  "agent.estop.sessionOffTold":
    "このセッションは止まっています。再開できる人が [再開] を押すと続けて書けます。",
  "agent.estop.channel":
    "#{channel} チャンネルでエージェントが緊急停止されたため、このセッションは止まりました。",
  "agent.estop.channelPrivate":
    "非公開チャンネルでエージェントが緊急停止されたため、このセッションは止まりました。",
  "agent.estop.channelOff":
    "チャンネルの緊急停止を解除した後、[再開] を押すと続けて書けます。自動では続きません。",
  "agent.estop.channelOffOpen":
    "チャンネルの緊急停止を解除すると、すぐに新しいメッセージを送れます。",
  "agent.estop.channelOthers":
    "ほかの緊急停止もかかっています。すべて解除された後、[再開] を押すと続けて書けます。自動では続きません。",
  "agent.estop.channelOthersOpen":
    "ほかの緊急停止もかかっています。すべて解除されると、すぐに新しいメッセージを送れます。",
  "agent.estop.channelWhy": "チャンネルでエージェントが緊急停止中",
  "agent.estop.sessionLine": "緊急停止 · {who} · {at} · 理由: {reason}",
  "agent.estop.sessionLineUnknown": "緊急停止 · {at} · 理由: {reason}",
  "agent.estop.sessionLineAt": "緊急停止 · {at}",
  "agent.estop.newSessionBlocked":
    "緊急停止中のエージェントのため、セッションを開始できません。エージェント管理者かオーナーがオンにすると開始できます。",
  "agent.estop.stepNotRunnable":
    "エージェントが緊急停止中のため、新しいセッションはこのエージェントを使いません。エージェント管理者かオーナーが再びオンにすると使われます。",
};

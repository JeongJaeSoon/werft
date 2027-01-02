/**
 * Work one agent handed another: the line of the session that handed it on,
 * the session that does it, and the tab that lists it. `{agent}` is an
 * agent's name; `{agents}` a name, or how many there are; `{link}` is where a
 * link to the session stands.
 */
export const sessionHandoffsKo = {
  "session.handoff.request": "맡김",
  "session.handoff.question": "질문",
  "session.handoff.answer": "답",
  "session.handoff.result": "결과",
  "session.handoff.decline": "하지 못함",
  "session.handoff.see": "세션 보기",
  "session.handoff.seeLabel": "{agent} 세션 보기",
  "session.handoff.to": "{giver} → {agent}",
  "session.handoff.waiting": "{agents}의 답을 기다리는 중",
  "session.handoff.held": "{agents}에게 맡긴 일이 사람의 말을 기다리는 중",
  "session.handoff.approval": "{agents}에게 맡긴 일이 사람의 답을 기다리는 중",
  "session.handoff.done": "{agents}에게 맡긴 일 끝남",
  "session.handoff.partly": "{agents}에게 맡긴 일 끝남 · {count}개는 하지 못함",
  "session.handoff.failed": "{agents}에게 맡긴 일을 하지 못함",
  "session.handoff.stopped": "{agents}에게 맡긴 일이 멈춤",
  "session.handoff.oneMessage": "메시지 1개",
  "session.handoff.messages": "메시지 {count}개",
  "session.handoff.agents2": "에이전트 둘",
  "session.handoff.agents3": "에이전트 셋",
  "session.handoff.agents": "에이전트 {count}개",
  "session.handoff.someAgent": "에이전트",
  "session.handoff.hidden":
    "{agent}의 세션을 볼 수 있는 사람만 내용을 볼 수 있습니다.",
  "session.handoff.end.agent_unavailable":
    "{agent}: 부탁한 사람이 쓸 수 없는 에이전트라 시작하지 못했습니다.",
  "session.handoff.end.agent_paused":
    "{agent}: 에이전트가 멈춰 있어 시작하지 못했습니다.",
  "session.handoff.end.no_budget":
    "{agent}: 이 에이전트에 남은 예산이 없어 하지 못했습니다.",
  "session.handoff.end.budget_too_small":
    "{agent}: 이 에이전트에 예산이 조금 남아 있지만 모델을 한 번 부르기에는 모자라 하지 못했습니다.",
  "session.handoff.end.budget_held":
    "{agent}: 이 에이전트가 하고 있는 다른 일이 남은 예산을 잡아 두고 있어 하지 못했습니다. 그 일이 끝난 뒤 다시 맡겨 보세요.",
  "session.handoff.end.session_limit":
    "{agent}: 맡은 세션이 정해진 한도에 닿아 끝내지 못했습니다.",
  "session.handoff.end.unknown_price":
    "{agent}: 모델의 단가를 알 수 없어 비용을 셀 수 없기 때문에 하지 못했습니다. 워크스페이스 오너에게 알려 주세요.",
  "session.handoff.end.asker_gone":
    "{agent}: 부탁한 사람이 지금은 일을 시작할 수 없어 시작하지 못했습니다.",
  "session.handoff.end.could_not_start": "{agent}: 일을 시작하지 못했습니다.",
  "session.handoff.end.not_answered":
    "{agent}: 승인이나 답을 기한 안에 받지 못해 끝났습니다.",
  "session.handoff.end.failed": "{agent}: 답을 내지 못하고 끝났습니다.",
  "session.handoff.end.stopped": "{agent}: 맡긴 일만 따로 멈췄습니다.",
  "session.handoff.end.giver_stopped":
    "{agent}: 맡긴 쪽이 멈추거나 새로 시작해 함께 멈췄습니다.",
  "session.handoff.end.source_deleted":
    "{agent}: 부탁이 나온 메시지가 삭제되어 멈췄습니다.",
  "session.handoff.heldWhy":
    "{agent}: 같은 말이 되풀이되어 멈췄습니다. 여기에 메시지를 쓰면 이어 갑니다.",
  "session.handoff.by": "맡긴 에이전트 {link}",
  "session.handoff.from": "맡긴 곳",
  "session.handoff.fromSession": "{agent}의 세션",
  "session.handoff.fromConversation": "{agent}의 대화",
  "session.handoff.shareSession": "맡긴 세션을 볼 수 있는 사람",
  "session.handoff.shareConversation": "맡긴 대화를 볼 수 있는 사람",
  "session.handoff.wrote": "{agent}의 메시지",
  "session.handoff.cameBack": "맡긴 일의 답이 돌아와 이어서 함",
  "session.handoff.closed":
    "다른 에이전트가 맡긴 일입니다. 더 부탁할 것은 {link}에게 말해 주세요.",
  "session.handoff.original": "원래 세션",
  "session.handoff.pieceClosed":
    "나눠서 하는 일의 하나입니다. 더 부탁할 것은 {link}에 말해 주세요.",
  "session.handoff.pieceAlone": "나눠서 하는 일의 하나입니다.",
  "session.handoff.tab": "맡긴 일",
  "session.handoff.count": "맡긴 일 {count}개",
  "session.handoff.sum": "맡긴 일 {amount}",
  "session.handoff.cost": "비용은 일한 에이전트의 예산에서 나갑니다.",
  "session.handoff.stopsToo": "이 세션을 멈추면 맡긴 일도 함께 멈춥니다.",
  "session.handoff.endsToo": "맡긴 일도 함께 멈춥니다.",
  "session.handoff.stopOnly": "맡긴 일만 멈추기",
  "session.handoff.stopOnlyConsequence":
    "맡긴 일을 하던 세션을 닫습니다. 이 세션은 그대로 이어 갑니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
  "session.handoff.stopAsked": "맡긴 일을 멈추도록 요청했습니다.",
  "session.handoff.noTitle": "제목 없음",
  "session.handoff.withheld": "볼 수 없는 세션",
  "session.handoff.state.opening": "시작하는 중",
  "session.handoff.state.done": "마침",
  "session.handoff.state.declined": "하지 못함",
  "session.handoff.state.failed": "하지 못함",
  "session.handoff.state.stopped": "멈춤",
  "session.handoff.state.working": "진행 중",
  "session.handoff.state.asking": "답을 기다리는 중",
  "session.handoff.state.held": "사람의 말을 기다리는 중",
} as const;

export const sessionHandoffsEn: Record<keyof typeof sessionHandoffsKo, string> =
  {
    "session.handoff.request": "Request",
    "session.handoff.question": "Question",
    "session.handoff.answer": "Answer",
    "session.handoff.result": "Result",
    "session.handoff.decline": "Could not do it",
    "session.handoff.see": "View session",
    "session.handoff.seeLabel": "View the session of {agent}",
    "session.handoff.to": "{giver} → {agent}",
    "session.handoff.waiting": "Waiting for {agents}",
    "session.handoff.held": "Work handed to {agents} waits for a person",
    "session.handoff.approval": "Work handed to {agents} waits for a person",
    "session.handoff.done": "{agents} finished the work",
    "session.handoff.partly":
      "Work handed to {agents} is over · {count} not done",
    "session.handoff.failed": "{agents} could not do the work",
    "session.handoff.stopped": "Work handed to {agents} was stopped",
    "session.handoff.oneMessage": "1 message",
    "session.handoff.messages": "{count} messages",
    "session.handoff.agents2": "2 agents",
    "session.handoff.agents3": "3 agents",
    "session.handoff.agents": "{count} agents",
    "session.handoff.someAgent": "an agent",
    "session.handoff.hidden":
      "Only people who can see the session of {agent} can read this.",
    "session.handoff.end.agent_unavailable":
      "{agent}: it did not start, as the person who asked cannot use this agent.",
    "session.handoff.end.agent_paused":
      "{agent}: it did not start, as the agent is stopped.",
    "session.handoff.end.no_budget":
      "{agent}: not done, as the agent has no budget left.",
    "session.handoff.end.budget_too_small":
      "{agent}: not done, as the agent has a little budget left but too little for one model call.",
    "session.handoff.end.budget_held":
      "{agent}: not done, as other work the agent is doing held what is left of its budget. Hand it over again once that work ends.",
    "session.handoff.end.session_limit":
      "{agent}: not finished, as its session reached a limit set for it.",
    "session.handoff.end.unknown_price":
      "{agent}: not done, as the model's price is not known and its cost cannot be counted. Let a workspace owner know.",
    "session.handoff.end.asker_gone":
      "{agent}: it did not start, as the person who asked cannot start work now.",
    "session.handoff.end.could_not_start": "{agent}: it could not start.",
    "session.handoff.end.not_answered":
      "{agent}: it ended, as nobody gave the approval or answer it needed in time.",
    "session.handoff.end.failed": "{agent}: it ended without an answer.",
    "session.handoff.end.stopped":
      "{agent}: only the handed-over work was stopped.",
    "session.handoff.end.giver_stopped":
      "{agent}: it stopped when the agent that handed it over was stopped or started over.",
    "session.handoff.end.source_deleted":
      "{agent}: it stopped, as the message the request came from was deleted.",
    "session.handoff.heldWhy":
      "{agent}: it stopped because the two kept saying the same. Write a message here to go on.",
    "session.handoff.by": "Handed over by {link}",
    "session.handoff.from": "Handed over in",
    "session.handoff.fromSession": "Session of {agent}",
    "session.handoff.fromConversation": "Conversation with {agent}",
    "session.handoff.shareSession":
      "People who can see the session that handed it over",
    "session.handoff.shareConversation":
      "People who can see the conversation it came from",
    "session.handoff.wrote": "Message from {agent}",
    "session.handoff.cameBack":
      "Went on with what came back of the handed-over work",
    "session.handoff.closed":
      "Another agent handed this over. Ask {link} for anything more.",
    "session.handoff.original": "Original session",
    "session.handoff.pieceClosed":
      "This is one piece of a larger job. Ask for anything more in {link}.",
    "session.handoff.pieceAlone": "This is one piece of a larger job.",
    "session.handoff.tab": "Handed over",
    "session.handoff.count": "Handed over: {count}",
    "session.handoff.sum": "Handed-over work {amount}",
    "session.handoff.cost":
      "The cost comes out of the budget of the agent that did the work.",
    "session.handoff.stopsToo":
      "Stopping this session also stops the work it handed over.",
    "session.handoff.endsToo": "The work it handed over stops too.",
    "session.handoff.stopOnly": "Stop only the handed-over work",
    "session.handoff.stopOnlyConsequence":
      "This closes the sessions doing the handed-over work. This session goes on. Anything already done outside (commits, pushes) is not undone.",
    "session.handoff.stopAsked": "Asked the handed-over work to stop.",
    "session.handoff.noTitle": "No title",
    "session.handoff.withheld": "A session you cannot see",
    "session.handoff.state.opening": "Starting",
    "session.handoff.state.done": "Done",
    "session.handoff.state.declined": "Could not do it",
    "session.handoff.state.failed": "Could not do it",
    "session.handoff.state.stopped": "Stopped",
    "session.handoff.state.working": "In progress",
    "session.handoff.state.asking": "Waiting for an answer",
    "session.handoff.state.held": "Waiting for a person",
  };

export const sessionHandoffsJa: Record<keyof typeof sessionHandoffsKo, string> =
  {
    "session.handoff.request": "依頼",
    "session.handoff.question": "質問",
    "session.handoff.answer": "回答",
    "session.handoff.result": "結果",
    "session.handoff.decline": "できませんでした",
    "session.handoff.see": "セッションを見る",
    "session.handoff.seeLabel": "{agent}のセッションを見る",
    "session.handoff.to": "{giver} → {agent}",
    "session.handoff.waiting": "{agents}の回答を待っています",
    "session.handoff.held": "{agents}への依頼が人の返事を待っています",
    "session.handoff.approval":
      "{agents}に依頼した作業が人の回答を待っています",
    "session.handoff.done": "{agents}への依頼が完了",
    "session.handoff.partly": "{agents}への依頼が終了 · {count}件は未完了",
    "session.handoff.failed": "{agents}は依頼された作業を完了できませんでした",
    "session.handoff.stopped": "{agents}への依頼が停止",
    "session.handoff.oneMessage": "メッセージ 1件",
    "session.handoff.messages": "メッセージ {count}件",
    "session.handoff.agents2": "2つのエージェント",
    "session.handoff.agents3": "3つのエージェント",
    "session.handoff.agents": "{count}個のエージェント",
    "session.handoff.someAgent": "エージェント",
    "session.handoff.hidden":
      "{agent}のセッションを見られる人だけが内容を見られます。",
    "session.handoff.end.agent_unavailable":
      "{agent}: 依頼した人が使えないエージェントのため、開始できませんでした。",
    "session.handoff.end.agent_paused":
      "{agent}: エージェントが停止しているため、開始できませんでした。",
    "session.handoff.end.no_budget":
      "{agent}: このエージェントの予算が残っていないため、作業できませんでした。",
    "session.handoff.end.budget_too_small":
      "{agent}: このエージェントの予算は少し残っていますが、モデルを1回呼び出すには足りないため、作業できませんでした。",
    "session.handoff.end.budget_held":
      "{agent}: このエージェントが進めているほかの作業が残りの予算を確保していたため、作業できませんでした。その作業が終わってから、もう一度依頼してください。",
    "session.handoff.end.session_limit":
      "{agent}: 引き受けたセッションが決められた上限に達したため、完了できませんでした。",
    "session.handoff.end.unknown_price":
      "{agent}: モデルの単価がわからず費用を計算できないため、作業できませんでした。ワークスペースオーナーに知らせてください。",
    "session.handoff.end.asker_gone":
      "{agent}: 依頼した人が今は作業を始められないため、開始できませんでした。",
    "session.handoff.end.could_not_start":
      "{agent}: 作業を開始できませんでした。",
    "session.handoff.end.not_answered":
      "{agent}: 承認や回答を期限までに受け取れず、終わりました。",
    "session.handoff.end.failed": "{agent}: 回答を出せないまま終わりました。",
    "session.handoff.end.stopped": "{agent}: 依頼した作業だけを止めました。",
    "session.handoff.end.giver_stopped":
      "{agent}: 依頼元が停止したか最初からやり直したため、一緒に止まりました。",
    "session.handoff.end.source_deleted":
      "{agent}: 依頼のもとになったメッセージが削除されたため、止まりました。",
    "session.handoff.heldWhy":
      "{agent}: 同じやり取りが続いたため止まりました。ここにメッセージを書くと続けます。",
    "session.handoff.by": "依頼元のエージェント {link}",
    "session.handoff.from": "依頼元",
    "session.handoff.fromSession": "{agent}のセッション",
    "session.handoff.fromConversation": "{agent}との会話",
    "session.handoff.shareSession": "依頼元のセッションを見られる人",
    "session.handoff.shareConversation": "依頼元の会話を見られる人",
    "session.handoff.wrote": "{agent}からのメッセージ",
    "session.handoff.cameBack": "依頼した作業の回答を受けて続行",
    "session.handoff.closed":
      "ほかのエージェントから依頼された作業です。追加の依頼は{link}に伝えてください。",
    "session.handoff.original": "元のセッション",
    "session.handoff.pieceClosed":
      "分けて進めている作業の一つです。追加の依頼は{link}に書いてください。",
    "session.handoff.pieceAlone": "分けて進めている作業の一つです。",
    "session.handoff.tab": "依頼した作業",
    "session.handoff.count": "依頼した作業 {count}件",
    "session.handoff.sum": "依頼分 {amount}",
    "session.handoff.cost":
      "費用は、作業したエージェントの予算から引かれます。",
    "session.handoff.stopsToo":
      "このセッションを止めると、依頼した作業も止まります。",
    "session.handoff.endsToo": "依頼した作業も止まります。",
    "session.handoff.stopOnly": "依頼した作業だけを止める",
    "session.handoff.stopOnlyConsequence":
      "依頼した作業をしているセッションを閉じます。このセッションはそのまま続きます。すでに外で行った作業（コミットやプッシュなど）は元に戻りません。",
    "session.handoff.stopAsked": "依頼した作業を止めるよう求めました。",
    "session.handoff.noTitle": "タイトルなし",
    "session.handoff.withheld": "見られないセッション",
    "session.handoff.state.opening": "開始しています",
    "session.handoff.state.done": "完了",
    "session.handoff.state.declined": "できませんでした",
    "session.handoff.state.failed": "できませんでした",
    "session.handoff.state.stopped": "停止",
    "session.handoff.state.working": "進行中",
    "session.handoff.state.asking": "回答待ち",
    "session.handoff.state.held": "人の返事待ち",
  };

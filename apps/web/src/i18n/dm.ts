/** A person's one-to-one conversations with agents, under 작업 > 대화. */
export const dmKo = {
  "dm.title": "대화",
  "dm.description":
    "에이전트와 1:1로 나눈 대화입니다. 에이전트가 개인 대화를 받지 않을 때도 지난 대화는 읽을 수 있습니다.",
  "dm.agents.title": "에이전트",
  "dm.agents.empty": "대화할 수 있는 에이전트가 없습니다.",
  "dm.agents.off": "개인 대화를 받지 않습니다",
  "dm.agents.pick": "에이전트를 고르면 대화 주제가 보입니다.",
  "dm.topics.title": "주제",
  "dm.topics.empty": "아직 이 에이전트와 나눈 대화가 없습니다.",
  "dm.topics.off": "개인 대화가 꺼져 있습니다",
  "dm.topics.more": "주제 더 보기",
  "dm.topics.pick": "주제를 고르면 글이 보입니다.",
  "dm.topics.stale":
    "아래는 앞서 받은 주제 목록입니다. 지금과 다를 수 있습니다.",
  "dm.topic.noMessage": "글이 없는 주제",
  "dm.topic.fromSlack": "Slack에서 시작한 주제",
  "dm.topic.taskSession": "작업 세션으로 이어짐",
  "dm.topic.webUnavailable": "남아 있지 않은 글",
  "dm.topics.new": "새 주제",
  "dm.topic.newTitle": "새 주제",
  "dm.topic.newBody": "첫 글을 보내면 주제가 생깁니다.",
  "dm.composer.label": "에이전트에게 보낼 글",
  "dm.composer.send": "보내기",
  "dm.composer.hint": "Enter로 보내고, Shift+Enter로 줄을 바꿉니다.",
  "dm.composer.sending": "보내는 중",
  "dm.composer.sent": "보냈습니다.",
  "dm.composer.failed": "보내지 못했습니다. 쓴 글은 그대로 있습니다.",
  "dm.composer.resend": "다시 보내기",
  "dm.composer.wait":
    "보내는 글이 많아 잠시 뒤에 보낼 수 있습니다. 쓴 글은 그대로 있습니다.",
  "dm.composer.invalid":
    "보낼 수 없는 글입니다. 너무 길거나 보낼 수 없는 글자가 들어 있습니다.",
  "dm.composer.conflict":
    "앞서 보낸 글과 맞지 않아 보내지 못했습니다. 한 번 더 보내십시오.",
  "dm.composer.slackUnlinked":
    "Slack 계정을 연결하지 않아 이 대화는 Slack에 남지 않습니다.",
  "dm.composer.slackLink": "Slack 계정 연결",
  "dm.status.answering": "답하는 중",
  "dm.status.answered": "답함",
  "dm.status.noReply": "답하지 않음",
  "dm.status.handedToTask": "작업으로 넘김",
  "dm.status.dmTurnedOff": "개인 대화가 꺼져 끝남",
  "dm.status.failed": "답하지 못함",
  "dm.status.none": "답 없음",
  "dm.messages.title": "글",
  "dm.messages.earlier": "이전 글 보기",
  "dm.messages.meWeb": "나 (웹 콘솔)",
  "dm.messages.meSlack": "나 (Slack)",
  "dm.messages.agent": "에이전트",
  "dm.messages.stale": "아래는 앞서 받은 글입니다. 지금과 다를 수 있습니다.",
  "dm.composerOff":
    "이 에이전트는 지금 개인 대화를 받지 않습니다. 지난 대화는 읽을 수 있습니다.",
  "dm.composer.notOn":
    "이 에이전트는 아직 대화를 받지 않습니다. 여기서 보낸 글은 처리되지 않습니다.",
  "dm.answer.table": "{n}번째 답에 든 표",
  "dm.answer.unavailable": "남아 있지 않은 답입니다.",
  "dm.answer.read": "읽은 곳: {channels}",
  "dm.answer.found": "검색으로 찾음: {channels}",
  "dm.answer.readDays": "{channel}(지난 {days}일)",
  "dm.answer.readDays.one": "{channel}(지난 1일)",
  "dm.answer.channelsMore": "{channels} 외 {count}곳",
  "dm.newTab": "(새 탭에서 열림)",
  "dm.slackLink": "Slack에서 보기",
  "dm.noReply": "답하지 않기로 했습니다.",
  "dm.handedToTask": "작업으로 넘겼습니다.",
  "dm.wait.retrying": "다시 시도하고 있습니다.",
  "dm.wait.queued": "앞선 요청을 처리하고 있습니다. 곧 답합니다.",
  "dm.ended.deleted": "읽던 글이 지워져 답하지 않았습니다.",
  "dm.ended.budget": "에이전트의 이번 달 예산을 다 써서 답하지 못했습니다.",
  "dm.ended.budgetZero":
    "에이전트에 월 예산이 없어 답하지 못했습니다. 워크스페이스 어드민이 예산을 정하면 바로 쓸 수 있습니다.",
  "dm.ended.budgetReserve":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산({left})보다 커서 모델을 부르지 않았습니다. 이 에이전트의 월 예산을 올리면 이어서 쓸 수 있습니다.",
  "dm.ended.budgetShort":
    "이 에이전트의 이번 달 예산이 모자라 모델을 부르지 않았습니다. 워크스페이스 어드민에게 월 예산을 올려 달라고 하세요.",
  "dm.ended.budgetReserveAsk":
    "이번 호출의 최대 예상 비용({cost})이 남은 예산({left})보다 커서 모델을 부르지 않았습니다. 워크스페이스 어드민에게 월 예산을 올려 달라고 하세요.",
  "dm.ended.unknownPrice":
    "모델 가격을 알 수 없어 답하지 못했습니다. 관리자에게 알려 주십시오.",
  "dm.ended.modelCalls": "모델을 너무 여러 번 불러 답을 멈췄습니다.",
  "dm.ended.toolCalls": "도구를 너무 여러 번 불러 답을 멈췄습니다.",
  "dm.ended.time": "답하는 데 너무 오래 걸려 멈췄습니다.",
  "dm.ended.notTaken":
    "지금은 답할 수 없습니다. 잠시 뒤 다시 불러 주세요. 계속되면 워크스페이스 어드민에게 알려 주세요.",
  "dm.ended.leaseExpired": "답하던 실행기가 응답하지 않아 멈췄습니다.",
  "dm.ended.stopped": "관리자가 멈춰 답하지 않았습니다.",
  "dm.ended.dmTurnedOff": "개인 대화가 꺼져 답하지 못했습니다.",
  "dm.ended.failed": "답하지 못했습니다.",
  "dm.notStarted.agentDeleted": "에이전트가 지워져 처리되지 않았습니다.",
  "dm.notStarted.agentArchived": "에이전트가 보관되어 처리되지 않았습니다.",
  "dm.notStarted.agentPaused": "에이전트가 멈춰 있어 처리되지 않았습니다.",
  "dm.notStarted.dmOff": "개인 대화가 꺼져 이 글은 처리되지 않았습니다.",
  "dm.notStarted.notOn":
    "에이전트가 아직 대화를 받지 않아 처리되지 않았습니다.",
  "dm.notStarted.noRelease": "에이전트에 지금 설정이 없어 처리되지 않았습니다.",
  "dm.notStarted.connection": "모델 연결을 쓸 수 없어 처리되지 않았습니다.",
  "dm.notStarted.tooLong": "글이 너무 길어 처리되지 않았습니다.",
  "dm.notStarted.canStart": "아직 처리되지 않았습니다.",
  "dm.notStarted.unknown": "알 수 없는 까닭으로 처리되지 않았습니다.",
  "dm.body.loading": "Slack에서 쓴 글을 불러오는 중입니다.",
  "dm.body.deleted": "Slack에서 지워진 글입니다.",
  "dm.body.notLoaded": "Slack에서 쓴 글입니다. 이 화면에서는 읽지 않았습니다.",
  "dm.body.slackUnavailable": "Slack에서 쓴 글을 불러오지 못했습니다.",
  "dm.body.webUnavailable": "남아 있지 않은 글입니다.",
  "dm.mirror.pending": "Slack에 보내는 중",
  "dm.mirror.unconfirmed": "Slack 반영을 확인하지 못했습니다",
  "dm.mirror.resend": "Slack에 다시 보내기",
  "dm.back.agents": "에이전트 목록",
  "dm.back.topics": "주제 목록",
  "dm.notFound.agentTitle": "이 에이전트를 찾을 수 없습니다",
  "dm.notFound.agentBody":
    "지워졌거나 볼 수 없는 에이전트입니다. 에이전트 목록에서 다시 고르십시오.",
  "dm.notFound.topicTitle": "이 주제를 찾을 수 없습니다",
  "dm.notFound.topicBody":
    "내 대화에 없는 주제입니다. 주제 목록에서 다시 고르십시오.",
};

export const dmEn: Record<keyof typeof dmKo, string> = {
  "dm.title": "Conversations",
  "dm.description":
    "Your one-to-one conversations with agents. Past conversations stay readable even when an agent is not taking one-to-one conversations.",
  "dm.agents.title": "Agents",
  "dm.agents.empty": "There are no agents to talk to.",
  "dm.agents.off": "Not taking one-to-one conversations",
  "dm.agents.pick": "Choose an agent to see its conversation topics.",
  "dm.topics.title": "Topics",
  "dm.topics.empty": "You have not talked with this agent yet.",
  "dm.topics.off": "One-to-one conversations are off",
  "dm.topics.more": "More topics",
  "dm.topics.pick": "Choose a topic to see its messages.",
  "dm.topics.stale":
    "The topics below are from an earlier read and may have changed.",
  "dm.topic.noMessage": "Topic with no messages",
  "dm.topic.fromSlack": "Topic started in Slack",
  "dm.topic.taskSession": "Continued in a task session",
  "dm.topic.webUnavailable": "Message no longer kept",
  "dm.topics.new": "New topic",
  "dm.topic.newTitle": "New topic",
  "dm.topic.newBody": "Send the first message to start the topic.",
  "dm.composer.label": "Message to the agent",
  "dm.composer.send": "Send",
  "dm.composer.hint": "Enter sends; Shift+Enter starts a new line.",
  "dm.composer.sending": "Sending",
  "dm.composer.sent": "Sent.",
  "dm.composer.failed": "Could not send. What you wrote is still here.",
  "dm.composer.resend": "Send again",
  "dm.composer.wait":
    "Too many messages for now: you can send again shortly. What you wrote is still here.",
  "dm.composer.invalid":
    "This message cannot be sent: it is too long or holds characters that cannot be sent.",
  "dm.composer.conflict":
    "Could not send: it does not match the message sent before. Send it once more.",
  "dm.composer.slackUnlinked":
    "No Slack account is linked, so this conversation is not kept in Slack.",
  "dm.composer.slackLink": "Link a Slack account",
  "dm.status.answering": "Answering",
  "dm.status.answered": "Answered",
  "dm.status.noReply": "Did not answer",
  "dm.status.handedToTask": "Handed to a task",
  "dm.status.dmTurnedOff": "Ended: one-to-one conversations off",
  "dm.status.failed": "Could not answer",
  "dm.status.none": "No answer",
  "dm.messages.title": "Messages",
  "dm.messages.earlier": "Show earlier messages",
  "dm.messages.meWeb": "Me (web console)",
  "dm.messages.meSlack": "Me (Slack)",
  "dm.messages.agent": "Agent",
  "dm.messages.stale":
    "The messages below are from an earlier read and may have changed.",
  "dm.composerOff":
    "This agent is not taking one-to-one conversations right now. You can still read past conversations.",
  "dm.composer.notOn":
    "This agent is not taking conversations yet. Messages sent here are not handled.",
  "dm.answer.table": "Table in answer {n}",
  "dm.answer.unavailable": "This answer is no longer kept.",
  "dm.answer.read": "Read: {channels}",
  "dm.answer.found": "Found by search: {channels}",
  "dm.answer.readDays": "{channel} (last {days} days)",
  "dm.answer.readDays.one": "{channel} (last 1 day)",
  "dm.answer.channelsMore": "{channels} and {count} more",
  "dm.newTab": "(opens in a new tab)",
  "dm.slackLink": "View in Slack",
  "dm.noReply": "Chose not to answer.",
  "dm.handedToTask": "Handed this to a task.",
  "dm.wait.retrying": "Trying again.",
  "dm.wait.queued": "Working through earlier requests. It will answer shortly.",
  "dm.ended.deleted": "Not answered: a message it was reading was deleted.",
  "dm.ended.budget":
    "Not answered: the agent's budget for this month is used up.",
  "dm.ended.budgetZero":
    "Not answered: the agent has no monthly budget. It works as soon as a workspace admin sets one.",
  "dm.ended.budgetReserve":
    "Not answered: this call's highest expected cost ({cost}) is more than what is left of the budget ({left}), so the model was not called. Once this agent's monthly budget is raised, you can keep using it.",
  "dm.ended.budgetShort":
    "Not answered: what is left of this agent's budget for this month is too little, so the model was not called. Ask a workspace admin to raise its monthly budget.",
  "dm.ended.budgetReserveAsk":
    "Not answered: this call's highest expected cost ({cost}) is more than what is left of the budget ({left}), so the model was not called. Ask a workspace admin to raise its monthly budget.",
  "dm.ended.unknownPrice":
    "Not answered: the model's price is unknown. Tell an administrator.",
  "dm.ended.modelCalls": "Stopped: it called the model too many times.",
  "dm.ended.toolCalls": "Stopped: it called tools too many times.",
  "dm.ended.time": "Stopped: answering took too long.",
  "dm.ended.notTaken":
    "I can't answer right now. Please call me again in a moment. If this keeps happening, tell your workspace admin.",
  "dm.ended.leaseExpired": "Stopped: the runner answering stopped responding.",
  "dm.ended.stopped": "Not answered: an administrator stopped it.",
  "dm.ended.dmTurnedOff":
    "Not answered: one-to-one conversations were turned off.",
  "dm.ended.failed": "Could not answer.",
  "dm.notStarted.agentDeleted": "Not handled: the agent was deleted.",
  "dm.notStarted.agentArchived": "Not handled: the agent is archived.",
  "dm.notStarted.agentPaused": "Not handled: the agent is paused.",
  "dm.notStarted.dmOff": "Not handled: one-to-one conversations are off.",
  "dm.notStarted.notOn":
    "Not handled: the agent is not taking conversations yet.",
  "dm.notStarted.noRelease": "Not handled: the agent has no current settings.",
  "dm.notStarted.connection":
    "Not handled: the model connection cannot be used.",
  "dm.notStarted.tooLong": "Not handled: the message is too long.",
  "dm.notStarted.canStart": "Not handled yet.",
  "dm.notStarted.unknown": "Not handled, for a reason this page does not know.",
  "dm.body.loading": "Loading a message written in Slack.",
  "dm.body.deleted": "This message was deleted in Slack.",
  "dm.body.notLoaded": "A message written in Slack. This page did not read it.",
  "dm.body.slackUnavailable": "Could not load a message written in Slack.",
  "dm.body.webUnavailable": "This message is no longer kept.",
  "dm.mirror.pending": "Sending to Slack",
  "dm.mirror.unconfirmed": "Could not confirm it reached Slack",
  "dm.mirror.resend": "Send to Slack again",
  "dm.back.agents": "Agents",
  "dm.back.topics": "Topics",
  "dm.notFound.agentTitle": "This agent cannot be found",
  "dm.notFound.agentBody":
    "It was deleted or you cannot see it. Choose again from the agents.",
  "dm.notFound.topicTitle": "This topic cannot be found",
  "dm.notFound.topicBody":
    "It is not in your conversation. Choose again from the topics.",
};

export const dmJa: Record<keyof typeof dmKo, string> = {
  "dm.title": "会話",
  "dm.description":
    "エージェントとの1対1の会話です。エージェントが1対1の会話を受け付けていないときも、過去の会話は読めます。",
  "dm.agents.title": "エージェント",
  "dm.agents.empty": "会話できるエージェントがありません。",
  "dm.agents.off": "1対1の会話を受け付けていません",
  "dm.agents.pick": "エージェントを選ぶと会話のトピックが表示されます。",
  "dm.topics.title": "トピック",
  "dm.topics.empty": "このエージェントとはまだ会話していません。",
  "dm.topics.off": "1対1の会話はオフです",
  "dm.topics.more": "トピックをさらに表示",
  "dm.topics.pick": "トピックを選ぶとメッセージが表示されます。",
  "dm.topics.stale":
    "以下は先に受け取ったトピック一覧です。現在と異なる場合があります。",
  "dm.topic.noMessage": "メッセージのないトピック",
  "dm.topic.fromSlack": "Slackで始まったトピック",
  "dm.topic.taskSession": "タスクセッションに続く",
  "dm.topic.webUnavailable": "残っていないメッセージ",
  "dm.topics.new": "新しいトピック",
  "dm.topic.newTitle": "新しいトピック",
  "dm.topic.newBody": "最初のメッセージを送るとトピックが作られます。",
  "dm.composer.label": "エージェントへのメッセージ",
  "dm.composer.send": "送信",
  "dm.composer.hint": "Enterで送信、Shift+Enterで改行します。",
  "dm.composer.sending": "送信中",
  "dm.composer.sent": "送信しました。",
  "dm.composer.failed":
    "送信できませんでした。書いた内容はそのまま残っています。",
  "dm.composer.resend": "再送信",
  "dm.composer.wait":
    "送信が多いため、しばらくしてから送信できます。書いた内容はそのまま残っています。",
  "dm.composer.invalid":
    "送信できないメッセージです。長すぎるか、送信できない文字が含まれています。",
  "dm.composer.conflict":
    "前に送ったメッセージと一致しないため送信できませんでした。もう一度送信してください。",
  "dm.composer.slackUnlinked":
    "Slackアカウントを連携していないため、この会話はSlackに残りません。",
  "dm.composer.slackLink": "Slackアカウントを連携",
  "dm.status.answering": "返答中",
  "dm.status.answered": "返答済み",
  "dm.status.noReply": "返答なし（判断）",
  "dm.status.handedToTask": "タスクに引き継ぎ",
  "dm.status.dmTurnedOff": "1対1の会話オフで終了",
  "dm.status.failed": "返答できず",
  "dm.status.none": "返答なし",
  "dm.messages.title": "メッセージ",
  "dm.messages.earlier": "前のメッセージを表示",
  "dm.messages.meWeb": "自分（Webコンソール）",
  "dm.messages.meSlack": "自分（Slack）",
  "dm.messages.agent": "エージェント",
  "dm.messages.stale":
    "以下は先に受け取ったメッセージです。現在と異なる場合があります。",
  "dm.composerOff":
    "このエージェントは現在、1対1の会話を受け付けていません。過去の会話は読めます。",
  "dm.composer.notOn":
    "このエージェントはまだ会話を受け付けていません。ここで送ったメッセージは処理されません。",
  "dm.answer.table": "{n}番目の返答の表",
  "dm.answer.unavailable": "残っていない返答です。",
  "dm.answer.read": "読んだ場所: {channels}",
  "dm.answer.found": "検索で見つけた場所: {channels}",
  "dm.answer.readDays": "{channel}(過去{days}日間)",
  "dm.answer.readDays.one": "{channel}(過去1日間)",
  "dm.answer.channelsMore": "{channels} ほか{count}か所",
  "dm.newTab": "（新しいタブで開きます）",
  "dm.slackLink": "Slackで見る",
  "dm.noReply": "返答しないと判断しました。",
  "dm.handedToTask": "タスクに引き継ぎました。",
  "dm.wait.retrying": "再試行しています。",
  "dm.wait.queued": "先の依頼を処理しています。まもなく返答します。",
  "dm.ended.deleted":
    "読んでいたメッセージが削除されたため、返答しませんでした。",
  "dm.ended.budget":
    "エージェントの今月の予算を使い切ったため、返答できませんでした。",
  "dm.ended.budgetZero":
    "エージェントに月間予算がないため、返答できませんでした。ワークスペースの管理者が予算を設定すると、すぐに使えます。",
  "dm.ended.budgetReserve":
    "この呼び出しの最大見込み費用（{cost}）が予算の残り（{left}）より大きいため、モデルを呼び出しませんでした。このエージェントの月間予算を上げると、続けて使えます。",
  "dm.ended.budgetShort":
    "このエージェントの今月の予算が足りないため、モデルを呼び出しませんでした。ワークスペースの管理者に月間予算を上げてもらってください。",
  "dm.ended.budgetReserveAsk":
    "この呼び出しの最大見込み費用（{cost}）が予算の残り（{left}）より大きいため、モデルを呼び出しませんでした。ワークスペースの管理者に月間予算を上げてもらってください。",
  "dm.ended.unknownPrice":
    "モデルの価格が分からないため、返答できませんでした。管理者に知らせてください。",
  "dm.ended.modelCalls": "モデルを呼び出しすぎたため、返答を止めました。",
  "dm.ended.toolCalls": "ツールを呼び出しすぎたため、返答を止めました。",
  "dm.ended.time": "返答に時間がかかりすぎたため、止めました。",
  "dm.ended.notTaken":
    "今はお答えできません。しばらくしてからもう一度呼んでください。続く場合はワークスペースの管理者に知らせてください。",
  "dm.ended.leaseExpired":
    "返答中の実行環境が応答しなくなったため、止めました。",
  "dm.ended.stopped": "管理者が止めたため、返答しませんでした。",
  "dm.ended.dmTurnedOff":
    "1対1の会話がオフになったため、返答できませんでした。",
  "dm.ended.failed": "返答できませんでした。",
  "dm.notStarted.agentDeleted":
    "エージェントが削除されたため、処理されませんでした。",
  "dm.notStarted.agentArchived":
    "エージェントがアーカイブされたため、処理されませんでした。",
  "dm.notStarted.agentPaused":
    "エージェントが一時停止中のため、処理されませんでした。",
  "dm.notStarted.dmOff":
    "1対1の会話がオフのため、このメッセージは処理されませんでした。",
  "dm.notStarted.notOn":
    "エージェントがまだ会話を受け付けていないため、処理されませんでした。",
  "dm.notStarted.noRelease":
    "エージェントに現在の設定がないため、処理されませんでした。",
  "dm.notStarted.connection":
    "モデル接続を使えないため、処理されませんでした。",
  "dm.notStarted.tooLong": "メッセージが長すぎるため、処理されませんでした。",
  "dm.notStarted.canStart": "まだ処理されていません。",
  "dm.notStarted.unknown": "不明な理由で処理されませんでした。",
  "dm.body.loading": "Slackで書いたメッセージを読み込んでいます。",
  "dm.body.deleted": "Slackで削除されたメッセージです。",
  "dm.body.notLoaded":
    "Slackで書いたメッセージです。この画面では読み込んでいません。",
  "dm.body.slackUnavailable": "Slackで書いたメッセージを読み込めませんでした。",
  "dm.body.webUnavailable": "残っていないメッセージです。",
  "dm.mirror.pending": "Slackに送信中",
  "dm.mirror.unconfirmed": "Slackへの反映を確認できませんでした",
  "dm.mirror.resend": "Slackに再送信",
  "dm.back.agents": "エージェント一覧",
  "dm.back.topics": "トピック一覧",
  "dm.notFound.agentTitle": "このエージェントが見つかりません",
  "dm.notFound.agentBody":
    "削除されたか、表示できないエージェントです。エージェント一覧から選び直してください。",
  "dm.notFound.topicTitle": "このトピックが見つかりません",
  "dm.notFound.topicBody":
    "自分の会話にないトピックです。トピック一覧から選び直してください。",
};

export const agentFollowUpsKo = {
  "agent.followUps.title": "지켜보는 일",
  "agent.followUps.hint":
    "PR의 소식이나 답글을 기다렸다가 이어서 할 일입니다. 비공개 채널에서 건 일은 그 채널에 있는 사람에게만, DM에서 건 일은 본인에게만 보입니다.",
  "agent.followUps.loading": "지켜보는 일을 불러오는 중",
  "agent.followUps.emptyOpen": "지켜보는 일이 없습니다",
  "agent.followUps.emptyOpenHint":
    "에이전트가 PR의 소식이나 스레드의 답글을 기다리거나, Slack 스레드에서 다시 보기로 하면 여기에 보입니다.",
  "agent.followUps.column.what": "무엇을 지켜보나",
  "agent.followUps.column.state": "상태",
  "agent.followUps.column.when": "언제",
  "agent.followUps.column.asker": "요청한 사람",
  "agent.followUps.column.thread": "스레드",
  "agent.followUps.column.actions": "동작",
  "agent.followUps.look": "스레드를 다시 보기",
  "agent.followUps.nextReminder": "다음 리마인드",
  "agent.followUps.nextCheck": "다음 확인 {time}",
  "agent.followUps.askedBy": "요청한 사람 {name}",
  "agent.followUps.setAt": "건 때 {time}",
  "agent.followUps.details": "자세히",
  "agent.followUps.openSession": "세션에서 보기",
  "agent.followUps.since": "{date}부터",
  "agent.followUps.state.pending": "지켜보는 중",
  "agent.followUps.state.held": "멈춤",
  "agent.followUps.state.unknown": "알 수 없음",
  "agent.followUps.state.woken": "다시 봄",
  "agent.followUps.state.cancelled": "꺼짐",
  "agent.followUps.state.replaced": "새로 건 것으로 바뀜",
  "agent.followUps.state.dropped": "다시 보지 못함",
  "agent.followUps.reason.cancelled_by_person": "사람이 껐습니다",
  "agent.followUps.reason.cancelled_by_agent": "에이전트가 거뒀습니다",
  "agent.followUps.reason.arming_turn_unfinished":
    "이것을 건 턴이 끝나지 못했습니다",
  "agent.followUps.reason.source_deleted": "에이전트가 읽은 글이 지워졌습니다",
  "agent.followUps.reason.agent_stopped": "에이전트가 정지되어 있었습니다",
  "agent.followUps.reason.no_manager": "에이전트에 관리자가 없었습니다",
  "agent.followUps.reason.channel_unreachable": "채널에 닿지 못했습니다",
  "agent.followUps.reason.channel_shared":
    "다른 조직에 공유했거나 초대 중인 채널이었습니다",
  "agent.followUps.reason.sharing_unconfirmed":
    "채널이 다른 조직과 공유됐는지 확인하지 못했습니다",
  "agent.followUps.reason.conversation_off":
    "에이전트의 대화가 꺼져 있었습니다",
  "agent.followUps.reason.budget_refused": "에이전트 예산이 모자랐습니다",
  "agent.followUps.reason.provider_refused":
    "모델 연결에 문제가 있어 건너뛰었습니다. 워크스페이스 오너에게 알려 주세요.",
  "agent.followUps.reason.waits_for_person":
    "같은 답이 세 번 이어져 사람을 기다립니다",
  "agent.followUps.reason.asker_gone":
    "요청한 사람이 에이전트를 쓸 수 없게 됐거나, 비공개 채널에 없었습니다",
  "agent.followUps.reason.thread_left":
    "대화가 숨겨졌거나, 볼 수 있는 사람이 줄었습니다",
  "agent.followUps.reason.server_down": "다시 볼 때가 지나 건너뛰었습니다",
  "agent.followUps.reason.thread_quiet": "7일 동안 스레드에 새 글이 없습니다",
  "agent.followUps.reason.restarted": "세션을 새로 시작해 끝났습니다",
  "agent.followUps.reason.work_stopped": "다시 말하면 그 말과 함께 전합니다",
  "agent.followUps.reason.work_closed":
    "멈춘 뒤 다시 말하기 전에 세션이 닫혀 끝났습니다",
  "agent.followUps.wasDue": "다시 보기로 한 때 {time}",
  "agent.followUps.cancelOf": "{name} 끄기 ({time}에 건 것)",
  "agent.followUps.cancelBody":
    "에이전트가 이 스레드를 다시 확인하지 않습니다. 스레드에서 다시 부르면 새로 걸 수 있습니다.",
  "agent.followUps.cancelled": "리마인드를 껐습니다.",
  "agent.followUps.alreadyEnded": "이미 끝난 리마인드입니다.",
} as const;

export const agentFollowUpsEn: Record<keyof typeof agentFollowUpsKo, string> = {
  "agent.followUps.title": "Watching",
  "agent.followUps.hint":
    "Work it goes on with once a pull request has news or a reply comes. What was set in a private channel shows only to the people in it, and what was set in a DM only to its person.",
  "agent.followUps.loading": "Loading what the agent is watching",
  "agent.followUps.emptyOpen": "Nothing is being watched",
  "agent.followUps.emptyOpenHint":
    "When the agent waits for news on a pull request or a reply in a thread, or says it will look at a Slack thread again, it shows here.",
  "agent.followUps.column.what": "What it watches",
  "agent.followUps.column.state": "Status",
  "agent.followUps.column.when": "When",
  "agent.followUps.column.asker": "Asked by",
  "agent.followUps.column.thread": "Thread",
  "agent.followUps.column.actions": "Actions",
  "agent.followUps.look": "Look at the thread again",
  "agent.followUps.nextReminder": "Next reminder",
  "agent.followUps.nextCheck": "Next check {time}",
  "agent.followUps.askedBy": "Asked by {name}",
  "agent.followUps.setAt": "Set {time}",
  "agent.followUps.details": "Details",
  "agent.followUps.openSession": "Open in session",
  "agent.followUps.since": "since {date}",
  "agent.followUps.state.pending": "Watching",
  "agent.followUps.state.held": "Paused",
  "agent.followUps.state.unknown": "Unknown",
  "agent.followUps.state.woken": "Looked again",
  "agent.followUps.state.cancelled": "Turned off",
  "agent.followUps.state.replaced": "Replaced by a new one",
  "agent.followUps.state.dropped": "Could not look again",
  "agent.followUps.reason.cancelled_by_person": "A person turned it off",
  "agent.followUps.reason.cancelled_by_agent": "The agent withdrew it",
  "agent.followUps.reason.arming_turn_unfinished":
    "The turn that set it did not finish",
  "agent.followUps.reason.source_deleted":
    "A message the agent read was deleted",
  "agent.followUps.reason.agent_stopped": "The agent was stopped",
  "agent.followUps.reason.no_manager": "The agent had no manager",
  "agent.followUps.reason.channel_unreachable":
    "The channel could not be reached",
  "agent.followUps.reason.channel_shared":
    "The channel was shared with another organization, or an invitation was pending",
  "agent.followUps.reason.sharing_unconfirmed":
    "Could not check whether another organization shares the channel",
  "agent.followUps.reason.conversation_off":
    "The agent's conversations were off",
  "agent.followUps.reason.budget_refused": "The agent's budget ran short",
  "agent.followUps.reason.provider_refused":
    "Skipped because of a problem with the model connection. Please let a workspace owner know.",
  "agent.followUps.reason.waits_for_person":
    "The same answer came three times in a row; it waits for a person",
  "agent.followUps.reason.asker_gone":
    "The person who asked could no longer use the agent, or was not in the private channel",
  "agent.followUps.reason.thread_left":
    "The conversation was hidden, or shared with fewer people",
  "agent.followUps.reason.server_down": "Skipped because its time had passed",
  "agent.followUps.reason.thread_quiet": "No new post in the thread for 7 days",
  "agent.followUps.reason.restarted": "Ended when the session started over",
  "agent.followUps.reason.work_stopped":
    "Write again, and it goes to the agent with your message",
  "agent.followUps.reason.work_closed":
    "Ended when the stopped session closed before anyone wrote again",
  "agent.followUps.wasDue": "Was to be looked at {time}",
  "agent.followUps.cancelOf": "Turn off {name} (set {time})",
  "agent.followUps.cancelBody":
    "The agent will not check this thread again. Mention it in the thread to set a new one.",
  "agent.followUps.cancelled": "Turned off the reminder.",
  "agent.followUps.alreadyEnded": "That reminder had already ended.",
};

export const agentFollowUpsJa: Record<keyof typeof agentFollowUpsKo, string> = {
  "agent.followUps.title": "見守っていること",
  "agent.followUps.hint":
    "PR の動きや返信を待って続ける作業です。非公開チャンネルで設定したものはそのチャンネルにいる人にだけ、DM で設定したものは本人にだけ表示されます。",
  "agent.followUps.loading": "見守っていることを読み込み中",
  "agent.followUps.emptyOpen": "見守っていることはありません",
  "agent.followUps.emptyOpenHint":
    "エージェントがPRの動きやスレッドの返信を待つか、Slack スレッドをもう一度見ると決めると、ここに表示されます。",
  "agent.followUps.column.what": "見守る内容",
  "agent.followUps.column.state": "状態",
  "agent.followUps.column.when": "日時",
  "agent.followUps.column.asker": "依頼した人",
  "agent.followUps.column.thread": "スレッド",
  "agent.followUps.column.actions": "操作",
  "agent.followUps.look": "スレッドをもう一度見る",
  "agent.followUps.nextReminder": "次のリマインド",
  "agent.followUps.nextCheck": "次の確認 {time}",
  "agent.followUps.askedBy": "依頼した人 {name}",
  "agent.followUps.setAt": "設定日時 {time}",
  "agent.followUps.details": "詳細",
  "agent.followUps.openSession": "セッションで開く",
  "agent.followUps.since": "{date}から",
  "agent.followUps.state.pending": "見守り中",
  "agent.followUps.state.held": "停止中",
  "agent.followUps.state.unknown": "不明",
  "agent.followUps.state.woken": "もう一度見ました",
  "agent.followUps.state.cancelled": "オフ",
  "agent.followUps.state.replaced": "新しい設定に置き換え",
  "agent.followUps.state.dropped": "もう一度見られませんでした",
  "agent.followUps.reason.cancelled_by_person": "人がオフにしました",
  "agent.followUps.reason.cancelled_by_agent": "エージェントが取り下げました",
  "agent.followUps.reason.arming_turn_unfinished":
    "これを設定したターンが完了しませんでした",
  "agent.followUps.reason.source_deleted":
    "エージェントが読んだメッセージが削除されました",
  "agent.followUps.reason.agent_stopped": "エージェントが停止していました",
  "agent.followUps.reason.no_manager": "エージェントに管理者がいませんでした",
  "agent.followUps.reason.channel_unreachable": "チャンネルに届きませんでした",
  "agent.followUps.reason.channel_shared":
    "他の組織と共有中、または招待中のチャンネルでした",
  "agent.followUps.reason.sharing_unconfirmed":
    "チャンネルが他の組織と共有されているか確認できませんでした",
  "agent.followUps.reason.conversation_off": "エージェントの会話がオフでした",
  "agent.followUps.reason.budget_refused":
    "エージェントの予算が足りませんでした",
  "agent.followUps.reason.provider_refused":
    "モデル接続に問題があるためスキップしました。ワークスペースオーナーに知らせてください。",
  "agent.followUps.reason.waits_for_person":
    "同じ返答が 3 回続いたため、人を待っています",
  "agent.followUps.reason.asker_gone":
    "依頼した人がエージェントを使えなくなったか、非公開チャンネルにいませんでした",
  "agent.followUps.reason.thread_left":
    "会話が非表示になったか、見られる人が減りました",
  "agent.followUps.reason.server_down":
    "時刻を過ぎていたため、スキップしました",
  "agent.followUps.reason.thread_quiet":
    "7 日間スレッドに新しい投稿がありません",
  "agent.followUps.reason.restarted":
    "セッションを最初からやり直したため終わりました",
  "agent.followUps.reason.work_stopped":
    "次にメッセージを送ると、一緒にエージェントへ伝えます",
  "agent.followUps.reason.work_closed":
    "停止したあと、次のメッセージの前にセッションが閉じたため終わりました",
  "agent.followUps.wasDue": "もう一度見る予定だった時刻 {time}",
  "agent.followUps.cancelOf": "{name} をオフにする（{time} に設定）",
  "agent.followUps.cancelBody":
    "エージェントはこのスレッドを再確認しなくなります。スレッドで呼べば、また設定できます。",
  "agent.followUps.cancelled": "リマインドをオフにしました。",
  "agent.followUps.alreadyEnded": "そのリマインドはすでに終わっていました。",
};

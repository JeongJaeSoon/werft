export const agentFollowUpsKo = {
  "agent.followUps.title": "지켜보는 일",
  "agent.followUps.hint":
    "에이전트가 Slack 스레드에서 다시 보기로 한 일입니다. 지금은 때가 되었는지 기록만 하고, 에이전트가 그 스레드를 다시 보게 깨우지는 않습니다. 볼 수 있는 대화의 일만 보이고, 끄기는 이 에이전트의 관리자와 청한 사람이 합니다.",
  "agent.followUps.show.label": "지켜보는 일 보기",
  "agent.followUps.show.open": "열린 것",
  "agent.followUps.show.ended": "끝난 것",
  "agent.followUps.loading": "지켜보는 일을 불러오는 중",
  "agent.followUps.emptyOpen": "지켜보는 일이 없습니다",
  "agent.followUps.emptyOpenHint":
    "에이전트가 Slack 스레드에서 다시 보기로 하면 여기에 보입니다.",
  "agent.followUps.emptyEnded": "끝난 일이 없습니다",
  "agent.followUps.column.note": "메모",
  "agent.followUps.column.next": "다음 리마인드",
  "agent.followUps.column.outcome": "어떻게 끝났나",
  "agent.followUps.column.endedAt": "끝난 때",
  "agent.followUps.column.asker": "청한 사람",
  "agent.followUps.column.thread": "스레드",
  "agent.followUps.column.actions": "동작",
  "agent.followUps.state.pending": "지켜보는 중",
  "agent.followUps.state.held": "멈춤",
  "agent.followUps.state.unknown": "알 수 없음",
  "agent.followUps.state.woken": "다시 봄",
  "agent.followUps.state.cancelled": "꺼짐",
  "agent.followUps.state.replaced": "새 리마인드로 바뀜",
  "agent.followUps.state.dropped": "다시 보지 못함",
  "agent.followUps.reason.cancelled_by_person": "사람이 껐습니다",
  "agent.followUps.reason.cancelled_by_agent": "에이전트가 거뒀습니다",
  "agent.followUps.reason.arming_turn_unfinished":
    "리마인드를 건 턴이 끝나지 못했습니다",
  "agent.followUps.reason.source_deleted": "에이전트가 읽은 글이 지워졌습니다",
  "agent.followUps.reason.agent_stopped": "에이전트가 정지되어 있었습니다",
  "agent.followUps.reason.no_admin": "에이전트에 관리자가 없었습니다",
  "agent.followUps.reason.channel_unreachable": "채널에 닿지 못했습니다",
  "agent.followUps.reason.channel_shared":
    "다른 조직에 공유했거나 초대 중인 채널이었습니다",
  "agent.followUps.reason.sharing_unconfirmed":
    "채널이 다른 조직과 공유됐는지 확인하지 못했습니다",
  "agent.followUps.reason.conversation_off":
    "에이전트의 대화가 꺼져 있었습니다",
  "agent.followUps.reason.budget_refused": "에이전트 예산이 모자랐습니다",
  "agent.followUps.reason.provider_refused":
    "모델 연결에 문제가 있어 건너뛰었습니다. 워크스페이스 어드민에게 알려 주세요.",
  "agent.followUps.reason.waits_for_person":
    "같은 답이 세 번 이어져 사람을 기다립니다",
  "agent.followUps.reason.server_down": "서버가 쉬는 동안 때가 지났습니다",
  "agent.followUps.reason.thread_quiet": "7일 동안 스레드에 새 글이 없습니다",
  "agent.followUps.withheld":
    "비공개 채널의 메모라 그 채널에 있는 사람만 봅니다.",
  "agent.followUps.cancel": "끄기",
  "agent.followUps.cancelOf": "{time} 리마인드 끄기",
  "agent.followUps.cancelHeldOf": "{time}에 건 멈춘 리마인드 끄기",
  "agent.followUps.cancelled": "리마인드를 껐습니다.",
  "agent.followUps.alreadyEnded": "이미 끝난 리마인드입니다.",
} as const;

export const agentFollowUpsEn: Record<keyof typeof agentFollowUpsKo, string> = {
  "agent.followUps.title": "Watching",
  "agent.followUps.hint":
    "What the agent said it would look at again in a Slack thread. For now Werft only records when a reminder is due; it does not wake the agent to look at that thread again. You see those in the conversations you can view; the agent's admins and the person who asked can turn one off.",
  "agent.followUps.show.label": "Show",
  "agent.followUps.show.open": "Open",
  "agent.followUps.show.ended": "Ended",
  "agent.followUps.loading": "Loading what the agent is watching",
  "agent.followUps.emptyOpen": "Nothing is being watched",
  "agent.followUps.emptyOpenHint":
    "When the agent says it will look at a Slack thread again, it shows here.",
  "agent.followUps.emptyEnded": "Nothing has ended",
  "agent.followUps.column.note": "Note",
  "agent.followUps.column.next": "Next reminder",
  "agent.followUps.column.outcome": "How it ended",
  "agent.followUps.column.endedAt": "Ended",
  "agent.followUps.column.asker": "Asked by",
  "agent.followUps.column.thread": "Thread",
  "agent.followUps.column.actions": "Actions",
  "agent.followUps.state.pending": "Watching",
  "agent.followUps.state.held": "Paused",
  "agent.followUps.state.unknown": "Unknown",
  "agent.followUps.state.woken": "Looked again",
  "agent.followUps.state.cancelled": "Turned off",
  "agent.followUps.state.replaced": "Replaced by a new reminder",
  "agent.followUps.state.dropped": "Could not look again",
  "agent.followUps.reason.cancelled_by_person": "A person turned it off",
  "agent.followUps.reason.cancelled_by_agent": "The agent withdrew it",
  "agent.followUps.reason.arming_turn_unfinished":
    "The turn that set it did not finish",
  "agent.followUps.reason.source_deleted":
    "A message the agent read was deleted",
  "agent.followUps.reason.agent_stopped": "The agent was stopped",
  "agent.followUps.reason.no_admin": "The agent had no admin",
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
    "Skipped because of a problem with the model connection. Please let a workspace admin know.",
  "agent.followUps.reason.waits_for_person":
    "The same answer came three times in a row; it waits for a person",
  "agent.followUps.reason.server_down":
    "Its time passed while the server was down",
  "agent.followUps.reason.thread_quiet": "No new post in the thread for 7 days",
  "agent.followUps.withheld":
    "A private channel's note: only people in that channel see it.",
  "agent.followUps.cancel": "Turn off",
  "agent.followUps.cancelOf": "Turn off the reminder at {time}",
  "agent.followUps.cancelHeldOf": "Turn off the paused reminder set at {time}",
  "agent.followUps.cancelled": "Turned off the reminder.",
  "agent.followUps.alreadyEnded": "That reminder had already ended.",
};

export const agentFollowUpsJa: Record<keyof typeof agentFollowUpsKo, string> = {
  "agent.followUps.title": "見守っていること",
  "agent.followUps.hint":
    "エージェントが Slack スレッドでもう一度見ると決めたことです。現時点では、リマインドの時刻になったかを記録するだけで、エージェントを起こしてそのスレッドをもう一度見させることはしません。見られる会話のものだけが表示され、オフにできるのはこのエージェントの管理者と依頼した人です。",
  "agent.followUps.show.label": "表示",
  "agent.followUps.show.open": "続いているもの",
  "agent.followUps.show.ended": "終わったもの",
  "agent.followUps.loading": "見守っていることを読み込み中",
  "agent.followUps.emptyOpen": "見守っていることはありません",
  "agent.followUps.emptyOpenHint":
    "エージェントが Slack スレッドをもう一度見ると決めると、ここに表示されます。",
  "agent.followUps.emptyEnded": "終わったものはありません",
  "agent.followUps.column.note": "メモ",
  "agent.followUps.column.next": "次のリマインド",
  "agent.followUps.column.outcome": "終わり方",
  "agent.followUps.column.endedAt": "終了",
  "agent.followUps.column.asker": "依頼した人",
  "agent.followUps.column.thread": "スレッド",
  "agent.followUps.column.actions": "操作",
  "agent.followUps.state.pending": "見守り中",
  "agent.followUps.state.held": "停止中",
  "agent.followUps.state.unknown": "不明",
  "agent.followUps.state.woken": "もう一度見ました",
  "agent.followUps.state.cancelled": "オフ",
  "agent.followUps.state.replaced": "新しいリマインドに置き換え",
  "agent.followUps.state.dropped": "もう一度見られませんでした",
  "agent.followUps.reason.cancelled_by_person": "人がオフにしました",
  "agent.followUps.reason.cancelled_by_agent": "エージェントが取り下げました",
  "agent.followUps.reason.arming_turn_unfinished":
    "リマインドを設定したターンが完了しませんでした",
  "agent.followUps.reason.source_deleted":
    "エージェントが読んだメッセージが削除されました",
  "agent.followUps.reason.agent_stopped": "エージェントが停止していました",
  "agent.followUps.reason.no_admin": "エージェントに管理者がいませんでした",
  "agent.followUps.reason.channel_unreachable": "チャンネルに届きませんでした",
  "agent.followUps.reason.channel_shared":
    "他の組織と共有中、または招待中のチャンネルでした",
  "agent.followUps.reason.sharing_unconfirmed":
    "チャンネルが他の組織と共有されているか確認できませんでした",
  "agent.followUps.reason.conversation_off": "エージェントの会話がオフでした",
  "agent.followUps.reason.budget_refused":
    "エージェントの予算が足りませんでした",
  "agent.followUps.reason.provider_refused":
    "モデル接続に問題があるためスキップしました。ワークスペース管理者に知らせてください。",
  "agent.followUps.reason.waits_for_person":
    "同じ返答が 3 回続いたため、人を待っています",
  "agent.followUps.reason.server_down":
    "サーバーが止まっている間に時刻が過ぎました",
  "agent.followUps.reason.thread_quiet":
    "7 日間スレッドに新しい投稿がありません",
  "agent.followUps.withheld":
    "非公開チャンネルのメモのため、そのチャンネルにいる人だけが見られます。",
  "agent.followUps.cancel": "オフにする",
  "agent.followUps.cancelOf": "{time} のリマインドをオフにする",
  "agent.followUps.cancelHeldOf":
    "{time} に設定した停止中のリマインドをオフにする",
  "agent.followUps.cancelled": "リマインドをオフにしました。",
  "agent.followUps.alreadyEnded": "そのリマインドはすでに終わっていました。",
};

export const agentProposalsKo = {
  "agent.tabs.proposals": "제안",
  "agent.proposals.title": "열린 세션 제안",
  "agent.proposals.hint":
    "에이전트가 Slack 스레드에서 먼저 낸 세션 제안 가운데 아직 아무도 시작하지 않은 것입니다. 닫히는 때가 지나면 목록에서 빠집니다.",
  "agent.proposals.loading": "제안을 불러오는 중",
  "agent.proposals.empty": "열린 제안이 없습니다",
  "agent.proposals.emptyHint":
    "에이전트가 Slack 스레드에서 맡을 만한 일을 보면 여기에 제안이 생깁니다.",
  "agent.proposals.column.proposal": "제안",
  "agent.proposals.column.openedAt": "제안한 때",
  "agent.proposals.column.expiresAt": "닫히는 때",
  "agent.proposals.withheld": "이 대화를 볼 권한이 없습니다",
  "agent.proposals.withheldHint":
    "제안 내용과 시작은 그 대화를 볼 수 있는 사람에게만 열립니다. 비공개 채널이면 그 채널의 멤버여야 합니다.",
  "agent.proposals.more": "더 보기",
  "agent.proposals.panel": "제안 상세",
  "agent.proposals.close": "닫기",
  "agent.proposals.pickHint": "제안을 고르면 여기에 보입니다.",
  "agent.proposals.goal": "할 일",
  "agent.proposals.doneWhen": "끝났다고 볼 때",
  "agent.proposals.noDoneWhen": "정하지 않았습니다",
  "agent.proposals.startNote":
    "시작하면 내가 요청자가 되고 세션이 열립니다.",
  "agent.conversations.proposal.start.withheld":
    "이 대화를 볼 수 있는 사람만 시작할 수 있어요",
};

export const agentProposalsEn: Record<keyof typeof agentProposalsKo, string> =
  {
    "agent.tabs.proposals": "Proposals",
    "agent.proposals.title": "Open session proposals",
    "agent.proposals.hint":
      "Session proposals the agent made on its own in Slack threads that nobody has started yet. Each leaves this list once its closing time passes.",
    "agent.proposals.loading": "Loading proposals",
    "agent.proposals.empty": "No open proposals",
    "agent.proposals.emptyHint":
      "When the agent sees work it could take on in a Slack thread, its proposal shows up here.",
    "agent.proposals.column.proposal": "Proposal",
    "agent.proposals.column.openedAt": "Proposed",
    "agent.proposals.column.expiresAt": "Closes",
    "agent.proposals.withheld": "You don't have access to this conversation",
    "agent.proposals.withheldHint":
      "What it proposes, and starting it, are open only to people who can see that conversation. In a private channel, that means its members.",
    "agent.proposals.more": "Show more",
    "agent.proposals.panel": "Proposal details",
    "agent.proposals.close": "Close",
    "agent.proposals.pickHint": "Pick a proposal to see it here.",
    "agent.proposals.goal": "Task",
    "agent.proposals.doneWhen": "Done when",
    "agent.proposals.noDoneWhen": "Not set",
    "agent.proposals.startNote":
      "Starting makes you the requester and opens a session.",
    "agent.conversations.proposal.start.withheld":
      "Only people who can see this conversation can start it",
  };

export const agentProposalsJa: Record<keyof typeof agentProposalsKo, string> =
  {
    "agent.tabs.proposals": "提案",
    "agent.proposals.title": "未対応のセッションの提案",
    "agent.proposals.hint":
      "エージェントが Slack のスレッドで自分から出したセッションの提案のうち、まだ誰も開始していないものです。締め切りを過ぎると一覧から外れます。",
    "agent.proposals.loading": "提案を読み込み中",
    "agent.proposals.empty": "未対応の提案はありません",
    "agent.proposals.emptyHint":
      "エージェントが Slack のスレッドで引き受けられそうな仕事を見つけると、ここに提案が表示されます。",
    "agent.proposals.column.proposal": "提案",
    "agent.proposals.column.openedAt": "提案日時",
    "agent.proposals.column.expiresAt": "締め切り",
    "agent.proposals.withheld": "この会話を見る権限がありません",
    "agent.proposals.withheldHint":
      "提案の内容と開始は、その会話を見られる人だけに開かれています。非公開チャンネルなら、そのチャンネルのメンバーである必要があります。",
    "agent.proposals.more": "さらに表示",
    "agent.proposals.panel": "提案の詳細",
    "agent.proposals.close": "閉じる",
    "agent.proposals.pickHint": "提案を選ぶとここに表示されます。",
    "agent.proposals.goal": "やること",
    "agent.proposals.doneWhen": "完了とみなす条件",
    "agent.proposals.noDoneWhen": "決めていません",
    "agent.proposals.startNote":
      "開始するとあなたが依頼者になり、セッションが開きます。",
    "agent.conversations.proposal.start.withheld":
      "この会話を見られる人だけが開始できます",
  };

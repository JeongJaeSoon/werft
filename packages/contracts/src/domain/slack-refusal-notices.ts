import type { UserLocale } from "../access-control/auth.ts";

// What the person a Slack decision refused sees, only them and once per thread.
const ko = {
  connect: "웹에서 Slack 계정을 연결해 주세요",
  noRequestRight: "이 채널에서 이 에이전트에게 요청할 권한이 없어요",
  noUseRight:
    "이 에이전트를 쓸 권한이 없어요. 에이전트 관리자에게 문의해 주세요",
  noApproveRight: "이 요청을 승인할 권한이 없어요",
  answerViewOnly:
    "이 세션은 보기만 할 수 있어 답할 수 없습니다. 요청을 시킨 사람, 에이전트 관리자, 이 에이전트를 맡은 팀에서 이 세션에 메시지를 보낼 수 있는 팀 멤버, 워크스페이스 오너가 답할 수 있습니다. 비공개 채널에서는 그 채널에 있는 사람만 답합니다.",
  memberApprovalOnly: "이 승인은 멤버만 할 수 있어요. 멤버에게 부탁해 주세요.",
  lastingChoice: "늘 허용은 이 계정을 관리하는 사람만 할 수 있어요",
  restrictedByAdmin:
    "워크스페이스 오너가 이 일을 할 권한을 제한했어요. 필요하면 오너에게 문의하세요",
  guestDisabled: "이 워크스페이스는 게스트의 에이전트 사용을 허용하지 않아요",
  membersOnly: "이 에이전트는 이 워크스페이스 멤버만 쓸 수 있어요",
  outOfShare:
    "이 세션은 공유 범위 밖이라 요청할 수 없어요. 세션을 시작한 사람에게 공유를 요청하세요",
  workViewOnly:
    "이 스레드의 작업은 이제 보기만 할 수 있어요. 새 스레드에서 말해 주세요",
  credentialUnbound:
    "연결 설정이 바뀌어 시작하지 못했어요. 에이전트 관리자에게 문의하세요",
  failed: "지금은 요청을 처리하지 못했어요. 잠시 뒤 다시 시도해 주세요",
  callerLimitedRepository:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 저장소로는 시작할 수 없어요",
  callerLimitedCredential:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 에이전트의 자격 설정을 쓸 수 없어요",
  callerLimitedMcpServer:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션의 MCP 서버를 쓸 수 없어요",
  callerLimitedTool:
    "이 에이전트를 쓰는 사람에게 걸린 제한 때문에 이 세션이 쓰는 도구를 쓸 수 없어요",
  // A press whose value is not of the message pressed (surface_mismatch).
  pressMismatch: "이 메시지에서는 그 요청을 처리할 수 없어요",
  // The same refusal on a card that cannot be tied to its message: posted
  // by an earlier version, or its post never came back.
  pressEarlierCard:
    "이 카드는 더 이상 처리할 수 없어요. 웹 콘솔에서 답하거나 새 요청을 기다려 주세요",
  // A question pressed in a DM, of a session more than its person sees.
  sharedAnswerOnWeb:
    "이 세션은 다른 사람도 볼 수 있어 DM에서는 답을 받지 않아요. 웹에서 답해 주세요",
  // An allow-with-instruction button on a card posted before it was retired.
  noteRetired:
    "지시와 함께 허용은 더 이상 제공하지 않아요. 카드의 허용이나 거절을 눌러 주세요",
  // Once per person and thread, as Slack's not telling who wrote a post
  // ends its last try with no turn made.
  authorUnconfirmed:
    "Slack에서 보낸 사람을 확인하지 못해 이 메시지를 처리하지 못했어요. 잠시 뒤 다시 멘션해 주세요",
} as const;

export const SLACK_REFUSAL_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    connect: "WebでSlackアカウントを連携してください",
    noRequestRight:
      "このチャンネルでこのエージェントにリクエストする権限がありません",
    noUseRight:
      "このエージェントを使う権限がありません。エージェントの管理者に問い合わせてください",
    noApproveRight: "このリクエストを承認する権限がありません",
    answerViewOnly:
      "このセッションは閲覧のみのため回答できません。回答できるのは、依頼した人、エージェント管理者、このエージェントを担当するチームのうちこのセッションでメッセージを送れるチームメンバー、ワークスペースオーナーです。プライベートチャンネルでは、そのチャンネルにいる人だけが回答できます。",
    memberApprovalOnly:
      "この承認はメンバーだけができます。メンバーに依頼してください。",
    lastingChoice: "常に許可できるのは、このアカウントを管理する人だけです",
    restrictedByAdmin:
      "ワークスペースオーナーがこの操作の権限を制限しています。必要な場合はオーナーにお問い合わせください",
    guestDisabled:
      "このワークスペースでは、ゲストによるエージェントの利用が許可されていません",
    membersOnly:
      "このエージェントはこのワークスペースのメンバーのみ利用できます",
    outOfShare:
      "このセッションは共有範囲外のため、リクエストできません。セッションを開始した人に共有を依頼してください",
    workViewOnly:
      "このスレッドの作業は、今は閲覧のみできます。新しいスレッドで話しかけてください",
    credentialUnbound:
      "接続設定が変更されたため、開始できませんでした。エージェントの管理者にお問い合わせください",
    failed:
      "現在リクエストを処理できませんでした。しばらくしてからもう一度お試しください",
    callerLimitedRepository:
      "このエージェントを使う人に設定された制限のため、このリポジトリでは開始できません",
    callerLimitedCredential:
      "このエージェントを使う人に設定された制限のため、このエージェントの認証情報設定は使えません",
    callerLimitedMcpServer:
      "このエージェントを使う人に設定された制限のため、このセッションのMCPサーバーは使えません",
    callerLimitedTool:
      "このエージェントを使う人に設定された制限のため、このセッションが使うツールは使えません",
    pressMismatch: "このメッセージからはその操作はできません",
    pressEarlierCard:
      "このカードはもう処理できません。Webコンソールで回答するか、新しいリクエストをお待ちください",
    sharedAnswerOnWeb:
      "このセッションは他の人も見られるため、DMでは回答を受け付けません。Webで回答してください。",
    noteRetired:
      "「指示を付けて許可」は提供を終了しました。カードの「許可」か「拒否」を押してください",
    authorUnconfirmed:
      "Slackで送信した人を確認できなかったため、このメッセージを処理できませんでした。しばらくしてからもう一度メンションしてください",
  },
  en: {
    connect: "Link your Slack account on the web",
    noRequestRight:
      "You don't have permission to make requests to this agent in this channel",
    noUseRight:
      "You don't have permission to use this agent. Contact the agent's manager",
    noApproveRight: "You don't have permission to approve this request",
    answerViewOnly:
      "You can only view this session, so you cannot answer. The person who asked, the agent's managers, the team members of its teams who can send messages in this session, and the workspace's owners can. In a private channel, only people in that channel can answer.",
    memberApprovalOnly:
      "Only a member can give this approval. Ask a member to approve it.",
    lastingChoice: "Only whoever manages this account can always allow",
    restrictedByAdmin:
      "A workspace owner restricted your permission to do this. Contact an owner if you need it",
    guestDisabled: "This workspace doesn't allow guests to use agents",
    membersOnly: "Only members of this workspace can use this agent",
    outOfShare:
      "This session isn't shared with you, so you can't make requests in it. Ask the person who started the session to share it",
    workViewOnly:
      "You can only view this thread's work now. Ask in a new thread instead",
    credentialUnbound:
      "The connection settings changed, so the agent couldn't start. Contact the agent's manager",
    failed: "We couldn't process the request right now. Try again shortly",
    callerLimitedRepository:
      "A limit set on the people who use this agent doesn't allow starting with this repository",
    callerLimitedCredential:
      "A limit set on the people who use this agent doesn't allow this agent's credential settings",
    callerLimitedMcpServer:
      "A limit set on the people who use this agent doesn't allow this session's MCP server",
    callerLimitedTool:
      "A limit set on the people who use this agent doesn't allow a tool this session uses",
    pressMismatch: "That request can't be made from this message",
    pressEarlierCard:
      "This card can no longer be handled. Answer in the web console or wait for a new request",
    sharedAnswerOnWeb:
      "Others can see this session, so it can't take answers from a DM. Please answer on the web.",
    noteRetired:
      "Allow with instruction is no longer offered. Press Allow or Deny on the card",
    authorUnconfirmed:
      "Slack could not confirm who sent this message, so it was not handled. Please mention me again in a moment.",
  },
};

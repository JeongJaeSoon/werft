export const agentSlackKo = {
  "agentSlack.cardHint": "이 에이전트가 Slack에서 쓰는 앱과 채널입니다.",
  "agentSlack.mode.section": "대화 스위치",
  "agentSlack.mode.title": "대화 방식",
  "agentSlack.mode.hint":
    "부르면 답하기를 켜면 멘션에 대화로 답하고, 세션 보고가 진행 메시지 하나로 바뀝니다.",
  "agentSlack.mode.leaveOn":
    "끄거나 조용히 듣기로 바꾸면 아직 시작하지 않은 답은 취소됩니다.",
  "agentSlack.mode.off": "끔",
  "agentSlack.mode.shadow": "조용히 듣기",
  "agentSlack.mode.on": "부르면 답하기",
  "agentSlack.mode.needsShadow": "조용히 듣기를 먼저 고르세요.",
  "agentSlack.mode.adminOnly": "워크스페이스 어드민이 바꿀 수 있습니다.",
  "agentSlack.listen.column": "듣기",
  "agentSlack.listen.free": "모든 글",
  "agentSlack.listen.mention": "멘션만",
  "agentSlack.listen.off": "듣지 않음",
  "agentSlack.listen.of": "{channel} 듣기",
  "agentSlack.listen.saved": "듣기를 저장했습니다.",
  "agentSlack.listen.failed":
    "{channel}의 듣기를 저장하지 못했습니다. {reason}",
  "agentSlack.listen.sharedOnly":
    "다른 조직에 공유했거나 초대 중인 채널이라 멘션만 듣습니다.",
  "agentSlack.reject": "거절",
  "agentSlack.rejectChannel": "채널 거절: {channel}",
  "agentSlack.rejected":
    "채널 연결을 거절했습니다. 봇은 채널에 남아 있으니, 내보내려면 Slack에서 빼세요.",
  "agentSlack.left": "채널에서 내보내짐",
  "agentSlack.leftHint": "다시 쓰려면 Slack에서 초대하세요.",
  "agentSlack.goneHint": "Slack에서 삭제된 채널입니다.",
  "agentSlack.remove": "빼기",
  "agentSlack.removeOf": "{channel} 빼기",
  "agentSlack.removeTitle": "{channel}을(를) 목록에서 뺄까요?",
  "agentSlack.removeConsequence":
    "이 에이전트의 채널 목록에서만 빠집니다. 이 채널에서 답한 기록과 세션은 그대로 남습니다.",
  "agentSlack.removed": "{channel}을(를) 목록에서 뺐습니다.",
  "agentSlack.appHint": "토큰은 앱 연동에서 관리합니다.",
  "agentSlack.checkAgain": "상태 다시 확인",
  "agentSlack.judgments.all": "모두 보기",
  "agentSlack.judgments.summary": "요약",
} as const;

export const agentSlackEn: Record<keyof typeof agentSlackKo, string> = {
  "agentSlack.cardHint": "The app and channels this agent uses in Slack.",
  "agentSlack.mode.section": "Conversation switch",
  "agentSlack.mode.title": "How it converses",
  "agentSlack.mode.hint":
    "With Answer when called, a conversation answers mentions and session reports fold into one progress message.",
  "agentSlack.mode.leaveOn":
    "Switching to Off or Listen quietly cancels replies that have not started.",
  "agentSlack.mode.off": "Off",
  "agentSlack.mode.shadow": "Listen quietly",
  "agentSlack.mode.on": "Answer when called",
  "agentSlack.mode.needsShadow": "Pick Listen quietly first.",
  "agentSlack.mode.adminOnly": "A workspace admin can change this.",
  "agentSlack.listen.column": "Listens to",
  "agentSlack.listen.free": "Every message",
  "agentSlack.listen.mention": "Mentions only",
  "agentSlack.listen.off": "Nothing",
  "agentSlack.listen.of": "What it listens to in {channel}",
  "agentSlack.listen.saved": "Saved what it listens to.",
  "agentSlack.listen.failed":
    "Could not save what it listens to in {channel}. {reason}",
  "agentSlack.listen.sharedOnly":
    "This channel is shared with another organization, or invited to be, so it listens to mentions only.",
  "agentSlack.reject": "Reject",
  "agentSlack.rejectChannel": "Reject channel: {channel}",
  "agentSlack.rejected":
    "Rejected the channel. The bot is still in it; remove it in Slack to make it leave.",
  "agentSlack.left": "Removed",
  "agentSlack.leftHint": "To use it again, invite it in Slack.",
  "agentSlack.goneHint": "This channel was deleted in Slack.",
  "agentSlack.remove": "Remove",
  "agentSlack.removeOf": "Remove {channel}",
  "agentSlack.removeTitle": "Remove {channel} from the list?",
  "agentSlack.removeConsequence":
    "It only leaves this agent's channel list. What the agent answered there and its sessions stay.",
  "agentSlack.removed": "Removed {channel} from the list.",
  "agentSlack.appHint": "Tokens are managed in App integrations.",
  "agentSlack.checkAgain": "Check again",
  "agentSlack.judgments.all": "View all",
  "agentSlack.judgments.summary": "Summary",
};

export const agentSlackJa: Record<keyof typeof agentSlackKo, string> = {
  "agentSlack.cardHint":
    "このエージェントが Slack で使うアプリとチャンネルです。",
  "agentSlack.mode.section": "会話スイッチ",
  "agentSlack.mode.title": "会話の方式",
  "agentSlack.mode.hint":
    "「呼ばれたら答える」をオンにすると、メンションに会話で答え、セッションの報告が進行メッセージ1件にまとまります。",
  "agentSlack.mode.leaveOn":
    "オフまたは「静かに聞く」に変えると、まだ始まっていない返信は取り消されます。",
  "agentSlack.mode.off": "オフ",
  "agentSlack.mode.shadow": "静かに聞く",
  "agentSlack.mode.on": "呼ばれたら答える",
  "agentSlack.mode.needsShadow": "先に「静かに聞く」を選んでください。",
  "agentSlack.mode.adminOnly": "ワークスペースの管理者が変更できます。",
  "agentSlack.listen.column": "聞く範囲",
  "agentSlack.listen.free": "すべての投稿",
  "agentSlack.listen.mention": "メンションのみ",
  "agentSlack.listen.off": "聞かない",
  "agentSlack.listen.of": "{channel} の聞く範囲",
  "agentSlack.listen.saved": "聞く範囲を保存しました。",
  "agentSlack.listen.failed":
    "{channel} の聞く範囲を保存できませんでした。{reason}",
  "agentSlack.listen.sharedOnly":
    "他の組織と共有しているか招待中のチャンネルのため、メンションのみ聞きます。",
  "agentSlack.reject": "却下",
  "agentSlack.rejectChannel": "チャンネルを却下: {channel}",
  "agentSlack.rejected":
    "チャンネルの接続を却下しました。ボットはチャンネルに残っています。外すには Slack で削除してください。",
  "agentSlack.left": "チャンネルから外された",
  "agentSlack.leftHint": "再び使うには Slack で招待してください。",
  "agentSlack.goneHint": "Slack で削除されたチャンネルです。",
  "agentSlack.remove": "外す",
  "agentSlack.removeOf": "{channel} を外す",
  "agentSlack.removeTitle": "{channel} を一覧から外しますか？",
  "agentSlack.removeConsequence":
    "このエージェントのチャンネル一覧から外れるだけです。このチャンネルで答えた記録とセッションはそのまま残ります。",
  "agentSlack.removed": "{channel} を一覧から外しました。",
  "agentSlack.appHint": "トークンはアプリ連携で管理します。",
  "agentSlack.checkAgain": "状態を再確認",
  "agentSlack.judgments.all": "すべて表示",
  "agentSlack.judgments.summary": "概要",
};

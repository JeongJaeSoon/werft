/** What a sent stop says: whoever may not control the session stops one turn. */
export const stopSentKey = (session: {
  readonly controllable?: boolean | undefined;
}) =>
  session.controllable === false
    ? "session.control.sent.turnOnly"
    : "session.control.sent";

/**
 * The session's control buttons, the dialogs that confirm them, and why a
 * press on [Continue] or an approval was refused.
 */
export const sessionControlKo = {
  "session.refused.note.source_edited":
    "원래 글이 바뀌어 이어서 할 수 없습니다. 필요한 내용을 새로 보내세요.",
  "session.refused.note.writer_unnamed":
    "누가 쓴 글인지 알 수 없어 이어서 할 수 없습니다. 필요한 내용을 새로 보내세요.",
  "session.refused.note.member_approval_only":
    "이 승인은 멤버만 할 수 있습니다. 멤버에게 부탁하세요.",
  "session.refused.note.code_channel_only":
    "승인하거나 답하려면 이 작업의 코드 채널에도 들어가 있어야 합니다. 아직이면 그 채널에 있는 사람에게 초대를 부탁하세요. 이미 들어가 있으면 잠시 뒤 다시 해 보세요.",
  "session.refused.note.lasting_choice":
    "늘 허용은 연결한 계정을 관리하는 사람만 할 수 있습니다. 이번 한 번만 허용하거나 거절할 수는 있습니다.",
  "session.control": "세션 제어",
  "session.control.interrupt": "지금 하는 일 멈추기",
  "session.control.pause": "일시 정지",
  "session.control.resume": "다시 시작",
  "session.control.terminate": "세션 끝내기",
  "session.control.terminate.title": "이 세션을 끝낼까요?",
  "session.control.terminate.consequence":
    "에이전트가 하던 일을 멈추고 세션을 닫습니다. 기록은 남습니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다. 닫은 세션은 다시 이어 갈 수 없습니다. 나중에 이어 가려면 일시 정지를 쓰세요.",
  "session.control.terminate.confirm": "세션 끝내기",
  "session.control.restart": "새로 시작",
  "session.control.restart.done":
    "새로 시작했습니다. 앞 대화는 이어받지 않고, 저장한 작업 파일은 그대로입니다. 할 일을 다시 보내 주세요.",
  "session.control.cancel": "취소",
  "session.control.sent": "요청을 보냈습니다. 바뀐 상태는 대화 끝에 보입니다.",
  "session.control.sent.turnOnly":
    "요청을 보냈습니다. 하던 작업만 멈춥니다. 다른 사람의 글이나 다른 일이 오면 다시 움직일 수 있습니다. 이어서 하려면 메시지를 보내세요.",
  "session.refused.requester_inactive":
    "요청자가 비활성화되어 이 세션은 더 받지 않습니다.",
};

export const sessionControlEn: Record<keyof typeof sessionControlKo, string> = {
  "session.refused.note.source_edited":
    "The original message was edited, so it can't be continued. Send what you need as a new message.",
  "session.refused.note.writer_unnamed":
    "It isn't known who wrote this message, so it can't be continued. Send what you need as a new message.",
  "session.refused.note.member_approval_only":
    "Only a member can give this approval. Ask a member to approve it.",
  "session.refused.note.code_channel_only":
    "To approve or answer, you also need to be in this work's code channel. If you aren't, ask someone in it to invite you. If you already are, try again in a moment.",
  "session.refused.note.lasting_choice":
    "Only whoever manages the connected account can always allow. You can still allow this once or deny it.",
  "session.control": "Session control",
  "session.control.interrupt": "Stop this work",
  "session.control.pause": "Pause",
  "session.control.resume": "Resume",
  "session.control.terminate": "End session",
  "session.control.terminate.title": "End this session?",
  "session.control.terminate.consequence":
    "Stops the agent and closes the session. The record stays. Nothing it already did outside (commits, pushes) is undone. A closed session can't be continued. To go on with it later, pause it instead.",
  "session.control.terminate.confirm": "End session",
  "session.control.restart": "Start over",
  "session.control.restart.done":
    "Started over. The conversation so far is not carried over, and the saved work files are as they were. Send what you want done again.",
  "session.control.cancel": "Cancel",
  "session.control.sent":
    "Request sent. The new state shows at the end of the conversation.",
  "session.control.sent.turnOnly":
    "Request sent. Only what is running stops. A message from someone else, or anything else that comes in, can start it again. Send a message to carry on.",
  "session.refused.requester_inactive":
    "The requester has been disabled, so this session takes nothing more.",
};

export const sessionControlJa: Record<keyof typeof sessionControlKo, string> = {
  "session.refused.note.source_edited":
    "元のメッセージが編集されたため、続けられません。必要な内容を新しく送ってください。",
  "session.refused.note.writer_unnamed":
    "誰が書いたメッセージか分からないため、続けられません。必要な内容を新しく送ってください。",
  "session.refused.note.member_approval_only":
    "この承認はメンバーだけができます。メンバーに依頼してください。",
  "session.refused.note.code_channel_only":
    "承認や回答をするには、この作業のコードチャンネルにも参加している必要があります。まだの場合は、チャンネルにいる人に招待を依頼してください。すでに参加している場合は、少し待ってからもう一度お試しください。",
  "session.refused.note.lasting_choice":
    "「常に許可」は、連携したアカウントを管理する人だけができます。今回だけの許可と拒否はできます。",
  "session.control": "セッション操作",
  "session.control.interrupt": "今の作業を止める",
  "session.control.pause": "一時停止",
  "session.control.resume": "再開",
  "session.control.terminate": "セッションを終了",
  "session.control.terminate.title": "このセッションを終了しますか？",
  "session.control.terminate.consequence":
    "エージェントの作業を止めてセッションを閉じます。記録は残ります。すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。閉じたセッションは再び続けることができません。後で続けるには一時停止を使ってください。",
  "session.control.terminate.confirm": "セッションを終了",
  "session.control.restart": "最初からやり直す",
  "session.control.restart.done":
    "最初からやり直します。これまでの会話は引き継がず、保存済みの作業ファイルはそのままです。やりたいことをもう一度送ってください。",
  "session.control.cancel": "キャンセル",
  "session.control.sent":
    "リクエストを送信しました。新しい状態は会話の最後に表示されます。",
  "session.control.sent.turnOnly":
    "リクエストを送信しました。実行中の作業だけを止めます。ほかの人のメッセージやほかの用件が届くと、また動くことがあります。続けるにはメッセージを送ってください。",
  "session.refused.requester_inactive":
    "依頼者が無効化されたため、このセッションはこれ以上受け付けません。",
};

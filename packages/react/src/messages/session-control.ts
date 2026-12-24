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
    "이 승인은 구성원만 할 수 있습니다. 구성원에게 부탁하세요.",
  "session.control": "세션 제어",
  "session.control.interrupt": "지금 하는 일 멈추기",
  "session.control.pause": "일시 정지",
  "session.control.resume": "다시 시작",
  "session.control.terminate": "세션 끝내기",
  "session.control.terminate.title": "이 세션을 끝낼까요?",
  "session.control.terminate.consequence":
    "에이전트가 하던 일을 멈추고 세션을 닫습니다. 기록은 남습니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
  "session.control.terminate.consequence.recovery":
    "세션이 닫히고 다시 열 수 없습니다. 기다리는 메시지와 요청이 취소됩니다. 결과를 알 수 없는 턴은 그대로 남고, 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
  "session.control.terminate.confirm": "세션 끝내기",
  "session.control.restart": "새로 시작",
  "session.control.restart.title": "앞 대화를 잊고 새로 시작할까요?",
  "session.control.restart.consequence":
    "하던 턴을 멈추고 기다리는 메시지와 요청을 처리하지 않습니다. 다음 메시지부터 앞 대화를 이어받지 않습니다. 작업 파일은 커밋하지 않은 것까지 그대로 둡니다. 이미 밖에서 한 일(커밋·푸시 등)은 되돌리지 않습니다.",
  "session.control.restart.confirm": "새로 시작",
  "session.control.restart.done":
    "새로 시작했습니다. 앞 대화는 이어받지 않고, 작업 파일은 그대로입니다. 할 일을 다시 보내 주세요.",
  "session.control.cancel": "취소",
  "session.control.sent": "요청을 보냈습니다. 바뀐 상태는 제목 옆에 보입니다.",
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
  "session.control": "Session control",
  "session.control.interrupt": "Stop this work",
  "session.control.pause": "Pause",
  "session.control.resume": "Resume",
  "session.control.terminate": "End session",
  "session.control.terminate.title": "End this session?",
  "session.control.terminate.consequence":
    "Stops the agent and closes the session. The record stays. Nothing it already did outside (commits, pushes) is undone.",
  "session.control.terminate.consequence.recovery":
    "The session is closed and cannot be reopened. Waiting messages and requests are cancelled. A turn whose result is unknown stays as it is, and nothing already done outside (commits, pushes) is undone.",
  "session.control.terminate.confirm": "End session",
  "session.control.restart": "Start over",
  "session.control.restart.title": "Start over and forget the conversation?",
  "session.control.restart.consequence":
    "The running turn is stopped, and waiting messages and requests are not processed. From the next message on, the session does not remember the conversation so far. The work files stay as they are, uncommitted ones included. Nothing already done outside (commits, pushes) is undone.",
  "session.control.restart.confirm": "Start over",
  "session.control.restart.done":
    "Started over. The conversation so far is not carried over, and the work files are as they were. Send what you want done again.",
  "session.control.cancel": "Cancel",
  "session.control.sent": "Request sent. The new state shows beside the title.",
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
  "session.control": "セッション操作",
  "session.control.interrupt": "今の作業を止める",
  "session.control.pause": "一時停止",
  "session.control.resume": "再開",
  "session.control.terminate": "セッションを終了",
  "session.control.terminate.title": "このセッションを終了しますか？",
  "session.control.terminate.consequence":
    "エージェントの作業を止めてセッションを閉じます。記録は残ります。すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。",
  "session.control.terminate.consequence.recovery":
    "セッションは閉じられ、再び開くことはできません。待機中のメッセージとリクエストは取り消されます。結果が不明なターンはそのまま残り、すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。",
  "session.control.terminate.confirm": "セッションを終了",
  "session.control.restart": "最初からやり直す",
  "session.control.restart.title":
    "これまでの会話を忘れて最初からやり直しますか？",
  "session.control.restart.consequence":
    "実行中のターンを停止し、待機中のメッセージとリクエストは処理しません。次のメッセージからは、これまでの会話を引き継ぎません。作業ファイルは、コミットしていないものも含めてそのまま残ります。すでに外部で行った操作（コミット・プッシュなど）は元に戻りません。",
  "session.control.restart.confirm": "最初からやり直す",
  "session.control.restart.done":
    "最初からやり直します。これまでの会話は引き継がず、作業ファイルはそのままです。やりたいことをもう一度送ってください。",
  "session.control.cancel": "キャンセル",
  "session.control.sent":
    "リクエストを送信しました。変更後の状態はタイトルの横に表示されます。",
  "session.refused.requester_inactive":
    "依頼者が無効化されたため、このセッションはこれ以上受け付けません。",
};

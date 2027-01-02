/**
 * An owner's emergency stop of one session and its lifting, and the pause or
 * close that may need one as it cannot save.
 */
export const sessionEmergencyStopKo = {
  "session.stuck.pause":
    "작업을 저장하지 못해 일시 정지가 끝나지 않고 있습니다.",
  "session.stuck.close": "작업을 저장하지 못해 세션을 닫지 못하고 있습니다.",
  "session.stuck.retrying": "저장은 계속 다시 시도합니다.",
  "session.stuck.retryingStorage":
    "저장은 계속 다시 시도하니, 서버의 저장 공간을 확인해 보세요.",
  "session.stuck.retryingTellOwner":
    "저장은 계속 다시 시도하지만, 오래 걸리면 오너에게 알려 주세요.",
  "session.stuck.pauseProgram":
    "에이전트가 켜 둔 프로그램이 끝나면 저장되고 멈춥니다.",
  "session.stuck.closeProgram":
    "에이전트가 켜 둔 프로그램이 끝나면 저장되고 닫힙니다.",
  "session.stuck.storage": "서버의 저장 공간을 확인해 보세요.",
  "session.stuck.tellOwner": "계속 이러면 오너에게 알려 주세요.",
  "session.stuck.stop":
    "기다릴 수 없으면 [{action}]로 바로 멈출 수 있지만, 마지막으로 저장한 뒤에 바뀐 파일과 대화는 에이전트에게 남지 않습니다.",
  "session.stuck.end":
    "기다릴 수 없으면 [{action}]로 바로 닫을 수 있지만, 마지막으로 저장한 뒤에 바뀐 파일은 남지 않을 수 있습니다.",
  "session.estop.action": "긴급 정지",
  "session.estop.title": "이 세션 긴급 정지: {name}",
  "session.estop.what":
    "하던 일을 바로 끝내고 이 세션의 비밀 값을 회수합니다. 바깥에 이미 한 일은 남습니다.",
  "session.estop.until":
    "오너가 풀 때까지 글을 받지 않고, 기다리던 글과 승인, 질문은 취소합니다.",
  "session.estop.submitting": "멈추는 중",
  "session.estop.reason.secret_exposed": "비밀 값이나 개인정보가 나옴",
  "session.estop.reason.unwanted_work": "하면 안 되는 일을 하고 있음",
  "session.estop.reason.stop_other": "그 밖",
  "session.estop.reason.resolved": "원인을 찾아 해결함",
  "session.estop.reason.not_a_problem": "문제가 아니었음",
  "session.estop.reason.lift_other": "그 밖",
  "session.estop.kept":
    "이유는 감사 기록에 남고, 이 세션을 볼 수 있는 사람에게 보입니다.",
  "session.estop.liftKept": "이유는 감사 기록에 남습니다.",
  "session.estop.notice": "오너가 이 세션을 긴급 정지했습니다. 이유: {reason}",
  "session.estop.noticeOther": "이 세션은 긴급 정지되었습니다. 이유: {reason}",
  "session.estop.noticeBare": "이 세션은 긴급 정지되었습니다.",
  "session.estop.meta": "긴급 정지 · {at}",
  "session.estop.off": "오너가 풀 때까지 글을 보낼 수 없습니다.",
  "session.estop.settling":
    "하던 일이 끝나는 중입니다. 끝난 것이 확인되면 풀 수 있습니다.",
  "session.estop.lift": "풀기",
  "session.estop.liftTitle": "이 세션 긴급 정지 풀기: {name}",
  "session.estop.liftWhat":
    "이 세션이 다시 글을 받습니다. 하던 일은 누가 글을 써야 이어집니다.",
  "session.estop.liftGone": "취소된 승인과 질문은 돌아오지 않습니다.",
  "session.estop.byOperator": "전에 서버에서 멈춘 세션입니다.",
  "session.estop.byUnknown": "누가 멈췄는지 기록이 없습니다.",
  "session.estop.lifting": "푸는 중",
  "session.estop.lifted": "긴급 정지를 풀었습니다. 글을 쓰면 이어집니다.",
  "session.estop.notStopped": "이 세션은 긴급 정지되어 있지 않습니다.",
  "session.estop.closed": "이미 종료된 세션입니다.",
  "session.estop.legacy":
    "예전 방식으로 실행한 세션이라 긴급 정지할 수 없습니다. [세션 종료]를 쓰세요.",
  "session.estop.find": "세션 ID로 긴급 정지하거나 풀기",
  "session.estop.findId": "세션 ID 전체",
  "session.estop.findWhat":
    "볼 수 없는 세션도 긴급 정지하거나 풀 수 있습니다. 내용은 보이지 않습니다.",
  "session.estop.findDo": "할 일",
  "session.estop.next": "다음",
  "session.estop.findEmpty": "세션 ID를 넣어 주세요.",
  "session.estop.findNone":
    "이 ID로 찾은 세션이 없습니다. 앞부분만 넣었다면 전체를 넣어 주세요.",
  "session.estop.unseen":
    "내가 볼 수 없는 세션입니다. 내용도, 누구의 세션인지도 보이지 않습니다.",
  "session.estop.stoppedById":
    "세션 {id}의 긴급 정지를 걸었습니다. 풀 때도 같은 ID로 찾습니다.",
  "session.estop.liftedById": "세션 {id}의 긴급 정지를 풀었습니다.",
};

export const sessionEmergencyStopEn: Record<
  keyof typeof sessionEmergencyStopKo,
  string
> = {
  "session.stuck.pause":
    "The pause is not finishing because the work could not be saved.",
  "session.stuck.close":
    "The session is not closing because the work could not be saved.",
  "session.stuck.retrying": "Saving keeps being tried again.",
  "session.stuck.retryingStorage":
    "Saving keeps being tried again, so check the storage space on the server.",
  "session.stuck.retryingTellOwner":
    "Saving keeps being tried again; if this goes on, tell an owner.",
  "session.stuck.pauseProgram":
    "It is saved and pauses once the program the agent left running ends.",
  "session.stuck.closeProgram":
    "It is saved and closes once the program the agent left running ends.",
  "session.stuck.storage": "Check the storage space on the server.",
  "session.stuck.tellOwner": "If this goes on, tell an owner.",
  "session.stuck.stop":
    "If you cannot wait, [{action}] stops it at once, but the agent will not have the files changed or the conversation since the last save.",
  "session.stuck.end":
    "If you cannot wait, [{action}] closes it at once, but files changed since the last save may be gone.",
  "session.estop.action": "Emergency stop",
  "session.estop.title": "Emergency-stop this session: {name}",
  "session.estop.what":
    "The work ends at once and this session's secrets are taken back. What was already done outside stays.",
  "session.estop.until":
    "It takes no messages until an owner lifts the stop. Waiting messages, approvals and questions are cancelled.",
  "session.estop.submitting": "Stopping",
  "session.estop.reason.secret_exposed": "Secrets or personal data came out",
  "session.estop.reason.unwanted_work": "It is doing something it should not",
  "session.estop.reason.stop_other": "Something else",
  "session.estop.reason.resolved": "The cause was found and fixed",
  "session.estop.reason.not_a_problem": "It was not a problem",
  "session.estop.reason.lift_other": "Something else",
  "session.estop.kept":
    "The reason is kept in the audit log and shown to people who can see this session.",
  "session.estop.liftKept": "The reason is kept in the audit log.",
  "session.estop.notice":
    "An owner emergency-stopped this session. Reason: {reason}",
  "session.estop.noticeOther":
    "This session was emergency-stopped. Reason: {reason}",
  "session.estop.noticeBare": "This session was emergency-stopped.",
  "session.estop.meta": "Emergency stop · {at}",
  "session.estop.off":
    "You cannot send messages until an owner lifts the emergency stop.",
  "session.estop.settling":
    "The work is still ending. The emergency stop can be lifted once that is confirmed.",
  "session.estop.lift": "Lift stop",
  "session.estop.liftTitle": "Lift the emergency stop of this session: {name}",
  "session.estop.liftWhat":
    "The session takes messages again. The work goes on only when someone writes.",
  "session.estop.liftGone":
    "Cancelled approvals and questions do not come back.",
  "session.estop.byOperator": "This session was stopped on the server earlier.",
  "session.estop.byUnknown": "There is no record of who stopped it.",
  "session.estop.lifting": "Lifting",
  "session.estop.lifted":
    "The emergency stop was lifted. It goes on when someone writes.",
  "session.estop.notStopped": "This session is not emergency-stopped.",
  "session.estop.closed": "This session has already ended.",
  "session.estop.legacy":
    "This session runs the older way and cannot be emergency-stopped. Use [End session].",
  "session.estop.find": "Emergency-stop or lift by session ID",
  "session.estop.findId": "Full session ID",
  "session.estop.findWhat":
    "You can emergency-stop a session you cannot see, or lift its stop. Its content is not shown.",
  "session.estop.findDo": "What to do",
  "session.estop.next": "Next",
  "session.estop.findEmpty": "Enter a session ID.",
  "session.estop.findNone":
    "No session has this ID. If you entered only the first part, enter all of it.",
  "session.estop.unseen":
    "You cannot see this session. Its content and whose it is are not shown.",
  "session.estop.stoppedById":
    "Session {id} was emergency-stopped. Use the same ID to lift the stop.",
  "session.estop.liftedById": "The emergency stop of session {id} was lifted.",
};

export const sessionEmergencyStopJa: Record<
  keyof typeof sessionEmergencyStopKo,
  string
> = {
  "session.stuck.pause": "作業を保存できず、一時停止が完了していません。",
  "session.stuck.close": "作業を保存できず、セッションを閉じられていません。",
  "session.stuck.retrying": "保存は引き続き再試行します。",
  "session.stuck.retryingStorage":
    "保存は引き続き再試行しますので、サーバーの保存容量を確認してみてください。",
  "session.stuck.retryingTellOwner":
    "保存は引き続き再試行しますが、続くようならオーナーに知らせてください。",
  "session.stuck.pauseProgram":
    "エージェントが起動したプログラムが終わると、保存されて一時停止します。",
  "session.stuck.closeProgram":
    "エージェントが起動したプログラムが終わると、保存されて閉じます。",
  "session.stuck.storage": "サーバーの保存容量を確認してみてください。",
  "session.stuck.tellOwner": "続くようならオーナーに知らせてください。",
  "session.stuck.stop":
    "待てない場合は [{action}] ですぐに止められますが、最後に保存した後に変わったファイルと会話はエージェントに残りません。",
  "session.stuck.end":
    "待てない場合は [{action}] ですぐに閉じられますが、最後に保存した後に変わったファイルは残らないことがあります。",
  "session.estop.action": "緊急停止",
  "session.estop.title": "このセッションを緊急停止: {name}",
  "session.estop.what":
    "進行中の作業をすぐに終了し、このセッションのシークレットを回収します。外部で済んだことは残ります。",
  "session.estop.until":
    "オーナーが解除するまでメッセージを受け付けず、待っているメッセージ、承認、質問は取り消します。",
  "session.estop.submitting": "停止中",
  "session.estop.reason.secret_exposed": "シークレットや個人情報が出た",
  "session.estop.reason.unwanted_work": "してはいけない作業をしている",
  "session.estop.reason.stop_other": "その他",
  "session.estop.reason.resolved": "原因を特定して解決した",
  "session.estop.reason.not_a_problem": "問題ではなかった",
  "session.estop.reason.lift_other": "その他",
  "session.estop.kept":
    "理由は監査ログに残り、このセッションを閲覧できる人に表示されます。",
  "session.estop.liftKept": "理由は監査ログに残ります。",
  "session.estop.notice":
    "オーナーがこのセッションを緊急停止しました。理由: {reason}",
  "session.estop.noticeOther":
    "このセッションは緊急停止されました。理由: {reason}",
  "session.estop.noticeBare": "このセッションは緊急停止されました。",
  "session.estop.meta": "緊急停止 · {at}",
  "session.estop.off": "オーナーが解除するまでメッセージを送信できません。",
  "session.estop.settling":
    "作業を終了しています。終了を確認できたら解除できます。",
  "session.estop.lift": "解除",
  "session.estop.liftTitle": "このセッションの緊急停止を解除: {name}",
  "session.estop.liftWhat":
    "このセッションが再びメッセージを受け付けます。作業は誰かが書き込むと続きます。",
  "session.estop.liftGone": "取り消された承認と質問は元に戻りません。",
  "session.estop.byOperator": "以前サーバー側で停止されたセッションです。",
  "session.estop.byUnknown": "誰が停止したかの記録がありません。",
  "session.estop.lifting": "解除中",
  "session.estop.lifted": "緊急停止を解除しました。書き込むと続きます。",
  "session.estop.notStopped": "このセッションは緊急停止されていません。",
  "session.estop.closed": "すでに終了したセッションです。",
  "session.estop.legacy":
    "以前の方式で実行されたセッションのため、緊急停止できません。[セッションを終了] を使ってください。",
  "session.estop.find": "セッション ID で緊急停止・解除",
  "session.estop.findId": "セッション ID（全体）",
  "session.estop.findWhat":
    "閲覧できないセッションも緊急停止や解除ができます。内容は表示されません。",
  "session.estop.findDo": "操作",
  "session.estop.next": "次へ",
  "session.estop.findEmpty": "セッション ID を入力してください。",
  "session.estop.findNone":
    "この ID のセッションは見つかりません。先頭だけを入力した場合は、全体を入力してください。",
  "session.estop.unseen":
    "自分が閲覧できないセッションです。内容も、誰のセッションかも表示しません。",
  "session.estop.stoppedById":
    "セッション {id} を緊急停止しました。解除するときも同じ ID で探します。",
  "session.estop.liftedById": "セッション {id} の緊急停止を解除しました。",
};

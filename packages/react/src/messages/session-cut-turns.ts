export const sessionCutTurnsKo = {
  "session.event.workerOwnershipLost":
    "작업이 중간에 끊겼습니다. 서버 연결이 잠시 끊겼습니다. 마지막 저장 지점 뒤에 한 일은 확인이 필요합니다.",
  "session.event.workerGone": "하던 턴이 끊겼습니다.",
  "session.event.workerGoneNote":
    "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
  "session.event.cutTurnOutsideNote":
    "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
  "session.event.cutTurnRetrying": "하던 턴이 끊겨 다시 시도합니다.",
  "session.event.drainHeld":
    "서버가 거듭 내려가 일이 나아가지 않아 이어 가기를 멈췄습니다. 답하면 하던 곳에서 이어 갑니다.",
  "session.event.cutTurnGaveUp":
    "하던 턴이 끊겨 다시 시도했지만 이어 가지 못했습니다.",
  "session.event.answeredUnsaved":
    "답은 나왔지만 작업 기록을 저장하지 못했습니다.",
  "session.event.answeredUnsavedNote":
    "이 답에서 말한 파일이나 바뀐 파일은 남지 않았을 수 있습니다.",
  "session.event.answeredUnsavedAgain":
    "다시 하면 이 요청을 처음부터 다시 합니다.",
  "session.event.answeredUnsavedOutside":
    "그때 push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
} as const;

export const sessionCutTurnsEn: Record<keyof typeof sessionCutTurnsKo, string> =
  {
    "session.event.workerOwnershipLost":
      "The work was cut off partway. The connection to the server dropped for a moment. What it did after the last checkpoint needs checking.",
    "session.event.workerGone": "The turn was cut off.",
    "session.event.workerGoneNote":
      "Work done after the last save may still be there.",
    "session.event.cutTurnOutsideNote":
      "If you continue, the agent is told to check first for anything it already did outside, such as a push or a comment.",
    "session.event.cutTurnRetrying": "The turn was cut off. Trying again.",
    "session.event.drainHeld":
      "Servers kept shutting down before any step finished, so the work no longer carries on by itself. Reply to go on from where it stopped.",
    "session.event.cutTurnGaveUp":
      "The turn was cut off, and trying again did not get it going.",
    "session.event.answeredUnsaved":
      "The answer came, but the work behind it wasn't saved.",
    "session.event.answeredUnsavedNote":
      "Files it names or changed may not have been kept.",
    "session.event.answeredUnsavedAgain":
      "Running it again starts this request from the beginning.",
    "session.event.answeredUnsavedOutside":
      "The agent is then told to check first for anything it already did outside, such as a push or a comment.",
  };

export const sessionCutTurnsJa: Record<keyof typeof sessionCutTurnsKo, string> =
  {
    "session.event.workerOwnershipLost":
      "作業が途中で途切れました。サーバーとの接続が一時的に切れました。最後の保存ポイントより後に行ったことは確認が必要です。",
    "session.event.workerGone": "作業中のターンが途切れました。",
    "session.event.workerGoneNote":
      "最後の保存の後に行った作業は残っている場合があります。",
    "session.event.cutTurnOutsideNote":
      "続けると、push やコメントなど、外部ですでに行ったことがないか先に確認するよう、エージェントに伝えます。",
    "session.event.cutTurnRetrying":
      "作業中のターンが途切れたため、再試行します。",
    "session.event.drainHeld":
      "サーバーの停止が続いて作業が進まないため、自動の再開を止めました。返信すると中断したところから続けます。",
    "session.event.cutTurnGaveUp":
      "作業中のターンが途切れ、再試行しましたが続けられませんでした。",
    "session.event.answeredUnsaved":
      "回答は出ましたが、作業の記録を保存できませんでした。",
    "session.event.answeredUnsavedNote":
      "この回答で触れたファイルや変更したファイルは残っていない場合があります。",
    "session.event.answeredUnsavedAgain":
      "やり直すと、この依頼を最初から実行します。",
    "session.event.answeredUnsavedOutside":
      "その際、push やコメントなど、外部ですでに行ったことがないか先に確認するよう、エージェントに伝えます。",
  };

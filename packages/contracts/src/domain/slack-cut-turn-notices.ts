import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  continueEdited:
    "원래 글이 바뀌어 이어서 할 수 없어요. 필요한 내용을 새로 적어 주세요.",
  continueDeleted:
    "원래 글이 지워져 이어서 할 수 없어요. 필요한 내용을 새로 적어 주세요.",
  // A turn its tool call limit ended; the session takes the next reply.
  toolCallLimit:
    "도구를 너무 많이 불러 이번 턴을 멈췄어요. 이어서 하려면 답글을 주세요",
  // A turn that went too long with no activity; the session takes the next reply.
  turnStalled:
    "이번 턴은 오래 아무 진행이 없어 멈췄어요. 이어서 하려면 답글을 주세요",
  ownershipLost:
    "작업이 중간에 끊겼어요. 서버 연결이 잠시 끊겼어요. 마지막 저장 지점 뒤에 한 일은 확인이 필요해요.",
  ownershipLostContinue: "이어서 하기",
  // A turn whose worker went away. The owner fixed these two lines as
  // written: they keep a sentence ending of their own.
  workerGone: "하던 턴이 끊겼습니다.",
  workerGoneNote: "마지막 저장 뒤에 한 일은 남아 있을 수 있습니다.",
  // A turn its worker ended because the object store stayed unreachable.
  // The bracketed word is `ownershipLostContinue`, the button under it.
  storageUnavailable:
    "저장 서버에 닿지 못해 이번 요청을 끝내지 못했어요. 이 요청에서 바뀐 파일은 저장되지 않았어요. [이어서 하기]를 누르면 이 요청부터 다시 해요.",
  // A cut-off turn the platform runs again by itself, said once per request,
  // and the last such run that did not get it going. Drafts in the same
  // sentence ending as workerGone, until the owner fixes them.
  cutTurnRetrying: "하던 턴이 끊겨 다시 시도합니다.",
  cutTurnGaveUp: "하던 턴이 끊겨 다시 시도했지만 이어 가지 못했습니다.",
  // A turn that gave its answer, posted right above, before its work was saved.
  // The button under it runs the request again.
  answeredUnsaved: "답은 나왔지만 작업 기록을 저장하지 못했습니다.",
  answeredUnsavedNote:
    "이 답에서 말한 파일이나 바뀐 파일은 남지 않았을 수 있습니다. 다시 하면 이 요청을 처음부터 다시 합니다.",
  // Before the note where the thread does not get the answer itself, by the
  // button that opens the session.
  answeredOnWeb: "답은 웹에서 볼 수 있습니다.",
  answeredUnsavedAgain: "처음부터 다시 하기",
  // Whose routine's run was cut off, after the routine's name.
  cutRoutineOfGuest: "게스트가 마지막으로 저장한 루틴의 작업이에요",
  cutRoutineUnconfirmed:
    "멤버로 확인되지 않은 사람이 마지막으로 저장한 루틴의 작업이에요",
  // A session that stopped before it answered: the thread's next message
  // starts it over, and its first answer opens with what became of the earlier
  // attempt.
  startFresh:
    "답하기 전에 작업이 끊겼어요. 이 스레드에 이어서 말하면 새로 시작해요.",
  startedFresh:
    "앞의 시도는 답하기 전에 끊겼어요. 이 스레드를 읽고 새로 시작했어요.",
  startedFreshOutsideUnknown: "바깥에 한 일이 있는지는 확인하지 못했어요.",
  // Whoever presses the button an earlier release put on that notice.
  startFreshPressed: "이 스레드에 이어서 말하면 새로 시작해요",
  startFreshGoneOn: "이 작업은 이미 이어졌어요",
  startFreshEnded: "이 작업은 이미 끝났어요",
  storageLimit:
    "이 설치의 저장 한도에 남은 자리가 모자라 이 요청을 받지 못했어요. 오너에게 ‘메시지 저장 용량’을 늘려 달라고 요청하세요",
} as const;

export const SLACK_CUT_TURN_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    continueEdited:
      "元のメッセージが編集されたため、続けられません。必要な内容を新しく送ってください。",
    continueDeleted:
      "元のメッセージが削除されたため、続けられません。必要な内容を新しく送ってください。",
    toolCallLimit:
      "ツールを呼び出しすぎたため、このターンを止めました。続けるには返信してください",
    turnStalled:
      "このターンは長い間進みがなかったため、止めました。続けるには返信してください",
    ownershipLost:
      "作業が途中で途切れました。サーバーとの接続が一時的に切れました。最後の保存地点より後に行ったことは確認が必要です。",
    ownershipLostContinue: "続きから進める",
    workerGone: "作業中のターンが途切れました。",
    workerGoneNote: "最後の保存の後に行った作業は残っている場合があります。",
    storageUnavailable:
      "保存サーバーに接続できず、この依頼を完了できませんでした。この依頼で変更したファイルは保存されていません。[続きから進める]を押すと、この依頼からやり直します。",
    cutTurnRetrying: "作業中のターンが途切れたため、再試行します。",
    cutTurnGaveUp:
      "作業中のターンが途切れ、再試行しましたが続けられませんでした。",
    answeredUnsaved: "回答は出ましたが、作業の記録を保存できませんでした。",
    answeredUnsavedNote:
      "この回答で触れたファイルや変更したファイルは残っていない場合があります。やり直すと、この依頼を最初から実行します。",
    answeredOnWeb: "回答はウェブで確認できます。",
    answeredUnsavedAgain: "最初からやり直す",
    cutRoutineOfGuest: "ゲストが最後に保存したルーティンの作業です",
    cutRoutineUnconfirmed:
      "メンバーと確認できていない人が最後に保存したルーティンの作業です",
    startFresh:
      "返答する前に作業が中断されました。このスレッドに続けて書くと、新しく始めます。",
    startedFresh:
      "前回は返答する前に中断されました。このスレッドを読んで、新しく始めました。",
    startedFreshOutsideUnknown:
      "それまでに外部で何か行ったかどうかは確認できませんでした。",
    startFreshPressed: "このスレッドに続けて書くと、新しく始めます",
    startFreshGoneOn: "この作業はすでに続きが始まっています",
    startFreshEnded: "この作業はすでに終了しています",
    storageLimit:
      "この環境の保存容量の上限に空きが足りず、このリクエストを受け付けられませんでした。オーナーに「メッセージの保存容量」を増やすよう依頼してください",
  },
  en: {
    continueEdited:
      "The original message was edited, so it can't be continued. Send what you need as a new message.",
    continueDeleted:
      "The original message was deleted, so it can't be continued. Send what you need as a new message.",
    toolCallLimit:
      "This turn called tools too many times, so it was stopped. Reply to continue",
    turnStalled:
      "This turn made no progress for too long, so it was stopped. Reply to continue",
    ownershipLost:
      "The work was cut off partway. The connection to the server dropped for a moment. What it did after the last save point needs checking.",
    ownershipLostContinue: "Continue",
    workerGone: "The turn was cut off.",
    workerGoneNote: "Work done after the last save may still be there.",
    storageUnavailable:
      "Couldn't reach the storage server, so this request didn't finish. Files changed in it weren't saved. Press [Continue] to pick it up again from this request.",
    cutTurnRetrying: "The turn was cut off. Trying again.",
    cutTurnGaveUp:
      "The turn was cut off, and trying again did not get it going.",
    answeredUnsaved: "The answer came, but the work behind it wasn't saved.",
    answeredUnsavedNote:
      "Files it names or changed may not have been kept. Running it again starts this request from the beginning.",
    answeredOnWeb: "You can read the answer on the web.",
    answeredUnsavedAgain: "Run again",
    cutRoutineOfGuest: "Work of a routine a guest last saved",
    cutRoutineUnconfirmed:
      "Work of a routine last saved by someone not confirmed to be a member",
    startFresh:
      "The work was cut off before I could answer. Write in this thread and I will start again.",
    startedFresh:
      "The earlier attempt was cut off before it answered. I read this thread and started again.",
    startedFreshOutsideUnknown:
      "I could not confirm whether it had already done anything outside.",
    startFreshPressed: "Write in this thread and I will start again",
    startFreshGoneOn: "This work has already gone on",
    startFreshEnded: "This work has already ended",
    storageLimit:
      "This installation's storage limit has too little room left, so this request was not taken. Ask an owner to raise “Message storage”",
  },
};

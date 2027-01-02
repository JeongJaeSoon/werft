export const sessionChatKo = {
  "session.chat.tools": "도구 호출 {count}",
  "session.chat.agent": "에이전트",
  "session.chat.egressDenied": "막은 주소: {destination} (허용 목록에 없음)",
  "session.preview": "미리보기",
  "session.sourceDeleted": "Slack에서 삭제됨",
  "session.toolWordsWithheld":
    "관련된 요청의 글이 Slack에서 삭제되어 도구가 다룬 파일 이름과 내용을 표시하지 않습니다.",
  "session.chat.failed": "실패",
  "session.chat.turnFailed": "턴이 실패했습니다",
  "session.chat.finished": "세션 종료",
  "session.chat.notRun": "실행 안 함",
  "session.chat.workspaceQuotaExceeded":
    "작업 공간이 한도를 넘어 이 요청을 멈췄습니다. 파일을 줄인 뒤 다시 요청해 주세요.",
  "session.chat.continue": "이어서 하기",
  "session.chat.runAgain": "처음부터 다시 하기",
} as const;

export const sessionChatEn: Record<keyof typeof sessionChatKo, string> = {
  "session.chat.tools": "Tool calls {count}",
  "session.chat.agent": "Agent",
  "session.chat.egressDenied":
    "Blocked destination: {destination} (not on the allow list)",
  "session.preview": "Preview",
  "session.sourceDeleted": "Deleted in Slack",
  "session.toolWordsWithheld":
    "A related request was deleted in Slack, so the file names and contents this tool handled are not shown.",
  "session.chat.failed": "Failed",
  "session.chat.turnFailed": "The turn failed",
  "session.chat.finished": "Session ended",
  "session.chat.notRun": "Not run",
  "session.chat.workspaceQuotaExceeded":
    "The workspace passed its limit, so this request stopped. Remove some files, then ask again.",
  "session.chat.continue": "Continue",
  "session.chat.runAgain": "Run again",
};

export const sessionChatJa: Record<keyof typeof sessionChatKo, string> = {
  "session.chat.tools": "ツール呼び出し {count}",
  "session.chat.agent": "エージェント",
  "session.chat.egressDenied":
    "ブロックした宛先: {destination}（許可リストにありません）",
  "session.preview": "プレビュー",
  "session.sourceDeleted": "Slack で削除済み",
  "session.toolWordsWithheld":
    "関連する依頼のメッセージが Slack で削除されたため、ツールが扱ったファイルの名前と内容は表示しません。",
  "session.chat.failed": "失敗",
  "session.chat.turnFailed": "ターンが失敗しました",
  "session.chat.finished": "セッション終了",
  "session.chat.notRun": "未実行",
  "session.chat.workspaceQuotaExceeded":
    "作業スペースが上限を超えたため、この依頼を止めました。ファイルを減らしてから、もう一度依頼してください。",
  "session.chat.continue": "続きから進める",
  "session.chat.runAgain": "最初からやり直す",
};

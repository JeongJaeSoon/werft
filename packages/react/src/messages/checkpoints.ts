/** The session's checkpoint timeline on the activity tab. */
export const checkpointsKo = {
  "session.checkpoints.title": "저장 지점",
  "session.checkpoints.hint":
    "에이전트가 작업 공간을 저장한 지점입니다. 다시 시작하면 '지금'에서 이어 갑니다. 마우스를 올리거나 누르면 상세가 보입니다.",
  "session.checkpoints.noRepo": "저장소 없는 세션은 바뀐 파일을 세지 않습니다.",
  "session.checkpoints.more": "이전 저장 지점 더 보기",
  "session.checkpoints.current": "지금",
  "session.checkpoints.retired": "새로 시작하며 버림",
  "session.checkpoints.turn": "{turn}번째 메시지 뒤",
  "session.checkpoints.files": "파일 {count}개",
  "session.checkpoints.noChanges": "바뀐 파일 없음",
  "session.checkpoints.uncounted": "바뀐 파일을 세지 못했습니다",
  "session.checkpoints.collected": "저장본 정리됨",
  "session.checkpoints.resumed": "#{revision}에서 이어 감",
  "session.checkpoints.fresh": "새로 시작",
  "session.checkpoints.binary": "바이너리",
  "session.checkpoints.untracked": "새 파일 · 줄 수 안 셈",
  "session.checkpoints.renamed": "{from} → {to}",
  "session.checkpoints.others": "외 {count}개",
  "session.checkpoints.withheld":
    "관련된 요청의 글이 Slack에서 삭제되어 파일 {count}개의 이름을 표시하지 않습니다.",
  "session.checkpoints.sourceEmptied":
    "원래 세션이 비워져 파일 {count}개의 이름을 표시하지 않습니다.",
} as const;

export const checkpointsEn: Record<keyof typeof checkpointsKo, string> = {
  "session.checkpoints.title": "Checkpoints",
  "session.checkpoints.hint":
    "Where the agent saved the workspace. A restart goes on from 'Now'. Hover or tap a row for details.",
  "session.checkpoints.noRepo":
    "A session without a repository does not count changed files.",
  "session.checkpoints.more": "Show earlier checkpoints",
  "session.checkpoints.current": "Now",
  "session.checkpoints.retired": "Dropped by a fresh start",
  "session.checkpoints.turn": "After message {turn}",
  "session.checkpoints.files": "{count} files",
  "session.checkpoints.noChanges": "No changed files",
  "session.checkpoints.uncounted": "Changed files could not be counted",
  "session.checkpoints.collected": "Saved copy cleaned up",
  "session.checkpoints.resumed": "Continues from #{revision}",
  "session.checkpoints.fresh": "Fresh start",
  "session.checkpoints.binary": "Binary",
  "session.checkpoints.untracked": "New file · lines not counted",
  "session.checkpoints.renamed": "{from} → {to}",
  "session.checkpoints.others": "{count} more",
  "session.checkpoints.withheld":
    "Files not named because a related request was deleted in Slack: {count}",
  "session.checkpoints.sourceEmptied":
    "Files not named because the original session was emptied: {count}",
};

export const checkpointsJa: Record<keyof typeof checkpointsKo, string> = {
  "session.checkpoints.title": "保存ポイント",
  "session.checkpoints.hint":
    "エージェントがワークスペースを保存した地点です。再開すると「現在」から続けます。マウスを重ねるか押すと詳細が見えます。",
  "session.checkpoints.noRepo":
    "リポジトリのないセッションは変更ファイルを数えません。",
  "session.checkpoints.more": "以前の保存ポイントをもっと見る",
  "session.checkpoints.current": "現在",
  "session.checkpoints.retired": "新規開始で破棄",
  "session.checkpoints.turn": "{turn}件目のメッセージの後",
  "session.checkpoints.files": "ファイル {count} 件",
  "session.checkpoints.noChanges": "変更ファイルなし",
  "session.checkpoints.uncounted": "変更ファイルを数えられませんでした",
  "session.checkpoints.collected": "保存分を整理済み",
  "session.checkpoints.resumed": "#{revision} から続行",
  "session.checkpoints.fresh": "新規開始",
  "session.checkpoints.binary": "バイナリ",
  "session.checkpoints.untracked": "新規ファイル · 行数は数えない",
  "session.checkpoints.renamed": "{from} → {to}",
  "session.checkpoints.others": "ほか {count} 件",
  "session.checkpoints.withheld":
    "関連する依頼のメッセージが Slack で削除されたため、ファイル {count} 件の名前は表示しません。",
  "session.checkpoints.sourceEmptied":
    "元のセッションが空になったため、ファイル {count} 件の名前は表示しません。",
};

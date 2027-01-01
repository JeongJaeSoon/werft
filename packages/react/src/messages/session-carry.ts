export const sessionCarryKo = {
  "session.carry.from": "‘{title}’에서 이어받은 대화",
  "session.carry.fromHidden": "지금은 볼 수 없는 세션에서 이어받은 대화",
  "session.carry.count": "메시지 {count}개",
  "session.carry.original": "원래 세션 보기",
  "session.carry.sinceRestart": "새로 시작한 뒤의 대화만 이어받았습니다.",
  "session.carry.person": "사람",
  "session.carry.answerLost":
    "서버의 파일 저장소가 이 답의 전부나 일부가 들었을 수 있는 파일을 잃었습니다. 되살릴 수 없습니다.",
  "session.carry.loading": "이어받은 대화를 불러오는 중",
  "session.info.carriedFrom": "이어받은 세션",
  "session.info.carriedFromHidden": "지금은 볼 수 없는 세션",
} as const;

export const sessionCarryEn: Record<keyof typeof sessionCarryKo, string> = {
  // Short, for a phone keeps all of it and cuts the title.
  "session.carry.from": "Carried over from “{title}”",
  "session.carry.fromHidden":
    "Conversation carried over from a session you can no longer see",
  "session.carry.count": "Messages: {count}",
  "session.carry.original": "View the original session",
  "session.carry.sinceRestart":
    "Only what was said after it was started over came along.",
  "session.carry.person": "Person",
  "session.carry.answerLost":
    "The server's file storage lost a file that all or part of this answer may have been in. It cannot be brought back.",
  "session.carry.loading": "Loading the conversation carried over",
  "session.info.carriedFrom": "Carried over from",
  "session.info.carriedFromHidden": "A session you can no longer see",
};

export const sessionCarryJa: Record<keyof typeof sessionCarryKo, string> = {
  "session.carry.from": "「{title}」から引き継いだ会話",
  "session.carry.fromHidden": "今は見られないセッションから引き継いだ会話",
  "session.carry.count": "{count}件",
  "session.carry.original": "元のセッションを見る",
  "session.carry.sinceRestart":
    "最初からやり直した後の会話だけを引き継ぎました。",
  "session.carry.person": "人",
  "session.carry.answerLost":
    "サーバーのファイルストレージが、この回答の全部または一部が入っていた可能性のあるファイルを失いました。元に戻せません。",
  "session.carry.loading": "引き継いだ会話を読み込んでいます",
  "session.info.carriedFrom": "引き継いだセッション",
  "session.info.carriedFromHidden": "今は見られないセッション",
};

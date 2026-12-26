/**
 * The files that came with a turn's message and its agent could not read.
 * `session.unreadFile.*` says why, by the reason the server gave.
 */
export const sessionFilesKo = {
  "session.unreadFiles.title": "읽지 못한 파일",
  "session.unreadFiles.unnamed": "이름 없는 파일",
  "session.unreadFile.no_permission":
    "에이전트의 Slack 앱에 파일을 읽을 권한이 없습니다",
  "session.unreadFile.too_large": "{max}MB를 넘습니다",
  "session.unreadFile.unsupported": "그림, PDF, 텍스트 파일이 아닙니다",
  "session.unreadFile.external": "Slack 밖에 있는 파일입니다",
  "session.unreadFile.deleted": "Slack에서 삭제된 파일입니다",
  "session.unreadFile.failed": "이번에는 읽지 못했습니다",
} as const;

export const sessionFilesEn: Record<keyof typeof sessionFilesKo, string> = {
  "session.unreadFiles.title": "Files it could not read",
  "session.unreadFiles.unnamed": "File without a name",
  "session.unreadFile.no_permission":
    "the agent's Slack app has no permission to read files",
  "session.unreadFile.too_large": "larger than {max} MB",
  "session.unreadFile.unsupported": "not a picture, a PDF or a text file",
  "session.unreadFile.external": "kept outside Slack",
  "session.unreadFile.deleted": "deleted in Slack",
  "session.unreadFile.failed": "could not be read this time",
};

export const sessionFilesJa: Record<keyof typeof sessionFilesKo, string> = {
  "session.unreadFiles.title": "読めなかったファイル",
  "session.unreadFiles.unnamed": "名前のないファイル",
  "session.unreadFile.no_permission":
    "エージェントの Slack アプリにファイルを読む権限がありません",
  "session.unreadFile.too_large": "{max}MB を超えています",
  "session.unreadFile.unsupported": "画像、PDF、テキストファイルではありません",
  "session.unreadFile.external": "Slack の外にあるファイルです",
  "session.unreadFile.deleted": "Slack で削除されたファイルです",
  "session.unreadFile.failed": "今回は読めませんでした",
};

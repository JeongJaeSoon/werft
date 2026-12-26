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
  "session.unreadFile.too_many":
    "메시지 하나에서 앞의 {count}개까지만 읽습니다",
  "session.unreadFile.outsider": "다른 회사 사람이 올린 파일은 열지 않습니다",
  "session.unreadFile.unknown_poster":
    "누가 올렸는지 Slack에서 확인하지 못했습니다",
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
  "session.unreadFile.too_many":
    "only the first {count} files of a message are read",
  "session.unreadFile.outsider":
    "files from people of another organization are not opened",
  "session.unreadFile.unknown_poster":
    "Slack could not confirm who posted the file",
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
  "session.unreadFile.too_many":
    "1 件のメッセージで読むのは最初の {count} 個までです",
  "session.unreadFile.outsider": "ほかの会社の人が投稿したファイルは開きません",
  "session.unreadFile.unknown_poster":
    "誰が投稿したかを Slack で確認できませんでした",
};

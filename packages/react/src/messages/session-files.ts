/**
 * The files that came with a turn's message and its agent could not read.
 * `session.unreadFile.*` says why, by the reason the server gave.
 */
export const sessionFilesKo = {
  "session.slack.channelUntold": "#이름을 볼 수 없는 채널",
  "session.slack.nameUntold": "@이름을 알 수 없는 사람",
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
  "session.unreadFile.outsider": "다른 조직 사람이 올린 파일은 열지 않습니다",
  "session.unreadFile.unknown_poster":
    "누가 올렸는지 Slack에서 확인하지 못했습니다",
  "session.unsentFiles.title": "Slack에 올리지 못한 파일",
  "session.unsentFile.secret":
    "이름이나 내용에 세션에 넣은 비밀 값이 들어 있습니다",
  "session.unsentFile.unchecked":
    "안을 열어 볼 수 없어 비밀 값이 있는지 확인하지 못했습니다",
  "session.unsentFile.too_large": "세션에 보관할 수 있는 크기보다 큽니다",
  "session.unsentFile.missing": "작업이 끝났을 때 파일이 없었습니다",
  "session.unsentFile.shared":
    "다른 조직과 함께 쓰는 채널이거나, 그런지 Slack에서 확인하지 못했습니다",
  "session.unsentFile.no_answer":
    "답이 Slack에 올라가지 않았거나, 스레드가 더는 글을 받지 않습니다",
  "session.unsentFile.withheld":
    "이 세션이 읽은 내용을 볼 수 없는 사람이 채널에 있거나, 그런지 확인하지 못했습니다",
  "session.unsentFile.no_permission":
    "에이전트의 Slack 앱에 파일을 올릴 권한이 없습니다",
  "session.unsentFile.refused": "이번에는 올리지 못했습니다",
  "session.unsentFile.unsure": "Slack에 올라갔는지 확인하지 못했습니다",
  "session.unsentFile.stopped": "긴급 정지되어 올리지 않았습니다",
} as const;

export const sessionFilesEn: Record<keyof typeof sessionFilesKo, string> = {
  "session.slack.channelUntold": "#a channel you can’t see the name of",
  "session.slack.nameUntold": "@someone whose name is unknown",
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
  "session.unsentFiles.title": "Files that could not be posted to Slack",
  "session.unsentFile.secret":
    "its name or contents include a secret value given to the session",
  "session.unsentFile.unchecked":
    "could not be opened to check for secret values",
  "session.unsentFile.too_large": "too large to keep in the session",
  "session.unsentFile.missing": "not there when the work ended",
  "session.unsentFile.shared":
    "the channel is shared with another organization, or Slack could not confirm that it is not",
  "session.unsentFile.no_answer":
    "the answer is not in Slack, or its thread takes no more posts",
  "session.unsentFile.withheld":
    "someone in the channel cannot see what this session read, or that could not be confirmed",
  "session.unsentFile.no_permission":
    "the agent's Slack app has no permission to post files",
  "session.unsentFile.refused": "could not be posted this time",
  "session.unsentFile.unsure": "could not be confirmed to be in Slack",
  "session.unsentFile.stopped": "not posted because of an emergency stop",
};

export const sessionFilesJa: Record<keyof typeof sessionFilesKo, string> = {
  "session.slack.channelUntold": "#名前を表示できないチャンネル",
  "session.slack.nameUntold": "@名前がわからない人",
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
  "session.unreadFile.outsider": "他の組織の人が投稿したファイルは開きません",
  "session.unreadFile.unknown_poster":
    "誰が投稿したかを Slack で確認できませんでした",
  "session.unsentFiles.title": "Slack に投稿できなかったファイル",
  "session.unsentFile.secret":
    "名前か内容に、セッションに渡したシークレットの値が含まれています",
  "session.unsentFile.unchecked":
    "中を開けず、シークレットの値がないか確認できませんでした",
  "session.unsentFile.too_large": "セッションに保管できるサイズを超えています",
  "session.unsentFile.missing":
    "作業が終わったときにファイルがありませんでした",
  "session.unsentFile.shared":
    "他の組織と共有しているチャンネルか、共有しているかを Slack で確認できませんでした",
  "session.unsentFile.no_answer":
    "回答が Slack に投稿されていないか、スレッドがもう投稿を受け付けません",
  "session.unsentFile.withheld":
    "このセッションが読んだ内容を閲覧できない人がチャンネルにいるか、いるかどうかを確認できませんでした",
  "session.unsentFile.no_permission":
    "エージェントの Slack アプリにファイルを投稿する権限がありません",
  "session.unsentFile.refused": "今回は投稿できませんでした",
  "session.unsentFile.unsure": "Slack に投稿されたか確認できませんでした",
  "session.unsentFile.stopped": "緊急停止されたため投稿しませんでした",
};

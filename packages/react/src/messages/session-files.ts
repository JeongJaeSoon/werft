/**
 * Attaching files to a message, the cards they are shown as, and the files a
 * turn's agent could not read or post: `session.unreadFile.*` and
 * `session.unsentFile.*` say why, by the reason the server gave.
 */
export const sessionFilesKo = {
  "attach.add": "파일 붙이기",
  "attach.list": "붙인 파일",
  "attach.made": "만든 파일",
  "attach.drop": "여기에 파일을 놓으세요",
  "attach.pasted": "붙여 넣은 그림.png",
  "attach.uploading": "업로드 중 {percent}%",
  "attach.remove": "{name} 빼기",
  "attach.retry": "다시 시도",
  "attach.retryNamed": "{name} 다시 시도",
  "attach.download": "{name} 다운로드",
  "attach.failed.too_large": "{max}MB보다 큽니다",
  "attach.failed.failed": "업로드하지 못했습니다",
  "attach.failed.unavailable": "이 Werft에서는 파일을 받지 않습니다",
  "attach.tooMany": "한 메시지에 파일을 {count}개까지 붙일 수 있습니다.",
  "attach.wait.uploading": "업로드가 끝나면 보낼 수 있습니다.",
  "attach.wait.failed": "붙이지 못한 파일을 빼거나 다시 시도한 뒤 보내세요.",
  "attach.wait.question": "질문에 답한 뒤에 파일을 붙일 수 있습니다.",
  "attach.lost":
    "붙인 파일을 서버에서 찾지 못했습니다. 다시 시도한 뒤 보내세요.",
  "attach.ready": "{name} 파일을 붙였습니다.",
  "attach.notReady": "{name} 파일을 붙이지 못했습니다. {reason}",
  "attach.preparing": "준비하는 중",
  "attach.keptTooLarge": "세션에 보관할 수 있는 크기보다 큽니다",
  "attach.missing": "작업이 끝났을 때 파일이 없었습니다",
  "session.slack.channelUntold": "#이름을 볼 수 없는 채널",
  "session.slack.nameUntold": "@이름을 알 수 없는 사람",
  "session.withheldFiles":
    "관련된 요청의 글이 Slack에서 삭제되어 이 메시지나 답의 파일을 표시하지 않습니다.",
  "session.withheldFiles.sourceEmptied":
    "원래 세션이 비워져 이 메시지나 답의 파일을 열 수 없습니다.",
  "session.toolWordsWithheld.sourceEmptied":
    "원래 세션이 비워져 도구가 다룬 파일 이름과 내용을 표시하지 않습니다.",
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
    "이름이나 내용에 비밀 값으로 보이는 것이 있습니다. 자리표시라면 에이전트에게 <your-token>처럼 적어 달라고 하세요",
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
  "session.file.held.secret":
    "가림 규칙에 걸린 내용이 있어 내려받을 수 없습니다: {rules}",
  "session.file.held.too_large":
    "64MB보다 커서 가림 규칙에 걸리는 내용이 있는지 확인하지 못했습니다. 파일을 나누거나 CSV 같은 글 형식으로 다시 만들어 달라고 요청하세요.",
  "session.file.held.unchecked":
    "가림 규칙에 걸리는 내용이 있는지 확인할 수 없는 형식입니다. 파일을 나누거나 CSV 같은 글 형식으로 다시 만들어 달라고 요청하세요.",
  "session.file.heldName.secret":
    "이름이 가림 규칙에 걸려 내려받을 수 없습니다",
  "session.file.heldName.unchecked":
    "이름이 가림 규칙에 걸리는지 확인하지 못해 내려받을 수 없습니다",
  "session.file.failed": "파일을 내려받지 못했습니다. 잠시 뒤 다시 시도하세요.",
} as const;

export const sessionFilesEn: Record<keyof typeof sessionFilesKo, string> = {
  "attach.add": "Attach files",
  "attach.list": "Attached files",
  "attach.made": "Files it made",
  "attach.drop": "Drop files here",
  "attach.pasted": "Pasted image.png",
  "attach.uploading": "Uploading {percent}%",
  "attach.remove": "Remove {name}",
  "attach.retry": "Try again",
  "attach.retryNamed": "Try {name} again",
  "attach.download": "Download {name}",
  "attach.failed.too_large": "Larger than {max} MB",
  "attach.failed.failed": "Could not be uploaded",
  "attach.failed.unavailable": "This Werft takes no files",
  "attach.tooMany": "A message takes up to {count} files.",
  "attach.wait.uploading": "You can send once the upload is done.",
  "attach.wait.failed":
    "Remove the files that could not be attached, or try them again, then send.",
  "attach.wait.question": "You can attach files after you answer the question.",
  "attach.lost":
    "The server no longer has the attached files. Try them again, then send.",
  "attach.ready": "Attached {name}.",
  "attach.notReady": "Could not attach {name}. {reason}",
  "attach.preparing": "Getting ready",
  "attach.keptTooLarge": "too large to keep in the session",
  "attach.missing": "not there when the work ended",
  "session.slack.channelUntold": "#a channel you can’t see the name of",
  "session.slack.nameUntold": "@someone whose name is unknown",
  "session.withheldFiles":
    "A related request was deleted in Slack, so files of this message or its answer are not shown.",
  "session.withheldFiles.sourceEmptied":
    "The original session was emptied, so files of this message or its answer cannot be opened.",
  "session.toolWordsWithheld.sourceEmptied":
    "The original session was emptied, so the names and contents of the files the tool handled are not shown.",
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
    "its name or contents include what looks like a secret. If it is only a placeholder, ask the agent to write it as <your-token>",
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
  "session.file.held.secret":
    "Can't be downloaded: a masking rule found something in it ({rules})",
  "session.file.held.too_large":
    "Larger than 64 MB, so the masking rules could not check it. Ask for it in smaller files, or as text such as CSV.",
  "session.file.held.unchecked":
    "The masking rules can't check this kind of file. Ask for it in smaller files, or as text such as CSV.",
  "session.file.heldName.secret":
    "Can't be downloaded: a masking rule found something in its name",
  "session.file.heldName.unchecked":
    "Can't be downloaded: the masking rules could not check its name",
  "session.file.failed": "The file could not be downloaded. Try again shortly.",
};

export const sessionFilesJa: Record<keyof typeof sessionFilesKo, string> = {
  "attach.add": "ファイルを添付",
  "attach.list": "添付したファイル",
  "attach.made": "作成したファイル",
  "attach.drop": "ここにファイルをドロップ",
  "attach.pasted": "貼り付けた画像.png",
  "attach.uploading": "アップロード中 {percent}%",
  "attach.remove": "{name} を外す",
  "attach.retry": "再試行",
  "attach.retryNamed": "{name} を再試行",
  "attach.download": "{name} をダウンロード",
  "attach.failed.too_large": "{max}MB を超えています",
  "attach.failed.failed": "アップロードできませんでした",
  "attach.failed.unavailable": "この Werft ではファイルを受け取れません",
  "attach.tooMany":
    "1 件のメッセージに添付できるファイルは {count} 個までです。",
  "attach.wait.uploading": "アップロードが終わると送信できます。",
  "attach.wait.failed":
    "添付できなかったファイルを外すか再試行してから送信してください。",
  "attach.wait.question": "質問に答えたあとでファイルを添付できます。",
  "attach.lost":
    "添付したファイルがサーバーに見つかりませんでした。再試行してから送信してください。",
  "attach.ready": "{name} を添付しました。",
  "attach.notReady": "{name} を添付できませんでした。{reason}",
  "attach.preparing": "準備中",
  "attach.keptTooLarge": "セッションに保管できるサイズを超えています",
  "attach.missing": "作業が終わったときにファイルがありませんでした",
  "session.slack.channelUntold": "#名前を表示できないチャンネル",
  "session.slack.nameUntold": "@名前がわからない人",
  "session.withheldFiles":
    "関連する依頼のメッセージが Slack で削除されたため、このメッセージや回答のファイルは表示しません。",
  "session.withheldFiles.sourceEmptied":
    "元のセッションが空になったため、このメッセージや回答のファイルは開けません。",
  "session.toolWordsWithheld.sourceEmptied":
    "元のセッションが空になったため、ツールが扱ったファイルの名前と内容は表示しません。",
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
    "名前か内容に、シークレットと思われる値が含まれています。見本の値なら、エージェントに <your-token> のように書くよう依頼してください",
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
  "session.file.held.secret":
    "マスキングルールに該当する内容があるため、ダウンロードできません: {rules}",
  "session.file.held.too_large":
    "64MB を超えているため、マスキングルールに該当する内容がないか確認できませんでした。ファイルを分けるか、CSV などのテキスト形式で作り直すよう依頼してください。",
  "session.file.held.unchecked":
    "マスキングルールに該当する内容がないか確認できない形式です。ファイルを分けるか、CSV などのテキスト形式で作り直すよう依頼してください。",
  "session.file.heldName.secret":
    "名前がマスキングルールに該当するため、ダウンロードできません",
  "session.file.heldName.unchecked":
    "名前がマスキングルールに該当しないか確認できなかったため、ダウンロードできません",
  "session.file.failed":
    "ファイルをダウンロードできませんでした。しばらくしてからもう一度お試しください。",
};

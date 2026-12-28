import {
  agentMemoryUnplacedEn,
  agentMemoryUnplacedJa,
  agentMemoryUnplacedKo,
} from "./agent-memory-unplaced.ts";

export const agentMemoryKo = {
  ...agentMemoryUnplacedKo,
  "agent.tabs.memory": "기억",
  "agent.memory.forbidden":
    "기억은 워크스페이스 어드민과 이 에이전트의 관리자만 봅니다.",
  "agent.memory.title": "적지 않은 것",
  "agent.memory.hint":
    "기억하라고 했는데 적히지 않았으면 여기에 까닭이 있습니다. 따로 둔 글은 읽어 보고 삭제할 수 있습니다.",
  "agent.memory.loading": "적지 않은 것을 불러오는 중",
  "agent.memory.empty": "적지 않은 것이 없습니다",
  "agent.memory.emptyHint":
    "에이전트가 쓴 기억을 받지 않으면 여기에 까닭과 함께 보입니다.",
  "agent.memory.column.text": "내용",
  "agent.memory.column.time": "언제",
  "agent.memory.column.reason": "까닭",
  "agent.memory.column.actions": "할 수 있는 일",
  "agent.memory.firstAt": "처음",
  "agent.memory.wholeTurn": "(전체)",
  "agent.memory.reason.path": "기억 파일이 될 수 없는 경로",
  "agent.memory.reason.size": "까닭을 기록하기 전의 거절(옛 판)",
  "agent.memory.reason.size.handed_in": "넘긴 본문이 비어 있거나 32KiB를 넘음",
  "agent.memory.reason.size.merged":
    "다른 세션의 변경과 합친 본문이 32KiB를 넘음",
  "agent.memory.reason.size.held_apart":
    "다른 세션의 변경과 맞출 수 없어 따로 둠",
  "agent.memory.reason.file_count": "폴더의 파일 수 한도를 넘음",
  "agent.memory.reason.folder_size": "폴더 크기 한도를 넘음",
  "agent.memory.reason.secret": "비밀값이 들어 있음",
  "agent.memory.reason.variable_value": "변수 값이 들어 있음",
  "agent.memory.reason.sources_overflow": "턴이 읽은 출처가 너무 많음",
  "agent.memory.reason.source_deleted":
    "턴이 읽은 메시지나 기억 파일이 삭제됐거나 폴더에서 빠짐",
  "agent.memory.reason.check_failed": "저장할 때 검사에 실패함",
  "agent.memory.reason.no_turn": "해당 턴이 없음",
  "agent.memory.reason.other_agent": "다른 에이전트의 세션",
  "agent.memory.reason.memory_off": "기억이 꺼져 있음",
  "agent.memory.reason.memory_not_mounted": "폴더를 받지 않은 실행",
  "agent.memory.reason.turn_not_read_write": "쓰기가 허용되지 않은 턴",
  "agent.memory.reason.unknown": "알 수 없는 사유",
  "agent.memory.index.over":
    "MEMORY.md가 {lines}줄, {length}자입니다. 세션은 앞에서부터 200줄 또는 24,000자 중 먼저 닿는 곳까지만 읽습니다. 에이전트에게는 턴을 시작할 때 줄이라고 알립니다.",
  "agent.memory.index.overBytes":
    "MEMORY.md가 {lines}줄, {bytes}바이트입니다. 세션은 앞에서부터 200줄 또는 24,576바이트 중 먼저 닿는 곳까지만 읽습니다. 에이전트에게는 턴을 시작할 때 줄이라고 알립니다.",
  "agent.memory.held.cause.held_apart": "다른 세션의 변경과 맞출 수 없음",
  "agent.memory.held.cause.instructions":
    "지시문이나 숨은 문자로 보이는 글이 있음",
  "agent.memory.held.turn": "이 글을 쓴 세션의 턴 {turn}",
  "agent.memory.held.session": "이 글을 쓴 세션",
  "agent.memory.held.view": "내용 보기",
  "agent.memory.held.viewOf": "{path} 내용 보기",
  "agent.memory.held.bodyHint":
    "버전 {revision}의 본문입니다. 읽기만 할 수 있고, 여기서 폴더에 넣을 수는 없습니다. 화면에 그려지지 않는 문자는 이름으로 바꿔 보여 줍니다.",
  "agent.memory.held.bodyLoading": "본문을 불러오는 중",
  "agent.memory.held.close": "닫기",
  "agent.memory.held.erase": "삭제",
  "agent.memory.held.eraseOf": "{path} 버전 {revision}의 내용 삭제",
  "agent.memory.held.eraseTitle": "{path}의 이 버전 내용을 삭제하시겠습니까?",
  "agent.memory.held.eraseConsequence":
    "버전 {revision}의 본문과 합치지 못한 줄을 데이터베이스에서 덮어써 지웁니다. 되돌릴 수 없습니다. 버전의 자리와 누가 언제 지웠는지는 남습니다. 이 버전을 읽은 세션의 기록에는 남아 있으니, 그 세션을 삭제하거나 보존 기한이 지나야 지워집니다.",
  "agent.memory.held.erasedBy": "{name} 님이 내용을 지웠습니다",
  "agent.memory.held.erasedAtRestore": "백업을 복원할 때 다시 지웠습니다",
  "agent.memory.held.eraseNotRecorded":
    "지우지 못했습니다. 내용은 그대로 있습니다. 백업을 복원해도 되살아나지 않게 하는 기록을 저장소에 남기지 못했습니다. 앞서 지웠는지 확인하지 못했다고 나온 적이 있으면 서버가 다시 시작할 때 지워질 수 있습니다. 잠시 뒤 다시 누르세요. 계속 실패하면 서버 운영자에게 객체 저장소를 확인해 달라고 하세요.",
  "agent.memory.held.eraseUnconfirmed":
    "지웠는지 확인하지 못했습니다. 지금은 내용이 남아 있고, 서버가 다시 시작할 때 지워질 수 있습니다. 바로 지우려면 잠시 뒤 다시 누르세요. 계속 실패하면 서버 운영자에게 객체 저장소를 확인해 달라고 하세요.",
  "agent.memory.reason.folderUnread": "폴더 전체를 읽지 못함",
  "agent.memory.unavailable.title": "아직 이 기록을 볼 수 없습니다",
  "agent.memory.unavailable.body":
    "서버를 올리는 중이라 이 목록을 아직 보여 줄 수 없습니다. 올리기가 끝나면 볼 수 있습니다.",
} as const;

export const agentMemoryEn: Record<keyof typeof agentMemoryKo, string> = {
  ...agentMemoryUnplacedEn,
  "agent.tabs.memory": "Memory",
  "agent.memory.forbidden":
    "Only workspace admins and this agent's admins see its memory.",
  "agent.memory.title": "Not written down",
  "agent.memory.hint":
    "If something you asked it to remember is missing, the reason is here. You can read held text and delete it.",
  "agent.memory.loading": "Loading what was not written down",
  "agent.memory.empty": "Nothing was left out",
  "agent.memory.emptyHint":
    "When something the agent wrote is not taken into its memory, it shows here with the reason.",
  "agent.memory.column.text": "Text",
  "agent.memory.column.time": "When",
  "agent.memory.column.reason": "Reason",
  "agent.memory.column.actions": "Actions",
  "agent.memory.firstAt": "First",
  "agent.memory.wholeTurn": "(whole turn)",
  "agent.memory.reason.path": "Not a memory file path",
  "agent.memory.reason.size":
    "Refused before reasons were recorded (older version)",
  "agent.memory.reason.size.handed_in":
    "The handed-in text was empty or over 32 KiB",
  "agent.memory.reason.size.merged":
    "Over 32 KiB once merged with another session's changes",
  "agent.memory.reason.size.held_apart":
    "Could not be lined up with another session's changes, so held apart",
  "agent.memory.reason.file_count": "Over the folder's file limit",
  "agent.memory.reason.folder_size": "Over the folder's size limit",
  "agent.memory.reason.secret": "Contains a secret",
  "agent.memory.reason.variable_value": "Contains a variable value",
  "agent.memory.reason.sources_overflow": "The turn read too many sources",
  "agent.memory.reason.source_deleted":
    "A message or memory file the turn read was deleted, or the file left the folder",
  "agent.memory.reason.check_failed": "A check failed while saving",
  "agent.memory.reason.no_turn": "No such turn",
  "agent.memory.reason.other_agent": "Another agent's session",
  "agent.memory.reason.memory_off": "Memory is off",
  "agent.memory.reason.memory_not_mounted": "The run was not given the folder",
  "agent.memory.reason.turn_not_read_write": "The turn could not write",
  "agent.memory.reason.unknown": "Unknown reason",
  "agent.memory.index.over":
    "MEMORY.md is {lines} lines and {length} characters. A session loads it only up to 200 lines or 24,000 characters, whichever comes first. The agent is told to shorten it when its turns start.",
  "agent.memory.index.overBytes":
    "MEMORY.md is {lines} lines and {bytes} bytes. A session loads it only up to 200 lines or 24,576 bytes, whichever comes first. The agent is told to shorten it when its turns start.",
  "agent.memory.held.cause.held_apart":
    "Could not be lined up with another session's changes",
  "agent.memory.held.cause.instructions":
    "Has text that reads as instructions or hidden characters",
  "agent.memory.held.turn": "Turn {turn} of the session that wrote this",
  "agent.memory.held.session": "The session that wrote this",
  "agent.memory.held.view": "View text",
  "agent.memory.held.viewOf": "View the text of {path}",
  "agent.memory.held.bodyHint":
    "The body of revision {revision}. It can only be read; nothing here puts it into the folder. Characters that are not drawn are shown by name.",
  "agent.memory.held.bodyLoading": "Loading the body",
  "agent.memory.held.close": "Close",
  "agent.memory.held.erase": "Delete",
  "agent.memory.held.eraseOf": "Delete the text of {path}, revision {revision}",
  "agent.memory.held.eraseTitle": "Delete the text of this revision of {path}?",
  "agent.memory.held.eraseConsequence":
    "Revision {revision}'s body and the lines it could not merge are overwritten in the database. This can't be undone. The revision keeps its place, with who erased it and when. Sessions that read this revision still hold it in their records until those sessions are deleted or their retention period ends.",
  "agent.memory.held.erasedBy": "Text erased by {name}",
  "agent.memory.held.erasedAtRestore":
    "Text erased again when a backup was restored",
  "agent.memory.held.eraseNotRecorded":
    "The text was not erased and is unchanged. Werft could not write the record that keeps it erased after a backup is restored. If an earlier try could not be confirmed, the text may be erased when the server next starts. Try again in a moment. If it keeps failing, ask your server administrator to check the object store.",
  "agent.memory.held.eraseUnconfirmed":
    "Werft could not confirm that the text was erased. It is still there now, and may be erased when the server next starts. To erase it now, try again in a moment. If it keeps failing, ask your server administrator to check the object store.",
  "agent.memory.reason.folderUnread": "The whole folder could not be read",
  "agent.memory.unavailable.title": "This list is not available yet",
  "agent.memory.unavailable.body":
    "The server is being upgraded and does not list this yet. It appears once the upgrade is done.",
};

export const agentMemoryJa: Record<keyof typeof agentMemoryKo, string> = {
  ...agentMemoryUnplacedJa,
  "agent.tabs.memory": "メモリ",
  "agent.memory.forbidden":
    "メモリは、ワークスペースの管理者とこのエージェントの管理者だけが閲覧できます。",
  "agent.memory.title": "書き留めなかった内容",
  "agent.memory.hint":
    "覚えるよう頼んだのに残っていない場合、理由はここにあります。別に保管した文章は読んで削除できます。",
  "agent.memory.loading": "書き留めなかった内容を読み込み中",
  "agent.memory.empty": "書き留めなかった内容はありません",
  "agent.memory.emptyHint":
    "エージェントが書いた内容をメモリに取り込まなかったとき、理由とともにここに表示されます。",
  "agent.memory.column.text": "内容",
  "agent.memory.column.time": "日時",
  "agent.memory.column.reason": "理由",
  "agent.memory.column.actions": "操作",
  "agent.memory.firstAt": "初回",
  "agent.memory.wholeTurn": "(ターン全体)",
  "agent.memory.reason.path": "メモリファイルにできないパス",
  "agent.memory.reason.size": "理由を記録する前の拒否（旧版）",
  "agent.memory.reason.size.handed_in": "渡された本文が空、または32KiBを超えた",
  "agent.memory.reason.size.merged":
    "別のセッションの変更と合わせた本文が 32KiB を超過",
  "agent.memory.reason.size.held_apart":
    "別のセッションの変更と合わせられず、別に保管",
  "agent.memory.reason.file_count": "フォルダのファイル数の上限を超過",
  "agent.memory.reason.folder_size": "フォルダサイズの上限を超過",
  "agent.memory.reason.secret": "秘密の値を含む",
  "agent.memory.reason.variable_value": "変数の値を含む",
  "agent.memory.reason.sources_overflow": "ターンが読んだ出典が多すぎる",
  "agent.memory.reason.source_deleted":
    "ターンが読んだメッセージかメモリファイルが削除された、またはフォルダから外れた",
  "agent.memory.reason.check_failed": "保存時の検査に失敗",
  "agent.memory.reason.no_turn": "該当するターンがない",
  "agent.memory.reason.other_agent": "別のエージェントのセッション",
  "agent.memory.reason.memory_off": "メモリがオフ",
  "agent.memory.reason.memory_not_mounted": "フォルダを受け取っていない実行",
  "agent.memory.reason.turn_not_read_write": "書き込みが許可されていないターン",
  "agent.memory.reason.unknown": "不明な理由",
  "agent.memory.index.over":
    "MEMORY.md は {lines} 行、{length} 文字です。セッションが読み込むのは先頭から 200 行または 24,000 文字のうち先に達するところまでです。エージェントにはターンの始めに短くするよう伝えます。",
  "agent.memory.index.overBytes":
    "MEMORY.md は {lines} 行、{bytes} バイトです。セッションが読み込むのは先頭から 200 行または 24,576 バイトのうち先に達するところまでです。エージェントにはターンの始めに短くするよう伝えます。",
  "agent.memory.held.cause.held_apart": "別のセッションの変更と合わせられない",
  "agent.memory.held.cause.instructions":
    "指示や隠し文字に見えるテキストを含む",
  "agent.memory.held.turn": "この文章を書いたセッションのターン {turn}",
  "agent.memory.held.session": "この文章を書いたセッション",
  "agent.memory.held.view": "内容を見る",
  "agent.memory.held.viewOf": "{path} の内容を見る",
  "agent.memory.held.bodyHint":
    "版 {revision} の本文です。ここでは読むだけで、フォルダに入れることはできません。表示されない文字は名前に置き換えて表示します。",
  "agent.memory.held.bodyLoading": "本文を読み込み中",
  "agent.memory.held.close": "閉じる",
  "agent.memory.held.erase": "削除",
  "agent.memory.held.eraseOf": "{path} の版 {revision} の内容を削除",
  "agent.memory.held.eraseTitle": "{path} のこの版の内容を削除しますか?",
  "agent.memory.held.eraseConsequence":
    "版 {revision} の本文と合わせられなかった行を、データベース上で上書きして消去します。元に戻せません。版の位置と、誰がいつ消去したかは残ります。この版を読んだセッションの記録には残るため、そのセッションを削除するか保存期間が過ぎるまで消えません。",
  "agent.memory.held.erasedBy": "{name} さんが内容を消去しました",
  "agent.memory.held.erasedAtRestore": "バックアップの復元時に再度消去しました",
  "agent.memory.held.eraseNotRecorded":
    "消去できませんでした。内容はそのまま残っています。バックアップを復元しても元に戻らないようにする記録を、ストレージに保存できませんでした。以前に消去を確認できなかったと表示された場合は、サーバーが次に起動するときに消去されることがあります。しばらくしてからもう一度押してください。失敗が続く場合は、サーバー管理者にオブジェクトストレージの確認を依頼してください。",
  "agent.memory.held.eraseUnconfirmed":
    "消去できたか確認できませんでした。内容は今は残っていますが、サーバーが次に起動するときに消去されることがあります。すぐに消去するには、しばらくしてからもう一度押してください。失敗が続く場合は、サーバー管理者にオブジェクトストレージの確認を依頼してください。",
  "agent.memory.reason.folderUnread": "フォルダ全体を読み取れなかった",
  "agent.memory.unavailable.title": "この記録はまだ表示できません",
  "agent.memory.unavailable.body":
    "サーバーを更新中のため、この一覧はまだ表示できません。更新が終わると表示されます。",
};

/**
 * Hiding a conversation and bringing it back, deleting it, and what its agent
 * remembers of it.
 */
export const hiddenConversationsKo = {
  "hiddenConversations.copyLink": "링크 복사",
  "hiddenConversations.linkCopied": "링크를 복사했습니다.",
  "hiddenConversations.copyLinkFailed":
    "링크를 복사하지 못했습니다. 다시 눌러 보세요.",
  "hiddenConversations.hide": "대화 숨기기",
  "hiddenConversations.menu": "대화 메뉴",
  "hiddenConversations.menuOf": "대화 메뉴: {name}",
  "hiddenConversations.menuNone": "이 세션을 숨기거나 삭제할 권한이 없습니다.",
  "hiddenConversations.menuHidden": "이미 숨긴 대화입니다.",
  "hiddenConversations.menuBooked":
    "이미 삭제 예정인 대화입니다. {at}까지 취소할 수 있습니다.",
  "hiddenConversations.restore": "다시 보이기",
  "hiddenConversations.desc":
    "숨긴 대화는 기한 없이 서버에 남고, 언제든 다시 보이게 할 수 있습니다. 삭제 예정인 대화와 세션은 적힌 시각이 지나면 삭제됩니다.",
  "hiddenConversations.descOwn":
    "내가 숨긴 내 대화와 삭제 예정인 내 세션입니다. 숨긴 대화는 언제든 다시 보이게 할 수 있습니다. 삭제 예정인 것은 적힌 시각이 지나면 삭제됩니다.",
  "hiddenConversations.search": "사람, 에이전트, ID로 찾기",
  "hiddenConversations.column.name": "이름",
  "hiddenConversations.column.agent": "에이전트",
  "hiddenConversations.column.status": "상태",
  "hiddenConversations.column.actions": "조작",
  "hiddenConversations.hiddenTag": "숨김 · {at}",
  "hiddenConversations.column.requester": "요청자",
  "hiddenConversations.column.byAt": "숨긴 사람·시각",
  "hiddenConversations.hiddenAt": "숨긴 시각",
  "hiddenConversations.none": "숨긴 대화가 없습니다.",
  "hiddenConversations.noMatch": "맞는 대화가 없습니다.",
  "hiddenConversations.sessions": "세션 {count}개",
  "hiddenConversations.sessions.one": "세션 1개",
  "hiddenConversations.copies": "이어 간 세션 {count}개",
  "hiddenConversations.copies.one": "이어 간 세션 1개",
  "hiddenConversations.unseen": "볼 수 없는 대화",
  "hiddenConversations.byBackup": "백업 복원",

  "hiddenConversations.place.thread": "{name}의 스레드",
  "hiddenConversations.place.channel": "채널의 스레드",
  "hiddenConversations.place.private_channel": "비공개 채널의 스레드",
  "hiddenConversations.place.dm": "에이전트와의 DM",
  "hiddenConversations.place.web": "웹에서 시작한 세션",
  "hiddenConversations.place.routine": "루틴이 연 세션",

  "hiddenConversations.byLink": "링크로 삭제",
  "hiddenConversations.find": "대화 링크, Slack 메시지 링크, 세션 ID",
  "hiddenConversations.findHint":
    "멤버가 자기 대화를 삭제해 달라고 보낸 링크를 넣으세요. 볼 수 없는 대화는 내용이 보이지 않습니다.",
  "hiddenConversations.findAction": "찾기",
  "hiddenConversations.findEmpty": "링크나 세션 ID를 넣으세요.",
  "hiddenConversations.findNone":
    "맞는 대화를 찾지 못했습니다. 받은 링크 전체를 넣었는지 확인하세요. 그래도 찾지 못하면 대화한 사람에게 그 대화에서 [링크 복사]를 눌러 보내 달라고 하세요.",
  "hiddenConversations.given": "받은 링크나 ID",
  "hiddenConversations.unseenHint":
    "내가 볼 수 없는 대화입니다. 내용도, 누구의 대화인지도 보이지 않습니다. 링크나 ID가 맞는지 부탁한 사람에게 확인하세요.",

  "hiddenConversations.done": "대화를 숨겼습니다.",
  "hiddenConversations.doneTold":
    "언제든 숨긴 대화에서 다시 보이게 할 수 있습니다. 함께 대화하던 사람이 있으면 알립니다.",
  "hiddenConversations.takeBack": "되돌리기",
  "hiddenConversations.threadsStay":
    "스레드는 남습니다. 스레드는 따로 숨기거나 삭제하세요.",

  "hiddenConversations.fork": "이어 간 세션",
  "hiddenConversations.opened": "시작한 세션 {count}개",
  "hiddenConversations.opened.one": "시작한 세션 1개",

  "hiddenConversations.reason": "이유",
  "hiddenConversations.reasonNeeded": "이유를 고르세요.",
  "hiddenConversations.written": "사유",
  "hiddenConversations.writtenHint":
    "이 대화를 하던 사람이 떠나서 사유를 적어야 합니다. 사유는 감사 기록에 남으니 대화의 내용은 옮겨 적지 마세요.",
  "hiddenConversations.writtenNeeded": "사유를 적으세요.",

  "hiddenConversations.stays": "남는 항목",
  "hiddenConversations.slack": "Slack에 올라간 글",
  "hiddenConversations.slackHint":
    "멤버가 쓴 글과 에이전트의 답이 그대로 남습니다. Slack에서 따로 삭제하세요.",
  "hiddenConversations.slackUnseenHint":
    "있으면 그대로 남습니다. 부탁한 사람에게 Slack에서 직접 삭제해 달라고 하세요.",
  "hiddenConversations.slackOpen": "Slack에서 열기",
  "hiddenConversations.pulls": "올린 PR과 브랜치 {count}개",
  "hiddenConversations.pulls.one": "올린 PR과 브랜치 1개",
  "hiddenConversations.pullsHint":
    "PR의 제목과 브랜치 이름은 GitHub와 Werft에 남습니다. 남으면 안 되는 내용이 있으면 GitHub에서 고치세요.",
  "hiddenConversations.made": "이 대화에서 만든 루틴: {name}",
  "hiddenConversations.madeUnseen": "이 대화에서 만든 루틴 {count}개",
  "hiddenConversations.madeUnseen.one": "이 대화에서 만든 루틴 1개",
  "hiddenConversations.madeHint":
    "루틴은 그대로 계속됩니다. 지시문에 이 대화의 내용이 옮겨져 있을 수 있으니 확인하세요.",
  "hiddenConversations.madeOpen": "루틴 보기",
  "hiddenConversations.routine": "루틴",
  "hiddenConversations.routineHint":
    "루틴은 그대로이고, 다음 차례에는 새 세션을 엽니다. 멈추려면 루틴을 끄세요.",

  "hiddenConversations.memory": "에이전트의 기억",
  "hiddenConversations.memoryHint":
    "대화를 숨기거나 삭제해도 기억은 그대로 남고, 에이전트가 계속 씁니다. 남으면 안 되는 것이 있으면 기억에서 따로 삭제하세요.",
  "hiddenConversations.memoryOpen": "기억 보기",
  "hiddenConversations.memoryTitle": "이 대화에서 적거나 고친 기억",
  "hiddenConversations.memoryNone": "여기에 보여 드릴 기억이 없습니다.",
  "hiddenConversations.memoryLimits":
    "내가 볼 수 있는 기억만 나옵니다. 어느 대화에서 적었는지 기록이 없는 오래된 기억은 여기에 나오지 않으니 에이전트의 기억 화면에서 확인하세요.",
  "hiddenConversations.memoryShared":
    "한 파일에는 다른 대화에서 적은 내용도 있을 수 있습니다. 파일을 삭제하면 그 내용도 함께 삭제됩니다.",
  "hiddenConversations.memoryDeleteOf": "기억 삭제: {name}",

  "hiddenConversations.restoreOf": "다시 보이기: {name}",
  "hiddenConversations.restoreTitle": "이 대화를 다시 보이게 할까요?",
  "hiddenConversations.restoreBy": "숨긴 사람: {who}",
  "hiddenConversations.restoreSet":
    "함께 숨긴 것이 돌아옵니다({set}). 따로 숨긴 세션은 숨겨진 채로 둡니다.",
  "hiddenConversations.restoreWho":
    "지금 이 대화를 볼 권한이 있는 사람에게만 다시 보이고, 에이전트도 다시 읽습니다.",
  "hiddenConversations.restoreStopped":
    "멈춘 세션은 누가 글을 쓰면 이어집니다. 취소된 승인과 질문은 돌아오지 않습니다.",
  "hiddenConversations.restored": "대화가 다시 보입니다.",
  "hiddenConversations.moved":
    "그 사이 이 대화의 상태가 바뀌었습니다. 목록을 다시 확인하세요.",
  "hiddenConversations.movedHidden": "다른 사람이 이미 숨겼습니다.",
  "hiddenConversations.movedShown": "다른 사람이 이미 다시 보이게 했습니다.",
  "hiddenConversations.movedBooked": "이미 삭제 예정인 대화입니다.",
  "hiddenConversations.movedBookedByOther":
    "다른 사람이 이미 삭제했습니다. 지금은 삭제 예정이고, 취소할 수 있는 시각은 그대로입니다.",
  "hiddenConversations.movedCancelled": "이미 삭제가 취소되었습니다.",
  "hiddenConversations.movedDeleted":
    "취소할 수 있는 시각이 지나 되돌릴 수 없습니다.",

  "hiddenConversations.oneHint":
    "제목은 대화의 말로 만들어져 여기에 보이지 않습니다. 내용은 감사 보기에서 사유를 적고 읽습니다.",
  "hiddenConversations.seenOne":
    "제목은 대화의 말로 만들어져 여기에 보이지 않습니다. 내용은 대화를 다시 보이게 하면 볼 수 있습니다.",
  "hiddenConversations.unseenOne": "내용도, 누구의 대화인지도 보이지 않습니다.",
  "hiddenConversations.last": "마지막 메시지",
  "hiddenConversations.sessionId": "세션 ID",
  "hiddenConversations.audit": "감사 보기에서 열람",
  "hiddenConversations.together": "함께 숨긴 것",

  "hiddenConversations.delete": "대화 삭제",
  "hiddenConversations.deleteHint":
    "대화와 세션의 내용을 서버에서 실제로 삭제합니다. 7일 안에 취소할 수 있습니다.",
  "hiddenConversations.hideInstead": "삭제하지 않고 숨기기",
  "hiddenConversations.deleteReason.personal_data": "개인정보가 들어감",
  "hiddenConversations.deleteReason.secret": "비밀값이 들어감",
  "hiddenConversations.deleteReason.requested": "당사자나 고객이 삭제를 요청함",
  "hiddenConversations.deleteReason.other": "그 밖",
  "hiddenConversations.lost": "삭제되는 항목",
  "hiddenConversations.lostWords": "대화 원문과 요약",
  "hiddenConversations.lostWordsHint":
    "에이전트가 언제 끼어들지 판단한 기록도 함께 삭제합니다.",
  "hiddenConversations.lostSessions": "세션 {count}개의 내용과 파일",
  "hiddenConversations.lostSessions.one": "세션 1개의 내용과 파일",
  "hiddenConversations.lostSessionsUnseen": "여기서 나온 세션의 내용과 파일",
  "hiddenConversations.lostSessionsHint":
    "주고받은 말, 도구 기록, 결과물, 첨부 파일입니다.",
  "hiddenConversations.lostSessionsToo":
    "이어 간 세션은 볼 수 없는 것도 함께 삭제됩니다.",
  "hiddenConversations.wholeThread":
    "이 스레드 전체와 거기서 열린 세션이 모두 삭제됩니다. 나만 보기 세션도 포함합니다.",
  "hiddenConversations.wholeThreadUnseen":
    "Slack 스레드에서 열린 세션이라면 그 스레드 전체와 거기서 열린 세션이 모두 삭제됩니다.",
  "hiddenConversations.copied": "다른 대화에 옮겨 적힌 내용",
  "hiddenConversations.copiedStays": "다른 세션이 이미 읽어 간 글은 남습니다.",
  "hiddenConversations.copiedHint":
    "에이전트가 이 대화의 내용을 다른 대화의 답에 옮겨 적었다면 그 글은 남습니다.",
  "hiddenConversations.lostKeeps":
    "세션이 있었다는 사실, 쓴 비용, 내용 없는 감사 기록도 남습니다.",
  "hiddenConversations.outside": "이미 밖으로 내보낸 사본은 삭제되지 않습니다.",
  "hiddenConversations.outsideDoc": "삭제해도 남는 것",
  "hiddenConversations.unsettled":
    "이 대화에는 결과를 확인하지 못한 일이 있습니다",
  "hiddenConversations.unsettledHint":
    "확인할 수 있게 남겨 둔 작업 공간의 파일도 함께 삭제합니다. 확인해야 하면 삭제하기 전에 하세요.",
  "hiddenConversations.unsettledUnseen":
    "볼 수 없는 대화라 결과를 확인하지 못한 일이 있는지 알려 드릴 수 없습니다.",
  "hiddenConversations.when":
    "누르면 바로 보이지 않게 됩니다. 취소하면 누르기 전으로 돌아갑니다.",
  "hiddenConversations.whoTold":
    "이 대화를 하던 사람들과 프라이머리 오너에게 알립니다.",
  "hiddenConversations.backupDeletes": "백업을 복원해도 다시 삭제됩니다.",
  "hiddenConversations.backupReturns":
    "백업을 복원하면 대화가 돌아올 수 있습니다. 그때는 다시 삭제하세요.",
  "hiddenConversations.deleteBody":
    "{at}까지 취소할 수 있습니다. 그 뒤 하루 안에 대화의 글과 세션, 파일이 지워지고 되돌릴 수 없습니다.",
  "hiddenConversations.lostAndStays": "삭제되는 것과 남는 것",
  "hiddenConversations.deleteAction": "삭제",
  "hiddenConversations.refusedTitle": "대화를 삭제하지 못했습니다",
  "hiddenConversations.cannotDelete": "이 대화는 삭제할 수 없습니다",
  "hiddenConversations.refused.conversation_unseen":
    "볼 수 있는 대화만 숨길 수 있습니다.",
  "hiddenConversations.refused.owner_in_channel":
    "이 비공개 채널에는 오너가 있습니다. 그 오너에게 삭제해 달라고 하세요.",
  "hiddenConversations.refused.owner_in_share":
    "이 세션을 볼 수 있는 오너가 있습니다. 그 오너에게 삭제해 달라고 하세요.",
  "hiddenConversations.refused.channel_unknown":
    "이 비공개 채널에 누가 있는지 Slack에서 확인하지 못했습니다. 채널에 앱을 다시 초대한 뒤 해 보세요.",

  "hiddenConversations.deleteTag": "삭제 예정 · {at}까지 취소할 수 있음",
  "hiddenConversations.booked": "삭제 예정입니다. {at}까지 취소할 수 있습니다.",
  "hiddenConversations.bookedHint":
    "그 뒤 하루 안에 대화의 글과 세션, 파일이 지워지고 되돌릴 수 없습니다. 취소하면 숨긴 채로 남습니다.",
  "hiddenConversations.bookedOwner":
    "취소는 오너가 합니다. 취소하면 숨긴 채로 남습니다.",
  "hiddenConversations.bookedBy": "삭제한 사람",
  "hiddenConversations.bookedWhy": "삭제하는 이유",
  "hiddenConversations.deleted": "{at}에 삭제했습니다",
  "hiddenConversations.undo": "삭제 취소",
  "hiddenConversations.undoOf": "삭제 취소: {id}",
  "hiddenConversations.undone":
    "삭제를 취소했습니다. 대화는 숨긴 채로 있습니다.",
  "hiddenConversations.bookedHintReturns":
    "그 뒤 하루 안에 대화의 글과 세션, 파일이 지워지고 되돌릴 수 없습니다. 취소하면 삭제하기 전으로 돌아갑니다.",
  "hiddenConversations.bookedOwnerReturns":
    "취소는 오너가 합니다. 취소하면 삭제하기 전으로 돌아갑니다.",
  "hiddenConversations.bookedUnused":
    "오래 쓰지 않은 세션입니다. 그 뒤 하루 안에 이 세션의 기록과 파일이 지워지고 되돌릴 수 없습니다. 지금까지 나눈 글은 그대로 남습니다.",
  "hiddenConversations.bookedUnusedUndo":
    "취소하면 쓰지 않은 기간을 처음부터 다시 셉니다.",
  "hiddenConversations.undoneReturns":
    "삭제를 취소했습니다. 삭제 예정이 되기 전으로 돌아갔습니다.",

  "hiddenConversations.gone.title": "숨긴 대화입니다",
  "hiddenConversations.gone.body":
    "다시 보이게 하기 전까지 볼 수 없고, 에이전트도 읽지 않습니다. 데이터는 서버에 남아 있습니다.",
  "hiddenConversations.gone.person":
    "이 대화를 하던 사람이 다시 보이게 할 수 있습니다.",
  "hiddenConversations.gone.owner":
    "다시 보아야 하면 오너에게 이 세션 ID를 알려 주세요.",
  "hiddenConversations.gone.primaryOwner":
    "다시 보아야 하면 프라이머리 오너에게 이 세션 ID를 알려 주세요.",
  "hiddenConversations.gone.open": "숨긴 대화에서 보기",
  "hiddenConversations.gone.slack":
    "Slack에 쓴 글은 남아 있으니 필요하면 Slack에서 직접 삭제하세요.",
  "hiddenConversations.gone.topic":
    "여기 있던 대화를 숨겼습니다. 에이전트도 더는 읽지 않습니다.",
  "hiddenConversations.gone.bookedTitle": "삭제 예정인 대화입니다",
  "hiddenConversations.gone.bookedUnusedTitle": "삭제 예정인 세션입니다",
  "hiddenConversations.gone.deletedTitle": "삭제된 대화입니다",
  "hiddenConversations.gone.deletedBody":
    "이 대화의 내용은 삭제되어 되돌릴 수 없습니다.",
  "hiddenConversations.gone.deletedTopic":
    "여기 있던 대화는 삭제되어 되돌릴 수 없습니다.",
} as const;

export const hiddenConversationsEn: Record<
  keyof typeof hiddenConversationsKo,
  string
> = {
  "hiddenConversations.copyLink": "Copy link",
  "hiddenConversations.linkCopied": "Link copied.",
  "hiddenConversations.copyLinkFailed": "Could not copy the link. Try again.",
  "hiddenConversations.hide": "Hide conversation",
  "hiddenConversations.menu": "Conversation menu",
  "hiddenConversations.menuOf": "Conversation menu: {name}",
  "hiddenConversations.menuNone":
    "You don't have permission to hide or delete this session.",
  "hiddenConversations.menuHidden": "This conversation is already hidden.",
  "hiddenConversations.menuBooked":
    "This conversation is already going to be deleted. That can be cancelled until {at}.",
  "hiddenConversations.restore": "Show again",
  "hiddenConversations.desc":
    "A hidden conversation stays on the server for as long as you like and can be shown again at any time. Conversations and sessions going to be deleted are deleted after the time shown.",
  "hiddenConversations.descOwn":
    "Your own conversations that you hid, and your sessions going to be deleted. A hidden one can be shown again at any time. The others are deleted after the time shown.",
  "hiddenConversations.search": "Find by person, agent or ID",
  "hiddenConversations.column.name": "Name",
  "hiddenConversations.column.agent": "Agent",
  "hiddenConversations.column.status": "Status",
  "hiddenConversations.column.actions": "Actions",
  "hiddenConversations.hiddenTag": "Hidden · {at}",
  "hiddenConversations.column.requester": "Requester",
  "hiddenConversations.column.byAt": "Hidden by, time",
  "hiddenConversations.hiddenAt": "Hidden",
  "hiddenConversations.none": "No hidden conversations.",
  "hiddenConversations.noMatch": "No conversation matches.",
  "hiddenConversations.sessions": "{count} sessions",
  "hiddenConversations.sessions.one": "1 session",
  "hiddenConversations.copies": "{count} continued sessions",
  "hiddenConversations.copies.one": "1 continued session",
  "hiddenConversations.unseen": "Conversation you cannot see",
  "hiddenConversations.byBackup": "Restored from a backup",

  "hiddenConversations.place.thread": "Thread in {name}",
  "hiddenConversations.place.channel": "Thread in a channel",
  "hiddenConversations.place.private_channel": "Thread in a private channel",
  "hiddenConversations.place.dm": "Direct message with the agent",
  "hiddenConversations.place.web": "Session started on the web",
  "hiddenConversations.place.routine": "Session opened by a routine",

  "hiddenConversations.byLink": "Delete by link",
  "hiddenConversations.find":
    "Conversation link, Slack message link or session ID",
  "hiddenConversations.findHint":
    "Enter the link a member sent you to have their conversation deleted. If you cannot see the conversation, its content is not shown.",
  "hiddenConversations.findAction": "Find",
  "hiddenConversations.findEmpty": "Enter a link or a session ID.",
  "hiddenConversations.findNone":
    "No conversation found. Check that you entered the whole link. If it still cannot be found, ask the person to press [Copy link] in that conversation and send it to you.",
  "hiddenConversations.given": "The link or ID you got",
  "hiddenConversations.unseenHint":
    "You cannot see this conversation. Its content and the person it belongs to are not shown. Check the link or ID with the person who asked.",

  "hiddenConversations.done": "Conversation hidden.",
  "hiddenConversations.doneTold":
    "You can show it again from hidden conversations at any time. Anyone else who was in it is notified.",
  "hiddenConversations.takeBack": "Undo",
  "hiddenConversations.threadsStay":
    "Threads stay. Hide or delete them separately.",

  "hiddenConversations.fork": "Continued session",
  "hiddenConversations.opened": "{count} sessions started",
  "hiddenConversations.opened.one": "1 session started",

  "hiddenConversations.reason": "Reason",
  "hiddenConversations.reasonNeeded": "Choose a reason.",
  "hiddenConversations.written": "Reason",
  "hiddenConversations.writtenHint":
    "The person in this conversation has left, so you must write a reason. It stays in the audit log: do not copy anything from the conversation into it.",
  "hiddenConversations.writtenNeeded": "Write a reason.",

  "hiddenConversations.stays": "Kept",
  "hiddenConversations.slack": "Messages in Slack",
  "hiddenConversations.slackHint":
    "What people wrote and the agent's answers stay. Delete them in Slack.",
  "hiddenConversations.slackUnseenHint":
    "If there are any, they stay. Ask the person who made the request to delete them in Slack.",
  "hiddenConversations.slackOpen": "Open in Slack",
  "hiddenConversations.pulls": "{count} pull requests and their branches",
  "hiddenConversations.pulls.one": "1 pull request and its branch",
  "hiddenConversations.pullsHint":
    "The pull request titles and branch names stay on GitHub and in Werft. If they say something that must not stay, change them on GitHub.",
  "hiddenConversations.made": "Routine made in this conversation: {name}",
  "hiddenConversations.madeUnseen":
    "{count} routines made in this conversation",
  "hiddenConversations.madeUnseen.one": "1 routine made in this conversation",
  "hiddenConversations.madeHint":
    "It keeps running. Its instructions may hold something from this conversation, so check them.",
  "hiddenConversations.madeOpen": "Open the routine",
  "hiddenConversations.routine": "Routine",
  "hiddenConversations.routineHint":
    "The routine stays and opens a new session next time. Turn the routine off to stop it.",

  "hiddenConversations.memory": "The agent's memory",
  "hiddenConversations.memoryHint":
    "Hiding or deleting the conversation leaves the memory as it is, and the agent keeps using it. If it holds something that must not stay, delete that from the memory.",
  "hiddenConversations.memoryOpen": "View memory",
  "hiddenConversations.memoryTitle":
    "Memory written or changed in this conversation",
  "hiddenConversations.memoryNone": "There is no memory to show you here.",
  "hiddenConversations.memoryLimits":
    "Only memory you can see is listed. Older memory with no record of the conversation it came from is not listed: check the agent's memory page for it.",
  "hiddenConversations.memoryShared":
    "A file may also hold what other conversations wrote. Deleting the file deletes that too.",
  "hiddenConversations.memoryDeleteOf": "Delete memory: {name}",

  "hiddenConversations.restoreOf": "Show again: {name}",
  "hiddenConversations.restoreTitle": "Show this conversation again?",
  "hiddenConversations.restoreBy": "Hidden by: {who}",
  "hiddenConversations.restoreSet":
    "What was hidden with it comes back ({set}). Sessions hidden separately stay hidden.",
  "hiddenConversations.restoreWho":
    "Only people who have access to it now see it again, and the agent reads it again.",
  "hiddenConversations.restoreStopped":
    "Stopped sessions go on when someone writes. Cancelled approvals and questions do not come back.",
  "hiddenConversations.restored": "The conversation is shown again.",
  "hiddenConversations.moved":
    "This conversation changed in the meantime. Check the list again.",
  "hiddenConversations.movedHidden": "Someone else has already hidden it.",
  "hiddenConversations.movedShown": "Someone else has already shown it again.",
  "hiddenConversations.movedBooked":
    "This conversation is already going to be deleted.",
  "hiddenConversations.movedBookedByOther":
    "Someone else has already deleted it. It is going to be deleted, and the time until which that can be cancelled has not changed.",
  "hiddenConversations.movedCancelled":
    "The deletion has already been cancelled.",
  "hiddenConversations.movedDeleted":
    "The time to cancel is over, so it cannot be undone.",

  "hiddenConversations.oneHint":
    "The title is made from the words, so it is not shown here. Read the content in the audit view, with a reason.",
  "hiddenConversations.seenOne":
    "The title is made from the words, so it is not shown here. Show the conversation again to see its content.",
  "hiddenConversations.unseenOne":
    "What it says and whose it is are not shown.",
  "hiddenConversations.last": "Last message",
  "hiddenConversations.sessionId": "Session ID",
  "hiddenConversations.audit": "Read in audit view",
  "hiddenConversations.together": "Hidden with it",

  "hiddenConversations.delete": "Delete conversation",
  "hiddenConversations.deleteHint":
    "Really deletes the conversation and what its sessions hold from the server. You can cancel within 7 days.",
  "hiddenConversations.hideInstead": "Hide it instead",
  "hiddenConversations.deleteReason.personal_data": "Holds personal data",
  "hiddenConversations.deleteReason.secret": "Holds a secret value",
  "hiddenConversations.deleteReason.requested":
    "The person or a customer asked for it",
  "hiddenConversations.deleteReason.other": "Other",
  "hiddenConversations.lost": "Deleted",
  "hiddenConversations.lostWords": "The words and the summary",
  "hiddenConversations.lostWordsHint":
    "The record of when the agent decided to join in goes too.",
  "hiddenConversations.lostSessions":
    "What {count} sessions hold, with their files",
  "hiddenConversations.lostSessions.one":
    "What 1 session holds, with its files",
  "hiddenConversations.lostSessionsUnseen":
    "What the sessions that came from it hold, with their files",
  "hiddenConversations.lostSessionsHint":
    "The words, tool records, outputs and attachments.",
  "hiddenConversations.lostSessionsToo":
    "Continued sessions are deleted too, including any you cannot see.",
  "hiddenConversations.wholeThread":
    "This whole thread and every session opened from it are deleted, sessions only one person sees included.",
  "hiddenConversations.wholeThreadUnseen":
    "If it is a session opened from a Slack thread, that whole thread and every session opened from it are deleted.",
  "hiddenConversations.copied": "What was copied into other conversations",
  "hiddenConversations.copiedStays":
    "Messages another session has already read stay.",
  "hiddenConversations.copiedHint":
    "If the agent copied anything from here into an answer in another conversation, that text stays.",
  "hiddenConversations.lostKeeps":
    "That the sessions existed, what they cost and an audit log without content stay too.",
  "hiddenConversations.outside":
    "Copies already exported from Werft are not deleted.",
  "hiddenConversations.outsideDoc": "What a deletion leaves",
  "hiddenConversations.unsettled":
    "This conversation has work whose result nobody confirmed",
  "hiddenConversations.unsettledHint":
    "The workspace files kept for checking it are deleted too. If someone has to check them, do it before you delete.",
  "hiddenConversations.unsettledUnseen":
    "You can't see this conversation, so we can't tell you whether it has work whose result nobody confirmed.",
  "hiddenConversations.when":
    "It goes out of sight at once. If it is cancelled, it goes back to how it is now.",
  "hiddenConversations.whoTold":
    "The people in this conversation and the primary owner are notified.",
  "hiddenConversations.backupDeletes":
    "If a backup is restored, it is deleted again.",
  "hiddenConversations.backupReturns":
    "Restoring a backup may bring it back. If it does, delete it again.",
  "hiddenConversations.deleteBody":
    "You can cancel until {at}. Within a day after that, the conversation's messages, sessions and files are deleted, and this cannot be undone.",
  "hiddenConversations.lostAndStays": "What is deleted and what stays",
  "hiddenConversations.deleteAction": "Delete",
  "hiddenConversations.refusedTitle": "The conversation was not deleted",
  "hiddenConversations.cannotDelete": "You cannot delete this conversation",
  "hiddenConversations.refused.conversation_unseen":
    "You can only hide a conversation you can see.",
  "hiddenConversations.refused.owner_in_channel":
    "An owner is in this private channel. Ask that owner to delete it.",
  "hiddenConversations.refused.owner_in_share":
    "An owner can see this session. Ask that owner to delete it.",
  "hiddenConversations.refused.channel_unknown":
    "Slack did not confirm who is in this private channel. Invite the app to the channel again, then try again.",

  "hiddenConversations.deleteTag":
    "Going to be deleted · can be cancelled until {at}",
  "hiddenConversations.booked":
    "It is going to be deleted. That can be cancelled until {at}.",
  "hiddenConversations.bookedHint":
    "Within a day after that, its messages, sessions and files are deleted, and this cannot be undone. If you cancel, it stays hidden.",
  "hiddenConversations.bookedOwner":
    "An owner can cancel. If they do, it stays hidden.",
  "hiddenConversations.bookedBy": "Deleted by",
  "hiddenConversations.bookedWhy": "Reason for deletion",
  "hiddenConversations.deleted": "Deleted on {at}",
  "hiddenConversations.undo": "Cancel deletion",
  "hiddenConversations.undoOf": "Cancel deletion: {id}",
  "hiddenConversations.undone":
    "Deletion cancelled. The conversation stays hidden.",
  "hiddenConversations.bookedHintReturns":
    "Within a day after that, its messages, sessions and files are deleted, and this cannot be undone. If you cancel, it goes back to how it was before.",
  "hiddenConversations.bookedOwnerReturns":
    "An owner can cancel. If they do, it goes back to how it was before.",
  "hiddenConversations.bookedUnused":
    "This session has not been used for long. Within a day after that, its record and files are deleted, and this cannot be undone. The messages exchanged so far stay.",
  "hiddenConversations.bookedUnusedUndo":
    "If you cancel, its unused time is counted from the start again.",
  "hiddenConversations.undoneReturns":
    "Deletion cancelled. It is back to how it was before.",

  "hiddenConversations.gone.title": "This conversation is hidden",
  "hiddenConversations.gone.body":
    "It cannot be seen until it is shown again, and the agent does not read it. Its data stays on the server.",
  "hiddenConversations.gone.person":
    "The person in this conversation can show it again.",
  "hiddenConversations.gone.owner":
    "If you need it back, give an owner this session ID.",
  "hiddenConversations.gone.primaryOwner":
    "If you need it back, give the primary owner this session ID.",
  "hiddenConversations.gone.open": "See it in hidden conversations",
  "hiddenConversations.gone.slack":
    "What you wrote in Slack is still there; delete it in Slack if you need to.",
  "hiddenConversations.gone.topic":
    "The conversation that was here is hidden. The agent no longer reads it either.",
  "hiddenConversations.gone.bookedTitle":
    "This conversation is going to be deleted",
  "hiddenConversations.gone.bookedUnusedTitle":
    "This session is going to be deleted",
  "hiddenConversations.gone.deletedTitle": "This conversation was deleted",
  "hiddenConversations.gone.deletedBody":
    "Its content was deleted, and this cannot be undone.",
  "hiddenConversations.gone.deletedTopic":
    "The conversation that was here was deleted, and this cannot be undone.",
};

export const hiddenConversationsJa: Record<
  keyof typeof hiddenConversationsKo,
  string
> = {
  "hiddenConversations.copyLink": "リンクをコピー",
  "hiddenConversations.linkCopied": "リンクをコピーしました。",
  "hiddenConversations.copyLinkFailed":
    "リンクをコピーできませんでした。もう一度押してください。",
  "hiddenConversations.hide": "会話を非表示にする",
  "hiddenConversations.menu": "会話のメニュー",
  "hiddenConversations.menuOf": "会話のメニュー: {name}",
  "hiddenConversations.menuNone":
    "このセッションを非表示にしたり削除したりする権限がありません。",
  "hiddenConversations.menuHidden": "すでに非表示の会話です。",
  "hiddenConversations.menuBooked":
    "すでに削除予定の会話です。{at} まで取り消せます。",
  "hiddenConversations.restore": "再表示",
  "hiddenConversations.desc":
    "非表示にした会話は期限なくサーバーに残り、いつでも再表示できます。削除予定の会話とセッションは、表示された日時を過ぎると削除されます。",
  "hiddenConversations.descOwn":
    "自分が非表示にした自分の会話と、削除予定の自分のセッションです。非表示の会話はいつでも再表示できます。削除予定のものは、表示された日時を過ぎると削除されます。",
  "hiddenConversations.search": "人、エージェント、ID で探す",
  "hiddenConversations.column.name": "名前",
  "hiddenConversations.column.agent": "エージェント",
  "hiddenConversations.column.status": "状態",
  "hiddenConversations.column.actions": "操作",
  "hiddenConversations.hiddenTag": "非表示 · {at}",
  "hiddenConversations.column.requester": "依頼者",
  "hiddenConversations.column.byAt": "非表示にした人・日時",
  "hiddenConversations.hiddenAt": "非表示にした日時",
  "hiddenConversations.none": "非表示の会話はありません。",
  "hiddenConversations.noMatch": "該当する会話がありません。",
  "hiddenConversations.sessions": "セッション {count}件",
  "hiddenConversations.sessions.one": "セッション 1件",
  "hiddenConversations.copies": "引き継いだセッション {count}件",
  "hiddenConversations.copies.one": "引き継いだセッション 1件",
  "hiddenConversations.unseen": "閲覧できない会話",
  "hiddenConversations.byBackup": "バックアップの復元",

  "hiddenConversations.place.thread": "{name} のスレッド",
  "hiddenConversations.place.channel": "チャンネルのスレッド",
  "hiddenConversations.place.private_channel": "非公開チャンネルのスレッド",
  "hiddenConversations.place.dm": "エージェントとの DM",
  "hiddenConversations.place.web": "ウェブで始めたセッション",
  "hiddenConversations.place.routine": "ルーティンが開いたセッション",

  "hiddenConversations.byLink": "リンクで削除",
  "hiddenConversations.find":
    "会話のリンク、Slack のメッセージリンク、セッション ID",
  "hiddenConversations.findHint":
    "メンバーが自分の会話の削除を頼むために送ったリンクを入力してください。閲覧できない会話の内容は表示されません。",
  "hiddenConversations.findAction": "探す",
  "hiddenConversations.findEmpty":
    "リンクまたはセッション ID を入力してください。",
  "hiddenConversations.findNone":
    "会話が見つかりません。受け取ったリンク全体を入力したか確認してください。それでも見つからない場合は、会話した人に、その会話で［リンクをコピー］を押して送るよう頼んでください。",
  "hiddenConversations.given": "受け取ったリンクまたは ID",
  "hiddenConversations.unseenHint":
    "自分が閲覧できない会話です。内容も、誰の会話かも表示しません。リンクや ID が正しいか、依頼した人に確認してください。",

  "hiddenConversations.done": "会話を非表示にしました。",
  "hiddenConversations.doneTold":
    "非表示の会話からいつでも再表示できます。ほかにこの会話をしていた人がいれば通知します。",
  "hiddenConversations.takeBack": "元に戻す",
  "hiddenConversations.threadsStay":
    "スレッドは残ります。スレッドは別に非表示にするか、削除してください。",

  "hiddenConversations.fork": "引き継いだセッション",
  "hiddenConversations.opened": "開始したセッション {count}件",
  "hiddenConversations.opened.one": "開始したセッション 1件",

  "hiddenConversations.reason": "理由",
  "hiddenConversations.reasonNeeded": "理由を選んでください。",
  "hiddenConversations.written": "理由",
  "hiddenConversations.writtenHint":
    "この会話をしていた人が離れたため、理由の入力が必要です。理由は監査ログに残るので、会話の内容は書き写さないでください。",
  "hiddenConversations.writtenNeeded": "理由を入力してください。",

  "hiddenConversations.stays": "残る項目",
  "hiddenConversations.slack": "Slack に投稿されたメッセージ",
  "hiddenConversations.slackHint":
    "メンバーの書き込みとエージェントの返信はそのまま残ります。Slack で別に削除してください。",
  "hiddenConversations.slackUnseenHint":
    "ある場合はそのまま残ります。依頼した人に、Slack で自分で削除するよう頼んでください。",
  "hiddenConversations.slackOpen": "Slack で開く",
  "hiddenConversations.pulls": "作成した PR とブランチ {count}件",
  "hiddenConversations.pulls.one": "作成した PR とブランチ 1件",
  "hiddenConversations.pullsHint":
    "PR のタイトルとブランチ名は GitHub と Werft に残ります。残してはいけない内容があれば GitHub で直してください。",
  "hiddenConversations.made": "この会話で作ったルーティン: {name}",
  "hiddenConversations.madeUnseen": "この会話で作ったルーティン {count}件",
  "hiddenConversations.madeUnseen.one": "この会話で作ったルーティン 1件",
  "hiddenConversations.madeHint":
    "ルーティンはそのまま続きます。指示文にこの会話の内容が書かれていることがあるので、確認してください。",
  "hiddenConversations.madeOpen": "ルーティンを開く",
  "hiddenConversations.routine": "ルーティン",
  "hiddenConversations.routineHint":
    "ルーティンはそのまま残り、次回は新しいセッションを開きます。止めるにはルーティンをオフにしてください。",

  "hiddenConversations.memory": "エージェントのメモリ",
  "hiddenConversations.memoryHint":
    "会話を非表示にしたり削除したりしても、メモリはそのまま残り、エージェントが使い続けます。残してはいけない内容があれば、メモリから別に削除してください。",
  "hiddenConversations.memoryOpen": "メモリを見る",
  "hiddenConversations.memoryTitle": "この会話で書いた、または直したメモリ",
  "hiddenConversations.memoryNone": "ここに表示できるメモリはありません。",
  "hiddenConversations.memoryLimits":
    "自分が閲覧できるメモリだけを表示します。どの会話で書いたか記録のない古いメモリはここに出ないので、エージェントのメモリ画面で確認してください。",
  "hiddenConversations.memoryShared":
    "1つのファイルには、ほかの会話で書いた内容が入っていることもあります。ファイルを削除すると、その内容も一緒に削除されます。",
  "hiddenConversations.memoryDeleteOf": "メモリを削除: {name}",

  "hiddenConversations.restoreOf": "再表示: {name}",
  "hiddenConversations.restoreTitle": "この会話を再表示しますか？",
  "hiddenConversations.restoreBy": "非表示にした人: {who}",
  "hiddenConversations.restoreSet":
    "一緒に非表示にしたものが戻ります（{set}）。別に非表示にしたセッションはそのままです。",
  "hiddenConversations.restoreWho":
    "現在この会話を見る権限がある人にだけ再び表示され、エージェントも再び読みます。",
  "hiddenConversations.restoreStopped":
    "停止したセッションは、誰かが書き込むと続きます。取り消された承認や質問は戻りません。",
  "hiddenConversations.restored": "会話を再表示しました。",
  "hiddenConversations.moved":
    "その間にこの会話の状態が変わりました。一覧をもう一度確認してください。",
  "hiddenConversations.movedHidden": "ほかの人がすでに非表示にしました。",
  "hiddenConversations.movedShown": "ほかの人がすでに再表示しました。",
  "hiddenConversations.movedBooked": "すでに削除予定の会話です。",
  "hiddenConversations.movedBookedByOther":
    "ほかの人がすでに削除しました。今は削除予定で、取り消せる期限は変わりません。",
  "hiddenConversations.movedCancelled": "削除はすでに取り消されています。",
  "hiddenConversations.movedDeleted":
    "取り消せる期限を過ぎたため、元に戻せません。",

  "hiddenConversations.oneHint":
    "タイトルは会話の内容から作られるため、ここには表示しません。内容は監査閲覧で理由を入力して読みます。",
  "hiddenConversations.seenOne":
    "タイトルは会話の内容から作られるため、ここには表示しません。内容は、会話を再表示すると閲覧できます。",
  "hiddenConversations.unseenOne": "内容も、誰の会話かも表示しません。",
  "hiddenConversations.last": "最後のメッセージ",
  "hiddenConversations.sessionId": "セッション ID",
  "hiddenConversations.audit": "監査閲覧で読む",
  "hiddenConversations.together": "一緒に非表示にしたもの",

  "hiddenConversations.delete": "会話を削除",
  "hiddenConversations.deleteHint":
    "会話とセッションの内容をサーバーから実際に削除します。7日以内なら取り消せます。",
  "hiddenConversations.hideInstead": "削除せずに非表示にする",
  "hiddenConversations.deleteReason.personal_data": "個人情報が含まれている",
  "hiddenConversations.deleteReason.secret": "秘密の値が含まれている",
  "hiddenConversations.deleteReason.requested":
    "本人または顧客から削除の依頼があった",
  "hiddenConversations.deleteReason.other": "その他",
  "hiddenConversations.lost": "削除される項目",
  "hiddenConversations.lostWords": "会話の原文と要約",
  "hiddenConversations.lostWordsHint":
    "エージェントがいつ反応するかを判断した記録も一緒に削除します。",
  "hiddenConversations.lostSessions": "セッション {count}件の内容とファイル",
  "hiddenConversations.lostSessions.one": "セッション 1件の内容とファイル",
  "hiddenConversations.lostSessionsUnseen":
    "ここから生まれたセッションの内容とファイル",
  "hiddenConversations.lostSessionsHint":
    "やり取りした内容、ツールの記録、成果物、添付ファイルです。",
  "hiddenConversations.lostSessionsToo":
    "引き継いだセッションは、閲覧できないものも一緒に削除されます。",
  "hiddenConversations.wholeThread":
    "このスレッド全体と、そこから開いたセッションがすべて削除されます。自分だけに表示するセッションも含みます。",
  "hiddenConversations.wholeThreadUnseen":
    "Slack のスレッドから開いたセッションの場合は、そのスレッド全体と、そこから開いたセッションがすべて削除されます。",
  "hiddenConversations.copied": "ほかの会話に書き写された内容",
  "hiddenConversations.copiedStays":
    "ほかのセッションがすでに読んだメッセージは残ります。",
  "hiddenConversations.copiedHint":
    "エージェントがこの会話の内容をほかの会話の返信に書き写していた場合、その文章は残ります。",
  "hiddenConversations.lostKeeps":
    "セッションがあったという事実、費用、内容を含まない監査ログも残ります。",
  "hiddenConversations.outside": "すでに外へ書き出した写しは削除されません。",
  "hiddenConversations.outsideDoc": "削除しても残るもの",
  "hiddenConversations.unsettled":
    "この会話には結果を確認できていない作業があります",
  "hiddenConversations.unsettledHint":
    "確認のために残してある作業スペースのファイルも一緒に削除します。確認が必要なら、削除する前に済ませてください。",
  "hiddenConversations.unsettledUnseen":
    "閲覧できない会話のため、結果を確認できていない作業があるかどうかはお知らせできません。",
  "hiddenConversations.when":
    "押すとすぐに表示されなくなります。取り消すと押す前の状態に戻ります。",
  "hiddenConversations.whoTold":
    "この会話をしていた人とプライマリーオーナーに通知します。",
  "hiddenConversations.backupDeletes":
    "バックアップを復元しても、もう一度削除されます。",
  "hiddenConversations.backupReturns":
    "バックアップを復元すると、会話が戻ることがあります。そのときは、もう一度削除してください。",
  "hiddenConversations.deleteBody":
    "{at} まで取り消せます。その後 1 日以内に会話のメッセージ、セッション、ファイルが削除され、元に戻せません。",
  "hiddenConversations.lostAndStays": "削除されるものと残るもの",
  "hiddenConversations.deleteAction": "削除",
  "hiddenConversations.refusedTitle": "会話を削除できませんでした",
  "hiddenConversations.cannotDelete": "この会話は削除できません",
  "hiddenConversations.refused.conversation_unseen":
    "非表示にできるのは、閲覧できる会話だけです。",
  "hiddenConversations.refused.owner_in_channel":
    "この非公開チャンネルにはオーナーがいます。そのオーナーに削除を頼んでください。",
  "hiddenConversations.refused.owner_in_share":
    "このセッションを閲覧できるオーナーがいます。そのオーナーに削除を頼んでください。",
  "hiddenConversations.refused.channel_unknown":
    "この非公開チャンネルに誰がいるか、Slack で確認できませんでした。チャンネルにアプリをもう一度招待してから、やり直してください。",

  "hiddenConversations.deleteTag": "削除予定 · {at} まで取り消し可能",
  "hiddenConversations.booked": "削除予定です。{at} まで取り消せます。",
  "hiddenConversations.bookedHint":
    "その後 1 日以内に会話のメッセージ、セッション、ファイルが削除され、元に戻せません。取り消すと非表示のまま残ります。",
  "hiddenConversations.bookedOwner":
    "取り消せるのはオーナーです。取り消すと非表示のまま残ります。",
  "hiddenConversations.bookedBy": "削除した人",
  "hiddenConversations.bookedWhy": "削除の理由",
  "hiddenConversations.deleted": "{at} に削除しました",
  "hiddenConversations.undo": "削除を取り消す",
  "hiddenConversations.undoOf": "削除を取り消す: {id}",
  "hiddenConversations.undone":
    "削除を取り消しました。会話は非表示のままです。",
  "hiddenConversations.bookedHintReturns":
    "その後 1 日以内に会話のメッセージ、セッション、ファイルが削除され、元に戻せません。取り消すと削除する前の状態に戻ります。",
  "hiddenConversations.bookedOwnerReturns":
    "取り消せるのはオーナーです。取り消すと削除する前の状態に戻ります。",
  "hiddenConversations.bookedUnused":
    "長く使われていないセッションです。その後 1 日以内にこのセッションの記録とファイルが削除され、元に戻せません。これまでのメッセージはそのまま残ります。",
  "hiddenConversations.bookedUnusedUndo":
    "取り消すと、使っていない期間を最初から数え直します。",
  "hiddenConversations.undoneReturns":
    "削除を取り消しました。削除予定になる前の状態に戻りました。",

  "hiddenConversations.gone.title": "非表示の会話です",
  "hiddenConversations.gone.body":
    "再表示するまで閲覧できず、エージェントも読みません。データはサーバーに残っています。",
  "hiddenConversations.gone.person": "この会話をしていた人が再表示できます。",
  "hiddenConversations.gone.owner":
    "再度見る必要がある場合は、オーナーにこのセッション ID を伝えてください。",
  "hiddenConversations.gone.primaryOwner":
    "再度見る必要がある場合は、プライマリーオーナーにこのセッション ID を伝えてください。",
  "hiddenConversations.gone.open": "非表示の会話で見る",
  "hiddenConversations.gone.slack":
    "Slack に書いたメッセージは残っています。必要なら Slack で削除してください。",
  "hiddenConversations.gone.topic":
    "ここにあった会話は非表示にしました。エージェントも読みません。",
  "hiddenConversations.gone.bookedTitle": "削除予定の会話です",
  "hiddenConversations.gone.bookedUnusedTitle": "削除予定のセッションです",
  "hiddenConversations.gone.deletedTitle": "削除された会話です",
  "hiddenConversations.gone.deletedBody":
    "この会話の内容は削除されたため、元に戻せません。",
  "hiddenConversations.gone.deletedTopic":
    "ここにあった会話は削除されたため、元に戻せません。",
};

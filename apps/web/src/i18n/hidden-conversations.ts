/**
 * Sessions > Hidden conversations: what people asked to have hidden, hiding a
 * conversation and bringing it back, and deleting it.
 */
export const hiddenConversationsKo = {
  "hiddenConversations.nav": "숨긴 대화",
  "hiddenConversations.waiting": "기다리는 부탁 {count}개",
  "hiddenConversations.hide": "대화 숨기기",
  "hiddenConversations.hideOf": "대화 숨기기: {name}",
  "hiddenConversations.ok": "숨기기",
  "hiddenConversations.restore": "되살리기",
  "hiddenConversations.desc":
    "누가 숨겼든, 오래 쓰지 않아 숨겨졌든 여기서 되살립니다. 내가 볼 수 없는 대화는 ID와 숨긴 시각만 나오고, 프라이머리 오너만 되살릴 수 있습니다.",
  "hiddenConversations.descOwner":
    "누가 숨겼든, 오래 쓰지 않아 숨겨졌든 여기서 되살립니다. 내용은 감사 보기에서 사유를 적고 읽습니다.",
  "hiddenConversations.search": "사람, 에이전트, ID로 찾기",
  "hiddenConversations.column.conversation": "대화",
  "hiddenConversations.column.id": "ID",
  "hiddenConversations.column.agent": "에이전트",
  "hiddenConversations.column.requester": "요청자",
  "hiddenConversations.column.by": "숨긴 사람",
  "hiddenConversations.column.byAt": "숨긴 사람·시각",
  "hiddenConversations.none": "숨긴 대화가 없습니다.",
  "hiddenConversations.noMatch": "맞는 대화가 없습니다.",
  "hiddenConversations.sessions": "세션 {count}개",
  "hiddenConversations.sessions.one": "세션 1개",
  "hiddenConversations.copies": "복제한 세션 {count}개",
  "hiddenConversations.copies.one": "복제한 세션 1개",
  "hiddenConversations.unseen": "볼 수 없는 대화",
  "hiddenConversations.byBackup": "백업 복원",

  "hiddenConversations.place.thread": "{name}의 스레드",
  "hiddenConversations.place.channel": "채널의 스레드",
  "hiddenConversations.place.private_channel": "비공개 채널의 스레드",
  "hiddenConversations.place.dm": "에이전트와의 DM",
  "hiddenConversations.place.web": "웹에서 시작한 세션",
  "hiddenConversations.place.routine": "루틴이 연 세션",

  "hiddenConversations.asks": "숨기기 부탁",
  "hiddenConversations.asksHint":
    "멤버가 자기 대화를 숨겨 달라고 부탁한 것입니다. 대화의 내용은 보이지 않습니다.",
  "hiddenConversations.asksNone": "기다리는 부탁이 없습니다.",
  "hiddenConversations.askBy": "부탁한 사람",
  "hiddenConversations.askAt": "부탁한 시각",
  "hiddenConversations.askActions": "숨기기 / 숨기지 않음",
  "hiddenConversations.askHide": "{name} 님이 부탁한 대화 숨기기",
  "hiddenConversations.refuse": "숨기지 않음",
  "hiddenConversations.askRefuse": "{name} 님이 부탁한 대화 숨기지 않음",
  "hiddenConversations.refused":
    "숨기지 않기로 했습니다. {name} 님에게 알립니다.",
  "hiddenConversations.askGone": "이미 처리했거나 취소한 부탁입니다.",
  "hiddenConversations.noReason": "이유 없음",
  "hiddenConversations.byLink": "링크로 숨기기",
  "hiddenConversations.askTitle": "부탁받은 대화를 숨길까요?",
  "hiddenConversations.askWho": "{name} · {at} · 이유: {reason}",
  "hiddenConversations.askWhat":
    "이 대화와 여기서 나온 세션, 이 대화에서 적거나 고친 기억을 모두 숨기고, 진행 중인 일이 있으면 멈춥니다.",
  "hiddenConversations.askStays": "Slack에 올라간 글은 그대로 남습니다.",
  "hiddenConversations.askTold":
    "부탁한 사람과 프라이머리 오너에게 알립니다. 내가 볼 수 없는 대화였다면 프라이머리 오너만 되살릴 수 있습니다.",
  "hiddenConversations.askToldOwner": "부탁한 사람에게 알립니다.",

  "hiddenConversations.find": "Slack 메시지 링크나 세션 주소",
  "hiddenConversations.findHint":
    "부탁 목록에는 없고 링크만 받았을 때 씁니다. 받은 링크 전체를 넣으세요. 링크도 없으면 프라이머리 오너에게 부탁하세요.",
  "hiddenConversations.findHintOwner":
    "링크나 세션 ID로 찾습니다. 둘 다 없으면 감사 보기에서 사람으로 찾아 숨깁니다.",
  "hiddenConversations.findAction": "찾기",
  "hiddenConversations.findEmpty": "링크를 넣으세요.",
  "hiddenConversations.findNone":
    "맞는 대화를 찾지 못했습니다. 받은 링크 전체를 넣었는지 확인하세요.",
  "hiddenConversations.already": "이미 숨긴 대화입니다.",

  "hiddenConversations.stopsRun": "진행 중인 세션 {count}개가 멈춥니다.",
  "hiddenConversations.stopsRun.one": "진행 중인 세션 1개가 멈춥니다.",
  "hiddenConversations.stopsAsk":
    "기다리던 승인이나 질문 {count}개가 취소됩니다.",
  "hiddenConversations.stopsAsk.one":
    "기다리던 승인이나 질문 1개가 취소됩니다.",
  "hiddenConversations.stopsStay": "되살려도 저절로 다시 시작하지 않습니다.",
  "hiddenConversations.lead":
    "주고받은 말, 여기서 연 세션, 이 대화에서 적거나 고친 기억을 함께 숨깁니다. 에이전트도 더는 읽지 않습니다. 내가 볼 수 없는 세션이나 기억이 있으면 함께 숨깁니다.",
  "hiddenConversations.leadOwner":
    "주고받은 말, 여기서 연 세션, 이 대화에서 적거나 고친 기억을 함께 숨깁니다. 에이전트도 더는 읽지 않습니다.",
  "hiddenConversations.all": "숨겨지는 것 모두 보기",
  "hiddenConversations.words": "주고받은 말",
  "hiddenConversations.wordsHint":
    "대화 화면, 검색, API에서 보이지 않습니다. 프라이머리 오너만 감사 보기에서 사유를 적고 읽을 수 있습니다.",
  "hiddenConversations.opened": "여기서 연 세션 {count}개",
  "hiddenConversations.opened.one": "여기서 연 세션 1개",
  "hiddenConversations.thisSession": "이 세션",
  "hiddenConversations.handed": "다른 에이전트에게 맡긴 일",
  "hiddenConversations.files": "결과물과 첨부 파일",
  "hiddenConversations.filesHint":
    "세션에서 만든 파일과 콘솔에 올린 첨부도 보거나 내려받을 수 없습니다.",
  "hiddenConversations.memoryToo": "이 대화에서 적거나 고친 기억",
  "hiddenConversations.memoryTooHint":
    "있으면 에이전트가 답에 쓰지 않고, 기억 화면에서도 보이지 않습니다. 대화를 되살리면 함께 돌아옵니다.",
  "hiddenConversations.summary": "채널 요약",
  "hiddenConversations.summaryHint": "이 스레드에서 온 줄만 숨겨집니다.",
  "hiddenConversations.unseenHint":
    "내가 볼 수 없는 대화입니다. 내용도, 누구의 대화인지도 보이지 않습니다. 링크가 맞는지 부탁한 사람에게 확인하세요.",
  "hiddenConversations.given": "받은 링크",
  "hiddenConversations.leadUnseen":
    "이 대화와 여기서 나온 세션, 이 대화에서 적거나 고친 기억이 있으면 모두 함께 숨깁니다. 진행 중인 일이 있으면 멈춥니다. 숨긴 뒤에는 프라이머리 오너만 되살릴 수 있습니다.",
  "hiddenConversations.withCopies": "복제한 세션도 함께 숨기기",
  "hiddenConversations.withCopiesHint":
    "이 대화의 말을 이어받아 연 세션입니다. 함께 숨기면 그 뒤에 나눈 말까지 숨겨집니다.",
  "hiddenConversations.fork": "복제한 세션",

  "hiddenConversations.reason": "이유",
  "hiddenConversations.reason.sensitive": "개인정보나 비밀값이 들어감",
  "hiddenConversations.reason.mistake": "잘못 만든 대화",
  "hiddenConversations.reason.other": "그 밖",
  "hiddenConversations.reason.asked": "본인이 부탁함",
  "hiddenConversations.reason.unknown": "알 수 없는 이유",
  "hiddenConversations.reasonNeeded": "이유를 고르세요.",

  "hiddenConversations.stays": "그대로 남는 것",
  "hiddenConversations.slack": "Slack에 올라간 글",
  "hiddenConversations.slackHint":
    "멤버가 쓴 글과 에이전트의 답이 그대로 남습니다. Slack에서 따로 삭제하세요.",
  "hiddenConversations.slackOpen": "Slack에서 열기",
  "hiddenConversations.left": "함께 숨기지 않은 복제한 세션 {count}개",
  "hiddenConversations.left.one": "함께 숨기지 않은 복제한 세션 1개",
  "hiddenConversations.leftHint": "이어받은 말이 그 세션에 계속 보입니다.",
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
  "hiddenConversations.staysUnseenHint":
    "있으면 그대로 남습니다. 부탁한 사람에게 직접 삭제해 달라고 하세요.",
  "hiddenConversations.foot":
    "서버의 데이터는 삭제되지 않고, 숨긴 일은 감사 기록에 남습니다. 프라이머리 오너와 이 대화를 하던 사람에게 알림이 갑니다.",
  "hiddenConversations.footOwner":
    "서버의 데이터는 삭제되지 않고, 숨긴 일은 감사 기록에 남습니다. 이 대화를 하던 사람에게 알림이 갑니다.",
  "hiddenConversations.footUnseen":
    "서버의 데이터는 삭제되지 않고, 숨긴 일은 감사 기록에 남습니다. 프라이머리 오너와 그 대화를 하던 사람에게 알림이 갑니다.",

  "hiddenConversations.done":
    "대화를 숨기고, 프라이머리 오너와 이 대화를 하던 사람에게 알렸습니다.",
  "hiddenConversations.doneOwner":
    "대화를 숨기고, 이 대화를 하던 사람에게 알렸습니다.",
  "hiddenConversations.doneUnseen":
    "대화를 숨기고, 프라이머리 오너와 그 대화를 하던 사람에게 알렸습니다. 되살려야 하면 프라이머리 오너에게 ID를 알려 주세요.",
  "hiddenConversations.todo": "아직 남아 있는 것: {what}",

  "hiddenConversations.restoreOf": "되살리기: {name}",
  "hiddenConversations.restoreTitle": "이 대화를 되살릴까요?",
  "hiddenConversations.restoreBy": "숨긴 사람: {who}",
  "hiddenConversations.restoreSet":
    "함께 숨긴 것이 돌아옵니다({set}). 따로 숨긴 세션은 숨겨진 채로 둡니다.",
  "hiddenConversations.restoreWho":
    "지금 이 대화를 볼 권한이 있는 사람에게만 다시 보입니다. 에이전트도 이 대화와 여기서 적거나 고친 기억을 다시 읽습니다.",
  "hiddenConversations.restoreStopped":
    "멈춘 세션은 누가 글을 쓰면 이어집니다. 취소된 승인과 질문은 돌아오지 않습니다.",
  "hiddenConversations.restored": "대화를 되살렸습니다.",
  "hiddenConversations.moved":
    "그 사이 이 대화의 상태가 바뀌었습니다. 목록을 다시 확인하세요.",
  "hiddenConversations.sessionsChanged":
    "그 사이 함께 삭제할 세션이 달라졌습니다. 아래에서 다시 확인하고 진행하세요.",

  "hiddenConversations.oneHint":
    "제목은 대화의 말로 만들어져 여기에 보이지 않습니다. 내용은 감사 보기에서 사유를 적고 읽습니다.",
  "hiddenConversations.last": "마지막 글",
  "hiddenConversations.sessionId": "세션 ID",
  "hiddenConversations.audit": "감사 보기에서 열람",
  "hiddenConversations.together": "함께 숨긴 것",

  "hiddenConversations.delete": "대화 삭제",
  "hiddenConversations.deleteHint":
    "대화와 세션의 내용을 서버에서 실제로 삭제합니다. 7일 안에 취소할 수 있습니다.",
  "hiddenConversations.identity": "본인 확인",
  "hiddenConversations.signIn": "다시 로그인하고 7일 뒤 삭제",
  "hiddenConversations.signInHint":
    "대화를 실제로 삭제하려면 다시 로그인해 본인인지 확인합니다. 로그인하면 삭제가 바로 예약되고, 언제 삭제하는지 보고 취소할 수 있는 화면이 열립니다.",
  "hiddenConversations.password": "지금 비밀번호",
  "hiddenConversations.passwordHint":
    "대화를 실제로 삭제하려면 지금 비밀번호로 본인인지 확인합니다.",
  "hiddenConversations.passwordNeeded": "지금 비밀번호를 넣으세요.",
  "hiddenConversations.passwordWrong":
    "비밀번호가 맞지 않습니다. 삭제를 예약하지 않았습니다.",
  "hiddenConversations.deleteReason.personal_data": "개인정보가 들어감",
  "hiddenConversations.deleteReason.secret": "비밀값이 들어감",
  "hiddenConversations.deleteReason.requested": "당사자나 고객이 삭제를 요청함",
  "hiddenConversations.deleteReason.other": "그 밖",
  "hiddenConversations.unseenOne":
    "내용도, 누구의 대화인지도 보이지 않습니다. 되살리는 것은 프라이머리 오너만 할 수 있습니다.",
  "hiddenConversations.seenOne":
    "제목은 대화의 말로 만들어져 여기에 보이지 않습니다. 내용은 프라이머리 오너만 감사 보기에서 사유를 적고 읽을 수 있습니다.",
  "hiddenConversations.unseenDelete":
    "내가 볼 수 없는 대화입니다. 내용도, 누구의 대화인지도 보이지 않습니다. ID가 맞는지 확인하세요.",
  "hiddenConversations.lostSessionsUnseen": "여기서 나온 세션의 내용과 파일",
  "hiddenConversations.lostSessionsToo":
    "이 대화에서 나온 세션이면 내가 볼 수 없는 것도 함께 삭제합니다.",
  "hiddenConversations.memory": "기억",
  "hiddenConversations.memoryDelete": "이 대화에서 적거나 고친 기억도 삭제",
  "hiddenConversations.memoryDeleteOn":
    "내가 볼 수 없는 기억이 있으면 함께 삭제합니다. 다른 대화나 사람이 함께 고친 줄도 통째로 삭제합니다.",
  "hiddenConversations.memoryDeleteOnOwner":
    "다른 대화나 사람이 함께 고친 줄도 통째로 삭제합니다.",
  "hiddenConversations.memoryDeleteOff":
    "대화가 삭제되면 에이전트가 이 기억을 다시 씁니다. 개인정보나 비밀값이 있어도 그대로 남습니다.",
  "hiddenConversations.memoryBooked": "적거나 고친 기억",
  "hiddenConversations.memoryBookedOn": "대화와 함께 삭제",
  "hiddenConversations.memoryBookedOff": "대화를 삭제한 뒤 다시 씀",
  "hiddenConversations.copied": "다른 대화에서 새로 적은 글과 기억",
  "hiddenConversations.copiedHint":
    "같은 내용이라도 다른 대화의 답이나 기억에 따로 적혔으면 남습니다.",
  "hiddenConversations.copiesStay": "함께 숨기지 않은 복제한 세션",
  "hiddenConversations.copiesStayHint":
    "있으면 그대로 남습니다. 이어받은 말과 파일이 그 세션에 계속 보입니다.",
  "hiddenConversations.unsettledUnseen":
    "볼 수 없는 대화라 결과를 확인하지 못한 일이 있는지 알려 드릴 수 없습니다.",
  "hiddenConversations.tellPrimary":
    "프라이머리 오너도 알림을 받고 취소할 수 있습니다.",
  "hiddenConversations.untoldPrimary":
    "프라이머리 오너에게 Slack으로 알림이 가지 않습니다. 예약한 삭제는 콘솔의 세션 관리 > 숨긴 대화에서 보고 취소할 수 있다고 직접 알려 주세요.",
  "hiddenConversations.bookedBy": "삭제를 예약한 사람",
  "hiddenConversations.bookedWhy": "삭제하는 이유",
  "hiddenConversations.bookedOnly":
    "예약한 사람과 프라이머리 오너만 취소할 수 있습니다.",
  "hiddenConversations.lost": "없어지는 것",
  "hiddenConversations.lostWords": "대화 원문과 요약",
  "hiddenConversations.lostWordsHint":
    "에이전트가 언제 끼어들지 판단한 기록도 함께 삭제합니다.",
  "hiddenConversations.lostSessions": "세션 {count}개의 내용과 파일",
  "hiddenConversations.lostSessions.one": "세션 1개의 내용과 파일",
  "hiddenConversations.lostSessionsHint":
    "주고받은 말, 도구 기록, 결과물, 첨부 파일입니다.",
  "hiddenConversations.lostKeeps":
    "세션이 있었다는 사실, 쓴 비용, 내용 없는 감사 기록도 남습니다.",
  "hiddenConversations.outside": "이미 밖으로 내보낸 사본은 삭제되지 않습니다.",
  "hiddenConversations.outsideDoc": "삭제해도 남는 것",
  "hiddenConversations.when":
    "대화의 글은 {at}에, 세션의 내용과 파일은 그 뒤 하루 안에 삭제합니다. {at}까지는 숨긴 채로 두고, 언제든 취소할 수 있습니다. 삭제한 뒤에는 되돌릴 수 없습니다.",
  "hiddenConversations.backupDeletes": "백업을 복원해도 다시 삭제됩니다.",
  "hiddenConversations.backupReturns":
    "백업을 복원하면 되살아날 수 있습니다. 그때는 다시 숨기고 삭제하세요.",
  "hiddenConversations.unsettled":
    "이 대화에는 결과를 확인하지 못한 일이 있습니다",
  "hiddenConversations.unsettledHint":
    "확인할 수 있게 남겨 둔 작업 공간의 파일도 함께 삭제합니다. 확인해야 하면 삭제하기 전에 하세요.",
  "hiddenConversations.deleteAction": "7일 뒤 삭제",
  "hiddenConversations.deleteTag": "{at}부터 삭제",
  "hiddenConversations.releasedTag": "삭제 예약 풀림",
  "hiddenConversations.released": "{at}에 삭제 예약이 풀렸습니다",
  "hiddenConversations.releasedHint":
    "대화는 삭제되지 않았고 숨긴 채로 있습니다. 삭제가 필요하면 다시 예약하세요.",
  "hiddenConversations.deleting": "삭제하는 중",
  "hiddenConversations.booked": "{at}에 대화의 글을 삭제합니다",
  "hiddenConversations.bookedHint":
    "세션의 내용과 파일은 그 뒤 하루 안에 삭제합니다. {at}까지 취소할 수 있고, 취소하면 숨긴 채로 남습니다.",
  "hiddenConversations.deletingHint":
    "대화의 글을 먼저 삭제하고, 세션의 내용과 파일은 그 뒤 하루 안에 삭제합니다. 이제 취소할 수 없습니다.",
  "hiddenConversations.deleted": "{at}에 삭제했습니다",
  "hiddenConversations.undo": "삭제 취소",
  "hiddenConversations.undoOf": "삭제 취소: {id}",
  "hiddenConversations.undone":
    "삭제를 취소했습니다. 대화는 숨긴 채로 있습니다.",
  "hiddenConversations.refusedTitle": "삭제를 예약하지 않았습니다",
  "hiddenConversations.refusedKept": "대화는 숨긴 채로 있습니다.",
  "hiddenConversations.passwordFirst":
    "{provider}에서는 본인인지 확인할 수 없습니다. 서버 운영자에게 비밀번호를 만드는 링크를 요청하세요. 비밀번호를 만들고 다시 로그인하면 이 화면에서 삭제할 수 있습니다.",
  "hiddenConversations.methodUnconfirmed":
    "지금 쓰는 로그인 수단은 아직 확인되지 않았습니다. 원래 수단으로 로그인해 연결을 끊고 다시 연결하면 확인됩니다. 그래도 확인되지 않거나 원래 수단을 쓸 수 없으면 서버에서 비밀번호를 다시 정해야 합니다.",
  "hiddenConversations.resetDoc": "서버에서 비밀번호를 다시 정하는 방법",
  "hiddenConversations.domain":
    "다시 로그인한 계정의 도메인을 워크스페이스가 허용하지 않습니다. 다른 계정으로 로그인했다면 지금 쓰는 계정으로 다시 해 보세요.",

  "hiddenConversations.ask": "숨기기 부탁",
  "hiddenConversations.ask.title": "이 대화를 숨겨 달라고 부탁할까요?",
  "hiddenConversations.ask.seen":
    "오너에게는 내 이름, 부탁한 시각, 이유만 보입니다. 대화의 내용은 보이지 않습니다.",
  "hiddenConversations.ask.then":
    "오너가 숨기면 나도 콘솔에서 볼 수 없고, 에이전트도 더는 읽지 않습니다. 여기서 나온 세션도 함께 숨겨지고 진행 중인 일은 멈춥니다.",
  "hiddenConversations.ask.slack":
    "Slack에 쓴 글은 남습니다. 필요하면 Slack에서 직접 삭제하세요.",
  "hiddenConversations.ask.reason": "이유(선택)",
  "hiddenConversations.ask.noReason": "고르지 않음",
  "hiddenConversations.ask.ok": "부탁하기",
  "hiddenConversations.ask.sent": "숨기기를 부탁했습니다 · {at}",
  "hiddenConversations.ask.wait":
    "오너가 숨기기 전까지는 그대로 보입니다. 숨기면 Slack DM으로 알려 드립니다.",
  "hiddenConversations.ask.undo": "부탁 취소",
  "hiddenConversations.ask.toast": "오너에게 부탁했습니다.",
  "hiddenConversations.ask.undone": "부탁을 취소했습니다.",
  "hiddenConversations.ask.moved": "그 사이 이 대화의 상태가 바뀌었습니다.",
  "hiddenConversations.gone.title": "오너가 숨긴 대화입니다",
  "hiddenConversations.gone.body":
    "되살리기 전까지 볼 수 없습니다. 데이터는 서버에 남아 있고, 프라이머리 오너만 사유를 적고 감사 보기에서 읽을 수 있습니다.",
  "hiddenConversations.gone.askAdmin":
    "다시 보아야 하면 오너에게 이 세션 ID를 알려 주세요.",
  "hiddenConversations.gone.askOwner":
    "다시 보아야 하면 프라이머리 오너에게 이 세션 ID를 알려 주세요.",
  "hiddenConversations.gone.mineTitle": "부탁하신 대화를 숨겼습니다",
  "hiddenConversations.gone.mineBody":
    "{asked}에 부탁하셨고, {hidden}에 오너가 숨겼습니다. 이제 콘솔에서 볼 수 없고 에이전트도 읽지 않습니다. 데이터는 서버에 남아 있고, 프라이머리 오너만 사유를 적고 감사 보기에서 읽을 수 있습니다.",
  "hiddenConversations.gone.mineSlack":
    "Slack에 쓴 글은 남아 있으니 필요하면 Slack에서 직접 삭제하세요.",
  "hiddenConversations.gone.topic":
    "여기 있던 대화는 오너가 숨겼습니다. 에이전트도 더는 읽지 않습니다.",
  "hiddenConversations.gone.mineTopic":
    "부탁하신 대로 오너가 여기 있던 대화를 숨겼습니다({at}). 에이전트도 더는 읽지 않습니다.",
  "hiddenConversations.gone.deletingTitle": "삭제하는 중인 대화입니다",
  "hiddenConversations.gone.deletingBody":
    "이 대화의 내용은 삭제하는 중이라 되살릴 수 없습니다.",
  "hiddenConversations.gone.deletingTopic":
    "여기 있던 대화는 삭제하는 중이라 되살릴 수 없습니다.",
  "hiddenConversations.gone.deletedTitle": "삭제된 대화입니다",
  "hiddenConversations.gone.deletedBody":
    "이 대화의 내용은 삭제되어 되살릴 수 없습니다.",
  "hiddenConversations.gone.deletedTopic":
    "여기 있던 대화는 삭제되어 되살릴 수 없습니다.",
} as const;

export const hiddenConversationsEn: Record<
  keyof typeof hiddenConversationsKo,
  string
> = {
  "hiddenConversations.nav": "Hidden conversations",
  "hiddenConversations.waiting": "{count} requests waiting",
  "hiddenConversations.hide": "Hide conversation",
  "hiddenConversations.hideOf": "Hide conversation: {name}",
  "hiddenConversations.ok": "Hide",
  "hiddenConversations.restore": "Restore",
  "hiddenConversations.desc":
    "Restore here what a person hid or what went unused for long. For conversations you cannot see, only the ID and the time are shown, and only the primary owner can restore them.",
  "hiddenConversations.descOwner":
    "Restore here what a person hid or what went unused for long. To read one, open it in the audit view with a reason.",
  "hiddenConversations.search": "Find by person, agent or ID",
  "hiddenConversations.column.conversation": "Conversation",
  "hiddenConversations.column.id": "ID",
  "hiddenConversations.column.agent": "Agent",
  "hiddenConversations.column.requester": "Requester",
  "hiddenConversations.column.by": "Hidden by",
  "hiddenConversations.column.byAt": "Hidden by, time",
  "hiddenConversations.none": "No hidden conversations.",
  "hiddenConversations.noMatch": "No conversation matches.",
  "hiddenConversations.sessions": "{count} sessions",
  "hiddenConversations.sessions.one": "1 session",
  "hiddenConversations.copies": "{count} copied sessions",
  "hiddenConversations.copies.one": "1 copied session",
  "hiddenConversations.unseen": "Conversation you cannot see",
  "hiddenConversations.byBackup": "Restored from a backup",

  "hiddenConversations.place.thread": "Thread in {name}",
  "hiddenConversations.place.channel": "Thread in a channel",
  "hiddenConversations.place.private_channel": "Thread in a private channel",
  "hiddenConversations.place.dm": "Direct message with the agent",
  "hiddenConversations.place.web": "Session started on the web",
  "hiddenConversations.place.routine": "Session opened by a routine",

  "hiddenConversations.asks": "Requests to hide",
  "hiddenConversations.asksHint":
    "Members asked to have their own conversations hidden. What the conversations say is not shown.",
  "hiddenConversations.asksNone": "No requests are waiting.",
  "hiddenConversations.askBy": "Asked by",
  "hiddenConversations.askAt": "Asked at",
  "hiddenConversations.askActions": "Hide / Don't hide",
  "hiddenConversations.askHide":
    "Hide the conversation {name} asked you to hide",
  "hiddenConversations.refuse": "Don't hide",
  "hiddenConversations.askRefuse":
    "Don't hide the conversation {name} asked you to hide",
  "hiddenConversations.refused": "It will not be hidden. {name} is notified.",
  "hiddenConversations.askGone":
    "This request was already dealt with or taken back.",
  "hiddenConversations.noReason": "No reason given",
  "hiddenConversations.byLink": "Hide by link",
  "hiddenConversations.askTitle":
    "Hide the conversation this person asked you to hide?",
  "hiddenConversations.askWho": "{name} · {at} · Reason: {reason}",
  "hiddenConversations.askWhat":
    "This conversation, every session that came from it and the memory written or edited in it are hidden. Anything running stops.",
  "hiddenConversations.askStays": "Messages in Slack stay.",
  "hiddenConversations.askTold":
    "The person who asked and the primary owner are notified. If it is one you cannot see, only the primary owner can restore it.",
  "hiddenConversations.askToldOwner": "The person who asked is notified.",

  "hiddenConversations.find": "Slack message link or session address",
  "hiddenConversations.findHint":
    "Use this when you only got a link and there is no request in the list. Enter the whole link. If you have no link either, ask the primary owner.",
  "hiddenConversations.findHintOwner":
    "Finds it by link or session ID. Without either, find it by person in the audit view and hide it there.",
  "hiddenConversations.findAction": "Find",
  "hiddenConversations.findEmpty": "Enter a link.",
  "hiddenConversations.findNone":
    "No conversation found. Check that you entered the whole link.",
  "hiddenConversations.already": "This conversation is already hidden.",

  "hiddenConversations.stopsRun": "{count} running sessions stop.",
  "hiddenConversations.stopsRun.one": "1 running session stops.",
  "hiddenConversations.stopsAsk":
    "{count} pending approvals or questions are cancelled.",
  "hiddenConversations.stopsAsk.one":
    "1 pending approval or question is cancelled.",
  "hiddenConversations.stopsStay": "Restoring does not start them again.",
  "hiddenConversations.lead":
    "What was said, the sessions opened from it and the memory written or edited in it are hidden together. The agent stops reading them. Sessions or memory you cannot see, if any, are hidden too.",
  "hiddenConversations.leadOwner":
    "What was said, the sessions opened from it and the memory written or edited in it are hidden together. The agent stops reading them.",
  "hiddenConversations.all": "See all that gets hidden",
  "hiddenConversations.words": "What was said",
  "hiddenConversations.wordsHint":
    "It no longer shows in conversations, search or the API. Only the primary owner can read it, in the audit view and with a reason.",
  "hiddenConversations.opened": "{count} sessions opened from it",
  "hiddenConversations.opened.one": "1 session opened from it",
  "hiddenConversations.thisSession": "This session",
  "hiddenConversations.handed": "Handed to another agent",
  "hiddenConversations.files": "Outputs and attachments",
  "hiddenConversations.filesHint":
    "Files made in the sessions and attachments added in the console can no longer be viewed or downloaded.",
  "hiddenConversations.memoryToo": "Memory written or edited in it",
  "hiddenConversations.memoryTooHint":
    "If there is any, the agent does not use it in answers and the memory page does not show it. Restoring the conversation brings it back.",
  "hiddenConversations.summary": "Channel summary",
  "hiddenConversations.summaryHint":
    "Only the lines that came from this thread are hidden.",
  "hiddenConversations.unseenHint":
    "You cannot see this conversation. Its content and the person it belongs to are not shown. Check the link with the person who asked.",
  "hiddenConversations.given": "The link you got",
  "hiddenConversations.leadUnseen":
    "This conversation is hidden with every session that came from it and any memory written or edited in it. Anything running stops. Once hidden, only the primary owner can restore it.",
  "hiddenConversations.withCopies": "Hide copied sessions too",
  "hiddenConversations.withCopiesHint":
    "These were opened with this conversation carried over. Hiding them also hides what was said in them afterwards.",
  "hiddenConversations.fork": "Copied session",

  "hiddenConversations.reason": "Reason",
  "hiddenConversations.reason.sensitive": "Holds personal data or a secret",
  "hiddenConversations.reason.mistake": "Started by mistake",
  "hiddenConversations.reason.other": "Other",
  "hiddenConversations.reason.asked": "Asked for by the person",
  "hiddenConversations.reason.unknown": "Unknown reason",
  "hiddenConversations.reasonNeeded": "Choose a reason.",

  "hiddenConversations.stays": "What stays",
  "hiddenConversations.slack": "Messages in Slack",
  "hiddenConversations.slackHint":
    "What people wrote and the agent's answers stay. Delete them in Slack.",
  "hiddenConversations.slackOpen": "Open in Slack",
  "hiddenConversations.left": "{count} copied sessions not hidden",
  "hiddenConversations.left.one": "1 copied session not hidden",
  "hiddenConversations.leftHint":
    "The words carried over still show in those sessions.",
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
  "hiddenConversations.staysUnseenHint":
    "If there are any, they stay. Ask the person who made the request to delete them.",
  "hiddenConversations.foot":
    "The data stays on the server and hiding is recorded in the audit log. The primary owner and the people in this conversation are notified.",
  "hiddenConversations.footOwner":
    "The data stays on the server and hiding is recorded in the audit log. The people in this conversation are notified.",
  "hiddenConversations.footUnseen":
    "The data stays on the server and hiding is recorded in the audit log. The primary owner and the people in that conversation are notified.",

  "hiddenConversations.done":
    "Conversation hidden. The primary owner and the people in it were notified.",
  "hiddenConversations.doneOwner":
    "Conversation hidden. The people in it were notified.",
  "hiddenConversations.doneUnseen":
    "Conversation hidden. The primary owner and the people in it were notified. If it has to come back, give the primary owner its ID.",
  "hiddenConversations.todo": "Still there: {what}",

  "hiddenConversations.restoreOf": "Restore: {name}",
  "hiddenConversations.restoreTitle": "Restore this conversation?",
  "hiddenConversations.restoreBy": "Hidden by: {who}",
  "hiddenConversations.restoreSet":
    "What was hidden with it comes back ({set}). Sessions hidden separately stay hidden.",
  "hiddenConversations.restoreWho":
    "Only people who have access to it now see it again. The agent reads it and the memory written or edited in it again.",
  "hiddenConversations.restoreStopped":
    "Stopped sessions go on when someone writes. Cancelled approvals and questions do not come back.",
  "hiddenConversations.restored": "Conversation restored.",
  "hiddenConversations.moved":
    "This conversation changed in the meantime. Check the list again.",
  "hiddenConversations.sessionsChanged":
    "The sessions deleted with it changed in the meantime. Check them again below before you go on.",

  "hiddenConversations.oneHint":
    "The title is made from the words, so it is not shown here. Read the content in the audit view, with a reason.",
  "hiddenConversations.last": "Last message",
  "hiddenConversations.sessionId": "Session ID",
  "hiddenConversations.audit": "Read in audit view",
  "hiddenConversations.together": "Hidden with it",

  "hiddenConversations.delete": "Delete conversation",
  "hiddenConversations.deleteHint":
    "Really deletes the conversation and what its sessions hold from the server. You can cancel within 7 days.",
  "hiddenConversations.identity": "Confirm it is you",
  "hiddenConversations.signIn": "Sign in again and delete in 7 days",
  "hiddenConversations.signInHint":
    "To delete a conversation for real, sign in again to confirm it is you. Signing in schedules the deletion at once, and opens the page that says when it happens and lets you cancel.",
  "hiddenConversations.password": "Current password",
  "hiddenConversations.passwordHint":
    "To delete a conversation for real, confirm it is you with your current password.",
  "hiddenConversations.passwordNeeded": "Enter your current password.",
  "hiddenConversations.passwordWrong":
    "The password is wrong. The deletion was not scheduled.",
  "hiddenConversations.deleteReason.personal_data": "Holds personal data",
  "hiddenConversations.deleteReason.secret": "Holds a secret",
  "hiddenConversations.deleteReason.requested":
    "The person or a customer asked for it",
  "hiddenConversations.deleteReason.other": "Other",
  "hiddenConversations.unseenOne":
    "What it says and whose it is are not shown. Only the primary owner can restore it.",
  "hiddenConversations.seenOne":
    "The title is made from the words, so it is not shown here. Only the primary owner can read the content, in the audit view and with a reason.",
  "hiddenConversations.unseenDelete":
    "You cannot see this conversation. Its content and the person it belongs to are not shown. Check that the ID is right.",
  "hiddenConversations.lostSessionsUnseen":
    "What the sessions that came from it hold, with their files",
  "hiddenConversations.lostSessionsToo":
    "Sessions that came from it are deleted too, including any you cannot see.",
  "hiddenConversations.memory": "Memory",
  "hiddenConversations.memoryDelete":
    "Also delete the memory written or edited in it",
  "hiddenConversations.memoryDeleteOn":
    "Memory you cannot see, if any, is deleted too. Lines that other conversations or people also edited are deleted whole.",
  "hiddenConversations.memoryDeleteOnOwner":
    "Lines that other conversations or people also edited are deleted whole.",
  "hiddenConversations.memoryDeleteOff":
    "Once the conversation is deleted, the agent uses this memory again. Personal data or secrets in it stay.",
  "hiddenConversations.memoryBooked": "Memory written or edited",
  "hiddenConversations.memoryBookedOn": "Deleted with the conversation",
  "hiddenConversations.memoryBookedOff":
    "Used again after the conversation is deleted",
  "hiddenConversations.copied":
    "What was written anew in other conversations and memory",
  "hiddenConversations.copiedHint":
    "The same content stays where it was written separately, in another conversation's answer or memory.",
  "hiddenConversations.copiesStay": "Copied sessions not hidden with it",
  "hiddenConversations.copiesStayHint":
    "If there are any, they stay. The words and files carried over still show in those sessions.",
  "hiddenConversations.unsettledUnseen":
    "You can't see this conversation, so we can't tell you whether it has work whose result nobody confirmed.",
  "hiddenConversations.tellPrimary":
    "The primary owner is notified and can cancel it too.",
  "hiddenConversations.untoldPrimary":
    "The primary owner gets no Slack notification. Tell them yourself that they can see and cancel the scheduled deletion in the console, under Sessions > Hidden conversations.",
  "hiddenConversations.bookedBy": "Deletion scheduled by",
  "hiddenConversations.bookedWhy": "Reason for deletion",
  "hiddenConversations.bookedOnly":
    "Only the person who scheduled it and the primary owner can cancel.",
  "hiddenConversations.lost": "What is deleted",
  "hiddenConversations.lostWords": "The words and the summary",
  "hiddenConversations.lostWordsHint":
    "The record of when the agent decided to join in goes too.",
  "hiddenConversations.lostSessions":
    "What {count} sessions hold, with their files",
  "hiddenConversations.lostSessions.one":
    "What 1 session holds, with its files",
  "hiddenConversations.lostSessionsHint":
    "The words, tool records, outputs and attachments.",
  "hiddenConversations.lostKeeps":
    "That the sessions existed, what they cost and an audit log without content stay too.",
  "hiddenConversations.outside":
    "Copies already exported from Werft are not deleted.",
  "hiddenConversations.outsideDoc": "What a deletion leaves",
  "hiddenConversations.when":
    "The words are deleted on {at}, and what its sessions hold, with their files, within a day after that. Until {at} it stays hidden and you can cancel at any time. After that it cannot be undone.",
  "hiddenConversations.backupDeletes":
    "If a backup is restored, it is deleted again.",
  "hiddenConversations.backupReturns":
    "Restoring a backup may bring it back. If it does, hide and delete it again.",
  "hiddenConversations.unsettled":
    "This conversation has work whose result nobody confirmed",
  "hiddenConversations.unsettledHint":
    "The workspace files kept for checking it are deleted too. If someone has to check them, do it before you delete.",
  "hiddenConversations.deleteAction": "Delete in 7 days",
  "hiddenConversations.deleteTag": "Deletes from {at}",
  "hiddenConversations.releasedTag": "Deletion called off",
  "hiddenConversations.released":
    "The scheduled deletion was called off on {at}",
  "hiddenConversations.releasedHint":
    "The conversation was not deleted and stays hidden. Schedule the deletion again if you still want it deleted.",
  "hiddenConversations.deleting": "Deleting",
  "hiddenConversations.booked": "The words will be deleted on {at}",
  "hiddenConversations.bookedHint":
    "What the sessions hold, with their files, is deleted within a day after that. You can cancel until {at}; if you do, it stays hidden.",
  "hiddenConversations.deletingHint":
    "The words are deleted first, and what the sessions hold, with their files, within a day after that. It can no longer be cancelled.",
  "hiddenConversations.deleted": "Deleted on {at}",
  "hiddenConversations.undo": "Cancel deletion",
  "hiddenConversations.undoOf": "Cancel deletion: {id}",
  "hiddenConversations.undone":
    "Deletion cancelled. The conversation stays hidden.",
  "hiddenConversations.refusedTitle": "The deletion was not scheduled",
  "hiddenConversations.refusedKept": "The conversation stays hidden.",
  "hiddenConversations.passwordFirst":
    "{provider} cannot confirm it is you. Ask the server's operator for a link to create a password. Once you have created it and signed in again, you can delete the conversation here.",
  "hiddenConversations.methodUnconfirmed":
    "The sign-in method you are using is not confirmed yet. Sign in with your original method, disconnect this one, then connect it again to confirm it. If it is still not confirmed, or you cannot use your original method, your password has to be reset on the server.",
  "hiddenConversations.resetDoc": "How to reset a password on the server",
  "hiddenConversations.domain":
    "This workspace does not allow the domain of the account you signed in again with. If it was a different account, try again with the one you are using.",

  "hiddenConversations.ask": "Ask to hide",
  "hiddenConversations.ask.title": "Ask to have this conversation hidden?",
  "hiddenConversations.ask.seen":
    "Owners see your name, when you asked and the reason. They do not see what the conversation says.",
  "hiddenConversations.ask.then":
    "Once an owner hides it, you can no longer see it in the console and the agent stops reading it. Sessions that came from it are hidden too, and running work stops.",
  "hiddenConversations.ask.slack":
    "What you wrote in Slack stays. Delete it in Slack yourself if you need to.",
  "hiddenConversations.ask.reason": "Reason (optional)",
  "hiddenConversations.ask.noReason": "Not given",
  "hiddenConversations.ask.ok": "Send request",
  "hiddenConversations.ask.sent": "Asked to hide · {at}",
  "hiddenConversations.ask.wait":
    "It stays visible until an owner hides it. You get a Slack DM when that happens.",
  "hiddenConversations.ask.undo": "Cancel request",
  "hiddenConversations.ask.toast": "Your request was sent to the owners.",
  "hiddenConversations.ask.undone": "Request cancelled.",
  "hiddenConversations.ask.moved": "This conversation changed in the meantime.",
  "hiddenConversations.gone.title": "An owner hid this conversation",
  "hiddenConversations.gone.body":
    "It cannot be seen until it is restored. Its data stays on the server, and only the primary owner can read it, in the audit view and with a reason.",
  "hiddenConversations.gone.askAdmin":
    "If you need it back, give an owner this session ID.",
  "hiddenConversations.gone.askOwner":
    "If you need it back, give the primary owner this session ID.",
  "hiddenConversations.gone.mineTitle":
    "The conversation you asked us to hide is hidden",
  "hiddenConversations.gone.mineBody":
    "You asked at {asked} and an owner hid it at {hidden}. It can no longer be seen in the console, and the agent does not read it. Its data stays on the server, and only the primary owner can read it, in the audit view and with a reason.",
  "hiddenConversations.gone.mineSlack":
    "What you wrote in Slack is still there; delete it in Slack if you need to.",
  "hiddenConversations.gone.topic":
    "An owner hid the conversation that was here. The agent no longer reads it either.",
  "hiddenConversations.gone.mineTopic":
    "As you asked, an owner hid the conversation that was here ({at}). The agent no longer reads it either.",
  "hiddenConversations.gone.deletingTitle":
    "This conversation is being deleted",
  "hiddenConversations.gone.deletingBody":
    "Its content is being deleted and cannot be brought back.",
  "hiddenConversations.gone.deletingTopic":
    "The conversation that was here is being deleted and cannot be brought back.",
  "hiddenConversations.gone.deletedTitle": "This conversation was deleted",
  "hiddenConversations.gone.deletedBody":
    "Its content was deleted and cannot be brought back.",
  "hiddenConversations.gone.deletedTopic":
    "The conversation that was here was deleted and cannot be brought back.",
};

export const hiddenConversationsJa: Record<
  keyof typeof hiddenConversationsKo,
  string
> = {
  "hiddenConversations.nav": "非表示の会話",
  "hiddenConversations.waiting": "待っている依頼 {count}件",
  "hiddenConversations.hide": "会話を非表示にする",
  "hiddenConversations.hideOf": "会話を非表示にする: {name}",
  "hiddenConversations.ok": "非表示にする",
  "hiddenConversations.restore": "元に戻す",
  "hiddenConversations.desc":
    "人が非表示にしたものも、長く使われず非表示になったものも、ここで復元します。閲覧できない会話は ID と時刻だけが表示され、復元できるのはプライマリーオーナーだけです。",
  "hiddenConversations.descOwner":
    "人が非表示にしたものも、長く使われず非表示になったものも、ここで復元します。内容は、監査閲覧で理由を入力して読みます。",
  "hiddenConversations.search": "人、エージェント、ID で探す",
  "hiddenConversations.column.conversation": "会話",
  "hiddenConversations.column.id": "ID",
  "hiddenConversations.column.agent": "エージェント",
  "hiddenConversations.column.requester": "依頼者",
  "hiddenConversations.column.by": "非表示にした人",
  "hiddenConversations.column.byAt": "非表示にした人・日時",
  "hiddenConversations.none": "非表示の会話はありません。",
  "hiddenConversations.noMatch": "該当する会話がありません。",
  "hiddenConversations.sessions": "セッション {count}件",
  "hiddenConversations.sessions.one": "セッション 1件",
  "hiddenConversations.copies": "複製したセッション {count}件",
  "hiddenConversations.copies.one": "複製したセッション 1件",
  "hiddenConversations.unseen": "閲覧できない会話",
  "hiddenConversations.byBackup": "バックアップの復元",

  "hiddenConversations.place.thread": "{name} のスレッド",
  "hiddenConversations.place.channel": "チャンネルのスレッド",
  "hiddenConversations.place.private_channel": "非公開チャンネルのスレッド",
  "hiddenConversations.place.dm": "エージェントとの DM",
  "hiddenConversations.place.web": "ウェブで始めたセッション",
  "hiddenConversations.place.routine": "ルーティンが開いたセッション",

  "hiddenConversations.asks": "非表示の依頼",
  "hiddenConversations.asksHint":
    "メンバーが自分の会話を非表示にするよう依頼したものです。会話の内容は表示されません。",
  "hiddenConversations.asksNone": "待っている依頼はありません。",
  "hiddenConversations.askBy": "依頼した人",
  "hiddenConversations.askAt": "依頼した時刻",
  "hiddenConversations.askActions": "非表示にする / 非表示にしない",
  "hiddenConversations.askHide": "{name} さんが依頼した会話を非表示にする",
  "hiddenConversations.refuse": "非表示にしない",
  "hiddenConversations.askRefuse": "{name} さんが依頼した会話を非表示にしない",
  "hiddenConversations.refused":
    "非表示にしないことにしました。{name} さんに通知します。",
  "hiddenConversations.askGone":
    "この依頼はすでに処理されたか、取り消されています。",
  "hiddenConversations.noReason": "理由なし",
  "hiddenConversations.byLink": "リンクで非表示にする",
  "hiddenConversations.askTitle": "依頼された会話を非表示にしますか？",
  "hiddenConversations.askWho": "{name} · {at} · 理由: {reason}",
  "hiddenConversations.askWhat":
    "この会話と、ここから生まれたセッション、この会話で書いた、または直したメモリをすべて非表示にし、実行中の作業があれば停止します。",
  "hiddenConversations.askStays":
    "Slack に投稿されたメッセージはそのまま残ります。",
  "hiddenConversations.askTold":
    "依頼した人とプライマリーオーナーに通知します。自分が閲覧できない会話の場合、元に戻せるのはプライマリーオーナーだけです。",
  "hiddenConversations.askToldOwner": "依頼した人に通知します。",

  "hiddenConversations.find": "Slack のメッセージリンクまたはセッションの URL",
  "hiddenConversations.findHint":
    "依頼の一覧になく、リンクだけを受け取ったときに使います。リンク全体を入力してください。リンクもない場合は、プライマリーオーナーに依頼してください。",
  "hiddenConversations.findHintOwner":
    "リンクまたはセッション ID で探します。どちらもない場合は、監査閲覧で人から探して非表示にします。",
  "hiddenConversations.findAction": "探す",
  "hiddenConversations.findEmpty": "リンクを入力してください。",
  "hiddenConversations.findNone":
    "会話が見つかりません。受け取ったリンク全体を入力したか確認してください。",
  "hiddenConversations.already": "すでに非表示の会話です。",

  "hiddenConversations.stopsRun": "実行中のセッション {count}件が停止します。",
  "hiddenConversations.stopsRun.one": "実行中のセッション 1件が停止します。",
  "hiddenConversations.stopsAsk":
    "待っていた承認や質問 {count}件が取り消されます。",
  "hiddenConversations.stopsAsk.one":
    "待っていた承認や質問 1件が取り消されます。",
  "hiddenConversations.stopsStay": "元に戻しても自動では再開しません。",
  "hiddenConversations.lead":
    "やり取りした内容、ここから開いたセッション、この会話で書いた、または直したメモリを一緒に非表示にします。エージェントも読まなくなります。自分が閲覧できないセッションやメモリがあれば、一緒に非表示にします。",
  "hiddenConversations.leadOwner":
    "やり取りした内容、ここから開いたセッション、この会話で書いた、または直したメモリを一緒に非表示にします。エージェントも読まなくなります。",
  "hiddenConversations.all": "非表示になるものをすべて見る",
  "hiddenConversations.words": "やり取りした内容",
  "hiddenConversations.wordsHint":
    "会話画面、検索、API に表示されません。プライマリーオーナーだけが、監査閲覧で理由を入力して読めます。",
  "hiddenConversations.opened": "ここから開いたセッション {count}件",
  "hiddenConversations.opened.one": "ここから開いたセッション 1件",
  "hiddenConversations.thisSession": "このセッション",
  "hiddenConversations.handed": "別のエージェントに任せた作業",
  "hiddenConversations.files": "成果物と添付ファイル",
  "hiddenConversations.filesHint":
    "セッションで作成したファイルとコンソールに添付したファイルも、閲覧やダウンロードができなくなります。",
  "hiddenConversations.memoryToo": "この会話で書いた、または直したメモリ",
  "hiddenConversations.memoryTooHint":
    "ある場合、エージェントは返信に使わず、メモリ画面にも表示しません。会話を元に戻すと一緒に戻ります。",
  "hiddenConversations.summary": "チャンネル要約",
  "hiddenConversations.summaryHint":
    "このスレッドから来た行だけが非表示になります。",
  "hiddenConversations.unseenHint":
    "自分が閲覧できない会話です。内容も、誰の会話かも表示しません。リンクが正しいか、依頼した人に確認してください。",
  "hiddenConversations.given": "受け取ったリンク",
  "hiddenConversations.leadUnseen":
    "この会話を、ここから生まれたセッションや、この会話で書いた、または直したメモリがあればすべて一緒に非表示にします。実行中の作業があれば停止します。非表示にした後は、プライマリーオーナーだけが元に戻せます。",
  "hiddenConversations.withCopies": "複製したセッションも一緒に非表示",
  "hiddenConversations.withCopiesHint":
    "この会話を引き継いで開いたセッションです。一緒に非表示にすると、その後の会話も非表示になります。",
  "hiddenConversations.fork": "複製したセッション",

  "hiddenConversations.reason": "理由",
  "hiddenConversations.reason.sensitive": "個人情報や秘密の値が含まれている",
  "hiddenConversations.reason.mistake": "誤って作成した会話",
  "hiddenConversations.reason.other": "その他",
  "hiddenConversations.reason.asked": "本人からの依頼",
  "hiddenConversations.reason.unknown": "不明な理由",
  "hiddenConversations.reasonNeeded": "理由を選んでください。",

  "hiddenConversations.stays": "そのまま残るもの",
  "hiddenConversations.slack": "Slack に投稿されたメッセージ",
  "hiddenConversations.slackHint":
    "メンバーの書き込みとエージェントの返信はそのまま残ります。Slack で別に削除してください。",
  "hiddenConversations.slackOpen": "Slack で開く",
  "hiddenConversations.left": "一緒に非表示にしない複製セッション {count}件",
  "hiddenConversations.left.one": "一緒に非表示にしない複製セッション 1件",
  "hiddenConversations.leftHint":
    "引き継いだ内容はそのセッションに表示され続けます。",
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
  "hiddenConversations.staysUnseenHint":
    "ある場合はそのまま残ります。依頼した人に自分で削除するよう頼んでください。",
  "hiddenConversations.foot":
    "サーバーのデータは削除されず、非表示にしたことは監査ログに残ります。プライマリーオーナーと、この会話をしていた人に通知されます。",
  "hiddenConversations.footOwner":
    "サーバーのデータは削除されず、非表示にしたことは監査ログに残ります。この会話をしていた人に通知されます。",
  "hiddenConversations.footUnseen":
    "サーバーのデータは削除されず、非表示にしたことは監査ログに残ります。プライマリーオーナーと、その会話をしていた人に通知されます。",

  "hiddenConversations.done":
    "会話を非表示にし、プライマリーオーナーとこの会話をしていた人に通知しました。",
  "hiddenConversations.doneOwner":
    "会話を非表示にし、この会話をしていた人に通知しました。",
  "hiddenConversations.doneUnseen":
    "会話を非表示にし、プライマリーオーナーとその会話をしていた人に通知しました。元に戻す必要があれば、プライマリーオーナーに ID を伝えてください。",
  "hiddenConversations.todo": "まだ残っているもの: {what}",

  "hiddenConversations.restoreOf": "元に戻す: {name}",
  "hiddenConversations.restoreTitle": "この会話を元に戻しますか？",
  "hiddenConversations.restoreBy": "非表示にした人: {who}",
  "hiddenConversations.restoreSet":
    "一緒に非表示にしたものが戻ります（{set}）。別に非表示にしたセッションはそのままです。",
  "hiddenConversations.restoreWho":
    "現在この会話を見る権限がある人にだけ再び表示されます。エージェントも、この会話とここで書いた、または直したメモリを再び読みます。",
  "hiddenConversations.restoreStopped":
    "停止したセッションは、誰かが書き込むと続きます。取り消された承認や質問は戻りません。",
  "hiddenConversations.restored": "会話を元に戻しました。",
  "hiddenConversations.moved":
    "その間にこの会話の状態が変わりました。一覧をもう一度確認してください。",
  "hiddenConversations.sessionsChanged":
    "その間に、一緒に削除するセッションが変わりました。下の内容をもう一度確認してから進めてください。",

  "hiddenConversations.oneHint":
    "タイトルは会話の内容から作られるため、ここには表示しません。内容は監査閲覧で理由を入力して読みます。",
  "hiddenConversations.last": "最後のメッセージ",
  "hiddenConversations.sessionId": "セッション ID",
  "hiddenConversations.audit": "監査閲覧で読む",
  "hiddenConversations.together": "一緒に非表示にしたもの",

  "hiddenConversations.delete": "会話を削除",
  "hiddenConversations.deleteHint":
    "会話とセッションの内容をサーバーから実際に削除します。7日以内なら取り消せます。",
  "hiddenConversations.identity": "本人確認",
  "hiddenConversations.signIn": "再ログインして 7日後に削除",
  "hiddenConversations.signInHint":
    "会話を実際に削除するには、再ログインして本人であることを確認します。ログインするとすぐに削除が予約され、削除の時刻を確認して取り消せる画面が開きます。",
  "hiddenConversations.password": "現在のパスワード",
  "hiddenConversations.passwordHint":
    "会話を実際に削除するには、現在のパスワードで本人であることを確認します。",
  "hiddenConversations.passwordNeeded": "現在のパスワードを入力してください。",
  "hiddenConversations.passwordWrong":
    "パスワードが正しくありません。削除は予約していません。",
  "hiddenConversations.deleteReason.personal_data": "個人情報が含まれている",
  "hiddenConversations.deleteReason.secret": "秘密の値が含まれている",
  "hiddenConversations.deleteReason.requested":
    "本人または顧客から削除の依頼があった",
  "hiddenConversations.deleteReason.other": "その他",
  "hiddenConversations.unseenOne":
    "内容も、誰の会話かも表示しません。元に戻せるのはプライマリーオーナーだけです。",
  "hiddenConversations.seenOne":
    "タイトルは会話の内容から作られるため、ここには表示しません。内容は、プライマリーオーナーだけが監査閲覧で理由を入力して読めます。",
  "hiddenConversations.unseenDelete":
    "自分が閲覧できない会話です。内容も、誰の会話かも表示しません。ID が正しいか確認してください。",
  "hiddenConversations.lostSessionsUnseen":
    "ここから生まれたセッションの内容とファイル",
  "hiddenConversations.lostSessionsToo":
    "この会話から生まれたセッションは、自分が閲覧できないものも一緒に削除します。",
  "hiddenConversations.memory": "メモリ",
  "hiddenConversations.memoryDelete":
    "この会話で書いた、または直したメモリも削除",
  "hiddenConversations.memoryDeleteOn":
    "自分が閲覧できないメモリがあれば、一緒に削除します。ほかの会話や人が一緒に直した行も、行ごと削除します。",
  "hiddenConversations.memoryDeleteOnOwner":
    "ほかの会話や人が一緒に直した行も、行ごと削除します。",
  "hiddenConversations.memoryDeleteOff":
    "会話が削除されると、エージェントはこのメモリを再び使います。個人情報やシークレットがあっても、そのまま残ります。",
  "hiddenConversations.memoryBooked": "書いた、または直したメモリ",
  "hiddenConversations.memoryBookedOn": "会話と一緒に削除",
  "hiddenConversations.memoryBookedOff": "会話を削除した後に再び使う",
  "hiddenConversations.copied": "ほかの会話で新たに書かれた文章とメモリ",
  "hiddenConversations.copiedHint":
    "同じ内容でも、ほかの会話の返信やメモリに別に書かれていれば残ります。",
  "hiddenConversations.copiesStay": "一緒に非表示にしなかった複製セッション",
  "hiddenConversations.copiesStayHint":
    "ある場合はそのまま残ります。引き継いだ内容とファイルは、そのセッションに表示され続けます。",
  "hiddenConversations.unsettledUnseen":
    "閲覧できない会話のため、結果を確認できていない作業があるかどうかはお知らせできません。",
  "hiddenConversations.tellPrimary":
    "プライマリーオーナーも通知を受け取り、取り消せます。",
  "hiddenConversations.untoldPrimary":
    "プライマリーオーナーに Slack の通知は届きません。予約した削除はコンソールの「セッション管理 > 非表示の会話」で確認して取り消せることを、直接伝えてください。",
  "hiddenConversations.bookedBy": "削除を予約した人",
  "hiddenConversations.bookedWhy": "削除の理由",
  "hiddenConversations.bookedOnly":
    "取り消せるのは、予約した人とプライマリーオーナーだけです。",
  "hiddenConversations.lost": "削除されるもの",
  "hiddenConversations.lostWords": "会話の原文と要約",
  "hiddenConversations.lostWordsHint":
    "エージェントがいつ反応するかを判断した記録も一緒に削除します。",
  "hiddenConversations.lostSessions": "セッション {count}件の内容とファイル",
  "hiddenConversations.lostSessions.one": "セッション 1件の内容とファイル",
  "hiddenConversations.lostSessionsHint":
    "やり取りした内容、ツールの記録、成果物、添付ファイルです。",
  "hiddenConversations.lostKeeps":
    "セッションがあったという事実、費用、内容を含まない監査ログも残ります。",
  "hiddenConversations.outside": "すでに外へ書き出した写しは削除されません。",
  "hiddenConversations.outsideDoc": "削除しても残るもの",
  "hiddenConversations.when":
    "会話のメッセージは {at} に、セッションの内容とファイルはその後 1 日以内に削除します。{at} までは非表示のままで、いつでも取り消せます。削除後は元に戻せません。",
  "hiddenConversations.backupDeletes":
    "バックアップを復元しても、もう一度削除されます。",
  "hiddenConversations.backupReturns":
    "バックアップを復元すると、会話が戻ることがあります。そのときは、もう一度非表示にして削除してください。",
  "hiddenConversations.unsettled":
    "この会話には結果を確認できていない作業があります",
  "hiddenConversations.unsettledHint":
    "確認のために残してある作業領域のファイルも一緒に削除します。確認が必要なら、削除する前に済ませてください。",
  "hiddenConversations.deleteAction": "7日後に削除",
  "hiddenConversations.deleteTag": "{at} から削除",
  "hiddenConversations.releasedTag": "削除予約 解除済み",
  "hiddenConversations.released": "{at} に削除の予約が解除されました",
  "hiddenConversations.releasedHint":
    "会話は削除されず、非表示のままです。削除が必要なら、もう一度予約してください。",
  "hiddenConversations.deleting": "削除中",
  "hiddenConversations.booked": "{at} に会話のメッセージを削除します",
  "hiddenConversations.bookedHint":
    "セッションの内容とファイルはその後 1 日以内に削除します。{at} まで取り消せます。取り消すと非表示のまま残ります。",
  "hiddenConversations.deletingHint":
    "会話のメッセージを先に削除し、セッションの内容とファイルはその後 1 日以内に削除します。もう取り消せません。",
  "hiddenConversations.deleted": "{at} に削除しました",
  "hiddenConversations.undo": "削除を取り消す",
  "hiddenConversations.undoOf": "削除を取り消す: {id}",
  "hiddenConversations.undone":
    "削除を取り消しました。会話は非表示のままです。",
  "hiddenConversations.refusedTitle": "削除を予約していません",
  "hiddenConversations.refusedKept": "会話は非表示のままです。",
  "hiddenConversations.passwordFirst":
    "{provider} では本人確認ができません。パスワードを作成するリンクを、サーバーの運用者に依頼してください。作成して再ログインすると、この画面で削除できます。",
  "hiddenConversations.methodUnconfirmed":
    "使用中のログイン方法はまだ確認されていません。元の方法でログインし、連携を解除してからもう一度連携すると確認されます。それでも確認されない場合や元の方法が使えない場合は、サーバーでパスワードを再設定する必要があります。",
  "hiddenConversations.resetDoc": "サーバーでパスワードを再設定する方法",
  "hiddenConversations.domain":
    "再ログインしたアカウントのドメインはワークスペースで許可されていません。別のアカウントでログインした場合は、使用中のアカウントでやり直してください。",

  "hiddenConversations.ask": "非表示を依頼",
  "hiddenConversations.ask.title": "この会話を非表示にするよう依頼しますか？",
  "hiddenConversations.ask.seen":
    "オーナーに表示されるのは、自分の名前、依頼した時刻、理由だけです。会話の内容は表示されません。",
  "hiddenConversations.ask.then":
    "オーナーが非表示にすると、自分もコンソールで閲覧できなくなり、エージェントも読まなくなります。ここから生まれたセッションも非表示になり、実行中の作業は停止します。",
  "hiddenConversations.ask.slack":
    "Slack に書いたメッセージは残ります。必要なら Slack で自分で削除してください。",
  "hiddenConversations.ask.reason": "理由（任意）",
  "hiddenConversations.ask.noReason": "選択なし",
  "hiddenConversations.ask.ok": "依頼する",
  "hiddenConversations.ask.sent": "非表示を依頼しました · {at}",
  "hiddenConversations.ask.wait":
    "オーナーが非表示にするまではそのまま表示されます。非表示になったら Slack の DM でお知らせします。",
  "hiddenConversations.ask.undo": "依頼を取り消す",
  "hiddenConversations.ask.toast": "オーナーに依頼しました。",
  "hiddenConversations.ask.undone": "依頼を取り消しました。",
  "hiddenConversations.ask.moved": "その間にこの会話の状態が変わりました。",
  "hiddenConversations.gone.title": "オーナーが非表示にした会話です",
  "hiddenConversations.gone.body":
    "元に戻すまで閲覧できません。データはサーバーに残り、プライマリーオーナーだけが理由を入力して監査閲覧で読めます。",
  "hiddenConversations.gone.askAdmin":
    "再度見る必要がある場合は、オーナーにこのセッション ID を伝えてください。",
  "hiddenConversations.gone.askOwner":
    "再度見る必要がある場合は、プライマリーオーナーにこのセッション ID を伝えてください。",
  "hiddenConversations.gone.mineTitle": "依頼された会話を非表示にしました",
  "hiddenConversations.gone.mineBody":
    "{asked} に依頼され、{hidden} にオーナーが非表示にしました。コンソールでは閲覧できず、エージェントも読みません。データはサーバーに残り、プライマリーオーナーだけが理由を入力して監査閲覧で読めます。",
  "hiddenConversations.gone.mineSlack":
    "Slack に書いたメッセージは残っています。必要なら Slack で削除してください。",
  "hiddenConversations.gone.topic":
    "ここにあった会話はオーナーが非表示にしました。エージェントも読みません。",
  "hiddenConversations.gone.mineTopic":
    "依頼どおり、ここにあった会話をオーナーが非表示にしました（{at}）。エージェントも読みません。",
  "hiddenConversations.gone.deletingTitle": "削除中の会話です",
  "hiddenConversations.gone.deletingBody":
    "この会話の内容は削除中のため、元に戻せません。",
  "hiddenConversations.gone.deletingTopic":
    "ここにあった会話は削除中のため、元に戻せません。",
  "hiddenConversations.gone.deletedTitle": "削除された会話です",
  "hiddenConversations.gone.deletedBody":
    "この会話の内容は削除されたため、元に戻せません。",
  "hiddenConversations.gone.deletedTopic":
    "ここにあった会話は削除されたため、元に戻せません。",
};

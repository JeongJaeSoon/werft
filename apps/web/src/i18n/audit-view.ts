/**
 * Audit log > Audit view: the primary owner reads another person's private
 * conversations and sessions after giving a reason.
 */
export const auditViewKo = {
  // The screen's name, in the tab and the title.
  "auditView.name": "감사 보기",
  "auditView.tabs": "감사 화면",
  "auditView.tab.log": "기록",
  "auditView.description":
    "사유를 남기고 다른 사람의 개인·비공개 대화와 비공개 세션을 읽습니다. 읽기만 하고, 읽은 일은 감사 기록에 남습니다. 프라이머리 오너에게만 보이는 화면입니다.",
  "auditView.onlyPrimary": "프라이머리 오너만 볼 수 있습니다.",
  "auditView.onlyPrimaryNamed":
    "프라이머리 오너만 볼 수 있습니다. 이 워크스페이스의 프라이머리 오너는 {name} 님입니다.",
  "auditView.find": "사람 찾기",
  "auditView.findHint":
    "읽을 대화나 세션의 주인을 고릅니다. 글의 내용으로는 찾을 수 없습니다.",
  "auditView.pick": "대상 보기",
  "auditView.noMembers": "찾는 사람이 없습니다.",
  "auditView.other": "다른 사람 찾기",
  "auditView.targets": "대상",
  "auditView.targetsHint":
    "{name} 님의 개인 대화, 비공개 채널 대화, 공유 범위 밖 세션, 숨긴 대화입니다. 제목과 글은 여기에 나오지 않습니다.",
  "auditView.none": "이 사람에게는 열람할 비공개 대화가 없습니다.",
  "auditView.kind.dm": "개인 대화",
  "auditView.kind.channel": "비공개 채널 대화",
  "auditView.kind.session": "세션",
  "auditView.column.kind": "종류",
  "auditView.column.agent": "에이전트",
  "auditView.column.last": "마지막 활동",
  "auditView.column.status": "상태",
  "auditView.frozen": "얼림",
  "auditView.rowHidden": "숨김",
  "auditView.deleteOf": "{kind} 삭제",
  "auditView.read": "열람",
  "auditView.readOf": "{kind} 열람",
  "auditView.more": "더 보기",
  "auditView.reason.title": "열람 사유",
  "auditView.reason.lead":
    "셋을 모두 적어야 열람할 수 있습니다. 이 열람은 감사 기록에 남습니다.",
  "auditView.reason.kind": "종류",
  "auditView.reason.kindPick": "종류 고르기",
  "auditView.reason.text": "사유",
  "auditView.reason.textHint": "1,000자까지.",
  "auditView.reason.reference": "관련 문서 번호",
  "auditView.reason.referenceHint": "티켓이나 문서의 번호입니다. 200자까지.",
  "auditView.category.security_incident": "보안 사고",
  "auditView.category.legal_request": "법무 요청",
  "auditView.category.subject_request": "당사자 요청",
  "auditView.category.incident_support": "장애 지원",
  "auditView.category.other": "기타",
  "auditView.reading": "감사 보기 중",
  "auditView.readingHint": "읽기만 합니다. 이 열람은 감사 기록에 남았습니다.",
  "auditView.end": "열람 끝내기",
  "auditView.empty": "남은 글이 없습니다.",
  "auditView.title": "제목",
  "auditView.untitled": "제목 없음",
  "auditView.instruction": "지시",
  "auditView.author.guest": "게스트",
  "auditView.author.external": "다른 회사",
  "auditView.author.unconfirmed": "소속을 확인하지 못함",
  "auditView.answer": "에이전트 답변",
  "auditView.answerNote":
    "답에는 실패한 시도와 턴이 끝난 뒤에 쓴 글도 들어 있어, 사용자에게 나간 답과 다를 수 있습니다.",
  "auditView.answerArchived": "보관소로 옮겨져 여기서는 볼 수 없습니다.",
  "auditView.noAnswer": "이 턴에서 쓴 답이 없습니다.",
  "auditView.deletedNote":
    "Slack에서는 지워졌습니다. 세션 기록에 남은 글이고, 감사 보기에서만 보입니다.",
  "auditView.hidden": "설정으로 가려짐",
  "auditView.noAccess":
    "사람이 Slack에 쓴 글은 저장하지 않아 지금은 읽을 수 없습니다",
  "auditView.cleaned": "남아 있던 글이 정리되었습니다",
  "auditView.openSlack": "Slack에서 열기",
  "auditView.newTab": "새 탭에서 열림",
  "auditView.tools": "도구 호출",
  "auditView.toolCount": "{name} {count}번",
  "auditView.toolOpen": "도구 호출 내용 보기",
  "auditView.toolRecorded": "내용을 열면 감사 기록에 남습니다.",
  "auditView.toolInput": "입력",
  "auditView.toolResult": "결과",
  "auditView.toolFailed": "결과 (오류)",
  "auditView.toolNotRun": "실행하지 않음",
  "auditView.toolPersonal": "개인 연결로 받은 결과라 보이지 않습니다.",
  "auditView.toolMayHold":
    "개인 연결로 받은 자료가 들어 있을 수 있어 가렸습니다.",
  "auditView.toolUnrecorded":
    "어느 연결로 받은 결과인지 기록이 없어 보이지 않습니다.",
  "auditView.toolWithheld":
    "Slack에서 지운 지시의 턴이라 도구 이름만 보입니다.",
  "auditView.toolLost":
    "서버의 파일 저장소가 이 턴의 도구 호출이 들었을 수 있는 파일을 잃었습니다. 되살릴 수 없습니다.",
  "auditView.toolTruncated": "내용이 많아 뒤의 호출은 보이지 않습니다.",
  "auditView.opened": "연결된 세션",
  "auditView.settings": "감사 설정",
  "auditView.slackHint":
    "끄면 사람이 Slack에 쓴 글의 자리에 “설정으로 가려짐”과 Slack 링크만 나옵니다. 웹에서 쓴 글, 에이전트 답변, 세션 기록의 나머지는 그대로 보입니다. 에이전트 답변이 원문을 옮겨 적은 부분은 가려지지 않습니다. 프라이머리 오너만 바꾸고, 바꾼 일은 감사 기록에 남습니다.",
  "auditView.slackOffTitle": "Slack 원문을 가릴까요?",
  "auditView.slackOffBody":
    "비공개 대화를 열람할 때 사람이 Slack에 쓴 글이 “설정으로 가려짐”으로 나옵니다. Slack에서 읽어 오지도 않습니다. 저장하면 바로 적용되고, 바꾼 일은 감사 기록에 남습니다.",
  "auditView.slackOff": "가리기",
  "auditView.slackOnTitle": "Slack 원문을 보일까요?",
  "auditView.slackOnBody":
    "비공개 대화를 열람할 때 사람이 Slack에 쓴 글을 그때 Slack에서 읽어 보입니다. 바꾼 일은 감사 기록에 남습니다.",
  "auditView.slackOn": "보이기",
} as const;

export const auditViewEn = {
  "auditView.name": "Audit view",
  "auditView.tabs": "Audit screens",
  "auditView.tab.log": "Log",
  "auditView.description":
    "Read another person's direct and private conversations and private sessions after giving a reason. Read-only, and each read is kept in the audit log. Only the primary owner sees this screen.",
  "auditView.onlyPrimary": "Only the primary owner can see this.",
  "auditView.onlyPrimaryNamed":
    "Only the primary owner can see this. This workspace's primary owner is {name}.",
  "auditView.find": "Find a person",
  "auditView.findHint":
    "Pick whose conversations or sessions to read. There is no search by content.",
  "auditView.pick": "View targets",
  "auditView.noMembers": "No one matches.",
  "auditView.other": "Find someone else",
  "auditView.targets": "Targets",
  "auditView.targetsHint":
    "{name}'s direct conversations, private-channel conversations, sessions outside their sharing and hidden conversations. No titles or text appear here.",
  "auditView.none": "This person has no private chats to review.",
  "auditView.kind.dm": "Direct conversation",
  "auditView.kind.channel": "Private-channel conversation",
  "auditView.kind.session": "Session",
  "auditView.column.kind": "Kind",
  "auditView.column.agent": "Agent",
  "auditView.column.last": "Last activity",
  "auditView.column.status": "Status",
  "auditView.frozen": "Frozen",
  "auditView.rowHidden": "Hidden",
  "auditView.deleteOf": "Delete {kind}",
  "auditView.read": "Read",
  "auditView.readOf": "Read {kind}",
  "auditView.more": "Show more",
  "auditView.reason.title": "Reason for this read",
  "auditView.reason.lead":
    "All three are required. This read is kept in the audit log.",
  "auditView.reason.kind": "Kind",
  "auditView.reason.kindPick": "Choose a kind",
  "auditView.reason.text": "Reason",
  "auditView.reason.textHint": "Up to 1,000 characters.",
  "auditView.reason.reference": "Reference number",
  "auditView.reason.referenceHint":
    "A ticket or document number. Up to 200 characters.",
  "auditView.category.security_incident": "Security incident",
  "auditView.category.legal_request": "Legal request",
  "auditView.category.subject_request": "Request from the person",
  "auditView.category.incident_support": "Incident support",
  "auditView.category.other": "Other",
  "auditView.reading": "Audit view in progress",
  "auditView.readingHint": "Read-only. This read is in the audit log.",
  "auditView.end": "End read",
  "auditView.empty": "Nothing is left to show.",
  "auditView.title": "Title",
  "auditView.untitled": "Untitled",
  "auditView.instruction": "Instruction",
  "auditView.author.guest": "Guest",
  "auditView.author.external": "Another company",
  "auditView.author.unconfirmed": "Company could not be checked",
  "auditView.answer": "Agent's answer",
  "auditView.answerNote":
    "Answers include text from failed attempts and text written after a turn ended, so they can differ from the reply people received.",
  "auditView.answerArchived": "Moved to the archive. It cannot be read here.",
  "auditView.noAnswer": "The agent wrote no answer in this turn.",
  "auditView.deletedNote":
    "Deleted in Slack. This is the copy kept in the session record, shown in Audit view only.",
  "auditView.hidden": "Hidden by a setting",
  "auditView.noAccess":
    "What a person wrote in Slack is not stored, so it cannot be read now",
  "auditView.cleaned": "The kept text has been cleaned up",
  "auditView.openSlack": "Open in Slack",
  "auditView.newTab": "opens in a new tab",
  "auditView.tools": "Tool calls",
  "auditView.toolCount": "{name} × {count}",
  "auditView.toolOpen": "Show what the tool calls hold",
  "auditView.toolRecorded": "Opening them is recorded in the audit log.",
  "auditView.toolInput": "Input",
  "auditView.toolResult": "Result",
  "auditView.toolFailed": "Result (error)",
  "auditView.toolNotRun": "Did not run",
  "auditView.toolPersonal":
    "Not shown, because it came through a person's own connection.",
  "auditView.toolMayHold":
    "Hidden, because it may hold what came through a person's own connection.",
  "auditView.toolUnrecorded":
    "Not shown, because there is no record of which connection it came through.",
  "auditView.toolWithheld":
    "The instruction of this turn was deleted in Slack, so only tool names show.",
  "auditView.toolLost":
    "The server's file storage lost a file that this turn's tool calls may have been in. It cannot be brought back.",
  "auditView.toolTruncated":
    "There is too much to show. Later calls are left out.",
  "auditView.opened": "Related sessions",
  "auditView.settings": "Audit settings",
  "auditView.slackHint":
    "When off, what a person wrote in Slack shows only “Hidden by a setting” and a Slack link. Text written on the web, agent answers and the rest of a session record still show. Parts of the original that an agent's answer quotes are not hidden. Only the primary owner changes this, and each change is kept in the audit log.",
  "auditView.slackOffTitle": "Hide Slack originals?",
  "auditView.slackOffBody":
    "During a private chat review, what people wrote in Slack reads “Hidden by a setting”. It is not fetched from Slack either. It applies as soon as it is saved, and the change is kept in the audit log.",
  "auditView.slackOff": "Hide",
  "auditView.slackOnTitle": "Show Slack originals?",
  "auditView.slackOnBody":
    "During a private chat review, what people wrote in Slack is fetched from Slack and shown. The change is kept in the audit log.",
  "auditView.slackOn": "Show",
} as const;

export const auditViewJa = {
  "auditView.name": "監査閲覧",
  "auditView.tabs": "監査の画面",
  "auditView.tab.log": "記録",
  "auditView.description":
    "理由を残して、ほかの人の個人・非公開の会話と非公開セッションを読みます。読み取りのみで、読んだことは監査ログに残ります。プライマリーオーナーにのみ表示される画面です。",
  "auditView.onlyPrimary": "プライマリーオーナーのみ表示できます。",
  "auditView.onlyPrimaryNamed":
    "プライマリーオーナーのみ表示できます。このワークスペースのプライマリーオーナーは {name} さんです。",
  "auditView.find": "メンバーを探す",
  "auditView.findHint":
    "読む会話やセッションの持ち主を選びます。本文では検索できません。",
  "auditView.pick": "対象を表示",
  "auditView.noMembers": "該当するメンバーがいません。",
  "auditView.other": "ほかの人を探す",
  "auditView.targets": "対象",
  "auditView.targetsHint":
    "{name} さんの1対1の会話、非公開チャンネルの会話、共有範囲外のセッション、非表示の会話です。タイトルと本文はここには表示されません。",
  "auditView.none": "この人には、閲覧できる非公開の会話がありません。",
  "auditView.kind.dm": "1対1の会話",
  "auditView.kind.channel": "非公開チャンネルの会話",
  "auditView.kind.session": "セッション",
  "auditView.column.kind": "種類",
  "auditView.column.agent": "エージェント",
  "auditView.column.last": "最後の活動",
  "auditView.column.status": "状態",
  "auditView.frozen": "凍結",
  "auditView.rowHidden": "非表示",
  "auditView.deleteOf": "{kind} を削除",
  "auditView.read": "閲覧",
  "auditView.readOf": "{kind} を閲覧",
  "auditView.more": "さらに表示",
  "auditView.reason.title": "閲覧の理由",
  "auditView.reason.lead":
    "3つすべての入力が必要です。この閲覧は監査ログに残ります。",
  "auditView.reason.kind": "種類",
  "auditView.reason.kindPick": "種類を選択",
  "auditView.reason.text": "理由",
  "auditView.reason.textHint": "1,000 文字まで。",
  "auditView.reason.reference": "参照番号",
  "auditView.reason.referenceHint": "チケットや文書の番号です。200 文字まで。",
  "auditView.category.security_incident": "セキュリティ事故",
  "auditView.category.legal_request": "法務からの依頼",
  "auditView.category.subject_request": "本人からの依頼",
  "auditView.category.incident_support": "障害対応の支援",
  "auditView.category.other": "その他",
  "auditView.reading": "監査閲覧中",
  "auditView.readingHint":
    "読み取りのみです。この閲覧は監査ログに記録されました。",
  "auditView.end": "閲覧を終了",
  "auditView.empty": "表示できる内容は残っていません。",
  "auditView.title": "タイトル",
  "auditView.untitled": "無題",
  "auditView.instruction": "指示",
  "auditView.author.guest": "ゲスト",
  "auditView.author.external": "他社",
  "auditView.author.unconfirmed": "所属を確認できませんでした",
  "auditView.answer": "エージェントの回答",
  "auditView.answerNote":
    "回答には失敗した試行の文章やターン終了後に書かれた文章も含まれるため、利用者に届いた回答と異なることがあります。",
  "auditView.answerArchived":
    "アーカイブに移されたため、ここでは表示できません。",
  "auditView.noAnswer": "このターンで書かれた回答はありません。",
  "auditView.deletedNote":
    "Slack では削除されています。セッション記録に残った文面で、監査閲覧でのみ表示されます。",
  "auditView.hidden": "設定により非表示",
  "auditView.noAccess":
    "人が Slack に書いた文面は保存していないため、今は読めません",
  "auditView.cleaned": "残っていた文面は整理されました",
  "auditView.openSlack": "Slack で開く",
  "auditView.newTab": "新しいタブで開きます",
  "auditView.tools": "ツール呼び出し",
  "auditView.toolCount": "{name} {count} 回",
  "auditView.toolOpen": "ツール呼び出しの内容を表示",
  "auditView.toolRecorded": "開くと監査ログに記録されます。",
  "auditView.toolInput": "入力",
  "auditView.toolResult": "結果",
  "auditView.toolFailed": "結果（エラー）",
  "auditView.toolNotRun": "実行されていません",
  "auditView.toolPersonal": "個人の接続で受け取った結果のため表示されません。",
  "auditView.toolMayHold":
    "個人の接続で受け取った内容が含まれている可能性があるため、隠しています。",
  "auditView.toolUnrecorded":
    "どの接続で受け取った結果か記録がないため表示されません。",
  "auditView.toolWithheld":
    "Slack で指示が削除されたターンのため、ツール名だけを表示します。",
  "auditView.toolLost":
    "サーバーのファイルストレージが、このターンのツール呼び出しが入っていた可能性のあるファイルを失いました。元に戻せません。",
  "auditView.toolTruncated": "内容が多いため、後の呼び出しは表示されません。",
  "auditView.opened": "関連セッション",
  "auditView.settings": "監査の設定",
  "auditView.slackHint":
    "オフにすると、人が Slack に書いた文面の場所には「設定により非表示」と Slack へのリンクのみが表示されます。Web で書いた文面、エージェントの回答、セッション記録のその他はそのまま表示されます。エージェントの回答が原文を引用した部分は非表示になりません。プライマリーオーナーのみが変更でき、変更は監査ログに残ります。",
  "auditView.slackOffTitle": "Slack の原文を非表示にしますか？",
  "auditView.slackOffBody":
    "非公開会話の閲覧時に、人が Slack に書いた文面は「設定により非表示」と表示されます。Slack からの読み込みも行いません。保存するとすぐに適用され、変更は監査ログに残ります。",
  "auditView.slackOff": "非表示にする",
  "auditView.slackOnTitle": "Slack の原文を表示しますか？",
  "auditView.slackOnBody":
    "非公開会話の閲覧時に、人が Slack に書いた文面をその都度 Slack から読み込んで表示します。変更は監査ログに残ります。",
  "auditView.slackOn": "表示する",
} as const;

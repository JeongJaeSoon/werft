/**
 * A session that stopped before its first answer or with its conversation
 * hidden, and what a closed one was doing outside that nobody could confirm.
 */
export const sessionStoppedKo = {
  "session.stopped.title": "답하기 전에 멈췄습니다",
  "session.stopped.reason.not_started":
    "에이전트가 일을 시작하기 전에 멈췄습니다.",
  "session.stopped.reason.outcome_unknown":
    "첫 답을 하기 전에 연결이 끊겼습니다.",
  "session.stopped.reason.failed": "첫 답을 만들다가 오류가 났습니다.",
  "session.stopped.outside":
    "그 전에 바깥에 한 일이 있는지는 확인하지 못했습니다.",
  "session.stopped.how":
    "저장된 것이 없어 이어 갈 수 없고, 새 문맥에서 처음부터 시작할 수 있습니다.",
  "session.stopped.reader": "대화할 수 있는 사람이 다시 시작할 수 있습니다.",
  "session.stopped.start": "새 문맥으로 시작",
  "session.stopped.filled.outside":
    "앞의 시도가 바깥에 한 일이 있는지는 확인하지 못했습니다.",
  "session.stopped.filled":
    "첫 요청을 아래 입력창에 채웠습니다. 고칠 것이 있으면 고친 뒤 보내세요. 보내야 시작합니다.",
  "session.event.startedOver":
    "새 문맥으로 시작함. 앞의 시도는 답하기 전에 끊겼습니다.",
  "session.fromSave.goesOn":
    "마지막으로 저장한 {savedAt}부터 이어 갑니다. 그 뒤에 바꾼 파일은 남아 있지 않습니다. GitHub에 올려 둔 것이 있으면 그대로 있습니다.",
  "session.fromSave.push":
    "{branch} 브랜치를 GitHub에 올리던 중에 끊겼고, 올라갔는지 확인하지 못했습니다.",
  "session.fromSave.tool":
    "{server}의 {tool} 도구를 쓰던 중에 끊겼고, 그 일이 됐는지 확인하지 못했습니다.",
  "session.fromSave.other":
    "바깥에 요청을 보내던 중에 끊겼고, 그 요청이 반영됐는지 확인하지 못했습니다.",
  "session.fromSave.waits":
    "말을 보내면 마지막으로 저장한 {savedAt}부터 이어 갑니다. 그 뒤에 바꾼 파일은 남아 있지 않습니다.",
  "session.fromSave.waits.reader":
    "대화할 수 있는 사람이 말을 보내면 마지막으로 저장한 {savedAt}부터 이어 갑니다. 그 뒤에 바꾼 파일은 남아 있지 않습니다.",
  "session.waitsForSave":
    "보낸 말은 받아 두었습니다. 앞서 한 작업을 아직 저장하지 못해서 기다리고 있고, 저장되면 바로 시작합니다.",
  "session.waitsForSave.restart":
    "기다리지 않으려면 위쪽 메뉴(⋯)의 [{restart}]을 누르세요. 마지막으로 저장한 뒤에 한 일은 사라질 수 있고, 앞 대화와 기다리던 말도 이어받지 않습니다.",
  "session.waitsForSave.stuck":
    "보낸 말은 받아 두었지만, 앞서 한 작업을 저장하지 못해서 시작하지 못하고 있습니다. 기다려도 저장되지 않습니다.",
  "session.waitsForSave.stuck.restart":
    "계속하려면 위쪽 메뉴(⋯)의 [{restart}]을 누르세요. 마지막으로 저장한 뒤에 한 일은 사라질 수 있고, 앞 대화와 기다리던 말도 이어받지 않습니다.",
  "session.waitsForSave.stuck.reader":
    "이 작업을 멈출 수 있는 사람이 새로 시작해야 계속할 수 있습니다.",
  "session.restartLoses":
    "저장하지 못한 작업이 있습니다. 새로 시작하면 마지막으로 저장한 뒤에 한 일은 사라질 수 있습니다.",
  "session.event.continuedFromSave": "{savedAt}에 저장한 때부터 이어 감",
  "session.event.pullRequestFound": "PR을 열었습니다: #{number}",
  "session.composer.closed": "종료된 세션에는 더 쓸 수 없습니다.",
  "session.composer.unopened":
    "위에서 하나를 고르면 메시지를 보낼 수 있습니다.",
  "session.unopened.title": "저장한 작업 공간을 열지 못했습니다",
  "session.unopened.repository":
    "저장소에 접근할 수 없습니다. 바꾼 파일은 저장본에 그대로 있습니다.",
  "session.unopened.attached":
    "이 세션에 붙인 저장소 {repository}에 접근할 수 없습니다. 바꾼 파일은 저장본에 그대로 있습니다.",
  "session.unopened.image":
    "지금 설치된 작업 이미지가 이 저장본을 열 수 없습니다. 저장본은 그대로 있습니다.",
  "session.unopened.other":
    "{count}번 열어 봤지만 되지 않았습니다. 자세한 까닭은 서버 기록에 있습니다.",
  "session.unopened.reader": "대화할 수 있는 사람이 이어 갈 방법을 고릅니다.",
  "session.decideBy": "{at}까지 정하지 않으면 종료됩니다.",
  "session.unconfirmed":
    "종료할 때 하던 일이 끝났는지 확인하지 못했습니다: {work}. 이미 반영됐을 수 있고, 에이전트가 다시 하지는 않습니다.",
  "session.unconfirmed.unnamed":
    "종료할 때 하던 일이 끝났는지 확인하지 못했습니다. 이미 반영됐을 수 있고, 에이전트가 다시 하지는 않습니다.",
  "session.unconfirmed.push": "GitHub {repo}에 브랜치 {branch} 올리기",
  "session.unconfirmed.tool": "MCP 서버 {server}의 {tool}",
  "session.pending.closedConversationHidden": "오너가 대화를 숨겨 취소됨",
  "session.event.conversationHidden":
    "오너가 이 대화를 숨겨 작업을 멈췄습니다. 글을 쓰면 이어집니다.",
};

export const sessionStoppedEn: Record<keyof typeof sessionStoppedKo, string> = {
  "session.stopped.title": "It stopped before answering",
  "session.stopped.reason.not_started": "It stopped before the agent began.",
  "session.stopped.reason.outcome_unknown":
    "The connection dropped before the first answer.",
  "session.stopped.reason.failed":
    "An error ended the work on the first answer.",
  "session.stopped.outside":
    "Whether it had already done something outside is not known.",
  "session.stopped.how":
    "Nothing was saved to go on from. You can start from the beginning in a new context.",
  "session.stopped.reader":
    "Someone who can write in this session can start it again.",
  "session.stopped.start": "Start in a new context",
  "session.stopped.filled.outside":
    "Whether the earlier attempt did anything outside is not known.",
  "session.stopped.filled":
    "Your first request is in the box below. Change it if you like, then send it. Nothing starts until you do.",
  "session.event.startedOver":
    "Started in a new context. The earlier attempt was cut off before it answered.",
  "session.fromSave.goesOn":
    "It goes on from the last save at {savedAt}. The files changed after that are gone. Anything already pushed to GitHub is still there.",
  "session.fromSave.push":
    "It was cut off while pushing the branch {branch} to GitHub, and we could not confirm whether the push went through.",
  "session.fromSave.tool":
    "It was cut off while using {tool} on {server}, and we could not confirm whether that work was done.",
  "session.fromSave.other":
    "It was cut off while sending a request outside, and we could not confirm whether it took effect.",
  "session.fromSave.waits":
    "Send a message and it goes on from the last save at {savedAt}. The files changed after that are gone.",
  "session.fromSave.waits.reader":
    "Once someone who can write in this session sends a message, it goes on from the last save at {savedAt}. The files changed after that are gone.",
  "session.waitsForSave":
    "Your message was received. It is waiting because the work before it is not saved yet, and it starts as soon as that is saved.",
  "session.waitsForSave.restart":
    "To go on without waiting, press [{restart}] in the menu (⋯) at the top. What was done after the last save may then be lost, and neither the conversation so far nor waiting messages are carried over.",
  "session.waitsForSave.stuck":
    "Your message was received, but it can't start because the work before it can't be saved. Waiting won't get it saved.",
  "session.waitsForSave.stuck.restart":
    "To go on, press [{restart}] in the menu (⋯) at the top. What was done after the last save may then be lost, and neither the conversation so far nor waiting messages are carried over.",
  "session.waitsForSave.stuck.reader":
    "To go on, someone who can stop this work has to start it over.",
  "session.restartLoses":
    "Some work is not saved. If you start over, what was done after the last save may be lost.",
  "session.event.continuedFromSave": "Went on from the save at {savedAt}",
  "session.event.pullRequestFound": "Opened a pull request: #{number}",
  "session.composer.closed": "You cannot write in a session that has ended.",
  "session.composer.unopened": "Choose one above to send messages again.",
  "session.unopened.title": "The saved workspace could not be opened",
  "session.unopened.repository":
    "Its repository cannot be reached. The changed files are still in the save.",
  "session.unopened.attached":
    "{repository}, a repository attached to it, cannot be reached. The changed files are still in the save.",
  "session.unopened.image":
    "The worker images installed now cannot open this save. The save is still there.",
  "session.unopened.other":
    "Opening it failed after {count} tries. The server log says why.",
  "session.unopened.reader":
    "Someone who can write in this session chooses how it goes on.",
  "session.decideBy": "It ends unless someone decides by {at}.",
  "session.unconfirmed":
    "We could not confirm whether this finished before the session ended: {work}. It may already have taken effect, and the agent will not do it again.",
  "session.unconfirmed.unnamed":
    "We could not confirm whether the work in progress finished before the session ended. It may already have taken effect, and the agent will not do it again.",
  "session.unconfirmed.push": "pushing branch {branch} to {repo} on GitHub",
  "session.unconfirmed.tool": "{tool} on the MCP server {server}",
  "session.pending.closedConversationHidden":
    "Cancelled because an owner hid the conversation",
  "session.event.conversationHidden":
    "This work stopped because an owner hid the conversation. Write a message to go on.",
};

export const sessionStoppedJa: Record<keyof typeof sessionStoppedKo, string> = {
  "session.stopped.title": "返答する前に止まりました",
  "session.stopped.reason.not_started":
    "エージェントが作業を始める前に止まりました。",
  "session.stopped.reason.outcome_unknown":
    "最初の返答の前に接続が切れました。",
  "session.stopped.reason.failed": "最初の返答を作成中にエラーが発生しました。",
  "session.stopped.outside":
    "それまでに外部で何か行ったかどうかは確認できていません。",
  "session.stopped.how":
    "保存されたものがないため続きからは再開できません。新しいコンテキストで最初から始められます。",
  "session.stopped.reader":
    "このセッションで会話できる人が、もう一度始められます。",
  "session.stopped.start": "新しいコンテキストで開始",
  "session.stopped.filled.outside":
    "前回の試みが外部で何か行ったかどうかは確認できていません。",
  "session.stopped.filled":
    "最初の依頼を下の入力欄に入れました。必要なら直して送信してください。送信するまで始まりません。",
  "session.event.startedOver":
    "新しいコンテキストで開始しました。前回の試みは返答する前に中断されました。",
  "session.fromSave.goesOn":
    "最後に保存した {savedAt} から続けます。その後に変更したファイルは残っていません。GitHub にプッシュ済みのものがあれば、そのまま残っています。",
  "session.fromSave.push":
    "ブランチ {branch} を GitHub にプッシュしている途中で途切れ、プッシュできたかどうか確認できませんでした。",
  "session.fromSave.tool":
    "{server} の {tool} ツールを使っている途中で途切れ、その作業が終わったかどうか確認できませんでした。",
  "session.fromSave.other":
    "外部にリクエストを送っている途中で途切れ、そのリクエストが反映されたかどうか確認できませんでした。",
  "session.fromSave.waits":
    "メッセージを送ると、最後に保存した {savedAt} から続けます。その後に変更したファイルは残っていません。",
  "session.fromSave.waits.reader":
    "このセッションで会話できる人がメッセージを送ると、最後に保存した {savedAt} から続けます。その後に変更したファイルは残っていません。",
  "session.waitsForSave":
    "送ったメッセージは受け取りました。これまでの作業をまだ保存できていないため待っています。保存でき次第、すぐに始めます。",
  "session.waitsForSave.restart":
    "待たずに進めるには、上のメニュー（⋯）の [{restart}] を押してください。最後に保存した後の作業は失われる可能性があり、これまでの会話と待っていたメッセージも引き継ぎません。",
  "session.waitsForSave.stuck":
    "送ったメッセージは受け取りましたが、これまでの作業を保存できないため、始められていません。待っても保存されません。",
  "session.waitsForSave.stuck.restart":
    "続けるには、上のメニュー（⋯）の [{restart}] を押してください。最後に保存した後の作業は失われる可能性があり、これまでの会話と待っていたメッセージも引き継ぎません。",
  "session.waitsForSave.stuck.reader":
    "続けるには、この作業を止められる人が最初からやり直す必要があります。",
  "session.restartLoses":
    "保存できていない作業があります。最初からやり直すと、最後に保存した後の作業は失われる可能性があります。",
  "session.event.continuedFromSave": "{savedAt} に保存した時点から続行",
  "session.event.pullRequestFound": "PR を開きました: #{number}",
  "session.composer.closed": "終了したセッションには書き込めません。",
  "session.composer.unopened": "上のいずれかを選ぶとメッセージを送れます。",
  "session.unopened.title": "保存した作業スペースを開けませんでした",
  "session.unopened.repository":
    "リポジトリにアクセスできません。変更したファイルは保存したものに残っています。",
  "session.unopened.attached":
    "このセッションに追加したリポジトリ {repository} にアクセスできません。変更したファイルは保存したものに残っています。",
  "session.unopened.image":
    "今インストールされている作業イメージでは、この保存を開けません。保存したものは残っています。",
  "session.unopened.other":
    "{count} 回試しましたが開けませんでした。詳しい理由はサーバーの記録にあります。",
  "session.unopened.reader":
    "このセッションで会話できる人が、続け方を選びます。",
  "session.decideBy": "{at} までに決めないと終了します。",
  "session.unconfirmed":
    "終了したときに進行中だった作業が終わったか確認できませんでした: {work}。すでに反映されている可能性があり、エージェントがやり直すことはありません。",
  "session.unconfirmed.unnamed":
    "終了したときに進行中だった作業が終わったか確認できませんでした。すでに反映されている可能性があり、エージェントがやり直すことはありません。",
  "session.unconfirmed.push":
    "ブランチ {branch} を GitHub の {repo} にプッシュする作業",
  "session.unconfirmed.tool": "MCP サーバー {server} の {tool}",
  "session.pending.closedConversationHidden":
    "オーナーが会話を非表示にしたため取り消し",
  "session.event.conversationHidden":
    "オーナーがこの会話を非表示にしたため、作業を停止しました。メッセージを書くと続きます。",
};

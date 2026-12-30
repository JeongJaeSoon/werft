export const workspaceGeneralKo = {
  "workspace.sections": "이 쪽의 구역",
  "workspace.rename.action": "변경",
  "workspace.rename.title": "워크스페이스 이름 변경",
  "workspace.rename.hint":
    "콘솔에 보이는 이름만 바뀝니다. 워크스페이스 ID와 이미 만든 Slack 앱의 이름은 그대로입니다.",
  "workspace.rename.save": "저장",
  "workspace.rename.saving": "저장 중",
  "workspace.rename.done": "워크스페이스 이름을 바꿨습니다: {name}",
  "workspace.rename.stale":
    "다른 사람이 먼저 이름을 바꿔 저장하지 않았습니다. 지금 이름은 {name}입니다. 그래도 바꾸려면 다시 저장하세요.",
  "workspace.rename.invalid":
    "저장하지 않았습니다. 이름은 120자까지, 보이는 글자가 있는 한 줄이어야 합니다. 보이지 않는 글자나 글 방향을 바꾸는 문자는 쓸 수 없습니다.",
  "workspace.estop.row": "모든 에이전트 긴급 정지",
  "workspace.estop.rowHint":
    "모든 에이전트가 하던 일을 바로 멈춥니다. 다시 켤 수 있습니다.",
  "workspace.estop.stopped": "모든 에이전트가 긴급 정지됨",
  "workspace.estop.stoppedHint":
    "다시 켤 때까지 워크스페이스가 새 일을 받지 않습니다. 누가 왜 멈췄는지는 감사 기록에 있습니다.",
  "workspace.estop.what":
    "모든 에이전트의 세션과 대화를 그 자리에서 멈춥니다. 저장본이 있는 세션은 일시 정지되고, 기다리던 승인과 질문, 아직 보내지 않은 게시물은 취소됩니다.",
  "workspace.estop.new":
    "다시 켤 때까지 콘솔, API, Slack에서 새 세션과 대화, 새 글을 받지 않고, 세션이 바깥으로 보내는 요청도 막습니다.",
  "workspace.estop.undo":
    "다시 켜도 멈춘 세션은 저절로 이어지지 않습니다. 세션을 제어할 수 있는 사람이 [다시 시작]으로 이어 갑니다. 바깥에 이미 한 일(push 등)은 되돌리지 않습니다.",
  "workspace.estop.done":
    "모든 에이전트를 긴급 정지했습니다. 세션 {sessions}개와 턴 {turns}개를 멈추고, 보내지 않은 게시물 {posts}개를 취소했습니다.",
  "workspace.estop.already": "이미 긴급 정지되어 있습니다.",
  "workspace.estop.resumeTitle": "모든 에이전트 다시 켜기",
  "workspace.estop.resumeBody":
    "다시 켜면 새 세션과 대화를 다시 받습니다. 일시 정지된 세션은 저절로 이어지지 않으니, 세션을 제어할 수 있는 사람이 [다시 시작]으로 이어 가야 합니다. 따로 긴급 정지한 에이전트는 멈춘 채로 있습니다.",
  "workspace.estop.resumed": "다시 켰습니다. 새 세션과 대화를 다시 받습니다.",
  "workspace.transfer.row": "프라이머리 오너 넘기기",
  "workspace.transfer.rowHint":
    "다른 오너에게 프라이머리 오너를 넘깁니다. 넘긴 뒤 나는 오너로 남습니다.",
  "workspace.transfer.action": "넘기기",
  "workspace.transfer.pending": "넘기는 중",
  "workspace.transfer.now":
    "바로 넘어갑니다. 받는 사람의 수락을 기다리지 않고, 받는 사람에게 알립니다.",
  "workspace.transfer.after":
    "넘긴 뒤 나는 오너로 남습니다. 감사 보기, 기록 설정, 로그인 수단은 새 프라이머리 오너만 다룹니다.",
  "workspace.transfer.undo":
    "되돌리려면 새 프라이머리 오너가 다시 넘겨야 합니다. 넘긴 일은 감사 기록에 남습니다.",
  "workspace.transfer.to": "받는 오너",
  "workspace.transfer.toHint":
    "활성 오너 가운데서 고릅니다. 멤버에게 넘기려면 먼저 오너로 올립니다.",
  "workspace.transfer.noAdmin": "맞는 활성 오너가 없습니다.",
  "workspace.transfer.password": "본인 확인: 내 비밀번호",
  "workspace.transfer.signIn": "본인 확인: 다시 로그인",
  "workspace.transfer.signInHint":
    "버튼을 누르면 로그인 서비스로 갑니다. 다시 로그인하면 바로 넘어갑니다.",
  "workspace.transfer.signInAction": "다시 로그인하고 넘기기",
  "workspace.transfer.refusedTitle": "넘기지 못했습니다",
  "workspace.transfer.passwordFirst":
    "{provider}에서는 본인인지 확인할 수 없습니다. 서버 운영자에게 비밀번호를 만드는 링크를 요청하세요. 비밀번호를 만들고 다시 로그인하면 여기에서 역할을 넘길 수 있습니다.",
  "workspace.transfer.otherAccount":
    "지금 로그인한 계정과 다른 계정으로 다시 로그인했습니다. 같은 계정으로 다시 해 보세요.",
  "workspace.transfer.domain":
    "다시 로그인한 계정의 도메인을 워크스페이스가 허용하지 않아 넘기지 않았습니다. 다른 계정으로 로그인했다면 지금 쓰는 계정으로 다시 해 보세요.",
  "workspace.transfer.passwordNow":
    "이 계정에는 비밀번호가 있습니다. 비밀번호로 본인을 확인하세요.",
  "workspace.transfer.methodUnconfirmed":
    "지금 쓰는 로그인 수단은 아직 확인되지 않았습니다. 원래 수단으로 로그인해 연결을 끊고 다시 연결하면 확인됩니다. 다만 원래 로그인 서비스가 방금 로그인했는지 알려 주지 않으면 다시 연결해도 확인되지 않습니다. 그때나 원래 수단을 쓸 수 없을 때는 서버 운영자에게 서버에서 admin set-primary-owner 명령으로 넘겨 달라고 요청하세요.",
  "workspace.transfer.notOwner": "이제 프라이머리 오너가 아닙니다.",
  "workspace.transfer.unconfirmed":
    "다시 로그인한 것을 확인하지 못했습니다. 시간이 지났거나 다른 창에서 끝났을 수 있습니다. 다시 해 보세요.",
  "workspace.transfer.cancelled": "다시 로그인하기를 마치지 않았습니다.",
  "workspace.transfer.docs": "운영자 명령 문서",
  "workspace.transfer.type": "받는 사람의 이름 입력",
  "workspace.transfer.typeFirst": "먼저 받는 오너를 고르세요.",
  "workspace.transfer.typeHint":
    "{name} 님의 이름을 그대로 입력하면 버튼이 켜집니다.",
  "workspace.transfer.done": "{name} 님에게 프라이머리 오너를 넘겼습니다.",
  "workspace.transfer.wrong":
    "비밀번호가 맞지 않거나, 이제 프라이머리 오너가 아닙니다. 넘기지 않았습니다.",
  "workspace.transfer.notEligible":
    "고른 사람이 이제 활성 오너가 아닙니다. 넘기지 않았습니다. 다른 오너를 고르세요.",
  "workspace.transfer.newAccount":
    "고른 사람이 새 회사 계정으로 아직 로그인하지 않았습니다. 넘기지 않았습니다. 그 사람이 새 회사 계정으로 한 번 로그인한 뒤 다시 넘기세요.",
  "workspace.transfer.cannotEnter":
    "비밀번호 로그인이 꺼져 있는 동안에는 비밀번호가 있는 사람에게만 넘길 수 있습니다. 넘기지 않았습니다.",
} as const;

export const workspaceGeneralEn: Record<
  keyof typeof workspaceGeneralKo,
  string
> = {
  "workspace.sections": "On this page",
  "workspace.rename.action": "Change",
  "workspace.rename.title": "Change workspace name",
  "workspace.rename.hint":
    "This changes only the name shown in the console. The workspace ID and the names of Slack apps already created stay the same.",
  "workspace.rename.save": "Save",
  "workspace.rename.saving": "Saving",
  "workspace.rename.done": "The workspace is now called {name}.",
  "workspace.rename.stale":
    "Not saved: someone else changed the name first. It is now {name}. To replace it anyway, save again.",
  "workspace.rename.invalid":
    "Not saved. A name is one line of visible text, up to 120 characters, without hidden characters or ones that change the text direction.",
  "workspace.estop.row": "Emergency-stop every agent",
  "workspace.estop.rowHint":
    "Every agent stops at once. You can turn them back on.",
  "workspace.estop.stopped": "Every agent is emergency-stopped",
  "workspace.estop.stoppedHint":
    "The workspace takes no new work until it is turned on. The audit log has who stopped it and why.",
  "workspace.estop.what":
    "Every agent's sessions and conversations stop where they are. Sessions with a checkpoint are paused, and waiting approvals, questions and unsent posts are cancelled.",
  "workspace.estop.new":
    "Until it is turned on, no new session, conversation or message is taken from the console, the API or Slack, and requests sessions send out are blocked.",
  "workspace.estop.undo":
    "Turning it on does not continue stopped sessions by itself. Someone who can control a session continues it with [Resume]. What was already done outside, such as a push, is not undone.",
  "workspace.estop.done":
    "Every agent is emergency-stopped. Stopped sessions: {sessions}, turns: {turns}. Cancelled unsent posts: {posts}.",
  "workspace.estop.already": "It is already emergency-stopped.",
  "workspace.estop.resumeTitle": "Turn every agent on again",
  "workspace.estop.resumeBody":
    "New sessions and conversations are taken again. Paused sessions do not continue by themselves: someone who can control a session continues it with [Resume]. An agent that was emergency-stopped on its own stays stopped.",
  "workspace.estop.resumed":
    "Turned on. New sessions and conversations are taken again.",
  "workspace.transfer.row": "Transfer primary owner",
  "workspace.transfer.rowHint":
    "Hands the primary owner role to another owner. You stay an owner afterwards.",
  "workspace.transfer.action": "Transfer",
  "workspace.transfer.pending": "Transferring",
  "workspace.transfer.now":
    "It takes effect at once. The new owner does not need to accept, and is notified.",
  "workspace.transfer.after":
    "You stay an owner. Only the new primary owner handles audit views, record settings and sign-in methods.",
  "workspace.transfer.undo":
    "To undo it, the new primary owner must transfer it back. The transfer is kept in the audit log.",
  "workspace.transfer.to": "New primary owner",
  "workspace.transfer.toHint":
    "Choose among active owners. To give it to a member, make them an owner first.",
  "workspace.transfer.noAdmin": "No active owner matches.",
  "workspace.transfer.password": "Confirm it is you: your password",
  "workspace.transfer.signIn": "Confirm it is you: sign in again",
  "workspace.transfer.signInHint":
    "The button takes you to your sign-in service. Once you sign in again, the role moves at once.",
  "workspace.transfer.signInAction": "Sign in again and transfer",
  "workspace.transfer.refusedTitle": "The role was not transferred",
  "workspace.transfer.passwordFirst":
    "{provider} cannot confirm it is you. Ask the server's operator for a link to create a password. Once you have created it and signed in again, you can transfer the role here.",
  "workspace.transfer.otherAccount":
    "You signed in again with another account than the one you are using. Try again with the same account.",
  "workspace.transfer.domain":
    "This workspace does not allow the domain of the account you signed in again with, so the role was not transferred. If it was a different account, try again with the one you are using.",
  "workspace.transfer.passwordNow":
    "This account has a password. Confirm it is you with the password.",
  "workspace.transfer.methodUnconfirmed":
    "The sign-in method you are using is not confirmed yet. Sign in with your original method, disconnect this one, then connect it again to confirm it. If your original sign-in service does not say that you just signed in, connecting again does not confirm it. In that case, or if you cannot use your original method, ask the server's operator to transfer it there with the admin set-primary-owner command.",
  "workspace.transfer.notOwner": "You are no longer the primary owner.",
  "workspace.transfer.unconfirmed":
    "Signing in again could not be confirmed. It may have taken too long or ended in another window. Try again.",
  "workspace.transfer.cancelled": "You did not finish signing in again.",
  "workspace.transfer.docs": "Operator command docs",
  "workspace.transfer.type": "Type the new owner's name",
  "workspace.transfer.typeFirst": "Choose the new primary owner first.",
  "workspace.transfer.typeHint": "Type “{name}” exactly to enable the button.",
  "workspace.transfer.done": "{name} is now the primary owner.",
  "workspace.transfer.wrong":
    "The password is wrong, or you are no longer the primary owner. Nothing was transferred.",
  "workspace.transfer.notEligible":
    "The person you chose is no longer an active owner. Nothing was transferred. Choose another owner.",
  "workspace.transfer.newAccount":
    "The person you chose has not logged in with their new company account yet. Nothing was transferred. Try again once they have logged in with it.",
  "workspace.transfer.cannotEnter":
    "While password login is off, the role goes only to someone who has a password. Nothing was transferred.",
};

export const workspaceGeneralJa: Record<
  keyof typeof workspaceGeneralKo,
  string
> = {
  "workspace.sections": "このページの項目",
  "workspace.rename.action": "変更",
  "workspace.rename.title": "ワークスペース名の変更",
  "workspace.rename.hint":
    "コンソールに表示される名前だけが変わります。ワークスペース ID と作成済みの Slack アプリの名前は変わりません。",
  "workspace.rename.save": "保存",
  "workspace.rename.saving": "保存中",
  "workspace.rename.done": "ワークスペース名を「{name}」に変更しました。",
  "workspace.rename.stale":
    "ほかの人が先に名前を変更したため、保存していません。現在の名前は「{name}」です。それでも変更する場合は、もう一度保存してください。",
  "workspace.rename.invalid":
    "保存していません。名前は120文字以内で、目に見える文字を含む1行にしてください。見えない文字や文字の向きを変える文字は使えません。",
  "workspace.estop.row": "すべてのエージェントを緊急停止",
  "workspace.estop.rowHint":
    "すべてのエージェントが作業をただちに止めます。あとで再開できます。",
  "workspace.estop.stopped": "すべてのエージェントが緊急停止中",
  "workspace.estop.stoppedHint":
    "オンにするまで、ワークスペースは新しい依頼を受け付けません。誰がなぜ止めたかは監査ログにあります。",
  "workspace.estop.what":
    "すべてのエージェントのセッションと会話をその場で止めます。チェックポイントのあるセッションは一時停止し、待っていた承認と質問、まだ送っていない投稿は取り消します。",
  "workspace.estop.new":
    "オンにするまで、コンソール・API・Slack からの新しいセッション、会話、メッセージを受け付けず、セッションが外へ送るリクエストも止めます。",
  "workspace.estop.undo":
    "オンにしても、止まったセッションは自動では続きません。セッションを操作できる人が [再開] で続けます。外ですでに行ったこと(push など)は元に戻しません。",
  "workspace.estop.done":
    "すべてのエージェントを緊急停止しました。セッション {sessions} 件とターン {turns} 件を止め、未送信の投稿 {posts} 件を取り消しました。",
  "workspace.estop.already": "すでに緊急停止中です。",
  "workspace.estop.resumeTitle": "すべてのエージェントを再びオンにする",
  "workspace.estop.resumeBody":
    "オンにすると、新しいセッションと会話を再び受け付けます。一時停止したセッションは自動では続かないため、セッションを操作できる人が [再開] で続けます。個別に緊急停止したエージェントは止まったままです。",
  "workspace.estop.resumed":
    "オンにしました。新しいセッションと会話を再び受け付けます。",
  "workspace.transfer.row": "プライマリーオーナーを移す",
  "workspace.transfer.rowHint":
    "プライマリーオーナーをほかのオーナーに移します。移したあと、あなたはオーナーとして残ります。",
  "workspace.transfer.action": "移す",
  "workspace.transfer.pending": "移しています",
  "workspace.transfer.now":
    "すぐに移ります。受け取る人の承諾は待たず、受け取る人に通知します。",
  "workspace.transfer.after":
    "移したあと、あなたはオーナーとして残ります。監査閲覧、記録の設定、ログイン方法は、新しいプライマリーオーナーのみが扱います。",
  "workspace.transfer.undo":
    "元に戻すには、新しいプライマリーオーナーが再度移す必要があります。移したことは監査ログに残ります。",
  "workspace.transfer.to": "受け取るオーナー",
  "workspace.transfer.toHint":
    "有効なオーナーから選びます。メンバーに移すには、先にオーナーにします。",
  "workspace.transfer.noAdmin": "該当する有効なオーナーがいません。",
  "workspace.transfer.password": "本人確認: あなたのパスワード",
  "workspace.transfer.signIn": "本人確認: 再ログイン",
  "workspace.transfer.signInHint":
    "ボタンを押すとログインサービスに移動します。再ログインすると、すぐに移ります。",
  "workspace.transfer.signInAction": "再ログインして移す",
  "workspace.transfer.refusedTitle": "移せませんでした",
  "workspace.transfer.passwordFirst":
    "{provider} では本人確認ができません。パスワードを作成するリンクを、サーバーの運用者に依頼してください。作成して再ログインすると、ここで役割を移せます。",
  "workspace.transfer.otherAccount":
    "使用中のアカウントとは別のアカウントで再ログインしました。同じアカウントでやり直してください。",
  "workspace.transfer.domain":
    "再ログインしたアカウントのドメインはワークスペースで許可されていないため、移しませんでした。別のアカウントでログインした場合は、使用中のアカウントでやり直してください。",
  "workspace.transfer.passwordNow":
    "このアカウントにはパスワードがあります。パスワードで本人確認をしてください。",
  "workspace.transfer.methodUnconfirmed":
    "使用中のログイン方法はまだ確認されていません。元の方法でログインし、連携を解除してからもう一度連携すると確認されます。ただし、ログインした直後かどうかを元のログインサービスが知らせない場合は、もう一度連携しても確認されません。その場合や元の方法が使えない場合は、サーバーの運用者に、サーバーで admin set-primary-owner コマンドを使って移すよう依頼してください。",
  "workspace.transfer.notOwner": "すでにプライマリーオーナーではありません。",
  "workspace.transfer.unconfirmed":
    "再ログインを確認できませんでした。時間が過ぎたか、別のウィンドウで終わった可能性があります。もう一度お試しください。",
  "workspace.transfer.cancelled": "再ログインが完了しませんでした。",
  "workspace.transfer.docs": "運用者コマンドのドキュメント",
  "workspace.transfer.type": "受け取る人の名前を入力",
  "workspace.transfer.typeFirst": "先に受け取るオーナーを選んでください。",
  "workspace.transfer.typeHint":
    "「{name}」をそのまま入力するとボタンが有効になります。",
  "workspace.transfer.done": "{name} さんにプライマリーオーナーを移しました。",
  "workspace.transfer.wrong":
    "パスワードが違うか、すでにプライマリーオーナーではありません。移していません。",
  "workspace.transfer.notEligible":
    "選んだ人は、もう有効なオーナーではありません。移していません。別のオーナーを選んでください。",
  "workspace.transfer.newAccount":
    "選んだ人は、まだ新しい会社アカウントでログインしていません。移していません。その人が新しい会社アカウントで一度ログインしてから、もう一度移してください。",
  "workspace.transfer.cannotEnter":
    "パスワードログインがオフの間は、パスワードを持つ人にだけ移せます。移していません。",
};

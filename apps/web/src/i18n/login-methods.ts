/**
 * My account > Sign-in methods: the ways the signed-in person signs in, and
 * what the provider callback says when a provider account is already
 * someone's.
 */
export const loginMethodsKo = {
  "loginMethods.title": "로그인 수단",
  "loginMethods.section": "내 로그인 수단",
  "loginMethods.sectionHint":
    "내 주소는 {email}입니다. 회사 로그인의 주소가 이와 다르면 [연결]로 연결하세요.",
  "loginMethods.password": "비밀번호",
  "loginMethods.passwordClosed":
    "이 설치에서는 비밀번호 로그인이 닫혀 있습니다.",
  "loginMethods.passwordConfirms":
    "본인 확인에 씁니다. 이 설치에서는 비밀번호로 로그인할 수 없습니다.",
  "loginMethods.passwordConfirmsAndEmergency":
    "본인 확인과 비상 로그인에 씁니다.",
  "loginMethods.providerGone": "삭제된 공급자",
  "loginMethods.state.inUse": "사용 중",
  "loginMethods.state.linked": "연결됨",
  "loginMethods.state.notLinked": "연결 안 됨",
  "loginMethods.state.unusable": "지금은 쓸 수 없음",
  "loginMethods.state.none": "없음",
  "loginMethods.linkedAt": "{at}에 연결",
  "loginMethods.notLinkedHint":
    "이 로그인으로 들어오려면 계정을 연결해야 합니다.",
  "loginMethods.link": "연결",
  "loginMethods.linkNamed": "{name} 로그인 연결",
  "loginMethods.starting": "이동하는 중…",
  "loginMethods.state.unconfirmed": "확인되지 않음",
  "loginMethods.unconfirmed":
    "이 로그인 수단은 아직 확인되지 않았습니다. 원래 수단으로 로그인해 연결을 끊고 다시 연결하면 확인됩니다. 다만 원래 로그인 서비스가 방금 로그인했는지 알려 주지 않으면 다시 연결해도 확인되지 않습니다.",
  "loginMethods.confirm.password":
    "본인인지 먼저 확인합니다. 비밀번호를 입력하면 {name} 로그인 화면으로 이동하고, 거기서 로그인하면 연결됩니다.",
  "loginMethods.confirm.passwordAction": "확인하고 계속",
  "loginMethods.confirm.signIn":
    "본인인지 먼저 확인합니다. 지금 쓰는 로그인 서비스에서 다시 로그인하면 {name} 로그인 화면으로 이어지고, 거기서 로그인하면 연결됩니다.",
  "loginMethods.confirm.signInAction": "다시 로그인하고 계속",
  "loginMethods.confirm.wrong":
    "비밀번호가 맞지 않아 연결하지 않았습니다. 다시 입력하세요.",
  "loginMethods.confirm.stale":
    "로그인 서비스가 방금 다시 로그인했는지 확인해 주지 않아 연결하지 않았습니다. 그 서비스에서 로그아웃한 뒤 다시 해 보세요.",
  "loginMethods.confirm.otherAccount":
    "지금 쓰는 계정과 다른 계정으로 다시 로그인해 연결하지 않았습니다. 같은 계정으로 다시 해 보세요.",
  "loginMethods.passwordFirst": "먼저 비밀번호를 만들어야 합니다",
  "loginMethods.passwordFirstHint":
    "대화를 삭제하거나 역할을 넘길 때 본인 확인에 씁니다. 서버 운영자에게 비밀번호를 만드는 링크를 요청하세요.",
  "loginMethods.passwordLinkDoc": "링크를 만드는 방법",
  "loginMethods.notSignedInAgain":
    "{provider}에 다시 로그인하지 않고 돌아왔습니다. {provider}에서 로그아웃한 뒤 다시 해 보세요.",
  "loginMethods.create": "만들기",
  "loginMethods.create.title": "비밀번호 만들기",
  "loginMethods.create.hint":
    "비밀번호를 만들면 이메일 주소와 비밀번호로도 로그인할 수 있습니다.",
  "loginMethods.create.description":
    "본인인지 먼저 확인합니다. 새 비밀번호를 정하고 지금 쓰는 로그인 서비스에서 다시 로그인하면 만들어집니다.",
  "loginMethods.create.label": "새 비밀번호",
  "loginMethods.create.submit": "다시 로그인하고 만들기",
  "loginMethods.create.done": "비밀번호를 만들었습니다.",
  "loginMethods.create.stale":
    "로그인 서비스가 방금 다시 로그인했는지 확인해 주지 않아 비밀번호를 만들지 않았습니다. 그 서비스에서 로그아웃한 뒤 다시 해 보세요.",
  "loginMethods.create.otherAccount":
    "지금 쓰는 계정과 다른 계정으로 다시 로그인해 비밀번호를 만들지 않았습니다. 같은 계정으로 다시 해 보세요.",
  "loginMethods.create.domain":
    "워크스페이스가 허용한 도메인의 계정이 아니라 비밀번호를 만들지 않았습니다.",
  "loginMethods.create.exists": "이 계정에는 이미 비밀번호가 있습니다.",
  "loginMethods.create.cancelled":
    "로그인 서비스에서 로그인을 마치지 않아 비밀번호를 만들지 않았습니다.",
  "loginMethods.create.failed":
    "비밀번호를 만들지 못했습니다. 다시 시도하세요.",
  "loginMethods.unlink": "연결 해제",
  "loginMethods.unlinkNamed": "{name} 로그인 연결 해제",
  "loginMethods.stale":
    "로그인한 지 10분이 지나 지금은 바꿀 수 없습니다. 로그아웃하고 다시 로그인한 뒤 바꾸세요.",
  "loginMethods.reason.stale":
    "로그인한 지 10분이 지났습니다. 다시 로그인한 뒤 바꾸세요.",
  "loginMethods.reason.last":
    "쓸 수 있는 로그인 수단이 이것뿐이라 연결을 해제할 수 없습니다.",
  "loginMethods.reason.unconfirmed":
    "지금 쓰는 로그인 수단은 아직 확인되지 않았습니다. 원래 수단으로 로그인해 연결을 끊고 다시 연결하면 확인됩니다. 다만 원래 로그인 서비스가 방금 로그인했는지 알려 주지 않으면 다시 연결해도 확인되지 않습니다.",
  "loginMethods.reason.emergencyLogin":
    "비밀번호 로그인이 꺼져 있는 동안 비밀번호로 들어올 수 있는 유일한 사람이라 비밀번호를 해제할 수 없습니다.",
  "loginMethods.none.title": "켜진 회사 로그인이 없습니다",
  "loginMethods.none.detail":
    "프라이머리 오너가 회사 로그인을 켜면 이 목록에 나타나고, 여기서 연결할 수 있습니다.",
  "loginMethods.unlinkTitle": "이 회사 로그인을 연결 해제할까요?",
  "loginMethods.unlinkTitle.password": "비밀번호 로그인을 연결 해제할까요?",
  "loginMethods.unlinkConsequence":
    "해제하면 이 로그인으로는 이 계정에 들어올 수 없습니다. 이 로그인으로 들어온 세션은 모두 로그아웃되고, 지금 세션이 그중 하나면 함께 로그아웃됩니다. 나중에 다시 연결할 수 있습니다.",
  "loginMethods.unlinkPhoto": "Google에서 읽어 온 사진도 지워집니다.",
  "loginMethods.unlinkRemaining":
    "이 수단을 끊으면 남은 수단으로만 로그인할 수 있습니다. 남은 수단으로 로그인되는지 먼저 확인하세요.",
  "loginMethods.unlinkConsequence.password":
    "비밀번호가 삭제됩니다. 새 비밀번호는 워크스페이스 오너만 만들 수 있습니다. 비밀번호로 로그인한 세션은 모두 로그아웃되고, 지금 세션이 그중 하나면 함께 로그아웃됩니다.",
  "loginMethods.unlinkConsequence.confirms":
    "해제하면 이 비밀번호로 본인 확인을 할 수 없습니다. Google처럼 언제 로그인했는지 알려 주지 않는 서비스로 로그인한다면, 서버 운영자에게 링크를 받아 비밀번호를 새로 만들 때까지 본인 확인을 다시 할 수 없습니다.",
  "loginMethods.done.unlinked":
    "{name} 로그인을 해제했습니다. 세션 {count}개가 로그아웃됐습니다.",
  "loginMethods.done.linked":
    "{name} 로그인을 연결했습니다. 이제 이 로그인으로도 같은 계정에 들어옵니다.",
  "loginMethods.done.linkedUnconfirmed":
    "{name} 로그인을 연결했습니다. 이제 이 로그인으로도 같은 계정에 들어옵니다. 이 로그인 수단은 아직 확인되지 않았습니다.",
  "loginMethods.error.gone": "이미 없는 로그인 수단입니다.",
  "loginMethods.error.providerOff": "이 공급자는 지금 쓸 수 없습니다.",
  "loginMethods.callback.taken":
    "이 공급자 계정은 이미 다른 사용자에게 연결돼 있습니다.",
  "loginMethods.callback.issuer":
    "이 공급자의 다른 계정이 이미 내 계정에 연결돼 있습니다. 먼저 그 연결을 해제하세요.",
  "loginMethods.callback.domain":
    "워크스페이스가 허용한 도메인의 계정이 아니라 연결하지 않았습니다.",
  "loginMethods.callback.cancelled":
    "공급자에서 로그인을 마치지 않아 연결하지 않았습니다.",
  "loginMethods.callback.failed":
    "공급자 계정을 연결하지 못했습니다. 다시 시도하세요.",
} as const;

export const loginMethodsEn: Record<keyof typeof loginMethodsKo, string> = {
  "loginMethods.title": "Sign-in methods",
  "loginMethods.section": "My sign-in methods",
  "loginMethods.sectionHint":
    "If your company login's address is not {email}, choose Connect to link it.",
  "loginMethods.password": "Password",
  "loginMethods.passwordClosed":
    "Password sign-in is closed on this installation.",
  "loginMethods.passwordConfirms":
    "Used to confirm it is you. You cannot sign in with a password on this installation.",
  "loginMethods.passwordConfirmsAndEmergency":
    "Used to confirm it is you and for the emergency login.",
  "loginMethods.providerGone": "Deleted provider",
  "loginMethods.state.inUse": "In use",
  "loginMethods.state.linked": "Connected",
  "loginMethods.state.notLinked": "Not connected",
  "loginMethods.state.unusable": "Cannot be used now",
  "loginMethods.state.none": "None",
  "loginMethods.linkedAt": "connected {at}",
  "loginMethods.notLinkedHint": "Connect your account to sign in this way.",
  "loginMethods.link": "Connect",
  "loginMethods.linkNamed": "Connect {name} login",
  "loginMethods.starting": "Going there…",
  "loginMethods.state.unconfirmed": "not confirmed",
  "loginMethods.unconfirmed":
    "This sign-in method is not confirmed yet. Sign in with your original method, disconnect this one, then connect it again to confirm it. If your original sign-in service does not say that you just signed in, connecting again does not confirm it.",
  "loginMethods.confirm.password":
    "First confirm it is you. Enter your password to go to the {name} sign-in page; signing in there connects it.",
  "loginMethods.confirm.passwordAction": "Confirm and continue",
  "loginMethods.confirm.signIn":
    "First confirm it is you. Sign in again with the sign-in service you are using now, and you go on to the {name} sign-in page; signing in there connects it.",
  "loginMethods.confirm.signInAction": "Sign in again and continue",
  "loginMethods.confirm.wrong":
    "The password is wrong, so nothing was connected. Enter it again.",
  "loginMethods.confirm.stale":
    "Your sign-in service does not confirm that you just signed in again, so nothing was connected. Log out of that service, then try again.",
  "loginMethods.confirm.otherAccount":
    "You signed in again with another account than the one you are using, so nothing was connected. Try again with the same account.",
  "loginMethods.passwordFirst": "Create a password first",
  "loginMethods.passwordFirstHint":
    "Used to confirm it is you when you delete a conversation or transfer the role. Ask the server's operator for a link to create one.",
  "loginMethods.passwordLinkDoc": "How to make the link",
  "loginMethods.notSignedInAgain":
    "You came back without signing in to {provider} again. Log out of {provider}, then try again.",
  "loginMethods.create": "Create",
  "loginMethods.create.title": "Create a password",
  "loginMethods.create.hint":
    "Create a password to sign in with your email address too.",
  "loginMethods.create.description":
    "First confirm it is you. Choose a new password, then sign in again with the sign-in service you are using now, and it is created.",
  "loginMethods.create.label": "New password",
  "loginMethods.create.submit": "Sign in again and create",
  "loginMethods.create.done": "Created your password.",
  "loginMethods.create.stale":
    "Your sign-in service does not confirm that you just signed in again, so no password was created. Log out of that service, then try again.",
  "loginMethods.create.otherAccount":
    "You signed in again with another account than the one you are using, so no password was created. Try again with the same account.",
  "loginMethods.create.domain":
    "That account is not from a domain this workspace allows, so no password was created.",
  "loginMethods.create.exists": "This account already has a password.",
  "loginMethods.create.cancelled":
    "The sign-in at the service was not finished, so no password was created.",
  "loginMethods.create.failed": "The password was not created. Try again.",
  "loginMethods.unlink": "Disconnect",
  "loginMethods.unlinkNamed": "Disconnect {name} login",
  "loginMethods.stale":
    "You signed in more than 10 minutes ago, so nothing can be changed now. Log out, sign in again, then make the change.",
  "loginMethods.reason.stale":
    "You signed in more than 10 minutes ago. Sign in again, then make the change.",
  "loginMethods.reason.last":
    "This is the only way you can sign in, so it cannot be disconnected.",
  "loginMethods.reason.unconfirmed":
    "The sign-in method you are using is not confirmed yet. Sign in with your original method, disconnect this one, then connect it again to confirm it. If your original sign-in service does not say that you just signed in, connecting again does not confirm it.",
  "loginMethods.reason.emergencyLogin":
    "Password login is off and you are the one person who can still use a password, so it cannot be removed.",
  "loginMethods.none.title": "No company login is turned on",
  "loginMethods.none.detail":
    "When the primary owner turns on a company login, it appears in this list and you can connect it here.",
  "loginMethods.unlinkTitle": "Disconnect this company login?",
  "loginMethods.unlinkTitle.password": "Disconnect password sign-in?",
  "loginMethods.unlinkConsequence":
    "You can no longer sign in to this account with this login. Every session signed in with it is logged out, this one included if it is one of them. You can connect it again later.",
  "loginMethods.unlinkPhoto": "The photo read from Google is deleted too.",
  "loginMethods.unlinkRemaining":
    "Once you disconnect this method, you can sign in only with the ones that remain. Check first that you can sign in with one of them.",
  "loginMethods.unlinkConsequence.password":
    "Your password is deleted. Only a workspace owner can create a new one for themselves. Every session signed in with the password is logged out, this one included if it is one of them.",
  "loginMethods.unlinkConsequence.confirms":
    "You can no longer confirm it is you with this password. If you sign in with a service that does not say when you signed in, as Google does not, you cannot confirm it is you again until the server's operator gives you a link and you create a new password.",
  "loginMethods.done.unlinked":
    "Disconnected the {name} login. {count} sessions were logged out.",
  "loginMethods.done.linked":
    "Connected the {name} login. You now reach the same account with it too.",
  "loginMethods.done.linkedUnconfirmed":
    "Connected the {name} login. You now reach the same account with it too. This sign-in method is not confirmed yet.",
  "loginMethods.error.gone": "That sign-in method no longer exists.",
  "loginMethods.error.providerOff": "This provider cannot be used right now.",
  "loginMethods.callback.taken":
    "This provider account is already connected to another user.",
  "loginMethods.callback.issuer":
    "Another account of this provider is already connected to you. Disconnect it first.",
  "loginMethods.callback.domain":
    "That account is not from a domain this workspace allows, so it was not connected.",
  "loginMethods.callback.cancelled":
    "The sign-in at the provider was not finished, so nothing was connected.",
  "loginMethods.callback.failed":
    "The provider account was not connected. Try again.",
};

export const loginMethodsJa: Record<keyof typeof loginMethodsKo, string> = {
  "loginMethods.title": "ログイン方法",
  "loginMethods.section": "自分のログイン方法",
  "loginMethods.sectionHint":
    "会社ログインのアドレスが {email} と違う場合は、[連携] で連携してください。",
  "loginMethods.password": "パスワード",
  "loginMethods.passwordClosed":
    "このインストールではパスワードログインは閉じられています。",
  "loginMethods.passwordConfirms":
    "本人確認に使います。このインストールではパスワードでログインできません。",
  "loginMethods.passwordConfirmsAndEmergency":
    "本人確認と緊急ログインに使います。",
  "loginMethods.providerGone": "削除されたプロバイダー",
  "loginMethods.state.inUse": "使用中",
  "loginMethods.state.linked": "連携済み",
  "loginMethods.state.notLinked": "未連携",
  "loginMethods.state.unusable": "今は使用できません",
  "loginMethods.state.none": "なし",
  "loginMethods.linkedAt": "{at} に連携",
  "loginMethods.notLinkedHint":
    "このログインで入るにはアカウントの連携が必要です。",
  "loginMethods.link": "連携",
  "loginMethods.linkNamed": "{name} ログインを連携",
  "loginMethods.starting": "移動中…",
  "loginMethods.state.unconfirmed": "未確認",
  "loginMethods.unconfirmed":
    "このログイン方法はまだ確認されていません。元の方法でログインし、連携を解除してからもう一度連携すると確認されます。ただし、ログインした直後かどうかを元のログインサービスが知らせない場合は、もう一度連携しても確認されません。",
  "loginMethods.confirm.password":
    "先に本人確認をします。パスワードを入力すると {name} のログイン画面に移動し、そこでログインすると連携されます。",
  "loginMethods.confirm.passwordAction": "確認して続ける",
  "loginMethods.confirm.signIn":
    "先に本人確認をします。使用中のログインサービスで再ログインすると {name} のログイン画面に進み、そこでログインすると連携されます。",
  "loginMethods.confirm.signInAction": "再ログインして続ける",
  "loginMethods.confirm.wrong":
    "パスワードが違うため、連携しませんでした。もう一度入力してください。",
  "loginMethods.confirm.stale":
    "再ログインした直後かどうかをログインサービスが知らせないため、連携しませんでした。そのサービスからログアウトして、もう一度お試しください。",
  "loginMethods.confirm.otherAccount":
    "使用中のアカウントとは別のアカウントで再ログインしたため、連携しませんでした。同じアカウントでやり直してください。",
  "loginMethods.passwordFirst": "先にパスワードを作成してください",
  "loginMethods.passwordFirstHint":
    "会話を削除するときや役割を移すときの本人確認に使います。パスワードを作成するリンクを、サーバーの運用者に依頼してください。",
  "loginMethods.passwordLinkDoc": "リンクの作成方法",
  "loginMethods.notSignedInAgain":
    "{provider} で再ログインせずに戻りました。{provider} からログアウトして、もう一度お試しください。",
  "loginMethods.create": "作成",
  "loginMethods.create.title": "パスワードを作成",
  "loginMethods.create.hint":
    "パスワードを作成すると、メールアドレスとパスワードでもログインできます。",
  "loginMethods.create.description":
    "先に本人確認をします。新しいパスワードを決め、使用中のログインサービスで再ログインすると作成されます。",
  "loginMethods.create.label": "新しいパスワード",
  "loginMethods.create.submit": "再ログインして作成",
  "loginMethods.create.done": "パスワードを作成しました。",
  "loginMethods.create.stale":
    "再ログインした直後かどうかをログインサービスが知らせないため、パスワードを作成しませんでした。そのサービスからログアウトして、もう一度お試しください。",
  "loginMethods.create.otherAccount":
    "使用中のアカウントとは別のアカウントで再ログインしたため、パスワードを作成しませんでした。同じアカウントでやり直してください。",
  "loginMethods.create.domain":
    "ワークスペースが許可したドメインのアカウントではないため、パスワードを作成しませんでした。",
  "loginMethods.create.exists":
    "このアカウントにはすでにパスワードがあります。",
  "loginMethods.create.cancelled":
    "ログインサービスでのログインが完了しなかったため、パスワードを作成しませんでした。",
  "loginMethods.create.failed":
    "パスワードを作成できませんでした。もう一度お試しください。",
  "loginMethods.unlink": "連携を解除",
  "loginMethods.unlinkNamed": "{name} ログインの連携を解除",
  "loginMethods.stale":
    "ログインしてから 10 分が過ぎたため、今は変更できません。ログアウトしてもう一度ログインしてから変更してください。",
  "loginMethods.reason.stale":
    "ログインしてから 10 分が過ぎました。もう一度ログインしてから変更してください。",
  "loginMethods.reason.last":
    "使用できるログイン方法がこれだけのため、連携を解除できません。",
  "loginMethods.reason.unconfirmed":
    "使用中のログイン方法はまだ確認されていません。元の方法でログインし、連携を解除してからもう一度連携すると確認されます。ただし、ログインした直後かどうかを元のログインサービスが知らせない場合は、もう一度連携しても確認されません。",
  "loginMethods.reason.emergencyLogin":
    "パスワードログインがオフの間、パスワードでログインできるのは自分だけなので、パスワードを解除できません。",
  "loginMethods.none.title": "有効な会社ログインがありません",
  "loginMethods.none.detail":
    "プライマリーオーナーが会社ログインを有効にすると、この一覧に表示され、ここで連携できます。",
  "loginMethods.unlinkTitle": "この会社ログインの連携を解除しますか？",
  "loginMethods.unlinkTitle.password": "パスワードログインを解除しますか？",
  "loginMethods.unlinkConsequence":
    "解除すると、このログインではこのアカウントに入れなくなります。このログインで入ったセッションはすべてログアウトされ、現在のセッションもその一つなら同じくログアウトされます。あとでまた連携できます。",
  "loginMethods.unlinkPhoto": "Googleから読み込んだ写真も削除されます。",
  "loginMethods.unlinkRemaining":
    "この方法の連携を解除すると、残りの方法でしかログインできません。残りの方法でログインできるか、先に確認してください。",
  "loginMethods.unlinkConsequence.password":
    "パスワードは削除されます。新しいパスワードを作成できるのはワークスペースオーナーだけです。パスワードでログインしたセッションはすべてログアウトされ、現在のセッションがその一つであれば一緒にログアウトされます。",
  "loginMethods.unlinkConsequence.confirms":
    "解除すると、このパスワードでは本人確認ができなくなります。Google のようにいつログインしたかを知らせないサービスでログインしている場合は、サーバーの運用者からリンクを受け取って新しいパスワードを作成するまで、本人確認を再び行うことはできません。",
  "loginMethods.done.unlinked":
    "{name} ログインの連携を解除しました。セッションを {count} 件ログアウトしました。",
  "loginMethods.done.linked":
    "{name} ログインを連携しました。このログインでも同じアカウントに入れます。",
  "loginMethods.done.linkedUnconfirmed":
    "{name} ログインを連携しました。このログインでも同じアカウントに入れます。このログイン方法はまだ確認されていません。",
  "loginMethods.error.gone": "このログイン方法はすでにありません。",
  "loginMethods.error.providerOff": "このプロバイダーは今は使用できません。",
  "loginMethods.callback.taken":
    "このプロバイダーのアカウントは、すでに別のユーザーに連携されています。",
  "loginMethods.callback.issuer":
    "このプロバイダーの別のアカウントが、すでに自分のアカウントに連携されています。先にその連携を解除してください。",
  "loginMethods.callback.domain":
    "ワークスペースで許可されたドメインのアカウントではないため、連携しませんでした。",
  "loginMethods.callback.cancelled":
    "プロバイダーでのログインが完了しなかったため、連携しませんでした。",
  "loginMethods.callback.failed":
    "プロバイダーのアカウントを連携できませんでした。もう一度お試しください。",
};

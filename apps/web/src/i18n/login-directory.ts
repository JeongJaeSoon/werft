/**
 * Workspace settings > Manage > Sign-in > one provider: whether whoever it turns off
 * is turned off here, and what that says of people elsewhere.
 */
export const loginDirectoryKo = {
  "loginDirectory.title": "자동 비활성화",
  "loginDirectory.description":
    "{name}에서 비활성화된 사람을 Werft에서도 비활성화하고, 같은 계정이 다시 활성화되면 되돌립니다.",
  "loginDirectory.row": "{name} 계정을 따라 비활성화",
  "loginDirectory.off": "지금은 멤버 화면에서 직접 비활성화합니다.",
  "loginDirectory.providerOff": "로그인 서비스를 켠 뒤에 쓸 수 있습니다.",
  "loginDirectory.howTo": "설정하는 법",
  "loginDirectory.url": "SCIM 주소",
  "loginDirectory.token": "토큰",
  "loginDirectory.tokenOnce":
    "지금만 보입니다. {name}의 SCIM 앱에 주소와 함께 넣으세요.",
  "loginDirectory.tokenKept": "만들 때 한 번만 보입니다. 만료되지 않습니다.",
  "loginDirectory.tokenNew": "새로 만들기",
  "loginDirectory.tokenNewTitle": "토큰을 새로 만들까요?",
  "loginDirectory.tokenNewStops": "지금 토큰은 바로 쓸 수 없게 됩니다.",
  "loginDirectory.tokenNewUntil":
    "{name}에 새 토큰을 넣을 때까지 비활성화가 전달되지 않습니다.",
  "loginDirectory.heard": "마지막으로 받은 알림",
  "loginDirectory.heardNone":
    "아직 없습니다. 앱을 켜면 {name}에서 확인 요청이 옵니다.",
  "loginDirectory.google.off":
    "Google Workspace 관리자가 한 번 허용하면 1시간마다 계정 상태를 확인합니다.",
  "loginDirectory.google.connect": "Google 관리자로 연결",
  "loginDirectory.google.again": "다시 연결",
  "loginDirectory.google.disconnect": "연결 해제",
  "loginDirectory.google.account": "확인하는 계정",
  "loginDirectory.google.checked": "마지막 확인",
  "loginDirectory.google.checking": "첫 확인을 하고 있습니다.",
  "loginDirectory.google.refused":
    "그 뒤로 확인하지 못했습니다. Google 관리자가 다시 연결해야 합니다.",
  "loginDirectory.google.unreachable":
    "그 뒤로 Google에서 답을 받지 못했습니다. 계속 다시 시도합니다.",
  "loginDirectory.google.review": "확인하기",
  "loginDirectory.state.on": "켜짐",
  "loginDirectory.state.checking": "확인 중",
  "loginDirectory.state.confirm": "확인 필요",
  "loginDirectory.state.broken": "다시 연결 필요",
  "loginDirectory.offTitle": "자동 비활성화를 끌까요?",
  "loginDirectory.offStays": "이미 비활성화된 사람은 그대로입니다.",
  "loginDirectory.offByHand":
    "앞으로 {name}에서 비활성화된 사람은 멤버 화면에서 직접 비활성화해야 합니다.",
  "loginDirectory.turnOff": "끄기",
  "loginDirectory.confirmTitle": "{name}에서 비활성화된 {count}명이 있습니다",
  "loginDirectory.confirmPeople": "이 사람들을 Werft에서도 비활성화합니다.",
  "loginDirectory.confirmAfter":
    "앞으로는 묻지 않고 비활성화한 뒤 오너에게 알립니다.",
  "loginDirectory.confirm": "비활성화하고 켜기",
  "loginDirectory.peopleChanged":
    "그사이 비활성화된 사람이 바뀌었습니다. 다시 확인하세요.",
  "loginDirectory.done.connected":
    "Google에 연결했습니다. 첫 확인을 하고 있습니다.",
  "loginDirectory.done.off": "자동 비활성화를 껐습니다.",
  "loginDirectory.done.confirmed": "{count}명을 비활성화하고 켰습니다.",
  "loginDirectory.refused.cancelled": "Google 연결을 마치지 않았습니다.",
  "loginDirectory.refused.consent_not_proven":
    "Google 연결을 확인하지 못했습니다. 처음부터 다시 연결하세요.",
  "loginDirectory.refused.permission_missing":
    "Google에서 사용자 정보 보기 권한을 허용하지 않았습니다. 다시 연결하면서 허용하세요.",
  "loginDirectory.refused.consent_not_lasting":
    "Google에서 계속 쓸 수 있는 허용을 받지 못했습니다. 다시 연결하세요.",
  "loginDirectory.refused.not_an_administrator":
    "이 Google 계정으로는 회사의 계정 상태를 볼 수 없습니다. Google Workspace 관리자로 연결하세요.",
  "loginDirectory.refused.admin_api_off":
    "Google Cloud 프로젝트에서 Admin SDK API가 꺼져 있습니다. 켠 뒤 다시 연결하세요.",
  "loginDirectory.refused.unavailable":
    "Google에서 답을 받지 못했습니다. 잠시 뒤 다시 연결하세요.",
  "members.companyAccount.from": "{provider}에서 비활성화됨",
  "members.companyAccount.title": "{provider}에서 먼저 활성화하세요",
  "members.companyAccount.why":
    "{name} 님의 회사 계정이 비활성화되어 있어 Werft에서만 활성화할 수 없습니다. 먼저 회사 계정을 다시 활성화하세요. 같은 계정으로 확인되면 여기도 저절로 돌아오고, 돌아오지 않으면 여기서 다시 활성화하면 됩니다.",
  "members.companyAccount.off":
    "이 사람의 회사 계정이 비활성화되어 있습니다. 먼저 회사 계정을 다시 활성화하세요. 같은 계정으로 확인되면 여기도 저절로 돌아오고, 돌아오지 않으면 여기서 다시 활성화하면 됩니다.",
  "members.companyAccount.apart": "회사 계정과 연결 끊김",
  "members.companyAccount.apartFor": "{name} 님의 회사 계정과 연결 끊김",
  "members.companyAccount.apartIn":
    "{provider}에서 이 사람을 비활성화해도 Werft에서는 저절로 비활성화되지 않습니다. 회사를 떠난 사람이면 여기서 직접 비활성화하세요. 계속 쓰는 사람이면 본인이 로그인해 {menu.account} > {menu.loginMethods}에서 {provider} 계정을 연결하면 이어집니다. 앞의 {provider} 연결이 있으면 먼저 해제하세요.",
  "members.companyAccount.apartOff":
    "{provider}에서 계정을 활성화해도 저절로 돌아오지 않습니다. 같은 사람이면 여기서 다시 활성화하세요. 그 뒤 본인이 전에 쓰던 방법으로 로그인해 {menu.account} > {menu.loginMethods}에서 {provider} 계정을 연결하면 이어집니다.",
  "members.companyAccount.apartInStuck":
    "{provider}에서 이 사람을 비활성화해도 Werft에서는 저절로 비활성화되지 않습니다. 회사를 떠난 사람이면 여기서 직접 비활성화하세요.",
  "members.companyAccount.apartStaysOff":
    "{provider}에서 계정을 활성화해도 저절로 돌아오지 않습니다.",
  "members.companyAccount.noWayIn":
    "이 사람은 다시 활성화해도 로그인할 방법이 없습니다.",
  "members.companyAccount.noWayInNow":
    "이 사람은 지금 로그인할 방법이 없습니다.",
  "members.companyAccount.ifPassword": "비밀번호가 있으면:",
  "members.companyAccount.ifNoPassword": "비밀번호가 없으면:",
  "members.companyAccount.withPassword":
    "프라이머리 오너가 비밀번호 로그인을 켠 뒤 다시 활성화합니다. 본인이 로그인해 {menu.account} > {menu.loginMethods}에서 계정을 연결하면 예전 대화를 그대로 씁니다.",
  "members.companyAccount.withPasswordNow":
    "프라이머리 오너가 비밀번호 로그인을 잠시 켭니다. 본인이 로그인해 {menu.account} > {menu.loginMethods}에서 계정을 연결하면 예전 대화를 그대로 씁니다.",
  "members.companyAccount.withoutPassword":
    "다시 활성화하지 말고 같은 이메일로 초대합니다. 새 계정으로 시작해 예전 대화는 보이지 않고, 예전 계정은 다시 활성화할 수 없습니다.",
  "members.companyAccount.withoutPasswordNow":
    "비활성화한 뒤 같은 이메일로 초대합니다. 새 계정으로 시작해 예전 대화는 보이지 않고, 예전 계정은 다시 활성화할 수 없습니다.",
  "members.companyAccount.onlyEarlier":
    "회사 계정은 본인이 로그인해 연결해야 하는데, 이 사람에게는 로그인해 연결할 수 있는 다른 수단이 없습니다. 전에 쓰던 방법으로 로그인되지 않으면 다시 활성화해도 들어올 방법이 없습니다. 그때는 비활성화한 채 같은 이메일로 초대하세요. 새 계정으로 시작해 예전 대화는 보이지 않고, 예전 계정은 다시 활성화할 수 없습니다.",
  "members.companyAccount.onlyEarlierNow":
    "회사 계정은 본인이 로그인해 연결해야 하는데, 이 사람에게는 로그인해 연결할 수 있는 다른 수단이 없습니다. 전에 쓰던 방법으로 로그인되지 않으면 비활성화한 뒤 같은 이메일로 초대하세요. 새 계정으로 시작해 예전 대화는 보이지 않고, 예전 계정은 다시 활성화할 수 없습니다.",
  "members.companyAccount.toConnect":
    "계속 쓰는 사람이면 본인이 로그인해 {menu.account} > {menu.loginMethods}에서 지금 쓰는 로그인 서비스의 계정을 연결해야 합니다. 연결하기 전에는 로그인 서비스로 들어올 수 없습니다.",
  "members.companyAccount.connects":
    "활성화한 뒤 본인이 전에 쓰던 방법으로 로그인해 {menu.account} > {menu.loginMethods}에서 로그인 서비스의 계정을 연결해야 합니다.",
  "members.companyAccount.notLinked":
    "이 이메일의 다른 회사 계정이 있지만 같은 사람의 것인지 알 수 없어 이어지지 않습니다. 활성화한 뒤 본인이 전에 쓰던 방법으로 로그인해 {menu.account} > {menu.loginMethods}에서 연결해야 합니다.",
  "members.companyAccount.ok": "확인",
  "members.companyAccount.kept":
    "{name} 님의 회사 계정이 비활성화되었습니다. 로그인은 끊었지만 프라이머리 오너여서 역할은 남아 있습니다. 서버 운영자가 다른 오너에게 넘기면 비활성화됩니다.",
  "members.companyAccount.keptHow": "넘기는 법",
} as const;

export const loginDirectoryEn: Record<keyof typeof loginDirectoryKo, string> = {
  "loginDirectory.title": "Automatic deactivation",
  "loginDirectory.description":
    "People deactivated in {name} are deactivated in Werft too, and restored when the same account is active there again.",
  "loginDirectory.row": "Follow {name} accounts",
  "loginDirectory.off":
    "For now, deactivate people yourself on the Members page.",
  "loginDirectory.providerOff": "Available once this sign-in service is on.",
  "loginDirectory.howTo": "How to set it up",
  "loginDirectory.url": "SCIM address",
  "loginDirectory.token": "Token",
  "loginDirectory.tokenOnce":
    "Shown only now. Enter it with the address in the SCIM app of {name}.",
  "loginDirectory.tokenKept":
    "Shown once, when it is made. It does not expire.",
  "loginDirectory.tokenNew": "Make a new one",
  "loginDirectory.tokenNewTitle": "Make a new token?",
  "loginDirectory.tokenNewStops": "The current token stops working at once.",
  "loginDirectory.tokenNewUntil":
    "Until the new one is entered in {name}, deactivations are not passed on.",
  "loginDirectory.heard": "Last update received",
  "loginDirectory.heardNone":
    "Nothing yet. {name} sends a check when the app is turned on.",
  "loginDirectory.google.off":
    "Once a Google admin allows it, Werft checks the accounts every hour.",
  "loginDirectory.google.connect": "Connect as a Google admin",
  "loginDirectory.google.again": "Reconnect",
  "loginDirectory.google.disconnect": "Disconnect",
  "loginDirectory.google.account": "Account used",
  "loginDirectory.google.checked": "Last check",
  "loginDirectory.google.checking": "The first check is running.",
  "loginDirectory.google.refused":
    "It could not check since. A Google admin has to connect again.",
  "loginDirectory.google.unreachable":
    "Google has not answered since. Werft keeps trying.",
  "loginDirectory.google.review": "Review",
  "loginDirectory.state.on": "On",
  "loginDirectory.state.checking": "Checking",
  "loginDirectory.state.confirm": "Needs review",
  "loginDirectory.state.broken": "Reconnect needed",
  "loginDirectory.offTitle": "Turn automatic deactivation off?",
  "loginDirectory.offStays": "People already deactivated stay that way.",
  "loginDirectory.offByHand":
    "From now on, deactivate people yourself on the Members page when they are deactivated in {name}.",
  "loginDirectory.turnOff": "Turn off",
  "loginDirectory.confirmTitle": "Already deactivated in {name}: {count}",
  "loginDirectory.confirmPeople":
    "These people will be deactivated in Werft too.",
  "loginDirectory.confirmAfter":
    "From now on, Werft does this without asking and tells the owners.",
  "loginDirectory.confirm": "Deactivate and turn on",
  "loginDirectory.peopleChanged":
    "Who is deactivated changed in the meantime. Review it again.",
  "loginDirectory.done.connected":
    "Connected to Google. The first check is running.",
  "loginDirectory.done.off": "Automatic deactivation is off.",
  "loginDirectory.done.confirmed": "Turned on. People deactivated: {count}.",
  "loginDirectory.refused.cancelled": "The Google connection was not finished.",
  "loginDirectory.refused.consent_not_proven":
    "The Google connection could not be confirmed. Start connecting again.",
  "loginDirectory.refused.permission_missing":
    "Google was not allowed to show user information. Connect again and allow it.",
  "loginDirectory.refused.consent_not_lasting":
    "Google gave no lasting permission. Connect again.",
  "loginDirectory.refused.not_an_administrator":
    "This Google account cannot see the company's accounts. Connect as a Google admin.",
  "loginDirectory.refused.admin_api_off":
    "The Admin SDK API is off in the Google Cloud project. Turn it on, then connect again.",
  "loginDirectory.refused.unavailable":
    "Google did not answer. Connect again in a moment.",
  "members.companyAccount.from": "Deactivated in {provider}",
  "members.companyAccount.title": "Reactivate the account in {provider} first",
  "members.companyAccount.apartInStuck":
    "Deactivating this person in {provider} does not disable them in Werft. If they left the company, disable them here.",
  "members.companyAccount.apartStaysOff":
    "Activating the account in {provider} does not bring them back.",
  "members.companyAccount.noWayIn":
    "Even once re-enabled, this person has no way to log in.",
  "members.companyAccount.noWayInNow":
    "This person has no way to log in right now.",
  "members.companyAccount.ifPassword": "If they have a password:",
  "members.companyAccount.ifNoPassword": "If they have no password:",
  "members.companyAccount.withPassword":
    "Re-enable them after the primary owner turns on password login. Once they log in and connect their account under {menu.account} > {menu.loginMethods}, they keep their earlier conversations.",
  "members.companyAccount.withPasswordNow":
    "The primary owner turns on password login for a while. Once they log in and connect their account under {menu.account} > {menu.loginMethods}, they keep their earlier conversations.",
  "members.companyAccount.withoutPassword":
    "Do not re-enable them. Invite the same email instead. They start with a new account, their earlier conversations are not visible, and the earlier account cannot be re-enabled.",
  "members.companyAccount.withoutPasswordNow":
    "Disable them, then invite the same email. They start with a new account, their earlier conversations are not visible, and the earlier account cannot be re-enabled.",
  "members.companyAccount.onlyEarlier":
    "They have to log in and connect their company account themselves, and have no other way to log in and do it. If the way they logged in before no longer works, re-enabling them does not let them in. In that case, leave them disabled and invite the same email. They start with a new account, their earlier conversations are not visible, and the earlier account cannot be re-enabled.",
  "members.companyAccount.onlyEarlierNow":
    "They have to log in and connect their company account themselves, and have no other way to log in and do it. If the way they logged in before no longer works, disable them, then invite the same email. They start with a new account, their earlier conversations are not visible, and the earlier account cannot be re-enabled.",
  "members.companyAccount.toConnect":
    "If they still use Werft, they have to log in and connect the account of the sign-in service they use now under {menu.account} > {menu.loginMethods}. Until then no sign-in service lets them in.",
  "members.companyAccount.connects":
    "Once re-enabled, they have to log in the way they did before and connect their sign-in service account under {menu.account} > {menu.loginMethods}.",
  "members.companyAccount.notLinked":
    "Another company account has this email, but it may be someone else's, so it is not linked. Once re-enabled, they have to log in the way they did before and connect it under {menu.account} > {menu.loginMethods}.",
  "members.companyAccount.why":
    "{name}'s company account is deactivated, so it cannot be turned on in Werft alone. Reactivate the company account first. If it is known to be the same account, this comes back by itself; if not, re-enable them here afterwards.",
  "members.companyAccount.off":
    "This person's company account is deactivated. Reactivate the company account first. If it is known to be the same account, this comes back by itself; if not, re-enable them here afterwards.",
  "members.companyAccount.apart": "Company account not linked",
  "members.companyAccount.apartFor": "{name}'s company account is not linked",
  "members.companyAccount.apartIn":
    "Deactivating this person in {provider} does not disable them in Werft. If they left the company, disable them here. If they still use it, they link it by logging in and connecting their {provider} account under {menu.account} > {menu.loginMethods}. An earlier {provider} connection has to be disconnected first.",
  "members.companyAccount.apartOff":
    "Activating the account in {provider} does not bring them back. For the same person, re-enable them here. They then link it by logging in the way they did before and connecting their {provider} account under {menu.account} > {menu.loginMethods}.",
  "members.companyAccount.ok": "OK",
  "members.companyAccount.kept":
    "{name}'s company account was deactivated. They were signed out, but they are still the primary owner. They are deactivated once the server operator gives the role to another owner.",
  "members.companyAccount.keptHow": "How to give it over",
};

export const loginDirectoryJa: Record<keyof typeof loginDirectoryKo, string> = {
  "loginDirectory.title": "自動無効化",
  "loginDirectory.description":
    "{name} で無効になった人を Werft でも無効にし、同じアカウントが再び有効になれば元に戻します。",
  "loginDirectory.row": "{name} のアカウントに合わせて無効にする",
  "loginDirectory.off": "現在は、メンバー画面で手動で無効にします。",
  "loginDirectory.providerOff": "ログインサービスを有効にすると使えます。",
  "loginDirectory.howTo": "設定方法",
  "loginDirectory.url": "SCIM アドレス",
  "loginDirectory.token": "トークン",
  "loginDirectory.tokenOnce":
    "今だけ表示されます。アドレスと一緒に {name} の SCIM アプリに入力してください。",
  "loginDirectory.tokenKept":
    "作成したときに一度だけ表示されます。有効期限はありません。",
  "loginDirectory.tokenNew": "作り直す",
  "loginDirectory.tokenNewTitle": "トークンを作り直しますか？",
  "loginDirectory.tokenNewStops": "現在のトークンはすぐに使えなくなります。",
  "loginDirectory.tokenNewUntil":
    "{name} に新しいトークンを入力するまで、無効化は伝わりません。",
  "loginDirectory.heard": "最後に受け取った通知",
  "loginDirectory.heardNone":
    "まだありません。アプリを有効にすると、{name} から確認のリクエストが届きます。",
  "loginDirectory.google.off":
    "Google Workspace の管理者が一度許可すると、1時間ごとにアカウントの状態を確認します。",
  "loginDirectory.google.connect": "Google 管理者として接続",
  "loginDirectory.google.again": "再接続",
  "loginDirectory.google.disconnect": "接続を解除",
  "loginDirectory.google.account": "確認に使うアカウント",
  "loginDirectory.google.checked": "最後の確認",
  "loginDirectory.google.checking": "最初の確認をしています。",
  "loginDirectory.google.refused":
    "それ以降は確認できていません。Google 管理者が再接続する必要があります。",
  "loginDirectory.google.unreachable":
    "それ以降 Google から応答がありません。引き続き再試行します。",
  "loginDirectory.google.review": "確認する",
  "loginDirectory.state.on": "オン",
  "loginDirectory.state.checking": "確認中",
  "loginDirectory.state.confirm": "確認が必要",
  "loginDirectory.state.broken": "再接続が必要",
  "loginDirectory.offTitle": "自動無効化をオフにしますか？",
  "loginDirectory.offStays": "すでに無効になっている人はそのままです。",
  "loginDirectory.offByHand":
    "今後 {name} で無効になった人は、メンバー画面で手動で無効にする必要があります。",
  "loginDirectory.turnOff": "オフにする",
  "loginDirectory.confirmTitle": "{name} で無効になっている人が{count}人います",
  "loginDirectory.confirmPeople": "次の人を Werft でも無効にします。",
  "loginDirectory.confirmAfter":
    "今後は確認せずに無効にし、オーナーに知らせます。",
  "loginDirectory.confirm": "無効にしてオンにする",
  "loginDirectory.peopleChanged":
    "その間に無効になっている人が変わりました。もう一度確認してください。",
  "loginDirectory.done.connected":
    "Google に接続しました。最初の確認をしています。",
  "loginDirectory.done.off": "自動無効化をオフにしました。",
  "loginDirectory.done.confirmed": "{count}人を無効にしてオンにしました。",
  "loginDirectory.refused.cancelled": "Google との接続が完了していません。",
  "loginDirectory.refused.consent_not_proven":
    "Google との接続を確認できませんでした。最初から接続し直してください。",
  "loginDirectory.refused.permission_missing":
    "Google でユーザー情報の表示が許可されませんでした。もう一度接続して許可してください。",
  "loginDirectory.refused.consent_not_lasting":
    "Google から継続して使える許可を受け取れませんでした。もう一度接続してください。",
  "loginDirectory.refused.not_an_administrator":
    "この Google アカウントでは会社のアカウントの状態を見られません。Google Workspace の管理者で接続してください。",
  "loginDirectory.refused.admin_api_off":
    "Google Cloud プロジェクトで Admin SDK API がオフになっています。オンにしてから接続し直してください。",
  "loginDirectory.refused.unavailable":
    "Google から応答がありませんでした。しばらくしてからもう一度接続してください。",
  "members.companyAccount.from": "{provider} で無効",
  "members.companyAccount.title": "先に {provider} で有効にしてください",
  "members.companyAccount.apartInStuck":
    "{provider} でこの人を無効にしても、Werft では自動で無効になりません。退職した人の場合は、ここで無効にしてください。",
  "members.companyAccount.apartStaysOff":
    "{provider} でアカウントを有効にしても、自動では元に戻りません。",
  "members.companyAccount.noWayIn":
    "この人は、再有効化してもログインする方法がありません。",
  "members.companyAccount.noWayInNow":
    "この人には、現在ログインする方法がありません。",
  "members.companyAccount.ifPassword": "パスワードがある場合:",
  "members.companyAccount.ifNoPassword": "パスワードがない場合:",
  "members.companyAccount.withPassword":
    "プライマリーオーナーがパスワードログインをオンにしてから、再有効化します。本人がログインし、{menu.account} > {menu.loginMethods}でアカウントを連携すると、以前の会話をそのまま使えます。",
  "members.companyAccount.withPasswordNow":
    "プライマリーオーナーがパスワードログインを一時的にオンにします。本人がログインし、{menu.account} > {menu.loginMethods}でアカウントを連携すると、以前の会話をそのまま使えます。",
  "members.companyAccount.withoutPassword":
    "再有効化せずに、同じメールアドレスを招待します。新しいアカウントで始まり、以前の会話は表示されず、以前のアカウントは再有効化できなくなります。",
  "members.companyAccount.withoutPasswordNow":
    "無効化してから、同じメールアドレスを招待します。新しいアカウントで始まり、以前の会話は表示されず、以前のアカウントは再有効化できなくなります。",
  "members.companyAccount.onlyEarlier":
    "会社アカウントは本人がログインして連携する必要がありますが、この人にはログインして連携できる別の方法がありません。以前の方法でログインできない場合は、再有効化しても参加する方法がありません。その場合は、無効な状態のまま、同じメールアドレスを招待してください。新しいアカウントで始まり、以前の会話は表示されず、以前のアカウントは再有効化できなくなります。",
  "members.companyAccount.onlyEarlierNow":
    "会社アカウントは本人がログインして連携する必要がありますが、この人にはログインして連携できる別の方法がありません。以前の方法でログインできない場合は、無効化してから、同じメールアドレスを招待してください。新しいアカウントで始まり、以前の会話は表示されず、以前のアカウントは再有効化できなくなります。",
  "members.companyAccount.toConnect":
    "使い続ける人の場合は、本人がログインし、{menu.account} > {menu.loginMethods}で、今使っているログインサービスのアカウントを連携する必要があります。連携するまで、ログインサービスでは入れません。",
  "members.companyAccount.connects":
    "再有効化したあと、本人が以前の方法でログインし、{menu.account} > {menu.loginMethods}でログインサービスのアカウントを連携する必要があります。",
  "members.companyAccount.notLinked":
    "このメールアドレスの別の会社アカウントがありますが、同じ人のものか確認できないため対応付きません。再有効化したあと、本人が以前の方法でログインし、{menu.account} > {menu.loginMethods}で連携する必要があります。",
  "members.companyAccount.why":
    "{name} さんの会社アカウントが無効のため、Werft だけで有効にすることはできません。先に会社アカウントを有効にしてください。同じアカウントと確認できればここも自動で元に戻り、戻らない場合はここで再有効化できます。",
  "members.companyAccount.off":
    "この人の会社アカウントは無効になっています。先に会社アカウントを有効にしてください。同じアカウントと確認できればここも自動で元に戻り、戻らない場合はここで再有効化できます。",
  "members.companyAccount.apart": "会社アカウントとの対応付けなし",
  "members.companyAccount.apartFor":
    "{name} さんの会社アカウントとの対応付けなし",
  "members.companyAccount.apartIn":
    "{provider} でこの人を無効にしても、Werft では自動で無効になりません。退職した人の場合は、ここで無効にしてください。使い続ける人の場合は、本人がログインし、{menu.account} > {menu.loginMethods}で {provider} のアカウントを連携すると対応付きます。以前の {provider} の連携がある場合は、先に解除してください。",
  "members.companyAccount.apartOff":
    "{provider} でアカウントを有効にしても、自動では元に戻りません。同じ人の場合は、ここで再有効化してください。そのあと本人が以前の方法でログインし、{menu.account} > {menu.loginMethods}で {provider} のアカウントを連携すると対応付きます。",
  "members.companyAccount.ok": "OK",
  "members.companyAccount.kept":
    "{name} さんの会社アカウントが無効になりました。ログインは切断しましたが、プライマリーオーナーのままです。サーバーの運用者が別のオーナーに役割を移すと無効になります。",
  "members.companyAccount.keptHow": "移し方",
};

/**
 * Settings > Sign-in methods: the ways the signed-in person signs in, and
 * what the provider callback says when a provider account is already
 * someone's.
 */
export const loginMethodsKo = {
  "loginMethods.title": "로그인 수단",
  "loginMethods.description":
    "이 계정으로 들어올 때 쓰는 방법입니다. 회사 로그인의 주소가 Werft 주소와 다르면 저절로 연결되지 않으니 여기서 직접 연결합니다.",
  "loginMethods.section": "내 로그인 수단",
  "loginMethods.sectionHint":
    "내 Werft 계정 주소는 {email}입니다. 회사 로그인의 주소가 이와 다르면 [연결]로 연결해야 그 로그인으로 들어올 수 있습니다.",
  "loginMethods.password": "비밀번호",
  "loginMethods.passwordHint": "이메일 주소와 비밀번호로 로그인합니다.",
  "loginMethods.passwordClosed":
    "이 설치에서는 비밀번호 로그인이 닫혀 있습니다.",
  "loginMethods.providerGone": "삭제된 공급자",
  "loginMethods.state.inUse": "사용 중",
  "loginMethods.state.linked": "연결됨",
  "loginMethods.state.notLinked": "연결 안 됨",
  "loginMethods.state.unusable": "지금은 쓸 수 없음",
  "loginMethods.linkedAt": "{at}에 연결",
  "loginMethods.notLinkedHint":
    "이 로그인으로 들어오려면 계정을 연결해야 합니다.",
  "loginMethods.link": "연결",
  "loginMethods.linkNamed": "{name} 로그인 연결",
  "loginMethods.starting": "이동하는 중…",
  "loginMethods.unlink": "연결 해제",
  "loginMethods.unlinkNamed": "{name} 로그인 연결 해제",
  "loginMethods.stale":
    "로그인한 지 10분이 지나 지금은 바꿀 수 없습니다. 로그아웃하고 다시 로그인한 뒤 바꾸세요.",
  "loginMethods.reason.stale":
    "로그인한 지 10분이 지났습니다. 다시 로그인한 뒤 바꾸세요.",
  "loginMethods.reason.last":
    "쓸 수 있는 로그인 수단이 이것뿐이라 연결을 해제할 수 없습니다.",
  "loginMethods.reason.emergencyAdmin":
    "비상 관리자의 비밀번호는 해제할 수 없습니다. 먼저 다른 어드민을 비상 관리자로 지정하세요.",
  "loginMethods.none.title": "켜진 회사 로그인이 없습니다",
  "loginMethods.none.detail":
    "관리자가 회사 로그인을 켜면 이 목록에 나타나고, 여기서 연결할 수 있습니다.",
  "loginMethods.unlinkTitle": "이 회사 로그인을 연결 해제할까요?",
  "loginMethods.unlinkTitle.password": "비밀번호 로그인을 연결 해제할까요?",
  "loginMethods.unlinkConsequence":
    "해제하면 이 로그인으로는 이 계정에 들어올 수 없습니다. 이 로그인으로 들어온 세션은 모두 로그아웃되고, 지금 세션이 그중 하나면 함께 로그아웃됩니다. 나중에 다시 연결할 수 있습니다.",
  "loginMethods.unlinkConsequence.password":
    "비밀번호가 지워지고, 다시 정할 수 없습니다. 비밀번호로 로그인한 세션은 모두 로그아웃되고, 지금 세션이 그중 하나면 함께 로그아웃됩니다.",
  "loginMethods.done.unlinked":
    "{name} 로그인을 해제했습니다. 세션 {count}개가 로그아웃됐습니다.",
  "loginMethods.done.linked":
    "{name} 로그인을 연결했습니다. 이제 이 로그인으로도 같은 계정에 들어옵니다.",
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
  "loginMethods.description":
    "The ways you sign in to this account. A company login that uses a different address from Werft is not connected on its own, so connect it here.",
  "loginMethods.section": "My sign-in methods",
  "loginMethods.sectionHint":
    "Your Werft account address is {email}. If your company login uses a different address, choose Connect to sign in with it.",
  "loginMethods.password": "Password",
  "loginMethods.passwordHint": "Sign in with your email address and password.",
  "loginMethods.passwordClosed":
    "Password sign-in is closed on this installation.",
  "loginMethods.providerGone": "Deleted provider",
  "loginMethods.state.inUse": "In use",
  "loginMethods.state.linked": "Connected",
  "loginMethods.state.notLinked": "Not connected",
  "loginMethods.state.unusable": "Cannot be used now",
  "loginMethods.linkedAt": "connected {at}",
  "loginMethods.notLinkedHint": "Connect your account to sign in this way.",
  "loginMethods.link": "Connect",
  "loginMethods.linkNamed": "Connect {name} login",
  "loginMethods.starting": "Going there…",
  "loginMethods.unlink": "Disconnect",
  "loginMethods.unlinkNamed": "Disconnect {name} login",
  "loginMethods.stale":
    "You signed in more than 10 minutes ago, so nothing can be changed now. Log out, sign in again, then make the change.",
  "loginMethods.reason.stale":
    "You signed in more than 10 minutes ago. Sign in again, then make the change.",
  "loginMethods.reason.last":
    "This is the only way you can sign in, so it cannot be disconnected.",
  "loginMethods.reason.emergencyAdmin":
    "The emergency admin keeps their password. Name another admin as emergency admin first.",
  "loginMethods.none.title": "No company login is turned on",
  "loginMethods.none.detail":
    "When an admin turns on a company login, it appears in this list and you can connect it here.",
  "loginMethods.unlinkTitle": "Disconnect this company login?",
  "loginMethods.unlinkTitle.password": "Disconnect password sign-in?",
  "loginMethods.unlinkConsequence":
    "You can no longer sign in to this account with this login. Every session signed in with it is logged out, this one included if it is one of them. You can connect it again later.",
  "loginMethods.unlinkConsequence.password":
    "Your password is erased and cannot be set again. Every session signed in with the password is logged out, this one included if it is one of them.",
  "loginMethods.done.unlinked":
    "Disconnected the {name} login. {count} sessions were logged out.",
  "loginMethods.done.linked":
    "Connected the {name} login. You now reach the same account with it too.",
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
  "loginMethods.description":
    "このアカウントにログインする方法です。会社ログインのアドレスが Werft のアドレスと違う場合は自動では連携されないので、ここで連携します。",
  "loginMethods.section": "自分のログイン方法",
  "loginMethods.sectionHint":
    "あなたの Werft アカウントのアドレスは {email} です。会社ログインのアドレスが違う場合は [連携] で連携すると、そのログインで入れます。",
  "loginMethods.password": "パスワード",
  "loginMethods.passwordHint": "メールアドレスとパスワードでログインします。",
  "loginMethods.passwordClosed":
    "このインストールではパスワードログインは閉じられています。",
  "loginMethods.providerGone": "削除されたプロバイダー",
  "loginMethods.state.inUse": "使用中",
  "loginMethods.state.linked": "連携済み",
  "loginMethods.state.notLinked": "未連携",
  "loginMethods.state.unusable": "今は使用できません",
  "loginMethods.linkedAt": "{at} に連携",
  "loginMethods.notLinkedHint":
    "このログインで入るにはアカウントの連携が必要です。",
  "loginMethods.link": "連携",
  "loginMethods.linkNamed": "{name} ログインを連携",
  "loginMethods.starting": "移動中…",
  "loginMethods.unlink": "連携を解除",
  "loginMethods.unlinkNamed": "{name} ログインの連携を解除",
  "loginMethods.stale":
    "ログインしてから 10 分が過ぎたため、今は変更できません。ログアウトしてもう一度ログインしてから変更してください。",
  "loginMethods.reason.stale":
    "ログインしてから 10 分が過ぎました。もう一度ログインしてから変更してください。",
  "loginMethods.reason.last":
    "使用できるログイン方法がこれだけのため、連携を解除できません。",
  "loginMethods.reason.emergencyAdmin":
    "緊急管理者のパスワードは解除できません。先に別の管理者を緊急管理者に指定してください。",
  "loginMethods.none.title": "有効な会社ログインがありません",
  "loginMethods.none.detail":
    "管理者が会社ログインを有効にすると、この一覧に表示され、ここで連携できます。",
  "loginMethods.unlinkTitle": "この会社ログインの連携を解除しますか？",
  "loginMethods.unlinkTitle.password": "パスワードログインを解除しますか？",
  "loginMethods.unlinkConsequence":
    "解除すると、このログインではこのアカウントに入れなくなります。このログインで入ったセッションはすべてログアウトされ、現在のセッションもその一つなら同じくログアウトされます。あとでまた連携できます。",
  "loginMethods.unlinkConsequence.password":
    "パスワードは消去され、設定し直すことはできません。パスワードでログインしたセッションはすべてログアウトされ、現在のセッションがその一つであれば一緒にログアウトされます。",
  "loginMethods.done.unlinked":
    "{name} ログインの連携を解除しました。セッションを {count} 件ログアウトしました。",
  "loginMethods.done.linked":
    "{name} ログインを連携しました。このログインでも同じアカウントに入れます。",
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

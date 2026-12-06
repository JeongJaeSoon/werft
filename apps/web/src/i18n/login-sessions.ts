/** The signed-in person's own sign-ins, under personal settings. */
export const loginSessionsKo = {
  "loginSessions.title": "로그인 세션",
  "loginSessions.description":
    "이 계정으로 로그인된 브라우저입니다. 모르는 곳이 있으면 끊으세요. 접속 주소와 위치는 저장하지 않습니다.",
  "loginSessions.listTitle": "로그인 세션 목록",
  "loginSessions.empty": "로그인된 세션이 없습니다.",
  "loginSessions.current": "지금 이 기기",
  "loginSessions.unknownBrowser": "알 수 없는 브라우저",
  "loginSessions.browserOn": "{os}의 {browser}",
  "loginSessions.methodLabel": "로그인 방법",
  "loginSessions.method.password": "비밀번호",
  "loginSessions.method.oidc": "OIDC 공급자",
  "loginSessions.method.unknown": "기록 없음",
  "loginSessions.signedInAt": "로그인: {at}",
  "loginSessions.lastSeenAt": "마지막 사용: {at}",
  "loginSessions.lastSeenNone": "마지막 사용: 기록 없음",
  "loginSessions.expiresAt": "만료: {at}",
  "loginSessions.lastSeenNote":
    "마지막 사용 시각은 한 시간에 한 번까지만 바뀝니다.",
  "loginSessions.revoke": "끊기",
  "loginSessions.revokeFor": "{session} 로그인 끊기",
  "loginSessions.revokeTitle": "이 로그인을 끊을까요?",
  "loginSessions.revokeConsequence":
    "그 브라우저는 다음 요청부터 로그아웃됩니다. 다시 쓰려면 다시 로그인해야 합니다.",
  "loginSessions.revokeCurrentTitle": "이 기기에서 로그아웃할까요?",
  "loginSessions.revokeCurrentConsequence":
    "지금 쓰는 이 브라우저의 로그인을 끊습니다. 끊으면 로그인 화면으로 갑니다.",
  "loginSessions.revoked": "로그인을 끊었습니다.",
  "loginSessions.alreadyGone":
    "이미 끝난 로그인입니다. 목록을 다시 읽었습니다.",
  "loginSessions.revokeOthers": "다른 곳 모두 끊기",
  "loginSessions.revokeOthersTitle": "이 기기 말고 모든 로그인을 끊을까요?",
  "loginSessions.revokeOthersConsequence":
    "지금 쓰는 이 브라우저만 로그인된 채로 남습니다. 다른 브라우저는 다음 요청부터 로그아웃됩니다.",
  "loginSessions.revokedOthers": "다른 로그인 {count}개를 끊었습니다.",
  "loginSessions.revokedOthersNone":
    "끊을 다른 로그인이 없었습니다. 목록을 다시 읽었습니다.",
};

export const loginSessionsEn: Record<keyof typeof loginSessionsKo, string> = {
  "loginSessions.title": "Sign-in sessions",
  "loginSessions.description":
    "Browsers signed in to this account. End any you do not recognise. No address or location is stored.",
  "loginSessions.listTitle": "Sign-in sessions",
  "loginSessions.empty": "No sessions are signed in.",
  "loginSessions.current": "This device",
  "loginSessions.unknownBrowser": "Unknown browser",
  "loginSessions.browserOn": "{browser} on {os}",
  "loginSessions.methodLabel": "Signed in with",
  "loginSessions.method.password": "Password",
  "loginSessions.method.oidc": "OIDC provider",
  "loginSessions.method.unknown": "Not recorded",
  "loginSessions.signedInAt": "Signed in: {at}",
  "loginSessions.lastSeenAt": "Last used: {at}",
  "loginSessions.lastSeenNone": "Last used: not recorded",
  "loginSessions.expiresAt": "Expires: {at}",
  "loginSessions.lastSeenNote":
    "The last-used time changes at most once an hour.",
  "loginSessions.revoke": "End",
  "loginSessions.revokeFor": "End sign-in: {session}",
  "loginSessions.revokeTitle": "End this sign-in?",
  "loginSessions.revokeConsequence":
    "That browser is signed out from its next request. It has to sign in again to be used.",
  "loginSessions.revokeCurrentTitle": "Sign out on this device?",
  "loginSessions.revokeCurrentConsequence":
    "This ends the sign-in of the browser you are using now, and takes you to the sign-in page.",
  "loginSessions.revoked": "Sign-in ended.",
  "loginSessions.alreadyGone":
    "That sign-in had already ended. The list has been read again.",
  "loginSessions.revokeOthers": "End all other sessions",
  "loginSessions.revokeOthersTitle": "End every sign-in but this device?",
  "loginSessions.revokeOthersConsequence":
    "Only the browser you are using now stays signed in. Others are signed out from their next request.",
  "loginSessions.revokedOthers": "Ended {count} other sign-ins.",
  "loginSessions.revokedOthersNone":
    "There were no other sign-ins to end. The list has been read again.",
};

export const loginSessionsJa: Record<keyof typeof loginSessionsKo, string> = {
  "loginSessions.title": "ログインセッション",
  "loginSessions.description":
    "このアカウントでログインしているブラウザです。心当たりのないものは切断してください。接続元のアドレスや位置は保存しません。",
  "loginSessions.listTitle": "ログインセッション一覧",
  "loginSessions.empty": "ログイン中のセッションはありません。",
  "loginSessions.current": "このデバイス",
  "loginSessions.unknownBrowser": "不明なブラウザ",
  "loginSessions.browserOn": "{os} の {browser}",
  "loginSessions.methodLabel": "ログイン方法",
  "loginSessions.method.password": "パスワード",
  "loginSessions.method.oidc": "OIDC プロバイダー",
  "loginSessions.method.unknown": "記録なし",
  "loginSessions.signedInAt": "ログイン: {at}",
  "loginSessions.lastSeenAt": "最終利用: {at}",
  "loginSessions.lastSeenNone": "最終利用: 記録なし",
  "loginSessions.expiresAt": "有効期限: {at}",
  "loginSessions.lastSeenNote":
    "最終利用時刻は 1 時間に 1 回までしか変わりません。",
  "loginSessions.revoke": "切断",
  "loginSessions.revokeFor": "{session} のログインを切断",
  "loginSessions.revokeTitle": "このログインを切断しますか？",
  "loginSessions.revokeConsequence":
    "そのブラウザは次のリクエストからログアウトされます。使うには再度ログインが必要です。",
  "loginSessions.revokeCurrentTitle": "このデバイスからログアウトしますか？",
  "loginSessions.revokeCurrentConsequence":
    "いま使っているこのブラウザのログインを切断し、ログイン画面に移ります。",
  "loginSessions.revoked": "ログインを切断しました。",
  "loginSessions.alreadyGone":
    "すでに終了したログインでした。一覧を読み直しました。",
  "loginSessions.revokeOthers": "ほかをすべて切断",
  "loginSessions.revokeOthersTitle":
    "このデバイス以外のログインをすべて切断しますか？",
  "loginSessions.revokeOthersConsequence":
    "いま使っているこのブラウザだけがログインしたまま残ります。ほかのブラウザは次のリクエストからログアウトされます。",
  "loginSessions.revokedOthers": "ほかのログインを {count} 件切断しました。",
  "loginSessions.revokedOthersNone":
    "切断するほかのログインはありませんでした。一覧を読み直しました。",
};

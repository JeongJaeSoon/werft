/** The signed-in person's own sign-ins, a section of "My account". */
export const loginSessionsKo = {
  "loginSessions.description":
    "이 계정으로 로그인된 브라우저입니다. 모르는 곳이 있으면 로그아웃하세요. 접속 주소와 위치는 저장하지 않습니다.",
  "loginSessions.listTitle": "로그인한 기기 목록",
  "loginSessions.empty": "로그인한 기기가 없습니다.",
  "loginSessions.current": "이 기기",
  "loginSessions.browser": "브라우저",
  "loginSessions.unknownBrowser": "알 수 없는 브라우저",
  "loginSessions.browserOn": "{os}의 {browser}",
  "loginSessions.methodLabel": "로그인 방법",
  "loginSessions.method.password": "비밀번호",
  "loginSessions.method.oidc": "OIDC 공급자",
  "loginSessions.notRecorded": "기록 없음",
  "loginSessions.signedIn": "로그인",
  "loginSessions.lastSeen": "마지막 사용",
  "loginSessions.expires": "만료",
  "loginSessions.lastSeenNote":
    "마지막 사용 시각은 한 시간에 한 번까지만 바뀝니다.",
  "loginSessions.revoke": "로그아웃",
  "loginSessions.revokeFor": "{session} 로그아웃",
  "loginSessions.revokeTitle": "이 브라우저를 로그아웃할까요?",
  "loginSessions.revokeConsequence":
    "그 브라우저는 다음 요청부터 로그아웃됩니다. 다시 쓰려면 다시 로그인해야 합니다.",
  "loginSessions.revokeCurrentTitle": "이 기기에서 로그아웃할까요?",
  "loginSessions.revokeCurrentConsequence":
    "지금 쓰는 이 브라우저에서 로그아웃하고 로그인 화면으로 갑니다.",
  "loginSessions.revoked": "그 브라우저를 로그아웃했습니다.",
  "loginSessions.alreadyGone":
    "이미 끝난 로그인입니다. 목록을 다시 읽었습니다.",
  "loginSessions.revokeOthers": "다른 기기 모두 로그아웃",
  "loginSessions.revokeOthersTitle": "이 기기 말고 모두 로그아웃할까요?",
  "loginSessions.revokeOthersConsequence":
    "지금 쓰는 이 브라우저만 로그인된 채로 남습니다. 다른 브라우저는 다음 요청부터 로그아웃됩니다.",
  "loginSessions.revokedOthers": "다른 로그인 {count}개를 로그아웃했습니다.",
  "loginSessions.revokedOthersNone":
    "로그아웃할 다른 기기가 없었습니다. 목록을 다시 읽었습니다.",
};

export const loginSessionsEn: Record<keyof typeof loginSessionsKo, string> = {
  "loginSessions.description":
    "Browsers signed in to this account. Log out any you do not recognise. No address or location is stored.",
  "loginSessions.listTitle": "Signed-in devices",
  "loginSessions.empty": "No devices are signed in.",
  "loginSessions.current": "This device",
  "loginSessions.browser": "Browser",
  "loginSessions.unknownBrowser": "Unknown browser",
  "loginSessions.browserOn": "{browser} on {os}",
  "loginSessions.methodLabel": "Signed in with",
  "loginSessions.method.password": "Password",
  "loginSessions.method.oidc": "OIDC provider",
  "loginSessions.notRecorded": "Not recorded",
  "loginSessions.signedIn": "Signed in",
  "loginSessions.lastSeen": "Last used",
  "loginSessions.expires": "Expires",
  "loginSessions.lastSeenNote":
    "The last-used time changes at most once an hour.",
  "loginSessions.revoke": "Log out",
  "loginSessions.revokeFor": "Log out {session}",
  "loginSessions.revokeTitle": "Log out this browser?",
  "loginSessions.revokeConsequence":
    "That browser is logged out from its next request. It has to sign in again to be used.",
  "loginSessions.revokeCurrentTitle": "Log out on this device?",
  "loginSessions.revokeCurrentConsequence":
    "This logs out the browser you are using now and takes you to the sign-in page.",
  "loginSessions.revoked": "That browser is logged out.",
  "loginSessions.alreadyGone":
    "That sign-in had already ended. The list has been read again.",
  "loginSessions.revokeOthers": "Sign out everywhere else",
  "loginSessions.revokeOthersTitle": "Sign out everywhere but this device?",
  "loginSessions.revokeOthersConsequence":
    "Only the browser you are using now stays signed in. Others are signed out from their next request.",
  "loginSessions.revokedOthers": "Signed out {count} other sign-ins.",
  "loginSessions.revokedOthersNone":
    "There were no other devices to sign out. The list has been read again.",
};

export const loginSessionsJa: Record<keyof typeof loginSessionsKo, string> = {
  "loginSessions.description":
    "このアカウントでログインしているブラウザです。心当たりのないものはログアウトしてください。接続元のアドレスや位置は保存しません。",
  "loginSessions.listTitle": "ログイン中の端末一覧",
  "loginSessions.empty": "ログイン中の端末はありません。",
  "loginSessions.current": "この端末",
  "loginSessions.browser": "ブラウザ",
  "loginSessions.unknownBrowser": "不明なブラウザ",
  "loginSessions.browserOn": "{os} の {browser}",
  "loginSessions.methodLabel": "ログイン方法",
  "loginSessions.method.password": "パスワード",
  "loginSessions.method.oidc": "OIDC プロバイダー",
  "loginSessions.notRecorded": "記録なし",
  "loginSessions.signedIn": "ログイン",
  "loginSessions.lastSeen": "最終利用",
  "loginSessions.expires": "有効期限",
  "loginSessions.lastSeenNote":
    "最終利用時刻は 1 時間に 1 回までしか変わりません。",
  "loginSessions.revoke": "ログアウト",
  "loginSessions.revokeFor": "{session} をログアウト",
  "loginSessions.revokeTitle": "このブラウザをログアウトしますか？",
  "loginSessions.revokeConsequence":
    "そのブラウザは次のリクエストからログアウトされます。使うには再度ログインが必要です。",
  "loginSessions.revokeCurrentTitle": "この端末からログアウトしますか？",
  "loginSessions.revokeCurrentConsequence":
    "いま使っているこのブラウザからログアウトし、ログイン画面に移ります。",
  "loginSessions.revoked": "そのブラウザをログアウトしました。",
  "loginSessions.alreadyGone":
    "すでに終了したログインでした。一覧を読み直しました。",
  "loginSessions.revokeOthers": "ほかの端末をすべてログアウト",
  "loginSessions.revokeOthersTitle": "この端末以外をすべてログアウトしますか？",
  "loginSessions.revokeOthersConsequence":
    "いま使っているこのブラウザだけがログインしたまま残ります。ほかのブラウザは次のリクエストからログアウトされます。",
  "loginSessions.revokedOthers":
    "ほかのログインを {count} 件ログアウトしました。",
  "loginSessions.revokedOthersNone":
    "ログアウトするほかの端末はありませんでした。一覧を読み直しました。",
};

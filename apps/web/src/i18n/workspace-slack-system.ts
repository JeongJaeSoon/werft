export const workspaceSlackSystemKo = {
  "slackSystem.title": "Werft 알림",
  "slackSystem.hint":
    "구성원에게 계정 소식을 DM으로 보내고, Slack 계정을 연결할 때도 쓰는 앱입니다. 워크스페이스에 하나 있습니다. 에이전트가 아니어서 말을 걸거나 일을 맡길 수 없고, 에이전트나 루틴이 보내는 앱으로 고를 수도 없습니다.",
  "slackSystem.nameRule":
    "Slack에서 보이는 이름은 프라이머리 오너의 화면 언어를 따릅니다.",
  "slackSystem.nameKept.title":
    "Slack에서 앱 이름을 확인하거나 바꾸지 못했습니다",
  "slackSystem.nameKept.token":
    "App Configuration Token을 쓸 수 없습니다. 위에서 다시 등록하면 한 시간 안에 Werft가 이름을 맞춥니다. 그때까지 알림은 지금 이름으로 갑니다.",
  "slackSystem.nameKept.refused":
    "Slack이 이름을 바꾸는 요청을 거절했습니다. 한 시간마다 다시 시도합니다. 그때까지 알림은 지금 이름으로 갑니다.",
  "slackSystem.nameKept.noAnswer":
    "Slack에서 답을 받지 못했습니다. 한 시간마다 다시 시도합니다. 그때까지 알림은 지금 이름으로 갑니다.",
  "slackSystem.connected": "연결됨",
  "slackSystem.broken": "끊김",
  "slackSystem.notInstalled": "설치 전",
  "slackSystem.team": "Slack 워크스페이스 {team}",
  "slackSystem.installedBy": "{who} 님이 {at}에 설치",
  "slackSystem.installedAt": "{at}에 설치",
  "slackSystem.install.title": "알림을 Slack으로 보내려면 설치하세요",
  "slackSystem.install.hint":
    "누르면 Slack의 승인 화면이 열립니다. 이름, 아이콘, 권한은 Werft가 미리 채웁니다. 요청하는 권한은 메시지 보내기(chat:write) 하나입니다. 설치하기 전에는 알림이 콘솔에만 보입니다.",
  "slackSystem.install.action": "Slack에 설치",
  "slackSystem.install.starting": "Slack으로 이동하는 중…",
  "slackSystem.install.noToken":
    "먼저 위에서 App Configuration Token을 등록하세요. 앱을 만들고 고칠 때 씁니다.",
  "slackSystem.broken.title": "Slack에서 이 앱의 연결이 끊겼습니다",
  "slackSystem.broken.hint":
    "{at}에 확인했습니다. 그동안의 알림은 콘솔에 남아 있고, 다시 설치해도 지난 알림을 DM으로 다시 보내지는 않습니다.",
  "slackSystem.broken.action": "다시 설치",
  "slackSystem.reach": "DM을 받을 수 있는 구성원",
  "slackSystem.reach.hint":
    "Slack 계정을 연결한 활성 구성원에게만 보냅니다. 연결하지 않은 사람은 콘솔에서 봅니다. 이메일이 같다고 짐작해 보내지 않습니다.",
  "slackSystem.reach.value": "활성 {active}명 중 {reachable}명",
  "slackSystem.last": "마지막 전송",
  "slackSystem.last.none": "아직 보낸 알림이 없습니다",
  "slackSystem.last.sending": "보내는 중",
  "slackSystem.last.sent": "보냄",
  "slackSystem.last.failed": "보내지 못함",
  "slackSystem.last.uncertain": "보냈는지 확인하지 못함",
  "slackSystem.test": "나에게 시험 알림",
  "slackSystem.test.unlinked":
    "내 Slack 계정을 연결하지 않아 시험 알림을 받을 수 없습니다.",
  "slackSystem.test.link": "Slack 계정 연결하기",
  "slackSystem.test.queued":
    "내 Slack으로 시험 알림을 보내는 중입니다. 결과는 마지막 전송에 나옵니다.",
  "slackSystem.off": "알림 연결 해제",
  "slackSystem.off.hint":
    "알림 DM이 멈추고 콘솔에만 남습니다. 구성원의 Slack 계정 연결은 그대로입니다.",
  "slackSystem.off.action": "연결 해제",
  "slackSystem.off.title": "알림 연결을 해제할까요?",
  "slackSystem.off.done":
    "알림 연결을 해제했습니다. 이제 알림은 콘솔에만 보입니다.",
  "slackSystem.off.tokenKept":
    "알림 연결을 해제했습니다. 다만 Slack에 봇 토큰을 폐기해 달라고 한 요청을 확인하지 못했습니다. 확실히 하려면 Slack의 앱 관리 화면에서 이 앱을 삭제하세요.",
  "slackSystem.notices": "보내는 알림",
  "slackSystem.notices.hint":
    "구성원이 끌 수 없는 알림입니다. 같은 내용이 콘솔에도 늘 남습니다.",
  "slackSystem.notices.what": "알림",
  "slackSystem.notices.who": "받는 사람",
  "slackSystem.notices.where": "콘솔에서 보이는 곳",
  "slackSystem.notices.key": "어드민이 개인 API 키를 폐기함",
  "slackSystem.notices.key.who": "키 주인",
  "slackSystem.notices.key.where": "콘솔 위 알림 띠, 내 API 키",
  "slackSystem.notices.received": "프라이머리 오너가 됨",
  "slackSystem.notices.received.who": "넘겨받은 사람",
  "slackSystem.notices.received.where": "콘솔 위 알림 띠",
  "slackSystem.notices.given": "프라이머리 오너를 넘김",
  "slackSystem.notices.given.who": "넘긴 사람",
  "slackSystem.notices.given.where": "콘솔 위 알림 띠, 감사 기록",
  "slackSystem.notices.ended":
    "다른 어드민이 Werft 알림 앱을 해제하거나 삭제함",
  "slackSystem.notices.ended.who": "프라이머리 오너",
  "slackSystem.notices.ended.where": "콘솔 위 알림 띠, 감사 기록",
  "slackSystem.notices.hidden": "어드민이 대화를 숨김",
  "slackSystem.notices.hidden.who": "프라이머리 오너",
  "slackSystem.notices.hidden.where": "세션 > 숨긴 대화",
  "slackSystem.notices.hiddenYours": "말하던 대화를 어드민이 숨김",
  "slackSystem.notices.hiddenYours.who": "그 대화에서 말한 사람",
  "slackSystem.notices.hiddenYours.where": "그 대화의 주소",
  "slackSystem.notices.hideDone": "숨겨 달라고 부탁한 대화를 숨김",
  "slackSystem.notices.hideDone.who": "부탁한 사람",
  "slackSystem.notices.hideDone.where": "그 대화의 주소",
  "slackSystem.notices.hideRefused": "숨겨 달라고 부탁한 대화를 숨기지 않음",
  "slackSystem.notices.hideRefused.who": "부탁한 사람",
  "slackSystem.notices.hideRefused.where": "그 대화가 그대로 보임",
  "slackSystem.notices.hideAsked": "대화 숨기기 부탁이 옴",
  "slackSystem.notices.hideAsked.who": "부탁한 사람이 아닌 어드민 모두",
  "slackSystem.notices.hideAsked.where": "세션 > 숨긴 대화",
  "slackSystem.notices.approve": "새 버전에서 승인할 Slack 앱이 생김",
  "slackSystem.notices.approve.who":
    "그 앱을 승인할 수 있는 사람(어드민, 에이전트 관리자)",
  "slackSystem.notices.approve.where": "에이전트 > Slack 앱 승인",
  "slackSystem.installed":
    "Werft 알림 앱을 설치했습니다. 이제 보안 알림을 Slack DM으로도 보냅니다.",
  "slackSystem.back": "Slack 설정으로",
  "slackSystem.error.config":
    "App Configuration Token을 쓸 수 없습니다. Slack 설정에서 토큰을 다시 등록하세요.",
  "slackSystem.error.creating":
    "앱을 만드는 중입니다. 잠시 뒤 다시 시도하세요.",
  "slackSystem.error.denied":
    "Slack에서 설치를 승인하지 않았습니다. Slack 설정에서 다시 설치할 수 있습니다.",
  "slackSystem.error.expired":
    "설치 링크가 만료됐거나 이미 사용됐습니다. Slack 설정에서 다시 설치하세요.",
  "slackSystem.error.rejected":
    "Slack이 준 앱이나 워크스페이스, 권한이 요청한 것과 달라 설치하지 못했습니다. Slack 설정에서 다시 설치하세요.",
  "slackSystem.error.noAnswer":
    "Slack이 응답하지 않아 설치를 끝내지 못했습니다. Slack 설정에서 다시 설치하세요.",
  "slackSystem.error.gone": "Werft 알림 앱이 연결되어 있지 않습니다.",
};

export const workspaceSlackSystemEn: Record<
  keyof typeof workspaceSlackSystemKo,
  string
> = {
  "slackSystem.title": "Werft Notifications",
  "slackSystem.hint":
    "The app that sends members news about their accounts by DM and is used to link Slack accounts. A workspace has one. It is not an agent: nobody can talk to it or give it work, and no agent or routine can send through it.",
  "slackSystem.nameRule":
    "Its name in Slack follows the primary owner's display language.",
  "slackSystem.nameKept.title":
    "Could not check or change the app's name in Slack",
  "slackSystem.nameKept.token":
    "The App Configuration Token cannot be used. Add it again above and Werft updates the name within an hour. Until then notices go out under the current name.",
  "slackSystem.nameKept.refused":
    "Slack refused the change of name. Werft tries again every hour. Until then notices go out under the current name.",
  "slackSystem.nameKept.noAnswer":
    "Slack did not answer. Werft tries again every hour. Until then notices go out under the current name.",
  "slackSystem.connected": "Connected",
  "slackSystem.broken": "Disconnected",
  "slackSystem.notInstalled": "Not installed",
  "slackSystem.team": "Slack workspace {team}",
  "slackSystem.installedBy": "installed by {who} on {at}",
  "slackSystem.installedAt": "installed on {at}",
  "slackSystem.install.title": "Install it to send notices to Slack",
  "slackSystem.install.hint":
    "This opens Slack's approval screen. Werft fills in the name, icon and permissions. It asks for one permission: sending messages (chat:write). Until then notices show in the console only.",
  "slackSystem.install.action": "Install to Slack",
  "slackSystem.install.starting": "Going to Slack…",
  "slackSystem.install.noToken":
    "Add an App Configuration Token above first. It is used to create and change the app.",
  "slackSystem.broken.title": "This app was disconnected in Slack",
  "slackSystem.broken.hint":
    "Found on {at}. Notices since then are in the console. Reinstalling does not send past notices again.",
  "slackSystem.broken.action": "Reinstall",
  "slackSystem.reach": "Members who can get a DM",
  "slackSystem.reach.hint":
    "Only active members who linked their Slack account. Others see notices in the console. Werft never guesses a person from a matching email.",
  "slackSystem.reach.value": "{reachable} of {active} active",
  "slackSystem.last": "Last sent",
  "slackSystem.last.none": "No notices sent yet",
  "slackSystem.last.sending": "sending",
  "slackSystem.last.sent": "sent",
  "slackSystem.last.failed": "not sent",
  "slackSystem.last.uncertain": "could not confirm it was sent",
  "slackSystem.test": "Send me a test",
  "slackSystem.test.unlinked":
    "Your Slack account is not linked, so you cannot get a test notice.",
  "slackSystem.test.link": "Link your Slack account",
  "slackSystem.test.queued":
    "Sending a test notice to your Slack. The result shows under Last sent.",
  "slackSystem.off": "Disconnect notices",
  "slackSystem.off.hint":
    "Notice DMs stop and stay in the console only. Members' linked Slack accounts are kept.",
  "slackSystem.off.action": "Disconnect",
  "slackSystem.off.title": "Disconnect notices?",
  "slackSystem.off.done":
    "Disconnected notices. They now show in the console only.",
  "slackSystem.off.tokenKept":
    "Disconnected notices, but could not confirm that Slack revoked the bot token. To be sure, delete the app in Slack's app settings.",
  "slackSystem.notices": "Notices it sends",
  "slackSystem.notices.hint":
    "Members cannot turn these notices off. The same facts always stay in the console.",
  "slackSystem.notices.what": "Notice",
  "slackSystem.notices.who": "Sent to",
  "slackSystem.notices.where": "In the console",
  "slackSystem.notices.key": "An admin revoked a personal API key",
  "slackSystem.notices.key.who": "The key's owner",
  "slackSystem.notices.key.where":
    "The bar at the top of the console, My API keys",
  "slackSystem.notices.received": "Became the primary owner",
  "slackSystem.notices.received.who": "The person who received it",
  "slackSystem.notices.received.where": "The bar at the top of the console",
  "slackSystem.notices.given": "Transferred the primary owner role",
  "slackSystem.notices.given.who": "The person who gave it",
  "slackSystem.notices.given.where":
    "The bar at the top of the console, Audit log",
  "slackSystem.notices.ended":
    "Another admin disconnected or deleted the Werft Notifications app",
  "slackSystem.notices.ended.who": "The primary owner",
  "slackSystem.notices.ended.where":
    "The bar at the top of the console, Audit log",
  "slackSystem.notices.hidden": "An admin hid a conversation",
  "slackSystem.notices.hidden.who": "The primary owner",
  "slackSystem.notices.hidden.where": "Sessions > Hidden conversations",
  "slackSystem.notices.hiddenYours": "An admin hid a conversation you spoke in",
  "slackSystem.notices.hiddenYours.who": "Who spoke in it",
  "slackSystem.notices.hiddenYours.where": "The conversation's address",
  "slackSystem.notices.hideDone":
    "A conversation asked to be hidden was hidden",
  "slackSystem.notices.hideDone.who": "The person who asked",
  "slackSystem.notices.hideDone.where": "The conversation's address",
  "slackSystem.notices.hideRefused":
    "A conversation asked to be hidden stays visible",
  "slackSystem.notices.hideRefused.who": "The person who asked",
  "slackSystem.notices.hideRefused.where": "The conversation, still there",
  "slackSystem.notices.hideAsked": "Someone asked to hide a conversation",
  "slackSystem.notices.hideAsked.who": "Every admin but the one who asked",
  "slackSystem.notices.hideAsked.where": "Sessions > Hidden conversations",
  "slackSystem.notices.approve": "A new version has Slack apps to approve",
  "slackSystem.notices.approve.who":
    "People who can approve them (admins, agent admins)",
  "slackSystem.notices.approve.where": "Agents > Slack app approvals",
  "slackSystem.installed":
    "Installed the Werft Notifications app. Security notices now also go out by Slack DM.",
  "slackSystem.back": "To Slack settings",
  "slackSystem.error.config":
    "The App Configuration Token cannot be used. Add it again in Slack settings.",
  "slackSystem.error.creating":
    "The app is being created. Try again in a moment.",
  "slackSystem.error.denied":
    "The install was not approved in Slack. You can install again from Slack settings.",
  "slackSystem.error.expired":
    "The installation link expired or was already used. Install again from Slack settings.",
  "slackSystem.error.rejected":
    "Slack answered with a different app, workspace or permissions than requested, so the app was not installed. Install again from Slack settings.",
  "slackSystem.error.noAnswer":
    "Slack did not answer, so the install could not finish. Install again from Slack settings.",
  "slackSystem.error.gone": "The Werft Notifications app is not connected.",
};

export const workspaceSlackSystemJa: Record<
  keyof typeof workspaceSlackSystemKo,
  string
> = {
  "slackSystem.title": "Werft 通知",
  "slackSystem.hint":
    "メンバーにアカウントのお知らせを DM で送り、Slack アカウントの連携にも使うアプリです。ワークスペースに1つあります。エージェントではないため、話しかけたり仕事を依頼したりはできません。エージェントやルーティンの送信元にも選べません。",
  "slackSystem.nameRule":
    "Slack に表示される名前は、プライマリーオーナーの表示言語に従います。",
  "slackSystem.nameKept.title":
    "Slack のアプリ名を確認または変更できませんでした",
  "slackSystem.nameKept.token":
    "App Configuration Token を使えません。上で登録し直すと、1時間以内に Werft が名前を更新します。それまで通知は今の名前で届きます。",
  "slackSystem.nameKept.refused":
    "Slack が名前の変更を拒否しました。1時間ごとに再試行します。それまで通知は今の名前で届きます。",
  "slackSystem.nameKept.noAnswer":
    "Slack から応答がありませんでした。1時間ごとに再試行します。それまで通知は今の名前で届きます。",
  "slackSystem.connected": "接続済み",
  "slackSystem.broken": "切断",
  "slackSystem.notInstalled": "未インストール",
  "slackSystem.team": "Slack ワークスペース {team}",
  "slackSystem.installedBy": "{who} さんが {at} にインストール",
  "slackSystem.installedAt": "{at} にインストール",
  "slackSystem.install.title": "通知を Slack に送るにはインストールが必要です",
  "slackSystem.install.hint":
    "押すと Slack の承認画面が開きます。名前・アイコン・権限は Werft が設定済みです。求める権限は、メッセージの送信（chat:write）の1つだけです。インストールするまで、通知はコンソールにのみ表示されます。",
  "slackSystem.install.action": "Slack にインストール",
  "slackSystem.install.starting": "Slack へ移動しています…",
  "slackSystem.install.noToken":
    "先に上の App Configuration Token を登録してください。アプリの作成と変更に使います。",
  "slackSystem.broken.title": "Slack でこのアプリの接続が切れました",
  "slackSystem.broken.hint":
    "{at} に確認しました。その間の通知はコンソールに残っています。再インストールしても、過去の通知は DM で再送しません。",
  "slackSystem.broken.action": "再インストール",
  "slackSystem.reach": "DM を受け取れるメンバー",
  "slackSystem.reach.hint":
    "Slack アカウントを連携した有効なメンバーにのみ送ります。連携していない人はコンソールで確認します。メールアドレスの一致から推測して送ることはありません。",
  "slackSystem.reach.value": "有効な{active}名のうち{reachable}名",
  "slackSystem.last": "最終送信",
  "slackSystem.last.none": "送信した通知はまだありません",
  "slackSystem.last.sending": "送信中",
  "slackSystem.last.sent": "送信済み",
  "slackSystem.last.failed": "送信できませんでした",
  "slackSystem.last.uncertain": "送信されたか確認できません",
  "slackSystem.test": "自分にテスト通知",
  "slackSystem.test.unlinked":
    "自分の Slack アカウントを連携していないため、テスト通知を受け取れません。",
  "slackSystem.test.link": "Slack アカウントを連携する",
  "slackSystem.test.queued":
    "自分の Slack にテスト通知を送信しています。結果は「最終送信」に表示されます。",
  "slackSystem.off": "通知の接続を解除",
  "slackSystem.off.hint":
    "通知の DM が止まり、コンソールにのみ残ります。メンバーの Slack アカウント連携はそのままです。",
  "slackSystem.off.action": "接続を解除",
  "slackSystem.off.title": "通知の接続を解除しますか？",
  "slackSystem.off.done":
    "通知の接続を解除しました。通知はコンソールにのみ表示されます。",
  "slackSystem.off.tokenKept":
    "通知の接続を解除しました。ただし、Slack でボットトークンが失効したことを確認できませんでした。確実にするには、Slack のアプリ管理画面でこのアプリを削除してください。",
  "slackSystem.notices": "送信する通知",
  "slackSystem.notices.hint":
    "メンバーがオフにできない通知です。同じ内容は常にコンソールにも残ります。",
  "slackSystem.notices.what": "通知",
  "slackSystem.notices.who": "送信先",
  "slackSystem.notices.where": "コンソールの表示場所",
  "slackSystem.notices.key": "管理者が個人 API キーを失効",
  "slackSystem.notices.key.who": "キーの所有者",
  "slackSystem.notices.key.where": "コンソール上部の通知バー、自分の API キー",
  "slackSystem.notices.received": "プライマリーオーナーに就任",
  "slackSystem.notices.received.who": "引き継いだ人",
  "slackSystem.notices.received.where": "コンソール上部の通知バー",
  "slackSystem.notices.given": "プライマリーオーナーを譲渡",
  "slackSystem.notices.given.who": "譲渡した人",
  "slackSystem.notices.given.where": "コンソール上部の通知バー、監査ログ",
  "slackSystem.notices.ended":
    "ほかの管理者が Werft 通知アプリを解除または削除",
  "slackSystem.notices.ended.who": "プライマリーオーナー",
  "slackSystem.notices.ended.where": "コンソール上部の通知バー、監査ログ",
  "slackSystem.notices.hidden": "管理者が会話を非表示",
  "slackSystem.notices.hidden.who": "プライマリーオーナー",
  "slackSystem.notices.hidden.where": "セッション > 非表示の会話",
  "slackSystem.notices.hiddenYours": "参加していた会話を管理者が非表示",
  "slackSystem.notices.hiddenYours.who": "その会話で発言した人",
  "slackSystem.notices.hiddenYours.where": "その会話の URL",
  "slackSystem.notices.hideDone": "依頼された会話を非表示",
  "slackSystem.notices.hideDone.who": "依頼した人",
  "slackSystem.notices.hideDone.where": "その会話の URL",
  "slackSystem.notices.hideRefused": "依頼された会話を非表示にしないと決定",
  "slackSystem.notices.hideRefused.who": "依頼した人",
  "slackSystem.notices.hideRefused.where": "その会話がそのまま表示される",
  "slackSystem.notices.hideAsked": "会話を非表示にする依頼が届いた",
  "slackSystem.notices.hideAsked.who": "依頼した人を除くすべての管理者",
  "slackSystem.notices.hideAsked.where": "セッション > 非表示の会話",
  "slackSystem.notices.approve":
    "新しいバージョンで承認待ちの Slack アプリが発生",
  "slackSystem.notices.approve.who":
    "そのアプリを承認できる人（管理者、エージェント管理者）",
  "slackSystem.notices.approve.where": "エージェント > Slack アプリの承認",
  "slackSystem.installed":
    "Werft 通知アプリをインストールしました。セキュリティ通知を Slack の DM でも送ります。",
  "slackSystem.back": "Slack の設定へ",
  "slackSystem.error.config":
    "App Configuration Token を使えません。Slack の設定でトークンを登録し直してください。",
  "slackSystem.error.creating":
    "アプリを作成しています。しばらくしてからもう一度お試しください。",
  "slackSystem.error.denied":
    "Slack でインストールが承認されませんでした。Slack の設定からもう一度インストールできます。",
  "slackSystem.error.expired":
    "インストールリンクは期限切れか使用済みです。Slack の設定からもう一度インストールしてください。",
  "slackSystem.error.rejected":
    "Slack から返されたアプリ、ワークスペース、または権限が依頼と異なるため、インストールできませんでした。Slack の設定からもう一度インストールしてください。",
  "slackSystem.error.noAnswer":
    "Slack から応答がなく、インストールを完了できませんでした。Slack の設定からもう一度インストールしてください。",
  "slackSystem.error.gone": "Werft 通知アプリは接続されていません。",
};

/** The screens that are done in order, top to bottom. */
export const stepsScreensKo = {
  "steps.open": "열기",
  "steps.create": "만들기",
  "steps.install": "설치",
  "steps.pick": "고르기",
  "github.steps.make": "GitHub에서 App을 만들면 콘솔이 키를 받아 보관합니다.",
  "github.steps.install": "조직에 설치하기",
  "github.steps.installBody":
    "GitHub에서 조직과 저장소를 고릅니다. 조직의 승인이 필요하면 승인된 뒤에 연결됩니다.",
  "slack.steps.install": "Slack 앱 설치하기",
  "slack.steps.homeTitle": "홈 채널 지정하기",
  "drive.steps.scope": "아래 범위를 붙여 넣습니다.",
  "drive.steps.scopeOpen": "데이터 액세스 열기",
  "drive.steps.scopeValue": "추가할 범위",
  "drive.steps.clientOpen": "클라이언트 화면 열기",
  "drive.steps.missing": "값 두 개를 모두 넣어 주세요.",
  "drive.steps.client":
    "유형은 ‘웹 애플리케이션’을 고르고 ‘Use this client for an AI-powered agent’를 켭니다. 켜지 않으면 Google이 연결을 거절합니다.",
  "drive.steps.redirect": "승인된 리디렉션 URI에 넣을 주소",
  "drive.steps.values": "클라이언트 정보 넣기",
  "slack.steps.make": "Slack에서 토큰 만들기",
  "slack.steps.makeBody":
    "Slack 앱 화면의 ‘Your App Configuration Tokens’에서 이 Slack 워크스페이스의 ‘Generate Token’을 누릅니다.",
  "slack.steps.open": "Slack 앱 화면 열기",
  "slack.steps.paste": "Refresh Token 등록하기",
  "slack.steps.pasteBody":
    "만들어진 두 값 중 Refresh Token(xoxe-1-로 시작)입니다. Access Token이 아닙니다.",
  "slack.steps.notify": "Werft 알림 앱 설치하기 (선택)",
  "slack.steps.notifyBody":
    "멤버에게 알림 DM을 보내는 앱입니다. 요청하는 권한은 메시지 보내기(chat:write) 하나입니다. 설치하기 전에는 알림이 콘솔에만 보입니다.",
  "slack.steps.token": "워크스페이스에 토큰 등록하기",
  "slack.steps.tokenBody":
    "Slack 앱을 만들 때 쓰는 토큰입니다. 워크스페이스의 Slack 설정에서 한 번만 등록합니다.",
  "slack.steps.tokenOpen": "워크스페이스의 Slack 설정 열기",
  "slack.steps.on": "에이전트 켜기",
  "slack.steps.onBody": "개요에서 켭니다. 켠 뒤에 Slack 앱을 만들 수 있습니다.",
  "slack.steps.onOpen": "개요 열기",
  "slack.steps.events": "수신 주소 확인하기",
  "slack.steps.eventsWait":
    "Slack이 멘션과 DM을 보낼 주소입니다. Slack이 확인하면 다음 단계로 넘어갑니다.",
  "slack.steps.eventsFailed":
    "Slack이 주소를 확인하지 못했습니다. 다시 확인하면 지금 주소를 다시 보냅니다.",
  "slack.steps.home":
    "에이전트가 소개와 알림을 올릴 채널입니다. 담당 팀 밖 사람도 이 채널의 답을 읽습니다.",
  "slack.steps.private": "비공개 채널이면 Slack에서 먼저 실행",
} as const;

export const stepsScreensEn: Record<keyof typeof stepsScreensKo, string> = {
  "steps.open": "Open",
  "steps.create": "Create",
  "steps.install": "Install",
  "steps.pick": "Choose",
  "github.steps.make":
    "Create an App on GitHub and the console receives and keeps its key.",
  "github.steps.install": "Install it on an organization",
  "github.steps.installBody":
    "Pick the organization and repositories on GitHub. If the organization has to approve it, it connects once approved.",
  "slack.steps.install": "Install the Slack app",
  "slack.steps.homeTitle": "Set a home channel",
  "drive.steps.scope": "Paste the scope below.",
  "drive.steps.scopeOpen": "Open Data Access",
  "drive.steps.scopeValue": "Scope to add",
  "drive.steps.clientOpen": "Open clients",
  "drive.steps.missing": "Fill in both values.",
  "drive.steps.client":
    "Pick “Web application” and turn on “Use this client for an AI-powered agent”. Google refuses the connection without it.",
  "drive.steps.redirect": "Address for “Authorized redirect URIs”",
  "drive.steps.values": "Enter the client's details",
  "slack.steps.make": "Make a token in Slack",
  "slack.steps.makeBody":
    "On Slack's apps page, under “Your App Configuration Tokens”, click “Generate Token” for this Slack workspace.",
  "slack.steps.open": "Open Slack apps",
  "slack.steps.paste": "Register the Refresh Token",
  "slack.steps.pasteBody":
    "Of the two values, it is the Refresh Token (starts with xoxe-1-). Not the Access Token.",
  "slack.steps.notify": "Install Werft Notifications (optional)",
  "slack.steps.notifyBody":
    "The app that sends members notices by DM. It asks for one permission: sending messages (chat:write). Until then notices show in the console only.",
  "slack.steps.token": "Register a token for the workspace",
  "slack.steps.tokenBody":
    "The token that makes Slack apps. It is registered once, in the workspace's Slack settings.",
  "slack.steps.tokenOpen": "Open the workspace's Slack settings",
  "slack.steps.on": "Turn on the agent",
  "slack.steps.onBody":
    "Turn it on in the overview. Its Slack app can be made once it is on.",
  "slack.steps.onOpen": "Open overview",
  "slack.steps.events": "Check the receiving address",
  "slack.steps.eventsWait":
    "Where Slack sends mentions and DMs. The next step opens once Slack has checked it.",
  "slack.steps.eventsFailed":
    "Slack could not check the address. Recheck sends the current one again.",
  "slack.steps.home":
    "Where the agent posts its introduction and notices. People outside the responsible team can read its replies there.",
  "slack.steps.private": "For a private channel, run this in Slack first",
};

export const stepsScreensJa: Record<keyof typeof stepsScreensKo, string> = {
  "steps.open": "開く",
  "steps.create": "作成",
  "steps.install": "インストール",
  "steps.pick": "選ぶ",
  "github.steps.make":
    "GitHub で App を作成すると、コンソールが鍵を受け取って保管します。",
  "github.steps.install": "組織にインストールする",
  "github.steps.installBody":
    "GitHub で組織とリポジトリを選びます。組織の承認が必要な場合は、承認された後に接続されます。",
  "slack.steps.install": "Slack アプリをインストールする",
  "slack.steps.homeTitle": "ホームチャンネルを指定する",
  "drive.steps.scope": "下のスコープを貼り付けます。",
  "drive.steps.scopeOpen": "データアクセスを開く",
  "drive.steps.scopeValue": "追加するスコープ",
  "drive.steps.clientOpen": "クライアント画面を開く",
  "drive.steps.missing": "2つの値を両方入れてください。",
  "drive.steps.client":
    "種類は「ウェブ アプリケーション」を選び、「Use this client for an AI-powered agent」をオンにします。オンにしないとGoogleが接続を拒否します。",
  "drive.steps.redirect": "「承認済みのリダイレクト URI」に入れるアドレス",
  "drive.steps.values": "クライアント情報を入力する",
  "slack.steps.make": "Slack でトークンを作る",
  "slack.steps.makeBody":
    "Slack アプリの画面の Your App Configuration Tokens で、この Slack ワークスペースの Generate Token を押します。",
  "slack.steps.open": "Slack アプリの画面を開く",
  "slack.steps.paste": "Refresh Token を登録する",
  "slack.steps.pasteBody":
    "表示された 2 つの値のうち Refresh Token(xoxe-1- で始まる)です。Access Token ではありません。",
  "slack.steps.notify": "Werft 通知アプリをインストールする（任意）",
  "slack.steps.notifyBody":
    "メンバーに通知を DM で送るアプリです。求める権限は、メッセージの送信（chat:write）の1つだけです。インストールするまで、通知はコンソールにのみ表示されます。",
  "slack.steps.token": "ワークスペースにトークンを登録",
  "slack.steps.tokenBody":
    "Slack アプリを作るときに使うトークンです。ワークスペースの Slack 設定で一度だけ登録します。",
  "slack.steps.tokenOpen": "ワークスペースの Slack 設定を開く",
  "slack.steps.on": "エージェントをオンにする",
  "slack.steps.onBody":
    "概要でオンにします。オンにすると Slack アプリを作れます。",
  "slack.steps.onOpen": "概要を開く",
  "slack.steps.events": "受信アドレスを確認する",
  "slack.steps.eventsWait":
    "Slack がメンションと DM を送る先です。Slack が確認すると次の手順に進みます。",
  "slack.steps.eventsFailed":
    "Slack がアドレスを確認できませんでした。再確認すると今のアドレスをもう一度送ります。",
  "slack.steps.home":
    "エージェントが紹介やお知らせを投稿するチャンネルです。担当チーム以外の人もこのチャンネルの返信を読めます。",
  "slack.steps.private": "非公開チャンネルなら先にSlackで実行",
};

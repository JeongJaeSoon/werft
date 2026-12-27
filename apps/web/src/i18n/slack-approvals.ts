import type { SlackFeatureId } from "@werft-ai/contracts";

/** The "Slack app approvals" tab of the agents page, and the ways in to it. */
export const slackApprovalsKo = {
  "slackApprovals.nav": "Slack 앱 승인",
  "slackApprovals.description":
    "새 기능에 Slack 권한이 더 필요하면 앱마다 Slack에서 한 번 승인합니다. 승인하기 전에는 그 기능만 꺼져 있고 나머지는 그대로 움직입니다.",
  "slackApprovals.descriptionOwn":
    "내가 관리하는 에이전트의 앱만 보입니다. 새 기능에 Slack 권한이 더 필요하면 앱마다 Slack에서 한 번 승인합니다.",

  "slackApprovals.why": "새로 필요한 권한",
  "slackApprovals.whyHint":
    "앱마다 켜 둔 기능이 달라 필요한 권한도 다릅니다. 앱 하나에 필요한 것은 한 번에 승인합니다.",
  "slackApprovals.usedBy": "앱 {count}개",
  "slackApprovals.andMore": "{names} 외 {count}개",
  "slackApprovals.feature.base": "Slack 기본 기능",
  "slackApprovals.feature.reactions": "부탁한 글에 상태 이모지 달기",
  "slackApprovals.feature.direct_messages": "앱의 DM으로 글 보내기",
  "slackApprovals.feature.files": "글에 붙인 파일 읽기",
  "slackApprovals.feature.send_files": "만든 파일을 답 아래에 올리기",
  "slackApprovals.feature.quick_asks": "이모지와 메시지 메뉴로 부탁하기",
  "slackApprovals.feature.code_channels": "긴 일을 코드 채널로 옮기기",
  "slackApprovals.feature.channel_search": "공개 채널에서 찾기",
  "slackApprovals.feature.unknown": "새 기능",
  "slackApprovals.featureHint.base":
    "에이전트가 Slack에서 글을 읽고 답하는 데 씁니다. 승인 전에는 이 권한이 드는 일만 하지 못합니다.",
  "slackApprovals.featureHint.reactions":
    "부탁한 글에 👀, ✅ 같은 이모지로 일의 상태를 보입니다. 승인 전에는 이모지 없이 답합니다.",
  "slackApprovals.featureHint.direct_messages":
    "알림을 이 앱의 DM으로 보냅니다. 웹에서 먼저 말을 건 사람의 Slack DM에도 그 글을 남깁니다. 승인 전에는 알림이 Slack의 앱 목록 아래로 가고, 웹에서 쓴 글은 이미 열린 DM에만 남습니다.",
  "slackApprovals.featureHint.files":
    "사람이 글에 붙인 파일을 에이전트가 읽습니다. 승인 전에는 읽지 못했다고 답에 적습니다.",
  "slackApprovals.featureHint.send_files":
    "부탁받아 만든 엑셀이나 문서 같은 파일을 스레드의 답 바로 아래에 올립니다. 승인 전에는 답만 올리고, 파일은 세션에 둡니다.",
  "slackApprovals.featureHint.quick_asks":
    "다른 사람의 글에 🤖 같은 이모지를 붙이거나 ⋯ 메뉴를 골라 일을 맡깁니다. 승인 전에는 멘션으로만 부탁합니다.",
  "slackApprovals.featureHint.code_channels":
    "사람이 부탁하면 하던 일을 Slack 채널 하나로 옮겨서 합니다. 승인 전에는 스레드에서 그대로 일합니다.",
  "slackApprovals.featureHint.channel_search":
    "에이전트가 들어가지 않은 공개 채널의 글도 찾아 답합니다. 승인 전에는 들어가 있는 채널만 읽습니다.",
  "slackApprovals.featureHint.unknown": "승인 전에는 꺼져 있습니다.",

  "slackApprovals.apps": "앱",
  "slackApprovals.column.app": "앱",
  "slackApprovals.column.status": "상태",
  "slackApprovals.column.off": "꺼진 기능",
  "slackApprovals.column.team": "담당 팀",
  "slackApprovals.column.last": "마지막 승인",
  "slackApprovals.state.needs_approval": "승인 필요",
  "slackApprovals.state.unfinished": "Slack에서 끝나지 않음",
  "slackApprovals.state.approved": "승인됨",
  "slackApprovals.state.left": "남은 앱",
  "slackApprovals.state.all": "모든 앱",
  "slackApprovals.startedBy": "{when} {person} 님이 시작",
  "slackApprovals.started": "{when} 시작",
  "slackApprovals.approvedBy": "{when} {person}",
  "slackApprovals.offTitle": "{agent}: 꺼진 기능",
  "slackApprovals.showOff": "{agent}의 꺼진 기능 보기: {features}",
  "slackApprovals.approve": "Slack에서 승인",
  "slackApprovals.approveAgain": "다시 승인",

  "slackApprovals.progress": "{total}개 가운데 {done}개 끝남",
  "slackApprovals.next": "다음: {agent}",
  "slackApprovals.back": "{agent} 앱이 끝났습니다. {count}개 남았습니다.",
  "slackApprovals.resumeBy":
    "마지막 승인은 {when} {person} 님입니다. 남은 {count}개를 이어서 합니다.",
  "slackApprovals.resume":
    "마지막 승인은 {when}입니다. 남은 {count}개를 이어서 합니다.",
  "slackApprovals.start": "남은 {count}개를 차례로 승인합니다.",
  "slackApprovals.pause":
    "멈춰도 됩니다. 승인한 앱은 그대로 남고, 다시 오면 남은 앱부터 이어집니다.",
  "slackApprovals.allDone":
    "남은 앱이 없습니다. 꺼져 있던 기능을 이제 쓸 수 있습니다.",
  "slackApprovals.none": "지금 필요한 새 권한이 없습니다.",

  "slackApprovals.token.needs_reentry":
    "Slack 앱을 만드는 토큰이 끊겨 승인할 수 없습니다.",
  "slackApprovals.token.unset":
    "Slack 앱을 만드는 토큰이 없어 승인할 수 없습니다.",
  "slackApprovals.token.fix": "앱 연동에서 토큰 넣기",
  "slackApprovals.token.askAdmin":
    "워크스페이스 어드민에게 앱 연동에서 토큰을 넣어 달라고 부탁하세요.",

  "slackApprovals.search": "앱이나 팀 찾기",
  "slackApprovals.filterState": "상태",
  "slackApprovals.filterFeature": "기능",
  "slackApprovals.allFeatures": "모든 기능",
  "slackApprovals.noMatch": "찾는 앱이 없습니다.",
  "slackApprovals.showApproved": "승인된 앱 {count}개 보기",
  "slackApprovals.showLeft": "남은 앱 {count}개 보기",
  "slackApprovals.adminOnly":
    "Slack이 앱 설치에 관리자 허락을 받게 되어 있으면",
  "slackApprovals.adminOnlyHint":
    'Slack 관리자인 분이 누르면 바로 끝납니다. 다른 분이 누르면 Slack이 관리자에게 요청을 보내고, 앱은 "Slack에서 끝나지 않음"으로 남습니다. 허락된 뒤 여기서 한 번 더 누릅니다.',

  "slackApprovals.todo": "Slack에서 승인할 앱이 {count}개 있습니다",
  "slackApprovals.todoNote":
    "승인하기 전에는 그 에이전트에서 꺼져 있는 기능: {features}.",
  "slackApprovals.todoOnePerson":
    "앱마다 관리하는 사람 가운데 한 명만 하면 됩니다.",
  "slackApprovals.go": "승인하러 가기",
  "slackApprovals.agentNote":
    "승인하기 전에는 이 기능만 꺼져 있습니다: {features}.",
  "slackApprovals.seeAll": "모든 앱 보기",
  "slackApprovals.unconfirmed":
    "Slack에서 승인한 일이 끝났는지 확인하지 못했습니다. 이미 끝났을 수 있으니 아래 화면에서 상태를 확인하세요.",
} as const satisfies Record<string, string> &
  Record<
    `slackApprovals.${"feature" | "featureHint"}.${SlackFeatureId}`,
    string
  >;

export const slackApprovalsEn: Record<keyof typeof slackApprovalsKo, string> = {
  "slackApprovals.nav": "Slack app approvals",
  "slackApprovals.description":
    "When a new feature needs more Slack permissions, each app is approved once in Slack. Until then only that feature is off and everything else keeps working.",
  "slackApprovals.descriptionOwn":
    "You see only the apps of agents you manage. When a new feature needs more Slack permissions, each app is approved once in Slack.",

  "slackApprovals.why": "Permissions now needed",
  "slackApprovals.whyHint":
    "Apps need different permissions because their agents have different features on. One approval covers everything an app needs.",
  "slackApprovals.usedBy": "Apps: {count}",
  "slackApprovals.andMore": "{names} and {count} more",
  "slackApprovals.feature.base": "Slack basics",
  "slackApprovals.feature.reactions":
    "Showing the state of the work on the message that asked",
  "slackApprovals.feature.direct_messages": "Sending messages in the app's DM",
  "slackApprovals.feature.files": "Reading files attached to a message",
  "slackApprovals.feature.send_files":
    "Posting the files it makes under its answer",
  "slackApprovals.feature.quick_asks":
    "Asking with an emoji or from a message's menu",
  "slackApprovals.feature.code_channels": "Moving long work to a code channel",
  "slackApprovals.feature.channel_search": "Searching public channels",
  "slackApprovals.feature.unknown": "New feature",
  "slackApprovals.featureHint.base":
    "Lets the agent read and answer messages in Slack. Until approved it can't do only what these permissions cover.",
  "slackApprovals.featureHint.reactions":
    "Shows where the work stands on the message that asked, with an emoji such as 👀 or ✅. Until approved it answers without them.",
  "slackApprovals.featureHint.direct_messages":
    "Sends notices in this app's DM. Also copies the message to the Slack DM of a person who wrote on the web first. Until approved, notices arrive under Apps in Slack, and web messages are copied only to a DM that is already open.",
  "slackApprovals.featureHint.files":
    "Lets the agent read the files people attach to a message. Until approved its answer says it could not read them.",
  "slackApprovals.featureHint.send_files":
    "Posts files it was asked to make, such as a spreadsheet or a document, right under its answer in the thread. Until approved it posts only the answer, and the files stay in the session.",
  "slackApprovals.featureHint.quick_asks":
    "Lets people hand over a message by putting an emoji such as 🤖 on it or from its ⋯ menu. Until approved they ask with a mention.",
  "slackApprovals.featureHint.code_channels":
    "When someone asks, moves the work to a Slack channel of its own. Until approved it goes on in the thread.",
  "slackApprovals.featureHint.channel_search":
    "Lets the agent also find posts in public channels it is not in. Until approved it reads only the channels it is in.",
  "slackApprovals.featureHint.unknown": "Off until approved.",

  "slackApprovals.apps": "Apps",
  "slackApprovals.column.app": "App",
  "slackApprovals.column.status": "Status",
  "slackApprovals.column.off": "Off for now",
  "slackApprovals.column.team": "Managing team",
  "slackApprovals.column.last": "Last approval",
  "slackApprovals.state.needs_approval": "Needs approval",
  "slackApprovals.state.unfinished": "Not finished in Slack",
  "slackApprovals.state.approved": "Approved",
  "slackApprovals.state.left": "Left",
  "slackApprovals.state.all": "All apps",
  "slackApprovals.startedBy": "Started by {person}, {when}",
  "slackApprovals.started": "Started {when}",
  "slackApprovals.approvedBy": "{person}, {when}",
  "slackApprovals.offTitle": "{agent}: off for now",
  "slackApprovals.showOff": "Show what is off for {agent}: {features}",
  "slackApprovals.approve": "Approve in Slack",
  "slackApprovals.approveAgain": "Approve again",

  "slackApprovals.progress": "{done} of {total} done",
  "slackApprovals.next": "Next: {agent}",
  "slackApprovals.back": "{agent} is done. {count} left.",
  "slackApprovals.resumeBy":
    "The last approval was by {person}, {when}. {count} left to go.",
  "slackApprovals.resume": "The last approval was {when}. {count} left to go.",
  "slackApprovals.start": "Approve the {count} left one after another.",
  "slackApprovals.pause":
    "You can stop any time. Approved apps stay approved, and you pick up from the ones left.",
  "slackApprovals.allDone":
    "No apps are left. The features that were off now work.",
  "slackApprovals.none": "No new permissions are needed right now.",

  "slackApprovals.token.needs_reentry":
    "Apps can't be approved because the token that makes Slack apps stopped working.",
  "slackApprovals.token.unset":
    "Apps can't be approved because there is no token that makes Slack apps.",
  "slackApprovals.token.fix": "Enter the token in App integrations",
  "slackApprovals.token.askAdmin":
    "Ask a workspace admin to enter the token in App integrations.",

  "slackApprovals.search": "Find an app or team",
  "slackApprovals.filterState": "Status",
  "slackApprovals.filterFeature": "Feature",
  "slackApprovals.allFeatures": "All features",
  "slackApprovals.noMatch": "No apps match.",
  "slackApprovals.showApproved": "Show approved apps ({count})",
  "slackApprovals.showLeft": "Show apps left ({count})",
  "slackApprovals.adminOnly": "If your Slack requires admin approval for apps",
  "slackApprovals.adminOnlyHint":
    'If a Slack admin presses the button, it finishes right away. If someone else does, Slack asks an admin and the app stays "Not finished in Slack". Once allowed, press the button here again.',

  "slackApprovals.todo": "Apps to approve in Slack: {count}",
  "slackApprovals.todoNote": "Off for those agents until approved: {features}.",
  "slackApprovals.todoOnePerson":
    "For each app, only one of the people who manage it needs to do this.",
  "slackApprovals.go": "Go to approvals",
  "slackApprovals.agentNote": "Until approved, only this is off: {features}.",
  "slackApprovals.seeAll": "See all apps",
  "slackApprovals.unconfirmed":
    "Could not confirm whether the approval in Slack finished. It may have, so check the status on a screen below.",
};

export const slackApprovalsJa: Record<keyof typeof slackApprovalsKo, string> = {
  "slackApprovals.nav": "Slack アプリの承認",
  "slackApprovals.description":
    "新しい機能に Slack の権限が必要なときは、アプリごとに Slack で1回承認します。承認するまでは、その機能だけがオフで、ほかはそのまま動きます。",
  "slackApprovals.descriptionOwn":
    "自分が管理するエージェントのアプリだけが表示されます。新しい機能に Slack の権限が必要なときは、アプリごとに Slack で1回承認します。",

  "slackApprovals.why": "新しく必要な権限",
  "slackApprovals.whyHint":
    "エージェントごとにオンの機能が違うため、必要な権限もアプリごとに違います。1つのアプリに必要なものは、1回でまとめて承認します。",
  "slackApprovals.usedBy": "アプリ {count} 件",
  "slackApprovals.andMore": "{names} ほか {count} 件",
  "slackApprovals.feature.base": "Slack の基本機能",
  "slackApprovals.feature.reactions": "依頼した投稿に状態の絵文字を付ける",
  "slackApprovals.feature.direct_messages": "アプリの DM でメッセージを送る",
  "slackApprovals.feature.files": "投稿に添付したファイルを読む",
  "slackApprovals.feature.send_files": "作ったファイルを回答の下に投稿する",
  "slackApprovals.feature.quick_asks": "絵文字とメッセージのメニューで依頼する",
  "slackApprovals.feature.code_channels": "長い作業をコードチャンネルに移す",
  "slackApprovals.feature.channel_search": "公開チャンネルから探す",
  "slackApprovals.feature.unknown": "新しい機能",
  "slackApprovals.featureHint.base":
    "エージェントが Slack でメッセージを読んで答えるために使います。承認するまでは、この権限が必要なことだけができません。",
  "slackApprovals.featureHint.reactions":
    "依頼した投稿に 👀 や ✅ などの絵文字で作業の状態を示します。承認するまでは絵文字なしで答えます。",
  "slackApprovals.featureHint.direct_messages":
    "通知をこのアプリの DM で送ります。Web で先に話しかけた人の Slack の DM にも、そのメッセージを残します。承認するまでは、通知は Slack の「App」の下に届き、Web で書いたメッセージはすでに開いている DM にだけ残ります。",
  "slackApprovals.featureHint.files":
    "人が投稿に添付したファイルをエージェントが読みます。承認するまでは、読めなかったことを回答に書きます。",
  "slackApprovals.featureHint.send_files":
    "依頼されて作った Excel や文書などのファイルを、スレッドの回答のすぐ下に投稿します。承認するまでは回答だけを投稿し、ファイルはセッションに残します。",
  "slackApprovals.featureHint.quick_asks":
    "ほかの人の投稿に 🤖 などの絵文字を付けるか ⋯ メニューから選んで、作業を任せます。承認するまではメンションで依頼します。",
  "slackApprovals.featureHint.code_channels":
    "依頼されると、進行中の作業を専用の Slack チャンネルに移して続けます。承認するまではスレッドで続けます。",
  "slackApprovals.featureHint.channel_search":
    "エージェントが参加していない公開チャンネルの投稿も探して答えます。承認するまでは、参加しているチャンネルだけを読みます。",
  "slackApprovals.featureHint.unknown": "承認するまではオフです。",

  "slackApprovals.apps": "アプリ",
  "slackApprovals.column.app": "アプリ",
  "slackApprovals.column.status": "状態",
  "slackApprovals.column.off": "オフの機能",
  "slackApprovals.column.team": "担当チーム",
  "slackApprovals.column.last": "最後の承認",
  "slackApprovals.state.needs_approval": "承認が必要",
  "slackApprovals.state.unfinished": "Slack で未完了",
  "slackApprovals.state.approved": "承認済み",
  "slackApprovals.state.left": "残りのアプリ",
  "slackApprovals.state.all": "すべてのアプリ",
  "slackApprovals.startedBy": "{when} {person} さんが開始",
  "slackApprovals.started": "{when} 開始",
  "slackApprovals.approvedBy": "{when} {person}",
  "slackApprovals.offTitle": "{agent}: オフの機能",
  "slackApprovals.showOff": "{agent} のオフの機能を表示: {features}",
  "slackApprovals.approve": "Slack で承認",
  "slackApprovals.approveAgain": "もう一度承認",

  "slackApprovals.progress": "{total} 件中 {done} 件完了",
  "slackApprovals.next": "次へ: {agent}",
  "slackApprovals.back": "{agent} アプリが完了しました。残り {count} 件です。",
  "slackApprovals.resumeBy":
    "最後の承認は {when} {person} さんです。残り {count} 件を続けます。",
  "slackApprovals.resume":
    "最後の承認は {when} です。残り {count} 件を続けます。",
  "slackApprovals.start": "残り {count} 件を順番に承認します。",
  "slackApprovals.pause":
    "途中でやめても問題ありません。承認済みのアプリはそのまま残り、次は残りのアプリから続けられます。",
  "slackApprovals.allDone":
    "残りのアプリはありません。オフだった機能を使えます。",
  "slackApprovals.none": "いま新しく必要な権限はありません。",

  "slackApprovals.token.needs_reentry":
    "Slack アプリを作るトークンが無効になり、承認できません。",
  "slackApprovals.token.unset":
    "Slack アプリを作るトークンがなく、承認できません。",
  "slackApprovals.token.fix": "アプリ連携でトークンを入力",
  "slackApprovals.token.askAdmin":
    "ワークスペースの管理者に、アプリ連携でトークンを入力するよう依頼してください。",

  "slackApprovals.search": "アプリやチームを検索",
  "slackApprovals.filterState": "状態",
  "slackApprovals.filterFeature": "機能",
  "slackApprovals.allFeatures": "すべての機能",
  "slackApprovals.noMatch": "該当するアプリはありません。",
  "slackApprovals.showApproved": "承認済みのアプリ {count} 件を表示",
  "slackApprovals.showLeft": "残りのアプリ {count} 件を表示",
  "slackApprovals.adminOnly": "Slack でアプリの導入に管理者の許可が必要な場合",
  "slackApprovals.adminOnlyHint":
    "Slack 管理者が押すとすぐに完了します。ほかの人が押すと Slack が管理者に依頼し、アプリは「Slack で未完了」のままになります。許可されたあとにここでもう一度押します。",

  "slackApprovals.todo": "Slack で承認が必要なアプリが {count} 件あります",
  "slackApprovals.todoNote":
    "承認するまで該当のエージェントでオフの機能: {features}。",
  "slackApprovals.todoOnePerson":
    "アプリごとに、管理する人のうち1人が行えば完了です。",
  "slackApprovals.go": "承認へ",
  "slackApprovals.agentNote":
    "承認するまで、この機能だけがオフです: {features}。",
  "slackApprovals.seeAll": "すべてのアプリを見る",
  "slackApprovals.unconfirmed":
    "Slack での承認が完了したかを確認できませんでした。すでに完了している場合があるため、下の画面で状態を確認してください。",
};

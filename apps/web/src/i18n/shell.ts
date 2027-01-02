export const shellKo = {
  "shell.collapse": "사이드바 접기",
  "shell.expand": "사이드바 펼치기",
  "shell.search": "검색",
  "shell.search.placeholder": "에이전트, 세션, 화면, 설정 찾기",
  "shell.search.screens": "화면",
  "shell.search.settings": "설정",
  "shell.search.none": "찾은 것이 없습니다",
  "shell.search.count": "{count}개 찾음",
  "shell.search.hint": "↑↓ 고르기 · Enter 열기 · Esc 닫기",
  "shell.backToMenu": "메뉴로 돌아가기",
  "shell.backToAgents": "에이전트 목록으로",
  "shell.account": "사용자 메뉴",
  "shell.docs": "Werft 문서",
  "shell.docsNewTab": "(새 탭에서 열림)",
  "shell.theme": "테마",
  "shell.theme.system": "시스템 설정",
  "shell.theme.light": "밝게",
  "shell.theme.dark": "어둡게",
  "shell.group.agents": "에이전트",
  "shell.group.sessions": "세션",
  "shell.all": "전체",
  "shell.agentsAll": "에이전트 모두 보기",
  "shell.sessionsAll": "세션 모두 보기",
  "shell.statusUnknown": "상태를 알지 못함",
  "shell.start.leadChosen":
    "첫 글을 씁니다. 세션이 하나 생기고 {menu.mySessions}에 보입니다.",
  "shell.start.first": "첫 글",
  "shell.start.hint": "Enter로 보내고, Shift+Enter로 줄을 바꿉니다.",
  "shell.start.titleNote": "첫 글의 앞부분이 세션 제목이 됩니다.",
  "shell.start.needText": "첫 글을 적어 주세요.",
  "shell.start.send": "보내기",
  "shell.start.sending": "보내는 중…",
  "shell.breadcrumb": "위치",
  "shell.back": "뒤로",
  "shell.tabs": "탭 메뉴",
  "shell.tab.sessions": "세션",
  "shell.tab.more": "더보기",
  "shell.inboxWaiting": "할 일 {count}개",
  "shell.inboxWaitingMore": "할 일 {count}개 이상",
  "shell.more.note.home": "할 일과 오늘 완료한 작업",
  "shell.more.note.operations": "비용, 실행 현황, 도구, 에이전트 예산",
  "shell.more.note.achievements": "세션이 낸 결과와 그 비용",
  "shell.more.note.teams": "팀과 팀 멤버",
  "shell.more.note.workspaceSettings": "연결, 실행 환경, 권한, 감사 기록",
  "shell.newVersion": "새 버전이 나왔습니다.",
  "shell.newVersion.refresh": "새로 고침",
  "shell.lostCheckpoints":
    "시험 설치: 다시 켜서 세션 {count}개의 맥락을 잃었습니다",
  "shell.lostCheckpoints.close": "닫기",
  "shell.slackAccount.unconfirmed":
    "Slack에서 계정을 확인하지 못했습니다. 잠시 뒤 다시 시도해 주세요.",
  "shell.slackAccount.unreadable":
    "Slack에서 계정을 확인하지 못했습니다. 워크스페이스 오너에게 Slack 연결을 확인해 달라고 알려 주세요.",
  "shell.slackMembers.unreachable": "Slack에 연결하지 못했습니다.",
  "shell.slackMembers.timeout": "Slack의 응답이 시간 안에 오지 않았습니다.",
  "shell.slackMembers.rate_limited": "Slack이 요청이 많다며 잠시 거절했습니다.",
  "shell.slackMembers.disconnected": "Slack 앱의 연결이 해제되어 있습니다.",
  "shell.slackMembers.credentials":
    "Slack이 앱의 인증을 받아들이지 않았습니다.",
  "shell.slackMembers.missing_scope":
    "Slack 앱에 채널 멤버를 읽을 권한이 없습니다.",
  "shell.slackMembers.unreadable": "Slack의 응답을 읽지 못했습니다.",
  "shell.slackMembers.unknown":
    "채널 멤버를 확인하지 못했습니다. 원인은 아직 알 수 없습니다.",
  "shell.slackMembers.meanwhile":
    "그동안 비공개 채널의 대화는 보이지 않을 수 있습니다.",
  "shell.slackMembers.next.wait": "1분쯤 뒤에 다시 확인합니다.",
  "shell.slackMembers.next.at": "{time}에 다시 확인합니다.",
  "shell.slackMembers.next.disconnected":
    "오너가 에이전트의 Slack 설정에서 앱을 다시 설치하면 다시 확인합니다.",
  "shell.slackMembers.next.credentials":
    "오너에게 에이전트의 Slack 설정에서 앱 연결을 확인해 달라고 요청하세요.",
  "shell.slackMembers.next.missing_scope":
    "오너에게 에이전트의 Slack 설정에서 앱 권한을 갱신해 달라고 요청하세요.",
  "shell.slackMembers.not_linked":
    "비공개 채널의 대화는 Slack 계정을 연결하면 보입니다.",
  "shell.slackMembers.not_linked.open": "연동 계정 보기",
  "shell.slackMembers.not_linked.close": "닫기",
  "shell.teamManagersMade":
    "팀 역할이 팀 관리자와 팀 멤버로 나뉘었습니다. 원래 있던 사람은 모두 팀 관리자이니, 권한을 줄일 사람만 팀 멤버로 바꾸세요.",
  "shell.teamManagersMade.open": "팀 보기",
  "shell.teamManagersMade.close": "닫기",
  "shell.lostCheckpoints.closeFailed": "닫지 못했습니다.",
};

export const shellEn: Record<keyof typeof shellKo, string> = {
  "shell.collapse": "Collapse sidebar",
  "shell.expand": "Expand sidebar",
  "shell.search": "Search",
  "shell.search.placeholder": "Find agents, sessions, screens, settings",
  "shell.search.screens": "Screens",
  "shell.search.settings": "Settings",
  "shell.search.none": "Nothing found",
  "shell.search.count": "{count} found",
  "shell.search.hint": "↑↓ to move · Enter to open · Esc to close",
  "shell.backToMenu": "Back to menu",
  "shell.backToAgents": "Back to agents",
  "shell.account": "User menu",
  "shell.docs": "Werft docs",
  "shell.docsNewTab": "(opens in a new tab)",
  "shell.theme": "Theme",
  "shell.theme.system": "System",
  "shell.theme.light": "Light",
  "shell.theme.dark": "Dark",
  "shell.group.agents": "Agents",
  "shell.group.sessions": "Sessions",
  "shell.all": "All",
  "shell.agentsAll": "View all agents",
  "shell.sessionsAll": "View all sessions",
  "shell.statusUnknown": "Status unknown",
  "shell.start.leadChosen":
    "Write the first message. A session is created and shows in {menu.mySessions}.",
  "shell.start.first": "First message",
  "shell.start.hint": "Enter sends; Shift+Enter starts a new line.",
  "shell.start.titleNote":
    "The start of the first message becomes the session's title.",
  "shell.start.needText": "Write the first message.",
  "shell.start.send": "Send",
  "shell.start.sending": "Sending…",
  "shell.breadcrumb": "Breadcrumb",
  "shell.back": "Back",
  "shell.tabs": "Tab menu",
  "shell.tab.sessions": "Sessions",
  "shell.tab.more": "More",
  "shell.inboxWaiting": "{count} to do",
  "shell.inboxWaitingMore": "{count}+ to do",
  "shell.more.note.home": "To do and what finished today",
  "shell.more.note.operations": "Cost, running now, tools, agent budgets",
  "shell.more.note.achievements": "What sessions produced, and its cost",
  "shell.more.note.teams": "Teams and their people",
  "shell.more.note.workspaceSettings":
    "Connections, runtime, permissions, audit log",
  "shell.newVersion": "A new version is out",
  "shell.newVersion.refresh": "Refresh",
  "shell.lostCheckpoints":
    "Test installation: a restart lost the context of {count} sessions",
  "shell.lostCheckpoints.close": "Close",
  "shell.slackAccount.unconfirmed":
    "We couldn't check your account in Slack. Try again in a moment.",
  "shell.slackAccount.unreadable":
    "We couldn't check your account in Slack. Ask a workspace owner to check the Slack connection.",
  "shell.slackMembers.unreachable": "Werft couldn't connect to Slack.",
  "shell.slackMembers.timeout": "Slack didn't respond in time.",
  "shell.slackMembers.rate_limited":
    "Slack temporarily refused the request because there were too many.",
  "shell.slackMembers.disconnected": "The Slack app is disconnected.",
  "shell.slackMembers.credentials":
    "Slack didn't accept the app's credentials.",
  "shell.slackMembers.missing_scope":
    "The Slack app doesn't have permission to read channel members.",
  "shell.slackMembers.unreadable": "Werft couldn't read Slack's response.",
  "shell.slackMembers.unknown":
    "Werft couldn't check channel members. The cause isn't known yet.",
  "shell.slackMembers.meanwhile":
    "For now, conversations in private channels may not appear.",
  "shell.slackMembers.next.wait": "Werft will check again in about a minute.",
  "shell.slackMembers.next.at": "Werft will check again at {time}.",
  "shell.slackMembers.next.disconnected":
    "Werft will check again after an owner reinstalls the app in the agent's Slack settings.",
  "shell.slackMembers.next.credentials":
    "Ask an owner to check the app's connection in the agent's Slack settings.",
  "shell.slackMembers.next.missing_scope":
    "Ask an owner to update the app's permissions in the agent's Slack settings.",
  "shell.slackMembers.not_linked":
    "Conversations in private channels appear once you link your Slack account.",
  "shell.slackMembers.not_linked.open": "View linked accounts",
  "shell.slackMembers.not_linked.close": "Close",
  "shell.teamManagersMade":
    "People in a team are now team managers or team members. Everyone already in one is a team manager, so change only those who should do less to team member.",
  "shell.teamManagersMade.open": "See teams",
  "shell.teamManagersMade.close": "Close",
  "shell.lostCheckpoints.closeFailed": "Could not close it.",
};

export const shellJa: Record<keyof typeof shellKo, string> = {
  "shell.collapse": "サイドバーをたたむ",
  "shell.expand": "サイドバーを開く",
  "shell.search": "検索",
  "shell.search.placeholder": "エージェント、セッション、画面、設定を検索",
  "shell.search.screens": "画面",
  "shell.search.settings": "設定",
  "shell.search.none": "見つかりませんでした",
  "shell.search.count": "{count}件見つかりました",
  "shell.search.hint": "↑↓ で移動 · Enter で開く · Esc で閉じる",
  "shell.backToMenu": "メニューに戻る",
  "shell.backToAgents": "エージェント一覧に戻る",
  "shell.account": "ユーザーメニュー",
  "shell.docs": "Werft ドキュメント",
  "shell.docsNewTab": "(新しいタブで開きます)",
  "shell.theme": "テーマ",
  "shell.theme.system": "システム設定",
  "shell.theme.light": "ライト",
  "shell.theme.dark": "ダーク",
  "shell.group.agents": "エージェント",
  "shell.group.sessions": "セッション",
  "shell.all": "すべて",
  "shell.agentsAll": "エージェントをすべて表示",
  "shell.sessionsAll": "セッションをすべて表示",
  "shell.statusUnknown": "状態不明",
  "shell.start.leadChosen":
    "最初のメッセージを書きます。セッションが1件作成され、{menu.mySessions}に表示されます。",
  "shell.start.first": "最初のメッセージ",
  "shell.start.hint": "Enter で送信、Shift+Enter で改行します。",
  "shell.start.titleNote":
    "最初のメッセージの冒頭がセッションのタイトルになります。",
  "shell.start.needText": "最初のメッセージを入力してください。",
  "shell.start.send": "送信",
  "shell.start.sending": "送信しています…",
  "shell.breadcrumb": "現在地",
  "shell.back": "戻る",
  "shell.tabs": "タブメニュー",
  "shell.tab.sessions": "セッション",
  "shell.tab.more": "その他",
  "shell.inboxWaiting": "対応待ち {count}件",
  "shell.inboxWaitingMore": "対応待ち {count}件以上",
  "shell.more.note.home": "やることと今日の完了",
  "shell.more.note.operations": "費用・稼働状況・ツール・エージェントの予算",
  "shell.more.note.achievements": "セッションが出した結果とその費用",
  "shell.more.note.teams": "チームとチームメンバー",
  "shell.more.note.workspaceSettings": "接続、実行環境、権限、監査ログ",
  "shell.newVersion": "新しいバージョンが出ました",
  "shell.newVersion.refresh": "再読み込み",
  "shell.lostCheckpoints":
    "試験インストール: 再起動でセッション{count}件のコンテキストを失いました",
  "shell.lostCheckpoints.close": "閉じる",
  "shell.slackAccount.unconfirmed":
    "Slackでアカウントを確認できませんでした。しばらくしてからもう一度お試しください。",
  "shell.slackAccount.unreadable":
    "Slackでアカウントを確認できませんでした。ワークスペースオーナーに、Slackの接続を確認するよう伝えてください。",
  "shell.slackMembers.unreachable": "Slack に接続できませんでした。",
  "shell.slackMembers.timeout": "時間内に Slack から応答がありませんでした。",
  "shell.slackMembers.rate_limited":
    "リクエストが多いため、Slack に一時的に拒否されました。",
  "shell.slackMembers.disconnected": "Slack アプリの接続が解除されています。",
  "shell.slackMembers.credentials":
    "Slack がアプリの認証を受け付けませんでした。",
  "shell.slackMembers.missing_scope":
    "Slack アプリにチャンネルメンバーを読み取る権限がありません。",
  "shell.slackMembers.unreadable": "Slack の応答を読み取れませんでした。",
  "shell.slackMembers.unknown":
    "チャンネルメンバーを確認できませんでした。原因はまだわかりません。",
  "shell.slackMembers.meanwhile":
    "その間、非公開チャンネルの会話は表示されないことがあります。",
  "shell.slackMembers.next.wait": "約1分後にもう一度確認します。",
  "shell.slackMembers.next.at": "{time} にもう一度確認します。",
  "shell.slackMembers.next.disconnected":
    "オーナーがエージェントの Slack 設定でアプリを再インストールすると、もう一度確認します。",
  "shell.slackMembers.next.credentials":
    "エージェントの Slack 設定でアプリの接続を確認するよう、オーナーに依頼してください。",
  "shell.slackMembers.next.missing_scope":
    "エージェントの Slack 設定でアプリの権限を更新するよう、オーナーに依頼してください。",
  "shell.slackMembers.not_linked":
    "非公開チャンネルの会話は、Slack アカウントを連携すると表示されます。",
  "shell.slackMembers.not_linked.open": "連携アカウントを見る",
  "shell.slackMembers.not_linked.close": "閉じる",
  "shell.teamManagersMade":
    "チームの役割がチーム管理者とチームメンバーに分かれました。元からいた人は全員チーム管理者なので、権限を減らす人だけチームメンバーに変えてください。",
  "shell.teamManagersMade.open": "チームを見る",
  "shell.teamManagersMade.close": "閉じる",
  "shell.lostCheckpoints.closeFailed": "閉じられませんでした。",
};

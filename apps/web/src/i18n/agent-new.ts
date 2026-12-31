export const agentNewKo = {
  "agents.newTitle": "새 에이전트",
  "agents.newIntro": "게시하기 전에는 에이전트 관리자와 오너만 봅니다.",
  "agents.name": "이름",
  "agents.slug": "식별자",
  "agents.description": "설명",
  "agents.descriptionOptional": "설명 (선택)",
  "agents.descriptionHint":
    "목록에 보이는 글입니다. 모델에게는 전해지지 않습니다.",
  "agents.slugHint": "영문 소문자, 숫자, 하이픈(-). 나중에 바꿀 수 없습니다.",
  "agents.slugFromName": "이름에서: {slug}",
  "agents.slugLocked": "저장해 식별자는 더 바꿀 수 없습니다",
  "agents.slugTaken":
    "이 식별자는 다른 에이전트가 이미 씁니다. '이름' 단계로 돌아가 식별자를 바꾸세요.",
  "agents.flow.label": "에이전트 만들기 단계",
  "agents.flow.name": "이름",
  "agents.flow.job": "하는 일",
  "agents.flow.next": "다음",
  "agents.flow.jobIntro":
    "에이전트가 할 일을 지침에 적고, 쓸 모델 연결과 모델을 정합니다. 저장하면 이 연결로 첫 설정이 만들어지고, 게시하기 전에 시험할 수 있습니다.",
  "agents.flow.instructions": "에이전트 지침 (선택)",
  "agents.flow.saveNext": "저장하고 시험하기",
  "agents.flow.saving": "저장하는 중…",
  "agents.flow.settingsFailed":
    "에이전트는 저장했지만 첫 설정을 만들지 못했습니다: {reason}. 저장을 다시 누르면 같은 에이전트를 고쳐 다시 시도합니다.",
  "agents.flow.later": "나중에 하기",
  "agents.flow.done":
    "{name} 에이전트를 게시했습니다. 이제 담당 팀 {team}의 사람이 이 에이전트를 씁니다.",
  "agents.flow.leaveTitle": "저장하지 않고 나갈까요?",
  "agents.flow.leaveConsequence":
    "여기서 쓰고 저장하지 않은 내용은 사라집니다. 남기려면 '저장하고 시험하기'를 누르세요.",
  "agents.flow.leave": "나가기",
  "agents.flow.stay": "계속 쓰기",
  "agents.flow.preview": "시험",
  "agents.flow.back": "이전",
  "agents.flow.editSettings": "설정 고치기",
  "agents.flow.publishLater": "나중에 게시",
  "agents.preview.unpublished":
    "아직 게시하지 않았습니다. 이 에이전트의 관리자와 워크스페이스 오너만 이 에이전트를 봅니다.",
  "agents.preview.empty":
    "메시지를 보내면 미리보기 세션이 시작됩니다. 미리보기 세션은 나만 봅니다.",
  "agents.preview.message": "보낼 메시지",
  "agents.preview.send": "보내기",
  "agents.preview.sending": "보내는 중…",
  "agents.preview.openSession": "세션 열기",
  "agents.preview.needsInput":
    "에이전트가 답을 기다립니다. 세션을 열어 답하세요.",
  "agents.preview.dialogTitle": "시험: {settings}",
  "agents.preview.dialogDescription":
    "이 설정을 쓰기 전에 미리보기 세션으로 시험합니다. 미리보기 세션은 나만 봅니다.",
  "agents.publish.title": "이 에이전트를 게시할까요?",
  "agents.publish.consequence":
    "게시하면 담당 팀 {team}의 사람이 이 에이전트를 쓸 수 있습니다.",
  "agents.publish.confirm": "게시",
  "agents.publish.publishing": "게시하는 중…",
  "agents.publish.channelLabel": "관리 Slack 채널",
  "agents.publish.channelHint":
    "담당 팀 {team}에 아직 관리 채널이 없습니다. 이 에이전트의 게시 안내가 올라갈 채널을 정해야 게시할 수 있습니다. 채널 ID(C나 G로 시작)나 채널 링크를 붙여 넣어도 정할 수 있고, 비공개 채널은 이렇게만 정할 수 있습니다.",
  "agents.publish.inviteHint":
    "게시하면 앱이 공개 채널에는 알아서 들어가 안내를 올립니다. 비공개 채널이거나 사람이 앱을 내보낸 공개 채널이면 앱이 만들어진 뒤 그 채널에서 /invite @{agent} 명령을 써야 올라가고, 그때까지 안내는 보류됩니다.",
  "agents.flow.character": "캐릭터 선택",
  "agents.summary.state": "상태",
  "agents.summary.next.name": "저장해도 게시되지 않습니다.",
  "agents.summary.next.job":
    "다음: 저장한 설정을 미리보기 세션으로 시험합니다.",
  "agents.summary.next.preview":
    "다음: 게시하면 담당 팀이 이 에이전트를 쓰고, 채널을 연결할 수 있습니다.",
  "agents.summary.next.channels":
    "Slack을 연결하면 채널에서 이 에이전트를 부릅니다. 나중에 에이전트 화면에서 해도 됩니다.",
  "agent.created":
    "에이전트를 만들었습니다. 세션에서 쓰려면 {menu.instructions}에서 모델 연결과 모델을 골라 저장하세요. 저장하면 첫 설정이 만들어집니다.",
  "agents.flow.team": "담당 팀",
  "agents.flow.teamHint":
    "이 팀의 팀 관리자가 에이전트를 관리합니다. 활성 팀 관리자가 없는 팀은 고를 수 없습니다.",
  "agents.flow.teamRequired": "담당 팀을 고르세요.",
  "agents.flow.teamLocked": "만든 뒤에는 {menu.people}에서 바꿉니다.",
  "agents.flow.memory": "기억을 켠 채로 시작하기",
  "agents.flow.memoryHint":
    "빈 기억으로 시작해, 일하며 알게 된 것을 적어 두고 다음 일에 씁니다. 나중에 {menu.memory} 화면에서 바꿀 수 있습니다.",
  "agents.flow.memoryLocked": "만든 뒤에는 {menu.memory} 화면에서 바꿉니다.",
  "agents.flow.noTeam":
    "속한 팀이 없어 에이전트를 만들 수 없습니다. 오너나 팀 관리자에게 팀에 넣어 달라고 요청하세요.",
  "agents.flow.noTeamAdmin":
    "팀이 없어 에이전트를 만들 수 없습니다. {menu.teams} 화면에서 먼저 팀을 만드세요.",
  "agents.flow.toTeams": "팀으로",
  "slack.notConnectedReadOnly": "이 에이전트는 Slack에 연결되지 않았습니다.",
  "agents.flow.noConnection": "고른 연결은 이 모델을 제공하지 않습니다",
};

export const agentNewEn: Record<keyof typeof agentNewKo, string> = {
  "agents.newTitle": "New agent",
  "agents.newIntro":
    "Until it is published, only agent managers and owners see it.",
  "agents.name": "Name",
  "agents.slug": "Identifier",
  "agents.description": "Description",
  "agents.descriptionOptional": "Description (optional)",
  "agents.descriptionHint": "It shows in the list. The model does not see it.",
  "agents.slugHint":
    "Lowercase letters, digits and hyphens (-). It cannot be changed later.",
  "agents.slugFromName": "From the name: {slug}",
  "agents.slugLocked":
    "The agent is saved, so the identifier can no longer change",
  "agents.slugTaken":
    "Another agent already uses this identifier. Go back to the Name step and change it.",
  "agents.flow.label": "Steps to make an agent",
  "agents.flow.name": "Name",
  "agents.flow.job": "What it does",
  "agents.flow.next": "Next",
  "agents.flow.jobIntro":
    "Write what the agent does in its instructions, and choose the model connection and model it uses. Saving makes the first settings on that connection, which you can test before you publish them.",
  "agents.flow.instructions": "Agent instructions (optional)",
  "agents.flow.saveNext": "Save and test",
  "agents.flow.saving": "Saving…",
  "agents.flow.settingsFailed":
    "The agent was saved, but its first settings could not be made: {reason}. Saving again edits the same agent and tries again.",
  "agents.flow.later": "Do this later",
  "agents.flow.done":
    "{name} is published. The responsible team {team} now uses this agent.",
  "agents.flow.leaveTitle": "Leave without saving?",
  "agents.flow.leaveConsequence":
    "What you typed here and did not save is lost. To keep it, press 'Save and test'.",
  "agents.flow.leave": "Leave",
  "agents.flow.stay": "Keep editing",
  "agents.flow.preview": "Test",
  "agents.flow.back": "Back",
  "agents.flow.editSettings": "Change settings",
  "agents.flow.publishLater": "Publish later",
  "agents.preview.unpublished":
    "Not published yet. Only this agent's managers and the workspace's owners see this agent.",
  "agents.preview.empty":
    "Sending a message starts a preview session. Only you see preview sessions.",
  "agents.preview.message": "Message",
  "agents.preview.send": "Send",
  "agents.preview.sending": "Sending…",
  "agents.preview.openSession": "Open session",
  "agents.preview.needsInput":
    "The agent is waiting for an answer. Open the session to answer.",
  "agents.preview.dialogTitle": "Test: {settings}",
  "agents.preview.dialogDescription":
    "Test these settings in a preview session before using them. Only you see preview sessions.",
  "agents.publish.title": "Publish this agent?",
  "agents.publish.consequence":
    "Once published, the responsible team {team} can use this agent.",
  "agents.publish.confirm": "Publish",
  "agents.publish.publishing": "Publishing…",
  "agents.publish.channelLabel": "Managing Slack channel",
  "agents.publish.channelHint":
    "The responsible team {team} has no managing channel yet. Name the channel this agent's publication notice goes to before publishing. You can also paste a channel ID (it starts with C or G) or a channel link; a private channel can only be named this way.",
  "agents.publish.inviteHint":
    "Once published, the app joins a public channel by itself and posts the notice. For a private channel, or a public channel a person removed the app from, run /invite @{agent} there after the app is made; the notice is held until then.",
  "agents.flow.character": "Choose a character",
  "agents.summary.state": "State",
  "agents.summary.next.name": "Saving does not publish it.",
  "agents.summary.next.job":
    "Next: test the saved settings in a preview session.",
  "agents.summary.next.preview":
    "Next: once published, the responsible team uses this agent and channels can be connected.",
  "agents.summary.next.channels":
    "Connect Slack to call this agent from a channel. You can also do it later on the agent's page.",
  "agent.created":
    "Agent created. To use it in sessions, choose a model connection and model under {menu.instructions} and save. Saving makes the first settings.",
  "agents.flow.team": "Responsible team",
  "agents.flow.teamHint":
    "This team's managers manage the agent. A team with no active team manager can't be picked.",
  "agents.flow.teamRequired": "Pick a responsible team.",
  "agents.flow.teamLocked": "Once made, change it under {menu.people}.",
  "agents.flow.memory": "Start with memory on",
  "agents.flow.memoryHint":
    "It starts with an empty memory, writes down what it learns as it works and uses it next time. You can change this later under {menu.memory}.",
  "agents.flow.memoryLocked": "Once made, change it under {menu.memory}.",
  "agents.flow.noTeam":
    "You are in no team, so you cannot make an agent. Ask an owner or a team manager to add you to a team.",
  "agents.flow.noTeamAdmin":
    "There are no teams, so no agent can be made. Make a team on the {menu.teams} screen first.",
  "agents.flow.toTeams": "Go to Teams",
  "slack.notConnectedReadOnly": "This agent is not connected to Slack.",
  "agents.flow.noConnection": "The chosen connection does not offer this model",
};

export const agentNewJa: Record<keyof typeof agentNewKo, string> = {
  "agents.newTitle": "新規エージェント",
  "agents.newIntro":
    "公開するまでは、エージェント管理者とオーナーだけが見られます。",
  "agents.name": "名前",
  "agents.slug": "識別子",
  "agents.description": "説明",
  "agents.descriptionOptional": "説明（任意）",
  "agents.descriptionHint": "一覧に表示される文です。モデルには渡されません。",
  "agents.slugHint": "英小文字、数字、ハイフン（-）。あとから変更できません。",
  "agents.slugFromName": "名前から: {slug}",
  "agents.slugLocked": "保存したため、識別子は変更できません",
  "agents.slugTaken":
    "この識別子はほかのエージェントがすでに使っています。「名前」ステップに戻って変更してください。",
  "agents.flow.label": "エージェント作成のステップ",
  "agents.flow.name": "名前",
  "agents.flow.job": "役割",
  "agents.flow.next": "次へ",
  "agents.flow.jobIntro":
    "エージェントに任せる仕事を指示に書き、使うモデル接続とモデルを選びます。保存するとその接続で最初の設定が作成され、公開する前にテストできます。",
  "agents.flow.instructions": "エージェントへの指示（任意）",
  "agents.flow.saveNext": "保存してテスト",
  "agents.flow.saving": "保存中…",
  "agents.flow.settingsFailed":
    "エージェントは保存しましたが、最初の設定を作成できませんでした: {reason}。もう一度保存すると、同じエージェントを更新して再試行します。",
  "agents.flow.later": "あとで設定",
  "agents.flow.done":
    "{name}を公開しました。担当チーム {team} がこのエージェントを使えます。",
  "agents.flow.leaveTitle": "保存せずに移動しますか？",
  "agents.flow.leaveConsequence":
    "ここで入力して保存していない内容は失われます。残すには「保存してテスト」を押してください。",
  "agents.flow.leave": "移動する",
  "agents.flow.stay": "編集を続ける",
  "agents.flow.preview": "テスト",
  "agents.flow.back": "戻る",
  "agents.flow.editSettings": "設定を直す",
  "agents.flow.publishLater": "あとで公開",
  "agents.preview.unpublished":
    "まだ公開していません。このエージェントの管理者とワークスペースオーナーだけがこのエージェントを見られます。",
  "agents.preview.empty":
    "メッセージを送るとプレビューセッションが始まります。プレビューセッションは自分だけが見られます。",
  "agents.preview.message": "メッセージ",
  "agents.preview.send": "送信",
  "agents.preview.sending": "送信中…",
  "agents.preview.openSession": "セッションを開く",
  "agents.preview.needsInput":
    "エージェントが回答を待っています。セッションを開いて回答してください。",
  "agents.preview.dialogTitle": "テスト: {settings}",
  "agents.preview.dialogDescription":
    "この設定を使う前に、プレビューセッションでテストします。プレビューセッションは自分だけが見られます。",
  "agents.publish.title": "このエージェントを公開しますか？",
  "agents.publish.consequence":
    "公開すると、担当チーム {team} がこのエージェントを使えます。",
  "agents.publish.confirm": "公開",
  "agents.publish.publishing": "公開中…",
  "agents.publish.channelLabel": "管理用 Slack チャンネル",
  "agents.publish.channelHint":
    "担当チーム {team} にはまだ管理チャンネルがありません。公開する前に、このエージェントの公開のお知らせを投稿するチャンネルを指定してください。チャンネル ID（C または G で始まる）かチャンネルのリンクを貼り付けても指定でき、非公開チャンネルはこの方法でのみ指定できます。",
  "agents.publish.inviteHint":
    "公開すると、アプリは公開チャンネルには自動で参加してお知らせを投稿します。非公開チャンネル、または人がアプリを外した公開チャンネルの場合は、アプリが作られた後にそのチャンネルで /invite @{agent} を実行してください。それまでお知らせは保留されます。",
  "agents.flow.character": "キャラクターを選択",
  "agents.summary.state": "状態",
  "agents.summary.next.name": "保存しても公開はされません。",
  "agents.summary.next.job":
    "次: 保存した設定をプレビューセッションでテストします。",
  "agents.summary.next.preview":
    "次: 公開すると担当チームがこのエージェントを使え、チャンネルを接続できます。",
  "agents.summary.next.channels":
    "Slack を接続するとチャンネルからこのエージェントを呼べます。あとでエージェント画面から接続してもかまいません。",
  "agent.created":
    "エージェントを作成しました。セッションで使うには、「{menu.instructions}」でモデル接続とモデルを選んで保存してください。保存すると最初の設定が作成されます。",
  "agents.flow.team": "担当チーム",
  "agents.flow.teamHint":
    "このチームのチーム管理者がエージェントを管理します。有効なチーム管理者がいないチームは選べません。",
  "agents.flow.teamRequired": "担当チームを選んでください。",
  "agents.flow.teamLocked": "作成後は「{menu.people}」で変更します。",
  "agents.flow.memory": "メモリをオンにして始める",
  "agents.flow.memoryHint":
    "空のメモリで始まり、作業で分かったことを書き留めて次の作業に使います。後から「{menu.memory}」で変更できます。",
  "agents.flow.memoryLocked": "作成後は「{menu.memory}」で変更します。",
  "agents.flow.noTeam":
    "所属するチームがないため、エージェントを作成できません。オーナーかチーム管理者にチームへの追加を依頼してください。",
  "agents.flow.noTeamAdmin":
    "チームがないため、エージェントを作成できません。先に{menu.teams}画面でチームを作成してください。",
  "agents.flow.toTeams": "チームへ",
  "slack.notConnectedReadOnly": "このエージェントはSlackに接続されていません。",
  "agents.flow.noConnection": "選んだ接続はこのモデルを提供していません",
};

export const repositoryEnvironmentKo = {
  "repoEnv.about": "미리 준비해 두면 다음 세션이 바로 일을 시작합니다.",
  "repoEnv.next.ready": "다음 세션은 준비된 환경에서 바로 시작합니다.",
  "repoEnv.next.last": "다음 세션은 {time}에 준비한 환경으로 시작합니다.",
  "repoEnv.next.while":
    "준비가 끝날 때까지 세션은 앞서 준비한 환경으로 시작합니다.",
  "repoEnv.next.scratch": "다음 세션은 처음부터 설치하고 시작합니다.",
  "repoEnv.secret":
    "준비 명령이 비밀 값을 써서, 세션이 시작할 때마다 돌립니다.",
  "repoEnv.outside":
    "준비하면서 받는 파일 가운데 확인할 수 없는 것이 있어서, 세션이 시작할 때마다 설치합니다.",
  "repoEnv.outside.files": "확인할 수 없는 파일: {files}",
  "repoEnv.title": "환경",
  "repoEnv.when":
    "준비 명령, lockfile, 도구 버전이 바뀌면 다시 준비합니다. 바뀌지 않아도 7일마다 합니다.",
  "repoEnv.last": "마지막 준비",
  "repoEnv.again": "다시 준비하기",
  "repoEnv.log": "로그 보기",
  "repoEnv.log.title": "준비 로그",
  "repoEnv.justStarted": "방금 시작",
  "repoEnv.commands": "준비 명령",
  "repoEnv.commands.source": "저장소의 .werft/config.yaml에서 읽습니다.",
  "repoEnv.tools": "도구 버전",
  "repoEnv.none.title": "아직 준비 방법이 없습니다",
  "repoEnv.none.body":
    "세션마다 처음부터 설치합니다. 에이전트에게 맡기면 저장소를 살펴보고 준비 방법을 찾아 PR로 제안합니다.",
  "repoEnv.proposal": "제안한 준비 명령",
  "repoEnv.proposal.body": "PR #{number} 병합하면 적용됩니다.",
  "repoEnv.proposal.open": "PR 보기",
  "repoEnv.session": "세션 보기",
  "repoEnv.github": "GitHub에서 보기",
  "repoEnv.stopped": "{nth}번째 명령에서 멈췄습니다",
  "repoEnv.stopped.body": "에이전트가 이유를 찾아 고친 PR을 엽니다.",
  "repoEnv.blocked": "막힌 파일이 있어서 이번에 준비한 것은 쓰지 않습니다",
  "repoEnv.blocked.packages": "막힌 것: {packages}",
  "repoEnv.blocked.package": "{name} {version} ({reason})",
  "repoEnv.blocked.file": "{name} ({reason})",
  "repoEnv.blocked.differs": "알려진 것과 내용이 다름",
  "repoEnv.blocked.withdrawn": "목록에서 거둠",
  "repoEnv.blocked.again": "{day}에 다시 준비합니다.",
  "repoEnv.ask": "에이전트에게 맡기기",
  "repoEnv.ask.title": "에이전트에게 준비 방법을 맡길까요?",
  "repoEnv.ask.body":
    "저장소를 살펴보고, 명령을 돌려 본 뒤, 준비 방법을 담은 PR을 엽니다. 병합하면 적용됩니다. 비용은 이 에이전트의 예산에서 나갑니다.",
  "repoEnv.fix": "고쳐 달라고 하기",
  "repoEnv.fix.title": "에이전트에게 고쳐 달라고 할까요?",
  "repoEnv.fix.body":
    "멈춘 이유를 찾아 명령을 다시 돌려 본 뒤, 고친 내용을 담은 PR을 엽니다. 병합하면 적용됩니다. 비용은 이 에이전트의 예산에서 나갑니다.",
  "repoEnv.ask.agent": "맡길 에이전트",
  "repoEnv.ask.shellBlocked": "셸을 차단한 에이전트에는 맡길 수 없습니다.",
  "repoEnv.ask.confirm": "맡기기",
  "repoEnv.state.none": "환경 준비 안 됨",
  "repoEnv.state.finding": "준비 방법 찾는 중",
  "repoEnv.state.proposal": "준비 PR 병합 대기",
  "repoEnv.state.running": "환경 준비 중",
  "repoEnv.state.ready": "환경 준비됨",
  "repoEnv.state.failed": "환경 준비 실패",
  "repoEnv.state.each": "세션마다 준비",
};
type Key = keyof typeof repositoryEnvironmentKo;
export const repositoryEnvironmentEn: Record<Key, string> = {
  "repoEnv.about":
    "Set up ahead, so the next session can start working right away.",
  "repoEnv.next.ready":
    "The next session starts right away in the prepared environment.",
  "repoEnv.next.last":
    "The next session starts with the environment set up {time}.",
  "repoEnv.next.while":
    "Until this is done, sessions start with the environment set up before.",
  "repoEnv.next.scratch":
    "The next session installs from scratch and then starts.",
  "repoEnv.secret":
    "The setup commands use a secret, so each session runs them when it starts.",
  "repoEnv.outside":
    "Some files downloaded during setup can't be verified, so each session installs them when it starts.",
  "repoEnv.outside.files": "Files that can't be verified: {files}",
  "repoEnv.title": "Environment",
  "repoEnv.when":
    "Runs again when the commands, the lockfile or the tool versions change, and every 7 days.",
  "repoEnv.last": "Last setup",
  "repoEnv.again": "Set up again",
  "repoEnv.log": "View log",
  "repoEnv.log.title": "Setup log",
  "repoEnv.justStarted": "Just started",
  "repoEnv.commands": "Setup commands",
  "repoEnv.commands.source": "Read from .werft/config.yaml in the repository.",
  "repoEnv.tools": "Tool versions",
  "repoEnv.none.title": "No setup yet",
  "repoEnv.none.body":
    "Each session installs from scratch. An agent can look through the repository and propose a setup as a PR.",
  "repoEnv.proposal": "Proposed setup commands",
  "repoEnv.proposal.body": "Merging PR #{number} applies them.",
  "repoEnv.proposal.open": "View PR",
  "repoEnv.session": "Open session",
  "repoEnv.github": "View on GitHub",
  "repoEnv.stopped": "Stopped at the {nth} command",
  "repoEnv.stopped.body": "An agent finds why and opens a PR with the fix.",
  "repoEnv.blocked": "Something was blocked, so this setup won't be used",
  "repoEnv.blocked.packages": "Blocked: {packages}",
  "repoEnv.blocked.package": "{name} {version} ({reason})",
  "repoEnv.blocked.file": "{name} ({reason})",
  "repoEnv.blocked.differs": "Not the contents it is known for",
  "repoEnv.blocked.withdrawn": "Taken off the list",
  "repoEnv.blocked.again": "Setup runs again on {day}.",
  "repoEnv.ask": "Ask an agent",
  "repoEnv.ask.title": "Ask an agent for the setup?",
  "repoEnv.ask.body":
    "It looks through the repository, tries the commands and opens a PR with the setup. Merging it applies it. The cost comes from this agent's budget.",
  "repoEnv.fix": "Ask to fix",
  "repoEnv.fix.title": "Ask an agent to fix it?",
  "repoEnv.fix.body":
    "It finds why it stopped, runs the commands again and opens a PR with the fix. Merging it applies it. The cost comes from this agent's budget.",
  "repoEnv.ask.agent": "Agent",
  "repoEnv.ask.shellBlocked": "Agents with the shell blocked can't be asked.",
  "repoEnv.ask.confirm": "Ask",
  "repoEnv.state.none": "Environment not set up",
  "repoEnv.state.finding": "Looking for a setup",
  "repoEnv.state.proposal": "Setup PR waiting for merge",
  "repoEnv.state.running": "Setting up environment",
  "repoEnv.state.ready": "Environment ready",
  "repoEnv.state.failed": "Environment setup failed",
  "repoEnv.state.each": "Set up in each session",
};
export const repositoryEnvironmentJa: Record<Key, string> = {
  "repoEnv.about":
    "前もって準備しておくと、次のセッションがすぐに作業を始められます。",
  "repoEnv.next.ready": "次のセッションは、準備済みの環境ですぐに始まります。",
  "repoEnv.next.last": "次のセッションは、{time} に準備した環境で始まります。",
  "repoEnv.next.while":
    "準備が終わるまで、セッションは前に準備した環境で始まります。",
  "repoEnv.next.scratch":
    "次のセッションは、最初からインストールして始まります。",
  "repoEnv.secret":
    "準備コマンドがシークレットを使うため、セッションが始まるたびに実行します。",
  "repoEnv.outside":
    "準備中にダウンロードするファイルに確認できないものがあるため、セッションが始まるたびにインストールします。",
  "repoEnv.outside.files": "確認できないファイル: {files}",
  "repoEnv.title": "環境",
  "repoEnv.when":
    "準備コマンド、lockfile、ツールのバージョンが変わると準備し直します。変わらなくても 7 日ごとに行います。",
  "repoEnv.last": "前回の準備",
  "repoEnv.again": "準備し直す",
  "repoEnv.log": "ログを見る",
  "repoEnv.log.title": "準備のログ",
  "repoEnv.justStarted": "開始したばかり",
  "repoEnv.commands": "準備コマンド",
  "repoEnv.commands.source":
    "リポジトリの .werft/config.yaml から読み取ります。",
  "repoEnv.tools": "ツールのバージョン",
  "repoEnv.none.title": "まだ準備の方法がありません",
  "repoEnv.none.body":
    "セッションごとに最初からインストールします。エージェントに任せると、リポジトリを調べて準備の方法を PR で提案します。",
  "repoEnv.proposal": "提案された準備コマンド",
  "repoEnv.proposal.body": "PR #{number} をマージすると適用されます。",
  "repoEnv.proposal.open": "PR を見る",
  "repoEnv.session": "セッションを見る",
  "repoEnv.github": "GitHub で見る",
  "repoEnv.stopped": "{nth} 番目のコマンドで止まりました",
  "repoEnv.stopped.body": "エージェントが理由を調べ、直した PR を開きます。",
  "repoEnv.blocked":
    "ブロックされたファイルがあるため、今回準備したものは使いません",
  "repoEnv.blocked.packages": "ブロックされたもの: {packages}",
  "repoEnv.blocked.package": "{name} {version}（{reason}）",
  "repoEnv.blocked.file": "{name}（{reason}）",
  "repoEnv.blocked.differs": "既知のものと内容が異なる",
  "repoEnv.blocked.withdrawn": "リストから取り下げ",
  "repoEnv.blocked.again": "{day}に再度準備します。",
  "repoEnv.ask": "エージェントに任せる",
  "repoEnv.ask.title": "準備の方法をエージェントに任せますか？",
  "repoEnv.ask.body":
    "リポジトリを調べ、コマンドを試してから、準備の方法を入れた PR を開きます。マージすると適用されます。費用はこのエージェントの予算から出ます。",
  "repoEnv.fix": "直してもらう",
  "repoEnv.fix.title": "エージェントに直してもらいますか？",
  "repoEnv.fix.body":
    "止まった理由を調べ、コマンドをもう一度試してから、直した内容の PR を開きます。マージすると適用されます。費用はこのエージェントの予算から出ます。",
  "repoEnv.ask.agent": "任せるエージェント",
  "repoEnv.ask.shellBlocked":
    "シェルをブロックしたエージェントには任せられません。",
  "repoEnv.ask.confirm": "任せる",
  "repoEnv.state.none": "環境は未準備",
  "repoEnv.state.finding": "準備の方法を調査中",
  "repoEnv.state.proposal": "準備の PR がマージ待ち",
  "repoEnv.state.running": "環境を準備中",
  "repoEnv.state.ready": "環境は準備済み",
  "repoEnv.state.failed": "環境の準備に失敗",
  "repoEnv.state.each": "セッションごとに準備",
};

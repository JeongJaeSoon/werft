import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  startLate: "시작이 늦어지고 있어요. 준비되면 바로 시작해요",
  // A notify_only thread's one start line, never edited.
  workStarted: "작업을 시작했어요",
  noCapacity: "지금 자리가 없어 시작하지 못했어요. 잠시 뒤 다시 요청해 주세요",
  noCapacityPaused:
    "자리가 없어 다시 시작하지 못했어요. 세션은 일시 정지 상태로 두었으니 잠시 뒤 다시 시작해 주세요",
  repositoryRequired:
    "이 에이전트가 쓸 수 있는 저장소가 없거나(저장소를 고르지 않았거나, 카탈로그에서 빠졌거나, 워크스페이스 상한이 허용하지 않아요) 에이전트의 GitHub 설정을 읽을 수 없어 시작하지 못했어요. 에이전트 관리자가 웹 콘솔에서 GitHub 설정을 확인하고, 저장소가 필요하면 골라 저장해야 해요",
  // The thread's connect card for a start a missing GitHub piece refused:
  // what is missing, who can connect it, and to mention again after, over
  // the [connectInConsole] button. The unknown one says the line above.
  githubAppMissing:
    "PR을 열려면 이 저장소에 GitHub App이 필요해요. 연결은 워크스페이스 오너가 할 수 있어요. 연결한 뒤 다시 불러 주세요.",
  githubRepositoryNotChosen:
    "이 에이전트가 쓸 저장소가 아직 골라지지 않았어요. 저장소는 에이전트 관리자가 고를 수 있어요. 연결한 뒤 다시 불러 주세요.",
  githubSetupUnknown:
    "이 에이전트가 쓸 수 있는 저장소가 없거나(저장소를 고르지 않았거나, 카탈로그에서 빠졌거나, 워크스페이스 상한이 허용하지 않아요) 에이전트의 GitHub 설정을 읽을 수 없어 시작하지 못했어요. 연결은 워크스페이스 오너나 에이전트 관리자가 할 수 있어요. 연결한 뒤 다시 불러 주세요.",
  connectInConsole: "콘솔에서 연결",
  releaseUnavailable:
    "이 에이전트가 쓰는 모델 연결이 꺼졌거나 그 모델이 연결 목록에서 빠져 시작하지 못했어요. 에이전트 관리자가 웹 콘솔의 에이전트 설정에서 쓸 수 있는 연결과 모델을 골라 저장해야 해요",
  releaseUnreadable:
    "에이전트의 지금 설정을 이 판이 읽지 못해 시작하지 못했어요. 워크스페이스 오너가 새 판으로 올리거나, 에이전트 관리자가 웹 콘솔의 변경 이력에서 다른 설정을 써야 해요",
  noActiveRelease:
    "이 에이전트는 아직 게시되지 않았어요. 웹 콘솔에서 미리 써 본 뒤 게시하면 Slack에서 쓸 수 있어요",
  // A GitHub tool refused for the same people; never says who.
  githubRefused:
    "이 작업에 게스트이거나 확인되지 않은 사람이 참여해 GitHub 도구(PR, 이슈, 리뷰, CI, push, workflow)를 쓰지 않았어요. 워크스페이스 멤버가 이어서 요청하면 쓸 수 있어요",
} as const;

export const SLACK_START_NOTICES: Record<
  UserLocale,
  Record<keyof typeof ko, string>
> = {
  ko,
  ja: {
    startLate: "開始が遅れています。準備ができしだい始めます",
    workStarted: "作業を始めました",
    noCapacity:
      "今は空きがなく開始できませんでした。しばらくしてからもう一度リクエストしてください",
    noCapacityPaused:
      "空きがなく再開できませんでした。セッションは一時停止のままにしてあるので、しばらくしてからもう一度再開してください",
    repositoryRequired:
      "このエージェントが使えるリポジトリがないか(リポジトリが選ばれていない、カタログから外れている、またはワークスペースの上限が許可していません)、エージェントのGitHub設定を読み取れないため、開始できませんでした。エージェントの管理者がWebコンソールでGitHub設定を確認し、リポジトリが必要なら選んで保存する必要があります",
    githubAppMissing:
      "PRを開くには、このリポジトリにGitHub Appが必要です。接続はワークスペースオーナーができます。接続したあと、もう一度呼んでください。",
    githubRepositoryNotChosen:
      "このエージェントが使うリポジトリがまだ選ばれていません。リポジトリはエージェントの管理者が選べます。接続したあと、もう一度呼んでください。",
    githubSetupUnknown:
      "このエージェントが使えるリポジトリがないか(リポジトリが選ばれていない、カタログから外れている、またはワークスペースの上限が許可していません)、エージェントのGitHub設定を読み取れないため、開始できませんでした。接続はワークスペースオーナーかエージェントの管理者ができます。接続したあと、もう一度呼んでください。",
    connectInConsole: "コンソールで接続",
    releaseUnavailable:
      "このエージェントが使うモデル接続が無効になったか、そのモデルが接続の一覧から外れたため、開始できませんでした。エージェントの管理者がWebコンソールのエージェント設定で、使える接続とモデルを選んで保存する必要があります",
    releaseUnreadable:
      "このバージョンではエージェントの現在の設定を読み取れないため、開始できませんでした。新しいバージョンに上げるか、エージェントの管理者がWebコンソールの変更履歴から別の設定を使う必要があります",
    noActiveRelease:
      "このエージェントはまだ公開されていません。Webコンソールで試してから公開すると、Slackで使えるようになります",
    githubRefused:
      "この作業にゲストまたは確認できない人が参加したため、GitHub のツール (PR、イシュー、レビュー、CI、push、workflow) は使いませんでした。ワークスペースのメンバーが続けて依頼すれば使えます",
  },
  en: {
    startLate:
      "This is taking a while to start. It begins as soon as it's ready",
    workStarted: "Started working on this",
    noCapacity:
      "There was no room to start this right now. Please ask again in a little while",
    noCapacityPaused:
      "There was no room to resume this. The session stays paused; please resume it again in a little while",
    repositoryRequired:
      "The agent couldn't start because it has no repository it can use (none was chosen, it was removed from the catalog, or the workspace ceiling does not allow it) or its GitHub settings can't be read. An agent manager needs to check the GitHub settings in the web console and, if a repository is needed, choose one and save",
    githubAppMissing:
      "Opening a pull request needs the GitHub App on this repository. A workspace owner can connect it. Mention me again once it is connected.",
    githubRepositoryNotChosen:
      "No repository has been chosen for this agent yet. An agent manager can choose one. Mention me again once it is connected.",
    githubSetupUnknown:
      "The agent couldn't start because it has no repository it can use (none was chosen, it was removed from the catalog, or the workspace ceiling does not allow it) or its GitHub settings can't be read. A workspace owner or an agent manager can connect it. Mention me again once it is connected.",
    connectInConsole: "Connect in the console",
    releaseUnavailable:
      "The agent couldn't start because its model connection was disabled or its model left the connection's list. An agent manager needs to choose an available connection and model in the agent's settings in the web console and save",
    releaseUnreadable:
      "The agent couldn't start because this version can't read its current settings. Upgrade to a newer version, or have an agent manager use other settings from the change history in the web console",
    noActiveRelease:
      "This agent is not published yet. Try it in the web console and publish it to use it in Slack",
    githubRefused:
      "A guest or someone who could not be confirmed took part in this work, so the GitHub tools (pull requests, issues, reviews, CI, pushes, workflows) were not used. They work when a workspace member asks next",
  },
};

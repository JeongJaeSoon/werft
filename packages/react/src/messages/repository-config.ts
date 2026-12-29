export const repositoryConfigKo = {
  "session.launches.decidedBy.repository_file": "저장소 설정이 정함",
  "session.event.configPrevious":
    "{repositories} 설정을 읽지 못해 마지막으로 정상 확인한 설정을 사용했습니다.",
  "session.event.configDefault":
    "{repositories} 설정을 읽지 못해 기본 환경을 사용했습니다.",
  "session.event.configBlocked":
    "에이전트 관리자나 오너가 Docker를 차단해 {repositories} 요청을 적용하지 않았습니다.",
  "session.event.configUnavailable":
    "설치 환경에서 Docker를 제공하지 않아 {repositories} 요청을 적용하지 않았습니다.",
  "session.event.configTools":
    "{repositories}에서 요청한 도구 이미지가 없어 기본 이미지로 시작했습니다.",
  "session.event.commandsGiven":
    "{repository} 설정 파일의 명령을 에이전트에게 건넸습니다.",
  "session.event.commandResult.succeeded": "{repository}의 명령이 끝났습니다.",
  "session.event.commandResult.refused":
    "에이전트가 {repository}의 명령을 실행하지 않았습니다.",
  "session.event.commandResult.refused.reason":
    "에이전트가 {repository}의 명령을 실행하지 않았습니다. 까닭: {reason}",
  "session.event.commandResult.command_failed":
    "{repository}의 명령이 실패했습니다.",
  "session.event.commandResult.no_result":
    "{repository}의 명령 결과를 받지 못했습니다.",
  "session.event.commandsStopped":
    "{repository}의 명령이 세 번 연속 성공하지 못해 이 세션에서는 건너뜁니다. 다시 켜려면 설정 파일의 명령을 고치거나 새 세션을 여세요.",
};

export const repositoryConfigEn: Record<
  keyof typeof repositoryConfigKo,
  string
> = {
  "session.launches.decidedBy.repository_file":
    "Set by the repository configuration",
  "session.event.configPrevious":
    "Werft could not read the configuration for {repositories} and used the last valid version.",
  "session.event.configDefault":
    "Werft could not read the configuration for {repositories} and used the default environment.",
  "session.event.configBlocked":
    "An agent manager or an owner blocked Docker, so Werft skipped the request from {repositories}.",
  "session.event.configUnavailable":
    "Docker is unavailable on this installation, so Werft skipped the request from {repositories}.",
  "session.event.configTools":
    "The tool image requested by {repositories} is unavailable. Werft started with the default image.",
  "session.event.commandsGiven":
    "Werft gave the agent the commands in the configuration of {repository}.",
  "session.event.commandResult.succeeded":
    "The commands of {repository} finished.",
  "session.event.commandResult.refused":
    "The agent did not run the commands of {repository}.",
  "session.event.commandResult.refused.reason":
    "The agent did not run the commands of {repository}. Reason: {reason}",
  "session.event.commandResult.command_failed":
    "The commands of {repository} failed.",
  "session.event.commandResult.no_result":
    "No result was reported for the commands of {repository}.",
  "session.event.commandsStopped":
    "The commands of {repository} did not succeed three times in a row, so this session skips them. To run them again, change them in the configuration file or start a new session.",
};

export const repositoryConfigJa: Record<
  keyof typeof repositoryConfigKo,
  string
> = {
  "session.launches.decidedBy.repository_file": "リポジトリの設定で決定",
  "session.event.configPrevious":
    "{repositories} の設定を読み取れなかったため、最後に正常に読み取れた設定を使いました。",
  "session.event.configDefault":
    "{repositories} の設定を読み取れなかったため、既定の環境を使いました。",
  "session.event.configBlocked":
    "エージェント管理者かオーナーが Docker をブロックしたため、{repositories} の要求を適用しませんでした。",
  "session.event.configUnavailable":
    "この環境では Docker を利用できないため、{repositories} の要求を適用しませんでした。",
  "session.event.configTools":
    "{repositories} が要求したツールのイメージがないため、既定のイメージで起動しました。",
  "session.event.commandsGiven":
    "{repository} の設定ファイルのコマンドをエージェントに渡しました。",
  "session.event.commandResult.succeeded":
    "{repository} のコマンドが終わりました。",
  "session.event.commandResult.refused":
    "エージェントは {repository} のコマンドを実行しませんでした。",
  "session.event.commandResult.refused.reason":
    "エージェントは {repository} のコマンドを実行しませんでした。理由: {reason}",
  "session.event.commandResult.command_failed":
    "{repository} のコマンドが失敗しました。",
  "session.event.commandResult.no_result":
    "{repository} のコマンドの結果が届きませんでした。",
  "session.event.commandsStopped":
    "{repository} のコマンドが3回続けて成功しなかったため、このセッションでは省きます。再び実行するには、設定ファイルのコマンドを直すか、新しいセッションを開始してください。",
};

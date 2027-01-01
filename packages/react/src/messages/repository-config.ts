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
  "session.event.toolUsed": "저장소의 {file}대로 {tool} {version} 사용",
  "session.event.toolImageRuns": "지금은 기본 이미지의 {tool} {version} 사용",
  "session.event.toolNone": "기본 이미지에는 {tool} 없음",
  "session.event.toolKept.no_such_version":
    "{file}의 {name}: Werft가 아는 버전이 아니라서 설치하지 못했습니다",
  "session.event.toolKept.too_new":
    "{file}의 {name}: 나온 지 얼마 되지 않은 버전이라 아직 설치하지 않습니다",
  "session.event.toolKept.address_closed":
    "{file}의 {name}: 이 에이전트는 패키지를 받을 수 없어 설치하지 못했습니다",
  "session.event.toolKept.too_slow":
    "{file}의 {name}: 1분 안에 받지 못해 설치하지 못했습니다",
  "session.event.toolKept.no_checksum":
    "{file}의 {name}: 만든 곳이 체크섬도 서명도 주지 않아 설치하지 않습니다",
  "session.event.toolKept.refused":
    "{file}의 {name}: 패키지 보안 검사를 지나지 못해 설치하지 않습니다",
  "session.event.toolKept.failed":
    "{file}의 {name}: 받거나 설치하다 실패했습니다",
  "session.event.toolSkipped.unreadable":
    "{file}: 형식이 맞지 않아 도구 버전을 읽지 못했습니다",
  "session.event.toolSkipped.runs_code":
    "{file}의 {name}: 명령을 돌려야 알 수 있는 버전이라 쓰지 않습니다",
  "session.event.toolSkipped.not_a_version":
    "{file}의 {name}: 22나 22.20.0처럼 적은 버전만 씁니다",
  "session.event.toolSkipped.second_version":
    "{file}의 {name}: 여러 버전 가운데 첫 번째만 씁니다",
  "session.event.toolSkipped.not_listed":
    "{file}의 {name}: Werft가 설치하는 도구가 아닙니다",
  "session.event.toolMore": "그 밖에 쓰지 않는 도구 버전 {count}개",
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
  "session.event.toolUsed": "Using {tool} {version}, as {file} asks",
  "session.event.toolImageRuns":
    "Using {tool} {version} from the default image for now",
  "session.event.toolNone": "The default image has no {tool}",
  "session.event.toolKept.no_such_version":
    "{name} in {file} was not installed: Werft knows no such version",
  "session.event.toolKept.too_new":
    "{name} in {file} is not installed yet: it came out too recently",
  "session.event.toolKept.address_closed":
    "{name} in {file} was not installed: this agent may not download packages",
  "session.event.toolKept.too_slow":
    "{name} in {file} was not installed: it did not arrive within a minute",
  "session.event.toolKept.no_checksum":
    "{name} in {file} is not installed: its maker publishes no checksum or signature",
  "session.event.toolKept.refused":
    "{name} in {file} is not installed: it did not pass the package security check",
  "session.event.toolKept.failed":
    "{name} in {file} was not installed: the download or the installation failed",
  "session.event.toolSkipped.unreadable":
    "Werft could not read tool versions from {file}: its format is not valid",
  "session.event.toolSkipped.runs_code":
    "{name} in {file} is not used: its version is known only by running a command",
  "session.event.toolSkipped.not_a_version":
    "{name} in {file} is not used: write a version such as 22 or 22.20.0",
  "session.event.toolSkipped.second_version":
    "{name} in {file}: only the first of several versions is used",
  "session.event.toolSkipped.not_listed":
    "{name} in {file} is not a tool Werft installs",
  "session.event.toolMore": "Other tool versions not used: {count}",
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
  "session.event.toolUsed":
    "リポジトリの {file} に従って {tool} {version} を使用",
  "session.event.toolImageRuns": "今は既定のイメージの {tool} {version} を使用",
  "session.event.toolNone": "既定のイメージに {tool} はありません",
  "session.event.toolKept.no_such_version":
    "{file} の {name}: Werft が知るバージョンではないため、インストールできませんでした",
  "session.event.toolKept.too_new":
    "{file} の {name}: 公開されて間もないバージョンのため、まだインストールしません",
  "session.event.toolKept.address_closed":
    "{file} の {name}: このエージェントはパッケージを取得できないため、インストールできませんでした",
  "session.event.toolKept.too_slow":
    "{file} の {name}: 1分以内に取得できず、インストールできませんでした",
  "session.event.toolKept.no_checksum":
    "{file} の {name}: 提供元がチェックサムも署名も公開していないため、インストールしません",
  "session.event.toolKept.refused":
    "{file} の {name}: パッケージのセキュリティ検査を通らなかったため、インストールしません",
  "session.event.toolKept.failed":
    "{file} の {name}: 取得かインストールに失敗しました",
  "session.event.toolSkipped.unreadable":
    "{file}: 形式が正しくないため、ツールのバージョンを読み取れませんでした",
  "session.event.toolSkipped.runs_code":
    "{file} の {name}: コマンドを実行しないと分からないバージョンのため、使いません",
  "session.event.toolSkipped.not_a_version":
    "{file} の {name}: 22 や 22.20.0 のように書いたバージョンだけを使います",
  "session.event.toolSkipped.second_version":
    "{file} の {name}: 複数のバージョンのうち最初のものだけを使います",
  "session.event.toolSkipped.not_listed":
    "{file} の {name}: Werft がインストールするツールではありません",
  "session.event.toolMore": "ほかに使わないツールのバージョン: {count} 件",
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

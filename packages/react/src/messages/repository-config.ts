export const repositoryConfigKo = {
  "session.launches.decidedBy.repository_file": "저장소 설정이 정함",
  "session.event.configPrevious":
    "{repositories} 설정을 읽지 못해 마지막으로 정상 확인한 설정을 사용했습니다.",
  "session.event.configDefault":
    "{repositories} 설정을 읽지 못해 기본 환경을 사용했습니다.",
  "session.event.configBlocked":
    "관리자가 Docker를 차단해 {repositories} 요청을 적용하지 않았습니다.",
  "session.event.configUnavailable":
    "설치 환경에서 Docker를 제공하지 않아 {repositories} 요청을 적용하지 않았습니다.",
  "session.event.configTools":
    "{repositories}에서 요청한 도구 이미지가 없어 기본 이미지로 시작했습니다.",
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
    "An administrator blocked Docker, so Werft skipped the request from {repositories}.",
  "session.event.configUnavailable":
    "Docker is unavailable on this installation, so Werft skipped the request from {repositories}.",
  "session.event.configTools":
    "The tool image requested by {repositories} is unavailable. Werft started with the default image.",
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
    "管理者が Docker をブロックしたため、{repositories} の要求を適用しませんでした。",
  "session.event.configUnavailable":
    "この環境では Docker を利用できないため、{repositories} の要求を適用しませんでした。",
  "session.event.configTools":
    "{repositories} が要求したツールのイメージがないため、既定のイメージで起動しました。",
};

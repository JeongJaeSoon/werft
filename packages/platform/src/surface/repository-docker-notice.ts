import type { UserLocale } from "@werft-ai/contracts";

// Names can be supplied by administrators. A notice never names a Slack
// audience, even in clients which use the fallback text as markup.
function name(value: string) {
  return value
    .replaceAll("@", "＠")
    .replaceAll("<", "＜")
    .replaceAll(">", "＞")
    .replace(/[\r\n]+/g, " ");
}

/** The notice once someone pressed [Block]. */
export function repositoryDockerBlockedText(
  locale: UserLocale,
  personName: string,
) {
  const person = name(personName);
  switch (locale) {
    case "ko":
      return `${person} 님이 docker를 막았습니다`;
    case "en":
      return `${person} blocked Docker`;
    case "ja":
      return `${person} さんがDockerをブロックしました`;
  }
}

export function repositoryDockerText(
  locale: UserLocale,
  agentName: string,
  repositoryId: string,
) {
  const agent = name(agentName),
    repository = name(repositoryId);
  switch (locale) {
    case "ko":
      return `${agent} 에이전트가 Docker를 사용합니다. ${repository} 저장소의 .werft/config.yaml에서 Docker를 켰습니다. 막으면 이 에이전트의 모든 저장소에서 Docker를 사용할 수 없습니다. 따름을 고르면 저장소 파일이 docker를 켠 세션은 전용 VM에서 뜨고, 그 세션의 도구는 세션 자격을 읽을 수 있습니다. 진짜 키와 비밀의 진짜 값은 세션 밖에 있습니다.`;
    case "en":
      return `Agent ${agent} will use Docker. The .werft/config.yaml file in ${repository} enabled Docker for sessions using this repository. Blocking Docker applies to every repository for this agent. When the agent follows repository settings, a session whose repository file turns Docker on starts in a dedicated VM, and its tools can read its session credentials. Real keys and the real values of secrets stay outside the session.`;
    case "ja":
      return `エージェント ${agent} が Docker を使用します。${repository} の .werft/config.yaml で Docker が有効になりました。ブロックすると、このエージェントのすべてのリポジトリで Docker が使えなくなります。リポジトリの設定に従うと、リポジトリのファイルが Docker を有効にしたセッションは専用 VM で起動し、そのセッションのツールはセッションの認証情報を読めます。本物のキーと秘密の本当の値はセッションの外にあります。`;
  }
}

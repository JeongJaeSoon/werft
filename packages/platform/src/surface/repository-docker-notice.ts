import type { UserLocale } from "@werft-ai/contracts";

// Names can be supplied by owners. A notice never names a Slack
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
      return `${person} 님이 Docker를 막았습니다`;
    case "en":
      return `${person} blocked Docker`;
    case "ja":
      return `${person} さんがDockerをブロックしました`;
  }
}

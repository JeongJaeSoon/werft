/**
 * The part of `SLACK_NOTICE_MESSAGES` about [Block] on the notice that a
 * repository file turned Docker on.
 */
export const SLACK_DOCKER_BLOCK_NOTICES = {
  ko: {
    dockerBlock: "막기",
    dockerBlockAlready: "이미 막혀 있습니다",
    dockerBlockNoRight: "이 에이전트의 docker를 막을 권한이 없어요",
    dockerBlockUnavailable:
      "지금은 docker를 막지 못했어요. 잠시 뒤 다시 눌러 주세요",
  },
  ja: {
    dockerBlock: "ブロック",
    dockerBlockAlready: "すでにブロックされています",
    dockerBlockNoRight:
      "このエージェントのDockerをブロックする権限がありません",
    dockerBlockUnavailable:
      "今はDockerをブロックできませんでした。しばらくしてからもう一度押してください",
  },
  en: {
    dockerBlock: "Block",
    dockerBlockAlready: "Docker is already blocked",
    dockerBlockNoRight:
      "You don't have permission to block Docker for this agent",
    dockerBlockUnavailable:
      "Docker couldn't be blocked right now. Press again in a moment",
  },
} as const;

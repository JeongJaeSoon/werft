import type { UserLocale } from "../access-control/auth.ts";

const ko = {
  mcpAskExpired: "이 물음은 기한이 지나 닫혔어요. 필요하면 다시 요청해 주세요",
  mcpAskAlreadyChosen: "이 물음에는 이미 답했어요",
  mcpAskNotYours: "이 물음은 요청한 사람만 답할 수 있어요",
  mcpAskChanged: "이 버튼은 처리할 수 없어요. 다시 요청해 주세요",
  // To who let their account be used, where the work's post is gone or another's.
  mcpAskPostNotFound:
    "직접 쓴 요청 글을 찾지 못해 시작하지 못했어요. 필요한 내용을 이 스레드에 새로 적어 주세요",
};

/**
 * What the presser alone is told when a press of the card that asks which
 * account to try an MCP server with again chose nothing, or started nothing.
 */
export const SLACK_ACCOUNT_ASK_NOTICES = {
  ko,
  ja: {
    mcpAskExpired:
      "この質問は期限が過ぎたため閉じました。必要な場合は、もう一度依頼してください",
    mcpAskAlreadyChosen: "この質問にはすでに答えています",
    mcpAskNotYours: "この質問には依頼した人だけが答えられます",
    mcpAskChanged: "このボタンは処理できません。もう一度依頼してください",
    mcpAskPostNotFound:
      "ご自身が書いた依頼が見つからず、始められませんでした。必要な内容をこのスレッドに新しく書いてください",
  },
  en: {
    mcpAskExpired:
      "This question has closed because its time ran out. Ask again if it is still needed",
    mcpAskAlreadyChosen: "This question has already been answered",
    mcpAskNotYours: "Only the person who asked can answer this question",
    mcpAskChanged: "This button can't be handled. Please ask again",
    mcpAskPostNotFound:
      "This couldn't start because no request you wrote yourself was found. Write what you need in this thread",
  },
} as const satisfies Record<UserLocale, Record<keyof typeof ko, string>>;

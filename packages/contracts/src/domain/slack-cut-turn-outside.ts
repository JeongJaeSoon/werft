import type { UserLocale } from "../access-control/auth.ts";

/**
 * Beside the button that goes on from a cut-off turn which may have done
 * something outside: after `workerGoneNote`, whose sentence ending the owner
 * fixed, and alone after the lines that end as the other notices do.
 * `afterAgain` follows a note that has said what running it again does.
 */
export const SLACK_CUT_TURN_OUTSIDE: Record<
  UserLocale,
  { afterNote: string; afterAgain: string; alone: string }
> = {
  ko: {
    afterAgain:
      "그때 push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
    afterNote:
      "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
    alone:
      "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인할게요.",
  },
  en: {
    afterAgain:
      "The agent is then told to check first for anything it already did outside, such as a push or a comment.",
    afterNote:
      "If you continue, the agent is told to check first for anything it already did outside, such as a push or a comment.",
    alone:
      "If you continue, I will first check for anything I already did outside, such as a push or a comment.",
  },
  ja: {
    afterAgain:
      "その際、push やコメントなど、外部ですでに行ったことがないか先に確認するよう、エージェントに伝えます。",
    afterNote:
      "続けると、push やコメントなど、外部ですでに行ったことがないか先に確認するよう、エージェントに伝えます。",
    alone:
      "続ける場合は、push やコメントなど、外部ですでに行ったことがないか先に確認します。",
  },
};

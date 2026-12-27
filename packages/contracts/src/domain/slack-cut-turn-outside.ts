import type { UserLocale } from "../access-control/auth.ts";

/**
 * Beside the button that goes on from a cut-off turn which may have done
 * something outside: after `workerGoneNote`, whose sentence ending the owner
 * fixed, and alone after the lines that end as the other notices do.
 */
export const SLACK_CUT_TURN_OUTSIDE: Record<
  UserLocale,
  { afterNote: string; alone: string }
> = {
  ko: {
    afterNote:
      "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인하라고 에이전트에게 알립니다.",
    alone:
      "이어서 하면, push나 댓글처럼 바깥에 이미 한 일이 있는지 먼저 확인할게요.",
  },
  en: {
    afterNote:
      "If you continue, the agent is told to check first for anything it already did outside, such as a push or a comment.",
    alone:
      "If you continue, I will first check for anything I already did outside, such as a push or a comment.",
  },
  ja: {
    afterNote:
      "続けると、push やコメントなど、外部ですでに行ったことがないか先に確認するよう、エージェントに伝えます。",
    alone:
      "続ける場合は、push やコメントなど、外部ですでに行ったことがないか先に確認します。",
  },
};

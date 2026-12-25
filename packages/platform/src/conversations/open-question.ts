import type { ClaimedReplyJudgment } from "./m1-judgments.ts";

/**
 * What the agent asked the writer of a reply back about something they called
 * it for: the last thing it wrote in the thread, whoever spoke since. The
 * first reply of theirs that answers it is their call of the agent, as a
 * mention would be.
 */
export type OpenQuestion = {
  /** The agent's message, as its readers see it. */
  text: string;
  /**
   * This very reply was taken as the answer by a judgment that ended before
   * it was written so: judged again, no other answer is made to it.
   */
  taken?: true;
  /** Takes the reply as its writer's call of the agent; once, however often. */
  answered(): Promise<void>;
};

/** A turn a person asked for in a thread, by the posts it went between. */
export type AskedTurn = {
  /** The post that asked for it. */
  askedTs: string;
  /** The agent's reply it ended on, as posted; null for no reply. */
  answeredTs: string | null;
  /** The install whose app it was asked of. */
  installationId: string;
};

export interface OpenQuestions {
  /** Null when there is none, and when it cannot be told. */
  openTo(reply: ClaimedReplyJudgment): Promise<OpenQuestion | null>;
}

/**
 * The question open to a claimed reply's writer. Only for a reply no work
 * takes: one of work going on is its work's. Null when it cannot be told, so
 * the reply is judged as any other.
 */
export async function openQuestionTo(
  deps: {
    questions?: OpenQuestions | undefined;
    logger: { warn(message: string, fields: Record<string, unknown>): void };
  },
  reply: ClaimedReplyJudgment,
): Promise<OpenQuestion | null> {
  const { grade } = reply.subject;
  if (
    deps.questions === undefined ||
    reply.held !== true ||
    (grade !== "m1_engaged" && grade !== "m1")
  ) {
    return null;
  }
  try {
    return await deps.questions.openTo(reply);
  } catch (error) {
    deps.logger.warn("What the agent asked a reply's writer was not read", {
      judgment_id: reply.id,
      error: error instanceof Error ? error.name : "error",
    });
    return null;
  }
}

/** Code and links, whose question marks ask nothing. */
const NOT_WORDS = /```[\s\S]*?```|`[^`\n]*`|<?https?:\/\/\S+/g;
const ASKS = [
  /[?？](?=[\s*_~"'”’)\]）」』.,]|$)/,
  // To be told something, in words that ask with no question mark.
  /(?:알려|말씀해|정해|골라|선택해|적어|지정해|답해)\s?(?:주세요|주시면|주십시오)/,
  /\b(?:let me know|tell me|please (?:share|provide|give|specify|confirm|choose|pick|name)|i need (?:to know|you to)|i need \w+ things?)\b/i,
  /(?:教えて|お知らせ|お聞かせ|選んで|指定して|ご指定)/,
];

/**
 * Whether a message of the agent's asks its reader for anything at all. Wide:
 * whether a reply answers it is the judgment's to say.
 */
export const asksAnything = (text: string): boolean => {
  const words = text.replace(NOT_WORDS, " ");
  return ASKS.some((asks) => asks.test(words));
};

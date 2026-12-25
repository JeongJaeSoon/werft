// A small call asks a connection's model for a few words (a session title, a
// conversation judgment) through the egress proxy's provider route. Every
// connection an agent runs on serves the Messages API, Anthropic's own or
// LiteLLM's, so a call is written in that one shape, here and nowhere else.
export const SMALL_CALL_PATH = "/v1/messages";
const MESSAGES_VERSION = "2023-06-01";

export type SmallCallMessage = {
  role: "user" | "assistant";
  content: string;
};

export type SmallCallAnswerSchema = Readonly<Record<string, unknown>>;

/** Where a small call goes on the proxy's credential listener. */
export function smallCallUrl(egressUrl: string): string {
  return `${egressUrl.replace(/\/+$/, "")}/provider${SMALL_CALL_PATH}`;
}

/**
 * The headers of a small call: `token` is the call's own, which the proxy
 * swaps for the connection's credential.
 */
export function smallCallHeaders(token: string): Record<string, string> {
  return {
    "content-type": "application/json",
    "anthropic-version": MESSAGES_VERSION,
    "x-api-key": token,
  };
}

export function smallCallBody(input: {
  model: string;
  maxTokens: number;
  system: string;
  messages: readonly SmallCallMessage[];
  /** A JSON schema the provider holds the answer to; unset: none is asked. */
  answerSchema?: SmallCallAnswerSchema;
}): string {
  return JSON.stringify({
    model: input.model,
    max_tokens: input.maxTokens,
    system: input.system,
    messages: input.messages,
    ...(input.answerSchema === undefined
      ? {}
      : {
          output_config: {
            format: { type: "json_schema", schema: input.answerSchema },
          },
        }),
  });
}

/** The text blocks of an answer, joined; null for anything else. */
export function smallCallText(answer: unknown): string | null {
  if (typeof answer !== "object" || answer === null) return null;
  const { content } = answer as { content?: unknown };
  if (!Array.isArray(content)) return null;
  const texts = content.flatMap((block: unknown) => {
    if (typeof block !== "object" || block === null) return [];
    const { type, text } = block as { type?: unknown; text?: unknown };
    return type === "text" && typeof text === "string" ? [text] : [];
  });
  return texts.length === 0 ? null : texts.join("");
}

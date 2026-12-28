import type { AgentError } from "@werft-ai/contracts/agent-error";

/** The error a tool answered with, which it said was one. */
export function errorOf(answer: {
  text: string;
  isError: boolean;
}): AgentError {
  if (!answer.isError) throw new Error(`not an error: ${answer.text}`);
  return (JSON.parse(answer.text) as { error: AgentError }).error;
}

/** A call sent back for one field of its input. */
export function expectWrong(
  answer: { text: string; isError: boolean },
  field: string,
): void {
  const { code, next, message } = errorOf(answer);
  if (
    code !== "bad_request" ||
    next !== "fix_call" ||
    !message.includes(`\`${field}\`: `)
  ) {
    throw new Error(`not sent back for \`${field}\`: ${answer.text}`);
  }
}

import { expect } from "bun:test";
import type { AgentError } from "@werft-ai/contracts/agent-error";

/** The error a tool answered with, which it said was one. */
export function errorOf(answer: {
  text: string;
  isError: boolean;
}): AgentError {
  expect(answer.isError).toBe(true);
  return (JSON.parse(answer.text) as { error: AgentError }).error;
}

/** A call sent back for one field of its input. */
export const expectWrong = (
  answer: { text: string; isError: boolean },
  field: string,
) =>
  expect(errorOf(answer)).toMatchObject({
    code: "bad_request",
    next: "fix_call",
    message: expect.stringContaining(`\`${field}\`: `),
  });

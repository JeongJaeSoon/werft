import { agentError, agentErrorJson } from "@werft-ai/contracts/agent-error";

/**
 * How the last line of a routine run's result begins when something stayed
 * undone, in each language a result is written in.
 */
export const NOT_DONE_LINE_STARTS = {
  ko: "실행하지 않은 작업:",
  en: "Not done:",
  ja: "実行していない作業:",
} as const;

/**
 * What a routine's work is told of anything it would have to ask: with its
 * run's input, and again with each refusal, as the agent's own later turns
 * have no such input.
 */
export const UNATTENDED_WORK_RULE = `Do everything else to the end. If something stays undone because of it and no other way did it, end the result with one last line on its own that says what was not done and what a person can do about it, in the language of the result, starting with "${NOT_DONE_LINE_STARTS.en}" ("${NOT_DONE_LINE_STARTS.ko}" in Korean, "${NOT_DONE_LINE_STARTS.ja}" in Japanese). Write no such line when nothing stayed undone.`;

/** The worker hands the model this, as why its call or question was refused. */
export const UNATTENDED_REFUSAL = agentErrorJson(
  agentError("ROUTINE_ASKS_NO_ONE", { fill: { rule: UNATTENDED_WORK_RULE } }),
);

import { z } from "zod";
import { timestampSchema, turnIdSchema } from "../shared/index.ts";

/**
 * How what a turn's answer said it did can differ from the turn's own record:
 *
 * - `no_record`: the answer says something was run or done, and no tool call
 *   of the turn did it.
 * - `changed_after`: it was run, and what it ran on was changed afterwards.
 * - `last_run_failed`: its last run failed, or never ended.
 * - `request_missing`: something the person asked for is neither done nor
 *   mentioned.
 */
export const ANSWER_MISMATCH_KIND_VALUES = [
  "no_record",
  "changed_after",
  "last_run_failed",
  "request_missing",
] as const;
export type AnswerMismatchKind = (typeof ANSWER_MISMATCH_KIND_VALUES)[number];

export const answerMismatchSchema = z
  .object({
    kind: z.enum(ANSWER_MISMATCH_KIND_VALUES),
    /** Copied word for word from the answer, or for `request_missing` from the request. */
    quote: z.string().min(1),
    /**
     * The tool calls that show it, counted from 1 in the order the turn made
     * them. Subagents' calls are not counted. Empty when what shows it is
     * that there is no such call.
     */
    tool_calls: z.array(z.number().int().positive()),
  })
  .strict();
export type AnswerMismatch = z.infer<typeof answerMismatchSchema>;

/**
 * How one check ended. The first two are its result. The others say why
 * there is none: the turn left no answer to check, the agent had no budget
 * for it, or the check could not be made.
 */
export const ANSWER_CHECK_OUTCOME_VALUES = [
  "agrees",
  "differs",
  "no_answer",
  "no_budget",
  "failed",
] as const;
export type AnswerCheckOutcome = (typeof ANSWER_CHECK_OUTCOME_VALUES)[number];

export const answerCheckSchema = z
  .object({
    /** The turn's place in the session, as `/v1/sessions/{id}/turns` numbers it. */
    turn_id: turnIdSchema,
    outcome: z.enum(ANSWER_CHECK_OUTCOME_VALUES),
    /** What differs. Empty unless `outcome` is `differs`. */
    mismatches: z.array(answerMismatchSchema),
    checked_at: timestampSchema,
  })
  .strict();
export type AnswerCheck = z.infer<typeof answerCheckSchema>;

export const listAnswerChecksResponseSchema = z
  .object({
    /** The session's finished checks, in the order of their turns. */
    items: z.array(answerCheckSchema),
  })
  .strict();
export type ListAnswerChecksResponse = z.infer<
  typeof listAnswerChecksResponseSchema
>;

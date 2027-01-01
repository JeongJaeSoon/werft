import {
  currentProgressStep,
  PROGRESS_BLOCKED_ON_MAX,
  PROGRESS_STEP_STATE_VALUES,
  PROGRESS_STEP_TITLE_MAX,
  PROGRESS_STEPS_MAX,
  PROGRESS_TEXT_MAX,
  type ProgressNoteText,
  type ProgressStep,
  WERFT_PROGRESS_TOOL,
} from "@werft-ai/contracts";
import { agentError } from "@werft-ai/contracts/agent-error";
import { maskAnswer } from "@werft-ai/system";
import { z } from "zod";
import {
  errorResult,
  type WerftMcpCall,
  type WerftMcpPart,
  werftTool,
} from "../part.ts";

export type ProgressCall = Pick<WerftMcpCall, "sessionId" | "attemptId">;

/** Where a session's one progress note is kept. */
export interface ProgressNoteStore {
  /**
   * Replaces the note of the call's session with `note`. False when the
   * call's attempt has had no turn, or no longer is the session's: what it
   * says is not the session's.
   */
  write(call: ProgressCall, note: ProgressNoteText): Promise<boolean>;
}

const words = (max: number) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((text) => [...text].length <= max, {
      message: `At most ${max} characters`,
    });
const line = (max: number, what: string) =>
  words(max).optional().describe(what);

const input = z.strictObject({
  steps: z
    .array(
      z.object({
        title: words(PROGRESS_STEP_TITLE_MAX),
        state: z.enum(PROGRESS_STEP_STATE_VALUES),
      }),
    )
    .min(1)
    .refine((steps) => steps.length <= PROGRESS_STEPS_MAX, {
      message: `At most ${PROGRESS_STEPS_MAX} steps: join those that belong together`,
    })
    .describe(
      'The job in order, as those waiting would list it. Each title is short plain text for a person without the code open, such as "Find why payments run twice".',
    ),
  changed: line(
    PROGRESS_TEXT_MAX,
    "What is different because of this work so far, not which files or steps. Give it from your first edit on; leave it out while nothing is different.",
  ),
  learned: line(
    PROGRESS_TEXT_MAX,
    "What you found out that the people need to know, such as the cause of a problem. Only what you confirmed, never a guess. Leave it out once it no longer matters.",
  ),
  blocked_on: line(
    PROGRESS_BLOCKED_ON_MAX,
    'Only while something other than a person\'s answer keeps you from going on: the name of that thing in a few words, such as "staging connection". Leave it out once you can go on.',
  ),
  tell_now: z
    .boolean()
    .optional()
    .describe(
      "Only once your turn is over and background work still runs: what you write then is not posted. `true` posts the words you write after this call and calls the person who asked. Give it for a question, a failure, each time they asked to be told, or the result once only what never ends, such as a server, still runs. Never for news on the way.",
    ),
});

/** A title as the plain text of one line: no list shows code or bold as such. */
const plainTitle = (title: string) =>
  title
    .replace(/`|\*\*/g, "")
    .replace(/\s+/g, " ")
    .trim() || title;

/**
 * The arguments with the `now` or `plan` of an earlier release as their one
 * step: an engine started before an upgrade keeps the tool it was told of then.
 */
function withSteps(args: unknown): unknown {
  const { plan, now = plan, ...rest } = Object(args) as Record<string, unknown>;
  return now === undefined
    ? args
    : { steps: [{ title: now, state: "now" }], ...rest };
}

const DESCRIPTION = [
  "Writes this session's one progress note: the single post people in the thread read to see where the work stands, also shown on the web. Werft edits that post in place, so nobody is notified.",
  "Use it for work of more than one step: write the list once you understand the job, then call it in the same message as the first tool call of every step, to show that step as `now`, and once more before your answer when the last one ends. Begin the list again for another job. Never use it for a quick answer, or post steps as separate messages.",
  "Nothing else you write reaches the people before your turn ends, so waiting inside a turn tells them nothing. Only when they asked to be told at intervals, such as every minute: start the work and a `sleep` of that length as two background commands, then end your turn with a line that says so. Each time the `sleep` ends you are woken: start the next one, call this tool with `tell_now: true`, then write the news, until the work is done. Once it is, give the result at once in the same way; to a `sleep` that ends after that, write one short line and not the result again. Never say that you told them on the way unless you did it so.",
  "Each call replaces the whole note: give every part that still holds, in the language of the thread. Leave out the time, whether you are running, and whose answer you wait for: Werft shows those itself.",
  "It is not your answer. Say the result in your reply when the turn ends.",
].join(" ");

/**
 * What a call is answered with: when to call next, for the note to change as
 * the step under way ends. The last step has no next call to go beside.
 */
function whenNext(steps: readonly ProgressStep[]): string {
  const current = currentProgressStep(steps);
  if (current === undefined || steps.length === 1) return "";
  const last = steps.every((step) => step === current || step.state === "done");
  return ` It shows step ${steps.indexOf(current) + 1} of ${steps.length} as under way. Once that step is done, ${
    last
      ? "call this again, alone, before you write your answer."
      : "say so in your very next message, beside the first call of the next step."
  }`;
}

export function progressPart(store: ProgressNoteStore): WerftMcpPart {
  const tool = werftTool({
    name: WERFT_PROGRESS_TOOL,
    description: DESCRIPTION,
    input,
    async call({ steps: listed, ...said }, call) {
      const steps = listed.map(({ title, state }) => ({
        title: plainTitle(title),
        state,
      }));
      const written = await store.write(
        call,
        maskAnswer({
          steps,
          plan: null,
          now: (currentProgressStep(steps) ?? steps.at(-1))?.title ?? null,
          changed: said.changed ?? null,
          learned: said.learned ?? null,
          blockedOn: said.blocked_on ?? null,
        }),
      );
      return written
        ? {
            content: [
              { type: "text", text: `The note is updated.${whenNext(steps)}` },
            ],
          }
        : errorResult(agentError("NO_TURN_YET"));
    },
  });
  return {
    tools: [
      {
        ...tool,
        writes: true,
        call: (args, call) => tool.call(withSteps(args), call),
      },
    ],
  };
}

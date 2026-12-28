import {
  PROGRESS_BLOCKED_ON_MAX,
  PROGRESS_TEXT_MAX,
  type ProgressNoteText,
} from "@werft-ai/contracts";
import {
  type CheckedForWorkspace,
  checkedByWerft,
  maskAnswer,
} from "@werft-ai/system";
import { z } from "zod";
import { type WerftMcpCall, type WerftMcpPart, werftTool } from "../part.ts";

export const WERFT_PROGRESS_TOOL = "update_progress";

export type ProgressCall = Pick<WerftMcpCall, "sessionId" | "attemptId">;

/** Where a session's one progress note is kept. */
export interface ProgressNoteStore {
  /**
   * Replaces the note of the call's session with `note`. False when the
   * call's attempt runs no turn: what it says is no longer the session's.
   */
  write(call: ProgressCall, note: ProgressNoteText): Promise<boolean>;
}

const line = (max: number, what: string) =>
  z
    .string()
    .trim()
    .min(1)
    .refine((text) => [...text].length <= max, {
      message: `At most ${max} characters`,
    })
    .optional()
    .describe(what);

const input = z
  .strictObject({
    plan: line(
      PROGRESS_TEXT_MAX,
      "What you understood and will do, in one or two sentences. Give it alone, in the first call of a job; it is shown until you give `now`.",
    ),
    now: line(
      PROGRESS_TEXT_MAX,
      "What you are doing right now, or what is left, in one short sentence a person without the code open understands.",
    ),
    changed: line(
      PROGRESS_TEXT_MAX,
      "What is different because of this work so far, not which files or steps.",
    ),
    learned: line(
      PROGRESS_TEXT_MAX,
      "What you found out that the people need to know. Leave it out once it no longer matters.",
    ),
    blocked_on: line(
      PROGRESS_BLOCKED_ON_MAX,
      'Only while something other than a person\'s answer keeps you from going on: the name of that thing in a few words, such as "staging connection". Leave it out once you can go on.',
    ),
  })
  .refine((note) => note.plan !== undefined || note.now !== undefined, {
    path: ["now"],
    message: "Give `now`, or `plan` in the first call",
  });

const DESCRIPTION = [
  "Writes this session's one progress note: the single post people in the thread read to see where the work stands, also shown on the web. Werft edits that post in place, so nobody is notified.",
  "Use it for work that takes more than a moment: once when you have understood the job, then whenever what you are doing, changed or learned has moved on. When the thread brings another job, begin the note again from `plan`. Do not use it for a quick answer, and do not post steps as separate messages.",
  "Each call replaces the whole note: give every part that still holds. Write it in the language of the thread, as plain sentences. Leave out the time, whether you are running, and whose answer you wait for: Werft shows those itself.",
  "It is not your answer. Say the result in your reply when the turn ends.",
].join(" ");

export function progressPart(
  store: ProgressNoteStore,
  checked: CheckedForWorkspace = checkedByWerft,
): WerftMcpPart {
  return {
    tools: [
      {
        ...werftTool({
          name: WERFT_PROGRESS_TOOL,
          description: DESCRIPTION,
          input,
          async call(args, call) {
            const written = await store.write(
              call,
              await checked({ sessionId: call.sessionId }, () =>
                maskAnswer({
                  plan: args.plan ?? null,
                  now: args.now ?? null,
                  changed: args.changed ?? null,
                  learned: args.learned ?? null,
                  blockedOn: args.blocked_on ?? null,
                }),
              ),
            );
            return written
              ? { content: [{ type: "text", text: "The note is updated." }] }
              : {
                  isError: true,
                  content: [
                    {
                      type: "text",
                      text: "Refused: no turn of this session is running.",
                    },
                  ],
                };
          },
        }),
        writes: true,
      },
    ],
  };
}

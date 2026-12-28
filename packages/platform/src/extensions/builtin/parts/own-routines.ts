import { routineScheduleSchema } from "@werft-ai/contracts";
import { z } from "zod";
import type {
  OwnRoutineChange,
  OwnRoutines,
} from "../../ports/own-routines.ts";
import {
  type WerftMcpPart,
  type WerftMcpTool,
  type WerftMcpToolResult,
  werftTool,
} from "../part.ts";

const times = {
  schedule: routineScheduleSchema.describe(
    "When it runs, on the clock of `time_zone`. `days` count from 0, Sunday.",
  ),
  time_zone: z
    .string()
    .min(1)
    .describe(
      "The IANA time zone this person lives by, such as the one your turn was told the time in.",
    ),
};
const id = z.uuid().describe("The routine's id, from `list_routines`.");

const said = (text: string, isError = false): WerftMcpToolResult => ({
  ...(isError ? { isError: true } : {}),
  content: [{ type: "text", text }],
});

function told(change: OwnRoutineChange, done: string): WerftMcpToolResult {
  switch (change.outcome) {
    case "done":
      return {
        ...said(
          [
            done,
            ...(change.startAt
              ? [`Give them the link to it: ${change.startAt}`]
              : []),
            JSON.stringify(change.routine),
          ].join("\n\n"),
        ),
        structuredContent: { routine: change.routine },
      };
    case "not_asked":
      return said(
        "Nothing changed: routines are changed only while you answer a message this person wrote themselves. Say what you would change and let them ask for it.",
        true,
      );
    case "not_found":
      return said(
        "Nothing changed: this person has no such routine. Read `list_routines` first.",
        true,
      );
    case "refused":
      return said(`Nothing changed: ${change.message}.`, true);
  }
}

/** The assistant's tools for the routines of the person it works for. */
export function ownRoutinesPart(routines: OwnRoutines): WerftMcpPart {
  const availableTo = ({ sessionId }: { sessionId: string }) =>
    routines.availableTo(sessionId);
  const writing = (tool: WerftMcpTool): WerftMcpTool => ({
    ...tool,
    writes: true,
    availableTo,
  });
  return {
    tools: [
      {
        ...werftTool({
          name: "list_routines",
          description:
            "Lists the routines of the person you are talking with: what you do for them on a schedule, each with its instructions, when it runs, whether it is on, and its next time. Use it for questions such as “What do you send me every morning?”, and before you change one.",
          input: z.strictObject({}),
          async call(_args, call) {
            const own = await routines.list(call);
            return {
              ...said(
                own.length === 0
                  ? "This person has no routines."
                  : JSON.stringify(own),
              ),
              structuredContent: { routines: own },
            };
          },
        }),
        availableTo,
      },
      writing(
        werftTool({
          name: "draft_routine",
          description: [
            "Writes a routine for this person, such as “Every morning at nine, tell me what is due today”, or new words for one they have (`replaces`). It is a draft: it runs only after they read all of it and start it on the web, under Routines beside their talk with you. Until then a routine it replaces goes on as it was.",
            "Write the instructions so that they stand alone: each run starts anew in a thread of its own and knows nothing of this talk. A run asks nobody anything and sends nothing that needs this person's approval; it says in its result what it left unsent. Web addresses a run is to read must stand in the instructions in full.",
            "To change only when a routine runs, use `reschedule_routine`.",
          ].join("\n\n"),
          input: z.strictObject({
            name: z
              .string()
              .min(1)
              .describe(
                "A short name in this person's language, of at most 80 characters.",
              ),
            instructions: z.string().min(1).describe("What each run is to do."),
            ...times,
            replaces: id
              .optional()
              .describe("The routine that takes these words once started."),
          }),
          call: async ({ replaces, ...words }, call) =>
            told(
              await routines.draft(call, words, replaces ?? null),
              "Drafted, and not running yet. Tell this person that it starts once they read it and press Start under Routines, on the web.",
            ),
        }),
      ),
      writing(
        werftTool({
          name: "reschedule_routine",
          description:
            "Changes when a routine of this person runs, and nothing it says, for requests such as “Not on weekends”. It applies at once. One that is paused stays paused, and a draft stays a draft.",
          input: z.strictObject({ routine_id: id, ...times }),
          call: async ({ routine_id, ...to }, call) =>
            told(
              await routines.reschedule(call, routine_id, to),
              "Changed. Tell this person when it runs next.",
            ),
        }),
      ),
      writing(
        werftTool({
          name: "pause_routine",
          description:
            "Stops a routine of this person from running until they start it again on the web, under Routines. You cannot delete one: when they ask for that, pause it and say that they delete it there.",
          input: z.strictObject({ routine_id: id }),
          call: async ({ routine_id }, call) =>
            told(await routines.pause(call, routine_id), "Paused."),
        }),
      ),
    ],
  };
}

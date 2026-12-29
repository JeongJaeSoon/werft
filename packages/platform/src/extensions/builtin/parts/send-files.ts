import { SENT_FILES_MAX, TURN_FILE_MAX_BYTES } from "@werft-ai/contracts";
import { workspacePathProblem } from "@werft-ai/runtime-core";
import { z } from "zod";
import { type WerftMcpCall, type WerftMcpPart, werftTool } from "../part.ts";

export const WERFT_SEND_FILES_TOOL = "send_files";

export interface FileSender {
  /**
   * Whether the session's answers go to a Slack thread its app may post files
   * in, or are read in the console alone, from a worker that checks files
   * first.
   */
  availableTo(
    call: Pick<WerftMcpCall, "sessionId" | "attemptId">,
  ): Promise<boolean>;
  /**
   * Has the files go under the running turn's answer; asked again for one, it
   * changes nothing. `no_turn`: none is running. `room`: how many more the
   * answer takes, when these are past it and none of them was taken. `shared`:
   * taken, for a button that opens them in Werft, as another organization
   * shares the thread's channel or is invited to it, and files are off there;
   * `unconfirmed`: taken, and whether one shares it is not known yet.
   * `console`: taken, for a session in no thread.
   */
  pick(
    call: Pick<WerftMcpCall, "sessionId" | "attemptId">,
    paths: readonly string[],
  ): Promise<
    | "picked"
    | "no_turn"
    | "shared"
    | "unconfirmed"
    | "console"
    | { room: number }
  >;
}

const TELL_LEFT_OUT =
  "If a file the person should get is still left out, say in your answer how many do not go with it and that they can get them in the session. When all of them go, such as in one archive, there is nothing to say.";

const DESCRIPTION = [
  "Hands the person files from this session's `out/` folder, right under the answer you are writing: in one post in the Slack thread, or in the Werft console when the session has no thread.",
  `Save each file in \`out/\` first, then name it here by its path, such as "out/report.xlsx". Up to ${SENT_FILES_MAX} files an answer, ${TURN_FILE_MAX_BYTES / (1024 * 1024)} MB each: put more than that in one archive. ${TELL_LEFT_OUT}`,
  "Pick only what the person asked for or needs, never your working files. A file you do not name here stays in the session, and nobody is shown it with the answer. To send a file you made again, name it again: it goes under the new answer, and the earlier one stays as it is.",
].join(" ");

const TAKEN = {
  picked:
    "Noted. Once this turn ends, Werft checks the files and puts them under your answer. They are not in Slack yet, and one may be held back: Werft tells the thread if so. In your answer, say what the files are, not that they were uploaded.",
  shared:
    "Noted, but files are not posted in this channel, because it is shared with another organization or one is invited to it. Once this turn ends, Werft puts a button under your answer that opens them in the session. In your answer, say what the files are, and that they are not posted here because the channel is shared with another organization.",
  unconfirmed:
    "Noted, but Slack did not say whether another organization shares this channel. Once this turn ends, Werft asks again and puts the files under your answer, or a button that opens them in the session. In your answer, say what the files are, not that they were uploaded.",
  console:
    "Noted. Once this turn ends, the files show right under your answer, where the person downloads them. In your answer, say what the files are, not that they were uploaded.",
};
const NO_TURN =
  "Refused: no answer that takes files is being written now. Do not say files were sent.";
const tooMany = (room: number) =>
  [
    `Refused: an answer goes with up to ${SENT_FILES_MAX} files, and none of this call's were added.`,
    room === 0
      ? "It has that many already and takes no more."
      : `It takes ${room} more: put these in one archive in \`out/\` and name that, or pick fewer.`,
    TELL_LEFT_OUT,
  ].join(" ");

export function sendFilesPart(sender: FileSender): WerftMcpPart {
  return {
    tools: [
      {
        ...werftTool({
          name: WERFT_SEND_FILES_TOOL,
          description: DESCRIPTION,
          input: z.strictObject({
            paths: z
              .array(
                z
                  .string()
                  .max(1_024)
                  .refine(
                    (path) =>
                      path.startsWith("out/") &&
                      workspacePathProblem(path) === undefined,
                    'must be a file in out/, such as "out/report.xlsx"',
                  ),
              )
              // No max here: `tooMany` says more than a schema error would.
              .min(1),
          }),
          async call({ paths }, call) {
            const answer = await sender.pick(call, [...new Set(paths)]);
            if (typeof answer === "string" && answer !== "no_turn") {
              return { content: [{ type: "text", text: TAKEN[answer] }] };
            }
            const text = answer === "no_turn" ? NO_TURN : tooMany(answer.room);
            return { isError: true, content: [{ type: "text", text }] };
          },
        }),
        writes: true,
        availableTo: (call) => sender.availableTo(call),
      },
    ],
  };
}

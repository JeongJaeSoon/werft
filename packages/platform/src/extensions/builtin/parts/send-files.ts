import { SENT_FILES_MAX, TURN_FILE_MAX_BYTES } from "@werft-ai/contracts";
import { workspacePathProblem } from "@werft-ai/runtime-core";
import { z } from "zod";
import { type WerftMcpCall, type WerftMcpPart, werftTool } from "../part.ts";

export const WERFT_SEND_FILES_TOOL = "send_files";

export interface FileSender {
  /**
   * Whether the session's answers go to a Slack thread its app may post files
   * in, from a worker that checks them first.
   */
  availableTo(
    call: Pick<WerftMcpCall, "sessionId" | "attemptId">,
  ): Promise<boolean>;
  /**
   * Has the files go under the running turn's answer; asked again for one, it
   * changes nothing. `no_turn`: none is running. `too_many`: past what one
   * turn may send, and none of these was taken.
   */
  pick(
    call: Pick<WerftMcpCall, "sessionId" | "attemptId">,
    paths: readonly string[],
  ): Promise<"picked" | "no_turn" | "too_many">;
}

const DESCRIPTION = [
  "Has files from this session's `out/` folder put in the Slack thread, in one post right under the answer you are writing.",
  `Save each file in \`out/\` first, then name it here by its path, such as "out/report.xlsx". Up to ${SENT_FILES_MAX} files an answer, ${TURN_FILE_MAX_BYTES / (1024 * 1024)} MB each.`,
  "Pick only what the person asked for or needs, never your working files. A file you do not name here stays in the session. To send a file you made again, name it again: it goes under the new answer, and the earlier one stays as it is.",
].join(" ");

const PICKED =
  "Noted. Once this turn ends, Werft checks the files and puts them under your answer. They are not in Slack yet, and one may be held back: Werft tells the thread if so. In your answer, say what the files are, not that they were uploaded.";
const REFUSED = {
  no_turn:
    "Refused: no answer that takes files is being written for the Slack thread now. Do not say files were sent.",
  too_many: `Refused: an answer goes with up to ${SENT_FILES_MAX} files. Pick fewer, or put them in one archive.`,
};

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
              .min(1)
              .max(SENT_FILES_MAX),
          }),
          async call({ paths }, call) {
            const answer = await sender.pick(call, [...new Set(paths)]);
            return answer === "picked"
              ? { content: [{ type: "text", text: PICKED }] }
              : {
                  isError: true,
                  content: [{ type: "text", text: REFUSED[answer] }],
                };
          },
        }),
        writes: true,
        availableTo: (call) => sender.availableTo(call),
      },
    ],
  };
}

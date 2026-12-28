import {
  CLOSE_OTHER_PULL_REQUEST_TOOL,
  isRecord,
  MERGE_PULL_REQUEST_TOOL,
  THREAD_POST_REQUEST_TOOL,
  writesToAgent,
} from "@werft-ai/contracts";

/**
 * Whether the person has to read the input whole to decide: what another agent
 * is sent, a post to the thread, or which pull request is merged, or closed
 * though somebody else opened it. It lies open from the start.
 */
export const readWhole = (tool: string): boolean =>
  tool === THREAD_POST_REQUEST_TOOL ||
  tool === CLOSE_OTHER_PULL_REQUEST_TOOL ||
  tool === MERGE_PULL_REQUEST_TOOL ||
  writesToAgent(tool);

/** Whether the request's input lies open from the start (`readWhole`). */
export const opensWhole = (request: {
  readonly tool: string;
  readonly read_whole?: true | undefined;
}): boolean => request.read_whole === true || readWhole(request.tool);

/**
 * A tool's input as the reader sees it: indented JSON, else its string. One
 * read whole is shown as it is written, its line breaks kept.
 */
export function inputText(input: unknown, tool = ""): string {
  if (readWhole(tool) && isRecord(input)) {
    return Object.entries(input)
      .map(([name, value]) => {
        const text = typeof value === "string" ? value : inputText(value);
        return `${name}:${text.includes("\n") ? "\n" : " "}${text}`;
      })
      .join("\n");
  }
  try {
    return JSON.stringify(input, null, 2) ?? String(input);
  } catch {
    return String(input);
  }
}

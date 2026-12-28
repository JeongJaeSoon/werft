/**
 * How a person's answer to an MCP server's confirmation is tied to the one
 * call it was given for. The server's own state travels through the worker,
 * so the egress proxy reads the answer out of the call and control-host
 * compares it with what the person was shown.
 *
 * Imports nothing of this package: the egress proxy's image copies the file.
 */
import { createHash } from "node:crypto";

export const sha256Hex = (value: string) =>
  createHash("sha256").update(value).digest("hex");

/**
 * The digest of a tool call. Every string is digested first, so a file's
 * content can stand in as its own digest (`contents`, by JSON pointer) where
 * the call is only described.
 */
export function mcpCallSha256(
  tool: string,
  args: unknown,
  contents: ReadonlyMap<string, string> = new Map(),
): string {
  const read = (value: unknown, at: string): unknown => {
    if (typeof value === "string") return contents.get(at) ?? sha256Hex(value);
    if (Array.isArray(value)) {
      return value.map((item, index) => read(item, `${at}/${index}`));
    }
    if (value !== null && typeof value === "object") {
      // Pairs, not an object: a key that reads as a number would sort itself.
      return {
        o: Object.entries(value)
          .filter(([, item]) => item !== undefined)
          .sort(([a], [b]) => (a < b ? -1 : 1))
          .map(([key, item]) => [
            key,
            read(item, `${at}/${key.replace(/~/g, "~0").replace(/\//g, "~1")}`),
          ]),
      };
    }
    return value;
  };
  return sha256Hex(JSON.stringify([tool, read(args ?? {}, "")]));
}

/** An answer a call carries to the question the server asked about it. */
export type McpConfirmReply = {
  /** The key the server asked under. */
  key: string;
  field: string;
  choice: string;
  state_sha256: string | null;
  call_sha256: string;
};

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

/**
 * Whether every name in the record is one of `names`, letter for letter. The
 * server gets what was judged and nothing beside it: how it reads a name that
 * is not known here cannot be told.
 */
export const namesOnly = (
  record: Record<string, unknown>,
  names: readonly string[],
) => Object.keys(record).every((name) => names.includes(name));

const CALL_NAMES = [
  "name",
  "arguments",
  "_meta",
  "task",
  "inputResponses",
  "requestState",
];
const ANSWER_NAMES = ["action", "content", "_meta"];

/**
 * The answer in a tool call's params: null when it carries none, and
 * `unreadable` for anything but one accepted answer of one text value beside
 * answers that decline. A refusal needs no one's leave, so it reads as none.
 */
export function mcpConfirmReplyOf(
  tool: string,
  params: Record<string, unknown>,
): McpConfirmReply | null | "unreadable" {
  if (!namesOnly(params, CALL_NAMES)) return "unreadable";
  const { inputResponses, requestState } = params;
  if (requestState !== undefined && typeof requestState !== "string") {
    return "unreadable";
  }
  if (inputResponses === undefined) return null;
  if (!isRecord(inputResponses)) return "unreadable";
  let reply: McpConfirmReply | null = null;
  for (const [key, response] of Object.entries(inputResponses)) {
    if (!isRecord(response) || !namesOnly(response, ANSWER_NAMES)) {
      return "unreadable";
    }
    const { action, content } = response;
    if (action === "decline" || action === "cancel") {
      if (content !== undefined) return "unreadable";
      continue;
    }
    if (action !== "accept" || !isRecord(content) || reply !== null) {
      return "unreadable";
    }
    const [answered, ...more] = Object.entries(content);
    if (answered === undefined || more.length > 0) return "unreadable";
    const [field, choice] = answered;
    if (typeof choice !== "string") return "unreadable";
    reply = {
      key,
      field,
      choice,
      state_sha256: requestState === undefined ? null : sha256Hex(requestState),
      call_sha256: mcpCallSha256(tool, params.arguments),
    };
  }
  return reply;
}

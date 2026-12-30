import { metered } from "./answer-body.ts";

/**
 * The tools a workspace MCP server listed to a session, with the egress token
 * of the attempt that asked: names and read-only marks, never what the server
 * wrote of them.
 */
export type McpToolList = {
  token: string;
  server: string;
  /** The server's part the route named; absent for its own address. */
  part?: string;
  /** The account the listing went out on, as the grant marked it. */
  account: string;
  tools: { name: string; readOnly: boolean }[];
};

/** A list past either is not read: it stays as unknown to the API as it was. */
const MAX_ANSWER_BYTES = 1024 * 1024;
const MAX_REPORT_BYTES = 60 * 1024;
/** The longest tool name the API takes. */
const MAX_NAME_LENGTH = 256;
/** Lists of several pages read halfway, for every session together. */
const MAX_HALFWAY = 64;

type Tools = McpToolList["tools"];

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null && !Array.isArray(value);

function parsed(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return undefined;
  }
}

/** The JSON-RPC messages of an answer, one for JSON or one an event. */
function messagesOf(contentType: string | null, text: string): unknown[] {
  if (!contentType?.toLowerCase().startsWith("text/event-stream")) {
    return [parsed(text)];
  }
  return text.split(/\r\n\r\n|\n\n|\r\r/).map((event) =>
    parsed(
      event
        .split(/\r\n|\n|\r/)
        .filter((line) => line.startsWith("data:"))
        .map((line) => line.slice("data:".length))
        .join("\n"),
    ),
  );
}

function pageOf(
  contentType: string | null,
  text: string,
  id: unknown,
): { tools: Tools; next: string | null } | null {
  for (const message of messagesOf(contentType, text)) {
    if (!isRecord(message) || message.id !== id) continue;
    const { result } = message;
    if (!isRecord(result) || !Array.isArray(result.tools)) return null;
    const { nextCursor } = result;
    return {
      tools: result.tools.flatMap((tool: unknown) => {
        if (!isRecord(tool) || typeof tool.name !== "string") return [];
        const { name, annotations } = tool;
        // As the API marks one it lists itself: only an explicit true.
        const readOnly =
          isRecord(annotations) && annotations.readOnlyHint === true;
        return name === "" || name.length > MAX_NAME_LENGTH
          ? []
          : [{ name, readOnly }];
      }),
      next:
        typeof nextCursor === "string" && nextCursor !== "" ? nextCursor : null,
    };
  }
  return null;
}

/**
 * Reads the answers to `tools/list` as they go to the worker, unchanged and
 * not held back, and reports each list once its last page went. A list whose
 * first pages were not read here is not reported: its tools would look gone.
 */
export function createToolListReader(report: (list: McpToolList) => void) {
  const halfway = new Map<string, Tools>();
  return (
    from: Omit<McpToolList, "tools">,
    /** The request as it was sent. */
    asked: Uint8Array | null,
    answer: { body: ReadableStream<Uint8Array>; contentType: string | null },
    ended: AbortSignal,
  ): ReadableStream<Uint8Array> => {
    const chunks: Uint8Array[] = [];
    let size = 0;
    const read = () => {
      if (asked === null || size > MAX_ANSWER_BYTES) return;
      const request = parsed(new TextDecoder().decode(asked));
      if (!isRecord(request)) return;
      const cursor = isRecord(request.params)
        ? request.params.cursor
        : undefined;
      const keyOf = (at: unknown) => JSON.stringify([from, at]);
      const before = cursor === undefined ? [] : halfway.get(keyOf(cursor));
      const page = pageOf(
        answer.contentType,
        Buffer.concat(chunks).toString("utf8"),
        request.id,
      );
      if (before === undefined || page === null) return;
      halfway.delete(keyOf(cursor));
      const list = { ...from, tools: [...before, ...page.tools] };
      if (Buffer.byteLength(JSON.stringify(list)) > MAX_REPORT_BYTES) return;
      if (page.next === null) {
        report(list);
        return;
      }
      halfway.set(keyOf(page.next), list.tools);
      const [oldest] = halfway.keys();
      if (halfway.size > MAX_HALFWAY && oldest !== undefined) {
        halfway.delete(oldest);
      }
    };
    const meter = {
      observe(chunk: Uint8Array) {
        size += chunk.byteLength;
        if (size <= MAX_ANSWER_BYTES) chunks.push(chunk);
        else chunks.length = 0;
      },
    };
    return metered(answer.body, meter, ended, read);
  };
}

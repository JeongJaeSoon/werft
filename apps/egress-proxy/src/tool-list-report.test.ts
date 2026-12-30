import { describe, expect, test } from "bun:test";
import { createToolListReader, type McpToolList } from "./tool-list-report.ts";

const FROM = { token: crypto.randomUUID(), server: "linear", account: "a1" };
const JSON_TYPE = "application/json; charset=utf-8";
const SSE_TYPE = "text/event-stream";
const tool = (name: string, annotations?: unknown) => ({
  name,
  description: "MARK-description",
  inputSchema: { type: "object", title: "MARK-schema" },
  ...(annotations === undefined ? {} : { annotations }),
});
const page = (id: unknown, tools: unknown, nextCursor?: string) => ({
  jsonrpc: "2.0",
  id,
  result: { tools, ...(nextCursor === undefined ? {} : { nextCursor }) },
});

function reader() {
  const reports: McpToolList[] = [];
  const read = createToolListReader((list) => reports.push(list));
  /** Sends an answer through in pieces; gives back what the worker received. */
  const answer = (
    text: string,
    {
      cursor,
      id = 1,
      type = JSON_TYPE,
      from = FROM,
      asked,
    }: {
      cursor?: string;
      id?: unknown;
      type?: string;
      from?: Omit<McpToolList, "tools">;
      asked?: Uint8Array | null;
    } = {},
  ) => {
    const bytes = new TextEncoder().encode(text);
    const cut = Math.ceil(bytes.length / 3) || 1;
    const body = new ReadableStream<Uint8Array>({
      start(controller) {
        for (let at = 0; at < bytes.length; at += cut) {
          controller.enqueue(bytes.slice(at, at + cut));
        }
        controller.close();
      },
    });
    const params = cursor === undefined ? {} : { params: { cursor } };
    const request = { jsonrpc: "2.0", id, method: "tools/list", ...params };
    return new Response(
      read(
        from,
        asked === undefined
          ? new TextEncoder().encode(JSON.stringify(request))
          : asked,
        { body, contentType: type },
        new AbortController().signal,
      ),
    ).text();
  };
  return { reports, answer };
}

describe("the list a server gives a session", () => {
  test("goes on unchanged and is reported by name and read-only mark alone", async () => {
    const { reports, answer } = reader();
    const text = JSON.stringify(
      page(1, [
        tool("search", { readOnlyHint: true }),
        tool("edit", { readOnlyHint: "true" }),
        tool("이름 — 끝"),
        { name: 3 },
        null,
      ]),
    );
    expect(await answer(text)).toBe(text);
    expect(reports).toEqual([
      {
        ...FROM,
        tools: [
          { name: "search", readOnly: true },
          { name: "edit", readOnly: false },
          { name: "이름 — 끝", readOnly: false },
        ],
      },
    ]);
    expect(JSON.stringify(reports)).not.toContain("MARK-");
  });

  test("is found among the events of a stream, by the request's id", async () => {
    const { reports, answer } = reader();
    const event = (message: unknown) =>
      `event: message\r\ndata: ${JSON.stringify(message)}\r\n\r\n`;
    await answer(
      event({ jsonrpc: "2.0", method: "notifications/message" }) +
        event(page(9, [tool("another")])) +
        event(page("r1", [tool("search")])),
      { id: "r1", type: SSE_TYPE },
    );
    expect(reports.map((list) => list.tools)).toEqual([
      [{ name: "search", readOnly: false }],
    ]);
  });

  test("of several pages is reported once, after the last", async () => {
    const { reports, answer } = reader();
    await answer(JSON.stringify(page(1, [tool("a")], "p2")));
    await answer(JSON.stringify(page(2, [tool("b")], "p3")), {
      id: 2,
      cursor: "p2",
    });
    expect(reports).toEqual([]);
    await answer(JSON.stringify(page(3, [tool("c")])), {
      id: 3,
      cursor: "p3",
    });
    expect(reports.map((list) => list.tools.map(({ name }) => name))).toEqual([
      ["a", "b", "c"],
    ]);
  });

  test("is not reported when it was not read whole, so no tool of it looks gone", async () => {
    const { reports, answer } = reader();
    // The pages before were another session's, or never read here.
    await answer(JSON.stringify(page(1, [tool("a")], "p2")));
    const last = JSON.stringify(page(2, [tool("b")]));
    await answer(last, {
      id: 2,
      cursor: "p2",
      from: { ...FROM, token: crypto.randomUUID() },
    });
    await answer(last, { id: 2, cursor: "unseen" });
    const unread: [string, Parameters<typeof answer>[1]][] = [
      [JSON.stringify(page(1, [tool("a")])).slice(0, -4), {}],
      [JSON.stringify({ jsonrpc: "2.0", id: 1, error: { code: -32000 } }), {}],
      [JSON.stringify(page(1, "none")), {}],
      ["", {}],
      [last, { id: 2, asked: null }],
      // Longer than an answer that is read, and than a report that is sent.
      [
        JSON.stringify(page(1, [{ ...tool("a"), pad: "x".repeat(1 << 20) }])),
        {},
      ],
      [
        JSON.stringify(
          page(
            1,
            Array.from({ length: 3000 }, (_, n) => tool(`tool_${n}`)),
          ),
        ),
        {},
      ],
    ];
    for (const [text, asked] of unread) {
      expect(await answer(text, asked)).toBe(text);
    }
    expect(reports).toEqual([]);
  });
});

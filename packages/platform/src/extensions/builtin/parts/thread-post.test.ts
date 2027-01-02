import { describe, expect, test } from "bun:test";
import { presentPendingRequest } from "@werft-ai/contracts";
import type {
  ThreadPostOutcome,
  ThreadPostTarget,
} from "../../ports/thread-post-store.ts";
import { WERFT_MCP_INSTRUCTIONS } from "../instructions.ts";
import { createWerftMcpServer, werftMcpToolNames } from "../server.ts";
import { guidePart } from "./guide.ts";
import {
  THREAD_POST_REQUEST_TOOL,
  THREAD_POST_TEXT_MAX,
  THREAD_POST_TOOL,
  threadPostPart,
} from "./thread-post.ts";

const GRANT = { sessionId: "session-1", attemptId: "att_1" };
const TARGET: ThreadPostTarget = {
  workspaceId: "ws-1",
  agentId: "agent-1",
  channelId: "C0ROOM",
  onWeb: false,
  place: "internal",
};

/** The part over a store that answers as told, with what each side was asked. */
function posting(
  options: {
    target?: ThreadPostTarget | null;
    outcome?: ThreadPostOutcome;
    sharing?: () => Promise<"internal" | "external" | null>;
  } = {},
) {
  const posted: unknown[] = [];
  const asked: unknown[] = [];
  const part = threadPostPart({
    posts: {
      target: async () =>
        options.target === undefined ? TARGET : options.target,
      post: async (input) => {
        posted.push(input);
        return options.outcome ?? "posted";
      },
    },
    channels: {
      sharing: {
        sharingOf: async (...of) => {
          asked.push(of);
          return (options.sharing ?? (async () => "internal"))();
        },
      },
    },
  });
  const handle = createWerftMcpServer({ parts: [part], version: "v1" });
  const call = async (args: unknown) =>
    (
      (await handle(
        GRANT,
        {
          jsonrpc: "2.0",
          id: 1,
          method: "tools/call",
          params: { name: THREAD_POST_TOOL, arguments: args },
        },
        "req-1",
      )) as {
        result: {
          isError?: boolean;
          content: { type: string; text: string }[];
        };
      }
    ).result;
  return { part, handle, call, posted, asked };
}

test("a post waiting for an answer reads as one, with how it begins", () => {
  expect(
    presentPendingRequest(THREAD_POST_REQUEST_TOOL, {
      text: "3 pm\n4 pm\n5 pm\n6 pm",
    }),
  ).toEqual({
    verb: { key: "action.tool.postToThread" },
    target: null,
    excerpt: "3 pm\n4 pm\n5 pm\n…",
  });
});

describe("what an engine is told as it connects", () => {
  const told = async (target: ThreadPostTarget | null) => {
    const { handle } = posting({ target });
    const answer = (await handle(
      GRANT,
      { jsonrpc: "2.0", id: 1, method: "initialize" },
      "req-1",
    )) as { result: { instructions: string } };
    return answer.result.instructions;
  };

  test("a session attached to a thread is told how its result gets there, any other nothing more", async () => {
    expect(await told(null)).toBe(WERFT_MCP_INSTRUCTIONS);
    const attached = await told(TARGET);
    expect(attached).toStartWith(WERFT_MCP_INSTRUCTIONS);
    expect(attached).toContain("nothing you answer here is seen there");
    // The engine cuts a server's instructions here.
    expect(attached.length).toBeLessThanOrEqual(4_096);
  });

  test("one that does work of a session on the web is told that session reads it, and its thread where it has one", async () => {
    const alone = await told({ ...TARGET, onWeb: true, channelId: null });
    expect(alone).toContain("came from a session others read too");
    expect(alone.slice(WERFT_MCP_INSTRUCTIONS.length)).not.toContain("Slack");
    const both = await told({ ...TARGET, onWeb: true });
    expect(both).toContain("which answers in a Slack thread as well");
    expect(both.length).toBeLessThanOrEqual(4_096);
  });
});

// [Security] The engine asks the requester about every call: the tool's entry
// says so as it is listed.
describe("the post tool as an engine lists it", () => {
  test("is marked for a person's approval of every call; the tools that read only are not", async () => {
    const handle = createWerftMcpServer({
      parts: [guidePart({ version: "v1" }, async () => false), posting().part],
      version: "v1",
    });
    const listed = (await handle(
      GRANT,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    )) as { result: { tools: { name: string; _meta?: unknown }[] } };
    expect(listed.result.tools.map((tool) => [tool.name, tool._meta])).toEqual([
      ["read_skill", { "anthropic/alwaysLoad": true }],
      ["post_to_thread", { "anthropic/requiresUserInteraction": true }],
    ]);
  });
});

describe("the post tool of the werft server", () => {
  test("is judged: no claim trusts it, and it is not listed as read-only", async () => {
    const parts = [
      guidePart({ version: "v1" }, async () => false),
      posting().part,
    ];
    expect(werftMcpToolNames(parts)).toEqual(["read_skill"]);
    const handle = createWerftMcpServer({ parts, version: "v1" });
    const listed = (await handle(
      GRANT,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    )) as { result: { tools: { name: string; annotations?: unknown }[] } };
    expect(
      listed.result.tools.map((tool) => [tool.name, tool.annotations]),
    ).toEqual([
      ["read_skill", { readOnlyHint: true }],
      ["post_to_thread", { readOnlyHint: false }],
    ]);
  });

  test("posts the text as given, for the grant's session and attempt, and says so", async () => {
    const { call, posted, asked } = posting();
    expect(await call({ text: "  The **summary**.\n" })).toEqual({
      content: [
        {
          type: "text",
          text: "Accepted: the text is on its way there. The requester is told if it does not get there.",
        },
      ],
    });
    expect(posted).toEqual([
      {
        sessionId: "session-1",
        attemptId: "att_1",
        requestId: "req-1",
        text: "  The **summary**.\n",
      },
    ]);
    // A channel Slack lately said is not shared is not asked about again.
    expect(asked).toEqual([]);
  });

  test.each([
    ["unsure", "post_before_unsure"],
    ["masked", "text_hidden"],
    ["unseen", "text_unseen"],
    ["unapproved", "post_not_approved"],
    ["external", "post_place_shared"],
    // The same text again, of a post that never got there.
    ["undelivered", "post_before_undelivered"],
    // Nobody was asked about it, once the session posts after review.
    ["unreviewed", "post_in_review"],
    ["fenced", "turn_over"],
  ] as const)(
    "a post the store answers with %s is told as no post, with why",
    async (outcome, code) => {
      const result = await posting({ outcome }).call({ text: "The summary." });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(`"code":"${code}"`);
      expect(result.content[0]?.text).not.toContain("Accepted");
    },
  );

  test("takes no thread, channel or session: such an argument is refused, and nothing is posted", async () => {
    for (const extra of [
      { thread_ts: "1700000000.000100" },
      { channel: "C0OTHER" },
      { session_id: "session-2" },
    ]) {
      const { call, posted } = posting();
      const result = await call({ text: "hello", ...extra });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain('"code":"bad_request"');
      expect(posted).toEqual([]);
    }
  });

  test("refuses an empty text, one of only space, one that is no text, and one past a Slack message", async () => {
    expect(THREAD_POST_TEXT_MAX).toBe(40_000);
    for (const text of ["", " \n\t", 7, "x".repeat(40_001)]) {
      const { call, posted } = posting();
      expect((await call({ text })).isError).toBe(true);
      expect(posted).toEqual([]);
    }
    const { call, posted } = posting();
    expect((await call({ text: "x".repeat(40_000) })).isError).toBeUndefined();
    expect(posted).toHaveLength(1);
  });

  test("a session attached to no thread posts nothing", async () => {
    const { call, handle, posted, asked } = posting({ target: null });
    // It finds no such tool, in the list or by name.
    const listed = (await handle(
      GRANT,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    )) as { result: { tools: unknown[] } };
    expect(listed.result.tools).toEqual([]);
    expect(await call({ text: "hello" })).toBeUndefined();
    expect([...posted, ...asked]).toEqual([]);
  });

  for (const place of ["unconfirmed", "stale"] as const) {
    test(`a channel whose place is ${place} is asked about once, then the post is judged again by the store`, async () => {
      const { call, posted, asked } = posting({
        target: { ...TARGET, place },
      });
      await call({ text: "hello" });
      expect(asked).toEqual([["ws-1", "agent-1", "C0ROOM"]]);
      expect(posted).toHaveLength(1);
    });
  }

  test("an ask Slack does not answer still leaves the post to the store, which refuses it", async () => {
    const { call, posted } = posting({
      target: { ...TARGET, place: "unconfirmed" },
      outcome: "unconfirmed",
      sharing: async () => {
        throw new Error("slack is down");
      },
    });
    expect(await call({ text: "hello" })).toMatchObject({
      isError: true,
      content: [
        { text: expect.stringContaining('"code":"audience_unconfirmed"') },
      ],
    });
    expect(posted).toHaveLength(1);
  });

  test("a channel known to be shared is not asked about", async () => {
    const { call, asked } = posting({
      target: { ...TARGET, place: "external" },
      outcome: "external",
    });
    expect((await call({ text: "hello" })).isError).toBe(true);
    expect(asked).toEqual([]);
  });

  test("the same text again is told as posted before, with no error", async () => {
    const { call } = posting({ outcome: "duplicate" });
    expect(await call({ text: "hello" })).toEqual({
      content: [
        {
          type: "text",
          text: "This text was accepted there before. It is not posted again.",
        },
      ],
    });
  });
});

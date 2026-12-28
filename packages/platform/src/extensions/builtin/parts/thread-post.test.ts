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
  place: "internal",
};

/** The part over a store that answers as told, with what each side was asked. */
function posting(
  options: {
    target?: ThreadPostTarget | null;
    outcome?: ThreadPostOutcome;
    sharing?: () => Promise<"internal" | "external" | null>;
    /** How the session posts as the tool is listed; `allow` unless given. */
    listed?: () => Promise<"allow" | "review">;
  } = {},
) {
  const posted: unknown[] = [];
  const asked: unknown[] = [];
  const guestsAsked: unknown[] = [];
  const listedFor: unknown[] = [];
  const faults: unknown[] = [];
  const part = threadPostPart({
    posts: {
      target: async () =>
        options.target === undefined ? TARGET : options.target,
      listed: async ({ sessionId, attemptId }) => {
        listedFor.push({ sessionId, attemptId });
        return (options.listed ?? (async () => "allow" as const))();
      },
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
      guests: {
        guestsIn: async (...of) => {
          guestsAsked.push(of);
          return "absent";
        },
      },
    },
  });
  const handle = createWerftMcpServer({
    parts: [part],
    version: "v1",
    onInternalError: (error, context) =>
      faults.push([(error as Error).message, context.method, context.name]),
  });
  /** The post tool's `tools/list` entry, but for its description and schema. */
  const entry = async () => {
    const listed = (await handle(
      GRANT,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    )) as { result: { tools: Record<string, unknown>[] } };
    const {
      description: _,
      inputSchema: __,
      annotations: ___,
      ...rest
    } = listed.result.tools.find(
      (tool) => tool.name === THREAD_POST_TOOL,
    ) as Record<string, unknown>;
    return rest;
  };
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
  return {
    part,
    handle,
    call,
    entry,
    posted,
    asked,
    guestsAsked,
    listedFor,
    faults,
  };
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
});

// [Security] While a session posts after its requester's review, the engine
// asks them about every call: the tool's entry says so as it is listed.
describe("the post tool as an engine lists it", () => {
  test("carries no mark while the session posts as allowed, asked for the grant's session and attempt", async () => {
    const { entry, listedFor } = posting();
    expect(await entry()).toEqual({ name: "post_to_thread" });
    expect(listedFor).toEqual([{ sessionId: "session-1", attemptId: "att_1" }]);
  });

  test("is marked for a person's approval of every call while the session posts after review", async () => {
    const { entry } = posting({ listed: async () => "review" });
    expect(await entry()).toEqual({
      name: "post_to_thread",
      _meta: { "anthropic/requiresUserInteraction": true },
    });
  });

  test("is marked when the way the session posts cannot be read, and the fault is logged", async () => {
    const { entry, faults } = posting({
      listed: async () => {
        throw new Error("the database is down");
      },
    });
    expect(await entry()).toEqual({
      name: "post_to_thread",
      _meta: { "anthropic/requiresUserInteraction": true },
    });
    expect(faults).toEqual([
      ["the database is down", "tools/list", "post_to_thread"],
    ]);
  });

  test("leaves the tools that read only unmarked", async () => {
    const handle = createWerftMcpServer({
      parts: [
        guidePart({ version: "v1" }),
        posting({ listed: async () => "review" }).part,
      ],
      version: "v1",
    });
    const listed = (await handle(
      GRANT,
      { jsonrpc: "2.0", id: 1, method: "tools/list" },
      "req-1",
    )) as { result: { tools: { name: string; _meta?: unknown }[] } };
    expect(listed.result.tools.map((tool) => [tool.name, tool._meta])).toEqual([
      ["read_skill", undefined],
      ["post_to_thread", { "anthropic/requiresUserInteraction": true }],
    ]);
  });
});

describe("the post tool of the werft server", () => {
  test("is judged: no claim trusts it, and it is not listed as read-only", async () => {
    const parts = [guidePart({ version: "v1" }), posting().part];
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
          text: "Accepted: the text is on its way to the thread. The requester is told if it does not get there.",
        },
      ],
    });
    expect(posted).toEqual([
      {
        sessionId: "session-1",
        attemptId: "att_1",
        requestId: "req-1",
        text: "  The **summary**.\n",
        hidden: false,
      },
    ]);
    // A channel Slack lately said is not shared is not asked about again.
    expect(asked).toEqual([]);
  });

  test.each([
    ["unsure", "whether it is there is not known"],
    ["masked", "Write it again without that part"],
    ["unseen", "Write it again without them"],
    ["unapproved", "there is no approval of this text"],
  ] as const)(
    "a post the store answers with %s is told as no post, with why",
    async (outcome, why) => {
      const result = await posting({ outcome }).call({ text: "The summary." });
      expect(result.isError).toBe(true);
      expect(result.content[0]?.text).toContain(why);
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
      expect(result.content[0]?.text).toStartWith("Invalid arguments:");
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

  test("asks Slack who is in the channel before the way it posts is worked out, as it is listed and at every call", async () => {
    const { call, entry, guestsAsked } = posting();
    await entry();
    await call({ text: "one" });
    await call({ text: "two" });
    expect(guestsAsked).toEqual(Array(3).fill(["ws-1", "agent-1", "C0ROOM"]));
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
    expect(await call({ text: "hello" })).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Not posted: Slack could not confirm that the thread's channel is not shared with another organization. Do not try again in this turn.",
        },
      ],
    });
    expect(posted).toHaveLength(1);
  });

  test("a channel known to be shared is not asked about; the store's refusal is told", async () => {
    const { call, asked } = posting({
      target: { ...TARGET, place: "external" },
      outcome: "external",
    });
    expect(await call({ text: "hello" })).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Not posted: the thread's channel is shared with another organization, so results from the requester's own accounts are not posted there. Do not try again.",
        },
      ],
    });
    expect(asked).toEqual([]);
  });

  test("the same text again is told as posted before, with no error", async () => {
    const { call } = posting({ outcome: "duplicate" });
    expect(await call({ text: "hello" })).toEqual({
      content: [
        {
          type: "text",
          text: "This text was accepted for the thread before. It is not posted again.",
        },
      ],
    });
  });

  test("the same text again, of a post that never got there, is told as not posted, with an error", async () => {
    const { call } = posting({ outcome: "undelivered" });
    expect(await call({ text: "hello" })).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Not posted: this text was accepted before and did not get to the thread. It is not sent again unless the requester is shown this text and approves it. Tell the requester it was not posted.",
        },
      ],
    });
  });

  test("a call nobody was asked about, once the session posts after review, is told so in a fixed sentence that asks for no second call", async () => {
    const { call } = posting({ outcome: "unreviewed" });
    expect(await call({ text: "The salary table." })).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Not posted: this session's posts now wait for the requester's review, and this result was not posted. The requester has been told.",
        },
      ],
    });
  });

  test("a call of an attempt that lost the session is told so", async () => {
    const { call } = posting({ outcome: "fenced" });
    expect(await call({ text: "hello" })).toEqual({
      isError: true,
      content: [
        {
          type: "text",
          text: "Not posted: this run no longer holds the session.",
        },
      ],
    });
  });
});

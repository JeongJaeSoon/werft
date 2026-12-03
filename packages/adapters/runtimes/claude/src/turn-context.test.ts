import { describe, expect, test } from "bun:test";

import {
  compactionOf,
  ENGINE_STAND_IN_MODEL,
  TurnContext,
} from "./turn-context.ts";

function call(
  usage: Record<string, unknown>,
  options: { model?: string; parent?: string } = {},
) {
  return {
    type: "assistant",
    message: {
      model: options.model ?? "claude-a",
      content: [{ type: "text", text: "." }],
      usage,
    },
    parent_tool_use_id: options.parent ?? null,
  };
}

const result = (modelUsage?: unknown) => ({
  type: "result",
  subtype: "success",
  ...(modelUsage === undefined ? {} : { modelUsage }),
});

describe("TurnContext", () => {
  test("reports the last own call's prompt and answer, the cache included", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 5, output_tokens: 5 }));
    context.observe(
      call({
        input_tokens: 10,
        cache_creation_input_tokens: 20,
        cache_read_input_tokens: 300,
        output_tokens: 4,
      }),
    );

    expect(
      context.settle(result({ "claude-a": { contextWindow: 200_000 } })),
    ).toEqual({
      tokens: 334,
      window: 200_000,
      model: "claude-a",
      compacted_from_tokens: null,
      compaction: null,
    });
  });

  test("carries where the engine said it summarizes on its own", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 1 }));

    const compaction = { threshold_tokens: 167_000, max_tokens: 200_000 };
    expect(context.settle(result(), compaction)?.compaction).toEqual(
      compaction,
    );
  });

  test("a subagent's calls are in a context of their own and are left out", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 100 }));
    context.observe(call({ input_tokens: 90_000 }, { parent: "toolu_1" }));

    expect(context.settle(result())?.tokens).toBe(100);
  });

  test("the engine's stand-in reply after a failed call leaves the last real call's size", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 990_000, output_tokens: 10 }));
    context.observe(
      call(
        { input_tokens: 0, output_tokens: 0 },
        { model: ENGINE_STAND_IN_MODEL },
      ),
    );

    expect(context.settle(result())).toMatchObject({
      tokens: 990_010,
      model: "claude-a",
    });
  });

  test("a real call that reports no tokens is the context's size all the same", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 990_000, output_tokens: 10 }));
    context.observe(call({ input_tokens: 0, output_tokens: 0 }));

    expect(context.settle(result())).toMatchObject({
      tokens: 0,
      model: "claude-a",
    });
  });

  test("the stand-in's model is the one the pinned SDK stamps on its stand-in replies", async () => {
    const sdk = import.meta.resolve("@anthropic-ai/claude-agent-sdk");
    const bridge = await Bun.file(new URL("bridge.mjs", sdk)).text();
    const names = [
      ...bridge.matchAll(
        new RegExp(
          `([\\w$]+)=${JSON.stringify(ENGINE_STAND_IN_MODEL)}[,;]`,
          "g",
        ),
      ),
    ].map((match) => match[1]);

    expect(names.some((name) => bridge.includes(`model:${name},`))).toBe(true);
  });

  test("a turn that made no call of its own reports nothing", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 90_000 }, { parent: "toolu_1" }));
    context.observe(call({ output_tokens: 3 }));

    expect(context.settle(result())).toBeUndefined();
  });

  test("each result starts the next turn's count", () => {
    const context = new TurnContext();
    context.observe(call({ input_tokens: 100 }));
    context.observe({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "auto", pre_tokens: 150_000 },
    });
    context.settle(result());

    expect(context.settle(result())).toBeUndefined();
    context.observe(call({ input_tokens: 7 }));
    expect(context.settle(result())?.compacted_from_tokens).toBeNull();
  });

  test("a summary of the conversation during the turn reports what it held before", () => {
    const context = new TurnContext();
    context.observe({
      type: "system",
      subtype: "compact_boundary",
      compact_metadata: { trigger: "auto", pre_tokens: 150_000 },
    });
    context.observe(call({ input_tokens: 12_000 }));

    expect(context.settle(result())).toMatchObject({
      tokens: 12_000,
      compacted_from_tokens: 150_000,
    });
  });

  test("the window is the reporting model's, or the only one reported, never a guess", () => {
    const named = new TurnContext();
    named.observe(call({ input_tokens: 1 }, { model: "claude-a" }));
    expect(
      named.settle(
        result({
          "claude-b": { contextWindow: 100 },
          "claude-a": { contextWindow: 1_000_000 },
        }),
      )?.window,
    ).toBe(1_000_000);

    const only = new TurnContext();
    only.observe(call({ input_tokens: 1 }, { model: "alias" }));
    expect(
      only.settle(result({ "claude-a": { contextWindow: 200_000 } }))?.window,
    ).toBe(200_000);

    const several = new TurnContext();
    several.observe(call({ input_tokens: 1 }, { model: "alias" }));
    expect(
      several.settle(
        result({
          "claude-a": { contextWindow: 200_000 },
          "claude-b": { contextWindow: 100_000 },
        }),
      )?.window,
    ).toBeNull();

    const unsaid = new TurnContext();
    unsaid.observe(call({ input_tokens: 1 }));
    expect(unsaid.settle(result({ "claude-a": {} }))?.window).toBeNull();
  });
});

describe("compactionOf", () => {
  test("the threshold the engine names, and the window it fills", () => {
    expect(
      compactionOf({
        isAutoCompactEnabled: true,
        autoCompactThreshold: 167_000,
        maxTokens: 200_000,
      }),
    ).toEqual({ threshold_tokens: 167_000, max_tokens: 200_000 });
    expect(
      compactionOf({ isAutoCompactEnabled: true, maxTokens: 400_000 }),
    ).toEqual({ threshold_tokens: null, max_tokens: 400_000 });
  });

  test("none when the engine does not summarize on its own or gave no usable answer", () => {
    expect(
      compactionOf({
        isAutoCompactEnabled: false,
        autoCompactThreshold: 167_000,
        maxTokens: 200_000,
      }),
    ).toBeNull();
    expect(compactionOf(undefined)).toBeNull();
    expect(
      compactionOf({ isAutoCompactEnabled: true, maxTokens: 0 }),
    ).toBeNull();
  });
});

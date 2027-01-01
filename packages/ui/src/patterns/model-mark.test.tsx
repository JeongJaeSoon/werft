import { describe, expect, test } from "bun:test";
import { renderToStaticMarkup } from "react-dom/server";

import { MODEL_MAKER_MARKS, ModelMark, modelMakerOf } from "./model-mark.tsx";

const markOf = (model: string, marks?: typeof MODEL_MAKER_MARKS) =>
  /data-maker="([^"]*)"/.exec(
    renderToStaticMarkup(<ModelMark model={model} marks={marks} />),
  )?.[1] ?? "box";

describe("a model's mark", () => {
  test.each([
    ["claude-opus-5-6", "anthropic"],
    ["sonnet", "anthropic"],
    ["us.anthropic.claude-haiku-5-5", "anthropic"],
    ["bedrock/eu.anthropic.claude-opus-5-5-v1:0", "anthropic"],
    ["gpt-6.2-sol", "openai"],
    ["gpt-oss-120b", "openai"],
    ["gpt-image-1", "openai"],
    ["gpt-realtime", "openai"],
    ["gpt-realtime-mini", "openai"],
    ["gpt-audio", "openai"],
    ["gpt-audio-mini", "openai"],
    ["o3-mini", "openai"],
    ["openai.gpt-oss-120b-1:0", "openai"],
    ["gemini-3-flash", "google"],
    // Whoever serves it, the maker is the model's.
    ["hanbit/claude-sonnet-5-6", "anthropic"],
    ["openai/gemini-3-flash", "google"],
    // A gateway's prefix is no maker.
    ["openai/internal-small", "box"],
    ["anthropic/house-model", "box"],
    // Tuned from one, or only named like one.
    ["ft:gpt-6-sol:hanbit::a1", "box"],
    ["my-claude-opus", "box"],
    ["sonnet-hanbit", "box"],
    ["gpt-hanbit", "box"],
    ["gpt-audiobook", "box"],
    ["o365-helper", "box"],
    ["hanbit-internal-small", "box"],
    ["constructor", "box"],
    ["", "box"],
    // Made by someone whose mark is not here.
    ["apac.amazon.nova-pro", "box"],
    ["meta.llama4-maverick", "box"],
  ])("%s wears %s", (model, mark) => {
    expect(markOf(model)).toBe(mark);
  });

  test("without its line a maker's models wear the box, and the others keep theirs", () => {
    const { openai: _, ...rest } = MODEL_MAKER_MARKS;
    expect(markOf("gpt-6-sol")).toBe("openai");
    expect(markOf("gpt-6-sol", rest)).toBe("box");
    expect(markOf("claude-opus-5-6", rest)).toBe("anthropic");
    expect(modelMakerOf("gpt-6-sol")).toBe("openai");
  });
});

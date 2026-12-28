import { describe, expect, test } from "bun:test";
import { type RecordedRequest, startFakeAnthropicServer } from "./anthropic.ts";
import {
  CALL_SPEC_MARKER,
  type GateRequest,
  planOf,
  replyFor,
  SPEC_MARKER,
  specIdsIn,
  thinkingSignature,
} from "./scripted-messages.ts";

const spec = {
  id: "s1",
  steps: [
    { tool: "Bash", input: { command: "touch a" } },
    { tool: "Bash", input: { command: "touch b" } },
  ],
  final: "done",
};

function request(messages: unknown[], tools = [{ name: "Bash" }]) {
  return {
    body: { messages, tools },
    headers: {},
    path: "/v1/messages",
    signal: new AbortController().signal,
  } satisfies RecordedRequest;
}

const toolResult = (id: string) => ({
  role: "user",
  content: [{ type: "tool_result", tool_use_id: id, content: "ok" }],
});

describe("scripted Messages API", () => {
  test("counts tool results after the spec to pick the next step", () => {
    const prompt = {
      role: "user",
      content: [
        { type: "text", text: `do it ${SPEC_MARKER}${JSON.stringify(spec)}` },
        { type: "text", text: "<system-reminder>{}</system-reminder>" },
      ],
    };
    expect(planOf([prompt])?.step).toBe(0);
    expect(
      planOf([prompt, { role: "assistant", content: [] }, toolResult("t0")])
        ?.step,
    ).toBe(1);
  });

  test("a message holding two prompts plays the later one", () => {
    const cutOff = { ...spec, id: "old", final: "slow", finalDelayMs: 300_000 };
    const merged = {
      role: "user",
      content: [
        { type: "text", text: `${SPEC_MARKER}${JSON.stringify(cutOff)}` },
        { type: "text", text: "[Request interrupted by user]" },
        { type: "text", text: `${SPEC_MARKER}${JSON.stringify(spec)}` },
      ],
    };
    expect(planOf([merged])).toEqual({ spec, step: 0 });
    expect(
      planOf([merged, { role: "assistant", content: [] }, toolResult("t0")])
        ?.step,
    ).toBe(1);
  });

  test("a conversation turn plays the message it answers, not one told before it", () => {
    const before = `${SPEC_MARKER}${JSON.stringify({ ...spec, id: "old" })}`;
    const text = `Earlier\n<<<DATA\n| person: ${before}\nDATA>>>\n\n[now] ${SPEC_MARKER}${JSON.stringify(spec)}`;
    expect(planOf([{ role: "user", content: text }])).toEqual({
      spec,
      step: 0,
    });
  });

  test("the engine's trailing text does not break the spec's JSON", () => {
    const text = `${SPEC_MARKER}${JSON.stringify(spec)}\n\n{"not":"spec"}`;
    expect(planOf([{ role: "user", content: text }])?.spec).toEqual(spec);
  });

  test("a spec with no complete object fails with the text that arrived", () => {
    // What a session gets when macOS bash 3.2 runs
    // ap_post … "$(body "GATE-SPEC {\"id\":…,\"steps\":…}")": brace expansion
    // turns that argument into one per member, and ap_post sends only the first.
    const text = `${SPEC_MARKER}"id":"a1-t1"`;
    expect(() => planOf([{ role: "user", content: text }])).toThrow(
      'unterminated GATE-SPEC, got: "id":"a1-t1"',
    );
  });

  test("walks the script to its final text", async () => {
    const recorded: GateRequest[] = [];
    const prompt = {
      role: "user",
      content: SPEC_MARKER + JSON.stringify(spec),
    };
    const first = await replyFor(request([prompt]), recorded);
    expect(first.content[0]).toMatchObject({
      type: "tool_use",
      id: "toolu_gate_s1_0",
      input: { command: "touch a" },
    });
    const last = await replyFor(
      request([prompt, {}, toolResult("a"), {}, toolResult("b")]),
      recorded,
    );
    expect(last).toEqual({
      content: [{ type: "text", text: "done" }],
      stopReason: "end_turn",
    });
    expect(recorded.map((entry) => entry.step)).toEqual([0, 2]);
  });

  test("a step reads a field of its input from the prompt, and leaves it out when the prompt does not say it", async () => {
    const step = {
      tool: "Bash",
      input: { command: "ls" },
      read: { id: "- (\\S+): your own past tasks" },
    };
    const text = SPEC_MARKER + JSON.stringify({ ...spec, steps: [step] });
    const inputs = [];
    for (const places of [
      "- p-1: your own past tasks\n",
      "- p-1: the code\n",
    ]) {
      const { content } = await replyFor(
        request([{ role: "user", content: places + text }]),
        [],
      );
      inputs.push(content[0]);
    }
    expect(inputs).toMatchObject([
      { input: { command: "ls", id: "p-1" } },
      { input: { command: "ls", id: undefined } },
    ]);
  });

  test("a step reads a field from the newest tool result that says it, the prompt first", async () => {
    const step = {
      tool: "Bash",
      input: {},
      read: { id: '"push_id":"([^"]+)"' },
    };
    const text = SPEC_MARKER + JSON.stringify({ ...spec, steps: [step] });
    const pushed = (id: string) => ({
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: `t-${id}`,
          content: [{ type: "text", text: `{"push_id":"${id}"}` }],
        },
      ],
    });
    const idRead = async (prompt: string) => {
      const { content } = await replyFor(
        request([
          pushed("old"),
          pushed("new"),
          toolResult("nothing"),
          { role: "user", content: prompt + text },
        ]),
        [],
      );
      return content[0];
    };
    expect(await idRead("")).toMatchObject({ input: { id: "new" } });
    expect(await idRead('{"push_id":"asked"}\n')).toMatchObject({
      input: { id: "asked" },
    });
  });

  test("a spec that thinks opens every reply, steps and final, with a signed thinking block", async () => {
    const prompt = {
      role: "user",
      content: SPEC_MARKER + JSON.stringify({ ...spec, thinking: true }),
    };
    const thinking = (step: number) => ({
      type: "thinking" as const,
      thinking: `Step ${step} of s1.`,
      signature: thinkingSignature("s1", step),
    });
    const first = await replyFor(request([prompt]), []);
    expect(first.content).toEqual([
      thinking(0),
      expect.objectContaining({ type: "tool_use", id: "toolu_gate_s1_0" }),
    ]);
    const last = await replyFor(
      request([prompt, {}, toolResult("a"), {}, toolResult("b")]),
      [],
    );
    expect(last.content).toEqual([
      thinking(2),
      { type: "text" as const, text: "done" },
    ]);
    expect(new Set([0, 1, 2].map((n) => thinkingSignature("s1", n))).size).toBe(
      3,
    );

    // As a client streams it: the thinking and its signature as deltas.
    const server = startFakeAnthropicServer(() => last);
    try {
      const response = await fetch(`${server.url}/v1/messages`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ stream: true, messages: [] }),
      });
      const events = (await response.text())
        .split("\n")
        .filter((line) => line.startsWith("data: "))
        .map((line) => JSON.parse(line.slice("data: ".length)));
      expect(events.filter((event) => event.index === 0)).toEqual([
        {
          type: "content_block_start",
          index: 0,
          content_block: { type: "thinking", thinking: "", signature: "" },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: { type: "thinking_delta", thinking: "Step 2 of s1." },
        },
        {
          type: "content_block_delta",
          index: 0,
          delta: {
            type: "signature_delta",
            signature: thinkingSignature("s1", 2),
          },
        },
        { type: "content_block_stop", index: 0 },
      ]);
    } finally {
      server.stop();
    }
  });

  test("records the tools in front of the model: offered undeferred, or referenced by a search result", async () => {
    const recorded: GateRequest[] = [];
    const prompt = {
      role: "user",
      content: SPEC_MARKER + JSON.stringify(spec),
    };
    const tools = [
      { name: "Bash" },
      { name: "ToolSearch" },
      { name: "mcp__github__update_pull_request", defer_loading: true },
      { name: "mcp__github__open_pull_request", defer_loading: true },
    ];
    await replyFor(request([prompt], tools), recorded);
    const searched = {
      role: "user",
      content: [
        {
          type: "tool_result",
          tool_use_id: "a",
          content: [
            {
              type: "tool_reference",
              tool_name: "mcp__github__update_pull_request",
            },
            { type: "text", text: "mcp__github__open_pull_request" },
          ],
        },
        // A reference outside a tool result loads nothing.
        { type: "tool_reference", tool_name: "mcp__github__open_pull_request" },
      ],
    };
    await replyFor(request([prompt, {}, searched], tools), recorded);
    expect(recorded.map((entry) => entry.tools)).toEqual([
      ["Bash", "ToolSearch"],
      ["Bash", "ToolSearch"],
    ]);
    expect(recorded.map((entry) => entry.found)).toEqual([
      [],
      ["mcp__github__update_pull_request"],
    ]);
  });

  test("a probe says whether the request carried a text, which the prompt itself does not hold", async () => {
    const probed = 'Ask this server first.\nIt\'s "Werft".';
    const probe = Buffer.from(probed, "utf8").toString("base64");
    const prompt = {
      role: "user",
      content: `${SPEC_MARKER}${JSON.stringify({ ...spec, steps: [], probe })}`,
    };
    const carried = { ...request([prompt]) };
    const finalOf = async (body: Record<string, unknown>) =>
      (
        await replyFor(
          { ...carried, body: { ...carried.body, ...body } },
          [],
          "fallback",
        )
      ).content;
    expect(await finalOf({})).toEqual([
      { type: "text", text: "done [probe:missing]" },
    ]);
    // In the system prompt, or in a block the engine added to the messages.
    expect(
      await finalOf({ system: [{ type: "text", text: `a ${probed} b` }] }),
    ).toEqual([{ type: "text", text: "done [probe:found]" }]);
    expect(
      await finalOf({
        messages: [
          { role: "user", content: [{ type: "text", text: probed }] },
          prompt,
        ],
      }),
    ).toEqual([{ type: "text", text: "done [probe:found]" }]);
  });

  test("a spec's usage rides each of its replies, steps and final", async () => {
    const quiet = { ...spec, usage: {} };
    const prompt = {
      role: "user",
      content: [
        { type: "text", text: `${SPEC_MARKER}${JSON.stringify(quiet)}` },
      ],
    };
    const recorded: GateRequest[] = [];
    const first = await replyFor(request([prompt]), recorded);
    expect(first.stopReason).toBe("tool_use");
    expect(first.usage).toEqual({});
    const last = await replyFor(
      request([
        prompt,
        { role: "assistant", content: [] },
        toolResult("t0"),
        { role: "assistant", content: [] },
        toolResult("t1"),
      ]),
      recorded,
    );
    expect(last.stopReason).toBe("end_turn");
    expect(last.usage).toEqual({});
    // Without one, the fake's default counts stand.
    expect(
      (
        await replyFor(
          request([
            {
              role: "user",
              content: [
                { type: "text", text: `${SPEC_MARKER}${JSON.stringify(spec)}` },
              ],
            },
          ]),
          recorded,
        )
      ).usage,
    ).toBeUndefined();
  });

  test("a step's verdict is what auto mode's check says of that call alone", async () => {
    const judged = {
      ...spec,
      steps: [
        { ...spec.steps[0], verdict: "unavailable" },
        { tool: "Bash", input: { command: "touch b" } },
      ],
    };
    const prompt = {
      role: "user",
      content: [
        { type: "text", text: `${SPEC_MARKER}${JSON.stringify(judged)}` },
      ],
    };
    const recorded: GateRequest[] = [];
    const first = await replyFor(request([prompt]), recorded);
    expect(first.verdicts).toEqual({ toolu_gate_s1_0: "unavailable" });
    const second = await replyFor(
      request([prompt, { role: "assistant", content: [] }, toolResult("t0")]),
      recorded,
    );
    expect(second.verdicts).toBeUndefined();
  });

  test("answers the fallback without a spec, or without tools", async () => {
    const recorded: GateRequest[] = [];
    const plain = await replyFor(
      request([{ role: "user", content: "hi" }]),
      recorded,
      "hello",
    );
    expect(plain.content).toEqual([{ type: "text", text: "hello" }]);
    const side = await replyFor(
      request(
        [{ role: "user", content: SPEC_MARKER + JSON.stringify(spec) }],
        [],
      ),
      recorded,
    );
    expect(side.content).toEqual([{ type: "text", text: "ok" }]);
    expect(recorded.map((entry) => entry.specId)).toEqual([null, null]);
  });

  test("a request without tools answers its last user message's call spec; one with tools ignores it", async () => {
    const recorded: GateRequest[] = [];
    const call = (id: string, reply: string) =>
      `judge this ${CALL_SPEC_MARKER}${JSON.stringify({ id, reply })} please`;
    const answered = await replyFor(
      request(
        [
          { role: "user", content: call("old", "stale") },
          { role: "assistant", content: "stale" },
          {
            role: "user",
            content: [
              { type: "text", text: call("c1", "<decision>quiet</decision>") },
            ],
          },
        ],
        [],
      ),
      recorded,
    );
    expect(answered.content).toEqual([
      { type: "text", text: "<decision>quiet</decision>" },
    ]);
    const withTools = await replyFor(
      request([{ role: "user", content: call("c2", "scripted") }]),
      recorded,
      "fallback",
    );
    expect(withTools.content).toEqual([{ type: "text", text: "fallback" }]);
    expect(recorded.map((entry) => entry.specId)).toEqual(["c1", null]);
  });

  test("lists every prompt's spec the conversation replays, oldest first", () => {
    const prompt = (id: string) =>
      SPEC_MARKER + JSON.stringify({ ...spec, id });
    const nested =
      SPEC_MARKER +
      JSON.stringify({
        ...spec,
        id: "outer",
        steps: [{ tool: "Agent", input: { prompt: prompt("inner") } }],
      });
    expect(
      specIdsIn([
        { role: "user", content: prompt("q1") },
        { role: "assistant", content: [{ type: "text", text: prompt("no") }] },
        toolResult("t0"),
        { role: "user", content: [{ type: "text", text: nested }] },
        { role: "user", content: prompt("q2") },
      ]),
    ).toEqual(["q1", "outer", "q2"]);
    expect(
      specIdsIn([
        { role: "user", content: `about ${SPEC_MARKER}{unterminated` },
        { role: "user", content: prompt("q3") },
      ]),
    ).toEqual(["q3"]);
    expect(specIdsIn([{ role: "user", content: "hi" }])).toEqual([]);
  });
});

describe("a conversation call's script", () => {
  test("asks for its steps' tool calls one per call, then gives its reply", async () => {
    const recorded: GateRequest[] = [];
    const prompt = `go ${CALL_SPEC_MARKER}${JSON.stringify({
      id: "loop",
      reply: "done",
      steps: [
        { tool: "Bash", input: { command: "a" } },
        { tool: "Bash", input: { command: "b" } },
      ],
    })}`;
    const first = await replyFor(
      request([{ role: "user", content: prompt }], []),
      recorded,
    );
    expect(first).toMatchObject({ stopReason: "tool_use" });
    const second = await replyFor(
      request([{ role: "user", content: prompt }, toolResult("t0")], []),
      recorded,
    );
    expect(second.content).toMatchObject([
      { type: "tool_use", name: "Bash", input: { command: "b" } },
    ]);
    const last = await replyFor(
      request(
        [{ role: "user", content: prompt }, toolResult("t0"), toolResult("t1")],
        [],
      ),
      recorded,
    );
    expect(last.content).toEqual([{ type: "text", text: "done" }]);
    expect(recorded.map((entry) => [entry.specId, entry.step])).toEqual([
      ["loop", 0],
      ["loop", 1],
      ["loop", 2],
    ]);
    // A later prompt of its own without a spec is answered by the fallback.
    const plain = await replyFor(
      request(
        [
          { role: "user", content: prompt },
          { role: "user", content: [{ type: "text", text: "plain" }] },
        ],
        [],
      ),
      recorded,
      "fallback",
    );
    expect(plain.content).toEqual([{ type: "text", text: "fallback" }]);
  });
});

describe("a spec sent again on a later turn", () => {
  type Reply = Awaited<ReturnType<typeof replyFor>>;
  const callIds = (reply: Reply) =>
    reply.content.flatMap((block) =>
      block.type === "tool_use" ? [(block as { id: string }).id] : [],
    );

  // The engine drops a call whose id its history already holds, so a later
  // turn reusing an earlier turn's ids never gets past its first step.
  async function playTurn(
    history: unknown[],
    prompt: unknown,
    tools: { name: string }[],
  ): Promise<string[]> {
    history.push(prompt);
    const ids: string[] = [];
    for (;;) {
      const reply = await replyFor(request([...history], tools), []);
      const called = callIds(reply);
      history.push({ role: "assistant", content: reply.content });
      if (called.length === 0) return ids;
      ids.push(...called);
      for (const id of called) history.push(toolResult(id));
    }
  }

  test("a gate spec's second turn calls under ids its first turn did not use", async () => {
    const prompt = {
      role: "user",
      content: SPEC_MARKER + JSON.stringify(spec),
    };
    const history: unknown[] = [];
    const first = await playTurn(history, prompt, [{ name: "Bash" }]);
    const second = await playTurn(history, prompt, [{ name: "Bash" }]);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect(second.filter((id) => first.includes(id))).toEqual([]);
  });

  test("a history cut short ahead of the new prompt still keeps the earlier turn's ids out", async () => {
    // As after compaction: the earlier turn's prompt is gone, its calls stay.
    const prompt = {
      role: "user",
      content: SPEC_MARKER + JSON.stringify(spec),
    };
    const earlier = ["toolu_gate_s1_0", "toolu_gate_s1_1"];
    const history: unknown[] = earlier.flatMap((id) => [
      {
        role: "assistant",
        content: [{ type: "tool_use", id, name: "Bash", input: {} }],
      },
      toolResult(id),
    ]);
    const asked = request([...history, prompt]);
    const once = callIds(await replyFor(asked, []));
    expect(callIds(await replyFor(asked, []))).toEqual(once);
    const ids = await playTurn(history, prompt, [{ name: "Bash" }]);
    expect(ids).toHaveLength(2);
    expect(ids.filter((id) => earlier.includes(id))).toEqual([]);
  });

  test("a call spec's second turn calls under ids its first turn did not use", async () => {
    const prompt = {
      role: "user",
      content: `go ${CALL_SPEC_MARKER}${JSON.stringify({
        id: "again",
        reply: "done",
        steps: [
          { tool: "Bash", input: { command: "a" } },
          { tool: "Bash", input: { command: "b" } },
        ],
      })}`,
    };
    const history: unknown[] = [];
    const first = await playTurn(history, prompt, []);
    const second = await playTurn(history, prompt, []);
    expect(first).toHaveLength(2);
    expect(second).toHaveLength(2);
    expect(second.filter((id) => first.includes(id))).toEqual([]);
  });
});

describe("a held step", () => {
  async function call(url: string, holdMs: number, signal?: AbortSignal) {
    const held = { ...spec, steps: [{ ...spec.steps[0], holdMs }] };
    const response = await fetch(`${url}/v1/messages`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        stream: true,
        tools: [{ name: "Bash" }],
        messages: [
          { role: "user", content: SPEC_MARKER + JSON.stringify(held) },
        ],
      }),
      ...(signal === undefined ? {} : { signal }),
    });
    const reader = response.body?.getReader();
    if (reader === undefined) throw new Error("no body");
    return reader;
  }

  test("streams its head at once; a client that leaves before the rest is recorded as cut", async () => {
    const recorded: GateRequest[] = [];
    const server = startFakeAnthropicServer((req) => replyFor(req, recorded));
    try {
      const leave = new AbortController();
      const reader = await call(server.url, 60_000, leave.signal);
      const head = new TextDecoder().decode((await reader.read()).value);
      expect(head).toContain('"message_start"');
      expect(head).toContain('"toolu_gate_s1_0"');
      expect(head).not.toContain('"message_stop"');
      expect(recorded[0]?.cutAt).toBeUndefined();
      leave.abort();
      for (let tries = 0; tries < 40 && !recorded[0]?.cutAt; tries++) {
        await Bun.sleep(25);
      }
      expect(recorded[0]?.cutAt).toBeString();
    } finally {
      server.stop();
    }
  });

  test("ends after the hold for a client that stays, and is not cut", async () => {
    const recorded: GateRequest[] = [];
    const server = startFakeAnthropicServer((req) => replyFor(req, recorded));
    try {
      const reader = await call(server.url, 50);
      let text = "";
      for (
        let part = await reader.read();
        !part.done;
        part = await reader.read()
      ) {
        text += new TextDecoder().decode(part.value);
      }
      expect(text).toContain('"message_stop"');
      expect(recorded[0]?.cutAt).toBeUndefined();
    } finally {
      server.stop();
    }
  });

  test("outlives the server's idle timeout", async () => {
    const recorded: GateRequest[] = [];
    const server = startFakeAnthropicServer((req) => replyFor(req, recorded));
    try {
      const reader = await call(server.url, 11_000);
      let text = "";
      for (
        let part = await reader.read();
        !part.done;
        part = await reader.read()
      ) {
        text += new TextDecoder().decode(part.value);
      }
      expect(text).toContain('"message_stop"');
    } finally {
      server.stop();
    }
  }, 20_000);
});

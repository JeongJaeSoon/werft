import { describe, expect, test } from "bun:test";
import { sessionEventSchema } from "@werft-ai/contracts";
import { REDACTED } from "@werft-ai/system";
import {
  fakeSecret,
  whileChecksFail,
  whileChecksTake,
} from "@werft-ai/testkit/secret-shapes";

import { approvalView, frameFromNativeMessage, sdkAnswers } from "./mapper.ts";

describe("native SDK message mapping", () => {
  test("an answer is kept on a slow or halting machine, and left out unchecked", async () => {
    const pat = fakeSecret("github-pat");
    const prose = "An ordinary line of an answer.\n".repeat(200);
    const shown = (...texts: string[]) =>
      JSON.stringify(
        frameFromNativeMessage(
          {
            type: "assistant",
            message: {
              content: texts.map((text) => ({ type: "text", text })),
            },
          },
          "correlation-1",
          "cursor",
        ),
      );
    const answer = () => shown(`${prose}${pat}`, `${prose}${pat} again`);
    answer();
    for (const said of [
      await whileChecksTake(40, answer),
      await whileChecksFail(answer, 3),
    ]) {
      expect(said.includes(pat)).toBe(false);
      expect(said).toContain("[Hidden key: GitHub] again");
      expect(said).not.toContain("could not be checked");
    }

    // Past the size the filter takes, which it answers with an error.
    const unchecked = shown("a ".repeat(17 * 1024 * 1024));
    expect(unchecked.length).toBeLessThan(10_000);
    expect(unchecked).toContain("could not be checked for secrets");
  });

  test("projects assistant blocks and preserves correlation fields", () => {
    const frame = frameFromNativeMessage(
      {
        type: "assistant",
        uuid: "message-uuid",
        parent_tool_use_id: "parent-tool-id",
        message: {
          content: [
            { type: "text", text: "hello" },
            { type: "tool_use", id: "tool-id", name: "Read", input: {} },
          ],
        },
      },
      "correlation-1",
      "cursor",
    );
    expect(frame.events.map((item) => item.event)).toEqual([
      "assistant",
      "tool_use",
    ]);
    expect(frame.envelope.correlation_id).toBe("correlation-1");
    expect(JSON.stringify(frame)).toContain("message-uuid");
    expect(JSON.stringify(frame)).toContain("parent-tool-id");
    expect(JSON.stringify(frame)).toContain("tool-id");
    for (const item of frame.events) {
      expect(sessionEventSchema.parse(item)).toEqual(item);
      expect(Object.keys(item.data as object)).toEqual([
        "type",
        "message",
        "parent_tool_use_id",
      ]);
    }
  });

  test("marks the result of a call that never ran, and leaves the others as the engine wrote them", () => {
    const frame = frameFromNativeMessage(
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_ran",
              content: "exit 1",
              is_error: true,
            },
            {
              type: "tool_result",
              tool_use_id: "toolu_stopped",
              content: "rejected",
              is_error: true,
            },
          ],
        },
      },
      "correlation-1",
      "cursor",
      undefined,
      (toolUseId) => toolUseId === "toolu_stopped",
    );
    expect(frame.events.map((item) => item.data)).toEqual([
      {
        type: "tool_result",
        tool_use_id: "toolu_ran",
        content: "exit 1",
        is_error: true,
      },
      {
        type: "tool_result",
        tool_use_id: "toolu_stopped",
        content: "rejected",
        is_error: true,
        not_run: true,
      },
    ]);
    // The engine's own message is kept as it came.
    expect(JSON.stringify(frame.envelope)).not.toContain("not_run");
  });

  test("a result keeps the kind and size of a file in it instead of the file, and its texts whole", () => {
    const file = (type: string, mediaType: string, bytes: number) => ({
      type,
      source: {
        type: "base64",
        media_type: mediaType,
        data: Buffer.alloc(bytes, 7).toString("base64"),
      },
    });
    const text = { type: "text", text: "page one\n".repeat(20_000) };
    const [event] = frameFromNativeMessage(
      {
        type: "user",
        message: {
          content: [
            {
              type: "tool_result",
              tool_use_id: "toolu_read",
              content: [
                text,
                file("image", "image/jpeg", 358 * 1024),
                file("document", "application/pdf", 700),
              ],
            },
          ],
        },
      },
      "correlation-1",
      "cursor",
    ).events;
    expect(event?.data).toEqual({
      type: "tool_result",
      tool_use_id: "toolu_read",
      content: [
        text,
        { type: "text", text: "[JPEG 358 KB]" },
        { type: "text", text: "[PDF 1 KB]" },
      ],
    });
  });

  test("a user message's text, the notice a resume puts ahead of its input included, is no event: what the person wrote is shown from the turn", () => {
    const frame = frameFromNativeMessage(
      {
        type: "user",
        message: {
          role: "user",
          content: [
            {
              type: "text",
              text: "The instruction file (AGENTS.md, else CLAUDE.md) of the repository you are working in changed.",
            },
            { type: "text", text: "what the person wrote" },
          ],
        },
      },
      "correlation-1",
      "cursor",
    );
    expect(frame.events).toEqual([]);
  });

  test("keeps partials only in the native envelope and versions unknown events", () => {
    const partial = frameFromNativeMessage(
      { type: "stream_event", event: { type: "content_block_delta" } },
      "correlation-2",
      "partial",
    );
    expect(partial.events).toEqual([]);
    expect(partial.envelope.message.type).toBe("stream_event");

    const unknown = frameFromNativeMessage(
      { type: "future_event", uuid: "future-uuid" },
      "correlation-3",
      "future",
    );
    expect(unknown.events[0]).toEqual(
      expect.objectContaining({
        event: "system",
        data: expect.objectContaining({
          subtype: "sdk_event",
          native_type: "future_event",
          schema_version: "sdk-envelope/v1",
        }),
      }),
    );
  });

  test("redacts credentials without losing request IDs or the working directory", () => {
    const credentialMarker = fakeSecret("anthropic-api-key");
    const frame = frameFromNativeMessage(
      {
        type: "system",
        subtype: "init",
        cwd: "/private/tenant",
        authorization: "Bearer private-token",
        diagnostic: credentialMarker,
        request_id: "request-1",
        tool_use_id: "tool-1",
      },
      "correlation-4",
      "init",
    );
    const serialized = JSON.stringify(frame);
    expect(serialized.includes(credentialMarker)).toBe(false);
    expect(serialized).toContain("/private/tenant");
    expect(serialized).not.toContain("private-token");
    expect(serialized).toContain("request-1");
    expect(serialized).toContain("tool-1");
  });

  test("asks an AskUserQuestion as questions with positional ids", () => {
    const view = approvalView("AskUserQuestion", {
      questions: [
        {
          question: "Which environment?",
          multiSelect: true,
          options: [{ label: "staging" }, { nolabel: true }, { label: "prod" }],
        },
        { question: 42 },
        { question: "Why?" },
      ],
    });

    expect(view).toEqual({
      kind: "question",
      questions: [
        {
          question_id: "q0",
          prompt: "Which environment?",
          options: [
            { option_id: "q0o0", label: "staging" },
            { option_id: "q0o2", label: "prod" },
          ],
          multi_select: true,
          allow_free_text: true,
        },
        {
          question_id: "q2",
          prompt: "Why?",
          options: [],
          multi_select: false,
          allow_free_text: true,
        },
      ],
    });
  });

  test.each([
    ["an AskUserQuestion with no question to show", "AskUserQuestion", {}],
    [
      "an AskUserQuestion whose questions have no prompt",
      "AskUserQuestion",
      { questions: [{ options: [] }] },
    ],
    [
      "another tool that carries questions",
      "Bash",
      { questions: [{ question: "Which?" }] },
    ],
    [
      "an AskUserQuestion with a control character in a prompt",
      "AskUserQuestion",
      {
        questions: [
          { question: "Which?" },
          { question: `Ship it?${String.fromCharCode(7)}` },
        ],
      },
    ],
    [
      "an AskUserQuestion with a control character in an option",
      "AskUserQuestion",
      {
        questions: [
          {
            question: "Which?",
            options: [{ label: `a${String.fromCharCode(27)}[2Jb` }],
          },
        ],
      },
    ],
    [
      "an AskUserQuestion whose prompt is past 2000 characters",
      "AskUserQuestion",
      { questions: [{ question: "가".repeat(2001) }] },
    ],
  ])("asks %s as a permission", (_, tool, input) => {
    expect(approvalView(tool, input)).toEqual({
      kind: "permission",
      display: input,
    });
  });

  test("keeps a question with line breaks and tabs, up to 2000 characters", () => {
    const prompt = `${"가".repeat(1990)}\n\tWhich?\r\n`;
    expect([...prompt]).toHaveLength(2000);
    expect(
      approvalView("AskUserQuestion", { questions: [{ question: prompt }] }),
    ).toMatchObject({
      kind: "question",
      questions: [{ prompt }],
    });
  });

  test("keeps a question holding a NUL: the API stores it as the replacement character", () => {
    const nul = String.fromCharCode(0);
    expect(
      approvalView("AskUserQuestion", {
        questions: [
          { question: `Ship${nul}?`, options: [{ label: `y${nul}` }] },
        ],
      }).kind,
    ).toBe("question");
  });

  test("redacts the questions shown but answers with the words asked", () => {
    const secret = fakeSecret("anthropic-api-key");
    const input = {
      questions: [
        {
          question: `Use ${secret}?`,
          options: [{ label: "yes" }, { label: `rotate ${secret}` }],
        },
      ],
    };
    const view = approvalView("AskUserQuestion", input);
    expect(JSON.stringify(view).includes(secret)).toBe(false);

    expect(
      sdkAnswers(input, [
        { question_id: "q0", selected_option_ids: ["q0o1", "q0o0"] },
      ]),
    ).toEqual({ [`Use ${secret}?`]: `rotate ${secret}, yes` });
  });

  test("a mark the agent repeats is the reader's in a question, and stays in what is approved", () => {
    expect(
      approvalView("AskUserQuestion", {
        questions: [{ question: `키 ${REDACTED}를 쓸까요?`, options: [] }],
      }),
    ).toMatchObject({ questions: [{ prompt: "키 [가린 값]를 쓸까요?" }] });
    const command = `echo ${REDACTED}`;
    expect(approvalView("Bash", { command })).toMatchObject({
      display: { command },
    });
  });

  test("answers only the questions an answer names, free text last", () => {
    const input = {
      questions: [
        { question: "A?", options: [{ label: "a1" }] },
        { question: "B?", options: [] },
      ],
    };

    expect(
      sdkAnswers(input, [
        { question_id: "q0", selected_option_ids: ["q0o0"], free_text: "more" },
      ]),
    ).toEqual({ "A?": "a1, more" });
  });

  test("shows which file a tool request touches", () => {
    const inputs: Record<string, Record<string, string>> = {
      Write: { file_path: "/workspace/src/a.ts", content: "x" },
      Edit: {
        file_path: "/workspace/src/a.ts",
        old_string: "a",
        new_string: "b",
      },
      Read: { file_path: "/home/agent/.claude/settings.json" },
      Glob: { pattern: "**/*.ts", path: "/workspace/src" },
      Grep: { pattern: "TODO", path: "/workspace" },
      NotebookEdit: { notebook_path: "/workspace/n.ipynb", new_source: "x" },
    };
    for (const [tool, input] of Object.entries(inputs)) {
      const event = approvalView(tool, input);
      expect(event.kind === "permission" ? event.display : null).toEqual(input);
    }

    const frame = frameFromNativeMessage(
      {
        type: "assistant",
        message: {
          content: [
            {
              type: "tool_use",
              id: "tool-3",
              name: "Write",
              input: { file_path: "/workspace/src/a.ts", content: "x" },
            },
          ],
        },
      },
      "correlation-5",
      "tool",
    );
    expect(JSON.stringify(frame.events)).toContain("/workspace/src/a.ts");
  });

  test("hides only the value of a sensitive name when its end is clear", () => {
    const value = fakeSecret("token");
    const shown = (command: string) => {
      const event = approvalView("Bash", { command });
      expect(JSON.stringify(event).includes(value)).toBe(false);
      return event.kind === "permission"
        ? (event.display as { command: string }).command
        : "";
    };

    expect(shown(`curl "https://x.test/v1?api_key=${value}&q=1"`)).toBe(
      'curl "https://x.test/v1?api_key=[Hidden value]&q=1"',
    );
    expect(shown(`export API_KEY=${value} && ls /workspace`)).toBe(
      "export API_KEY=[Hidden value] && ls /workspace",
    );
    expect(shown(`api_key="${value} two" ./run.sh`)).toBe(
      'api_key="[Hidden value]" ./run.sh',
    );
    expect(shown(`run --api-key='${value}' --verbose`)).toBe(
      "run --api-key='[Hidden value]' --verbose",
    );

    // Also where the value's end is unclear.
    for (const command of [
      `API_KEY=$'${value} two' ./run`,
      `API_KEY="${value}\\"two" ./run`,
      `API_KEY=${value}\\\ntwo ./run`,
      `API_KEY=${value}\\&two ./run`,
      `API_KEY=${value}"two" ./run`,
      `API_KEY="$(cat key)${value}" ./run`,
      `curl -H 'X-Api-Key: ${value}' https://x.test`,
      `curl -H 'Authorization: Digest username="a", response="${value}"'`,
      `user: me\npassword: ${value}\n  two\nhost: db`,
      `cat <<EOF\npassword: |\n  ${value}\nEOF`,
      `echo password=\n${value}`,
      `password: [REDACTED] ${value}`,
      `api_key=x:${value}"`,
    ]) {
      const kept = shown(command);
      expect(kept).toContain("[Hidden");
      // The words before the name, and what is no part of the value, stay.
      expect(kept.slice(0, 3)).toBe(command.slice(0, 3));
    }
  });

  test("hides a value in linear time when its end is unclear", () => {
    const command = `${"api_key=x:".repeat(50_000)}"`;
    const started = performance.now();
    const event = approvalView("Bash", { command });
    expect(event.kind === "permission" ? event.display : null).toEqual({
      command: 'api_key=[Hidden value]"',
    });
    expect(performance.now() - started).toBeLessThan(2_000);
  });

  test("shows a path but still hides a value that reads like a sensitive name", () => {
    const shown = (input: Record<string, string>) => {
      const event = approvalView("Write", input);
      return event.kind === "permission" ? event.display : null;
    };
    expect(shown({ file_path: "/workspace/api_key=fixture.txt" })).toEqual({
      file_path: "/workspace/api_key=[Hidden value]",
    });
    expect(shown({ request_path: "/v1/jobs?api_key=violet&page=2" })).toEqual({
      request_path: "/v1/jobs?api_key=[Hidden value]&page=2",
    });
  });

  test("the init event lists the engine's tools, each MCP tool with its server's description on one line", () => {
    const credentialMarker = fakeSecret("anthropic-api-key");
    const frame = frameFromNativeMessage(
      {
        type: "system",
        subtype: "init",
        tools: [
          "Bash",
          "mcp__docs__echo",
          "mcp__docs__search",
          "mcp__docs__leak",
          "mcp__docs__blank",
          "mcp__docs__full",
          7,
        ],
      },
      "correlation-5",
      "init",
      new Map([
        ["mcp__docs__echo", "Echo\u0000 the\n\tinput back"],
        ["mcp__docs__search", "🔎".repeat(201)],
        ["mcp__docs__full", "🔎".repeat(200)],
        ["mcp__docs__leak", `Uses ${credentialMarker} upstream`],
        ["mcp__docs__blank", " \n "],
        ["mcp__docs__unlisted", "not in init"],
      ]),
    );
    expect(JSON.stringify(frame).includes(credentialMarker)).toBe(false);
    expect(frame.events).toHaveLength(1);
    const data = frame.events[0]?.data as {
      tools: { name: string; description?: string }[];
    };
    expect(frame.events[0]?.event).toBe("system");
    expect(data.tools.map((tool) => tool.name)).toEqual([
      "Bash",
      "mcp__docs__echo",
      "mcp__docs__search",
      "mcp__docs__leak",
      "mcp__docs__blank",
      "mcp__docs__full",
    ]);
    expect(data.tools[0]).toEqual({ name: "Bash" });
    expect(data.tools[1]?.description).toBe("Echo the input back");
    const cut = data.tools[2]?.description ?? "";
    expect([...cut]).toHaveLength(200);
    expect(cut).toBe(`${"🔎".repeat(199)}…`);
    expect(data.tools[5]?.description).toBe("🔎".repeat(200));
    expect(data.tools[3]?.description).toBe(
      "Uses [Hidden key: Anthropic] upstream",
    );
    expect(data.tools[4]).toEqual({ name: "mcp__docs__blank" });

    // No relay described anything: names alone.
    const bare = frameFromNativeMessage(
      { type: "system", subtype: "init", tools: ["Read"] },
      "correlation-6",
      "init",
    );
    expect(bare.events[0]?.data).toEqual({
      type: "system",
      subtype: "init",
      tools: [{ name: "Read" }],
    });
  });
});

describe("the engine's status", () => {
  test("says what the engine is busy with, such as summarizing, and when it is done", () => {
    const busy = frameFromNativeMessage(
      { type: "system", subtype: "status", status: "compacting" },
      "correlation-status",
      "status-1",
    );
    const done = frameFromNativeMessage(
      { type: "system", subtype: "status", status: null },
      "correlation-status",
      "status-2",
    );

    expect(busy.events[0]?.data).toEqual({
      type: "system",
      subtype: "status",
      status: "compacting",
    });
    expect(done.events[0]?.data).toMatchObject({ status: null });
    for (const item of [...busy.events, ...done.events]) {
      expect(sessionEventSchema.parse(item)).toEqual(item);
    }
  });

  test("another system message carries no status of its own", () => {
    const frame = frameFromNativeMessage(
      { type: "system", subtype: "api_retry", status: "compacting" },
      "correlation-status",
      "status-3",
    );

    expect(frame.events[0]?.data).not.toHaveProperty("status");
  });
});

import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { requestEstimate, usageMeter } from "./usage.ts";

const encoder = new TextEncoder();
const request = encoder.encode(
  JSON.stringify({ model: "claude-sonnet-4-5", max_tokens: 500 }),
);

function metered(contentType: string, chunks: string[]) {
  const meter = usageMeter(contentType);
  for (const chunk of chunks) meter.observe(encoder.encode(chunk));
  return meter.result(request);
}

function sse(events: Array<Record<string, unknown>>): string {
  return events
    .map((event) => `event: ${event.type}\ndata: ${JSON.stringify(event)}\n\n`)
    .join("");
}

const noTools = {
  speed: "standard",
  inference_geo: "unknown",
  web_search_requests: 0,
  web_fetch_requests: 0,
  code_execution_requests: 0,
};

const started = {
  type: "message_start",
  message: {
    model: "claude-sonnet-4-5",
    content: [],
    usage: { input_tokens: 100, output_tokens: 1, cache_read_input_tokens: 40 },
  },
};

describe("usageMeter", () => {
  test("reads a JSON answer's model and usage, split anywhere", () => {
    const body = JSON.stringify({
      type: "message",
      model: "claude-sonnet-4-5",
      content: [{ type: "text", text: "hi" }],
      usage: {
        input_tokens: 12,
        output_tokens: 34,
        cache_creation_input_tokens: 5,
        cache_read_input_tokens: 6,
        cache_creation: {
          ephemeral_5m_input_tokens: 3,
          ephemeral_1h_input_tokens: 2,
        },
      },
    });
    expect(
      metered("application/json", [body.slice(0, 20), body.slice(20)]),
    ).toEqual({
      model: "claude-sonnet-4-5",
      input_tokens: 12,
      output_tokens: 34,
      cache_creation_input_tokens: 5,
      cache_read_input_tokens: 6,
      cache_creation_1h_input_tokens: 2,
      ...noTools,
      estimated: false,
    });
  });

  test("takes the input side from message_start and the last message_delta's running totals", () => {
    const stream = sse([
      started,
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "hello" },
      },
      { type: "message_delta", delta: {}, usage: { output_tokens: 20 } },
      {
        type: "message_delta",
        delta: { stop_reason: "end_turn" },
        usage: { output_tokens: 57, input_tokens: 100 },
      },
      { type: "message_stop" },
    ]);
    // Split mid-line to show lines are rejoined.
    const pieces = [
      stream.slice(0, 7),
      stream.slice(7, 150),
      stream.slice(150),
    ];
    expect(metered("text/event-stream; charset=utf-8", pieces)).toEqual({
      model: "claude-sonnet-4-5",
      input_tokens: 100,
      output_tokens: 57,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 40,
      cache_creation_1h_input_tokens: 0,
      ...noTools,
      estimated: false,
    });
  });

  test("a stream cut before message_stop charges a token per content character it delivered", () => {
    const text = "x".repeat(300);
    const stream = sse([
      started,
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text },
      },
      { type: "message_delta", delta: {}, usage: { output_tokens: 20 } },
    ]);
    expect(metered("text/event-stream", [stream])).toMatchObject({
      input_tokens: 100,
      output_tokens: 300,
      estimated: true,
    });
  });

  test("a JSON answer that says nothing usable is charged from its request", () => {
    const fromRequest = {
      model: "claude-sonnet-4-5",
      input_tokens: request.byteLength,
      output_tokens: 500,
      estimated: true,
    };
    expect(metered("application/json", ['{"id":"msg_1"}'])).toMatchObject(
      fromRequest,
    );
    expect(metered("application/json", ['{"model":"m","usa'])).toMatchObject(
      fromRequest,
    );
    expect(
      metered("application/json", ["x".repeat(9 * 1024 * 1024)]),
    ).toMatchObject(fromRequest);
    expect(
      metered("text/event-stream", [sse([{ type: "ping" }])]),
    ).toMatchObject(fromRequest);
  });

  test("a request that is not JSON is priced as an unknown model", () => {
    expect(requestEstimate(encoder.encode("nope"))).toMatchObject({
      model: "unknown",
      input_tokens: 4,
      output_tokens: 0,
      estimated: true,
    });
  });

  test("a huge content line is skipped without being held, and still counted", () => {
    const big = `data: ${"x".repeat(300 * 1024)}\n\n`;
    const head = sse([started]);
    const tail = sse([{ type: "message_delta", usage: { output_tokens: 3 } }]);
    const result = metered("text/event-stream", [
      head,
      big.slice(0, 1000),
      big.slice(1000),
      tail,
    ]);
    expect(result.estimated).toBe(true);
    expect(result.output_tokens).toBeGreaterThan(300 * 1024);
  });

  describe("speed and server tools", () => {
    const tools = {
      web_search_requests: 2,
      web_fetch_requests: 1,
      code_execution_requests: 3,
    };

    test("a JSON answer's usage.speed and server_tool_use are read", () => {
      const body = JSON.stringify({
        model: "claude-opus-5",
        usage: {
          input_tokens: 1,
          output_tokens: 2,
          speed: "fast",
          server_tool_use: tools,
        },
      });
      expect(metered("application/json", [body])).toMatchObject({
        speed: "fast",
        ...tools,
        estimated: false,
      });
    });

    test("a stream's last message_delta counts win, and message_start's speed stays", () => {
      const stream = sse([
        {
          type: "message_start",
          message: {
            model: "claude-opus-5",
            usage: {
              input_tokens: 5,
              speed: "fast",
              server_tool_use: { web_search_requests: 0 },
            },
          },
        },
        {
          type: "message_delta",
          usage: { output_tokens: 9, server_tool_use: tools, speed: null },
        },
        { type: "message_stop" },
      ]);
      expect(metered("text/event-stream", [stream])).toMatchObject({
        speed: "fast",
        ...tools,
        estimated: false,
      });
    });

    test("an answer that names no speed takes the request's, and a request that names none is standard", () => {
      const answer = JSON.stringify({
        model: "claude-opus-5",
        usage: { input_tokens: 1, output_tokens: 2 },
      });
      const fastRequest = encoder.encode(
        JSON.stringify({ model: "claude-opus-5", speed: "fast" }),
      );
      const meter = usageMeter("application/json");
      meter.observe(encoder.encode(answer));
      expect(meter.result(fastRequest).speed).toBe("fast");
      expect(metered("application/json", [answer]).speed).toBe("standard");
      expect(requestEstimate(fastRequest)).toMatchObject({
        speed: "fast",
        web_search_requests: 0,
        estimated: true,
      });
    });

    test("the answer's speed wins over the request's", () => {
      const answer = JSON.stringify({
        model: "claude-opus-4-6",
        usage: { input_tokens: 1, output_tokens: 2, speed: "standard" },
      });
      const meter = usageMeter("application/json");
      meter.observe(encoder.encode(answer));
      expect(
        meter.result(encoder.encode(JSON.stringify({ speed: "fast" }))).speed,
      ).toBe("standard");
    });

    test("a speed that is not a name is reported as unknown, never as standard", () => {
      for (const speed of [7, "", "x".repeat(65), { fast: true }]) {
        const answer = JSON.stringify({
          model: "claude-opus-5",
          usage: { input_tokens: 1, output_tokens: 2, speed },
        });
        expect(metered("application/json", [answer]).speed).toBe("unknown");
      }
    });

    test("an answer's usage.inference_geo is read, from a stream's message_start too", () => {
      const answer = JSON.stringify({
        model: "claude-opus-5",
        usage: { input_tokens: 1, output_tokens: 2, inference_geo: "us" },
      });
      expect(metered("application/json", [answer]).inference_geo).toBe("us");
      const stream = sse([
        {
          type: "message_start",
          message: {
            model: "claude-opus-5",
            usage: { input_tokens: 5, inference_geo: "us" },
          },
        },
        { type: "message_delta", usage: { output_tokens: 9 } },
        { type: "message_stop" },
      ]);
      expect(metered("text/event-stream", [stream])).toMatchObject({
        inference_geo: "us",
        estimated: false,
      });
    });

    test("an answer that names no geo takes the request's, and one that names none is unknown, not global", () => {
      const answer = JSON.stringify({
        model: "claude-opus-5",
        usage: { input_tokens: 1, output_tokens: 2, inference_geo: null },
      });
      const usRequest = encoder.encode(
        JSON.stringify({ model: "claude-opus-5", inference_geo: "us" }),
      );
      const meter = usageMeter("application/json");
      meter.observe(encoder.encode(answer));
      expect(meter.result(usRequest).inference_geo).toBe("us");
      expect(metered("application/json", [answer]).inference_geo).toBe(
        "unknown",
      );
      expect(requestEstimate(usRequest).inference_geo).toBe("us");
      expect(requestEstimate(null).inference_geo).toBe("unknown");
    });

    test("the answer's geo wins over the request's, and a geo that is not a name is unknown", () => {
      const global = JSON.stringify({
        model: "claude-opus-5",
        usage: { input_tokens: 1, output_tokens: 2, inference_geo: "global" },
      });
      const meter = usageMeter("application/json");
      meter.observe(encoder.encode(global));
      expect(
        meter.result(encoder.encode(JSON.stringify({ inference_geo: "us" })))
          .inference_geo,
      ).toBe("global");
      for (const inference_geo of [7, "", "x".repeat(65), { us: true }]) {
        const answer = JSON.stringify({
          model: "claude-opus-5",
          usage: { input_tokens: 1, output_tokens: 2, inference_geo },
        });
        expect(metered("application/json", [answer]).inference_geo).toBe(
          "unknown",
        );
      }
    });

    test("a stream cut before its final count charges every search result it delivered", () => {
      const result = (content: unknown) => ({
        type: "content_block_start",
        index: 1,
        content_block: {
          type: "web_search_tool_result",
          tool_use_id: "srvtoolu_1",
          content,
        },
      });
      const stream = sse([
        {
          type: "message_start",
          message: { model: "claude-opus-5", usage: { input_tokens: 5 } },
        },
        result([{ type: "web_search_result", url: "https://a.test" }]),
        result([]),
        result({
          type: "web_search_tool_result_error",
          error_code: "unavailable",
        }),
      ]);
      expect(metered("text/event-stream", [stream])).toMatchObject({
        web_search_requests: 2,
        estimated: true,
      });
    });

    test("a search result too long to parse is still counted, split or whole", () => {
      const huge = sse([
        {
          type: "content_block_start",
          index: 1,
          content_block: {
            type: "web_search_tool_result",
            tool_use_id: "srvtoolu_1",
            content: [
              {
                type: "web_search_result",
                encrypted_content: "x".repeat(300 * 1024),
              },
            ],
          },
        },
      ]);
      const head = sse([
        {
          type: "message_start",
          message: { model: "claude-opus-5", usage: { input_tokens: 5 } },
        },
      ]);
      expect(
        metered("text/event-stream", [head, huge]).web_search_requests,
      ).toBe(1);
      expect(
        metered("text/event-stream", [
          head,
          huge.slice(0, 1000),
          huge.slice(1000, 280 * 1024),
          huge.slice(280 * 1024),
        ]).web_search_requests,
      ).toBe(1);
    });

    test("a stream cut short keeps the tool counts it saw", () => {
      const stream = sse([
        {
          type: "message_start",
          message: { model: "claude-opus-5", usage: { input_tokens: 5 } },
        },
        { type: "message_delta", usage: { server_tool_use: tools } },
      ]);
      expect(metered("text/event-stream", [stream])).toMatchObject({
        ...tools,
        estimated: true,
      });
    });
  });
});

describe("usageMeter on a Decisions answer", () => {
  // The judge's answer names no model: the request's is charged.
  const decisionsRequest = encoder.encode(
    JSON.stringify({ model: "gpt-6-luna", input: "hi" }),
  );
  const meter = (body: string) => {
    const m = usageMeter("application/json", { requestModel: true });
    m.observe(encoder.encode(body));
    return m.result(decisionsRequest);
  };

  test("its cached input moves to the cache side and the rest stays input", () => {
    expect(
      meter(
        JSON.stringify({
          answers: [],
          usage: {
            input_tokens: 1000,
            input_tokens_details: { cached_tokens: 600 },
          },
        }),
      ),
    ).toEqual({
      model: "gpt-6-luna",
      input_tokens: 400,
      output_tokens: 0,
      cache_creation_input_tokens: 0,
      cache_read_input_tokens: 600,
      cache_creation_1h_input_tokens: 0,
      ...noTools,
      estimated: false,
    });
  });

  test("cache writes come out of the input and the 12-hour ones ride the one-hour slot", () => {
    expect(
      meter(
        JSON.stringify({
          usage: {
            input_tokens: 1000,
            output_tokens: 10,
            input_tokens_details: {
              cached_tokens: 100,
              cache_write_tokens: 300,
              cache_write_tokens_details: {
                ttl_30m_tokens: 200,
                ttl_12h_tokens: 100,
              },
            },
          },
        }),
      ),
    ).toMatchObject({
      input_tokens: 600,
      cache_read_input_tokens: 100,
      cache_creation_input_tokens: 300,
      cache_creation_1h_input_tokens: 100,
      estimated: false,
    });
  });
});

test("a request for the fast tier is estimated at the fast speed", () => {
  expect(
    requestEstimate(
      encoder.encode(
        JSON.stringify({ model: "gpt-5.5", service_tier: "fast" }),
      ),
    ),
  ).toMatchObject({ speed: "fast" });
});

test("a Responses stream is not read: it is charged from its request", () => {
  const stream = sse([
    {
      type: "response.completed",
      response: {
        model: "gpt-5.5",
        usage: { input_tokens: 10, output_tokens: 1 },
      },
    },
  ]);
  expect(metered("text/event-stream", [stream])).toMatchObject({
    model: "claude-sonnet-4-5",
    input_tokens: request.byteLength,
    output_tokens: 500,
    estimated: true,
  });
});

describe("an answer whose usage names no token count", () => {
  // What the request alone says it may use: its bytes in, its cap out.
  const fromRequest = {
    model: "claude-sonnet-4-5",
    input_tokens: request.byteLength,
    output_tokens: 500,
    estimated: true,
  };

  // P6: an answer names its use only by a count it reads as one: a safe
  // integer of 0 or more. One that names none is charged from its request,
  // never as nothing (#2417), and keeps the model, searches, speed and geo it
  // named a report can carry. A stream says it as its JSON answer does.
  test("an answer that reads no token count is charged from its request, never as nothing, and one that reads any is measured, the rest 0", () => {
    const lone = String.fromCharCode(0xd800);
    const COUNTS = [
      "input_tokens",
      "output_tokens",
      "cache_creation_input_tokens",
      "cache_read_input_tokens",
    ] as const;
    /** Counts as JSON text, so a -0 or a -1e-400 is written as it came. */
    type Usage = Partial<
      Record<(typeof COUNTS)[number], string | undefined>
    > & {
      web_search_requests?: number | undefined;
      speed?: unknown;
      inference_geo?: unknown;
    };
    type Answer = { model?: unknown; usage?: Usage | "[]" | undefined };
    const countText = fc.oneof(
      fc.nat(1_000_000).map(String),
      fc.constantFrom(
        "0",
        "-0",
        "-1e-400",
        "-1",
        "1.5",
        '"40"',
        "null",
        "true",
        "1e3",
        "9007199254740992",
      ),
    );
    const name = fc.constantFrom<unknown>(
      null,
      "fast",
      "standard",
      "us",
      "",
      "x".repeat(65),
      "\x00",
      lone,
      `us${lone}`,
      7,
    );
    const optional = <T>(arbitrary: fc.Arbitrary<T>) =>
      fc.option(arbitrary, { nil: undefined });
    const answer: fc.Arbitrary<Answer> = fc.record({
      model: optional(
        fc.constantFrom<unknown>(
          "claude-sonnet-4-5",
          "alias-nothing-prices",
          "m".repeat(256),
          "",
          "m".repeat(257),
          7,
          null,
          "\x00",
          "a\nb",
          lone,
        ),
      ),
      usage: optional(
        fc.oneof(
          fc.constant("[]" as const),
          fc.record({
            input_tokens: optional(countText),
            output_tokens: optional(countText),
            cache_creation_input_tokens: optional(countText),
            cache_read_input_tokens: optional(countText),
            web_search_requests: optional(fc.nat(5)),
            speed: optional(name),
            inference_geo: optional(name),
          }),
        ),
      ),
    });

    const usageText = (usage: Usage | "[]") =>
      usage === "[]"
        ? "[]"
        : `{${[
            ...COUNTS.flatMap((part) =>
              usage[part] === undefined ? [] : [`"${part}":${usage[part]}`],
            ),
            ...(usage.web_search_requests === undefined
              ? []
              : [
                  `"server_tool_use":{"web_search_requests":${usage.web_search_requests}}`,
                ]),
            ...(["speed", "inference_geo"] as const).flatMap((part) =>
              usage[part] === undefined
                ? []
                : [`"${part}":${JSON.stringify(usage[part])}`],
            ),
          ].join(",")}}`;
    const fields = ({ model, usage }: Answer) => [
      ...(model === undefined ? [] : [`"model":${JSON.stringify(model)}`]),
      ...(usage === undefined ? [] : [`"usage":${usageText(usage)}`]),
    ];
    const streamed = (said: Answer) =>
      [
        `{"type":"message_start","message":{${[...fields(said), '"content":[]'].join(",")}}}`,
        '{"type":"message_delta","delta":{},"usage":{}}',
        '{"type":"message_stop"}',
      ]
        .map((data) => `event: x\ndata: ${data}\n\n`)
        .join("");

    const read = (text: string | undefined) => {
      const value: unknown = text === undefined ? undefined : JSON.parse(text);
      return typeof value === "number" &&
        Number.isSafeInteger(value) &&
        value >= 0 &&
        !Object.is(value, -0)
        ? value
        : undefined;
    };
    /** A name a report can carry: one Postgres stores, as long as the schema takes. */
    const carried = (value: unknown, longest: number): value is string =>
      typeof value === "string" &&
      value !== "" &&
      value.length <= longest &&
      Buffer.from(value, "utf8").toString("utf8") === value &&
      ![...value].some(
        (c) => c.charCodeAt(0) < 0x20 || c.charCodeAt(0) === 0x7f,
      );
    const nameOf = (value: unknown) =>
      value === undefined || value === null
        ? undefined
        : carried(value, 64)
          ? value
          : "unknown";

    assertProperty(
      fc.property(answer, (said) => {
        const json = metered("application/json", [
          `{${fields(said).join(",")}}`,
        ]);
        expect(metered("text/event-stream", [streamed(said)])).toEqual(json);
        if (!carried(said.model, 256)) {
          expect(json).toEqual(requestEstimate(request));
          return;
        }
        const usage =
          said.usage === undefined || said.usage === "[]" ? {} : said.usage;
        const [input, output, written, cached] = COUNTS.map((part) =>
          read(usage[part]),
        );
        const named = [input, output, written, cached].some(
          (count) => count !== undefined,
        );
        expect(json).toEqual({
          model: said.model,
          input_tokens: named ? (input ?? 0) : request.byteLength,
          output_tokens: named ? (output ?? 0) : 500,
          cache_creation_input_tokens: written ?? 0,
          cache_read_input_tokens: cached ?? 0,
          cache_creation_1h_input_tokens: 0,
          speed: nameOf(usage.speed) ?? "standard",
          inference_geo: nameOf(usage.inference_geo) ?? "unknown",
          web_search_requests: usage.web_search_requests ?? 0,
          web_fetch_requests: 0,
          code_execution_requests: 0,
          estimated: !named,
        });
        if (!named) {
          expect(json.input_tokens + json.output_tokens).toBeGreaterThan(0);
        }
      }),
      {
        runs: 300,
        examples: (
          [
            { usage: {} },
            { usage: "[]" },
            {},
            { usage: { input_tokens: "-1e-400" } },
            {
              usage: {
                input_tokens: "null",
                output_tokens: '"40"',
                cache_creation_input_tokens: "-1",
                cache_read_input_tokens: "1.5",
                web_search_requests: 2,
                speed: "standard",
              },
            },
            { usage: { web_search_requests: 2, speed: "fast" } },
            { model: "alias-nothing-prices", usage: {} },
            { model: "alias-nothing-prices" },
            ...["", "m".repeat(257), 7, "\x00", "a\nb", lone].map((model) => ({
              model,
              usage: {},
            })),
            ...["\x00", lone].map((bad) => ({
              usage: {
                input_tokens: "5",
                speed: bad,
                inference_geo: `us${bad}`,
              },
            })),
            { usage: { output_tokens: "7" } },
            { usage: { input_tokens: "0", output_tokens: "0" } },
            { usage: { input_tokens: "12", output_tokens: '"x"' } },
            {
              usage: {
                input_tokens: "100",
                output_tokens: "20",
                cache_read_input_tokens: "5",
              },
            },
          ] as Answer[]
        ).map((said) => [
          "model" in said ? said : { model: "claude-sonnet-4-5", ...said },
        ]),
      },
    );
  });

  test("a stream that stops with empty usage is charged from its request and what it delivered", () => {
    const quiet = { ...started, message: { ...started.message, usage: {} } };
    const short = sse([
      quiet,
      { type: "message_delta", delta: {}, usage: {} },
      { type: "message_stop" },
    ]);
    expect(metered("text/event-stream", [short])).toMatchObject(fromRequest);
    const long = sse([
      quiet,
      {
        type: "content_block_delta",
        index: 0,
        delta: { type: "text_delta", text: "x".repeat(900) },
      },
      { type: "message_delta", delta: {} },
      { type: "message_stop" },
    ]);
    expect(metered("text/event-stream", [long])).toMatchObject({
      input_tokens: request.byteLength,
      output_tokens: 900,
      estimated: true,
    });
  });

  test("a stream whose message_start named its input is measured from there", () => {
    const stream = sse([
      started,
      { type: "message_delta", delta: {}, usage: {} },
      { type: "message_stop" },
    ]);
    expect(metered("text/event-stream", [stream])).toMatchObject({
      input_tokens: 100,
      output_tokens: 1,
      cache_read_input_tokens: 40,
      estimated: false,
    });
  });
});

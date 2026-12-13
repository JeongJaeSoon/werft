import { describe, expect, test } from "bun:test";
import type { RecordedRequest } from "./fake-anthropic.ts";
import { startFakeAnthropicServer, textReply } from "./fake-anthropic.ts";
import {
  bucketFrom,
  createAdmissionLog,
  createRefusalLog,
  rateLimitResponse,
} from "./fake-bucket.ts";
import {
  CALL_SPEC_MARKER,
  costOf,
  SPEC_MARKER,
  specIdOf,
} from "./scripted-messages.ts";

function clock() {
  let at = 0;
  return {
    now: () => at,
    advance: (sec: number) => {
      at += sec;
    },
  };
}

const cost = (input = 0, output = 0, cls: number | null = null) => ({
  input,
  output,
  class: cls,
});

describe("bucketFrom", () => {
  test("unset or empty is no bucket", () => {
    expect(bucketFrom(undefined)).toBeUndefined();
    expect(bucketFrom("")).toBeUndefined();
    expect(bucketFrom("  ")).toBeUndefined();
  });

  test("anything else is refused, not read as no bucket", () => {
    for (const spec of [
      "60",
      "60:-:-",
      "-:-:-:60",
      "0:100:100:60",
      "60:abc:-:60",
      "60:-:-:0",
      "60:-:-:60:1",
    ]) {
      expect(() => bucketFrom(spec)).toThrow("FAKE_MESSAGES_BUCKET must be");
    }
  });

  test("a full bucket lets burst_sec worth of requests through, then refuses with the seconds until one fits", () => {
    const { now, advance } = clock();
    // 60 a minute, 10 s of burst: 10 requests, refilled one a second.
    const bucket = bucketFrom("60:-:-:10", now);
    for (let i = 0; i < 10; i += 1) expect(bucket?.take(cost())).toBeNull();
    expect(bucket?.take(cost())).toEqual({ retryAfterSec: 1 });
    advance(1);
    expect(bucket?.take(cost())).toBeNull();
    expect(bucket?.take(cost())).toEqual({ retryAfterSec: 1 });
  });

  test("input and output tokens each have their own bucket, and a refusal takes nothing", () => {
    const { now, advance } = clock();
    // 6,000 input and 600 output a minute, a minute of burst.
    const bucket = bucketFrom("-:6000:600:60", now);
    expect(bucket?.take(cost(5000, 100))).toBeNull();
    // 1,000 input left: 2,000 more needs 1,000 refilled at 100 a second.
    expect(bucket?.take(cost(2000, 100))).toEqual({ retryAfterSec: 10 });
    expect(bucket?.take(cost(1000, 500))).toBeNull();
    // Output now empty: 50 refill at 10 a second.
    expect(bucket?.take(cost(0, 50))).toEqual({ retryAfterSec: 5 });
    advance(5);
    expect(bucket?.take(cost(0, 50))).toBeNull();
    expect(bucket?.counts().short_of).toEqual({
      requests: 0,
      input_tokens: 1,
      output_tokens: 1,
    });
  });

  test("a request bigger than a whole bucket waits for a full one instead of never fitting", () => {
    const { now, advance } = clock();
    const bucket = bucketFrom("-:600:-:60", now);
    expect(bucket?.take(cost(10_000))).toBeNull();
    expect(bucket?.take(cost(10_000))).toEqual({ retryAfterSec: 60 });
    advance(60);
    expect(bucket?.take(cost(10_000))).toBeNull();
  });

  test("the bucket never fills past its size while idle", () => {
    const { now, advance } = clock();
    const bucket = bucketFrom("60:-:-:2", now);
    advance(3600);
    expect(bucket?.take(cost())).toBeNull();
    expect(bucket?.take(cost())).toBeNull();
    expect(bucket?.take(cost())).not.toBeNull();
  });

  test("counts requests and refusals by class", () => {
    const { now } = clock();
    const bucket = bucketFrom("60:-:-:1", now);
    bucket?.take(cost(0, 0, 0));
    bucket?.take(cost(0, 0, 2));
    bucket?.take(cost());
    expect(bucket?.counts()).toEqual({
      requests: 3,
      refused: 2,
      short_of: { requests: 2, input_tokens: 0, output_tokens: 0 },
      by_class: {
        "0": { requests: 1, refused: 0 },
        "2": { requests: 1, refused: 1 },
        none: { requests: 1, refused: 1 },
      },
    });
  });
});

function requestWith(text: string, tools: unknown[] = []): RecordedRequest {
  return {
    body: {
      model: "claude-sonnet-5",
      messages: [{ role: "user", content: [{ type: "text", text }] }],
      tools,
    },
    headers: {},
    path: "/v1/messages",
    signal: new AbortController().signal,
  } as unknown as RecordedRequest;
}

describe("costOf", () => {
  test("a session call costs what its gate spec declares", () => {
    const spec = {
      id: "s",
      steps: [],
      final: "done",
      usage: { input_tokens: 6000, output_tokens: 800 },
      class: 1,
    };
    expect(
      costOf(
        requestWith(`${SPEC_MARKER}${JSON.stringify(spec)}`, [
          { name: "Bash" },
        ]),
      ),
    ).toEqual({ input: 6000, output: 800, class: 1 });
  });

  test("a conversation call costs what its call spec declares", () => {
    const spec = {
      id: "c",
      reply: "hi",
      usage: { input_tokens: 4000, output_tokens: 150 },
      class: 2,
    };
    expect(
      costOf(requestWith(`${CALL_SPEC_MARKER}${JSON.stringify(spec)}`)),
    ).toEqual({ input: 4000, output: 150, class: 2 });
  });

  test("a request with no spec, or an unreadable one, costs one request and no tokens", () => {
    expect(costOf(requestWith("hello"))).toEqual(cost());
    expect(
      costOf(requestWith(`${SPEC_MARKER}{"id":`, [{ name: "Bash" }])),
    ).toEqual(cost());
  });

  test("specIdOf names the spec a session or conversation call carries, and null for none", () => {
    const id = `seat-${crypto.randomUUID()}`;
    const gate = { id, steps: [], final: "done" };
    expect(
      specIdOf(
        requestWith(`${SPEC_MARKER}${JSON.stringify(gate)}`, [
          { name: "Bash" },
        ]),
      ),
    ).toBe(id);
    expect(
      specIdOf(
        requestWith(
          `${CALL_SPEC_MARKER}${JSON.stringify({ id, reply: "hi" })}`,
        ),
      ),
    ).toBe(id);
    expect(specIdOf(requestWith("hello"))).toBeNull();
    expect(
      specIdOf(requestWith(`${SPEC_MARKER}{"id":`, [{ name: "Bash" }])),
    ).toBeNull();
  });
});

describe("createRefusalLog", () => {
  test("numbers each refusal, gives those past a number, and keeps the latest only", () => {
    let at = Date.parse("2026-12-07T00:00:00.000Z");
    const log = createRefusalLog(2, () => {
      at += 1000;
      return new Date(at);
    });
    log.add("a", 0);
    log.add(null, null);
    expect(log.after(0)).toEqual([
      { n: 1, at: "2026-12-07T00:00:01.000Z", spec_id: "a", class: 0 },
      { n: 2, at: "2026-12-07T00:00:02.000Z", spec_id: null, class: null },
    ]);
    log.add("c", 2);
    expect(log.after(0).map((r) => r.n)).toEqual([2, 3]);
    expect(log.after(2)).toEqual([
      { n: 3, at: "2026-12-07T00:00:03.000Z", spec_id: "c", class: 2 },
    ]);
    expect(log.after(3)).toEqual([]);
  });
});

describe("createAdmissionLog", () => {
  test("numbers each admitted request with its class and tokens, gives those past a number, and keeps the latest only", () => {
    let at = Date.parse("2026-12-13T00:00:00.000Z");
    const log = createAdmissionLog(2, () => {
      at += 1000;
      return new Date(at);
    });
    log.add("a", { input: 6000, output: 300, class: 0 });
    log.add(null, { input: 4000, output: 150, class: null });
    expect(log.after(0)).toEqual([
      {
        n: 1,
        at: "2026-12-13T00:00:01.000Z",
        spec_id: "a",
        class: 0,
        input_tokens: 6000,
        output_tokens: 300,
      },
      {
        n: 2,
        at: "2026-12-13T00:00:02.000Z",
        spec_id: null,
        class: null,
        input_tokens: 4000,
        output_tokens: 150,
      },
    ]);
    log.add("c", { input: 12000, output: 600, class: 2 });
    expect(log.after(0).map((r) => r.n)).toEqual([2, 3]);
    expect(log.after(2)).toEqual([
      {
        n: 3,
        at: "2026-12-13T00:00:03.000Z",
        spec_id: "c",
        class: 2,
        input_tokens: 12000,
        output_tokens: 600,
      },
    ]);
    expect(log.after(3)).toEqual([]);
  });
});

describe("the fake server's admit hook", () => {
  test("a refused request gets the 429 at once, before the delay, with retry-after", async () => {
    const { now } = clock();
    const bucket = bucketFrom("60:-:-:1", now);
    let asked = 0;
    const server = startFakeAnthropicServer(textReply("ok"), {
      latencyMs: () => {
        asked += 1;
        return 0;
      },
      admit: () => {
        const refused = bucket?.take(cost());
        return refused ? rateLimitResponse(refused.retryAfterSec) : undefined;
      },
    });
    try {
      const send = () =>
        fetch(`${server.url}/v1/messages`, {
          method: "POST",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ model: "claude-sonnet-5", messages: [] }),
        });
      expect((await send()).status).toBe(200);
      const refused = await send();
      expect(refused.status).toBe(429);
      expect(refused.headers.get("retry-after")).toBe("1");
      expect(await refused.json()).toMatchObject({
        type: "error",
        error: { type: "rate_limit_error" },
      });
      expect(asked).toBe(1);
    } finally {
      server.stop();
    }
  });
});

import { describe, expect, setSystemTime, test } from "bun:test";
import { ApiError, unwrap } from "@werft-ai/client";
import fc from "fast-check";
import { apiError, json, me } from "../test-support/fake-api.ts";
import { createApiClient } from "./client.ts";
import {
  KEY_SERVICE_UNUSABLE,
  READ_RETRY_DELAYS_MS,
  retriedByClient,
  worthAsking,
} from "./retry.ts";

const DELAYS = [1, 1, 1];

/** A server that gives each answer in turn, then the last one again. */
function server(...answers: (() => Response)[]) {
  const methods: string[] = [];
  const fetch = (async (request: Request) => {
    methods.push(request.method);
    const answer = answers[Math.min(methods.length, answers.length) - 1];
    if (!answer) throw new Error("no answer");
    return answer();
  }) as typeof globalThis.fetch;
  const client = createApiClient({
    baseUrl: "https://console.test",
    fetch,
    readRetryDelaysMs: DELAYS,
  });
  return { client, methods };
}

const gateway = (status: number) => () =>
  new Response("<html>Bad Gateway</html>", {
    status,
    headers: { "content-type": "text/html" },
  });
const dropped = () => {
  throw new TypeError("Failed to fetch");
};
const ok = () => json(200, me());

// The seed and replay of @werft-ai/testkit/property, which apps/web does not
// depend on: PROPERTY_SEED and PROPERTY_PATH replay a printed failure.
function propertyParameters<Ts>(examples: Ts[], runs: number) {
  const seed = process.env.PROPERTY_SEED || "20261203";
  const path = process.env.PROPERTY_PATH || undefined;
  if (!/^-?\d+$/.test(seed) || !Number.isSafeInteger(Number(seed)))
    throw new Error(`PROPERTY_SEED is not an integer: ${seed}`);
  if (path !== undefined && !process.env.PROPERTY_SEED)
    throw new Error(
      "PROPERTY_PATH replays a failure only with its PROPERTY_SEED",
    );
  return {
    seed: Number(seed),
    ...(path === undefined ? {} : { path }),
    examples,
    numRuns: runs + examples.length,
  };
}

const METHODS = ["GET", "HEAD", "POST", "PUT", "PATCH", "DELETE"] as const;
type Method = (typeof METHODS)[number];
type Answer =
  | { kind: "gateway"; status: 502 | 503 | 504; retryAfter: boolean }
  | { kind: "dropped" }
  | { kind: "ok" }
  | { kind: "status"; status: number };
const gatewayAnswer = (status: 502 | 503 | 504): Answer => ({
  kind: "gateway",
  status,
  retryAfter: false,
});
const answerArbitrary: fc.Arbitrary<Answer> = fc.oneof(
  {
    weight: 4,
    arbitrary: fc.record({
      kind: fc.constant("gateway" as const),
      status: fc.constantFrom(502 as const, 503 as const, 504 as const),
      retryAfter: fc.oneof(
        { weight: 3, arbitrary: fc.constant(false) },
        { weight: 1, arbitrary: fc.constant(true) },
      ),
    }),
  },
  { weight: 3, arbitrary: fc.constant({ kind: "dropped" as const }) },
  { weight: 1, arbitrary: fc.constant({ kind: "ok" as const }) },
  {
    weight: 1,
    arbitrary: fc.record({
      kind: fc.constant("status" as const),
      status: fc.constantFrom(400, 401, 403, 404, 409, 429, 500, 501, 505),
    }),
  },
);

function respond(answer: Answer, method: Method): () => Response {
  switch (answer.kind) {
    case "gateway":
      return () =>
        new Response("<html>Bad Gateway</html>", {
          status: answer.status,
          headers: {
            "content-type": "text/html",
            ...(answer.retryAfter ? { "retry-after": "60" } : {}),
          },
        });
    case "dropped":
      return dropped;
    case "ok":
      return method === "HEAD" ? () => new Response(null) : ok;
    case "status":
      return gateway(answer.status);
  }
}

/** The asks the client makes, the server giving its last answer again. */
function expectedAsks(method: Method, answers: Answer[]) {
  const safe = method === "GET" || method === "HEAD";
  // One without a code of Werft's.
  const front = (status: number) => status === 429 || status >= 500;
  let asks = 0;
  let answer: Answer;
  for (;;) {
    answer = answers[Math.min(asks, answers.length - 1)] as Answer;
    asks++;
    const again =
      answer.kind === "dropped" ||
      (answer.kind === "gateway" && !answer.retryAfter) ||
      (answer.kind === "status" && front(answer.status));
    if (!safe || !again || asks > DELAYS.length) break;
  }
  const outcome =
    answer.kind === "ok"
      ? { status: 200, body: me() }
      : answer.kind === "dropped"
        ? { status: 0, code: "NETWORK_ERROR" }
        : {
            status: answer.status,
            code: answer.kind === "gateway" ? "BACKEND_UNAVAILABLE" : "UNKNOWN",
          };
  return { asks, outcome };
}

describe("an answer that names the key service", () => {
  const refusal = async (details: unknown, status = 503) => {
    const { client } = server(() =>
      apiError(status, "BACKEND_UNAVAILABLE", "said", false, details),
    );
    const error = await unwrap(client.POST("/v1/auth/logout")).then(
      () => null,
      (thrown: unknown) => thrown,
    );
    if (!(error instanceof ApiError)) throw new Error("no refusal");
    return error;
  };

  test("reads as a code of its own and keeps the rest of the answer", async () => {
    const details = { reason_code: "key_service" };
    expect(await refusal(details)).toMatchObject({
      status: 503,
      code: KEY_SERVICE_UNUSABLE,
      message: "said",
      retryable: false,
      requestId: "req-1",
      details,
    });
  });

  test.each([[{ reason_code: "secret_store_off" }], [{}], [null]])(
    "any other cause keeps the API's code: %p",
    async (details) => {
      expect((await refusal(details)).code).toBe("BACKEND_UNAVAILABLE");
    },
  );
});

describe("asking again after a gateway failure", () => {
  test("the default waits are short and few", () => {
    expect(READ_RETRY_DELAYS_MS.length).toBeLessThanOrEqual(3);
    expect(READ_RETRY_DELAYS_MS.reduce((a, b) => a + b, 0)).toBeLessThan(5_000);
  });

  test("a GET or HEAD is asked again only after a 5xx or 429 without a code or a Retry-After, or a dropped connection, once per wait; any other method is sent once", async () => {
    const examples: [Method, Answer[]][] = [
      ...([502, 503, 504] as const).map((status): [Method, Answer[]] => [
        "GET",
        [gatewayAnswer(status), gatewayAnswer(status), { kind: "ok" }],
      ]),
      ["GET", [{ kind: "dropped" }, { kind: "ok" }]],
      ["HEAD", [gatewayAnswer(502), { kind: "ok" }]],
      ...[500, 429, 520, 404].map((status): [Method, Answer[]] => [
        "GET",
        [{ kind: "status", status }, { kind: "ok" }],
      ]),
      ...(["POST", "PUT", "PATCH", "DELETE"] as const).flatMap(
        (method): [Method, Answer[]][] => [
          [method, [gatewayAnswer(502), { kind: "ok" }]],
          [method, [{ kind: "dropped" }, { kind: "ok" }]],
          [method, [{ kind: "status", status: 429 }, { kind: "ok" }]],
        ],
      ),
    ];
    await fc.assert(
      fc.asyncProperty(
        fc.constantFrom(...METHODS),
        fc.array(answerArbitrary, { minLength: 1, maxLength: 6 }),
        async (method, answers) => {
          const { client, methods } = server(
            ...answers.map((answer) => respond(answer, method)),
          );
          const outcome = await unwrap(
            client.request(
              method.toLowerCase() as "get",
              "/v1/auth/me" as never,
            ),
          ).then(
            (body: unknown) => ({ status: 200, body }),
            (error) => ({ status: error.status, code: error.code }),
          );
          const expected = expectedAsks(method, answers);
          expect(methods).toEqual(Array(expected.asks).fill(method));
          // A HEAD answer has no body to carry an error code.
          if (method === "HEAD")
            expect(outcome.status).toBe(expected.outcome.status);
          else expect(outcome).toEqual(expected.outcome);
        },
      ),
      propertyParameters(examples, 100),
    );
  });

  test("a GET that keeps failing stops after the last wait and says the server is unavailable", async () => {
    const { client, methods } = server(gateway(502));
    const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
    expect(methods).toHaveLength(DELAYS.length + 1);
    expect(error).toMatchObject({
      status: 502,
      code: "BACKEND_UNAVAILABLE",
      retryable: true,
    });
  });

  test("a GET whose connection keeps dropping ends as a NETWORK_ERROR", async () => {
    const { client, methods } = server(dropped);
    const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
    expect(methods).toHaveLength(DELAYS.length + 1);
    expect(error).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
  });

  test.each([
    [500, "INTERNAL_ERROR"],
    [429, "RATE_LIMITED"],
    [403, "FORBIDDEN"],
  ])("a %i with the API's code %s is shown at once", async (status, code) => {
    const { client, methods } = server(
      () => apiError(status, code, "said", false),
      ok,
    );
    const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
    expect(methods).toEqual(["GET"]);
    expect(error).toMatchObject({ status, code });
  });

  test("a read that a 429 without a code told to wait waits for as long", async () => {
    const limited = (seconds: string) => () =>
      new Response("slow down", {
        status: 429,
        headers: { "retry-after": seconds },
      });
    const { client, methods } = server(limited("4"), ok);
    const started = Date.now();
    expect(await unwrap(client.GET("/v1/auth/me"))).toEqual(me());
    expect(methods).toEqual(["GET", "GET"]);
    expect(Date.now() - started).toBeGreaterThanOrEqual(3_950);

    const long = server(limited("61"), ok);
    const error = await unwrap(long.client.GET("/v1/auth/me")).catch((e) => e);
    expect(long.methods).toEqual(["GET"]);
    expect(error).toMatchObject({ status: 429, retryAfterMs: 61_000 });
  }, 10_000);

  test("reads that fail together are not asked again together", async () => {
    const asked: number[] = [];
    const began = performance.now();
    const client = createApiClient({
      baseUrl: "https://console.test",
      fetch: (async () => {
        asked.push(performance.now() - began);
        return asked.length <= 12 ? gateway(500)() : ok();
      }) as unknown as typeof globalThis.fetch,
      readRetryDelaysMs: [200],
    });
    await Promise.all(
      Array.from({ length: 12 }, () => unwrap(client.GET("/v1/auth/me"))),
    );
    const again = asked.slice(12);
    expect(again).toHaveLength(12);
    expect(Math.min(...again)).toBeGreaterThanOrEqual(195);
    expect(Math.max(...again) - Math.min(...again)).toBeGreaterThan(40);
  });

  test("an empty gateway answer says the server is unavailable too", async () => {
    const { client } = server(
      () =>
        new Response(null, {
          status: 503,
          headers: { "content-length": "0" },
        }),
    );
    const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
    expect(error).toMatchObject({ status: 503, code: "BACKEND_UNAVAILABLE" });
  });

  test("an answer asking for longer than the client waits is left to the caller", async () => {
    const { client, methods } = server(
      () =>
        new Response("busy", { status: 503, headers: { "retry-after": "60" } }),
      ok,
    );
    const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
    expect(methods).toEqual(["GET"]);
    expect(error).toMatchObject({
      code: "BACKEND_UNAVAILABLE",
      retryAfterMs: 60000,
    });
  });

  describe("an answer with a short Retry-After", () => {
    const busy = (retryAfter: string) => () =>
      new Response(
        JSON.stringify({
          error: {
            code: "BACKEND_UNAVAILABLE",
            message: "busy",
            retryable: true,
          },
        }),
        {
          status: 503,
          headers: {
            "content-type": "application/json",
            "retry-after": retryAfter,
          },
        },
      );

    /** Records the key and body of every ask; the server answers in turn. */
    function keyedServer(...answers: (() => Response)[]) {
      const seen: { key: string | null; body: string }[] = [];
      const fetch = (async (request: Request) => {
        seen.push({
          key: request.headers.get("idempotency-key"),
          body: await request.text(),
        });
        return (
          answers[Math.min(seen.length, answers.length) - 1] as () => Response
        )();
      }) as typeof globalThis.fetch;
      const client = createApiClient({
        baseUrl: "https://console.test",
        fetch,
        readRetryDelaysMs: DELAYS,
      });
      return { client, seen };
    }
    const post = (
      client: ReturnType<typeof createApiClient>,
      headers: Record<string, string>,
    ): Promise<unknown> =>
      unwrap(
        client.request(
          "post",
          "/v1/auth/me" as never,
          {
            headers,
            body: { text: "hello" },
          } as never,
        ),
      );

    test("is waited out and the read then succeeds with no error", async () => {
      const { client, methods } = server(busy("1"), ok);
      const started = Date.now();
      const body = await unwrap(client.GET("/v1/auth/me"));
      expect(body).toEqual(me());
      expect(methods).toEqual(["GET", "GET"]);
      expect(Date.now() - started).toBeGreaterThanOrEqual(950);
    });

    test("is not asked again for a write without an Idempotency-Key", async () => {
      const { client, seen } = keyedServer(busy("0"), () => json(200, me()));
      const error = await post(client, {}).catch((e) => e);
      expect(seen).toHaveLength(1);
      expect(error).toMatchObject({ status: 503, code: "BACKEND_UNAVAILABLE" });
    });

    test("stops after the third ask again and gives the same error as before", async () => {
      const { client, methods } = server(busy("0"));
      const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
      expect(methods).toHaveLength(DELAYS.length + 1);
      expect(error).toMatchObject({
        status: 503,
        code: "BACKEND_UNAVAILABLE",
        retryable: true,
        retryAfterMs: 0,
      });
    });

    test("of 3 seconds is waited out, of more is left to the caller", async () => {
      const waited = server(busy("3"), ok);
      expect(await unwrap(waited.client.GET("/v1/auth/me"))).toEqual(me());
      expect(waited.methods).toEqual(["GET", "GET"]);
      for (const seconds of ["4", "3.001"]) {
        const { client, methods } = server(busy(seconds), ok);
        const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
        expect(methods).toEqual(["GET"]);
        expect(error).toMatchObject({
          status: 503,
          code: "BACKEND_UNAVAILABLE",
        });
      }
    }, 10_000);

    describe("as an HTTP date", () => {
      const NOW = new Date("2026-12-16T00:00:00Z");
      const after = (seconds: number) =>
        busy(new Date(NOW.getTime() + seconds * 1_000).toUTCString());
      const get = async (answer: () => Response) => {
        setSystemTime(NOW);
        try {
          const { client, methods } = server(answer, ok);
          await unwrap(client.GET("/v1/auth/me")).catch(() => {});
          return methods;
        } finally {
          setSystemTime();
        }
      };

      test("an hour away is left to the caller", async () => {
        expect(await get(after(3_600))).toEqual(["GET"]);
      });

      test("2 seconds away is waited out", async () => {
        expect(await get(after(2))).toEqual(["GET", "GET"]);
      });

      test("that cannot be read is left to the caller", async () => {
        expect(await get(busy("soon"))).toEqual(["GET"]);
        expect(await get(busy("-1"))).toEqual(["GET"]);
      });
    });

    test("is not asked again for a write with an empty Idempotency-Key", async () => {
      const { client, seen } = keyedServer(busy("0"), ok);
      await post(client, { "Idempotency-Key": "" }).catch(() => {});
      expect(seen).toHaveLength(1);
    });

    test("is not asked again for a write with an Idempotency-Key when there is no Retry-After", async () => {
      const { client, seen } = keyedServer(gateway(503), ok);
      const error = await post(client, { "Idempotency-Key": "key-1" }).catch(
        (e) => e,
      );
      expect(seen).toHaveLength(1);
      expect(error).toMatchObject({ status: 503, code: "BACKEND_UNAVAILABLE" });
    });

    test("is not asked again for a write with an Idempotency-Key whose connection dropped", async () => {
      const { client, seen } = keyedServer(dropped, ok);
      const error = await post(client, { "Idempotency-Key": "key-1" }).catch(
        (e) => e,
      );
      expect(seen).toHaveLength(1);
      expect(error).toMatchObject({ status: 0, code: "NETWORK_ERROR" });
    });

    test("sends a write again with the same Idempotency-Key and body", async () => {
      const { client, seen } = keyedServer(busy("0"), busy("0"), () =>
        json(200, me()),
      );
      const body = await post(client, { "Idempotency-Key": "key-1" });
      expect(body).toEqual(me());
      expect(seen).toEqual(
        Array(3).fill({
          key: "key-1",
          body: JSON.stringify({ text: "hello" }),
        }),
      );
    });
  });

  test("an event stream keeps its own reconnect", async () => {
    const { client, methods } = server(gateway(502), ok);
    await client.GET("/v1/auth/me", {
      headers: { accept: "text/event-stream" },
    });
    expect(methods).toEqual(["GET"]);
  });

  test("a query does not retry what the client already asked again", async () => {
    const { client } = server(gateway(504));
    const gatewayError = await unwrap(client.GET("/v1/auth/me")).catch(
      (e) => e,
    );
    const dropError = await unwrap(
      server(dropped).client.GET("/v1/auth/me"),
    ).catch((e) => e);
    expect(retriedByClient(gatewayError)).toBe(true);
    expect(retriedByClient(dropError)).toBe(true);
    // The answer came; only its body was cut off.
    const cut = () =>
      new Response(
        new ReadableStream({
          pull: (controller) => controller.error(new TypeError("cut")),
        }),
        { headers: { "content-type": "application/json" } },
      );
    const cutError = await unwrap(server(cut).client.GET("/v1/auth/me")).catch(
      (e) => e,
    );
    expect(cutError.code).toBe("NETWORK_ERROR");
    expect(retriedByClient(cutError)).toBe(false);
    const of = async (answer: () => Response) =>
      retriedByClient(
        await unwrap(server(answer).client.GET("/v1/auth/me")).catch((e) => e),
      );
    expect(await of(gateway(500))).toBe(true);
    expect(await of(gateway(429))).toBe(true);
    expect(await of(gateway(404))).toBe(false);
    expect(await of(() => apiError(500, "INTERNAL_ERROR", "down", true))).toBe(
      false,
    );
  });

  test("an answer the API wrote keeps its code", async () => {
    const { client } = server(() =>
      apiError(503, "RATE_LIMITED", "slow down", true),
    );
    const error = await unwrap(client.GET("/v1/auth/me")).catch((e) => e);
    expect(error).toMatchObject({ status: 503, code: "RATE_LIMITED" });
  });

  test("a read already cancelled is not sent at all", async () => {
    const { client, methods } = server(ok);
    const stop = new AbortController();
    stop.abort();
    const error = await unwrap(
      client.GET("/v1/auth/me", { signal: stop.signal }),
    ).catch((e) => e);
    expect(methods).toEqual([]);
    expect(error).toBeDefined();
  });

  test("a query does not ask a refusal again, and stops after three", () => {
    const refused = (
      status: number,
      code: "UNAUTHORIZED" | "FORBIDDEN" | "NOT_FOUND",
    ) => new ApiError(status, code, "no");
    for (const error of [
      refused(401, "UNAUTHORIZED"),
      refused(403, "FORBIDDEN"),
      refused(404, "NOT_FOUND"),
      new ApiError(503, "BACKEND_UNAVAILABLE", "down"),
    ])
      expect(worthAsking(0, error)).toBe(false);
    const failed = new ApiError(500, "INTERNAL_ERROR", "down");
    expect(worthAsking(0, failed)).toBe(true);
    expect(worthAsking(2, failed)).toBe(true);
    expect(worthAsking(3, failed)).toBe(false);
  });

  test("a read cancelled while waiting is not asked again", async () => {
    const methods: string[] = [];
    const client = createApiClient({
      baseUrl: "https://console.test",
      fetch: (async () => {
        methods.push("GET");
        return gateway(502)();
      }) as unknown as typeof globalThis.fetch,
      readRetryDelaysMs: [50, 50],
    });
    const stop = new AbortController();
    const call = unwrap(client.GET("/v1/auth/me", { signal: stop.signal }));
    await Bun.sleep(10);
    stop.abort();
    await call.catch(() => {});
    await Bun.sleep(120);
    expect(methods).toEqual(["GET"]);
  });
});

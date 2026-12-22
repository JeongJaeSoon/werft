import { afterEach, beforeEach, describe, expect, spyOn, test } from "bun:test";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  type ConversationRuntimeId,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { isRetryable, WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { PERMANENT_POLL_EXIT_DELAY_MS } from "./conversation-host.ts";
import {
  leaveRuntimeBearer,
  obtainRuntimeBearer,
  type RuntimeBearer,
} from "./enrollment.ts";
import { type FetchLike, HttpConversationTurnSource } from "./turn-source.ts";

const newRuntimeId = (): ConversationRuntimeId =>
  conversationRuntimeIdSchema.parse(crypto.randomUUID());
// A value made as the test runs: never one written in the file.
const secret = () => crypto.randomUUID() + crypto.randomUUID();

/** A fetch handler over a Unix socket, with node:http (no new Bun.serve fake). */
async function serveUnix(options: {
  unix: string;
  fetch(request: Request): Promise<Response>;
}): Promise<{ stop(force?: boolean): Promise<void> }> {
  const server = createServer(async (incoming, outgoing) => {
    const chunks: Buffer[] = [];
    for await (const chunk of incoming) chunks.push(chunk as Buffer);
    const answer = await options.fetch(
      new Request(`http://enroll${incoming.url ?? "/"}`, {
        method: incoming.method ?? "POST",
        headers: incoming.headers as Record<string, string>,
        body: chunks.length > 0 ? Buffer.concat(chunks) : null,
      }),
    );
    outgoing.writeHead(answer.status, Object.fromEntries(answer.headers));
    outgoing.end(await answer.text());
  });
  await new Promise<void>((resolve) => server.listen(options.unix, resolve));
  return {
    stop: () =>
      new Promise<void>((resolve) => {
        server.close(() => resolve());
        server.closeAllConnections();
      }),
  };
}

function errorBody(
  status: number,
  code: string,
  details: unknown = null,
  retryable = false,
) {
  return new Response(
    JSON.stringify({
      error: {
        code,
        message: "refused",
        retryable,
        request_id: "req-1",
        details,
      },
    }),
    { status, headers: { "content-type": "application/json" } },
  );
}

function enrolledBody(minted: string) {
  return new Response(
    JSON.stringify({
      token: minted,
      token_id: crypto.randomUUID(),
      seat: "runtime-pod-1",
    }),
    { status: 200, headers: { "content-type": "application/json" } },
  );
}

const refusedBody = () =>
  errorBody(401, "UNAUTHORIZED", {
    reason_code: CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  });

type Seen = { url: string; init: Record<string, unknown> };

function logs() {
  const events: Array<{ level: string; event: string }> = [];
  // Every line with its fields: what a log sink would be handed.
  const lines: Array<{
    level: string;
    event: string;
    fields: Record<string, unknown> | undefined;
  }> = [];
  const write =
    (level: string) => (event: string, fields?: Record<string, unknown>) => {
      events.push({ level, event });
      lines.push({ level, event, fields });
    };
  return {
    events,
    lines,
    written: () => JSON.stringify(lines),
    logger: {
      info: write("info"),
      warn: write("warn"),
      error: write("error"),
    },
  };
}

let dir: string;
beforeEach(async () => {
  dir = await mkdtemp(join(tmpdir(), "enrollment-"));
});
afterEach(() => rm(dir, { recursive: true, force: true }));

function obtain(
  options: Partial<Parameters<typeof obtainRuntimeBearer>[0]> & {
    answers?: Array<Response | Error>;
    seen?: Seen[];
    /** Leave both waits to their defaults instead of none. */
    defaultWaits?: boolean;
  } = {},
) {
  const { answers = [], seen = [], defaultWaits = false, ...rest } = options;
  const log = logs();
  const fetch: FetchLike = async (url, init) => {
    seen.push({ url, init: init as Record<string, unknown> });
    const next = answers.shift();
    if (next === undefined) throw new Error("no answer scripted");
    if (next instanceof Error) throw next;
    return next;
  };
  return {
    log,
    seen,
    // However it ends, no line it logged, fields included, holds the bearer
    // it got, the environment's, or the Pod's service account token.
    run: async () => {
      const options = {
        gatewayUrl: "http://api:3200/",
        runtimeId: newRuntimeId(),
        seat: "runtime-pod-1",
        envToken: undefined,
        requestTimeoutMs: 5_000,
        logger: log.logger,
        tokenFile: join(dir, "absent-token"),
        socketPath: join(dir, "absent.sock"),
        retryMs: 0,
        refusedExitDelayMs: 0,
        fetch,
        ...rest,
      };
      if (defaultWaits) {
        delete (options as { retryMs?: number }).retryMs;
        delete (options as { refusedExitDelayMs?: number }).refusedExitDelayMs;
      }
      const held: Array<string | undefined> = [
        options.envToken,
        await readFile(options.tokenFile, "utf8").then(
          (text) => text.trim(),
          () => undefined,
        ),
      ];
      try {
        const got = await obtainRuntimeBearer(options);
        held.push(got.token);
        return got;
      } finally {
        for (const value of held) {
          if (value) expect(log.written()).not.toContain(value);
        }
      }
    },
  };
}

describe("obtainRuntimeBearer: the Kubernetes door", () => {
  test("asks the gateway with the Pod's service account token as the bearer and keeps the answer", async () => {
    const serviceAccount = secret();
    const minted = secret();
    const tokenFile = join(dir, "token");
    await writeFile(tokenFile, `${serviceAccount}\n`);
    const runtimeId = newRuntimeId();
    const t = obtain({ tokenFile, runtimeId, answers: [enrolledBody(minted)] });
    expect(await t.run()).toEqual({ token: minted, enrolled: true });
    expect(t.seen).toHaveLength(1);
    expect(t.seen[0]?.url).toBe(
      "http://api:3200/internal/conversation-runtime/enroll",
    );
    const init = t.seen[0]?.init as {
      headers: Record<string, string>;
      body: string;
    };
    expect(init.headers.authorization).toBe(`Bearer ${serviceAccount}`);
    expect(JSON.parse(init.body)).toEqual({
      runtime_id: runtimeId,
      seat: "runtime-pod-1",
    });
    expect(JSON.stringify(t.log.events)).not.toContain(minted);
  });

  test("goes by the service account token when the socket is mounted too", async () => {
    const tokenFile = join(dir, "token");
    await writeFile(tokenFile, secret());
    const socketPath = join(dir, "enroll.sock");
    await writeFile(socketPath, "");
    const t = obtain({
      tokenFile,
      socketPath,
      answers: [enrolledBody(secret())],
    });
    await t.run();
    expect(t.seen[0]?.url).toStartWith("http://api:3200/");
    expect(t.seen[0]?.init.unix).toBeUndefined();
  });
});

describe("obtainRuntimeBearer: the socket door", () => {
  test("enrols through the Unix socket alone, with no bearer, saying its own seat", async () => {
    const socketPath = join(dir, "enroll.sock");
    const minted = secret();
    const received: Array<{
      path: string;
      authorization: string | null;
      body: unknown;
    }> = [];
    const server = await serveUnix({
      unix: socketPath,
      async fetch(request) {
        received.push({
          path: new URL(request.url).pathname,
          authorization: request.headers.get("authorization"),
          body: await request.json(),
        });
        return enrolledBody(minted);
      },
    });
    try {
      const log = logs();
      const runtimeId = newRuntimeId();
      const bearer = await obtainRuntimeBearer({
        gatewayUrl: "http://unreachable.invalid:3200",
        runtimeId,
        seat: "3f2a9c1d7b44",
        envToken: undefined,
        requestTimeoutMs: 5_000,
        logger: log.logger,
        tokenFile: join(dir, "absent-token"),
        socketPath,
      });
      expect(bearer).toEqual({ token: minted, enrolled: true });
      expect(received).toEqual([
        {
          path: "/internal/conversation-runtime/enroll",
          authorization: null,
          body: { runtime_id: runtimeId, seat: "3f2a9c1d7b44" },
        },
      ]);
      expect(log.written()).not.toContain(bearer.token);
    } finally {
      await server.stop(true);
    }
  });
});

describe("obtainRuntimeBearer: what the control host answers", () => {
  const door = async () => {
    const tokenFile = join(dir, "token");
    await writeFile(tokenFile, secret());
    return tokenFile;
  };

  test("an enrolment judged and refused ends the process after the delay, whatever bearer the environment holds", async () => {
    const t = obtain({
      tokenFile: await door(),
      envToken: secret(),
      answers: [refusedBody()],
    });
    const failure = await t.run().catch((error: unknown) => error);
    expect(failure).toBeInstanceOf(WorkerGatewayRequestError);
    expect((failure as WorkerGatewayRequestError).status).toBe(401);
    expect(isRetryable(failure)).toBe(false);
    expect(t.seen).toHaveLength(1);
    expect(t.log.events.map(({ event }) => event)).toEqual([
      "conversation_runtime.enrollment_refused",
    ]);
  });

  test("a refusal that is not the control host's judgment falls back to the environment's bearer, once, with a warning", async () => {
    const fromEnvironment = secret();
    const t = obtain({
      tokenFile: await door(),
      envToken: fromEnvironment,
      answers: [errorBody(404, "NOT_FOUND")],
    });
    expect(await t.run()).toEqual({ token: fromEnvironment, enrolled: false });
    expect(t.seen).toHaveLength(1);
    expect(t.log.events).toEqual([
      { level: "warn", event: "conversation_runtime.enrollment_not_offered" },
    ]);
  });

  test("an old control host's bare 401 is no judgment either", async () => {
    const fromEnvironment = secret();
    const t = obtain({
      tokenFile: await door(),
      envToken: fromEnvironment,
      answers: [errorBody(401, "UNAUTHORIZED")],
    });
    expect(await t.run()).toEqual({ token: fromEnvironment, enrolled: false });
  });

  test("with no bearer in the environment it keeps asking an old control host until one enrols it", async () => {
    const bearer = secret();
    const t = obtain({
      tokenFile: await door(),
      answers: [errorBody(404, "NOT_FOUND"), enrolledBody(bearer)],
    });
    expect(await t.run()).toEqual({ token: bearer, enrolled: true });
    expect(t.seen).toHaveLength(2);
  });

  test("an outage or a control host not ready is asked again until it answers", async () => {
    const minted = secret();
    const t = obtain({
      tokenFile: await door(),
      envToken: secret(),
      answers: [
        new Error("connection refused"),
        errorBody(503, "NOT_READY", null, true),
        enrolledBody(minted),
      ],
    });
    expect(await t.run()).toEqual({ token: minted, enrolled: true });
    expect(t.seen).toHaveLength(3);
  });

  describe("the waits it keeps when none is given", () => {
    let slept: number[];
    let sleep: ReturnType<typeof spyOn>;
    beforeEach(() => {
      slept = [];
      sleep = spyOn(Bun, "sleep").mockImplementation((async (ms: number) => {
        slept.push(ms);
      }) as typeof Bun.sleep);
    });
    afterEach(() => sleep.mockRestore());

    test("an outage is asked again every 2 seconds", async () => {
      const t = obtain({
        tokenFile: await door(),
        defaultWaits: true,
        answers: [
          new Error("connection refused"),
          errorBody(503, "NOT_READY", null, true),
          enrolledBody(secret()),
        ],
      });
      await t.run();
      expect(slept).toEqual([2_000, 2_000]);
    });

    test("a judged refusal waits out the permanent-error delay before it ends", async () => {
      const t = obtain({
        tokenFile: await door(),
        defaultWaits: true,
        answers: [refusedBody()],
      });
      await t.run().catch(() => undefined);
      expect(slept).toEqual([PERMANENT_POLL_EXIT_DELAY_MS]);
      expect(PERMANENT_POLL_EXIT_DELAY_MS).toBe(30_000);
    });
  });
});

describe("obtainRuntimeBearer: no door mounted", () => {
  test("the environment's bearer is the one, and nothing is asked", async () => {
    const fromEnvironment = secret();
    const t = obtain({ envToken: fromEnvironment });
    expect(await t.run()).toEqual({ token: fromEnvironment, enrolled: false });
    expect(t.seen).toEqual([]);
  });

  test("with none either, the process ends naming the variable", async () => {
    await expect(obtain().run()).rejects.toThrow("CONVERSATION_RUNTIME_TOKEN");
  });
});

describe("leaveRuntimeBearer", () => {
  const source = () => {
    const calls: string[] = [];
    return {
      calls,
      leave: async () => {
        calls.push("leave");
      },
    };
  };

  test("gives an enrolled bearer back", async () => {
    const s = source();
    const bearer: RuntimeBearer = { token: secret(), enrolled: true };
    await leaveRuntimeBearer(bearer, s, logs().logger);
    expect(s.calls).toEqual(["leave"]);
  });

  test("leaves the operator's bearer alone", async () => {
    const s = source();
    const bearer: RuntimeBearer = { token: secret(), enrolled: false };
    await leaveRuntimeBearer(bearer, s, logs().logger);
    expect(s.calls).toEqual([]);
  });

  test("a leave that failed is logged and does not end the stop with an error", async () => {
    const log = logs();
    const held = secret();
    await leaveRuntimeBearer(
      { token: held, enrolled: true },
      {
        leave: async () => {
          throw new Error("no route");
        },
      },
      log.logger,
    );
    expect(log.events).toEqual([
      { level: "warn", event: "conversation_runtime.leave_failed" },
    ]);
    expect(log.written()).not.toContain(held);
  });
});

describe("HttpConversationTurnSource.leave", () => {
  test("posts the runtime's id to /leave under its bearer", async () => {
    const seen: Seen[] = [];
    const bearer = secret();
    const runtimeId = newRuntimeId();
    const source = new HttpConversationTurnSource({
      baseUrl: "http://api:3200",
      token: bearer,
      runtimeId,
      waitMs: 0,
      requestTimeoutMs: 5_000,
      fetch: async (url, init) => {
        seen.push({ url, init: init as Record<string, unknown> });
        return new Response(JSON.stringify({ left: true }), { status: 200 });
      },
    });
    await source.leave();
    expect(seen[0]?.url).toBe(
      "http://api:3200/internal/conversation-runtime/leave",
    );
    expect(
      (seen[0]?.init.headers as Record<string, string>).authorization,
    ).toBe(`Bearer ${bearer}`);
    expect(JSON.parse(seen[0]?.init.body as string)).toEqual({
      runtime_id: runtimeId,
    });
  });
});

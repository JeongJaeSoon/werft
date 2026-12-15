import { afterEach, describe, expect, test } from "bun:test";
import { mkdir, mkdtemp, rm, writeFile } from "node:fs/promises";
import { hostname, tmpdir } from "node:os";
import { join } from "node:path";
import {
  CONVERSATION_RUNTIME_ENROLLMENT_REFUSED,
  type ConversationRuntimeId,
  conversationRuntimeIdSchema,
} from "@werft-ai/contracts";
import { WorkerGatewayRequestError } from "@werft-ai/runtime-core";
import { createConsoleLogger } from "../console-logger.ts";
import { type EnrollInput, leave, runtimeBearer } from "./enrollment.ts";
import { main } from "./main.ts";

type Seen = {
  path: string;
  authorization: string | null;
  body: Record<string, unknown>;
};

const cleanups: Array<() => Promise<void> | void> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function scratch() {
  const dir = await mkdtemp(join(tmpdir(), "runtime-enroll-"));
  cleanups.push(() => rm(dir, { recursive: true, force: true }));
  return {
    dir,
    paths: {
      socket: join(dir, "enroll.sock"),
      serviceAccountToken: join(dir, "token"),
    },
  };
}

function errorBody(
  code: string,
  status: number,
  options: { retryable?: boolean; details?: unknown } = {},
) {
  return Response.json(
    {
      error: {
        code,
        message: "refused",
        retryable: options.retryable ?? false,
        request_id: crypto.randomUUID(),
        details: options.details ?? null,
      },
    },
    { status },
  );
}

/** How the API refuses an enrollment it judged, whatever the reason. */
const judgedRefusal = () =>
  errorBody("UNAUTHORIZED", 401, {
    details: { reason_code: CONVERSATION_RUNTIME_ENROLLMENT_REFUSED },
  });

/** One server answering every path by the handler; records each request. */
function serve(
  where: { unix: string } | { port: 0 },
  answer: (seen: Seen) => Response | Promise<Response>,
) {
  const seen: Seen[] = [];
  const server = Bun.serve({
    ...where,
    fetch: async (request) => {
      const entry = {
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        body: (await request.json().catch(() => ({}))) as Record<
          string,
          unknown
        >,
      };
      seen.push(entry);
      return answer(entry);
    },
  });
  cleanups.push(() => server.stop(true));
  return { seen, url: `http://127.0.0.1:${server.port}` };
}

function enrolled() {
  return Response.json({
    token: `wrt_${crypto.randomUUID()}`,
    token_id: crypto.randomUUID(),
    seat: hostname(),
  });
}

function input(
  over: Partial<EnrollInput> & Pick<EnrollInput, "paths" | "gatewayUrl">,
) {
  const lines: string[] = [];
  return {
    lines,
    input: {
      runtimeId: conversationRuntimeIdSchema.parse(crypto.randomUUID()),
      envToken: undefined,
      requestTimeoutMs: 5_000,
      logger: createConsoleLogger({ write: (line) => lines.push(line) }),
      retryMs: 1,
      exitDelayMs: 0,
      ...over,
    } satisfies EnrollInput,
  };
}

const envToken = () => `wrt_${crypto.randomUUID()}`;

describe("runtimeBearer", () => {
  test("enrolls over the API's socket, before a token file, and names its own runtime and seat", async () => {
    const { paths } = await scratch();
    await writeFile(paths.serviceAccountToken, crypto.randomUUID());
    let answered = "";
    const socket = serve({ unix: paths.socket }, async () => {
      const response = enrolled();
      answered = ((await response.clone().json()) as { token: string }).token;
      return response;
    });
    const gateway = serve(
      { port: 0 },
      () => new Response(null, { status: 500 }),
    );
    const { input: enroll } = input({
      paths,
      gatewayUrl: gateway.url,
      envToken: envToken(),
    });

    const bearer = await runtimeBearer(enroll);

    expect(bearer).toMatchObject({ via: "socket", token: answered });
    expect(socket.seen).toEqual([
      {
        path: "/internal/conversation-runtime/enroll",
        authorization: null,
        body: { runtime_id: enroll.runtimeId, seat: hostname() },
      },
    ]);
    expect(gateway.seen).toEqual([]);
  });

  test("enrolls with the projected token, read from its file, at the API's internal listener", async () => {
    const { paths } = await scratch();
    const credential = crypto.randomUUID();
    await writeFile(paths.serviceAccountToken, `${credential}\n`);
    const gateway = serve({ port: 0 }, () => enrolled());
    const { input: enroll } = input({ paths, gatewayUrl: gateway.url });

    const bearer = await runtimeBearer(enroll);

    expect(bearer.via).toBe("kubernetes");
    expect(gateway.seen).toEqual([
      {
        path: "/internal/conversation-runtime/enroll",
        authorization: `Bearer ${credential}`,
        body: { runtime_id: enroll.runtimeId, seat: hostname() },
      },
    ]);
  });

  test.each(["socket", "kubernetes"] as const)(
    "a refusal the API judged is final over the %s, even with the shared bearer set",
    async (via) => {
      const { paths } = await scratch();
      let gatewayUrl = "http://127.0.0.1:1";
      if (via === "socket") {
        serve({ unix: paths.socket }, judgedRefusal);
      } else {
        await writeFile(paths.serviceAccountToken, crypto.randomUUID());
        gatewayUrl = serve({ port: 0 }, judgedRefusal).url;
      }
      const { input: enroll, lines } = input({
        paths,
        gatewayUrl,
        envToken: envToken(),
      });

      const error = await runtimeBearer(enroll).catch((caught) => caught);

      expect(error).toBeInstanceOf(WorkerGatewayRequestError);
      expect((error as WorkerGatewayRequestError).retryable).toBe(false);
      expect(lines.join("\n")).toContain("conversation_runtime.enroll_refused");
      expect(lines.join("\n")).not.toContain(enroll.envToken as string);
    },
  );

  test.each([
    ["an unknown path", 404, "NOT_FOUND"],
    ["a credential it does not know", 401, "UNAUTHORIZED"],
    ["a bearer that is no worker's", 403, "FORBIDDEN"],
    ["a body it cannot read", 403, null],
  ])(
    "an API without enrollment, answering %s, leaves the shared bearer",
    async (_, status, code) => {
      const { paths } = await scratch();
      await writeFile(paths.serviceAccountToken, crypto.randomUUID());
      const gateway = serve({ port: 0 }, () =>
        code === null
          ? new Response("no", { status })
          : errorBody(code, status),
      );
      const shared = envToken();
      const { input: enroll, lines } = input({
        paths,
        gatewayUrl: gateway.url,
        envToken: shared,
      });

      expect(await runtimeBearer(enroll)).toEqual({
        token: shared,
        via: "env",
      });
      expect(lines.join("\n")).toContain("conversation_runtime.not_enrolled");

      const error = await runtimeBearer({
        ...enroll,
        envToken: undefined,
      }).catch((caught) => caught);
      expect(error).toBeInstanceOf(WorkerGatewayRequestError);
    },
  );

  test("with no way to enroll, only the shared bearer starts it", async () => {
    const { paths } = await scratch();
    const shared = envToken();
    const { input: enroll } = input({
      paths,
      gatewayUrl: "http://127.0.0.1:1",
      envToken: shared,
    });
    expect(await runtimeBearer(enroll)).toEqual({ token: shared, via: "env" });
    expect(runtimeBearer({ ...enroll, envToken: undefined })).rejects.toThrow(
      "CONVERSATION_RUNTIME_TOKEN",
    );
  });

  test("asks again while the API cannot judge", async () => {
    const { paths } = await scratch();
    let calls = 0;
    serve({ unix: paths.socket }, () =>
      ++calls < 3
        ? errorBody("SERVICE_UNAVAILABLE", 503, { retryable: true })
        : enrolled(),
    );
    const { input: enroll } = input({
      paths,
      gatewayUrl: "http://127.0.0.1:1",
      envToken: envToken(),
    });
    expect((await runtimeBearer(enroll)).via).toBe("socket");
    expect(calls).toBe(3);
  });

  test("logs neither the bearer it got nor the token it enrolled with", async () => {
    const { paths } = await scratch();
    const credential = crypto.randomUUID();
    await writeFile(paths.serviceAccountToken, credential);
    let refuse = false;
    const gateway = serve({ port: 0 }, ({ path }) =>
      path.endsWith("/leave")
        ? Response.json({ left: true })
        : refuse
          ? judgedRefusal()
          : enrolled(),
    );
    const { input: enroll, lines } = input({ paths, gatewayUrl: gateway.url });
    const bearer = await runtimeBearer(enroll);
    await leave(bearer, enroll);
    refuse = true;
    await runtimeBearer(enroll).catch(() => undefined);

    const logged = lines.join("\n");
    expect(logged).toContain("conversation_runtime.enrolled");
    expect(logged).toContain("conversation_runtime.left");
    expect(logged).toContain("conversation_runtime.enroll_refused");
    expect(logged).not.toContain(bearer.token);
    expect(logged).not.toContain(credential);
  });
});

describe("leave", () => {
  test("gives back an enrolled bearer, and never the shared one", async () => {
    const gateway = serve({ port: 0 }, () => Response.json({ left: true }));
    const runtimeId: ConversationRuntimeId = conversationRuntimeIdSchema.parse(
      crypto.randomUUID(),
    );
    const common = {
      gatewayUrl: gateway.url,
      runtimeId,
      requestTimeoutMs: 5_000,
      logger: createConsoleLogger({ write: () => {} }),
    };
    const token = `wrt_${crypto.randomUUID()}`;

    await leave({ token: envToken(), via: "env" }, common);
    expect(gateway.seen).toEqual([]);

    await leave({ token, via: "socket", tokenId: crypto.randomUUID() }, common);
    expect(gateway.seen).toEqual([
      {
        path: "/internal/conversation-runtime/leave",
        authorization: `Bearer ${token}`,
        body: { runtime_id: runtimeId },
      },
    ]);
  });
});

describe("the runtime's start", () => {
  async function runtime() {
    const { dir, paths } = await scratch();
    await mkdir(join(dir, "topics"));
    const tokens: string[] = [];
    const socket = serve({ unix: paths.socket }, async () => {
      const response = enrolled();
      tokens.push(((await response.clone().json()) as { token: string }).token);
      return response;
    });
    const environment = {
      WORKER_EGRESS_CREDENTIAL_URL: "http://127.0.0.1:1",
      CONVERSATION_TOPICS_DIR: join(dir, "topics"),
      CONVERSATION_STATUS_FILE: join(dir, "status.json"),
      LOG_LEVEL: "error",
    };
    return { paths, tokens, socket, environment };
  }

  test("a runtime whose bearer was revoked ends, and the next start enrolls anew", async () => {
    const { paths, tokens, socket, environment } = await runtime();
    const gateway = serve({ port: 0 }, () =>
      // A bearer used under another runtime id is revoked; so is every poll after.
      errorBody("FORBIDDEN", 403),
    );
    const env = { ...environment, WORKER_GATEWAY_URL: gateway.url };

    for (let start = 0; start < 2; start++) {
      await expect(main(env, { paths, exitDelayMs: 0 })).rejects.toThrow(
        WorkerGatewayRequestError,
      );
    }

    expect(tokens).toHaveLength(2);
    expect(tokens[0]).not.toBe(tokens[1]);
    const ids = socket.seen.map(({ body }) => body.runtime_id);
    expect(new Set(ids).size).toBe(2);
    const polls = gateway.seen.filter(({ path }) =>
      path.endsWith("/next-turn"),
    );
    expect(polls.map(({ authorization }) => authorization)).toEqual(
      tokens.map((token) => `Bearer ${token}`),
    );
    expect(polls.map(({ body }) => body.runtime_id)).toEqual(ids);
    expect(gateway.seen.some(({ path }) => path.endsWith("/leave"))).toBe(
      false,
    );
  }, 30_000);

  test("a stopped runtime leaves with its own bearer once its loop is done", async () => {
    const { paths, tokens, environment } = await runtime();
    let polled: () => void = () => {};
    const firstPoll = new Promise<void>((resolve) => {
      polled = resolve;
    });
    const gateway = serve({ port: 0 }, async ({ path }) => {
      if (path.endsWith("/leave")) return Response.json({ left: true });
      if (path.endsWith("/heartbeat")) return Response.json({ lost: [] });
      polled();
      await Bun.sleep(50);
      return Response.json({ turn: null });
    });
    const running = main(
      { ...environment, WORKER_GATEWAY_URL: gateway.url },
      { paths, exitDelayMs: 0 },
    );
    await firstPoll;
    process.emit("SIGTERM");
    await running;

    const left = gateway.seen.filter(({ path }) => path.endsWith("/leave"));
    expect(left).toHaveLength(1);
    expect(left[0]?.authorization).toBe(`Bearer ${tokens[0]}`);
  }, 30_000);
});

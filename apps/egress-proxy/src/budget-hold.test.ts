import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  HELD_USD,
  startBudgetAuthorizer,
  startMessagesProvider,
  toldToWait,
} from "@werft-ai/testkit/fakes/budget-holds";
import { heldForBudget } from "./budget-hold.ts";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";

// Model calls while other calls hold what they need of one budget: held in
// the proxy, let go by themselves once it is given back, refused once when it
// is not. Which refusal is a hold is the ledger's to say
// (packages/platform/src/limits/budget-accounts.test.ts).

const AUTHORIZER_TOKEN = randomBytes(24).toString("hex");
const silent = createProxyLogger("error", () => {});
const servers: Array<{ stop(force?: boolean): void }> = [];

afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

const SHORT_HOLDS = { first: 400, second: 400, conversation: 400 };

function budgetOf(...given: Parameters<typeof startBudgetAuthorizer>) {
  const budget = startBudgetAuthorizer(...given);
  servers.push(budget.server);
  return budget;
}

function provider(...given: Parameters<typeof startMessagesProvider>) {
  const up = startMessagesProvider(...given);
  servers.push(up.server);
  return up;
}

function proxy(
  authorizerUrl: string,
  upstreamPort: number,
  options: Partial<Parameters<typeof startCredentialProxy>[0]> = {},
) {
  const server = startCredentialProxy({
    authorizer: { url: authorizerUrl, token: AUTHORIZER_TOKEN },
    hostname: "127.0.0.1",
    logger: silent,
    policy: {
      allow: [],
      allowPrivate: [{ host: "upstream.test", port: upstreamPort }],
    },
    port: 0,
    resolve: async (host) => (host === "upstream.test" ? ["127.0.0.1"] : []),
    budgetAskAgainMs: 20,
    ...options,
  });
  servers.push(server);
  const send = (text: string, signal?: AbortSignal) =>
    fetch(`http://127.0.0.1:${server.port}/provider/v1/messages`, {
      method: "POST",
      ...(signal === undefined ? {} : { signal }),
      headers: { "x-api-key": `[REDACTED]` },
      body: JSON.stringify({
        model: "m-call",
        max_tokens: 64,
        messages: [{ role: "user", content: text }],
      }),
    });
  return { send };
}

async function until(done: () => boolean, ms = 3_000): Promise<void> {
  const by = performance.now() + ms;
  while (!done()) {
    if (performance.now() > by) throw new Error("timed out waiting");
    await Bun.sleep(5);
  }
}

describe.each([
  ["a session's call", false],
  ["a conversation turn's call", true],
])("%s while other calls hold its budget", (_, turn) => {
  test("three at once with room for one all finish, each sent to the provider once, and spent and held never reach the budget", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port, { turn });
    const { send } = proxy(budget.url, up.port);
    const texts = ["one", "two", "three"];

    const answers = await Promise.all(texts.map((text) => send(text)));

    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(up.bodies).toHaveLength(3);
    for (const text of texts) {
      expect(up.bodies.filter((body) => body.includes(text))).toHaveLength(1);
    }
    expect(budget.of("open")).toHaveLength(3);
    expect(budget.of("held").length).toBeGreaterThan(0);
    expect(budget.of("refused")).toEqual([]);
    expect(budget.seen.peak).toBeLessThan(10);
    // Each waited as the one exchange it is.
    expect(new Set(budget.opens.map((open) => open.exchangeId)).size).toBe(3);
  });

  test("calls waiting together are let go together once there is room for all", async () => {
    const up = provider();
    const budget = budgetOf(20, up.port, { turn });
    budget.held.add("other-1");
    budget.held.add("other-2");
    budget.held.add("other-3");
    const { send } = proxy(budget.url, up.port);
    const waiting = [send("one"), send("two"), send("three")];
    await until(() => budget.of("held").length >= 3);
    expect(up.bodies).toEqual([]);

    budget.held.clear();

    const answers = await Promise.all(waiting);
    expect(answers.map((answer) => answer.status)).toEqual([200, 200, 200]);
    expect(up.bodies).toHaveLength(3);
    expect(budget.seen.peak).toBeLessThan(20);
  });

  test("a wait that ends unanswered is asked once more as one that does not wait, and that refusal is the call's answer", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port, { turn });
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port, { lineHoldMs: SHORT_HOLDS });
    const from = performance.now();

    const answer = await send("one");

    expect(performance.now() - from).toBeGreaterThanOrEqual(370);
    expect(performance.now() - from).toBeLessThan(2_000);
    expect(answer.status).toBe(403);
    expect(await answer.text()).toContain("BUDGET_EXCEEDED");
    expect(budget.of("refused")).toEqual([
      expect.objectContaining({ waits: false }),
    ]);
    expect(budget.opens.at(-1)?.answer).toBe("refused");
    expect(up.bodies).toEqual([]);
  });

  test("a caller that stops ends the wait at once: nothing sent, held or refused after", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port, { turn });
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    const stop = new AbortController();
    const call = send("one", stop.signal).then(
      () => "answered",
      () => "stopped",
    );
    await until(() => budget.of("held").length >= 2);

    stop.abort();

    expect(await call).toBe("stopped");
    await Bun.sleep(80);
    const asked = budget.opens.length;
    budget.held.clear();
    await Bun.sleep(120);
    expect(budget.opens).toHaveLength(asked);
    expect([...budget.held]).toEqual([]);
    expect(budget.of("refused")).toEqual([]);
    expect(up.bodies).toEqual([]);
  });

  test("a call larger than what is left with nothing held is refused at once", async () => {
    const up = provider();
    const budget = budgetOf(HELD_USD, up.port, { turn });
    const { send } = proxy(budget.url, up.port);
    expect((await send("one")).status).toBe(403);
    expect(budget.opens).toHaveLength(1);
    expect(up.bodies).toEqual([]);
  });

  test("an API from before the wait refuses the call at once, as it did", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port, { turn, older: true });
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    expect((await send("one")).status).toBe(403);
    expect(budget.opens).toHaveLength(1);
    expect(up.bodies).toEqual([]);
  });
});

test("a session closed while its call waits ends the wait: the call is not sent once the budget is given back", async () => {
  const up = provider();
  const budget = budgetOf(10, up.port);
  budget.held.add("other");
  const { send } = proxy(budget.url, up.port, { regrantIntervalMs: 40 });
  const call = send("one").then(
    (answer) => answer.status,
    () => "cut" as const,
  );
  await until(() => budget.of("held").length >= 1);

  budget.seen.revoked = true;

  expect(await call).not.toBe(200);
  budget.held.clear();
  await Bun.sleep(120);
  expect(up.bodies).toEqual([]);
  expect([...budget.held]).toEqual([]);
});

describe("a call that waited goes only on a grant asked for just before it is sent", () => {
  const TITLE = {
    request_limits: {
      path: "/v1/messages",
      model: "m-call",
      max_tokens: 64,
      max_request_bytes: 100_000,
    },
  };
  const LINE = { provider_line: "second" };
  // The next regrant is 30 s away, the default: only the wait's end asks.
  test.each([
    ["a session's call", {}, 401],
    ["a session's title call", { grant: TITLE }, 401],
    ["a call asked for again after a busy answer", { grant: LINE }, 401],
    ["a conversation turn's call", { turn: true }, 401],
  ] as const)(
    "%s: refused then, it is not sent and gives back what it held",
    async (_, options, status) => {
      const busy = "grant" in options && options.grant === LINE;
      const up = provider(30, (nth) => {
        if (!busy || nth > 1) return null;
        budget.held.add("other");
        return new Response("{}", {
          status: 429,
          headers: { "retry-after": "0" },
        });
      });
      const budget = budgetOf(10, up.port, options);
      if (!busy) budget.held.add("other");
      const { send } = proxy(budget.url, up.port);
      const call = send("one");
      await until(() => budget.of("held").length >= 2);

      budget.seen.revoked = true;
      budget.held.delete("other");

      expect((await call).status).toBe(status);
      await until(() => budget.held.size === 0);
      expect(up.bodies).toHaveLength(busy ? 1 : 0);
    },
  );

  test("not decided then, it is not sent either, and is told to try again", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port);
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    const call = send("one");
    await until(() => budget.of("held").length >= 2);

    budget.seen.undecided = true;
    budget.held.delete("other");

    expect((await call).status).toBe(503);
    await until(() => budget.held.size === 0);
    expect(up.bodies).toEqual([]);
  });

  test("granted then, it carries that grant's credential, opened once", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port);
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    const call = send("one");
    await until(() => budget.of("held").length >= 2);

    budget.seen.key = "provider-key-since";
    budget.held.delete("other");

    expect((await call).status).toBe(200);
    expect(up.keys).toEqual(["provider-key-since"]);
    expect(budget.of("open")).toHaveLength(1);
  });

  test("granted then to an address that is no longer open, it is not sent and gives back what it held", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port);
    budget.held.add("other");
    let closed = false;
    const { send } = proxy(budget.url, up.port, {
      resolve: async () => (closed ? [] : ["127.0.0.1"]),
    });
    const call = send("one");
    await until(() => budget.of("held").length >= 2);

    closed = true;
    budget.held.delete("other");

    expect((await call).status).toBe(502);
    await until(() => budget.held.size === 0);
    expect(up.bodies).toEqual([]);
  });
});

test("a turn's call told to wait in its provider's line after its budget, and for its budget after the line, goes on waiting until it is let go", async () => {
  const up = provider();
  const budget = budgetOf(10, up.port, {
    turn: true,
    line: (asked) =>
      asked === 0 || asked === 3 ? toldToWait("provider_line_second") : null,
  });
  budget.held.add("other");
  const { send } = proxy(budget.url, up.port);
  const call = send("one");
  await until(() => budget.of("held").length >= 4);
  budget.held.clear();
  expect((await call).status).toBe(200);
  expect(up.bodies).toHaveLength(1);
});

test("the log says a call waits for the budget, and how long it did and how that ended", async () => {
  const up = provider();
  const budget = budgetOf(10, up.port);
  budget.held.add("other");
  const lines: string[] = [];
  const { send } = proxy(budget.url, up.port, {
    logger: createProxyLogger("info", (line) => lines.push(line)),
  });
  const call = send("one");
  await until(() => budget.of("held").length >= 3);
  budget.held.clear();
  expect((await call).status).toBe(200);
  const said = (message: string) =>
    lines.map((line) => JSON.parse(line)).filter((l) => l.message === message);
  expect(said("Credential route waits for the budget")).toHaveLength(1);
  const [ended, ...more] = said("Credential route budget wait ended");
  expect(more).toEqual([]);
  expect(JSON.stringify(ended)).toContain('"ended":"answer"');
  expect(JSON.stringify(ended)).toMatch(/"budget_wait_ms":\d+/);
});

test("a call let go at its first ask never waited", async () => {
  const asked: boolean[] = [];
  const held = await heldForBudget({
    ask: async (waits) => {
      asked.push(waits);
      return "open";
    },
    held: (answer) => answer === "held",
    until: 1_000,
    clock: { now: () => 0, sleep: async () => {}, ended: () => false },
    logger: silent,
    fields: {},
  });
  expect(held).toEqual({ answer: "open", waited: false });
  expect(asked).toEqual([true]);
});

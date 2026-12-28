import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { networkInterfaces } from "node:os";
import {
  HELD_USD,
  startBudgetAuthorizer,
  startMessagesProvider,
  toldToWait,
} from "@werft-ai/testkit/fakes/budget-holds";
import { heldForBudget } from "./budget-hold.ts";
import { startCredentialProxy } from "./credential.ts";
import { createProxyLogger } from "./logger.ts";
import { classifyAddress } from "./policy.ts";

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
    undecidedHold: { ms: 0 },
    ...options,
  });
  servers.push(server);
  const send = (text: string, signal?: AbortSignal, more: object = {}) =>
    fetch(`http://127.0.0.1:${server.port}/provider/v1/messages`, {
      method: "POST",
      ...(signal === undefined ? {} : { signal }),
      headers: { "x-api-key": `[REDACTED]` },
      body: JSON.stringify({
        model: "m-call",
        max_tokens: 64,
        messages: [{ role: "user", content: text }],
        ...more,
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

  test("a session's title call does not wait: its grant is given once", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port, { grant: TITLE });
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    expect((await send("one")).status).toBe(403);
    expect(budget.opens).toMatchObject([{ waits: false, answer: "refused" }]);
    expect(up.bodies).toEqual([]);
  });

  const SEARCH = [{ type: "web_search_20250305", name: "web_search" }];
  test.each([
    ["turned off", { off: true }, 403],
    ["held to a domain list", { blocked_domains: ["blocked.test"] }, 200],
  ])(
    "web search %s while it waits: its body is held to that",
    async (_, hold, status) => {
      const up = provider();
      const options: { grant?: object } = {};
      const budget = budgetOf(10, up.port, options);
      budget.held.add("other");
      const { send } = proxy(budget.url, up.port);
      const call = send("one", undefined, { tools: SEARCH });
      await until(() => budget.of("held").length >= 2);

      options.grant = { web_search: hold };
      budget.held.delete("other");

      expect((await call).status).toBe(status);
      await until(() => budget.held.size === 0);
      if (status === 403) expect(up.bodies).toEqual([]);
      else {
        expect(up.bodies).toHaveLength(1);
        expect(up.bodies[0]).toContain("blocked.test");
      }
    },
  );
});

// What the ledger is told of a call it opened decides what the call costs:
// `release` nothing, `cut` an estimate.
describe("a call that waited and of which nothing was sent is released, once, however it ends", () => {
  type End = "its caller hangs up" | "its grant ends" | "its time runs out";
  type Where = "its grant is asked for" | "its upstream is looked up";
  type Window = Where | "its connection is made";
  const cases = (
    [
      ["its caller hangs up", "its grant is asked for"],
      ["its caller hangs up", "its upstream is looked up"],
      ["its caller hangs up", "its connection is made"],
      ["its grant ends", "its upstream is looked up"],
      ["its grant ends", "its connection is made"],
      ["its time runs out", "its grant is asked for"],
      ["its time runs out", "its upstream is looked up"],
      ["its time runs out", "its connection is made"],
    ] as [End, Window][]
  ).flatMap(([end, where]) => [
    [end, where, "at its first try", false] as const,
    [end, where, "asked for again after a busy answer", true] as const,
  ]);

  test.each(cases)("%s while %s, %s", async (end, where, _, busy) => {
    const reached = Promise.withResolvers<void>();
    const goOn = Promise.withResolvers<void>();
    let armed = false;
    const windowAt = async (here: Window) => {
      if (!armed || here !== where) return;
      armed = false;
      reached.resolve();
      await goOn.promise;
    };
    const up = provider(5, (nth) => {
      if (!busy || nth > 1) return null;
      budget.held.add("other");
      return new Response("{}", {
        status: 429,
        headers: { "retry-after": "0" },
      });
    });
    // Takes the connection and says nothing: TLS never stands on it.
    const silentUpstream = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: { open: () => reached.resolve(), data() {} },
    });
    servers.push(silentUpstream);
    const options: NonNullable<Parameters<typeof startBudgetAuthorizer>[2]> = {
      grant: { provider_line: "second" },
      beforeGrant: () => windowAt("its grant is asked for"),
    };
    const budget = budgetOf(10, up.port, options);
    if (!busy) budget.held.add("other");
    const time = new AbortController();
    const { send } = proxy(budget.url, up.port, {
      policy: {
        allow: [],
        allowPrivate: [up.port, silentUpstream.port].map((port) => ({
          host: "upstream.test",
          port,
        })),
      },
      resolve: async () => {
        await windowAt("its upstream is looked up");
        return ["127.0.0.1"];
      },
      exchangeDeadline: () => time.signal,
      ...(end === "its grant ends" ? { regrantIntervalMs: 40 } : {}),
    });
    const caller = new AbortController();
    const call = send("one", caller.signal).then(
      (answer) => answer.status,
      () => "gone" as const,
    );
    await until(() => budget.of("held").length >= 2);

    if (where === "its connection is made") {
      options.grant = {
        upstream: {
          url: `https://upstream.test:${silentUpstream.port}/base`,
          headers: [["x-api-key", budget.seen.key]],
        },
      };
    }
    armed = true;
    budget.held.delete("other");
    await reached.promise;
    if (end === "its caller hangs up") caller.abort();
    else if (end === "its grant ends") budget.seen.revoked = true;
    else time.abort(new DOMException("time", "TimeoutError"));
    // Past the next regrant, for the grant that ends.
    await Bun.sleep(120);
    goOn.resolve();

    expect(await call).not.toBe(200);
    await until(() => budget.held.size === 0);
    await Bun.sleep(50);
    expect(up.bodies).toHaveLength(busy ? 1 : 0);
    const opened = budget.of("open").map(({ exchangeId }) => exchangeId);
    expect(opened).toHaveLength(busy ? 2 : 1);
    expect(budget.ends).toEqual(
      opened.map((exchangeId) => ({ exchangeId, op: "release" })),
    );
    expect(budget.seen.spent).toBe(0);
  });

  // A registered private upstream may not be a loopback address.
  const lan = Object.values(networkInterfaces())
    .flat()
    .find(
      (entry) =>
        entry?.family === "IPv4" &&
        classifyAddress(entry.address) === "private",
    )?.address;
  test.skipIf(lan === undefined)(
    "its caller hangs up while its upstream is looked up again, its connection closed for want of the installation's hosts",
    async () => {
      let written = 0;
      const inside = Bun.listen({
        hostname: "0.0.0.0",
        port: 0,
        socket: {
          data() {
            written += 1;
          },
        },
      });
      servers.push(inside);
      const lookedUpAgain = Promise.withResolvers<void>();
      const goOn = Promise.withResolvers<void>();
      let untold = 0;
      const budget = budgetOf(10, inside.port, {
        grant: {
          upstream: {
            url: `http://upstream.test:${inside.port}/base`,
            headers: [],
            allow: "private",
            deny: [],
            recheck: true,
          },
        },
        hosts: () =>
          untold++ === 0
            ? new Response("away", { status: 503 })
            : Response.json({ deny: ["postgres"] }),
      });
      budget.held.add("other");
      const { send } = proxy(budget.url, inside.port, {
        selfAddresses: () => [],
        undecidedHold: { ms: 2_000, backoffMs: [10] },
        resolve: async () => {
          if (untold > 0) {
            lookedUpAgain.resolve();
            await goOn.promise;
          }
          return [lan ?? ""];
        },
      });
      const caller = new AbortController();
      const call = send("one", caller.signal).catch(() => "gone");
      await until(() => budget.of("held").length >= 2);
      budget.held.delete("other");
      await lookedUpAgain.promise;
      caller.abort();
      await Bun.sleep(50);
      goOn.resolve();

      expect(await call).toBe("gone");
      await until(() => budget.ends.length > 0);
      await Bun.sleep(50);
      expect(budget.ends.map(({ op }) => op)).toEqual(["release"]);
      expect(written).toBe(0);
      expect(budget.held.size).toBe(0);
    },
  );

  test("one whose answer came is not: its use is told, and nothing else", async () => {
    const up = provider();
    const budget = budgetOf(10, up.port);
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    const call = send("one");
    await until(() => budget.of("held").length >= 2);
    budget.held.delete("other");
    expect(await (await call).json()).toMatchObject({ id: "msg_1" });
    await until(() => budget.held.size === 0);
    expect(budget.ends).toEqual([]);
    expect(budget.seen.spent).toBe(1);
  });

  test("one sent whose caller hangs up before the answer is not: it is settled as cut", async () => {
    const up = provider(5_000);
    const budget = budgetOf(10, up.port);
    budget.held.add("other");
    const { send } = proxy(budget.url, up.port);
    const caller = new AbortController();
    const call = send("one", caller.signal).catch(() => "gone");
    await until(() => budget.of("held").length >= 2);
    budget.held.delete("other");
    await until(() => up.bodies.length === 1);
    caller.abort();
    expect(await call).toBe("gone");
    await until(() => budget.ends.length > 0);
    expect(budget.ends.map(({ op }) => op)).toEqual(["cut"]);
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

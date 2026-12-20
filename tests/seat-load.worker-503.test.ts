import { afterEach, expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { fileURLToPath } from "node:url";
import ts from "typescript";
import { api503Totals } from "../scripts/seat-load/worker-metrics.ts";

const SCRIPT = fileURLToPath(
  new URL("../scripts/seat-load/fake-workers.ts", import.meta.url),
);

const stops: (() => void)[] = [];
afterEach(() => {
  for (const stop of stops.splice(0)) stop();
});

type Message = Record<string, unknown> & { type: string };

// The workers process as a run starts it, with a stub where the proxy
// listens: no database. The stub answers every call with a 503 in the
// gateway's error envelope.
test("a worker process counts the 503 its call got under the method, path and code", async () => {
  const stub = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    fetch: () =>
      Response.json(
        {
          error: {
            code: "BACKEND_UNAVAILABLE",
            message: "m",
            retryable: true,
          },
        },
        { status: 503 },
      ),
  });
  stops.push(() => stub.stop(true));
  const messages: Message[] = [];
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      SCRIPT,
      ...["--role", "workers", "--proxy-port", String(stub.port)],
      ...["--api-port", "1", "--conns", "1"],
    ],
    stdio: ["ignore", "inherit", "inherit"],
    ipc: (message: Message) => {
      messages.push(message);
    },
  });
  stops.push(() => child.kill());
  const said = async (match: (m: Message) => boolean) => {
    const by = performance.now() + 30_000;
    for (;;) {
      const found = messages.find(match);
      if (found) return found;
      if (performance.now() > by) throw new Error("worker process was silent");
      await Bun.sleep(20);
    }
  };
  await said((m) => m.type === "ready");
  child.send({
    type: "start",
    launch: {
      key: "k",
      executionId: crypto.randomUUID(),
      generation: 1,
      sessionId: crypto.randomUUID(),
      nonce: crypto.randomUUID(),
      turnsLeft: 1,
    },
  });
  const by = performance.now() + 30_000;
  let statuses: Record<string, number> = {};
  let proxy503 = 0;
  while (performance.now() < by) {
    messages.length = 0;
    child.send({ type: "snapshot" });
    const snapshot = await said((m) => m.type === "snapshot");
    statuses = snapshot.statuses as Record<string, number>;
    proxy503 = (snapshot.counters as { proxy_503: number }).proxy_503;
    if (proxy503 > 0) break;
    await Bun.sleep(100);
  }
  const key =
    "api503 POST /internal/worker/bootstrap-claim BACKEND_UNAVAILABLE";
  expect(proxy503).toBeGreaterThan(0);
  expect(statuses[key]).toBe(proxy503);
});

test("two worker processes' counters add up to the route's total, as many as proxy_503", () => {
  const route = "POST /internal/worker/heartbeat";
  const one = {
    [`api503 ${route} REQUEST_DEADLINE`]: 3,
    [`api503 ${route} plain_text`]: 1,
    "/heartbeat 503": 4,
    "proxy503 /heartbeat": 1,
    "/finalize 200": 2,
  };
  const two = {
    [`api503 ${route} REQUEST_DEADLINE`]: 2,
    "api503 POST /internal/worker/finalize plain_text": 5,
    "/finalize 200": 9,
  };
  const merged = new Map<string, number>();
  for (const statuses of [one, two])
    for (const [key, n] of Object.entries(statuses))
      merged.set(key, (merged.get(key) ?? 0) + n);
  const totals = api503Totals(merged);
  expect(totals).toEqual({
    [route]: { total: 6, by_code: { REQUEST_DEADLINE: 5, plain_text: 1 } },
    "POST /internal/worker/finalize": { total: 5, by_code: { plain_text: 5 } },
  });

  // Each process's proxy_503 counter is its 503s: 4 and 7.
  expect(Object.values(totals).reduce((a, r) => a + r.total, 0)).toBe(4 + 7);
});

// fake-workers.ts runs its API at top level (it needs a database), so the
// two places the run reports the counts are read from the source.
test("the result and the end line carry the worker and the person 503s by route", async () => {
  const source = ts.createSourceFile(
    SCRIPT,
    await readFile(SCRIPT, "utf8"),
    ts.ScriptTarget.Latest,
    true,
  );
  const properties = new Map<string, string[]>();
  const visit = (node: ts.Node) => {
    if (ts.isPropertyAssignment(node)) {
      const name = node.name.getText(source);
      properties.set(name, [
        ...(properties.get(name) ?? []),
        node.initializer.getText(source),
      ]);
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  expect(properties.get("api_503_by_route")).toEqual([
    "api503Totals(finalStatuses)",
    "result.api_503_by_route",
  ]);
  expect(properties.get("human_503_by_route")).toEqual([
    "api503ByRoute(humans.received503)",
  ]);
});

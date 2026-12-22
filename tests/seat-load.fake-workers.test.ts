import { afterEach, expect, test } from "bun:test";
import { fileURLToPath } from "node:url";
import { createAnsweringGateway } from "../packages/testkit/src/fakes/answering-gateway.ts";

const SCRIPT = fileURLToPath(
  new URL("../scripts/seat-load/fake-workers.ts", import.meta.url),
);

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

type Message = { type: string; sessionId?: string };

// The workers process as a run starts it, with a fake gateway where the proxy
// listens: no database.
async function workerProcess(
  answer: (path: string) => Response | Promise<Response>,
  flags: string[] = [],
) {
  const calls: { path: string; at: number }[] = [];
  const gateway = createAnsweringGateway((path) => {
    calls.push({ path, at: performance.now() });
    return answer(path);
  });
  stops.push(() => gateway.stop());
  const messages: Message[] = [];
  const child = Bun.spawn({
    cmd: [
      process.execPath,
      SCRIPT,
      ...["--role", "workers", "--proxy-port", new URL(gateway.origin).port],
      ...["--api-port", "1", "--conns", "1", "--turn-sec", "0.05"],
      ...flags,
    ],
    stdio: ["ignore", "inherit", "inherit"],
    ipc: (message: Message) => {
      messages.push(message);
    },
  });
  stops.push(() => child.kill());
  const said = async (type: string) => {
    const by = performance.now() + 30_000;
    for (;;) {
      const found = messages.find((m) => m.type === type);
      if (found) return found;
      if (performance.now() > by) throw new Error(`no ${type} message`);
      await Bun.sleep(20);
    }
  };
  await said("ready");
  const sessionId = crypto.randomUUID();
  return {
    child,
    sessionId,
    said,
    paths: () => calls.map((c) => c.path),
    calls,
    /** What the worker told the run about its session, in order. */
    told: () =>
      messages.filter((m) => m.sessionId === sessionId).map((m) => m.type),
    start: () =>
      child.send({
        type: "start",
        launch: {
          key: "k",
          executionId: crypto.randomUUID(),
          generation: 1,
          sessionId,
          nonce: crypto.randomUUID(),
          turnsLeft: 1,
        },
      }),
  };
}

const gatewayAnswers = (path: string, input: object | null) => {
  if (path === "/bootstrap-claim" || path === "/heartbeat")
    return Response.json({ lease_remaining_ms: 30_000 });
  if (path === "/next-input") return Response.json({ input });
  return Response.json({});
};

test("a message accepted mid-session is one more turn, and the run hears claimed, each turn and done", async () => {
  let asked = 0;
  const run = await workerProcess(async (path) => {
    if (path === "/next-input" && asked++ === 0) {
      run.child.send({ type: "more", sessionId: run.sessionId });
      // Messages are handled in order: the answer means `more` was.
      run.child.send({ type: "snapshot" });
      await run.said("snapshot");
    }
    return gatewayAnswers(path, { turn_id: crypto.randomUUID() });
  });
  run.start();
  await run.said("exited");
  expect(run.paths().filter((p) => p === "/finalize")).toHaveLength(2);
  expect(run.paths().filter((p) => p === "/release")).toHaveLength(1);
  expect(run.told()).toEqual(["claimed", "finalized", "finalized", "done"]);
});

test("a claimed worker opens its egress connections, and leaves after --idle-sec with no input", async () => {
  const run = await workerProcess(
    async (path) => {
      if (path === "/next-input") await Bun.sleep(20);
      return gatewayAnswers(path, null);
    },
    ["--idle-sec", "1", "--egress-conns", "2", "--sink-port", "1"],
  );
  run.start();
  await run.said("exited");
  const at = (path: string) => run.calls.find((c) => c.path === path)?.at;
  expect((at("/release") ?? 0) - (at("/next-input") ?? 0)).toBeGreaterThan(800);
  expect(run.paths()).toContain("/idle");
  expect(run.paths()).toContain("/stream");
});

test("a worker started while the process stops asks for no input and releases", async () => {
  const run = await workerProcess((path) =>
    gatewayAnswers(path, { turn_id: crypto.randomUUID() }),
  );
  run.child.send({ type: "stop" });
  run.start();
  await run.child.exited;
  expect(run.paths()).not.toContain("/next-input");
  expect(run.paths()).toContain("/release");
});

import { afterEach, expect, test } from "bun:test";
import {
  createLogForwarder,
  LOG_LINES_BYTES,
  LOG_LINES_TYPE,
  type LogForwarder,
  postLogLines,
} from "./log-forward.ts";
import type { LogRecord } from "./log-record.ts";

const open: LogForwarder[] = [];
afterEach(async () => {
  for (const lines of open.splice(0)) await lines.close(0);
});

const record = (message: string): LogRecord => ({
  timestamp: "2026-12-01T00:00:00.000Z",
  level: "info",
  message,
});

function forwarder(options: Parameters<typeof createLogForwarder>[0] = {}) {
  const lines = createLogForwarder({ everyMs: 5, pauseMs: 5, ...options });
  open.push(lines);
  return lines;
}

/** Answers in turn, the last for good; what each request held. */
function api(...answers: (() => Response | Promise<Response>)[]) {
  const bodies: string[][] = [];
  const post = async (body: string) => {
    bodies.push(
      body
        .trimEnd()
        .split("\n")
        .map((line) => (JSON.parse(line) as LogRecord).message),
    );
    const answer = answers.length > 1 ? answers.shift() : answers[0];
    return answer?.() ?? new Response(null, { status: 204 });
  };
  return { bodies, post };
}

const until = async (done: () => boolean) => {
  for (let at = 0; at < 200 && !done(); at += 1) await Bun.sleep(5);
  expect(done()).toBe(true);
};

test("lines written before there is anywhere to send them go with the rest", async () => {
  const { bodies, post } = api();
  const lines = forwarder();
  lines.write(record("one"));
  lines.write(record("two"));
  lines.open(post);
  await until(() => bodies.length === 1);
  lines.write(record("three"));
  await until(() => bodies.length === 2);
  expect(bodies).toEqual([["one", "two"], ["three"]]);
});

test("an api that never answers holds up no line and no exit, and the oldest go once the memory is full", async () => {
  let dropped = 0;
  const { bodies, post } = api(() => new Promise(() => {}));
  const lines = forwarder({
    heldBytes: 1_000,
    onDropped: (count) => {
      dropped += count;
    },
  });
  lines.open(post);
  lines.write(record("first"));
  await until(() => bodies.length === 1);
  for (let at = 0; at < 1_000; at += 1) lines.write(record(`line ${at}`));
  expect(dropped).toBeGreaterThan(0);
  const began = performance.now();
  await lines.close(20);
  expect(performance.now() - began).toBeLessThan(500);
  expect(bodies).toEqual([["first"]]);
});

test("a refused batch is dropped and told, and the next one goes", async () => {
  const told: number[] = [];
  const { bodies, post } = api(
    () => new Response(null, { status: 503 }),
    () => {
      throw new Error("away");
    },
    () => new Response(null, { status: 204 }),
  );
  const lines = forwarder({ onDropped: (count) => told.push(count) });
  lines.open(post);
  for (const [at, message] of ["one", "two", "three"].entries()) {
    lines.write(record(message));
    await until(() => bodies.length === at + 1);
  }
  expect(bodies).toEqual([["one"], ["two"], ["three"]]);
  // Once a minute at most.
  expect(told).toEqual([1]);
});

test("while the api says nobody reads the lines none is held or sent, and an api that has no such path is left alone", async () => {
  for (const answer of [
    () => new Response(null, { status: 204, headers: { "retry-after": "30" } }),
    () => new Response(null, { status: 404 }),
  ]) {
    const { bodies, post } = api(answer);
    const lines = forwarder();
    lines.open(post);
    lines.write(record("one"));
    await until(() => bodies.length === 1);
    lines.write(record("two"));
    await Bun.sleep(40);
    expect(bodies).toEqual([["one"]]);
  }
});

test("the last lines go at the end, and none after it", async () => {
  const { bodies, post } = api();
  const lines = forwarder({ everyMs: 60_000 });
  lines.open(post);
  lines.write(record("last"));
  await lines.close(1_000);
  lines.write(record("later"));
  await lines.close(1_000);
  expect(bodies).toEqual([["last"]]);
});

test("a request holds no more than the api reads, and a line longer than that goes nowhere", async () => {
  const sizes: number[] = [];
  const lines = forwarder();
  for (let at = 0; at < 5; at += 1)
    lines.write(record("x".repeat(LOG_LINES_BYTES / 3)));
  lines.write(record("x".repeat(LOG_LINES_BYTES)));
  lines.open(async (body) => {
    sizes.push(Buffer.byteLength(body));
    return new Response(null, { status: 204 });
  });
  await until(() => sizes.length === 3);
  await Bun.sleep(20);
  expect(sizes).toHaveLength(3);
  expect(Math.max(...sizes)).toBeLessThanOrEqual(LOG_LINES_BYTES);
});

test("a request says who sends, and follows no redirect with it", async () => {
  const asked: [string, RequestInit][] = [];
  const post = postLogLines(
    "http://api.internal/v1/logs",
    async () => ({ authorization: "Bearer one" }),
    async (url, init) => {
      asked.push([url, init]);
      return new Response(null, { status: 204 });
    },
  );
  await post("{}\n");
  expect(asked).toMatchObject([
    [
      "http://api.internal/v1/logs",
      {
        method: "POST",
        headers: {
          "content-type": LOG_LINES_TYPE,
          authorization: "Bearer one",
        },
        body: "{}\n",
        redirect: "error",
      },
    ],
  ]);
});

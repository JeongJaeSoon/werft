import { afterEach, expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import { INSTANCE_HEADER } from "../ingest/own-process-lane.ts";
import { recordingLogger } from "../testing/listener-refusal.ts";
import {
  heldToken,
  type RoleTelemetry,
  startRoleTelemetry,
} from "./role-telemetry.ts";

const stops: (() => unknown)[] = [];
afterEach(async () => {
  for (const stop of stops.splice(0)) await stop();
});

type Asked = {
  path: string;
  authorization: string | null;
  instance: string | null;
  body: string;
};

/** The api's ingest, over a real socket. */
function api(answer: (asked: Asked) => Response | Promise<Response>) {
  const asked: Asked[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      const one = {
        path: new URL(request.url).pathname,
        authorization: request.headers.get("authorization"),
        instance: request.headers.get(INSTANCE_HEADER),
        body: await request.text(),
      };
      asked.push(one);
      return answer(one);
    },
  });
  stops.push(() => server.stop(true));
  return { asked, url: `http://127.0.0.1:${server.port}` };
}

function role(url: string): {
  telemetry: RoleTelemetry;
  issued: () => number;
  said: ReturnType<typeof recordingLogger>["records"];
} {
  let issued = 0;
  const { logger, records } = recordingLogger();
  const telemetry = startRoleTelemetry(
    "werft-scheduler",
    { TRACE_INGEST_URL: url },
    { issue: async () => `issued-${++issued}`, local: logger },
  );
  if (telemetry === null) throw new Error("the role has a way to the api");
  stops.unshift(() => telemetry.close(0));
  return { telemetry, issued: () => issued, said: records };
}

const taken = () => new Response(null, { status: 204 });
const SPANS = new TextEncoder().encode('{"resourceSpans":[]}');

test("a deployment that names no ingest hands nothing over, and asks for no token", () => {
  expect(
    startRoleTelemetry(
      "werft-slack",
      {},
      {
        issue: () => {
          throw new Error("asked for a token");
        },
      },
    ),
  ).toBeNull();
});

test("every logger of the process hands its lines over, under one token and one instance id", async () => {
  const { asked, url } = api(taken);
  const { telemetry, issued } = role(url);
  createLogger({}).info("Pass done", { event: "pass.done" });
  await telemetry.sendSpans(SPANS);
  await telemetry.close(2_000);
  expect(asked.map(({ path }) => path).sort()).toEqual([
    "/v1/logs",
    "/v1/traces",
  ]);
  expect(asked.find(({ path }) => path === "/v1/logs")?.body).toContain(
    '"event":"pass.done"',
  );
  expect(new Set(asked.map(({ authorization }) => authorization))).toEqual(
    new Set(["Bearer issued-1"]),
  );
  expect(new Set(asked.map(({ instance }) => instance)).size).toBe(1);
  expect(issued()).toBe(1);
});

test("an api that does not answer holds up neither a line nor the end of the process", async () => {
  const { url } = api(() => new Promise(() => {}));
  const { telemetry } = role(url);
  const began = performance.now();
  for (let at = 0; at < 5; at += 1) createLogger({}).info(`line ${at}`);
  expect(performance.now() - began).toBeLessThan(500);
  await telemetry.close(100);
  expect(performance.now() - began).toBeLessThan(1_500);
});

test("a token the api refuses is not used again, and spans rest while the api sends none on", async () => {
  let refuse = true;
  const { asked, url } = api(() =>
    refuse
      ? new Response(null, { status: 401 })
      : new Response(null, { status: 204, headers: { "retry-after": "30" } }),
  );
  const { telemetry } = role(url);
  await expect(telemetry.sendSpans(SPANS)).rejects.toThrow("401");
  refuse = false;
  expect(telemetry.spansWanted()).toBe(true);
  await telemetry.sendSpans(SPANS);
  expect(asked.map(({ authorization }) => authorization)).toEqual([
    "Bearer issued-1",
    "Bearer issued-2",
  ]);
  expect(telemetry.spansWanted()).toBe(false);
});

test("a token is asked for once by many, again when half its hour is over, and again after one could not be had", async () => {
  let now = 0;
  let count = 0;
  let away = false;
  const token = heldToken(
    async () => {
      count += 1;
      if (away) throw new Error("the database is away");
      return `t${count}`;
    },
    () => now,
  );
  expect(await Promise.all([token.get(), token.get()])).toEqual(["t1", "t1"]);
  now = 29 * 60_000;
  expect(await token.get()).toBe("t1");
  now = 30 * 60_000;
  away = true;
  await expect(token.get()).rejects.toThrow("away");
  away = false;
  expect(await token.get()).toBe("t3");
});

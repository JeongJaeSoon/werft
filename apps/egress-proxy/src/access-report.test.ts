import { afterEach, describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { startFakeEgressAuthorizer } from "@werft-ai/testkit/fakes/egress-authorizer";
import { startAccessReports } from "./access-report.ts";
import type { ProxyLogger } from "./logger.ts";

const TOKEN = `egress-trace-${"t".repeat(24)}`;
const DIGEST = createHash("sha256").update(TOKEN).digest("hex");

type Batch = {
  instance_id: string;
  sequence: number;
  tallies: Array<Record<string, unknown>>;
};

/** An authorizer that answers the nth request with `answer(n)`, and keeps what it got. */
function authorizer(
  answer: (n: number) => number | "hang" | Promise<number> = () => 204,
) {
  const fake = startFakeEgressAuthorizer(async ({ n }) => {
    const status = await answer(n);
    if (status === "hang") return new Promise<Response>(() => {});
    return new Response(null, { status });
  });
  return {
    ...fake,
    batches: () => fake.bodies.map((body) => JSON.parse(body) as Batch),
  };
}

function recordingLogger() {
  const lines: Array<[string, Record<string, unknown>]> = [];
  const log = (message: string, fields: Record<string, unknown> = {}) => {
    lines.push([message, fields]);
  };
  const logger: ProxyLogger = { debug: log, error: log, info: log, warn: log };
  return { lines, logger };
}

const until = async (done: () => boolean) => {
  for (let i = 0; i < 300 && !done(); i++) await Bun.sleep(10);
  expect(done()).toBe(true);
};

const cleanups: Array<() => void | Promise<void>> = [];
afterEach(async () => {
  for (const cleanup of cleanups.splice(0)) await cleanup();
});

function start(
  server: ReturnType<typeof authorizer>,
  logger: ProxyLogger,
  now?: () => number,
) {
  const reports = startAccessReports({
    authorizerUrl: server.url,
    token: "bearer-secret",
    logger,
    intervalMs: 20,
    timeoutMs: 100,
    ...(now === undefined ? {} : { now }),
  });
  cleanups.push(
    () => reports.stop(),
    () => server.stop(),
  );
  return reports;
}

const dest = {
  token: TOKEN,
  route: "forward",
  routeRef: null,
  host: "api.example.com",
  port: 443,
} as const;

describe("startAccessReports", () => {
  test("sums connections and bytes per token and address, under the token's digest", async () => {
    const server = authorizer();
    const reports = start(server, recordingLogger().logger);
    const first = reports.open({ ...dest, network: "public" });
    first.sent(100);
    first.received(4_000);
    reports.open({ ...dest, network: "public" }).sent(20);
    reports.open({ ...dest, host: "other.example.com", network: "private" });
    await until(() => server.bodies.length === 1);
    const base = {
      token_hash: DIGEST,
      route: "forward",
      route_ref: null,
      port: 443,
    };
    expect((server.batches()[0] as Batch).tallies).toEqual([
      {
        ...base,
        host: "api.example.com",
        network: "public",
        connections: 2,
        bytes_sent: 120,
        bytes_received: 4_000,
      },
      {
        ...base,
        host: "other.example.com",
        network: "private",
        connections: 1,
        bytes_sent: 0,
        bytes_received: 0,
      },
    ]);
    expect(server.bodies[0]).not.toContain(TOKEN);
  });

  test("another token, port, network or route is tallied apart", async () => {
    const server = authorizer();
    const reports = start(server, recordingLogger().logger);
    reports.open({ ...dest, network: "public" });
    reports.open({ ...dest, network: "private" });
    reports.open({ ...dest, port: 8443, network: "public" });
    reports.open({ ...dest, token: "another", network: "public" });
    for (const routeRef of ["docs", "site"]) {
      reports.open({
        ...dest,
        route: "repository",
        routeRef,
        network: "public",
      });
    }
    await until(() => server.bodies.length === 1);
    const { tallies } = server.batches()[0] as Batch;
    expect(tallies).toHaveLength(6);
    expect(tallies.slice(4).map((one) => [one.route, one.route_ref])).toEqual([
      ["repository", "docs"],
      ["repository", "site"],
    ]);
  });

  test("sends nothing while nothing is counted, and an open exchange's later bytes in the next batch", async () => {
    const server = authorizer();
    const { lines, logger } = recordingLogger();
    const reports = start(server, logger);
    await Bun.sleep(80);
    expect(server.bodies).toEqual([]);
    await reports.stop();
    expect(lines).toEqual([]);
  });

  test("an open exchange's later bytes go in the next batch, and nothing is left to say at stop", async () => {
    const server = authorizer(async (n) => {
      if (n === 2) await Bun.sleep(50);
      return 204;
    });
    const { lines, logger } = recordingLogger();
    const reports = start(server, logger);
    const open = reports.open({ ...dest, network: "public" });
    open.sent(10);
    await until(() => server.bodies.length === 1);
    open.received(7);
    await until(() => server.bodies.length === 2);
    const [one, two] = server.batches() as [Batch, Batch];
    expect(two.sequence).toBe(one.sequence + 1);
    expect(two.tallies).toMatchObject([
      { connections: 0, bytes_sent: 0, bytes_received: 7 },
    ]);
    // The second request is still on its way: stop waits for its answer.
    await reports.stop();
    expect(lines).toEqual([]);
  });

  test("a batch the API did not take is sent again as it was; what was counted meanwhile comes after", async () => {
    // Two runs of failures: the first request, and the fourth.
    const server = authorizer((n) => (n === 1 || n === 4 ? 503 : 204));
    const { lines, logger } = recordingLogger();
    const reports = start(server, logger);
    reports.open({ ...dest, network: "public" }).sent(5);
    await until(() => server.bodies.length === 1);
    reports.open({ ...dest, host: "later.example.com", network: "public" });
    await until(() => server.bodies.length === 3);
    const [first, again, next] = server.batches() as Batch[];
    expect(server.bodies[1]).toBe(server.bodies[0] as string);
    expect(next?.sequence).toBe((first as Batch).sequence + 1);
    expect(again?.tallies).toHaveLength(1);
    expect(next?.tallies).toMatchObject([{ host: "later.example.com" }]);
    const told = () => lines.filter(([m]) => m.includes("sent again"));
    expect(told()).toHaveLength(1);
    reports.open({ ...dest, network: "public" });
    await until(() => server.bodies.length === 5);
    expect(told()).toHaveLength(2);
  });

  test("tries of a batch the API keeps refusing grow apart, up to a longest wait", async () => {
    const server = authorizer(() => 503);
    const reports = startAccessReports({
      authorizerUrl: server.url,
      token: "bearer",
      logger: recordingLogger().logger,
      intervalMs: 5,
    });
    cleanups.push(
      () => reports.stop(),
      () => server.stop(),
    );
    reports.open({ ...dest, network: "public" });
    await Bun.sleep(100);
    // Twenty ticks: every tick would have tried it that many times.
    expect(server.bodies.length).toBeLessThan(10);
    // Waits that doubled without end would not come to a tenth try in time.
    await until(() => server.bodies.length >= 10);
  });

  for (const status of [400, 413]) {
    test(`a batch answered ${status} is dropped and logged, and the next one goes`, async () => {
      const server = authorizer((n) => (n === 1 ? status : 204));
      const { lines, logger } = recordingLogger();
      let clock = Date.parse("2026-12-21T00:00:00.000Z");
      const reports = start(server, logger, () => {
        clock += 1_000;
        return clock;
      });
      const open = reports.open({ ...dest, network: "public" });
      open.sent(30);
      open.received(12);
      await until(() => server.bodies.length === 1);
      reports.open({ ...dest, host: "next.example.com", network: "public" });
      await until(() => server.bodies.length === 2);
      const [dropped, next] = server.batches() as [Batch, Batch];
      expect(next.sequence).toBe(dropped.sequence + 1);
      expect(next.tallies).toMatchObject([{ host: "next.example.com" }]);
      const line = lines.find(([m]) => m === "Egress access counts dropped");
      expect(line?.[1]).toMatchObject({ status, tallies: 1, bytes: 42 });
      // The batch's first and last counts: the open, then its two byte counts.
      expect(Date.parse(String(line?.[1].to))).toBeGreaterThan(
        Date.parse(String(line?.[1].from)),
      );
    });
  }

  test("an API that does not know the path has its batches dropped and is told of once", async () => {
    const answers = [400, 404, 404, 400, 204];
    const server = authorizer((n) => answers[n - 1] ?? 204);
    const { lines, logger } = recordingLogger();
    const reports = start(server, logger);
    for (let n = 1; n <= answers.length; n++) {
      reports.open({ ...dest, host: `${n}.example.com`, network: "public" });
      await until(() => server.bodies.length === n);
    }
    await reports.stop();
    expect(lines.map(([, fields]) => fields.status)).toEqual([400, 404, 400]);
  });

  test("a batch too long for one request goes in several, each under the API's limit and numbered", async () => {
    const server = authorizer();
    const reports = start(server, recordingLogger().logger);
    for (let i = 0; i < 400; i++) {
      reports.open({
        ...dest,
        host: `${"h".repeat(60)}${i}.${"d".repeat(60)}.example.com`,
        network: "public",
      });
    }
    await until(
      () => server.batches().reduce((n, b) => n + b.tallies.length, 0) === 400,
    );
    const batches = server.batches();
    expect(batches.length).toBeGreaterThan(1);
    for (const body of server.bodies) expect(body.length).toBeLessThan(65_536);
    expect(batches.map((b) => b.sequence)).toEqual(
      batches.map((_, i) => (batches[0] as Batch).sequence + i),
    );
  });

  // The API adds a number only above the last: a later request sent first
  // would have the earlier one taken for added already.
  test("a request not taken holds back the ones behind it, and goes first again", async () => {
    const server = authorizer((n) => (n <= 2 ? 503 : 204));
    const { lines, logger } = recordingLogger();
    const reports = start(server, logger);
    for (let i = 0; i < 400; i++) {
      reports.open({
        ...dest,
        host: `${"h".repeat(60)}${i}.${"d".repeat(60)}.example.com`,
        network: "public",
      });
    }
    await until(() => server.bodies.length >= 4);
    const [first, again, taken, next] = server.batches() as Batch[];
    expect([again?.sequence, taken?.sequence]).toEqual([
      first?.sequence,
      first?.sequence,
    ]);
    expect(next?.sequence).toBe((first as Batch).sequence + 1);
    expect(lines.filter(([m]) => m.includes("sent again"))).toHaveLength(1);
  });

  test("stopping sends what the API did not take and what was counted since, in that order", async () => {
    let refuses = true;
    const server = authorizer(() => (refuses ? 503 : 204));
    const { lines, logger } = recordingLogger();
    const reports = start(server, logger);
    reports.open({ ...dest, network: "public" }).sent(5);
    await until(() => server.bodies.length === 1);
    reports.open({ ...dest, host: "later.example.com", network: "public" });
    refuses = false;
    await reports.stop();
    const [first, ...sent] = server.batches() as Batch[];
    expect(sent.at(-1)?.sequence).toBe((first as Batch).sequence + 1);
    expect(sent.at(-1)?.tallies).toMatchObject([{ host: "later.example.com" }]);
    expect(server.bodies.at(-2)).toBe(server.bodies[0] as string);
    expect(lines.filter(([m]) => m.endsWith("at stop"))).toEqual([]);
  });

  test("stopping says what was counted and never sent, without the token", async () => {
    const server = authorizer(() => "hang");
    const { lines, logger } = recordingLogger();
    const reports = startAccessReports({
      authorizerUrl: server.url,
      token: "bearer-secret",
      logger,
      intervalMs: 20,
      timeoutMs: 200,
    });
    cleanups.push(() => server.stop());
    const open = reports.open({ ...dest, network: "public" });
    open.sent(3);
    open.received(4);
    await until(() => server.bodies.length === 1);
    // Ticks pass while it is unanswered, and nothing more is sent.
    await Bun.sleep(100);
    expect(server.bodies).toHaveLength(1);
    reports.open({ ...dest, host: "x.example.com", network: "public" });
    await reports.stop();
    const stopLine = lines.find(([m]) => m.endsWith("at stop"));
    expect(stopLine?.[1]).toEqual({ requests: 2, tallies: 2, bytes: 7 });
    expect(JSON.stringify(lines)).not.toContain(TOKEN);
  });
});

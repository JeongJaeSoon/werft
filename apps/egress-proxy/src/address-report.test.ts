import { afterEach, describe, expect, test } from "bun:test";
import { interfaceAddresses, startAddressReports } from "./address-report.ts";
import type { ProxyLogger } from "./logger.ts";

const cleanups: Array<() => void> = [];
// Newest first, and waited for: a reporter's last word goes to its own
// authorizer before that closes, never to the next test's on the same port.
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

type Heard = { authorization: string | null; path: string; body: unknown };

/**
 * An authorizer that keeps what it is sent and answers from `statuses`,
 * each answer `answerAfterMs` after its request was kept.
 */
function authorizer(statuses: number[] = [], answerAfterMs = 0) {
  const heard: Heard[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      heard.push({
        authorization: request.headers.get("authorization"),
        path: new URL(request.url).pathname,
        body: await request.json(),
      });
      const status = statuses.shift() ?? 204;
      if (answerAfterMs > 0) await Bun.sleep(answerAfterMs);
      return new Response(null, { status });
    },
  });
  cleanups.push(() => server.stop(true));
  return { heard, url: `http://127.0.0.1:${server.port}` };
}

function logging() {
  const lines: string[] = [];
  const write = (message: string) => {
    lines.push(message);
  };
  const logger: ProxyLogger = {
    debug: write,
    error: write,
    info: write,
    warn: write,
  };
  return { lines, logger };
}

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("not reached in 3s");
    await Bun.sleep(5);
  }
}

/**
 * Waits for the report whose request makes `heard` true to settle. The
 * request is kept before its answer is read, and what is due next counts
 * from the answer: a clock moved in between sets it from the new time. A
 * look reads the interfaces again, counted by `reads`, only when no report
 * is on its way.
 */
async function settled(
  heard: () => boolean,
  reads: () => number,
): Promise<void> {
  await until(heard);
  const before = reads();
  await until(() => reads() > before);
}

describe("startAddressReports", () => {
  test("every interface address goes to the authorizer at once, under the proxy's bearer and one instance id", async () => {
    const { heard, url } = authorizer();
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "fixture",
      logger: logging().logger,
      interfaces: () => ["172.30.0.6", "127.0.0.1", "10.244.46.3", "127.0.0.1"],
    });
    cleanups.push(reports.stop);
    await until(() => heard.length === 1);
    expect(heard[0]).toEqual({
      authorization: "Bearer fixture",
      path: "/component-addresses",
      body: {
        instance: expect.stringMatching(/^[0-9a-f-]{36}$/),
        addresses: ["10.244.46.3", "127.0.0.1", "172.30.0.6"],
      },
    });
  });

  test("a network joined after the start is reported within the watch, under the same instance id", async () => {
    const { heard, url } = authorizer();
    const addresses = ["172.30.0.6"];
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "fixture",
      logger: logging().logger,
      interfaces: () => addresses,
      watchMs: 5,
    });
    cleanups.push(reports.stop);
    await until(() => heard.length === 1);
    await Bun.sleep(40);
    // Unchanged, nothing more is sent before the repeat is due.
    expect(heard).toHaveLength(1);
    addresses.push("10.244.46.3");
    await until(() => heard.length === 2);
    const [first, second] = heard.map(
      (one) => one.body as { instance: string; addresses: string[] },
    );
    expect(second?.addresses).toEqual(["10.244.46.3", "172.30.0.6"]);
    expect(second?.instance).toBe(first?.instance as string);
  });

  test("the same addresses are sent again when the repeat is due, so the row stays read", async () => {
    // Answered late: the request is kept well before its report settles.
    const { heard, url } = authorizer([], 20);
    let clock = 0;
    let reads = 0;
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "fixture",
      logger: logging().logger,
      interfaces: () => {
        reads += 1;
        return ["172.30.0.6"];
      },
      watchMs: 5,
      repeatMs: 30_000,
      now: () => clock,
    });
    cleanups.push(reports.stop);
    await settled(
      () => heard.length === 1,
      () => reads,
    );
    clock = 29_999;
    await Bun.sleep(40);
    expect(heard).toHaveLength(1);
    clock = 30_000;
    await until(() => heard.length === 2);
  });

  test("a report the authorizer does not take is told once and tried again: soon while none has landed, and soon again while the API is away once one has", async () => {
    // An API from before reports answers 404; one whose database is away 503.
    const { heard, url } = authorizer([404, 503, 503, 503, 204, 503, 204]);
    const { lines, logger } = logging();
    let clock = 0;
    let reads = 0;
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "fixture",
      logger,
      interfaces: () => {
        reads += 1;
        return ["172.30.0.6"];
      },
      watchMs: 5,
      retryMs: 5_000,
      now: () => clock,
      random: () => 0.5,
    });
    cleanups.push(reports.stop);
    // Sent at `at` and not a moment before, as the n-th report. The clock
    // moves on only once that one has settled: a look reads the interfaces
    // again only when no report is on its way.
    const sentAt = async (at: number, n: number) => {
      clock = at - 1;
      await Bun.sleep(40);
      expect(heard).toHaveLength(n - 1);
      clock = at;
      await until(() => heard.length === n);
      const before = reads;
      await until(() => reads > before);
    };
    await until(() => heard.length === 1 && reads > 1);
    // None landed: the API may be starting, and holds everything private
    // closed until one does. Soon, then a second apart, never hammered.
    await sentAt(250, 2);
    await sentAt(750, 3);
    await sentAt(1_750, 4);
    await sentAt(2_750, 5);
    // Landed; the repeat fails as the API restarts, and the next is soon
    // again from the first wait, not after the pause.
    await sentAt(12_750, 6);
    await sentAt(13_000, 7);
    await until(() => lines.length === 4);
    expect(lines).toEqual([
      "Own addresses not reported; the API registers and grants nothing private while it cannot tell them",
      "Own addresses reported",
      "Own addresses not reported; the API registers and grants nothing private while it cannot tell them",
      "Own addresses reported",
    ]);
  });

  test("once a report has landed, a refusal the API answers as itself waits the pause; a 404 or a 5xx is tried again soon", async () => {
    for (const [status, wait] of [
      [401, 5_000],
      [400, 5_000],
      [409, 5_000],
      [404, 250],
      [500, 250],
      [502, 250],
      [503, 250],
    ] as const) {
      // Answered late: each request is kept well before its report settles.
      const { heard, url } = authorizer([204, status, 204], 20);
      const { logger } = logging();
      let clock = 0;
      let reads = 0;
      const reports = startAddressReports({
        authorizerUrl: url,
        token: "t",
        logger,
        interfaces: () => {
          reads += 1;
          return ["172.30.0.6"];
        },
        watchMs: 5,
        repeatMs: 10_000,
        retryMs: 5_000,
        now: () => clock,
        random: () => 0.5,
      });
      cleanups.push(reports.stop);
      await settled(
        () => heard.length === 1,
        () => reads,
      );
      clock = 10_000;
      await settled(
        () => heard.length === 2,
        () => reads,
      );
      clock = 10_000 + wait - 1;
      await Bun.sleep(40);
      expect([status, heard.length]).toEqual([status, 2]);
      clock = 10_000 + wait;
      await until(() => heard.length === 3);
    }
  });

  test("a failed report is tried again when its wait is over, not at the next watch", async () => {
    const { heard, url } = authorizer([503, 204]);
    const at: number[] = [];
    const { logger } = logging();
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "t",
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 60_000,
      random: () => 0.5,
    });
    cleanups.push(reports.stop);
    await until(() => heard.length === 1);
    at.push(performance.now());
    await until(() => heard.length === 2);
    at.push(performance.now());
    const waited = (at[1] as number) - (at[0] as number);
    expect(waited).toBeGreaterThanOrEqual(200);
    expect(waited).toBeLessThan(1_000);
  });

  test("once a report has landed, an API that closes the connection is tried again soon", async () => {
    // A connection refused or cut is a fetch that throws: the API restarting.
    let opened = 0;
    const server = Bun.listen({
      hostname: "127.0.0.1",
      port: 0,
      socket: {
        open(socket) {
          opened += 1;
          if (opened !== 1) socket.end();
        },
        data(socket) {
          socket.end("HTTP/1.1 204 No Content\r\nConnection: close\r\n\r\n");
        },
      },
    });
    cleanups.push(() => server.stop(true));
    const { logger } = logging();
    let clock = 0;
    const reports = startAddressReports({
      authorizerUrl: `http://127.0.0.1:${server.port}`,
      token: "t",
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 5,
      repeatMs: 10_000,
      retryMs: 5_000,
      now: () => clock,
      random: () => 0.5,
    });
    cleanups.push(reports.stop);
    await until(() => opened === 1);
    await Bun.sleep(30);
    clock = 10_000;
    await until(() => opened === 2);
    await Bun.sleep(30);
    clock = 10_249;
    await Bun.sleep(40);
    expect(opened).toBe(2);
    clock = 10_250;
    await until(() => opened === 3);
  });

  test("an API that stays away is tried again soon for a minute of failures, then every pause", async () => {
    let refused = 0;
    let clock = 0;
    const tried: number[] = [];
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      fetch: async (request) => {
        await request.json();
        tried.push(clock);
        refused += 1;
        return new Response(null, { status: 503 });
      },
    });
    cleanups.push(() => server.stop(true));
    const { logger } = logging();
    const reports = startAddressReports({
      authorizerUrl: `http://127.0.0.1:${server.port}`,
      token: "t",
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 5,
      retryMs: 5_000,
      now: () => clock,
      random: () => 0.5,
    });
    cleanups.push(reports.stop);
    await until(() => refused === 1);
    // The answer is read before the clock moves on: its retry is due from now.
    await Bun.sleep(30);
    // A second apart until the run of failures is a minute old.
    clock = 59_999;
    await until(() => refused === 2);
    await Bun.sleep(30);
    clock = 60_999;
    await until(() => refused === 3);
    await Bun.sleep(30);
    // A minute in: the pause.
    clock = 65_998;
    await Bun.sleep(40);
    expect(refused).toBe(3);
    clock = 65_999;
    await until(() => refused === 4);
  });

  test("addresses that change inside the pause after a failure are sent at once", async () => {
    const { heard, url } = authorizer([503, 503]);
    const addresses = ["172.30.0.6"];
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "fixture",
      logger: logging().logger,
      interfaces: () => addresses,
      watchMs: 5,
      retryMs: 60_000,
      // Never due: only the change sends it.
      now: () => 0,
    });
    cleanups.push(reports.stop);
    await until(() => heard.length === 1);
    await Bun.sleep(40);
    expect(heard).toHaveLength(1);
    addresses.push("10.244.46.3");
    await until(() => heard.length === 2);
    expect((heard[1]?.body as { addresses: string[] }).addresses).toEqual([
      "10.244.46.3",
      "172.30.0.6",
    ]);
  });

  test("each start reports under an id of its own, made at random", async () => {
    const { heard, url } = authorizer();
    for (let start = 0; start < 3; start += 1) {
      const reports = startAddressReports({
        authorizerUrl: url,
        token: "fixture",
        logger: logging().logger,
        interfaces: () => ["172.30.0.6"],
      });
      cleanups.push(reports.stop);
      await until(() => heard.length === start + 1);
    }
    const ids = heard.map((one) => (one.body as { instance: string }).instance);
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  test("an authorizer that cannot be reached is told once and tried again", async () => {
    const { lines, logger } = logging();
    const reports = startAddressReports({
      // Nothing listens there.
      authorizerUrl: "http://127.0.0.1:1",
      token: "fixture",
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 5,
      retryMs: 10,
    });
    cleanups.push(reports.stop);
    await until(() => lines.length === 1);
    await Bun.sleep(60);
    expect(lines).toHaveLength(1);
  });

  test("addresses that change while a report is on its way go out when it lands, not a tick later", async () => {
    const sent: string[][] = [];
    let release: () => void = () => undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const { addresses } = (await request.json()) as {
          addresses: string[];
        };
        sent.push(addresses);
        if (sent.length === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return new Response(null, { status: 204 });
      },
    });
    cleanups.push(() => server.stop(true));
    const addresses = ["172.30.0.6"];
    const reports = startAddressReports({
      authorizerUrl: `http://127.0.0.1:${server.port}`,
      token: "bearer-of-the-proxy",
      logger: logging().logger,
      interfaces: () => addresses,
      // No tick comes in time: only the look after the send can send it.
      watchMs: 60_000,
    });
    cleanups.push(reports.stop);
    await until(() => sent.length === 1);
    addresses.push("10.244.46.3");
    release();
    await until(() => sent.length === 2);
    expect(sent[1]).toEqual(["10.244.46.3", "172.30.0.6"]);
  });

  test("a failure is logged by its status or its error's name, and the instance id goes into no line", async () => {
    const fields: unknown[] = [];
    const keep = (_message: string, more?: unknown) => {
      fields.push(more);
    };
    const logger: ProxyLogger = {
      debug: keep,
      error: keep,
      info: keep,
      warn: keep,
    };
    const { heard, url } = authorizer([503]);
    const refused = startAddressReports({
      authorizerUrl: url,
      token: "bearer-of-the-proxy",
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 5,
      retryMs: 10,
    });
    cleanups.push(refused.stop);
    await until(() => heard.length === 2 && fields.length === 2);
    refused.stop();
    const unreachable = startAddressReports({
      // Nothing listens there.
      authorizerUrl: "http://127.0.0.1:1",
      token: "bearer-of-the-proxy",
      logger,
      interfaces: () => ["172.30.0.6"],
    });
    cleanups.push(unreachable.stop);
    await until(() => fields.length === 3);
    expect(fields).toEqual([
      { error: "status 503" },
      {},
      // A name: no message, which may spell out what was sent.
      { error: expect.stringMatching(/^[A-Za-z]+$/) },
    ]);
    const instance = (heard[0]?.body as { instance: string }).instance;
    expect(JSON.stringify(fields)).not.toContain(instance);
  });

  test("interfaces that cannot be read are told once and read again at the next tick", async () => {
    const { heard, url } = authorizer();
    const { lines, logger } = logging();
    let broken = true;
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "bearer-of-the-proxy",
      logger,
      interfaces: () => {
        if (broken) throw new Error("uv_interface_addresses");
        return ["172.30.0.6"];
      },
      watchMs: 5,
      retryMs: 60_000,
    });
    cleanups.push(reports.stop);
    await until(() => lines.length === 1);
    await Bun.sleep(40);
    expect(lines).toHaveLength(1);
    expect(heard).toEqual([]);
    broken = false;
    await until(() => heard.length === 1);
  });

  test("after interfaces could not be read, the same addresses are sent again at once, not when the repeat is due", async () => {
    const { heard, url } = authorizer();
    let broken = false;
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "bearer-of-the-proxy",
      logger: logging().logger,
      interfaces: () => {
        if (broken) throw new Error("uv_interface_addresses");
        return ["172.30.0.6"];
      },
      watchMs: 5,
      repeatMs: 60_000,
    });
    cleanups.push(reports.stop);
    await until(() => heard.length === 1);
    broken = true;
    await Bun.sleep(40);
    broken = false;
    await until(() => heard.length === 2);
  });

  test("stopping says so once, under the same instance id, and nothing is sent after it", async () => {
    const { heard, url } = authorizer();
    const addresses = ["172.30.0.6"];
    let clock = 0;
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "t".repeat(40),
      logger: logging().logger,
      interfaces: () => addresses,
      watchMs: 60_000,
      repeatMs: 10,
      now: () => clock,
    });
    await until(() => heard.length === 1);
    addresses.push("10.244.46.3");
    await Promise.all([reports.stop(), reports.stop()]);
    const instance = (heard[0]?.body as { instance: string }).instance;
    expect(heard.map((one) => one.body)).toEqual([
      { instance, addresses: ["172.30.0.6"] },
      // The word marks the row the reports wrote; the interfaces are not
      // read for it.
      { instance, addresses: ["172.30.0.6"], stopped: true },
    ]);
    expect(heard[1]?.path).toBe("/component-addresses");
    clock = 60_000;
    addresses.push("10.244.46.4");
    await Bun.sleep(40);
    await reports.stop();
    expect(heard).toHaveLength(2);
  });

  test("while the API has taken no report a stop says nothing: there is no row to mark", async () => {
    const { heard, url } = authorizer([503]);
    const { lines, logger } = logging();
    const reports = startAddressReports({
      authorizerUrl: url,
      token: "t".repeat(40),
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 60_000,
    });
    await until(() => heard.length === 1 && lines.length === 1);
    await reports.stop();
    expect(heard).toHaveLength(1);
    // The one line is of the report that failed, not of a stop unsaid.
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain("Own addresses not reported");
  });

  test("a report on its way lands before the one that says stopped", async () => {
    const landed: unknown[] = [];
    let release: () => void = () => undefined;
    const server = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { stopped?: true };
        if (body.stopped !== true) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        landed.push(body.stopped);
        return new Response(null, { status: 204 });
      },
    });
    cleanups.push(() => server.stop(true));
    const reports = startAddressReports({
      authorizerUrl: `http://127.0.0.1:${server.port}`,
      token: "t".repeat(40),
      logger: logging().logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 60_000,
    });
    await Bun.sleep(30);
    const stopping = reports.stop();
    await Bun.sleep(40);
    expect(landed).toEqual([]);
    release();
    await stopping;
    expect(landed).toEqual([undefined, true]);
  });

  test("a stop the authorizer does not take, or does not answer in time, still ends, and the log says it was not said", async () => {
    // An API from before the word answers 400 to a field it does not know.
    const { heard, url } = authorizer([204, 400]);
    const { lines, logger } = logging();
    const refused = startAddressReports({
      authorizerUrl: url,
      token: "t".repeat(40),
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 60_000,
    });
    await until(() => heard.length === 1);
    await refused.stop();
    expect(heard).toHaveLength(2);
    // Its own line: not the one for addresses the API cannot tell.
    const unsaid =
      "Stop not reported; for up to 45 seconds this proxy's last report stands for whatever answers at its addresses";
    expect(lines).toEqual([unsaid]);

    const silentServer = Bun.serve({
      hostname: "127.0.0.1",
      port: 0,
      async fetch(request) {
        const body = (await request.json()) as { stopped?: true };
        if (body.stopped === true) await Bun.sleep(5_000);
        return new Response(null, { status: 204 });
      },
    });
    cleanups.push(() => silentServer.stop(true));
    const held = startAddressReports({
      authorizerUrl: `http://127.0.0.1:${silentServer.port}`,
      token: "t".repeat(40),
      logger,
      interfaces: () => ["172.30.0.6"],
      watchMs: 60_000,
      stopTimeoutMs: 50,
    });
    await Bun.sleep(30);
    const before = Date.now();
    await held.stop();
    expect(Date.now() - before).toBeLessThan(2_000);
    expect(lines).toEqual([unsaid, unsaid]);
  });

  test("the host's interfaces hold loopback", () => {
    expect(interfaceAddresses()).toContain("127.0.0.1");
  });
});

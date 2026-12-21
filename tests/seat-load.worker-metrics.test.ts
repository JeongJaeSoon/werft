import { describe, expect, test } from "bun:test";
import { READ_RETRY_DELAYS_MS } from "../apps/web/src/api/retry.ts";
import {
  api503ByRoute,
  api503Key,
  beatWhileLeased,
  countLockWaits,
  dist,
  HumanLine,
  isProxyRefusal,
  LeaseClock,
  lockWaitTable,
  noData,
  passPhases,
  phaseSummary,
  proxy503ByPath,
  type Reply,
  Reservoir,
  replyKind,
  requestGrade,
  rssByConnections,
  sendUntilSettled,
  waitSummary,
  wholeMs,
} from "../scripts/seat-load/worker-metrics.ts";

const envelope = (status: number, code: string, retryable: boolean): Reply => ({
  status,
  body: JSON.stringify({ error: { code, message: "m", retryable } }),
});

describe("replyKind reads an answer as the real worker does", () => {
  test("2xx is ok, a proxy's plain-text 5xx and 429 are retried", () => {
    expect(replyKind({ status: 200, body: "{}" })).toBe("ok");
    expect(replyKind({ status: 503, body: "proxy busy" })).toBe("retry");
    expect(replyKind({ status: 502, body: "" })).toBe("retry");
    expect(replyKind({ status: 429, body: "slow down" })).toBe("retry");
    expect(replyKind({ status: 400, body: "bad" })).toBe("refused");
    expect(replyKind(null)).toBe("retry");
  });

  test("the envelope's code and retryable decide over the status", () => {
    expect(replyKind(envelope(503, "UNAVAILABLE", true))).toBe("retry");
    expect(replyKind(envelope(409, "STALE_EPOCH", false))).toBe("lost");
    expect(replyKind(envelope(401, "UNAUTHORIZED", false))).toBe("lost");
    expect(replyKind(envelope(409, "LEASE_EXPIRED", true))).toBe("lost");
    expect(replyKind(envelope(400, "BAD_REQUEST", false))).toBe("refused");
  });
});

describe("sendUntilSettled", () => {
  const scripted = (answers: (Reply | Error)[]) => {
    let sent = 0;
    return {
      sent: () => sent,
      send: async () => {
        const answer = answers[Math.min(sent, answers.length - 1)];
        sent += 1;
        if (answer instanceof Error) throw answer;
        return answer as Reply;
      },
    };
  };

  test("sends again through proxy refusals and a cut connection until ok", async () => {
    const calls = scripted([
      { status: 503, body: "connection limit" },
      new Error("connection closed"),
      envelope(503, "UNAVAILABLE", true),
      { status: 200, body: '{"ok":true}' },
    ]);
    const waits: number[] = [];
    let retries = 0;
    const settled = await sendUntilSettled(calls.send, {
      intervalMs: 500,
      giveUp: () => false,
      onRetry: () => {
        retries += 1;
      },
      sleep: async (ms) => {
        waits.push(ms);
      },
    });
    expect(settled).toEqual({
      kind: "ok",
      reply: { status: 200, body: '{"ok":true}' },
    });
    expect(calls.sent()).toBe(4);
    expect(retries).toBe(3);
    expect(waits).toEqual([500, 500, 500]);
  });

  test("ownership lost and a plain refusal end it on the first answer", async () => {
    for (const answer of [
      envelope(409, "STALE_EPOCH", false),
      envelope(400, "BAD_REQUEST", false),
    ]) {
      const calls = scripted([answer]);
      const settled = await sendUntilSettled(calls.send, {
        intervalMs: 500,
        giveUp: () => false,
        sleep: async () => {},
      });
      expect(settled.kind).toBe(answer.status === 409 ? "lost" : "refused");
      expect(calls.sent()).toBe(1);
    }
  });

  test("what gave up during the wait sends nothing more", async () => {
    const calls = scripted([{ status: 503, body: "busy" }]);
    let waited = false;
    const settled = await sendUntilSettled(calls.send, {
      intervalMs: 1000,
      giveUp: () => waited,
      sleep: async () => {
        waited = true;
      },
    });
    expect(settled).toEqual({ kind: "gave_up" });
    expect(calls.sent()).toBe(1);
  });
});

describe("beatWhileLeased", () => {
  // Timers that fire only when the test moves the clock to them, `early` ms
  // before the instant they were set for.
  const fakeClock = (early = 0) => {
    let now = 0;
    const timers: { due: number; fire: () => void }[] = [];
    const asked: number[] = [];
    return {
      now: () => now,
      asked,
      sleep: (ms: number) =>
        new Promise<void>((fire) => {
          asked.push(ms);
          timers.push({ due: now + ms - early, fire });
        }),
      async run<T>(loop: Promise<T>): Promise<T> {
        let ended = false;
        void loop.finally(() => {
          ended = true;
        });
        for (let fired = 0; fired < 1_000 && !ended; fired += 1) {
          timers.sort((a, b) => a.due - b.due);
          const timer = timers.shift();
          if (timer) {
            now = Math.max(now, timer.due);
            timer.fire();
          }
          await new Promise((settle) => setImmediate(settle));
        }
        if (!ended) throw new Error("the beat loop did not end");
        return await loop;
      },
    };
  };

  test("whole milliseconds, never fewer than asked", () => {
    expect(wholeMs(18_000.4)).toBe(18_001);
    expect(wholeMs(0.3)).toBe(1);
    expect(wholeMs(2_000)).toBe(2_000);
    expect(wholeMs(-5)).toBe(0);
  });

  test("a gateway that never answers gets one beat, and the lease is given up at its end though each timer fires 0.4 ms early", async () => {
    const clock = fakeClock(0.4);
    let beats = 0;
    const ended = await clock.run(
      beatWhileLeased({
        intervalMs: 2_000,
        leaseLeft: () => 20_000 - clock.now(),
        stopped: () => false,
        beat: () => {
          beats += 1;
          return new Promise(() => {});
        },
        sleep: clock.sleep,
      }),
    );
    expect(ended).toBe("gave_up");
    expect(beats).toBe(1);
    expect(clock.asked).toEqual([2_000, 18_001]);
    expect(clock.now()).toBeGreaterThanOrEqual(20_000);
  });

  test("answered beats go out an interval apart and keep the lease", async () => {
    const clock = fakeClock();
    let leaseEnds = 20_000;
    const sentAt: number[] = [];
    const ended = await clock.run(
      beatWhileLeased({
        intervalMs: 2_000,
        leaseLeft: () => leaseEnds - clock.now(),
        stopped: () => sentAt.length >= 3,
        beat: async () => {
          sentAt.push(clock.now());
          leaseEnds = clock.now() + 20_000;
        },
        sleep: clock.sleep,
      }),
    );
    expect(ended).toBe("stopped");
    expect(sentAt).toEqual([2_000, 4_000, 6_000]);
  });

  test("with 3 s of lease left the beat goes out after half of it", async () => {
    const clock = fakeClock();
    let beats = 0;
    const ended = await clock.run(
      beatWhileLeased({
        intervalMs: 2_000,
        leaseLeft: () => 3_000 - clock.now(),
        stopped: () => false,
        beat: () => {
          beats += 1;
          return new Promise(() => {});
        },
        sleep: clock.sleep,
      }),
    );
    expect(ended).toBe("gave_up");
    expect(beats).toBe(1);
    expect(clock.asked).toEqual([1_500, 1_500]);
  });

  test("refused beats are sent again an interval apart until the lease ends", async () => {
    const clock = fakeClock();
    const sentAt: number[] = [];
    const ended = await clock.run(
      beatWhileLeased({
        intervalMs: 2_000,
        leaseLeft: () => 7_000 - clock.now(),
        stopped: () => false,
        beat: () => {
          sentAt.push(clock.now());
          return Promise.reject(new Error("connection closed"));
        },
        sleep: clock.sleep,
      }),
    );
    expect(ended).toBe("gave_up");
    // 2 s, 2 s, then half of what is left each time, down to the last
    // millisecond: every beat after a wait, none at or after the lease's end.
    expect(sentAt).toEqual([
      2_000, 4_000, 5_500, 6_250, 6_625, 6_812, 6_906, 6_953, 6_976, 6_988,
      6_994, 6_997, 6_998, 6_999,
    ]);
  });

  test("a worker stopped during the wait sends no beat", async () => {
    const clock = fakeClock();
    let beats = 0;
    const ended = await clock.run(
      beatWhileLeased({
        intervalMs: 2_000,
        leaseLeft: () => 20_000 - clock.now(),
        stopped: () => clock.now() >= 2_000,
        beat: async () => {
          beats += 1;
        },
        sleep: clock.sleep,
      }),
    );
    expect(ended).toBe("stopped");
    expect(beats).toBe(0);
  });

  test("a lease already over is given up with no beat and no wait", async () => {
    const clock = fakeClock();
    let beats = 0;
    const ended = await beatWhileLeased({
      intervalMs: 2_000,
      leaseLeft: () => 0,
      stopped: () => false,
      beat: async () => {
        beats += 1;
      },
      sleep: clock.sleep,
    });
    expect(ended).toBe("gave_up");
    expect(beats).toBe(0);
    expect(clock.asked).toEqual([]);
  });
});

describe("LeaseClock", () => {
  test("a lease of 30 s with no beat accepted is given up 20 s after its send", () => {
    const lease = new LeaseClock(1_000, 30_000);
    expect(lease.left(1_000)).toBe(20_000);
    expect(lease.left(20_999)).toBe(1);
    expect(lease.left(21_000)).toBe(0);
  });

  test("an accepted beat moves it on; an older grant never shortens it", () => {
    const lease = new LeaseClock(0, 30_000);
    lease.renew(15_000, 30_000);
    expect(lease.left(34_999)).toBe(1);
    lease.renew(2_000, 30_000);
    expect(lease.left(34_999)).toBe(1);
  });
});

describe("summaries say 값 없음 with no samples", () => {
  test("pool checkout waits", () => {
    expect(waitSummary(new Reservoir())).toEqual(noData);
    const waits = new Reservoir();
    for (let v = 1; v <= 100; v += 1) waits.add(v);
    expect(waitSummary(waits)).toEqual({
      n: 100,
      sampled: 100,
      p50_ms: 50,
      p95_ms: 95,
      max_ms: 100,
    });
  });

  test("the reservoir keeps its size and counts every value", () => {
    const waits = new Reservoir(10, () => 0.5);
    for (let v = 0; v < 1_000; v += 1) waits.add(v);
    expect(waits.seen).toBe(1_000);
    expect(waits.kept.length).toBe(10);
    expect(waitSummary(waits)).toMatchObject({ n: 1_000, sampled: 10 });
  });

  test("lock waits with their blockers", () => {
    const counts = new Map<string, Map<string, number>>();
    expect(lockWaitTable(counts)).toEqual(noData);
    countLockWaits(counts, [
      { statement: "object: commit", blocker: "active: commit" },
      { statement: "object: commit", blocker: "active: commit" },
      { statement: "object: commit", blocker: null },
      {
        statement: "transactionid: with fence_locked",
        blocker: "idle in transaction: select 1",
      },
    ]);
    expect(lockWaitTable(counts)).toEqual([
      {
        statement: "object: commit",
        samples: 3,
        blocked_by: [
          { statement: "active: commit", samples: 2 },
          { statement: "값 없음", samples: 1 },
        ],
      },
      {
        statement: "transactionid: with fence_locked",
        samples: 1,
        blocked_by: [
          { statement: "idle in transaction: select 1", samples: 1 },
        ],
      },
    ]);
  });

  test("scan and fill time within a pass", () => {
    expect(
      passPhases({ start: 100, scanEnd: 400, fillStart: 450, fillEnd: 1450 }),
    ).toEqual({ scan_ms: 300, fill_ms: 1000 });
    expect(passPhases({ start: 100, scanEnd: 400 })).toEqual({
      scan_ms: 300,
      fill_ms: null,
    });
    expect(phaseSummary([])).toEqual({ scan_ms: noData, fill_ms: noData });
    expect(phaseSummary([{ scan_ms: 300, fill_ms: null }])).toMatchObject({
      scan_ms: { n: 1, p50: 300 },
      fill_ms: noData,
    });
  });

  test("proxy RSS by bands of open links", () => {
    expect(rssByConnections([])).toEqual(noData);
    const mib = 2 ** 20;
    expect(
      rssByConnections([
        { connections: 10, rssBytes: 100 * mib },
        { connections: 200, rssBytes: 120 * mib },
        { connections: 260, rssBytes: 150 * mib },
      ]),
    ).toEqual([
      {
        connections_from: 0,
        connections_to: 249,
        samples: 2,
        rss_mib_p50: 100,
        rss_mib_max: 120,
      },
      {
        connections_from: 250,
        connections_to: 499,
        samples: 1,
        rss_mib_p50: 150,
        rss_mib_max: 150,
      },
    ]);
  });
});

describe("proxy 503 by path", () => {
  test("only the proxy's plain-text 503 counts, not the gateway's envelope", () => {
    expect(
      isProxyRefusal({
        status: 503,
        body: "proxy is at its connection limit\n",
      }),
    ).toBe(true);
    expect(isProxyRefusal(envelope(503, "UNAVAILABLE", true))).toBe(false);
    expect(isProxyRefusal({ status: 502, body: "upstream" })).toBe(false);
  });

  test("heartbeat, poll and finalize apart, the rest together by route", () => {
    const zero = {
      heartbeat: 0,
      pending_control: 0,
      finalize: 0,
      other: { total: 0, by_route: {} },
    };
    expect(proxy503ByPath(new Map())).toEqual(zero);
    expect(
      proxy503ByPath(
        new Map([
          ["/heartbeat", 7],
          ["/pending-control", 5],
          ["/finalize", 2],
          ["/bootstrap-claim", 3],
          ["/next-input", 4],
        ]),
      ),
    ).toEqual({
      heartbeat: 7,
      pending_control: 5,
      finalize: 2,
      other: {
        total: 7,
        by_route: { "/bootstrap-claim": 3, "/next-input": 4 },
      },
    });
  });
});

describe("API 503s by route and code", () => {
  test("the key names the method, the path with the session folded, and the code", () => {
    const id = crypto.randomUUID();
    const code = (c: string) => envelope(503, c, true).body;
    expect(api503Key("POST", "/internal/worker/heartbeat", code("X"))).toBe(
      "POST /internal/worker/heartbeat X",
    );
    expect(api503Key("GET", `/v1/sessions/${id}`, code("X"))).toBe(
      "GET /v1/sessions/:id X",
    );
    expect(api503Key("POST", `/v1/sessions/${id}/messages`, code("X"))).toBe(
      "POST /v1/sessions/:id/messages X",
    );
    expect(api503Key("GET", "/v1/sessions", "proxy busy")).toBe(
      "GET /v1/sessions plain_text",
    );
  });

  test("an answer whose code is not a string has no code", () => {
    const route = "POST /internal/worker/heartbeat";
    for (const body of [
      JSON.stringify({ error: { code: 503 } }),
      JSON.stringify({ error: { code: { reason: "x" } } }),
      JSON.stringify({ error: {} }),
      JSON.stringify({ error: null }),
      "null",
      "",
    ])
      expect(api503Key("POST", "/internal/worker/heartbeat", body)).toBe(
        `${route} plain_text`,
      );
  });

  test("totals per route, codes counted apart", () => {
    expect(api503ByRoute(new Map())).toEqual({});
    expect(
      api503ByRoute(
        new Map([
          ["POST /internal/worker/heartbeat REQUEST_DEADLINE", 3],
          ["POST /internal/worker/heartbeat plain_text", 2],
          ["GET /v1/sessions/:id REQUEST_DEADLINE", 4],
        ]),
      ),
    ).toEqual({
      "POST /internal/worker/heartbeat": {
        total: 5,
        by_code: { REQUEST_DEADLINE: 3, plain_text: 2 },
      },
      "GET /v1/sessions/:id": { total: 4, by_code: { REQUEST_DEADLINE: 4 } },
    });
  });
});

describe("requestGrade", () => {
  test("finishing work, a person's request and the rest apart", () => {
    const id = crypto.randomUUID();
    expect(requestGrade("/internal/worker/finalize")).toBe("1_finalize");
    expect(requestGrade("/internal/worker/release")).toBe("1_finalize");
    expect(requestGrade(`/v1/sessions/${id}`)).toBe("2_person");
    expect(requestGrade(`/v1/sessions/${id}/messages`)).toBe("2_person");
    for (const route of [
      "bootstrap-claim",
      "heartbeat",
      "next-input",
      "pending-control",
    ])
      expect(requestGrade(`/internal/worker/${route}`)).toBe("3_other");
  });
});

describe("HumanLine counts a person's 503s as the console meets them", () => {
  const answer = (status: number, headers: Record<string, string> = {}) =>
    new Response(JSON.stringify({ error: { code: "BACKEND_UNAVAILABLE" } }), {
      status,
      headers,
    });
  // Answers in turn, the last one again; how many attempts were sent.
  const scripted = (answers: (Response | Error)[]) => {
    let sent = 0;
    return {
      sent: () => sent,
      fetch: async () => {
        const next = answers[Math.min(sent, answers.length - 1)];
        sent += 1;
        if (next instanceof Error) throw next;
        return (next as Response).clone();
      },
    };
  };
  const noWaits = READ_RETRY_DELAYS_MS.map(() => 0);
  const read = () => new Request("http://api.invalid/v1/sessions/s");

  test("a 503 the console sends again is received, not left", async () => {
    const server = scripted([answer(503), answer(200)]);
    const line = new HumanLine(server.fetch, noWaits);
    const response = await line.send("read", read());
    expect(response?.status).toBe(200);
    expect(line.counts.read).toEqual({
      requests: 1,
      received_503: 1,
      left_503: 0,
      failed: 0,
    });
    expect(line.summary().statuses).toEqual({ "read 200": 1 });
  });

  test("a read the console gives up on is every attempt received, one left", async () => {
    const server = scripted([answer(503)]);
    const line = new HumanLine(server.fetch, noWaits);
    expect((await line.send("read", read()))?.status).toBe(503);
    // The console's own rule: one attempt and one more per wait it holds.
    expect(server.sent()).toBe(READ_RETRY_DELAYS_MS.length + 1);
    expect(line.counts.read.received_503).toBe(READ_RETRY_DELAYS_MS.length + 1);
    expect(line.counts.read.left_503).toBe(1);
  });

  test("another failure is not a 503 by route", async () => {
    const line = new HumanLine(scripted([answer(500)]).fetch, noWaits);
    const write = new Request("http://api.invalid/v1/sessions/s/messages", {
      method: "POST",
      body: "{}",
    });
    expect((await line.send("send", write))?.status).toBe(500);
    expect(line.summary().received_503_by_route).toEqual({});
  });

  test("every received 503 is counted by the route it was sent to", async () => {
    const id = crypto.randomUUID();
    const server = scripted([answer(503), answer(200), answer(503)]);
    const line = new HumanLine(server.fetch, noWaits);
    await line.send(
      "read",
      new Request(`http://api.invalid/v1/sessions/${id}`),
    );
    const write = new Request(`http://api.invalid/v1/sessions/${id}/messages`, {
      method: "POST",
      body: "{}",
    });
    await line.send("send", write);
    expect(line.summary().received_503_by_route).toEqual({
      "GET /v1/sessions/:id": {
        total: 1,
        by_code: { BACKEND_UNAVAILABLE: 1 },
      },
      "POST /v1/sessions/:id/messages": {
        total: 1,
        by_code: { BACKEND_UNAVAILABLE: 1 },
      },
    });
  });

  test("a write with no key is sent once, its 503 received and left", async () => {
    const server = scripted([answer(503), answer(200)]);
    const line = new HumanLine(server.fetch, noWaits);
    const write = new Request("http://api.invalid/v1/sessions/s/messages", {
      method: "POST",
      body: "{}",
    });
    expect((await line.send("send", write))?.status).toBe(503);
    expect(server.sent()).toBe(1);
    expect(line.counts.send).toEqual({
      requests: 1,
      received_503: 1,
      left_503: 1,
      failed: 0,
    });
    expect(line.counts.read.requests).toBe(0);
  });

  test("no answer at all is failed, with nothing received", async () => {
    const server = scripted([new Error("connection refused")]);
    const line = new HumanLine(server.fetch, noWaits);
    expect(await line.send("read", read())).toBeNull();
    expect(line.counts.read).toEqual({
      requests: 1,
      received_503: 0,
      left_503: 0,
      failed: 1,
    });
  });

  test("the time each took, and 값 없음 for a kind never sent", async () => {
    let now = 0;
    const line = new HumanLine(
      async () => {
        now += 40;
        return answer(200);
      },
      noWaits,
      () => now,
    );
    await line.send("read", read());
    const summary = line.summary();
    expect(summary.read.ms).toMatchObject({ n: 1, p50: 40, max: 40 });
    expect(summary.send.ms).toEqual(noData);
  });
});

describe("dist", () => {
  test("a run's million samples have a max", () => {
    const values = Array.from({ length: 1_000_000 }, (_, i) => i);
    expect(dist(values).max).toBe(999_999);
  });
});

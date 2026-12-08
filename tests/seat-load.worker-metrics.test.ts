import { describe, expect, test } from "bun:test";
import {
  countLockWaits,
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
  rssByConnections,
  sendUntilSettled,
  waitSummary,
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

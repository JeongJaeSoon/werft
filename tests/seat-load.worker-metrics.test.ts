import { describe, expect, test } from "bun:test";
import { READ_RETRY_DELAYS_MS } from "../apps/web/src/api/retry.ts";
import { HumanLine, noData } from "../scripts/seat-load/worker-metrics.ts";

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

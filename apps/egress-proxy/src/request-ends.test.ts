import { afterEach, describe, expect, test } from "bun:test";
import { startRequestEnds } from "./request-ends.ts";

type Batch = { ends: Array<Record<string, unknown>> };

const servers: Array<{ stop(force: boolean): void }> = [];
afterEach(() => {
  for (const server of servers.splice(0)) server.stop(true);
});

/** An API that answers each batch with the next status, 204 once out of them. */
function api(...statuses: number[]) {
  const batches: Batch[] = [];
  const server = Bun.serve({
    hostname: "127.0.0.1",
    port: 0,
    async fetch(request) {
      batches.push((await request.json()) as Batch);
      return new Response(null, { status: statuses.shift() ?? 204 });
    },
  });
  servers.push(server);
  const warned: string[] = [];
  const ends = startRequestEnds({
    authorizerUrl: `http://127.0.0.1:${server.port}`,
    token: crypto.randomUUID(),
    logger: {
      info: () => undefined,
      warn: (message) => warned.push(message),
      error: () => undefined,
    },
    // Only stop() sends.
    intervalMs: 3_600_000,
  });
  return { batches, ends, warned };
}

const ids = (batch: Batch | undefined) =>
  batch?.ends.map((end) => end.request_id);

describe("how API connection requests ended, as the proxy tells it", () => {
  test("a request is told once, with what it counted and how long ago it ended", async () => {
    const { batches, ends } = api();
    const exchange = ends.open("row-1");
    exchange.sent(3);
    exchange.sent(4);
    exchange.received(5);
    exchange.answered(201);
    exchange.end("done");
    exchange.end("client_closed");
    await Bun.sleep(30);
    await ends.stop();
    expect(batches).toHaveLength(1);
    expect(batches[0]?.ends).toMatchObject([
      {
        request_id: "row-1",
        status: 201,
        bytes_sent: 7,
        bytes_received: 5,
        end_reason: "done",
      },
    ]);
    expect(batches[0]?.ends[0]?.age_ms).toBeGreaterThanOrEqual(25);
    expect(batches[0]?.ends[0]).not.toHaveProperty("at");
  });

  test.each([503, 401])(
    "a batch answered %i is sent again",
    async (status) => {
      const { batches, ends, warned } = api(status);
      ends.open("row-1").end("done");
      await ends.stop();
      expect(warned).toContain("Egress request ends not sent at stop");
      await ends.stop();
      expect(batches.map(ids)).toEqual([["row-1"], ["row-1"]]);
      await ends.stop();
      expect(batches).toHaveLength(2);
    },
  );

  test.each([400, 404, 413])(
    "a batch answered %i is dropped, and said so",
    async (status) => {
      const { batches, ends, warned } = api(status);
      ends.open("row-1").end("done");
      await ends.stop();
      await ends.stop();
      expect(batches).toHaveLength(1);
      expect(warned).toEqual(["Egress request ends dropped"]);
    },
  );

  test("a request holds 250 ends at most, the rest following", async () => {
    const { batches, ends } = api();
    for (let n = 0; n < 251; n++) ends.open(`row-${n}`).end("done");
    await ends.stop();
    expect(batches.map((batch) => batch.ends.length)).toEqual([250, 1]);
  });

  test("past 20,000 kept the oldest is dropped", async () => {
    const { batches, ends, warned } = api();
    for (let n = 0; n <= 20_000; n++) ends.open(`row-${n}`).end("done");
    await ends.stop();
    const told = batches.flatMap((batch) => ids(batch) ?? []);
    expect(told).toHaveLength(20_000);
    expect(told[0]).toBe("row-1");
    expect(warned).toEqual(["An egress request's end was dropped"]);
  });
});

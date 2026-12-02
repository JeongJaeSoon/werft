import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { MemoryLogSink, StructuredLogger } from "@werft-ai/observability";
import type { Client } from "pg";
import {
  PassWakeListener,
  RELEASED_SETTLE_MS,
  wakeSchedulerOn,
} from "./wake.ts";

const CHANNEL = "test_wake";

// Enough of pg.Client for LISTEN: connect, one query, events, end.
class FakeClient extends EventEmitter {
  queries: string[] = [];
  ended = false;
  constructor(private readonly failConnect = false) {
    super();
  }
  async connect() {
    if (this.failConnect) throw new Error("ECONNREFUSED");
  }
  async query(text: string) {
    this.queries.push(text);
    return { rows: [] };
  }
  async end() {
    this.ended = true;
  }
  notify(payload: string, channel = CHANNEL) {
    this.emit("notification", { channel, payload, processId: 1 });
  }
}

/**
 * A listener over `clients`, one per connect. `delivers`: whether a notice
 * sent reaches the listening connection, as it does not through a pooler
 * in transaction mode.
 */
function listener(clients: FakeClient[], delivers = true) {
  let index = 0;
  let current: FakeClient | undefined;
  const sink = new MemoryLogSink();
  const notices: string[] = [];
  let listened = 0;
  const instance = new PassWakeListener("postgresql://unused", {
    channel: CHANNEL,
    applicationName: "werft:test-listen",
    onNotice: (payload) => notices.push(payload),
    onListening: () => {
      listened += 1;
    },
    logger: new StructuredLogger({ sinks: [sink] }),
    reconnectDelayMs: 10,
    proofTimeoutMs: 50,
    connect: () => {
      current = clients[index] ?? clients[clients.length - 1];
      index += 1;
      if (!current) throw new Error("no client");
      return current as unknown as Client;
    },
    tell: async (payload) => {
      if (delivers) current?.notify(payload);
    },
  });
  return {
    instance,
    notices,
    listened: () => listened,
    messages: () => sink.records.map((record) => record.message),
  };
}

async function until(check: () => boolean) {
  for (let i = 0; i < 200 && !check(); i += 1) await Bun.sleep(5);
  expect(check()).toBe(true);
}

describe("PassWakeListener", () => {
  test("LISTENs, counts as listening once its proving notice comes back, and hands on each notice", async () => {
    const client = new FakeClient();
    const { instance, notices, listened } = listener([client]);
    await instance.start();
    expect(client.queries).toEqual([`LISTEN ${CHANNEL}`]);
    expect(instance.listening).toBe(true);
    // Once listening the caller looks again, for what came before.
    expect(listened()).toBe(1);
    client.notify("queued");
    client.notify("released");
    client.notify("queued", "other_channel");
    // The proving notice is not handed on.
    expect(notices).toEqual(["queued", "released"]);
    await instance.close();
    expect(client.ended).toBe(true);
  });

  test("a connection notices never reach is not listening, and says so once", async () => {
    const client = new FakeClient();
    const { instance, listened, messages } = listener([client], false);
    await instance.start();
    await Bun.sleep(100);
    expect(instance.listening).toBe(false);
    expect(listened()).toBe(0);
    expect(messages()).toEqual([
      "Pass wake notices do not arrive on the listening connection; passes run at the interval only",
    ]);
    await instance.close();
  });

  test("reconnects after a drop and, proved again, has the caller look again", async () => {
    const first = new FakeClient();
    const second = new FakeClient();
    const { instance, listened, notices, messages } = listener([first, second]);
    await instance.start();
    expect(listened()).toBe(1);
    first.emit("error", new Error("server closed the connection"));
    expect(instance.listening).toBe(false);
    await until(() => instance.listening);
    expect(listened()).toBe(2);
    expect(second.queries).toEqual([`LISTEN ${CHANNEL}`]);
    expect(first.ended).toBe(true);
    // The old connection's notices mean nothing now.
    first.notify("queued");
    second.notify("released");
    expect(notices).toEqual(["released"]);
    expect(messages()).toContain(
      "Pass wake listener disconnected; reconnecting",
    );
    await instance.close();
  });

  test("retries a failed first connection in the background", async () => {
    const { instance, listened } = listener([
      new FakeClient(true),
      new FakeClient(),
    ]);
    await instance.start();
    expect(instance.listening).toBe(false);
    await until(() => instance.listening);
    expect(listened()).toBe(1);
    await instance.close();
  });

  test("close stops the reconnect loop", async () => {
    const { instance } = listener([new FakeClient(true)]);
    await instance.start();
    await instance.close();
    await Bun.sleep(50);
    expect(instance.listening).toBe(false);
  });
});

describe("the scheduler's answer to a wake notice", () => {
  function wakes(payload: string) {
    const delays: number[] = [];
    wakeSchedulerOn({ wake: (afterMs = 0) => delays.push(afterMs) })(payload);
    return delays;
  }

  test("input in line wakes a pass at once", () => {
    expect(wakes("queued")).toEqual([0]);
  });

  test("a worker's release wakes a pass at once and one more once its container has likely ended", () => {
    expect(wakes("released")).toEqual([0, RELEASED_SETTLE_MS]);
  });
});

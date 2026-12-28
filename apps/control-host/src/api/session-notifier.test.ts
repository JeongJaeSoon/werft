import { describe, expect, test } from "bun:test";
import { EventEmitter } from "node:events";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import type { Client } from "pg";
import {
  PostgresSessionNotifier,
  SESSION_EVENTS_CHANNEL,
  SESSION_EVENTS_PROOF_CHANNEL,
} from "./session-notifier.ts";

const LISTENS = [
  `LISTEN ${SESSION_EVENTS_CHANNEL}`,
  `LISTEN ${SESSION_EVENTS_PROOF_CHANNEL}`,
];
/** What a proved connection says of its release (movedCallsUnread). */
const NAMED =
  "SELECT set_config('application_name', $1, false) werft:api-listen+moved-calls";

// Enough of pg.Client for LISTEN: connect, queries, events, end.
class FakeClient extends EventEmitter {
  queries: string[] = [];
  ended = false;
  constructor(private readonly failConnect = false) {
    super();
  }
  async connect() {
    if (this.failConnect) throw new Error("ECONNREFUSED");
  }
  async query(text: string, values: string[] = []) {
    this.queries.push([text, ...values].join(" "));
    return { rows: [] };
  }
  async end() {
    this.ended = true;
  }
  notify(payload: string, channel = SESSION_EVENTS_CHANNEL) {
    this.emit("notification", { channel, payload, processId: 1 });
  }
}

/**
 * A notifier over the given clients, one a connect. `carries` is whether a
 * notice told on another connection reaches the listening one: false is a
 * pooler in transaction mode.
 */
function notifier(
  clients: FakeClient[],
  { reconnectDelayMs = 10, carries = true } = {},
) {
  let index = 0;
  const sink = new MemoryLogSink();
  const instance = new PostgresSessionNotifier(
    "postgresql://unused",
    createLogger({ sinks: [sink], level: "debug" }),
    {
      reconnectDelayMs,
      proofTimeoutMs: 20,
      tell: async (payload) => {
        if (carries)
          clients[index - 1]?.notify(payload, SESSION_EVENTS_PROOF_CHANNEL);
      },
      connect: () => {
        const client = clients[index] ?? clients[clients.length - 1];
        index += 1;
        if (!client) throw new Error("no client");
        return client as unknown as Client;
      },
    },
  );
  return { instance, sink };
}

async function settled(promise: Promise<void>, withinMs = 200) {
  const result = await Promise.race([
    promise.then(() => "settled" as const),
    Bun.sleep(withinMs).then(() => "pending" as const),
  ]);
  return result === "settled";
}

describe("PostgresSessionNotifier", () => {
  test("LISTENs on one connection and wakes only the notified session", async () => {
    const client = new FakeClient();
    const { instance } = notifier([client]);
    await instance.start();
    expect(client.queries).toEqual([...LISTENS, NAMED]);
    expect(instance.listening).toBe(true);

    const a = instance.wait("session-a", new AbortController().signal);
    const b = instance.wait("session-b", new AbortController().signal);
    client.notify("session-a");
    expect(await settled(a)).toBe(true);
    expect(await settled(b, 30)).toBe(false);
    client.notify("session-b", "other_channel");
    expect(await settled(b, 30)).toBe(false);
    await instance.close();
    expect(await settled(b)).toBe(true);
    expect(client.ended).toBe(true);
  });

  test("notices that never arrive, as through a pooler in transaction mode, leave it not listening and say so once", async () => {
    const client = new FakeClient();
    const { instance, sink } = notifier([client], { carries: false });
    const heard: (string | null)[] = [];
    instance.listen((id) => heard.push(id));
    await instance.start();
    await Bun.sleep(60);
    expect(instance.listening).toBe(false);
    expect(client.queries).toEqual(LISTENS);
    // Streams still read again what a gap may have hidden.
    expect(heard).toEqual([null]);
    expect(
      sink.records.filter((record) =>
        record.message.includes("Session event notices do not arrive"),
      ),
    ).toHaveLength(1);
    await instance.close();
  });

  test("the proving notice is told to no listener as an id", async () => {
    const client = new FakeClient();
    const { instance } = notifier([client]);
    const heard: (string | null)[] = [];
    instance.listen((id) => heard.push(id));
    await instance.start();
    expect(instance.listening).toBe(true);
    // Another api's proof.
    client.notify(`proof:${crypto.randomUUID()}`, SESSION_EVENTS_PROOF_CHANNEL);
    expect(heard).toEqual([null]);
    await instance.close();
  });

  test("an aborted wait leaves no waiter behind", async () => {
    const client = new FakeClient();
    const { instance } = notifier([client]);
    await instance.start();
    const controller = new AbortController();
    const waiting = instance.wait("session-a", controller.signal);
    controller.abort();
    expect(await settled(waiting)).toBe(true);
    // A later NOTIFY has nothing to resolve; nothing throws.
    client.notify("session-a");
    await instance.close();
  });

  test("reconnects after a drop and wakes waiters once listening again", async () => {
    const first = new FakeClient();
    const second = new FakeClient();
    const { instance, sink } = notifier([first, second]);
    await instance.start();
    const waiting = instance.wait("session-a", new AbortController().signal);
    first.emit("error", new Error("server closed the connection"));
    expect(instance.listening).toBe(false);
    // Down is not "resolve at once" (that would make idle streams hot-poll);
    // the waiter is released by the reconnect, so it re-reads what the gap
    // may have hidden.
    expect(await settled(waiting, 5)).toBe(false);
    for (let i = 0; i < 50 && !instance.listening; i += 1) await Bun.sleep(5);
    expect(instance.listening).toBe(true);
    expect(await settled(waiting)).toBe(true);
    expect(second.queries).toEqual([...LISTENS, NAMED]);
    expect(first.ended).toBe(true);
    expect(
      sink.records.some((record) =>
        record.message.includes("disconnected; reconnecting"),
      ),
    ).toBe(true);
    await instance.close();
  });

  test("retries a failed first connection in the background", async () => {
    const failing = new FakeClient(true);
    const healthy = new FakeClient();
    const { instance } = notifier([failing, healthy]);
    await instance.start();
    expect(instance.listening).toBe(false);
    for (let i = 0; i < 50 && !instance.listening; i += 1) await Bun.sleep(5);
    expect(instance.listening).toBe(true);
    await instance.close();
  });

  test("a listener hears the id of each NOTIFY on the channel and no other", async () => {
    const client = new FakeClient();
    const { instance } = notifier([client]);
    await instance.start();
    const heard: (string | null)[] = [];
    const stop = instance.listen((id) => heard.push(id));

    client.notify("session-a");
    client.notify("session-b", "other_channel");
    client.notify("session-c");
    expect(heard).toEqual(["session-a", "session-c"]);

    stop();
    client.notify("session-d");
    expect(heard).toEqual(["session-a", "session-c"]);
    await instance.close();
  });

  test("a listener hears null each time the connection is (re)established", async () => {
    const first = new FakeClient();
    const second = new FakeClient();
    const { instance } = notifier([first, second]);
    const heard: (string | null)[] = [];
    instance.listen((id) => heard.push(id));

    await instance.start();
    expect(heard).toEqual([null]);

    first.emit("error", new Error("server closed the connection"));
    for (let i = 0; i < 50 && heard.length < 2; i += 1) await Bun.sleep(5);
    expect(heard).toEqual([null, null]);
    await instance.close();
  });

  test("a listener that throws costs the others and the waiters nothing", async () => {
    const client = new FakeClient();
    const { instance, sink } = notifier([client]);
    const heard: (string | null)[] = [];
    instance.listen(() => {
      throw new Error("boom");
    });
    instance.listen((id) => heard.push(id));

    // Also on the (re)connect: a throw there must not read as a lost link.
    await instance.start();
    expect(instance.listening).toBe(true);
    expect(heard).toEqual([null]);

    const waiting = instance.wait("session-a", new AbortController().signal);
    client.notify("session-a");
    expect(await settled(waiting)).toBe(true);
    expect(heard).toEqual([null, "session-a"]);
    expect(
      sink.records.filter(
        (record) => record.message === "Session event listener failed",
      ),
    ).toHaveLength(2);
    await instance.close();
  });

  test("close stops the reconnect loop", async () => {
    const failing = new FakeClient(true);
    const { instance } = notifier([failing], { reconnectDelayMs: 5 });
    await instance.start();
    await instance.close();
    await Bun.sleep(30);
    expect(instance.listening).toBe(false);
  });
});

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { ConsoleEvent, ConsoleSessionChange } from "@werft-ai/contracts";
import type { Caller, ConsoleChanges } from "@werft-ai/platform";
import {
  CONSOLE_WINDOW_MS,
  ConsoleNotifier,
  consoleRoutes,
} from "./console-notifier.ts";
import type { SessionEventFeed } from "./session-notifier.ts";

class FakeFeed implements SessionEventFeed {
  listener: ((id: string | null) => void) | null = null;
  listen(listener: (id: string | null) => void) {
    this.listener = listener;
    return () => {
      this.listener = null;
    };
  }
  tell(id: string | null) {
    this.listener?.(id);
  }
}

// A clock the test turns by hand: what is due runs only on `end()`.
class Windows {
  due: { run: () => void; ms: number; cancelled: boolean }[] = [];
  schedule = (run: () => void, ms: number) => {
    const entry = { run, ms, cancelled: false };
    this.due.push(entry);
    return () => {
      entry.cancelled = true;
    };
  };
  end() {
    const now = this.due.filter((entry) => !entry.cancelled);
    this.due = [];
    for (const entry of now) entry.run();
  }
}

const callerOf = (ownerId: string, userId = randomUUID()) =>
  ({ ownerId, actor: { userId } }) as unknown as Caller;

const change = (sessionId: string): ConsoleSessionChange => ({
  session_id: sessionId,
  status: "running",
  open_request_ids: [],
});

function harness(seen: (caller: Caller, id: string) => boolean = () => true) {
  const feed = new FakeFeed();
  const windows = new Windows();
  const reads: string[][] = [];
  const owners = new Map<string, string>();
  const changes: ConsoleChanges = {
    ownersOf: async (ids) => [
      ...new Set(ids.flatMap((id) => owners.get(id) ?? [])),
    ],
    changesFor: async (ownerId, ids, callers) => {
      reads.push([...ids]);
      return callers.map((caller) =>
        ids
          .filter((id) => owners.get(id) === ownerId && seen(caller, id))
          .map(change),
      );
    },
  };
  const notifier = new ConsoleNotifier({
    feed,
    changes,
    logger: { warn() {} },
    schedule: windows.schedule,
  });
  const listen = (caller: Caller) => {
    const got: ConsoleEvent[] = [];
    notifier.subscribe({ caller, send: (event) => got.push(event) });
    return got;
  };
  return { feed, windows, reads, owners, notifier, listen };
}

describe("the console notifier", () => {
  test("the first change after a quiet spell goes out at once", async () => {
    const { feed, owners, notifier, listen, reads } = harness();
    const session = randomUUID();
    owners.set(session, "ws");
    const got = listen(callerOf("ws"));

    feed.tell(session);
    await notifier.settled();

    expect(reads).toEqual([[session]]);
    expect(got).toEqual([
      { event: "sessions", data: { items: [change(session)] } },
    ]);
  });

  test("changes that follow within one second go out together when it ends", async () => {
    const { feed, windows, owners, notifier, listen, reads } = harness();
    const [first, second, third] = [randomUUID(), randomUUID(), randomUUID()];
    for (const id of [first, second, third]) owners.set(id, "ws");
    const got = listen(callerOf("ws"));

    feed.tell(first);
    await notifier.settled();
    expect(windows.due.map((entry) => entry.ms)).toEqual([CONSOLE_WINDOW_MS]);
    expect(CONSOLE_WINDOW_MS).toBe(1_000);

    feed.tell(second);
    feed.tell(third);
    feed.tell(second);
    await notifier.settled();
    // Held for the window: nothing read and nothing sent yet.
    expect(reads).toEqual([[first]]);
    expect(got).toHaveLength(1);

    windows.end();
    await notifier.settled();
    expect(reads).toEqual([[first], [second, third]]);
    expect(got[1]).toEqual({
      event: "sessions",
      data: { items: [change(second), change(third)] },
    });

    // A window that ends with nothing gathered closes: the next change after
    // it goes out at once again.
    windows.end();
    expect(windows.due).toEqual([]);
    const later = randomUUID();
    owners.set(later, "ws");
    feed.tell(later);
    await notifier.settled();
    expect(reads.at(-1)).toEqual([later]);
  });

  test("each stream hears only of the sessions its caller sees, in its own workspace", async () => {
    const hidden = randomUUID();
    const shared = randomUUID();
    const elsewhere = randomUUID();
    const insider = randomUUID();
    const { feed, owners, notifier, listen } = harness(
      (caller, id) => id !== hidden || caller.actor?.userId === insider,
    );
    owners.set(hidden, "ws");
    owners.set(shared, "ws");
    owners.set(elsewhere, "other");
    const inside = listen(callerOf("ws", insider));
    const outside = listen(callerOf("ws"));
    const otherWorkspace = listen(callerOf("other"));

    feed.tell(hidden);
    await notifier.settled();
    expect(inside).toHaveLength(1);
    // Nothing at all, not even an empty frame that would tell of a change.
    expect(outside).toEqual([]);
    expect(otherWorkspace).toEqual([]);
  });

  test("a stream that closed is told nothing more", async () => {
    const { feed, owners, notifier } = harness();
    const session = randomUUID();
    owners.set(session, "ws");
    const got: ConsoleEvent[] = [];
    const leave = notifier.subscribe({
      caller: callerOf("ws"),
      send: (event) => got.push(event),
    });
    leave();
    feed.tell(session);
    await notifier.settled();
    expect(got).toEqual([]);
  });

  test("a listener that came back tells every stream to read again", async () => {
    const { feed, notifier, listen } = harness();
    const one = listen(callerOf("ws"));
    const two = listen(callerOf("other"));
    feed.tell(null);
    await notifier.settled();
    expect(one).toEqual([{ event: "resync", data: {} }]);
    expect(two).toEqual([{ event: "resync", data: {} }]);
  });

  test("a read that fails drops its changes and the next change still goes out", async () => {
    const feed = new FakeFeed();
    const windows = new Windows();
    let fail = true;
    const session = randomUUID();
    const notifier = new ConsoleNotifier({
      feed,
      changes: {
        ownersOf: async () => {
          if (fail) throw new Error("down");
          return ["ws"];
        },
        changesFor: async (_owner, ids, callers) =>
          callers.map(() => ids.map(change)),
      },
      logger: { warn() {} },
      schedule: windows.schedule,
    });
    const got: ConsoleEvent[] = [];
    notifier.subscribe({ caller: callerOf("ws"), send: (e) => got.push(e) });
    feed.tell(session);
    await notifier.settled();
    expect(got).toEqual([]);
    fail = false;
    windows.end();
    feed.tell(session);
    await notifier.settled();
    expect(got).toHaveLength(1);
  });
});

describe("the console route wiring", () => {
  const wired = (stopWaiting: AbortSignal) => {
    const feed = new FakeFeed();
    consoleRoutes({
      db: {} as never,
      authorization: {} as never,
      notifier: { listen: feed.listen.bind(feed), wait: async () => {} },
      logger: { info() {}, warn() {} },
      shutdown: { stopWaiting },
    });
    return feed;
  };

  test("its notifier listens to the feed until the process stops accepting", () => {
    const stop = new AbortController();
    const feed = wired(stop.signal);
    expect(feed.listener).not.toBeNull();

    stop.abort();
    expect(feed.listener).toBeNull();
  });

  test("a process already stopping leaves it closed", () => {
    const stop = new AbortController();
    stop.abort();
    expect(wired(stop.signal).listener).toBeNull();
  });
});

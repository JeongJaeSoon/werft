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

const noDm = async () => {
  throw new Error("no DM here");
};

/** `hidden` holds `<user> <agent>` for each agent a person is not told of. */
function harness(
  seen: (caller: Caller, id: string) => boolean = () => true,
  hidden: ReadonlySet<string> | "unread" = new Set(),
) {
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
  const revoked: string[] = [];
  const notifier = new ConsoleNotifier({
    permissionsChanged: (workspaceId) => revoked.push(workspaceId),
    feed,
    changes,
    hiddenAgentRefs: async (caller, { agentIds }) => {
      if (hidden === "unread") throw new Error("down");
      return {
        agentIds: new Set(
          agentIds.filter((id) => hidden.has(`${caller.actor?.userId} ${id}`)),
        ),
        releaseIds: new Set(),
      };
    },
    logger: { warn() {} },
    schedule: windows.schedule,
  });
  const listen = (caller: Caller) => {
    const got: ConsoleEvent[] = [];
    notifier.subscribe({ caller, send: (event) => got.push(event) });
    return got;
  };
  return { feed, windows, reads, owners, notifier, listen, revoked };
}

describe("the console notifier", () => {
  test("a permissions change refreshes only the affected workspace without a session lookup", async () => {
    const { feed, listen, notifier, reads, revoked } = harness();
    const workspace = randomUUID();
    feed.tell(`permissions:${workspace}`);
    expect(revoked).toEqual([workspace]);
    const ours = listen(callerOf(workspace));
    const theirs = listen(callerOf(randomUUID()));
    feed.tell(`permissions:${workspace}`);
    await notifier.settled();
    expect(ours).toEqual([{ event: "resync", data: {} }]);
    expect(theirs).toEqual([]);
    expect(reads).toEqual([]);
  });
  test("[보안] word of a DM goes to its person's own sign-ins alone, in every tab, and to no key they made", async () => {
    const { feed, listen, notifier, reads } = harness();
    const [workspace, person, agent] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const as = (kind: string, ownerId: string, userId: string) =>
      listen({
        ownerId,
        actor: { userId, principal: { kind } },
      } as unknown as Caller);
    const tabs = [as("user", workspace, person), as("user", workspace, person)];
    const others = [
      as("user", workspace, randomUUID()),
      as("user", randomUUID(), person),
      as("api_key", workspace, person),
    ];
    feed.tell(`talk:${workspace}:${person}:${agent}`);
    await notifier.settled();
    const word = [{ event: "talk", data: { agent_id: agent } }] as const;
    expect(tabs).toEqual([[...word], [...word]]);
    expect(others).toEqual([[], [], []]);
    expect(reads).toEqual([]);
  });
  test("[보안] word of a DM names its agent to no one who may not be told of it any more", async () => {
    const [workspace, person, agent, other] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const caller = {
      ownerId: workspace,
      actor: { userId: person, principal: { kind: "user" } },
    } as unknown as Caller;
    const heard = async (hidden: ReadonlySet<string> | "unread") => {
      const { feed, listen, notifier } = harness(undefined, hidden);
      const got = listen(caller);
      feed.tell(`talk:${workspace}:${person}:${agent}`);
      await notifier.settled();
      return got;
    };
    // Their DM is still theirs to read, so the screen reads it again.
    expect(await heard(new Set([`${person} ${agent}`]))).toEqual([
      { event: "resync", data: {} },
    ]);
    expect(await heard("unread")).toEqual([]);
    expect(await heard(new Set([`${person} ${other}`]))).toEqual([
      { event: "talk", data: { agent_id: agent } },
    ]);
  });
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
      hiddenAgentRefs: noDm,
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

// Every read waits on a gate the test opens, so a read can outlast the window.
function slowHarness(owners: string[] = ["ws"]) {
  const feed = new FakeFeed();
  const windows = new Windows();
  const warned: unknown[] = [];
  const reads: string[][] = [];
  const gates: (() => void)[] = [];
  let failFor: string | null = null;
  let running = 0;
  let mostRunning = 0;
  const notifier = new ConsoleNotifier({
    feed,
    changes: {
      ownersOf: async () => owners,
      changesFor: async (ownerId, ids, callers) => {
        reads.push([...ids]);
        running += 1;
        mostRunning = Math.max(mostRunning, running);
        await new Promise<void>((open) => gates.push(open));
        running -= 1;
        if (ownerId === failFor) throw new Error("down");
        return callers.map(() => ids.map(change));
      },
    },
    hiddenAgentRefs: noDm,
    logger: { warn: (_message, fields) => warned.push(fields) },
    schedule: windows.schedule,
  });
  const listen = (caller: Caller) => {
    const got: ConsoleEvent[] = [];
    const leave = notifier.subscribe({
      caller,
      send: (event) => got.push(event),
    });
    return { got, leave };
  };
  // Waits until exactly `n` reads have begun, each held at its gate.
  const reading = async (n: number) => {
    for (let i = 0; i < 100 && gates.length < n; i += 1) await Bun.sleep(1);
    expect(gates).toHaveLength(n);
  };
  return {
    feed,
    windows,
    warned,
    reads,
    gates,
    notifier,
    listen,
    reading,
    failFor: (ownerId: string) => {
      failFor = ownerId;
    },
    mostRunning: () => mostRunning,
  };
}

describe("the console notifier while a read runs long", () => {
  test("windows that end during one read leave one read behind it, with the last change in it", async () => {
    const h = slowHarness();
    const [a, b, c, d] = [
      randomUUID(),
      randomUUID(),
      randomUUID(),
      randomUUID(),
    ];
    const { got } = h.listen(callerOf("ws"));

    h.feed.tell(a);
    await h.reading(1);
    // Three windows end, each with a change gathered, while the first read
    // is still out.
    h.feed.tell(b);
    h.windows.end();
    h.feed.tell(c);
    h.windows.end();
    h.feed.tell(d);
    h.windows.end();
    await Bun.sleep(5);
    expect(h.reads).toEqual([[a]]);

    h.gates[0]?.();
    await h.reading(2);
    expect(h.reads).toEqual([[a], [b, c, d]]);
    h.gates[1]?.();
    await h.notifier.settled();

    expect(h.mostRunning()).toBe(1);
    expect(got).toEqual([
      { event: "sessions", data: { items: [change(a)] } },
      { event: "sessions", data: { items: [change(b), change(c), change(d)] } },
    ]);
    // The read that ended opened a window of its own; nothing is queued.
    h.windows.end();
    await h.notifier.settled();
    expect(h.reads).toHaveLength(2);
  });

  test("a stream that closed while its read ran is sent nothing", async () => {
    const h = slowHarness();
    const session = randomUUID();
    const stays = h.listen(callerOf("ws"));
    const leaves = h.listen(callerOf("ws"));

    h.feed.tell(session);
    await h.reading(1);
    leaves.leave();
    h.gates[0]?.();
    await h.notifier.settled();

    expect(leaves.got).toEqual([]);
    expect(stays.got).toHaveLength(1);
  });

  test("a workspace whose read fails does not cost the others their frame", async () => {
    const h = slowHarness(["broken", "fine"]);
    const session = randomUUID();
    const broken = h.listen(callerOf("broken"));
    const fine = h.listen(callerOf("fine"));
    h.failFor("broken");

    h.feed.tell(session);
    await h.reading(1);
    h.gates[0]?.();
    await h.reading(2);
    h.gates[1]?.();
    await h.notifier.settled();

    expect(broken.got).toEqual([]);
    expect(fine.got).toEqual([
      { event: "sessions", data: { items: [change(session)] } },
    ]);
    expect(h.warned).toHaveLength(1);
  });
});

describe("the console route wiring", () => {
  const wired = (stopWaiting: AbortSignal) => {
    const feed = new FakeFeed();
    const stream = consoleRoutes({
      db: {} as never,
      authorization: {} as never,
      hiddenAgentRefs: noDm,
      notifier: { listen: feed.listen.bind(feed), wait: async () => {} },
      logger: { info() {}, warn() {} },
      shutdown: { stopWaiting },
    });
    return { feed, stream };
  };

  test("its notifier listens to the feed until the process stops accepting", () => {
    const stop = new AbortController();
    const { feed } = wired(stop.signal);
    expect(feed.listener).not.toBeNull();

    stop.abort();
    expect(feed.listener).toBeNull();
  });

  test("a process already stopping leaves it closed", () => {
    const stop = new AbortController();
    stop.abort();
    expect(wired(stop.signal).feed.listener).toBeNull();
  });

  test("the close the shutdown lists stops it too", async () => {
    const { feed, stream } = wired(new AbortController().signal);
    expect(feed.listener).not.toBeNull();

    await stream.close();
    expect(feed.listener).toBeNull();
  });
});

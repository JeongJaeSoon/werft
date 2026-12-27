import { describe, expect, test } from "bun:test";
import type { JudgedNetwork } from "./connection-network.ts";
import { createFirstJudgment } from "./first-judgment.ts";
import { createInstallationHostsHealth } from "./installation-hosts-health.ts";

type Hosts = readonly string[] | null;

function started(options: {
  hosts: () => Promise<Hosts>;
  tellable?: boolean;
  inspected?: boolean;
  waitMs?: number;
}) {
  const health = createInstallationHostsHealth({
    stuck: () => {},
    recovered: () => {},
  });
  const seen = { asks: 0, judged: 0, said: [] as unknown[] };
  // What a judgment of the object store finds, null while it cannot tell.
  const store: { finds: JudgedNetwork; network: JudgedNetwork } = {
    finds: "public",
    network: null,
  };
  const first = createFirstJudgment({
    hosts: async () => {
      seen.asks += 1;
      const list = await options.hosts();
      health.listed(list);
      return list;
    },
    health,
    objectStore: {
      network: () => store.network,
      judge: async () => {
        seen.judged += 1;
        store.network = store.finds;
      },
    },
    tellable: options.tellable ?? true,
    inspected: options.inspected ?? true,
    logger: { error: (_message, fields) => void seen.said.push(fields) },
    waitMs: options.waitMs ?? 60_000,
    everyMs: 1,
  });
  return { first, health, seen, store };
}

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("not within 3s");
    await Bun.sleep(1);
  }
}

describe("readiness held back for the first judgment", () => {
  test("opens once the hosts are told and the object store is judged, and does not close again", async () => {
    let list: Hosts = null;
    const { first, health, seen, store } = started({ hosts: async () => list });
    store.finds = null;
    await until(() => seen.asks > 3);
    expect(first.problems()).toEqual([
      "outbound requests cannot be judged yet (installation_hosts)",
    ]);
    expect(seen.judged).toBe(0);
    list = [];
    await until(() => seen.judged > 1);
    expect(first.problems()).toEqual([
      "outbound requests cannot be judged yet (object_store)",
    ]);
    store.finds = "private";
    await until(() => first.problems().length === 0);
    expect(first.pending()).toBeNull();
    const asked = seen.asks;
    health.listed(null);
    await Bun.sleep(20);
    expect(first.problems()).toEqual([]);
    expect(first.pending()).toBe("installation_hosts");
    expect(seen.asks).toBe(asked);
    // The watch's beat asks through it from then on.
    await first.ask();
    expect(seen.asks).toBe(asked + 1);
    expect(first.pending()).toBeNull();
    expect(seen.said).toEqual([]);
  });

  test("an ask that fails is no judgment, though nothing is said to be missing", async () => {
    let fails = true;
    const { first, seen, store } = started({
      hosts: async () => {
        if (fails) throw new Error("no database");
        return [];
      },
    });
    store.network = "public";
    await until(() => seen.asks > 3);
    expect(first.problems()).toHaveLength(1);
    fails = false;
    await until(() => first.problems().length === 0);
  });

  test("opens at the end of the wait whatever the ask does, and says what is missing", async () => {
    let answers = true;
    const { first, health, seen } = started({
      hosts: () => (answers ? Promise.resolve(null) : new Promise(() => {})),
      waitMs: 40,
    });
    health.noted("component_unresolved");
    await until(() => seen.asks > 0);
    answers = false;
    await until(() => first.problems().length === 0);
    expect(seen.said).toEqual([
      {
        reason_code: "authorization_pending",
        pending: "installation_hosts",
        cause: "component_unresolved",
        after_ms: 40,
      },
    ]);
    expect(first.pending()).toBe("installation_hosts");
  });

  test("waits for no report that comes only through a ready API, which compose's do not", async () => {
    const chart = started({ hosts: async () => null, inspected: false });
    chart.health.noted("address_unreported");
    await until(() => chart.first.problems().length === 0);
    expect(chart.seen.said).toEqual([]);
    const compose = started({ hosts: async () => null });
    compose.health.noted("address_unreported");
    await until(() => compose.seen.asks > 3);
    expect(compose.first.problems()).toHaveLength(1);
  });

  test("waits for nothing where the deployment can never tell the hosts", () => {
    const { first, seen } = started({
      hosts: async () => null,
      tellable: false,
    });
    expect(first.problems()).toEqual([]);
    expect(first.pending()).toBeNull();
    expect(seen.asks).toBe(0);
  });
});

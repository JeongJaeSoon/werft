import { afterEach, describe, expect, test } from "bun:test";
import { createLogger } from "@werft-ai/observability";
import {
  createAddressPool,
  interfaceAddresses,
  startAddressReports,
} from "./address-reports.ts";

const cleanups: Array<() => void> = [];
// Waited for: a reporter's last report is over before the next test starts.
afterEach(async () => {
  for (const cleanup of cleanups.splice(0).reverse()) await cleanup();
});

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("not reached in 3s");
    await Bun.sleep(5);
  }
}

type Report = {
  instanceId: string;
  addresses: readonly string[];
  stopped?: true;
};

describe("startAddressReports", () => {
  test("every interface address is reported at once, each once, under one instance id", async () => {
    const reports: Report[] = [];
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: () => ["172.30.0.9", "127.0.0.1", "10.244.46.4", "127.0.0.1"],
    });
    cleanups.push(started.stop);
    await until(() => reports.length === 1);
    expect(reports[0]).toEqual({
      instanceId: expect.stringMatching(/^[0-9a-f-]{36}$/),
      addresses: ["10.244.46.4", "127.0.0.1", "172.30.0.9"],
    });
  });

  test("a network joined after the start is reported within the watch; unchanged, nothing is sent before the repeat", async () => {
    const reports: Report[] = [];
    const addresses = ["172.30.0.9"];
    let clock = 0;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: () => addresses,
      watchMs: 5,
      repeatMs: 30_000,
      now: () => clock,
    });
    cleanups.push(started.stop);
    await until(() => reports.length === 1);
    await Bun.sleep(40);
    expect(reports).toHaveLength(1);
    addresses.push("10.244.46.4");
    await until(() => reports.length === 2);
    expect(reports[1]?.addresses).toEqual(["10.244.46.4", "172.30.0.9"]);
    expect(reports[1]?.instanceId).toBe(reports[0]?.instanceId as string);
    clock = 29_999;
    await Bun.sleep(40);
    expect(reports).toHaveLength(2);
    // Due again: the row is read for five minutes after its last report.
    clock = 30_000;
    await until(() => reports.length === 3);
  });

  test("a failed report is tried again when its wait is over, not at the next watch", async () => {
    const tried: number[] = [];
    const started = startAddressReports({
      report: async () => {
        tried.push(performance.now());
        if (tried.length === 1) throw new Error("database away");
      },
      failed: () => undefined,
      interfaces: () => ["172.30.0.9"],
      watchMs: 60_000,
      random: () => 0.5,
    });
    cleanups.push(started.stop);
    await until(() => tried.length === 2);
    const waited = (tried[1] as number) - (tried[0] as number);
    expect(waited).toBeGreaterThanOrEqual(240);
    expect(waited).toBeLessThan(1_000);
  });

  test("a report that fails is told once and tried again soon, before one has landed and after", async () => {
    const failures: unknown[] = [];
    const tried: number[] = [];
    let clock = 0;
    let reads = 0;
    const started = startAddressReports({
      report: async () => {
        tried.push(clock);
        // Four fail, the fifth lands, the sixth fails, the seventh lands.
        if (tried.length < 5 || tried.length === 6) {
          throw new Error("database away");
        }
      },
      failed: (error) => failures.push(error),
      interfaces: () => {
        reads += 1;
        return ["172.30.0.9"];
      },
      watchMs: 5,
      retryMs: 5_000,
      now: () => clock,
      random: () => 0.5,
    });
    cleanups.push(started.stop);
    // Sent at `at` and not a moment before, as the n-th report. The clock
    // moves on only once that one has settled: a look reads the interfaces
    // again only when no report is on its way.
    const sentAt = async (at: number, n: number) => {
      clock = at - 1;
      await Bun.sleep(40);
      expect(tried).toHaveLength(n - 1);
      clock = at;
      await until(() => tried.length === n);
      const before = reads;
      await until(() => reads > before);
    };
    await until(() => tried.length === 1 && reads > 1);
    // None written: the API holds everything private closed until one is.
    await sentAt(250, 2);
    await sentAt(750, 3);
    await sentAt(1_750, 4);
    await sentAt(2_750, 5);
    // Written; the repeat fails as the database restarts, and the next is
    // soon again from the first wait, not after the pause.
    await sentAt(12_750, 6);
    await sentAt(13_000, 7);
    expect(failures).toHaveLength(2);
  });

  test("each start reports under an id of its own, made at random", async () => {
    const ids: string[] = [];
    for (let start = 0; start < 3; start += 1) {
      const reports: Report[] = [];
      const started = startAddressReports({
        report: async (report) => {
          reports.push(report);
        },
        failed: () => undefined,
        interfaces: () => ["172.30.0.9"],
      });
      cleanups.push(started.stop);
      await until(() => reports.length === 1);
      ids.push(reports[0]?.instanceId as string);
    }
    expect(new Set(ids).size).toBe(3);
    for (const id of ids) {
      // A version 4 UUID: 122 random bits, nothing of the host or the time.
      expect(id).toMatch(
        /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/,
      );
    }
  });

  test("addresses that change inside the pause after a failure are sent at once", async () => {
    const tried: string[][] = [];
    const addresses = ["172.30.0.9"];
    const started = startAddressReports({
      report: async (report) => {
        tried.push([...report.addresses]);
        throw new Error("database away");
      },
      failed: () => undefined,
      interfaces: () => addresses,
      watchMs: 5,
      retryMs: 60_000,
      // Never due: only the change sends it.
      now: () => 0,
    });
    cleanups.push(started.stop);
    await until(() => tried.length === 1);
    await Bun.sleep(40);
    expect(tried).toHaveLength(1);
    addresses.push("10.244.46.4");
    await until(() => tried.length === 2);
    expect(tried[1]).toEqual(["10.244.46.4", "172.30.0.9"]);
  });

  test("addresses that change while a report is on its way go out when it lands, not a tick later", async () => {
    const sent: string[][] = [];
    const addresses = ["172.30.0.9"];
    let release: () => void = () => undefined;
    const started = startAddressReports({
      report: async (report) => {
        sent.push([...report.addresses]);
        if (sent.length === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
      },
      failed: () => undefined,
      interfaces: () => addresses,
      // No tick comes in time: only the look after the send can send it.
      watchMs: 60_000,
    });
    cleanups.push(started.stop);
    await until(() => sent.length === 1);
    addresses.push("10.244.46.4");
    release();
    await until(() => sent.length === 2);
    expect(sent[1]).toEqual(["10.244.46.4", "172.30.0.9"]);
  });

  test("interfaces that cannot be read are told once and read again at the next tick", async () => {
    const reports: Report[] = [];
    const failures: unknown[] = [];
    let broken = true;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: (error) => failures.push(error),
      interfaces: () => {
        if (broken) throw new Error("uv_interface_addresses");
        return ["172.30.0.9"];
      },
      watchMs: 5,
      retryMs: 60_000,
    });
    cleanups.push(started.stop);
    await until(() => failures.length === 1);
    await Bun.sleep(40);
    expect(failures).toHaveLength(1);
    expect(reports).toEqual([]);
    broken = false;
    await until(() => reports.length === 1);
    expect(reports[0]?.addresses).toEqual(["172.30.0.9"]);
  });

  test("after interfaces could not be read, the same addresses are sent again at once, not when the repeat is due", async () => {
    const reports: Report[] = [];
    let broken = false;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: () => {
        if (broken) throw new Error("uv_interface_addresses");
        return ["172.30.0.9"];
      },
      watchMs: 5,
      repeatMs: 60_000,
    });
    cleanups.push(started.stop);
    await until(() => reports.length === 1);
    broken = true;
    await Bun.sleep(40);
    broken = false;
    await until(() => reports.length === 2);
    expect(reports[1]?.addresses).toEqual(["172.30.0.9"]);
  });

  test("stopping says so once, under the same id, and nothing is reported after it", async () => {
    const reports: Report[] = [];
    const addresses = ["172.30.0.9"];
    let clock = 0;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: () => addresses,
      watchMs: 60_000,
      repeatMs: 10,
      now: () => clock,
    });
    await until(() => reports.length === 1);
    addresses.push("10.244.46.4");
    await Promise.all([started.stop(), started.stop()]);
    // The word marks the row its reports wrote; the interfaces are not
    // read for it.
    expect(reports).toEqual([
      {
        instanceId: reports[0]?.instanceId as string,
        addresses: ["172.30.0.9"],
      },
      {
        instanceId: reports[0]?.instanceId as string,
        addresses: ["172.30.0.9"],
        stopped: true,
      },
    ]);
    // Due again by the clock, and changed: a stopped process says no more.
    clock = 60_000;
    addresses.push("10.244.46.5");
    await Bun.sleep(40);
    await started.stop();
    expect(reports).toHaveLength(2);
  });

  test("a report on its way lands before the one that says stopped, so the row's last word is stopped", async () => {
    const landed: Report[] = [];
    let release: () => void = () => undefined;
    const started = startAddressReports({
      report: async (report) => {
        if (report.stopped !== true) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        landed.push(report);
      },
      failed: () => undefined,
      interfaces: () => ["172.30.0.9"],
      watchMs: 60_000,
    });
    await Bun.sleep(10);
    const stopping = started.stop();
    await Bun.sleep(40);
    // Held behind the report still on its way.
    expect(landed).toEqual([]);
    release();
    await stopping;
    expect(landed.map((report) => report.stopped)).toEqual([undefined, true]);
  });

  test("while no report has landed a stop says nothing: there is no row to mark, and the word must write none", async () => {
    const tried: Report[] = [];
    const unsaid: unknown[] = [];
    const unlanded = startAddressReports({
      report: async (report) => {
        tried.push(report);
        throw new Error("database away");
      },
      failed: () => undefined,
      unsaid: (error) => unsaid.push(error),
      interfaces: () => ["172.30.0.9"],
      watchMs: 60_000,
    });
    await until(() => tried.length === 1);
    await unlanded.stop();
    expect(tried.map((report) => report.stopped)).toEqual([undefined]);
    expect(unsaid).toEqual([]);

    const none: Report[] = [];
    const unread = startAddressReports({
      report: async (report) => {
        none.push(report);
      },
      failed: () => undefined,
      interfaces: () => {
        throw new Error("uv_interface_addresses");
      },
      watchMs: 60_000,
    });
    await unread.stop();
    expect(none).toEqual([]);
  });

  test("a stop whose report cannot be written still ends, and is told as a stop unsaid, not as addresses unreported", async () => {
    const failures: unknown[] = [];
    const unsaid: unknown[] = [];
    const started = startAddressReports({
      report: async (report) => {
        if (report.stopped === true) throw new Error("database away");
      },
      failed: (error) => failures.push(error),
      unsaid: (error) => unsaid.push((error as Error).message),
      interfaces: () => ["172.30.0.9"],
      watchMs: 60_000,
    });
    await Bun.sleep(10);
    await started.stop();
    expect(failures).toEqual([]);
    expect(unsaid).toEqual(["database away"]);

    // One that was written tells nothing.
    const said = startAddressReports({
      report: async () => undefined,
      failed: (error) => failures.push(error),
      unsaid: (error) => unsaid.push(error),
      interfaces: () => ["172.30.0.9"],
      watchMs: 60_000,
    });
    await Bun.sleep(10);
    await said.stop();
    expect(unsaid).toHaveLength(1);
  });

  test("the pool the reports go on is small and gives a statement up within seconds", () => {
    const pool = createAddressPool(
      "postgresql://user:secret@db.internal:5433/sessions",
      createLogger({ sinks: [] }),
      "api-addresses",
      2,
    );
    try {
      expect(pool.options).toMatchObject({
        max: 2,
        connectionTimeoutMillis: 2_000,
        statement_timeout: 2_000,
        query_timeout: 3_000,
      });
    } finally {
      // Nothing connected; end() just settles the pool.
      void pool.end();
    }
  });

  test("the host's interfaces hold loopback", () => {
    expect(interfaceAddresses()).toContain("127.0.0.1");
  });
});

describe("addresses read by asking what holds them", () => {
  test("an awaited read is reported as this process's own are, one read at a time, and unchanged it is not sent again", async () => {
    const reports: Report[] = [];
    let reading = 0;
    let most = 0;
    let reads = 0;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: async () => {
        reads += 1;
        reading += 1;
        most = Math.max(most, reading);
        await Bun.sleep(15);
        reading -= 1;
        return ["172.30.45.3", "172.30.0.11", "172.30.45.3"];
      },
      watchMs: 2,
      repeatMs: 30_000,
    });
    cleanups.push(started.stop);
    await until(() => reads >= 4);
    expect(most).toBe(1);
    expect(reports).toEqual([
      {
        instanceId: expect.stringMatching(/^[0-9a-f-]{36}$/),
        addresses: ["172.30.0.11", "172.30.45.3"],
      },
    ]);
  });

  test("an address the read no longer holds is out of the next report and of the stop's word: what is told is the read of now alone", async () => {
    const reports: Report[] = [];
    let read = ["172.30.0.11", "10.251.49.8"];
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: async () => read,
      watchMs: 2,
      repeatMs: 30_000,
    });
    cleanups.push(started.stop);
    await until(() => reports.length === 1);
    expect(reports[0]?.addresses).toEqual(["10.251.49.8", "172.30.0.11"]);
    // Detached. Kept in the report, the address would stay refused for
    // whatever of the operator's takes it next.
    read = ["172.30.0.11"];
    await until(() => reports.length === 2);
    expect(reports[1]?.addresses).toEqual(["172.30.0.11"]);
    await started.stop();
    expect(reports).toHaveLength(3);
    expect(reports[2]).toEqual({
      instanceId: reports[0]?.instanceId as string,
      addresses: ["172.30.0.11"],
      stopped: true,
    });
  });

  test("a read that fails is told once and asked again; nothing is reported in its place", async () => {
    const reports: Report[] = [];
    const failures: unknown[] = [];
    let away = true;
    let reads = 0;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: (error) => failures.push(error),
      interfaces: async () => {
        reads += 1;
        if (away) throw new Error("the daemon did not answer");
        return ["172.30.0.11"];
      },
      watchMs: 2,
    });
    cleanups.push(started.stop);
    await until(() => reads >= 4);
    expect(reports).toEqual([]);
    expect(failures).toHaveLength(1);
    away = false;
    await until(() => reports.length === 1);
    expect(reports[0]?.addresses).toEqual(["172.30.0.11"]);
  });

  test("a read that answers after the stop is not reported: the stop's word is the last", async () => {
    const reports: Report[] = [];
    let held: Promise<string[]> | null = null;
    let release: (addresses: string[]) => void = () => undefined;
    let pending = 0;
    const started = startAddressReports({
      report: async (report) => {
        reports.push(report);
      },
      failed: () => undefined,
      interfaces: () => {
        if (held === null) return Promise.resolve(["172.30.0.11"]);
        pending += 1;
        return held;
      },
      watchMs: 2,
    });
    await until(() => reports.length === 1);
    held = new Promise((resolve) => {
      release = resolve;
    });
    await until(() => pending === 1);
    await started.stop();
    release(["172.30.0.11", "10.244.46.11"]);
    await Bun.sleep(30);
    expect(
      reports.map(({ addresses, stopped }) => [addresses, stopped]),
    ).toEqual([
      [["172.30.0.11"], undefined],
      [["172.30.0.11"], true],
    ]);
    expect(pending).toBe(1);
  });
});

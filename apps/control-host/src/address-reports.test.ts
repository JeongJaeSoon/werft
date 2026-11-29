import { afterEach, describe, expect, test } from "bun:test";
import { interfaceAddresses, startAddressReports } from "./address-reports.ts";

const cleanups: Array<() => void> = [];
afterEach(() => {
  for (const cleanup of cleanups.splice(0)) cleanup();
});

async function until(done: () => boolean): Promise<void> {
  const deadline = Date.now() + 3_000;
  while (!done()) {
    if (Date.now() > deadline) throw new Error("not reached in 3s");
    await Bun.sleep(5);
  }
}

type Report = { instanceId: string; addresses: readonly string[] };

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

  test("a report that fails is told once and tried again after the pause", async () => {
    const failures: unknown[] = [];
    let tries = 0;
    let clock = 0;
    const started = startAddressReports({
      report: async () => {
        tries += 1;
        if (tries < 3) throw new Error("database away");
      },
      failed: (error) => failures.push(error),
      interfaces: () => ["172.30.0.9"],
      watchMs: 5,
      retryMs: 5_000,
      now: () => clock,
    });
    cleanups.push(started.stop);
    await until(() => tries === 1);
    await Bun.sleep(40);
    expect(tries).toBe(1);
    clock = 5_000;
    await until(() => tries === 2);
    clock = 10_000;
    await until(() => tries === 3);
    expect(failures).toHaveLength(1);
  });

  test("the host's interfaces hold loopback", () => {
    expect(interfaceAddresses()).toContain("127.0.0.1");
  });
});

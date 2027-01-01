import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  COMPONENT_ADDRESS_TIMES,
  type ReportingComponent,
  reportComponentAddresses,
  reportedComponentAddresses,
} from "@werft-ai/db/component-addresses";
import * as schema from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import { startAddressReports } from "./address-reports.ts";
import { connectionNetworkCheck } from "./installation/connection-network.ts";
import { createInstallationHosts } from "./installation/installation-hosts.ts";

// The second window of the recheck, on the rows themselves: a reconciler
// replica at 172.30.0.13 goes, and a container that reports nothing comes
// up at that address under Slack's name. The rows are written by the
// reporter the roles run and read with the times the API reads them with.

describe("an address a stopped component's process left, taken by one that reports nothing", () => {
  let client: PGlite;
  let db: Database;

  beforeAll(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
  });
  afterAll(async () => {
    await client.close();
  });
  beforeEach(async () => {
    await client.exec("DELETE FROM installation_component_addresses");
  });

  const age = (seconds: number) =>
    client.query(
      `UPDATE installation_component_addresses SET reported_at = clock_timestamp() - interval '${seconds} seconds' WHERE addresses @> ARRAY['172.30.0.13']`,
    );

  /** A process of `component` that reports as the roles do, until stopped. */
  async function running(
    component: ReportingComponent,
    addresses: readonly string[],
  ) {
    let landed = 0;
    const reports = startAddressReports({
      report: async (report) => {
        await reportComponentAddresses(db, { component, ...report });
        landed += 1;
      },
      failed: () => undefined,
      interfaces: () => addresses,
      watchMs: 60_000,
    });
    const deadline = Date.now() + 3_000;
    while (landed === 0) {
      if (Date.now() > deadline) throw new Error("no report in 3s");
      await Bun.sleep(5);
    }
    return reports;
  }

  /** The installation as the API sees it, with what the names answer now. */
  async function installation() {
    for (const [component, address] of [
      ["egress-proxy", "172.30.0.6"],
      ["scheduler", "172.30.0.12"],
      ["reconciler", "172.30.0.8"],
      ["slack", "172.30.0.9"],
    ] as const) {
      await reportComponentAddresses(db, {
        instanceId: randomUUID(),
        component,
        addresses: [address, "127.0.0.1"],
      });
    }
    const names: Record<string, string[]> = {
      api: ["172.30.0.10"],
      "egress-proxy": ["172.30.0.6"],
      scheduler: ["172.30.0.12"],
      reconciler: ["172.30.0.8", "172.30.0.13"],
      slack: ["172.30.0.9"],
      "mcp.corp": ["10.244.46.10"],
    };
    const lookup = async (host: string) => {
      const answer = names[host] ?? (/^[0-9.]+$/.test(host) ? [host] : null);
      if (answer === null) {
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      }
      return answer.map((address) => ({ address, family: 4 }));
    };
    const reporting = [
      "api",
      "egress-proxy",
      "scheduler",
      "reconciler",
      "slack",
    ];
    const own = createInstallationHosts({
      names: [],
      components: reporting,
      reporting,
      reported: () => reportedComponentAddresses(db, COMPONENT_ADDRESS_TIMES),
      // Compose: a service's name is its component.
      componentOf: new Map(reporting.map((name) => [name, name])),
      interfaces: () => ["172.30.0.10", "127.0.0.1"],
      lookup,
    });
    const open = async () =>
      connectionNetworkCheck(own, lookup)("http://mcp.corp:8080/mcp");
    return {
      own,
      open,
      /** The replica's container is gone, and another has its address. */
      inherit: () => {
        names.reconciler = ["172.30.0.8"];
        names.slack = ["172.30.0.9", "172.30.0.13"];
      },
      leave: () => {
        names.slack = ["172.30.0.9"];
      },
    };
  }

  test("stopped by a signal, it said so: nothing private is opened from that moment, and its address stays held off for five minutes", async () => {
    const { own, open, inherit, leave } = await installation();
    const replica = await running("reconciler", ["172.30.0.13", "127.0.0.1"]);
    expect(await open()).toEqual({ network: "private" });
    await replica.stop();
    inherit();
    // No second has passed: the row no longer stands for the newcomer.
    expect(await own()).toBeNull();
    expect(await open()).toEqual({ problem: "installation_hosts_unavailable" });
    await age(44);
    expect(await own()).toBeNull();
    // The newcomer gone, the list is back, the address still on it.
    leave();
    expect(await own()).toContain("172.30.0.13");
    await age(4 * 60 + 50);
    expect(await own()).toContain("172.30.0.13");
    await age(5 * 60 + 1);
    // The row is read no longer. (This list still holds the address: Slack's
    // name answered with it, and that is remembered by its own clock.)
    expect(
      (await reportedComponentAddresses(db, COMPONENT_ADDRESS_TIMES)).flatMap(
        (row) => row.addresses,
      ),
    ).not.toContain("172.30.0.13");
  });

  test("killed, it said nothing: its row stands for no newcomer under another component's name, from the first moment", async () => {
    const { own, open, inherit } = await installation();
    // A kill ends no report: the row is left as the last one wrote it.
    await reportComponentAddresses(db, {
      instanceId: randomUUID(),
      component: "reconciler",
      addresses: ["172.30.0.13", "127.0.0.1"],
    });
    // While the reconciler's own name answers with it, the row covers it.
    expect(await open()).toEqual({ network: "private" });
    inherit();
    // Slack's name answers with it now: no Slack process reported it.
    expect(await own()).toBeNull();
    expect(await open()).toEqual({ problem: "installation_hosts_unavailable" });
    await age(46);
    expect(await own()).toBeNull();
  });

  test("killed, its address taken under its own component's name: the row still stands for the newcomer for 45 seconds", async () => {
    const { own, open } = await installation();
    // The reconciler's name answers with 172.30.0.13 beside its replica:
    // until a reconciler reported it, nothing is opened.
    expect(await own()).toBeNull();
    await reportComponentAddresses(db, {
      instanceId: randomUUID(),
      component: "reconciler",
      addresses: ["172.30.0.13", "127.0.0.1"],
    });
    // Whatever answers there now, the name and the row are one component's.
    expect(await open()).toEqual({ network: "private" });
    await age(44);
    expect(await open()).toEqual({ network: "private" });
    await age(46);
    expect(await own()).toBeNull();
    expect(await open()).toEqual({ problem: "installation_hosts_unavailable" });
  });

  test("a process that starts at the address and reports opens it again, whatever the one before it said", async () => {
    const { own, inherit } = await installation();
    const replica = await running("reconciler", ["172.30.0.13", "127.0.0.1"]);
    await replica.stop();
    inherit();
    expect(await own()).toBeNull();
    const slack = await running("slack", ["172.30.0.13", "127.0.0.1"]);
    expect(await own()).toContain("172.30.0.13");
    await slack.stop();
    expect(await own()).toBeNull();
  });
});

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
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  COMPONENT_ADDRESS_TIMES,
  forgetComponentAddresses,
  keepHostAddresses,
  recentHostAddresses,
  reportComponentAddresses,
  reportedComponentAddresses,
} from "./component-addresses.ts";

describe("component address reports", () => {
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

  const age = (instanceId: string, seconds: number) =>
    client.query(
      `UPDATE installation_component_addresses SET reported_at = clock_timestamp() - interval '${seconds} seconds' WHERE instance_id = $1`,
      [instanceId],
    );
  // The times the API reads with, so what is held to here is what it does.
  const rows = () => reportedComponentAddresses(db, COMPONENT_ADDRESS_TIMES);
  const read = async () =>
    [...new Set((await rows()).flatMap((row) => row.addresses))].sort();

  test("every address of every process that reported is read, each once", async () => {
    const proxy = randomUUID();
    const scheduler = randomUUID();
    expect(
      await reportComponentAddresses(db, {
        instanceId: proxy,
        component: "egress-proxy",
        addresses: ["172.30.0.6", "10.244.46.3", "127.0.0.1"],
      }),
    ).toBe(true);
    expect(
      await reportComponentAddresses(db, {
        instanceId: scheduler,
        component: "scheduler",
        addresses: ["172.30.0.12", "127.0.0.1"],
      }),
    ).toBe(true);
    expect(await read()).toEqual([
      "10.244.46.3",
      "127.0.0.1",
      "172.30.0.12",
      "172.30.0.6",
    ]);
  });

  test("a process replaces its own row and no other", async () => {
    const first = randomUUID();
    const second = randomUUID();
    for (const [instanceId, addresses] of [
      [first, ["172.30.0.6", "10.244.46.3"]],
      [second, ["172.30.0.7"]],
    ] as const) {
      await reportComponentAddresses(db, {
        instanceId,
        component: "egress-proxy",
        addresses,
      });
    }
    // The first proxy left the extra network; the second's row is untouched.
    await reportComponentAddresses(db, {
      instanceId: first,
      component: "egress-proxy",
      addresses: ["172.30.0.6"],
    });
    expect(await read()).toEqual(["172.30.0.6", "172.30.0.7"]);
  });

  test("a report under another component's instance id changes nothing", async () => {
    const api = randomUUID();
    await reportComponentAddresses(db, {
      instanceId: api,
      component: "api",
      addresses: ["172.30.0.10", "10.244.46.2"],
    });
    await age(api, 60);
    // What the proxy's bearer can send: the id of the API's row, no address.
    expect(
      await reportComponentAddresses(db, {
        instanceId: api,
        component: "egress-proxy",
        addresses: [],
      }),
    ).toBe(false);
    expect(await read()).toEqual(["10.244.46.2", "172.30.0.10"]);
    const row = await client.query<{ component: string; fresh: boolean }>(
      "SELECT component, reported_at > clock_timestamp() - interval '30 seconds' AS fresh FROM installation_component_addresses WHERE instance_id = $1",
      [api],
    );
    // Neither taken over nor made to look alive.
    expect(row.rows).toEqual([{ component: "api", fresh: false }]);
  });

  test("a row is read for five minutes after its last report, by the database's clock", async () => {
    const proxy = randomUUID();
    await reportComponentAddresses(db, {
      instanceId: proxy,
      component: "egress-proxy",
      addresses: ["10.244.46.3"],
    });
    await age(proxy, 4 * 60 + 50);
    expect(await read()).toEqual(["10.244.46.3"]);
    await age(proxy, 5 * 60 + 1);
    expect(await read()).toEqual([]);
    // Reporting again brings it back under the same id.
    await reportComponentAddresses(db, {
      instanceId: proxy,
      component: "egress-proxy",
      addresses: ["10.244.46.3"],
    });
    expect(await read()).toEqual(["10.244.46.3"]);
  });

  test("a row counts as a running process for 45 seconds after its last report, and is read for five minutes", async () => {
    const proxy = randomUUID();
    await reportComponentAddresses(db, {
      instanceId: proxy,
      component: "egress-proxy",
      addresses: ["10.244.46.3"],
    });
    expect(await rows()).toEqual([
      { component: "egress-proxy", addresses: ["10.244.46.3"], live: true },
    ]);
    await age(proxy, 40);
    expect(await rows()).toEqual([
      { component: "egress-proxy", addresses: ["10.244.46.3"], live: true },
    ]);
    await age(proxy, 46);
    expect(await rows()).toEqual([
      { component: "egress-proxy", addresses: ["10.244.46.3"], live: false },
    ]);
    await age(proxy, 5 * 60 + 1);
    expect(await rows()).toEqual([]);
  });

  test("a process that ended without saying so stands for its addresses for 45 seconds, and not a second more", async () => {
    // Killed, crashed, cut off: nothing was said, and only the time tells.
    const reconciler = randomUUID();
    await reportComponentAddresses(db, {
      instanceId: reconciler,
      component: "reconciler",
      addresses: ["172.30.0.13"],
    });
    await age(reconciler, 44);
    expect(await rows()).toEqual([
      { component: "reconciler", addresses: ["172.30.0.13"], live: true },
    ]);
    await age(reconciler, 46);
    expect(await rows()).toEqual([
      { component: "reconciler", addresses: ["172.30.0.13"], live: false },
    ]);
  });

  test("a process that said it stopped is not a running one from that report on, and its addresses are read for five minutes still", async () => {
    const reconciler = randomUUID();
    const slack = randomUUID();
    for (const [instanceId, component, addresses] of [
      [reconciler, "reconciler", ["172.30.0.13", "10.244.46.13"]],
      [slack, "slack", ["172.30.0.14"]],
    ] as const) {
      await reportComponentAddresses(db, { instanceId, component, addresses });
    }
    expect(
      await reportComponentAddresses(db, {
        instanceId: reconciler,
        component: "reconciler",
        addresses: ["172.30.0.13", "10.244.46.13"],
        stopped: true,
      }),
    ).toBe(true);
    const sorted = async () =>
      (await rows()).sort((a, b) => a.addresses.length - b.addresses.length);
    // Its own row alone, and at once: no second has passed.
    expect(await sorted()).toEqual([
      { component: "slack", addresses: ["172.30.0.14"], live: true },
      {
        component: "reconciler",
        addresses: ["172.30.0.13", "10.244.46.13"],
        live: false,
      },
    ]);
    await age(reconciler, 4 * 60 + 50);
    expect(await read()).toEqual([
      "10.244.46.13",
      "172.30.0.13",
      "172.30.0.14",
    ]);
    await age(reconciler, 5 * 60 + 1);
    expect(await read()).toEqual(["172.30.0.14"]);
  });

  test("the word of a process no report of which landed writes no row: an API from before the mark would take one for a process that just reported", async () => {
    const proxy = randomUUID();
    expect(
      await reportComponentAddresses(db, {
        instanceId: proxy,
        component: "egress-proxy",
        addresses: ["10.244.46.3"],
        stopped: true,
      }),
    ).toBe(false);
    const left = await client.query(
      "SELECT 1 FROM installation_component_addresses",
    );
    expect(left.rows).toEqual([]);
  });

  test("the word that it stopped is the row's last: a report written after it does not take it back, and another component's bearer cannot say it", async () => {
    const api = randomUUID();
    const report = (stopped: boolean, component: "api" | "egress-proxy") =>
      reportComponentAddresses(db, {
        instanceId: api,
        component,
        addresses: ["172.30.0.10"],
        stopped,
      });
    await report(false, "api");
    // What the proxy's bearer can send: the API's id, said as stopped.
    expect(await report(true, "egress-proxy")).toBe(false);
    expect(await rows()).toEqual([
      { component: "api", addresses: ["172.30.0.10"], live: true },
    ]);
    await report(true, "api");
    expect(await rows()).toEqual([
      { component: "api", addresses: ["172.30.0.10"], live: false },
    ]);
    // One sent before the stop and written after it, as a slow database
    // may order them: the id is one process's, and that process stopped.
    expect(await report(false, "api")).toBe(true);
    expect(await rows()).toEqual([
      { component: "api", addresses: ["172.30.0.10"], live: false },
    ]);
  });

  test("the word marks the row and changes nothing else: what was last reported stays, and its time is not moved", async () => {
    const proxy = randomUUID();
    await reportComponentAddresses(db, {
      instanceId: proxy,
      component: "egress-proxy",
      addresses: ["172.30.0.6", "10.244.46.3"],
    });
    await age(proxy, 30);
    // An interface gone a moment before the stop: said with one address less.
    await reportComponentAddresses(db, {
      instanceId: proxy,
      component: "egress-proxy",
      addresses: ["172.30.0.6"],
      stopped: true,
    });
    expect(await rows()).toEqual([
      {
        component: "egress-proxy",
        addresses: ["172.30.0.6", "10.244.46.3"],
        live: false,
      },
    ]);
    const row = await client.query<{ aged: boolean }>(
      "SELECT reported_at < clock_timestamp() - interval '29 seconds' AS aged FROM installation_component_addresses WHERE instance_id = $1",
      [proxy],
    );
    // A replica from before the mark counts 45 seconds from the last
    // report, not from the stop.
    expect(row.rows).toEqual([{ aged: true }]);
    await age(proxy, 5 * 60 + 1);
    expect(await rows()).toEqual([]);
  });

  test("forgetting drops only rows unreported for the given time", async () => {
    const old = randomUUID();
    const live = randomUUID();
    for (const instanceId of [old, live]) {
      await reportComponentAddresses(db, {
        instanceId,
        component: "slack",
        addresses: [instanceId === old ? "172.30.0.20" : "172.30.0.21"],
      });
    }
    await age(old, 3601);
    await age(live, 200);
    await forgetComponentAddresses(db, 3_600_000);
    const left = await client.query<{ instance_id: string }>(
      "SELECT instance_id FROM installation_component_addresses",
    );
    expect(left.rows).toEqual([{ instance_id: live }]);
    expect(await read()).toEqual(["172.30.0.21"]);
  });

  test("what a name answered is kept once, read while it is as new as asked for, and forgotten with the reports", async () => {
    const kept = async () =>
      (
        await client.query(
          "SELECT host, address FROM installation_host_addresses ORDER BY host, address",
        )
      ).rows;
    const [api, store] = [
      { host: "api", address: "172.30.0.3" },
      { host: "store", address: "172.30.0.5" },
    ];
    await keepHostAddresses(db, []);
    await keepHostAddresses(db, [store, api]);
    await client.exec(
      "UPDATE installation_host_addresses SET answered_at = clock_timestamp() - interval '61 seconds'",
    );
    expect(await recentHostAddresses(db, 60_000)).toEqual([]);
    expect(await recentHostAddresses(db, 62_000)).toHaveLength(2);
    // Answered again: as new as now, and still one row.
    await keepHostAddresses(db, [store]);
    expect(await recentHostAddresses(db, 60_000)).toEqual([store]);
    expect(await kept()).toEqual([api, store]);
    await forgetComponentAddresses(db, 60_000);
    expect(await kept()).toEqual([store]);
  });

  test("what a scheduler read of the containers that report none is a row under a component of its own, read as any other", async () => {
    const scheduler = randomUUID();
    expect(
      await reportComponentAddresses(db, {
        instanceId: scheduler,
        component: "inspected",
        addresses: ["172.30.0.11", "172.30.45.3"],
      }),
    ).toBe(true);
    expect(await rows()).toEqual([
      {
        component: "inspected",
        addresses: ["172.30.0.11", "172.30.45.3"],
        live: true,
      },
    ]);
    // Its stop is said as a process's is: the row is no longer of now.
    expect(
      await reportComponentAddresses(db, {
        instanceId: scheduler,
        component: "inspected",
        addresses: [],
        stopped: true,
      }),
    ).toBe(true);
    expect((await rows()).map((row) => row.live)).toEqual([false]);
  });

  test("a component the table does not know is refused by the database", async () => {
    await expect(
      reportComponentAddresses(db, {
        instanceId: randomUUID(),
        component: "worker" as "api",
        addresses: ["172.30.0.30"],
      }),
    ).rejects.toThrow();
  });
});

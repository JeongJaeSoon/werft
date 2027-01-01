import { afterAll, beforeAll, beforeEach, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  type HostAddress,
  keepHostAddresses,
  recentHostAddresses,
} from "@werft-ai/db/component-addresses";
import * as schema from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Lookup } from "../oidc/provider-http.ts";
import { createInstallationHosts } from "./installation-hosts.ts";
import {
  HOST_ADDRESS_HELD_MS,
  sharedHostAddresses,
} from "./shared-host-addresses.ts";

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
  await client.exec("DELETE FROM installation_host_addresses");
});

const age = (seconds: number) =>
  client.query(
    "UPDATE installation_host_addresses SET answered_at = clock_timestamp() - make_interval(secs => $1)",
    [seconds],
  );

/** One API process over the same database, its names answered by `answers`. */
function replica(answers: Record<string, string[]>) {
  const failures: unknown[] = [];
  const writes: Promise<void>[] = [];
  const lookup: Lookup = async (host) =>
    (answers[host] ?? []).map((address) => ({
      address,
      family: address.includes(":") ? 6 : 4,
    }));
  const hosts = createInstallationHosts({
    names: ["postgres", "store"],
    interfaces: () => ["127.0.0.1"],
    lookup,
    shared: sharedHostAddresses({
      write: (rows) => {
        const write = keepHostAddresses(db, rows);
        writes.push(write);
        return write;
      },
      recent: (withinMs) => recentHostAddresses(db, withinMs),
      failed: (error) => failures.push(error),
    }),
  });
  return {
    list: async (except?: string) => {
      const list = await hosts(
        undefined,
        except === undefined ? undefined : { except },
      );
      await Promise.all(writes);
      return list === null ? null : [...list].sort();
    },
    failures,
  };
}

test("what a name answered one API process is on the list of another that has not been told it, for five minutes, and under every spelling once", async () => {
  await replica({
    postgres: ["10.0.0.2", "FD00:0:0:0:0:0:0:3"],
    store: ["10.0.0.5"],
  }).list();
  // Started since: the names answer it with others.
  const started = () =>
    replica({ postgres: ["10.0.0.9"], store: ["10.0.0.5"] }).list();
  const now = ["10.0.0.5", "10.0.0.9", "127.0.0.1", "postgres", "store"];
  const both = [...now, "10.0.0.2", "fd00::3"].sort();
  expect(await started()).toEqual(both);
  await age(299);
  expect(await started()).toEqual(both);
  await age(HOST_ADDRESS_HELD_MS / 1_000 + 1);
  expect(await started()).toEqual(now);
});

test("a call that leaves a name out leaves out what it answered elsewhere too, but not what another name did", async () => {
  await keepHostAddresses(db, [
    { host: "store", address: "10.0.0.6" },
    { host: "store", address: "10.0.0.7" },
    { host: "postgres", address: "10.0.0.7" },
  ]);
  const one = replica({ postgres: ["10.0.0.2"], store: ["10.0.0.5"] });
  expect(await one.list("Store.")).toEqual(
    ["10.0.0.2", "10.0.0.7", "127.0.0.1", "postgres"].sort(),
  );
  expect(await one.list()).toContain("10.0.0.6");
});

test("while what the others were told cannot be read there is no list", async () => {
  const hosts = createInstallationHosts({
    names: ["postgres"],
    interfaces: () => ["127.0.0.1"],
    lookup: async () => [{ address: "10.0.0.2", family: 4 }],
    shared: {
      keep: () => {},
      recent: async () => {
        throw new Error("database away");
      },
    },
  });
  expect(await hosts()).toBeNull();
});

test("an address is written once in thirty seconds, a public one never, and one that failed again with the next answer", async () => {
  const written: (readonly HostAddress[])[] = [];
  const failures: unknown[] = [];
  let at = 0;
  let away = true;
  const { keep } = sharedHostAddresses({
    write: async (rows) => {
      if (away) throw new Error("database away");
      written.push(rows);
    },
    recent: async () => [],
    failed: (error) => failures.push(error),
    now: () => at,
  });
  const inside = { host: "store", address: "10.0.0.5" };
  const outside = { host: "store", address: "52.216.0.1" };
  keep([outside]);
  keep([]);
  keep([inside, outside]);
  await Bun.sleep(0);
  expect(failures).toHaveLength(1);
  away = false;
  keep([inside, outside, inside]);
  keep([inside]);
  at = 29_999;
  keep([inside]);
  expect(written).toEqual([[inside]]);
  at = 30_000;
  keep([inside]);
  expect(written).toEqual([[inside], [inside]]);
  // Another name's answer is a row of its own.
  keep([{ host: "postgres", address: "10.0.0.5" }]);
  expect(written).toHaveLength(3);
  expect(failures).toHaveLength(1);
});

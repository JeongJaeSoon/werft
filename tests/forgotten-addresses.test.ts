import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  test,
} from "bun:test";
import { randomUUID } from "node:crypto";
import { join } from "node:path";
import type { PGlite } from "@electric-sql/pglite";
import type { Database } from "@werft-ai/db";
import {
  COMPONENT_ADDRESS_TIMES,
  INSPECTED_COMPONENT,
  keepHostAddresses,
  REPORTING_COMPONENTS,
  recentHostAddresses,
  reportComponentAddresses,
  reportedComponentAddresses,
} from "@werft-ai/db/component-addresses";
import * as schema from "@werft-ai/db/schema";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  connectionNetworkCheck,
  objectStoreOnBeat,
} from "../apps/control-host/src/api/installation/connection-network.ts";
import { createInstallationHosts } from "../apps/control-host/src/api/installation/installation-hosts.ts";
import {
  HOST_ADDRESS_HELD_MS,
  sharedHostAddresses,
} from "../apps/control-host/src/api/installation/shared-host-addresses.ts";

// What scripts/restore.sh and `scripts/test-ops.sh start`, `reseed` and
// `upgrade` run on the database before the apps come up, and what an API
// started right after makes of it. When the scripts run it is in test-ops.test.ts.

const lib = join(import.meta.dir, "../scripts/lib/backup-lib.sh");

let client: PGlite;
let db: Database;
let forget: string;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
  const printed = Bun.spawnSync([
    "bash",
    "-c",
    'source "$1"; printf %s "$FORGET_ADDRESSES_SQL"',
    "print",
    lib,
  ]);
  forget = printed.stdout.toString();
});
afterAll(async () => {
  await client.close();
});

const report = (component: string, addresses: readonly string[]) =>
  reportComponentAddresses(db, {
    addresses: [...addresses, "127.0.0.1"],
    component: component as (typeof REPORTING_COMPONENTS)[number],
    instanceId: randomUUID(),
  });
const left = async () => [
  ...(await reportedComponentAddresses(db, COMPONENT_ADDRESS_TIMES)),
  ...(await recentHostAddresses(db, HOST_ADDRESS_HELD_MS)),
];

// The earlier containers: Slack's was at the address an MCP server has now.
beforeEach(async () => {
  await client.exec(
    "DELETE FROM installation_component_addresses; DELETE FROM installation_host_addresses",
  );
  await report("slack", ["172.30.0.13"]);
  await keepHostAddresses(db, [{ address: "172.30.0.14", host: "postgres" }]);
});

describe("an installation whose earlier addresses were cleared", () => {
  const NOW = {
    api: "172.30.0.2",
    "egress-proxy": "172.30.0.3",
    scheduler: "172.30.0.4",
    reconciler: "172.30.0.5",
    slack: "172.30.0.6",
    postgres: "172.30.0.7",
    localstack: "172.30.0.8",
  };
  const names: Record<string, string> = {
    ...NOW,
    "mcp.corp": "172.30.0.13",
    "other.corp": "172.30.0.14",
  };

  const lookup = async (host: string) => {
    const address = names[host] ?? (/^[0-9.]+$/.test(host) ? host : null);
    if (address === null) {
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    }
    return [{ address, family: 4 }];
  };

  /** What an API just started, as compose wires it, holds off. */
  const ownHosts = () =>
    createInstallationHosts({
      componentOf: new Map(REPORTING_COMPONENTS.map((name) => [name, name])),
      components: REPORTING_COMPONENTS,
      inspected: true,
      interfaces: () => [NOW.api, "127.0.0.1"],
      lookup,
      names: ["postgres", "localstack"],
      reported: () => reportedComponentAddresses(db, COMPONENT_ADDRESS_TIMES),
      reporting: REPORTING_COMPONENTS,
      shared: sharedHostAddresses({
        failed: (error) => {
          throw error;
        },
        recent: (withinMs) => recentHostAddresses(db, withinMs),
        write: (rows) => keepHostAddresses(db, rows),
      }),
    });

  function api() {
    const check = connectionNetworkCheck(ownHosts(), lookup);
    return (host: string) => check(`http://${host}:8080/mcp`);
  }

  const reports = [
    ...(["egress-proxy", "scheduler", "reconciler", "slack"] as const).map(
      (name) => [name, NOW[name]] as const,
    ),
    [INSPECTED_COMPONENT, NOW.postgres, NOW.localstack] as const,
  ];

  test("opens nothing private until every component has reported, whichever is last, and then all but its own", async () => {
    for (const last of reports) {
      await client.exec(forget);
      const open = api();
      const closed = { problem: "installation_hosts_unavailable" } as const;
      expect(await open("mcp.corp")).toEqual(closed);
      for (const [name, ...addresses] of reports.filter(
        (one) => one !== last,
      )) {
        await report(name, addresses);
        expect(await open("mcp.corp")).toEqual(closed);
      }
      await report(last[0], last.slice(1));
      expect(await open("mcp.corp")).toEqual({ network: "private" });
      expect(await open("other.corp")).toEqual({ network: "private" });
      for (const address of Object.values(NOW)) {
        expect(await open(address)).toEqual({ problem: "address_not_allowed" });
      }
    }
  });

  test("not cleared, an address an earlier container had stays refused", async () => {
    const open = api();
    for (const [name, ...addresses] of reports) await report(name, addresses);
    for (const host of ["mcp.corp", "other.corp"]) {
      expect(await open(host)).toEqual({ problem: "address_not_allowed" });
    }
  });

  // The first message after an upgrade: its worker reads the session's files.
  test("the object store is reached at an address an earlier container had, and every other component's stays off", async () => {
    await report("egress-proxy", [NOW.localstack]);
    await client.exec(forget);
    for (const [name, ...addresses] of reports) await report(name, addresses);
    const store = objectStoreOnBeat(
      "localstack",
      "http://localstack:4566",
      ownHosts(),
      { every: () => {}, now: () => 0 },
      lookup,
    );
    await store.judge();
    expect(store.network()).toBe("private");
    const denied = await store.deny();
    expect(denied).not.toContain(NOW.localstack);
    const { localstack: _, ...others } = NOW;
    expect(denied).toEqual(expect.arrayContaining(Object.values(others)));
  });
});

describe("while something else is connected to the database", () => {
  // PGlite has one connection: the view is stood in for, ahead of the real one.
  const others = async (rows: string) => {
    await client.exec(`CREATE VIEW public.pg_stat_activity AS ${rows};
      SET search_path = public, pg_catalog`);
  };
  const row = (database: string, pid: string, type: string) =>
    `SELECT ${database}::name AS datname, ${pid} AS pid, ${type}::text AS backend_type`;

  test.each<[string, string, boolean]>([
    ["an app", row("current_database()", "1", "'client backend'"), true],
    ["one it may not read", row("current_database()", "1", "NULL"), true],
    [
      "nothing but itself, a worker of the server and another database's app",
      [
        row("current_database()", "pg_backend_pid()", "'client backend'"),
        row("current_database()", "1", "'autovacuum worker'"),
        row("'other'", "1", "'client backend'"),
      ].join(" UNION ALL "),
      false,
    ],
    [
      "an app that comes while the tables are not locked yet",
      `${row("current_database()", "1", "'client backend'")} WHERE (
        SELECT count(*) FROM pg_locks WHERE mode = 'AccessExclusiveLock' AND granted
          AND relation IN ('public.installation_component_addresses'::regclass,
            'public.installation_host_addresses'::regclass)) < 2`,
      false,
    ],
  ])("%s", async (_, rows, kept) => {
    await others(rows);
    try {
      const said = await client.exec(forget).then(
        () => "",
        (error: Error) => error.message,
      );
      expect(said).toBe(kept ? "the database has another connection" : "");
      await client.exec("ROLLBACK");
      expect(await left()).toHaveLength(kept ? 2 : 0);
    } finally {
      await client.exec(
        "ROLLBACK; DROP VIEW public.pg_stat_activity; SET search_path = public",
      );
    }
  });
});

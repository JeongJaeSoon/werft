import { describe, expect, test } from "bun:test";
import { DatabaseServerAddressesError } from "@werft-ai/db";
import {
  createDatabaseAddresses,
  databaseComponent,
} from "./database-addresses.ts";
import { componentHostNames } from "./installation-hosts.ts";

const COMPOSE = new URL(
  "../../../../../infra/compose.core.yml",
  import.meta.url,
);

describe("databaseComponent", () => {
  const components = ["api", "egress-proxy", "postgres", "migrate?", "slack?"];
  const url = (host: string) => `postgresql://user:pw@${host}:5432/sessions`;

  test("a database the deployment lists as its own is named, however the name is written", () => {
    for (const host of ["postgres", "Postgres", "postgres.", "POSTGRES."]) {
      expect([host, databaseComponent(url(host), components)]).toEqual([
        host,
        "postgres",
      ]);
    }
    // A component the deployment may leave out is one of its own all the same.
    expect(databaseComponent(url("migrate"), components)).toBe("migrate");
  });

  test("a database it does not list is none: a managed one, the operator's, a name that only begins or ends alike", () => {
    for (const host of [
      "db.cluster-abc.ap-northeast-1.rds.amazonaws.com",
      "db.corp",
      "pgbouncer",
      "postgres.default.svc.cluster.local",
      "my-postgres",
      "postgres2",
    ]) {
      expect([host, databaseComponent(url(host), components)]).toEqual([
        host,
        null,
      ]);
    }
  });

  test("it is told by the name, never by an address: an address is no component even where the list holds it", () => {
    const listed = [...components, "172.30.0.5", "fd00::5"];
    for (const host of ["172.30.0.5", "127.0.0.1", "[fd00::5]", "[::1]"]) {
      expect([host, databaseComponent(url(host), listed)]).toEqual([
        host,
        null,
      ]);
    }
  });

  test("the host is where the driver connects: a host parameter over the URL's own", () => {
    // No host in the URL, and the parameter names the component.
    expect(
      databaseComponent(
        "postgresql://user@/sessions?host=postgres",
        components,
      ),
    ).toBe("postgres");
    // Another host in the URL: the driver connects to the parameter's.
    expect(
      databaseComponent(
        "postgresql://user:pw@db.corp:5432/sessions?host=Postgres.",
        components,
      ),
    ).toBe("postgres");
    // The URL's own host names the component where the parameter does
    // not: an address there may be that component's.
    for (const host of ["10.0.0.5", "db.corp", "/var/run/postgresql"]) {
      expect(
        databaseComponent(
          `postgresql://user:pw@postgres:5432/sessions?host=${host}`,
          components,
        ),
      ).toBe("postgres");
    }
    expect(
      databaseComponent(
        "postgresql://user@db.corp/sessions?connectionString=" +
          encodeURIComponent("postgresql://user@postgres/sessions"),
        components,
      ),
    ).toBe("postgres");
    expect(
      databaseComponent(
        "postgresql://user:pw@db.corp/sessions?host=10.0.0.5",
        components,
      ),
    ).toBeNull();
  });

  test("a socket path, a URL that does not parse and a deployment that names no component are none", () => {
    expect(databaseComponent("postgresql:///sessions", components)).toBeNull();
    expect(databaseComponent("not a url", components)).toBeNull();
    expect(databaseComponent(url("postgres"), null)).toBeNull();
    expect(databaseComponent(url("postgres"), [])).toBeNull();
  });

  test("compose's database is one of the components compose names; the chart names no database", async () => {
    const text = await Bun.file(COMPOSE).text();
    const list = /^ {6}INSTALLATION_COMPONENT_HOSTS: (.*)$/m.exec(text)?.[1];
    const database = /^ {6}DATABASE_URL: (\S+)$/m.exec(text)?.[1];
    if (list === undefined || database === undefined) {
      throw new Error("compose.core.yml gives the API no list or database");
    }
    // The URL as compose writes it, its interpolations taken out.
    const written = database.replace(/\$\{[^}]*\}/g, "x");
    expect(URL.parse(written)?.hostname).toBe("postgres");
    expect(
      databaseComponent(
        written,
        componentHostNames({ INSTALLATION_COMPONENT_HOSTS: list }),
      ),
    ).toBe("postgres");
    // What the chart renders for an install named ap-werft: its Services.
    expect(
      databaseComponent(url("db.corp"), [
        "ap-werft-api",
        "ap-werft-api-pods",
        "ap-werft-egress-proxy",
        "ap-werft-proxy-pods",
      ]),
    ).toBeNull();
  });
});

describe("createDatabaseAddresses", () => {
  function setup(read: () => Promise<readonly string[]>) {
    const changed: (readonly string[])[] = [];
    const failed: string[] = [];
    const addresses = createDatabaseAddresses({
      read,
      changed: (now) => changed.push(now),
      failed: (problem) => failed.push(problem),
    });
    return { addresses, changed, failed };
  }

  test("every call reads the server again, and what it holds now is what comes back", async () => {
    let now = ["127.0.0.1", "172.30.0.5"];
    let reads = 0;
    const { addresses } = setup(async () => {
      reads += 1;
      return now;
    });
    expect(await addresses.read()).toEqual(["127.0.0.1", "172.30.0.5"]);
    // docker network connect: the next call holds the new address.
    now = ["127.0.0.1", "172.30.0.5", "10.244.46.5"];
    expect(await addresses.read()).toEqual([
      "127.0.0.1",
      "172.30.0.5",
      "10.244.46.5",
    ]);
    // And disconnect: it is gone from the next.
    now = ["127.0.0.1", "172.30.0.5"];
    expect(await addresses.read()).toEqual(["127.0.0.1", "172.30.0.5"]);
    expect(reads).toBe(3);
  });

  test("a read that fails gives nothing, never what an earlier read held", async () => {
    let fail: Error | null = null;
    const { addresses } = setup(async () => {
      if (fail !== null) throw fail;
      return ["127.0.0.1", "172.30.0.5", "10.244.46.5"];
    });
    expect(await addresses.read()).toHaveLength(3);
    for (const [error, problem] of [
      [new DatabaseServerAddressesError("refused"), "refused"],
      [new DatabaseServerAddressesError("unreadable"), "unreadable"],
      [new Error("connection terminated"), "unreadable"],
    ] as const) {
      fail = error;
      // Thrown to the call that asked, saying how; never an older answer.
      const thrown = await addresses.read().catch((caught) => caught);
      expect(thrown).toBeInstanceOf(DatabaseServerAddressesError);
      expect((thrown as DatabaseServerAddressesError).problem).toBe(problem);
    }
    fail = null;
    expect(await addresses.read()).toHaveLength(3);
  });

  test("the addresses are told when first read and whenever they differ, in whatever order they came; a failure once each time it starts or changes", async () => {
    let now: readonly string[] | Error = ["172.30.0.5", "127.0.0.1"];
    const { addresses, changed, failed } = setup(async () => {
      if (now instanceof Error) throw now;
      return now;
    });
    await addresses.read();
    now = ["127.0.0.1", "172.30.0.5", "127.0.0.1"];
    await addresses.read();
    expect(changed).toEqual([["127.0.0.1", "172.30.0.5"]]);
    now = ["127.0.0.1", "172.30.0.5", "10.244.46.5"];
    await addresses.read();
    await addresses.read();
    expect(changed).toHaveLength(2);
    expect(changed[1]).toEqual(["10.244.46.5", "127.0.0.1", "172.30.0.5"]);

    const held = now;
    const fails = () => addresses.read().catch(() => {});
    now = new DatabaseServerAddressesError("refused");
    await fails();
    await fails();
    expect(failed).toEqual(["refused"]);
    now = new DatabaseServerAddressesError("unreadable");
    await fails();
    expect(failed).toEqual(["refused", "unreadable"]);
    // Read again as before: no change to tell, and the next failure is told.
    now = held;
    await addresses.read();
    expect(changed).toHaveLength(2);
    now = new DatabaseServerAddressesError("unreadable");
    await fails();
    expect(failed).toEqual(["refused", "unreadable", "unreadable"]);
  });
});

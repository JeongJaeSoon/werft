import { describe, expect, jest, test } from "bun:test";
import { DatabaseServerAddressesError } from "@werft-ai/db";
import { OutboundRefusedError } from "@werft-ai/platform";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { createProviderRequest } from "../oidc/provider-http.ts";
import { recordedExchange } from "../oidc/test-support/recorded-exchange.ts";
import {
  connectionNetworkCheck,
  privateConnectionOutbound,
} from "./connection-network.ts";
import { createDatabaseAddresses } from "./database-addresses.ts";
import {
  componentHostNames,
  createInstallationHosts,
  type InstallationHostsWatch,
  inspectedByDeployment,
  installationHostNames,
  MAX_DENIED_HOSTS,
  proxyAddressesEndpoint,
  reportingHostComponents,
  reportingHostNames,
} from "./installation-hosts.ts";
import { proxyAddressesDirect } from "./proxy-addresses.ts";

const COMPOSE = new URL(
  "../../../../../infra/compose.core.yml",
  import.meta.url,
);

/** The services compose.core.yml defines, and the API's component list there. */
async function composeShape(): Promise<{
  services: string[];
  components: string;
}> {
  const text = await Bun.file(COMPOSE).text();
  const block = text.slice(text.indexOf("\nservices:\n"));
  const end = block.slice(1).search(/\n[a-z]/);
  const services = [
    ...(end < 0 ? block : block.slice(0, end + 1)).matchAll(
      /^ {2}([a-z0-9-]+):$/gm,
    ),
  ].map((match) => match[1] as string);
  const components = /^ {6}INSTALLATION_COMPONENT_HOSTS: (.*)$/m.exec(
    text,
  )?.[1];
  if (components === undefined)
    throw new Error("no INSTALLATION_COMPONENT_HOSTS");
  return { services, components };
}

/** The dev overlay's list, and the services it turns off. */
async function devShape(): Promise<{ components: string; off: string[] }> {
  const text = await Bun.file(
    new URL("../../../../../infra/compose.dev.yml", import.meta.url),
  ).text();
  const components = /^ {6}INSTALLATION_COMPONENT_HOSTS: (.*)$/m.exec(
    text,
  )?.[1];
  if (components === undefined)
    throw new Error("no INSTALLATION_COMPONENT_HOSTS in the dev overlay");
  const off = [
    ...text.matchAll(/^ {2}([a-z0-9-]+):\n {4}profiles: !override/gm),
  ].map((match) => match[1] as string);
  return { components, off };
}

describe("installationHostNames", () => {
  test("reads the hosts the API is wired to, as configured and each once", () => {
    expect(
      installationHostNames({
        DATABASE_URL: "postgresql://user:pw@Postgres.:5432/sessions",
        WORKER_GATEWAY_URL: "http://api:3200",
        AWS_ENDPOINT_URL: "http://[FD00::9]:8333",
        // Not read beside an endpoint the storage client is given.
        AWS_ENDPOINT_URL_S3: "https://retired-store.internal",
        EGRESS_AUTHORIZER_HOST: "0.0.0.0",
        KUBERNETES_SERVICE_HOST: "10.96.0.1",
        // The gateway's name again, in two more spellings.
        EGRESS_PRIVATE_DENY_HOSTS: " vip.internal , 172.30.64.1,,API,api.",
      }).sort(),
    ).toEqual(
      [
        "0.0.0.0",
        "10.96.0.1",
        "172.30.64.1",
        "api",
        // As written: the resolver is asked the absolute name too.
        "api.",
        "[fd00::9]",
        "postgres.",
        "vip.internal",
      ].sort(),
    );
    // The object store the AWS SDK falls back to, while the store is on.
    const sdk = { AWS_ENDPOINT_URL_S3: "https://s3.corp.internal" };
    expect(installationHostNames(sdk)).toEqual(["s3.corp.internal"]);
    expect(
      installationHostNames({ ...sdk, CHECKPOINT_OBJECT_STORE: "disabled" }),
    ).toEqual([]);
    expect(installationHostNames({})).toEqual([]);
    // A database on a socket path names no host.
    expect(
      installationHostNames({ DATABASE_URL: "postgresql:///sessions" }),
    ).toEqual([]);
  });

  test("the database is held off where the driver connects: a host parameter over the URL's own", () => {
    for (const [url, names] of [
      // No host in the URL: the parameter is the one host.
      ["postgresql://user@/sessions?host=postgres", ["postgres"]],
      // Another host in the URL: the driver connects to the parameter's,
      // and the URL's own is held off as it was before the parameter was
      // read.
      [
        "postgresql://user:pw@other:5432/sessions?host=DB.corp.",
        ["db.corp.", "other"],
      ],
      [
        "postgresql://user:pw@postgres/sessions?host=10.0.0.5",
        ["10.0.0.5", "postgres"],
      ],
      // A connection string in the parameters is where the driver connects.
      [
        "postgresql://user@postgres/sessions?connectionString=" +
          encodeURIComponent("postgresql://user@db.corp/sessions"),
        ["db.corp", "postgres"],
      ],
      // A socket directory in the parameter names no host.
      [
        "postgresql://user@postgres/sessions?host=/var/run/postgresql",
        ["postgres"],
      ],
      ["postgresql://user@/sessions?host=/var/run/postgresql", []],
      // The driver reads the value untrimmed: here no socket path but a
      // relative URL with a host parameter.
      [" /sessions?host=db.corp", ["db.corp"]],
      // Blanks alone: the driver reads a host of its parser's into them.
      ["\t", ["base"]],
      // An IPv6 address the driver dials with its zone is held off without
      // it.
      [
        "postgresql://user@db.corp/sessions?host=fe80%3A%3A1%25eth0",
        ["fe80::1", "db.corp"],
      ],
    ] as const) {
      expect([url, installationHostNames({ DATABASE_URL: url })]).toEqual([
        url,
        [...names],
      ]);
    }
  });

  test("a value that names no host stops the start rather than leave a hole", () => {
    expect(() =>
      installationHostNames({ EGRESS_PRIVATE_DENY_HOSTS: "vip.internal:443" }),
    ).toThrow("EGRESS_PRIVATE_DENY_HOSTS");
    expect(() =>
      installationHostNames({ WORKER_GATEWAY_URL: "not a url" }),
    ).toThrow("WORKER_GATEWAY_URL");
  });
});

describe("componentHostNames", () => {
  test("reads the deployment's components as written, each once", () => {
    expect(
      componentHostNames({
        INSTALLATION_COMPONENT_HOSTS: " egress-proxy , Slack,,slack.,10.0.0.7",
      }),
    ).toEqual(["egress-proxy", "slack", "slack.", "10.0.0.7"]);
    // The mark of one that may be left out is kept for the list.
    expect(
      componentHostNames({ INSTALLATION_COMPONENT_HOSTS: "migrate?,Worker?" }),
    ).toEqual(["migrate?", "worker?"]);
  });

  test("none named is none known, never an empty list", () => {
    expect(componentHostNames({})).toBeNull();
    expect(
      componentHostNames({ INSTALLATION_COMPONENT_HOSTS: " , " }),
    ).toBeNull();
  });

  test("an entry that names no host stops the start", () => {
    expect(() =>
      componentHostNames({ INSTALLATION_COMPONENT_HOSTS: "egress-proxy:3128" }),
    ).toThrow("INSTALLATION_COMPONENT_HOSTS");
  });

  test("compose names every service it defines", async () => {
    const { services, components } = await composeShape();
    expect(services).toContain("egress-proxy");
    // Written out, never interpolated: no .env or shell value shortens it.
    expect(components).not.toContain("$");
    const named =
      componentHostNames({ INSTALLATION_COMPONENT_HOSTS: components }) ?? [];
    expect(named.map((name) => name.replace(/\?$/, "")).sort()).toEqual(
      [...services].sort(),
    );
    // Only what is not always running may be absent on not implemented:
    // a service that keeps running is never one Docker's DNS lacks.
    expect(named.filter((name) => name.endsWith("?")).sort()).toEqual([
      "conversation-runtime?",
      "migrate?",
      "worker?",
    ]);
  });

  test("the dev overlay names the same services and marks the ones it turns off", async () => {
    const core =
      componentHostNames({
        INSTALLATION_COMPONENT_HOSTS: (await composeShape()).components,
      }) ?? [];
    const { components, off } = await devShape();
    expect(off.sort()).toEqual(["maintenance", "slack"]);
    const marked = new Set(off);
    expect(
      componentHostNames({ INSTALLATION_COMPONENT_HOSTS: components }),
    ).toEqual(core.map((name) => (marked.has(name) ? `${name}?` : name)));
  });
});

describe("createInstallationHosts", () => {
  const answering =
    (answers: Record<string, string[] | Error>, asked: string[] = []) =>
    async (host: string) => {
      asked.push(host);
      const answer = answers[host];
      if (answer === undefined || answer instanceof Error) {
        throw (
          answer ?? Object.assign(new Error("not found"), { code: "ENOTFOUND" })
        );
      }
      return answer.map((address) => ({ address, family: 4 }));
    };

  test("every interface address of this process, each name, and what each name resolves to", async () => {
    const asked: string[] = [];
    const hosts = createInstallationHosts({
      names: ["postgres", "api", "10.96.0.1"],
      interfaces: () => ["127.0.0.1", "::1", "172.20.0.3", "fe80::1%eth0"],
      lookup: answering(
        { postgres: ["172.20.0.2"], api: ["172.20.0.3", "FD00:0:0:0:0:0:0:3"] },
        asked,
      ),
    });
    expect([...((await hosts()) ?? [])].sort()).toEqual(
      [
        "postgres",
        "api",
        "10.96.0.1",
        "127.0.0.1",
        "::1",
        "172.20.0.3",
        "fe80::1",
        "172.20.0.2",
        "fd00::3",
      ].sort(),
    );
    // An address names itself: nothing is asked for it.
    expect(asked.sort()).toEqual(["api", "postgres"]);
  });

  test("a call that leaves one name out drops it and what it alone answered, still asks it, and keeps an address another name holds", async () => {
    const asked: string[] = [];
    const hosts = createInstallationHosts({
      names: ["postgres", "seaweedfs"],
      interfaces: () => ["127.0.0.1"],
      lookup: answering(
        {
          postgres: ["172.20.0.2", "172.20.0.9"],
          seaweedfs: ["172.20.0.5", "172.20.0.9"],
        },
        asked,
      ),
    });
    expect([...((await hosts()) ?? [])].sort()).toEqual(
      [
        "postgres",
        "seaweedfs",
        "127.0.0.1",
        "172.20.0.2",
        "172.20.0.5",
        "172.20.0.9",
      ].sort(),
    );
    asked.length = 0;
    expect(
      [...((await hosts(undefined, { except: "SeaweedFS" })) ?? [])].sort(),
    ).toEqual(["postgres", "127.0.0.1", "172.20.0.2", "172.20.0.9"].sort());
    expect(asked.sort()).toEqual(["postgres", "seaweedfs"]);
    // The next call without it is whole again.
    expect(new Set(await hosts()).has("172.20.0.5")).toBe(true);
  });

  test("more hosts than the proxy reads leaves no list, never a shorter one", async () => {
    const many = (count: number) =>
      Array.from(
        { length: count },
        (_, index) => `10.1.${index >> 8}.${index & 255}`,
      );
    const at = createInstallationHosts({
      names: [],
      interfaces: () => many(MAX_DENIED_HOSTS),
    });
    expect(await at()).toHaveLength(MAX_DENIED_HOSTS);
    const overflowed: number[] = [];
    const over = createInstallationHosts({
      names: [],
      interfaces: () => many(MAX_DENIED_HOSTS + 1),
      overflowed: (count) => overflowed.push(count),
    });
    expect(await over()).toBeNull();
    // Said, so the operator is told why the list is not there.
    expect(overflowed).toEqual([MAX_DENIED_HOSTS + 1]);
  });

  test("a name configured relative and absolute is asked both ways, and both answers are held off", async () => {
    const hosts = createInstallationHosts({
      names: installationHostNames({
        DATABASE_URL: "postgresql://user:pw@db.corp:5432/sessions",
        EGRESS_PRIVATE_DENY_HOSTS: "db.corp.",
      }),
      interfaces: () => [],
      lookup: answering({
        "db.corp": ["10.20.0.11"],
        "db.corp.": ["10.20.0.12"],
      }),
    });
    expect(await hosts()).toEqual(["db.corp", "10.20.0.11", "10.20.0.12"]);
  });

  test("a name is asked as it is configured and compared without its trailing dot", async () => {
    const asked: string[] = [];
    const hosts = createInstallationHosts({
      names: ["Postgres.", "[fd00::9]"],
      interfaces: () => [],
      lookup: answering({ "Postgres.": ["172.20.0.2"] }, asked),
    });
    expect(await hosts()).toEqual(["postgres", "fd00::9", "172.20.0.2"]);
    expect(asked).toEqual(["Postgres."]);
  });

  test("a component is held off by name and by what it resolves to; one with no address by name alone", async () => {
    const hosts = createInstallationHosts({
      names: ["postgres"],
      components: [
        "postgres",
        "egress-proxy",
        "slack",
        "conversation-runtime",
        "migrate?",
        "scheduler",
      ],
      interfaces: () => [],
      lookup: answering({
        postgres: ["172.20.0.2"],
        "egress-proxy": ["172.20.0.6", "172.21.0.6"],
        slack: ["172.20.0.8"],
        // conversation-runtime is off: the resolver knows no such name.
        // A one-shot that exited, as Docker's DNS answers it where the
        // host's resolver takes no single label.
        migrate: Object.assign(new Error("no"), { code: "ENOTIMP" }),
        scheduler: Object.assign(new Error("no"), { code: "ENODATA" }),
      }),
    });
    expect([...((await hosts()) ?? [])].sort()).toEqual(
      [
        "postgres",
        "172.20.0.2",
        "egress-proxy",
        "172.20.0.6",
        "172.21.0.6",
        "slack",
        "172.20.0.8",
        "conversation-runtime",
        "migrate",
        "scheduler",
      ].sort(),
    );
  });

  test("a component the resolver cannot answer for, and a wired name that does not exist, leave no list", async () => {
    const notImplemented = Object.assign(new Error("no"), { code: "ENOTIMP" });
    const tryAgain = Object.assign(new Error("no"), { code: "EAI_AGAIN" });
    for (const [names, components, answers] of [
      // Asked and not answered: it may be running at an address unknown.
      [[], ["egress-proxy"], { "egress-proxy": new Error("EAI_AGAIN") }],
      // Not implemented is absence only of one that may be left out.
      [[], ["egress-proxy"], { "egress-proxy": notImplemented }],
      [[], ["egress-proxy"], { "egress-proxy": tryAgain }],
      [["migrate"], ["migrate?"], { migrate: notImplemented }],
      [["migrate"], ["migrate?"], { migrate: tryAgain }],
      [[], ["migrate", "migrate?"], { migrate: tryAgain }],
      [[], ["migrate", "migrate?"], { migrate: notImplemented }],
      [[], ["migrate?", "migrate"], { migrate: notImplemented }],
      [[], ["egress-proxy"], { "egress-proxy": ["not-an-address"] }],
      // Wired and absent stays a hole, even when it is a component too.
      [["postgres"], ["postgres"], {}],
    ] as const) {
      const hosts = createInstallationHosts({
        names,
        components,
        interfaces: () => [],
        lookup: answering(answers as Record<string, string[] | Error>),
      });
      expect([names, components, await hosts()]).toEqual([
        names,
        components,
        null,
      ]);
    }
  });

  test("a name that stops answering is told once, with why, and again after it answered", async () => {
    const told: string[] = [];
    const answers: Record<string, string[] | Error> = {
      "egress-proxy": Object.assign(new Error("again"), { code: "EAI_AGAIN" }),
    };
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      interfaces: () => [],
      lookup: answering(answers),
      unanswered: (host, reason) => told.push(`${host} ${reason}`),
    });
    expect([await hosts(), await hosts()]).toEqual([null, null]);
    answers["egress-proxy"] = ["172.20.0.5"];
    expect(await hosts()).not.toBeNull();
    answers["egress-proxy"] = ["not-an-address"];
    await hosts();
    expect(told).toEqual([
      "egress-proxy EAI_AGAIN",
      "egress-proxy an answer that is no address",
    ]);
  });

  test("an answer to a question older than the newest failure does not count as answering again", async () => {
    const told: string[] = [];
    let release: (value: { address: string; family: number }[]) => void =
      () => {};
    let calls = 0;
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      interfaces: () => [],
      lookup: async () => {
        calls += 1;
        if (calls === 1) {
          return new Promise((resolve) => {
            release = resolve;
          });
        }
        throw Object.assign(new Error("again"), { code: "EAI_AGAIN" });
      },
      unanswered: (host, reason) => told.push(`${host} ${reason}`),
    });
    const slow = hosts();
    await hosts();
    release([{ address: "172.20.0.5", family: 4 }]);
    await slow;
    await hosts();
    expect(told).toEqual(["egress-proxy EAI_AGAIN"]);
  });

  test("with no components named there is no list at all", async () => {
    const hosts = createInstallationHosts({
      names: ["postgres"],
      components: componentHostNames({}),
      interfaces: () => ["172.20.0.3"],
      lookup: answering({ postgres: ["172.20.0.2"] }),
    });
    expect(await hosts()).toBeNull();
  });

  test("a component that stops resolving stays held off at its last address for five minutes", async () => {
    let clock = 0;
    let answer: string[] | Error = ["172.20.0.6"];
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      interfaces: () => [],
      lookup: async () => {
        if (answer instanceof Error) throw answer;
        return answer.map((address) => ({ address, family: 4 }));
      },
      now: () => clock,
    });
    expect(await hosts()).toEqual(["egress-proxy", "172.20.0.6"]);
    answer = Object.assign(new Error("gone"), { code: "ENOTFOUND" });
    clock += 1;
    expect(await hosts()).toEqual(["egress-proxy", "172.20.0.6"]);
    clock += 5 * 60_000;
    expect(await hosts()).toEqual(["egress-proxy"]);
  });
});

describe("createInstallationHosts, whatever order its reads are answered in", () => {
  // Up to three calls at a time. Every read a call makes is answered when
  // the schedule says, one at a time, so the calls interleave as it says;
  // the clock moves only between rounds.
  type Outcome = {
    ok: boolean;
    addrs: readonly string[] | null;
    code: "ENOTFOUND" | "EAI_AGAIN";
    check: boolean;
    heard: readonly string[];
    bulk: number;
  };
  type Step =
    | { kind: "call"; watchThrows: boolean }
    | { kind: "interfaces"; to: readonly string[] | null }
    | { kind: "answer"; who: number; pick: number; outcome: Outcome };
  type Round = { advance: number; steps: readonly Step[] };
  type Config = "whole" | "no components" | "no reporting" | "no direct";
  type Read = {
    call: number;
    at: number;
    clock: number;
    kind: "interfaces" | "lookup" | "report" | "direct" | "asked" | "heard";
    name?: string;
    asked?: number;
    keys: readonly string[];
    live?: boolean;
    failed: boolean;
  };
  type Call = {
    start: number;
    end: number;
    clock: number;
    list?: readonly string[] | null;
    rejected?: unknown;
    told: (readonly string[])[];
    looked: string[];
  };

  // What a read gives when the schedule leaves it to the end of its round.
  const USUAL: Record<string, readonly string[]> = {
    db: ["10.0.0.1"],
    proxy: ["10.0.0.2"],
    cache: ["10.0.0.3"],
  };
  const VALID = [
    "10.0.0.1",
    "10.0.0.2",
    "10.0.0.3",
    "10.0.0.4",
    "fd00::5",
    "FD00::5",
    "FD00:0:0:0:0:0:0:5",
  ];
  // The model reads each spelling by this table, never by the product.
  const SPELLED: Record<string, string> = {
    "FD00::5": "fd00::5",
    "FD00:0:0:0:0:0:0:5": "fd00::5",
    "FD24:2469:0:0:0:0:0:5": "fd24:2469::5",
  };
  const canon = (keys: readonly string[]) =>
    keys.map((key) => SPELLED[key] ?? key);
  const bulk = (count: number) =>
    Array.from({ length: count }, (_, i) => `10.99.${i >> 8}.${i & 255}`);

  async function run(config: Config, rounds: readonly Round[]) {
    let clock = 1_000_000;
    let step = 0;
    let current = -1;
    let mine: readonly string[] | null = ["10.0.0.9"];
    const reads: Read[] = [];
    const calls: Call[] = [];
    const pending: { owner: number; settle: (o: Outcome | null) => void }[] =
      [];
    const read = (r: Omit<Read, "call" | "at" | "clock">) =>
      reads.push({ call: current, at: step, clock, ...r });
    // A read left open until the schedule answers it: null is as usual.
    const later = <T>(answer: (o: Outcome | null) => T) => {
      const owner = current;
      return new Promise<T>((resolve, reject) => {
        pending.push({
          owner,
          settle: (o) => {
            try {
              resolve(answer(o));
            } catch (error) {
              reject(error);
            }
          },
        });
      });
    };
    const hosts = createInstallationHosts({
      names: ["db"],
      components: config === "no components" ? null : ["proxy", "cache"],
      reporting: config === "no reporting" ? null : ["proxy"],
      interfaces: () => {
        const failed = mine === null || mine.includes("junk");
        read({ kind: "interfaces", keys: mine ?? [], failed });
        if (mine === null) throw new Error("no interfaces");
        return mine;
      },
      lookup: (host) => {
        calls[current]?.looked.push(host);
        const asked = step;
        return later((o) => {
          const keys = o?.ok === false ? [] : (o?.addrs ?? USUAL[host] ?? []);
          // A name that answered under five minutes ago and fails now is
          // held at what it answered.
          const held = reads.some(
            (r) =>
              r.kind === "lookup" &&
              r.name === host &&
              !r.failed &&
              r.keys.length > 0 &&
              clock - r.clock < 300_000,
          );
          // The cache may be absent; db and the reporting proxy have to answer.
          const failed =
            o !== null &&
            (o.ok
              ? keys.includes("junk") || (keys.length === 0 && host !== "cache")
              : (host !== "cache" || o.code !== "ENOTFOUND") && !held);
          read({
            kind: "lookup",
            name: host,
            asked,
            keys: canon(keys),
            failed,
          });
          if (o !== null && !o.ok) {
            throw Object.assign(new Error(o.code), { code: o.code });
          }
          return keys.map((address) => ({
            address,
            family: address.includes(":") ? 6 : 4,
          }));
        });
      },
      reported: () =>
        later((o) => {
          const row =
            o === null
              ? { addresses: ["10.0.0.2"], live: true }
              : o.ok
                ? { addresses: o.addrs ?? ["10.0.0.2"], live: o.check }
                : null;
          read({
            kind: "report",
            keys: canon(row?.addresses ?? []),
            ...(row === null ? {} : { live: row.live }),
            failed: row === null || row.addresses.includes("junk"),
          });
          return row === null ? null : [row];
        }),
      direct:
        config === "no direct"
          ? null
          : [
              proxyAddressesDirect({
                host: "proxy",
                ask: (at, heard) => {
                  read({ kind: "asked", keys: at, failed: false });
                  return later((o) => {
                    heard?.(o?.heard ?? []);
                    read({
                      kind: "heard",
                      keys: canon(o?.heard ?? []),
                      failed: false,
                    });
                    const said =
                      o === null ? [] : o.ok ? (o.addrs ?? []) : null;
                    read({
                      kind: "direct",
                      keys: canon(said ?? []),
                      failed: said === null || said.includes("junk"),
                    });
                    return said;
                  });
                },
              }),
              ({ last, known }) => {
                let verdict = true;
                last(() => verdict);
                return later((o) => {
                  known(o?.heard ?? []);
                  read({
                    kind: "heard",
                    keys: canon(o?.heard ?? []),
                    failed: false,
                  });
                  verdict = o?.check ?? true;
                  const said =
                    o === null
                      ? []
                      : o.ok
                        ? [...(o.addrs ?? []), ...bulk(o.bulk)]
                        : o.code === "EAI_AGAIN"
                          ? undefined
                          : null;
                  read({
                    kind: "direct",
                    keys: canon(said ?? []),
                    failed: !verdict || !said || said.includes("junk"),
                  });
                  if (said === undefined) throw new Error("refused");
                  return said;
                });
              },
            ],
      now: () => clock,
    });
    const flush = () => new Promise((resolve) => setImmediate(resolve));
    for (const { advance, steps } of rounds) {
      clock += advance;
      const started: number[] = [];
      for (const s of steps) {
        step += 1;
        if (s.kind === "interfaces") mine = s.to;
        else if (s.kind === "call" && started.length < 3) {
          current = calls.length;
          started.push(current);
          const call: Call = {
            start: step,
            end: -1,
            clock,
            told: [],
            looked: [],
          };
          calls.push(call);
          hosts({
            known: (keys) => {
              call.told.push(keys);
              if (s.watchThrows) throw new Error("watcher");
            },
          }).then(
            (list) => {
              call.list = list;
              call.end = step;
            },
            (error) => {
              call.rejected = error;
              call.end = step;
            },
          );
        } else if (s.kind === "answer" && started.length > 0) {
          // The round's call `who` (-1 the latest), then its oldest open
          // read, its newest or any.
          const owner = started.at(s.who < 0 ? -1 : s.who % started.length);
          const of = pending.filter((p) => p.owner === owner);
          const next = of.at(s.pick < 0 ? -1 : s.pick % Math.max(of.length, 1));
          if (next !== undefined) {
            pending.splice(pending.indexOf(next), 1);
            current = next.owner;
            next.settle(s.outcome);
          }
        }
        await flush();
      }
      while (pending.length > 0) {
        step += 1;
        const [next] = pending.splice(0, 1);
        current = next?.owner ?? -1;
        next?.settle(null);
        await flush();
      }
    }
    return { reads, calls };
  }

  // Without components only the wired name is asked.
  const wired = (config: Config) =>
    config === "no components" ? ["db"] : ["cache", "db", "proxy"];

  /**
   * The model, from what was read alone: a call's list is every wired name,
   * every interface, report and direct answer it read, and every address a
   * name answered any call with before it ended and under five minutes ago.
   * A failed read of its own, a name question asked since it began that
   * failed, a proxy answer since it began that no live report or interface
   * of its own holds or that it did not ask, or more than 256 leave none.
   * A name question that fails while the name answered under five minutes
   * ago is no failed read: the name is held at what it answered.
   */
  function judged(
    config: Config,
    reads: readonly Read[],
    call: Call,
    id: number,
  ) {
    const own = reads.filter((r) => r.call === id);
    const of = (kind: Read["kind"]) =>
      own.filter((r) => r.kind === kind).flatMap((r) => r.keys);
    const remembered = (r: Read) => call.clock - r.clock < 300_000;
    const answered = reads.filter(
      (r) => r.kind === "lookup" && !r.failed && r.at <= call.end,
    );
    const memory = answered.filter(remembered).flatMap((r) => r.keys);
    const since = reads.filter(
      (r) =>
        r.kind === "lookup" && (r.asked ?? 0) >= call.start && r.at <= call.end,
    );
    const proxied = since
      .filter((r) => r.name === "proxy" && !r.failed)
      .flatMap((r) => r.keys);
    const interfaces = of("interfaces");
    const live = own
      .filter((r) => r.kind === "report" && r.live === true)
      .flatMap((r) => r.keys);
    const list = new Set([
      ...wired(config),
      ...interfaces,
      ...of("report"),
      ...of("direct"),
      ...memory,
    ]);
    const failed =
      config !== "whole" ||
      own.some((r) => r.failed) ||
      since.some((r) => r.failed) ||
      proxied.some((k) => !live.includes(k) && !interfaces.includes(k)) ||
      proxied.some((k) => !of("asked").includes(k)) ||
      list.size > 256;
    // No list may also come of what was new to the call when it came: an
    // address a call beside it was answered with, or a proxy answer its
    // first read of the interfaces did not hold.
    const held = new Set([
      ...answered
        .filter((r) => r.at < call.start && remembered(r))
        .flatMap((r) => r.keys),
      ...interfaces,
      ...of("report"),
      ...of("lookup"),
    ]);
    const first = own.find((r) => r.kind === "interfaces")?.keys ?? [];
    const excused =
      failed ||
      answered.some(
        (r) =>
          r.call !== id &&
          r.at > call.start &&
          r.keys.some((k) => !held.has(k)),
      ) ||
      proxied.some((k) => !live.includes(k) && !first.includes(k));
    const known = new Set([
      ...wired(config),
      ...own.flatMap((r) => r.keys).filter((k) => k !== "junk"),
      ...since.filter((r) => !r.failed).flatMap((r) => r.keys),
      ...memory,
    ]);
    return {
      list: failed ? null : [...list].sort(),
      excused,
      known: [...known].sort(),
    };
  }

  const outcome = fc.record({
    ok: fc.oneof(
      { weight: 20, arbitrary: fc.constant(true) },
      { weight: 1, arbitrary: fc.constant(false) },
    ),
    addrs: fc.oneof(
      { weight: 12, arbitrary: fc.constant(null) },
      {
        weight: 6,
        arbitrary: fc.subarray(VALID, { minLength: 1, maxLength: 2 }),
      },
      { weight: 1, arbitrary: fc.subarray([...VALID, "junk"]) },
    ),
    code: fc.constantFrom("ENOTFOUND" as const, "EAI_AGAIN" as const),
    check: fc.oneof(
      { weight: 20, arbitrary: fc.constant(true) },
      { weight: 1, arbitrary: fc.constant(false) },
    ),
    heard: fc.subarray(["10.0.0.7", "junk", "FD24:2469:0:0:0:0:0:5"]),
    bulk: fc.oneof(
      { weight: 3, arbitrary: fc.constant(0) },
      { weight: 1, arbitrary: fc.integer({ min: 246, max: 252 }) },
    ),
  });
  const calling = fc.record({
    kind: fc.constant("call" as const),
    watchThrows: fc.boolean(),
  });
  const step: fc.Arbitrary<Step> = fc.oneof(
    { weight: 1, arbitrary: calling },
    {
      weight: 1,
      arbitrary: fc.record({
        kind: fc.constant("interfaces" as const),
        to: fc.oneof(
          { weight: 16, arbitrary: fc.subarray(["10.0.0.9", "10.0.0.4"]) },
          { weight: 1, arbitrary: fc.constant(["10.0.0.9", "junk"]) },
          { weight: 1, arbitrary: fc.constant(null) },
        ),
      }),
    },
    {
      weight: 10,
      arbitrary: fc.record({
        kind: fc.constant("answer" as const),
        who: fc.oneof(fc.constant(-1), fc.nat(2)),
        pick: fc.oneof(fc.constant(0), fc.constant(-1), fc.nat(5)),
        outcome,
      }),
    },
  );
  const config = fc.oneof(
    { weight: 12, arbitrary: fc.constant<Config>("whole") },
    {
      weight: 1,
      arbitrary: fc.constantFrom<Config>(
        "no components",
        "no reporting",
        "no direct",
      ),
    },
  );
  const rounds = fc.array(
    fc.record({
      advance: fc.constantFrom(0, 1, 239_999, 240_000, 299_999, 300_000),
      steps: fc
        .tuple(calling, fc.array(step, { maxLength: 40, size: "max" }))
        .map(([first, rest]) => [first, ...rest]),
    }),
    { minLength: 1, maxLength: 3 },
  );
  // Written-out scenes first. A call's reads open in this order: the
  // proxy, the cache and db asked, the report, then the proxies' ask and
  // the other direct ask; \`to(who, outcome, pick)\` answers the round's call
  // \`who\` at its open read \`pick\`, the oldest by default.
  type Expected = (string[] | null | number)[] | undefined;
  const usual: Outcome = {
    ok: true,
    addrs: null,
    code: "ENOTFOUND",
    check: true,
    heard: [],
    bulk: 0,
  };
  const says = (...addrs: string[]): Outcome => ({ ...usual, addrs });
  const fails = (code: Outcome["code"]): Outcome => ({
    ...usual,
    ok: false,
    code,
  });
  const CALL: Step = { kind: "call", watchThrows: false };
  const to = (who: number, outcome = usual, pick = 0): Step => ({
    kind: "answer",
    who,
    pick,
    outcome,
  });
  const mine = (addresses: readonly string[] | null): Step => ({
    kind: "interfaces",
    to: addresses,
  });
  const round = (steps: Step[], advance = 0): Round => ({ advance, steps });
  // The round's first call, left waiting on its direct asks.
  const waiting = [CALL, to(0), to(0), to(0), to(0)];
  const AS_USUAL = [
    "10.0.0.1",
    "10.0.0.2",
    "10.0.0.3",
    "10.0.0.9",
    "cache",
    "db",
    "proxy",
  ];
  const WITH_4 = [
    "10.0.0.1",
    "10.0.0.2",
    "10.0.0.3",
    "10.0.0.4",
    "10.0.0.9",
    "cache",
    "db",
    "proxy",
  ];
  const MOVED = [
    "10.0.0.2",
    "10.0.0.3",
    "10.0.0.4",
    "10.0.0.9",
    "cache",
    "db",
    "proxy",
  ];
  const LISTS: [Config, Round[], Expected][] = [
    // The interfaces are read on every call; one taken while the names
    // were asked is in the list.
    [
      "whole",
      [
        round([CALL]),
        round([mine(["10.0.0.4"]), CALL]),
        round([mine(["10.0.0.9"]), CALL, mine(["10.0.0.9", "10.0.0.4"])]),
      ],
      [
        AS_USUAL,
        [
          "10.0.0.1",
          "10.0.0.2",
          "10.0.0.3",
          "10.0.0.4",
          "cache",
          "db",
          "proxy",
        ],
        WITH_4,
      ],
    ],
    // db not found, answering nothing or what is no address; the proxy not
    // found and the cache not answering, five minutes after they last
    // answered. The cache not found is absent.
    [
      "whole",
      [
        round([CALL, to(0, fails("ENOTFOUND"), 2)]),
        round([CALL, to(0, says(), 2)]),
        round([CALL, to(0, says("10.0.0.1", "junk"), 2)]),
        round([CALL, to(0, fails("ENOTFOUND"), 0)], 300_000),
        round([CALL, to(0, fails("EAI_AGAIN"), 1)], 300_000),
        round([CALL, to(0, fails("ENOTFOUND"), 1)]),
      ],
      [
        null,
        null,
        null,
        null,
        null,
        ["10.0.0.1", "10.0.0.2", "10.0.0.9", "cache", "db", "proxy"],
      ],
    ],
    // A name that answered under five minutes ago and now fails as a
    // restarting process's does is held at what it answered: db, then the
    // proxy and the cache together, then db again; at five minutes since
    // db last answered, no list.
    [
      "whole",
      [
        round([CALL, to(0), to(0), to(0, says("10.0.0.4"))]),
        round([CALL, to(0, fails("EAI_AGAIN"), 2)], 299_999),
        round([CALL, to(0, fails("ENOTFOUND")), to(0, fails("EAI_AGAIN"))]),
        round([CALL, to(0, fails("EAI_AGAIN"), 2)], 1),
        round([CALL, to(0, fails("EAI_AGAIN"), 2)], 300_000),
      ],
      [MOVED, MOVED, WITH_4, AS_USUAL, null],
    ],
    // The later call is answered first, with where db moved to; the earlier
    // one, answered late with where it was, holds both.
    [
      "whole",
      [
        round([
          CALL,
          CALL,
          to(1),
          to(1),
          to(1, says("10.0.0.4")),
          to(1),
          to(1),
          to(1),
        ]),
      ],
      [WITH_4, MOVED],
    ],
    // A call waiting on the proxy is closed when a later question of it
    // fails before it ever answered; asked again, all answer.
    [
      "whole",
      [
        round([
          CALL,
          to(0, usual, 1),
          to(0, usual, 1),
          CALL,
          to(1, fails("EAI_AGAIN")),
        ]),
        round([CALL]),
      ],
      [null, null, AS_USUAL],
    ],
    // A call waiting on db is not closed when a later question of the
    // proxy, which has just answered, fails: that failure is held.
    [
      "whole",
      [
        round([CALL, to(0), to(0), CALL, to(1, fails("EAI_AGAIN"))]),
        round([CALL]),
      ],
      [AS_USUAL, AS_USUAL, AS_USUAL],
    ],
    // db answers with no address: no list, whatever it answered. Where it
    // moved off is held until five minutes less a millisecond, and let go
    // at five.
    [
      "whole",
      [
        round([CALL, to(0), to(0), to(0, says("10.0.0.4"))]),
        round([CALL, to(0, says(), 2)], 1),
        round([CALL], 299_998),
        round([CALL], 1),
      ],
      [MOVED, null, WITH_4, AS_USUAL],
    ],
    // While a call waits on its direct asks, db answers the call beside it
    // with an address it had not: the call that waited has no list, the
    // one beside and the next have the address.
    [
      "whole",
      [
        round([
          ...waiting,
          CALL,
          to(1),
          to(1),
          to(1, says("10.0.0.4")),
          to(1),
          to(1),
          to(1),
        ]),
        round([CALL]),
      ],
      [null, WITH_4, WITH_4],
    ],
    // ... db answers the call beside with no address: no list for either.
    // Not answering it at all, db is held at what it answered the first.
    ["whole", [round([...waiting, CALL, to(1, says(), 2)])], [null, null]],
    [
      "whole",
      [round([...waiting, CALL, to(1, fails("EAI_AGAIN"), 2)])],
      [AS_USUAL, AS_USUAL],
    ],
    // ... the proxy answers the call beside with an address no report
    // holds: no list for either.
    [
      "whole",
      [round([...waiting, CALL, to(1, says("10.0.0.4"))])],
      [null, null],
    ],
    // ... with one every report holds, which the waiting call did not ask:
    // no list for it; the call that asked it has its list.
    [
      "whole",
      [
        round([
          CALL,
          to(0),
          to(0),
          to(0),
          to(0, says("10.0.0.2", "10.0.0.4")),
          CALL,
          to(1, says("10.0.0.4")),
          to(1),
          to(1),
          to(1, says("10.0.0.2", "10.0.0.4")),
          to(1),
          to(1),
        ]),
      ],
      [null, WITH_4],
    ],
    // What a direct ask heard is never in the list.
    [
      "whole",
      [round([...waiting, to(0, { ...usual, heard: ["10.0.0.7"] }), to(0)])],
      [AS_USUAL],
    ],
    // ... nothing new: both have the list.
    [
      "whole",
      [round([...waiting, CALL, to(1), to(1), to(1), to(1), to(1), to(1)])],
      [AS_USUAL, AS_USUAL],
    ],
    // ... this process takes an address: it is in the waiting call's list;
    // interfaces that cannot be read, or hold what is no address, at that
    // last read leave none.
    [
      "whole",
      [
        round([...waiting, mine(["10.0.0.9", "10.0.0.4"])]),
        round([mine(["10.0.0.9"]), ...waiting, mine(null)]),
        round([mine(["10.0.0.9"]), ...waiting, mine(["10.0.0.9", "junk"])]),
      ],
      [WITH_4, null, null],
    ],
    // The proxy covered only by a stopped process's report; the proxies
    // not saying; the other direct ask unable to tell, throwing, or failing
    // its check at the end.
    [
      "whole",
      [
        round([
          CALL,
          to(0),
          to(0),
          to(0),
          to(0, { ...says("10.0.0.2"), check: false }),
        ]),
        round([...waiting, to(0, fails("ENOTFOUND"))]),
        round([...waiting, to(0), to(0, fails("ENOTFOUND"))]),
        round([...waiting, to(0), to(0, fails("EAI_AGAIN"))]),
        round([...waiting, to(0), to(0, { ...usual, check: false })]),
      ],
      [null, null, null, null, null],
    ],
    // As many as the proxy reads is a list; one more is none.
    [
      "whole",
      [
        round([...waiting, to(0), to(0, { ...usual, bulk: 249 })]),
        round([...waiting, to(0), to(0, { ...usual, bulk: 250 })]),
      ],
      [256, null],
    ],
    ["no components", [round([CALL])], [null]],
    ["no reporting", [round([CALL])], [null]],
    ["no direct", [round([CALL])], [null]],
  ];
  const EXCUSES = LISTS.map(([config, rounds]): [Config, Round[]] => [
    config,
    rounds,
  ]);
  const KNOWN: [Config, Round[], Expected][] = [
    // Whatever stops the list, every name and all that was read and
    // answered is told: what a direct ask heard beside not telling, a
    // direct ask that throws, reports or interfaces that cannot be read, a
    // component that does not answer, nothing configured.
    [
      "whole",
      [
        round([
          ...waiting,
          to(0),
          to(0, { ...fails("ENOTFOUND"), heard: ["10.0.0.7", "junk"] }),
        ]),
      ],
      [
        [
          "10.0.0.1",
          "10.0.0.2",
          "10.0.0.3",
          "10.0.0.7",
          "10.0.0.9",
          "cache",
          "db",
          "proxy",
        ],
      ],
    ],
    [
      "whole",
      [round([...waiting, to(0), to(0, fails("EAI_AGAIN"))])],
      [AS_USUAL],
    ],
    [
      "whole",
      [round([CALL, to(0), to(0), to(0), to(0, fails("ENOTFOUND"))])],
      [AS_USUAL],
    ],
    [
      "whole",
      [round([mine(null), CALL])],
      [["10.0.0.1", "10.0.0.2", "10.0.0.3", "cache", "db", "proxy"]],
    ],
    [
      "whole",
      [round([CALL, to(0), to(0, fails("EAI_AGAIN"))])],
      [["10.0.0.1", "10.0.0.2", "10.0.0.9", "cache", "db", "proxy"]],
    ],
    ["no components", [round([CALL])], [["10.0.0.1", "10.0.0.9", "db"]]],
    ["no reporting", [round([CALL])], [AS_USUAL]],
    ["no direct", [round([CALL])], [AS_USUAL]],
    // A list tells nothing. db answering no address is known by what it
    // answered within the five minutes, and not after.
    [
      "whole",
      [
        round([CALL, to(0), to(0), to(0, says("10.0.0.4"))]),
        round([CALL, to(0, says(), 2)], 240_000),
        round([CALL, to(0, says(), 2)], 120_000),
      ],
      [
        null,
        MOVED,
        ["10.0.0.2", "10.0.0.3", "10.0.0.9", "cache", "db", "proxy"],
      ],
    ],
    // Past what is no address: a report's, db's answer, a direct answer.
    [
      "whole",
      [
        round([
          CALL,
          to(0),
          to(0),
          to(0),
          to(0, says("10.0.0.4", "junk", "fd00::5")),
        ]),
      ],
      [
        [
          "10.0.0.1",
          "10.0.0.2",
          "10.0.0.3",
          "10.0.0.4",
          "10.0.0.9",
          "cache",
          "db",
          "fd00::5",
          "proxy",
        ],
      ],
    ],
    [
      "whole",
      [round([CALL, to(0), to(0), to(0, says("10.0.0.4", "junk"))])],
      [MOVED],
    ],
    [
      "whole",
      [round([...waiting, to(0), to(0, says("junk", "10.0.0.4"))])],
      [WITH_4],
    ],
    // A stopped process's report; the interfaces' second read alone; the
    // first read when the second cannot be had.
    [
      "whole",
      [
        round([
          CALL,
          to(0),
          to(0),
          to(0),
          to(0, { ...says("10.0.0.4"), check: false }),
        ]),
      ],
      [WITH_4],
    ],
    [
      "whole",
      [
        round([
          CALL,
          to(0),
          to(0),
          to(0),
          mine(["10.0.0.4"]),
          to(0),
          mine(["10.0.0.9"]),
          to(0),
          to(0, fails("ENOTFOUND")),
        ]),
      ],
      [WITH_4],
    ],
    [
      "whole",
      [round([CALL, to(0), to(0), to(0), mine(null), to(0)])],
      [AS_USUAL],
    ],
    // The last read of the interfaces past what is no address.
    ["whole", [round([...waiting, mine(["junk", "10.0.0.4"])])], [WITH_4]],
    // A watcher that throws decides nothing.
    [
      "whole",
      [
        round([
          { kind: "call", watchThrows: true },
          to(0, fails("ENOTFOUND"), 2),
        ]),
        round([CALL]),
      ],
      [["10.0.0.2", "10.0.0.3", "10.0.0.9", "cache", "db", "proxy"], null],
    ],
    // Past what the proxy reads, all of it is known.
    [
      "whole",
      [round([...waiting, to(0), to(0, { ...usual, bulk: 250 })])],
      [257],
    ],
  ];
  const sortedOrNull = (list: readonly string[] | null | undefined) =>
    list === null || list === undefined ? null : [...list].sort();

  test("a list holds every name, what each call read since it began and the names' answers of five minutes, and nothing more; a failed read leaves none", async () => {
    await assertProperty(
      fc.asyncProperty(
        config,
        rounds,
        fc.constant<Expected>(undefined),
        async (config, rounds, expected) => {
          const { reads, calls } = await run(config, rounds);
          if (expected !== undefined) {
            expect(
              calls.map(({ list }, i) =>
                typeof expected[i] === "number"
                  ? (list?.length ?? null)
                  : sortedOrNull(list),
              ),
            ).toEqual(expected);
          }
          for (const [id, call] of calls.entries()) {
            const model = judged(config, reads, call, id);
            expect([id, call.end >= 0, call.rejected]).toEqual([
              id,
              true,
              undefined,
            ]);
            expect([id, [...call.looked].sort()]).toEqual([id, wired(config)]);
            if (call.list !== null) {
              expect([id, sortedOrNull(call.list)]).toEqual([id, model.list]);
            }
          }
        },
      ),
      { runs: 300, examples: LISTS },
    );
  });

  test("no list comes only of a failed read or an answer new to the call", async () => {
    await assertProperty(
      fc.asyncProperty(config, rounds, async (config, rounds) => {
        const { reads, calls } = await run(config, rounds);
        for (const [id, call] of calls.entries()) {
          if (call.list !== null) continue;
          expect([id, judged(config, reads, call, id).excused]).toEqual([
            id,
            true,
          ]);
        }
      }),
      { runs: 300, examples: EXCUSES },
    );
  });

  test("a call that leaves no list tells once what it read, every name and every answer since it began; one with a list tells nothing", async () => {
    await assertProperty(
      fc.asyncProperty(
        config,
        rounds,
        fc.constant<Expected>(undefined),
        async (config, rounds, expected) => {
          const { reads, calls } = await run(config, rounds);
          if (expected !== undefined) {
            expect(
              calls.map(({ told: [keys] }, i) =>
                keys === undefined
                  ? null
                  : typeof expected[i] === "number"
                    ? keys.length
                    : [...keys].sort(),
              ),
            ).toEqual(expected);
          }
          for (const [id, call] of calls.entries()) {
            const told = call.told.map((keys) => [...keys].sort());
            expect([id, told]).toEqual([
              id,
              call.list === null ? [judged(config, reads, call, id).known] : [],
            ]);
          }
        },
      ),
      { runs: 300, examples: KNOWN },
    );
  });
});

describe("what every private grant denies, from the API's own wiring", () => {
  test("the database, the gateway, the object store and the Kubernetes API by name and by address, this process's listeners, and what the operator adds", async () => {
    const names = installationHostNames({
      DATABASE_URL: "postgresql://user:pw@postgres:5432/sessions",
      WORKER_GATEWAY_URL: "http://api:3200",
      AWS_ENDPOINT_URL: "http://seaweedfs:8333",
      EGRESS_AUTHORIZER_HOST: "0.0.0.0",
      KUBERNETES_SERVICE_HOST: "10.96.0.1",
      EGRESS_PRIVATE_DENY_HOSTS: "172.30.64.1,vip.internal",
    });
    const hosts = createInstallationHosts({
      names,
      // Every listener of the API (public, /internal, authorizer, metrics,
      // trace ingest) answers on these, whatever its port.
      interfaces: () => ["127.0.0.1", "172.20.0.3"],
      lookup: async (host) =>
        (
          ({
            postgres: ["172.20.0.2"],
            api: ["172.20.0.3", "172.20.0.4"],
            seaweedfs: ["172.20.0.5"],
            "vip.internal": ["10.9.9.9"],
          }) as Record<string, string[]>
        )[host]?.map((address) => ({ address, family: 4 })) ?? [],
    });
    const denied = new Set(await hosts());
    for (const host of [
      // The database: its name, and the address the name resolves to.
      "postgres",
      "172.20.0.2",
      // The worker gateway and every replica behind its name.
      "api",
      "172.20.0.3",
      "172.20.0.4",
      // The object store.
      "seaweedfs",
      "172.20.0.5",
      // This process, on every port it listens on.
      "127.0.0.1",
      "0.0.0.0",
      "10.96.0.1",
      // The operator's own: a bridge gateway, a front VIP and its address.
      "172.30.64.1",
      "vip.internal",
      "10.9.9.9",
    ]) {
      expect([host, denied.has(host)]).toEqual([host, true]);
    }
  });
});

describe("Werft's own components are never a private upstream", () => {
  const resolver =
    (answers: Record<string, string[]>) => async (host: string) => {
      const answer = answers[host.toLowerCase().replace(/\.$/, "")];
      if (answer === undefined) {
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      }
      return answer.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
      }));
    };
  // An address name answers as itself, as the system resolver does.
  const withAddresses = (answers: Record<string, string[]>) => {
    const all = { ...answers };
    for (const addresses of Object.values(answers)) {
      for (const address of addresses) all[address] = [address];
    }
    return all;
  };

  async function shapes() {
    const { components } = await composeShape();
    const compose = {
      env: {
        DATABASE_URL: "postgresql://user:pw@postgres:5432/sessions",
        WORKER_GATEWAY_URL: "http://api:3200",
        AWS_ENDPOINT_URL: "http://localstack:4566",
        EGRESS_PRIVATE_DENY_HOSTS: "api,",
        INSTALLATION_COMPONENT_HOSTS: components,
      },
      answers: {
        postgres: ["172.20.0.2"],
        api: ["172.20.0.3", "172.20.0.4"],
        localstack: ["172.20.0.5"],
        "egress-proxy": ["172.20.0.6", "172.21.0.6"],
        migrate: ["172.20.0.7"],
        slack: ["172.20.0.8"],
        scheduler: ["172.20.0.9"],
        reconciler: ["172.20.0.10"],
        maintenance: ["172.20.0.11"],
        worker: ["172.20.0.12"],
        // conversation-runtime: its profile is off, the name is unknown.
        // A Docker alias of the proxy container, not on the list itself.
        "verify-egress-proxy-1": ["172.20.0.6"],
      },
      targets: [
        "http://egress-proxy:3128/mcp",
        "http://egress-proxy:3129/mcp",
        "http://EGRESS-PROXY.:3129/mcp",
        "http://egress-proxy:8080/mcp",
        "http://verify-egress-proxy-1:3128/mcp",
        "http://172.20.0.6:3128/mcp",
        "http://172.21.0.6:3129/mcp",
        "http://slack:3000/mcp",
        "http://172.20.0.8:3000/mcp",
        "http://scheduler:3000/mcp",
        "http://reconciler:3000/mcp",
        "http://maintenance:3000/mcp",
        "http://migrate:3000/mcp",
        "http://worker:3000/mcp",
        "http://conversation-runtime:3000/mcp",
        "http://api:3000/mcp",
        "http://postgres:5432/mcp",
      ],
    };
    const helmServices = [
      "ap-werft-api",
      "ap-werft-api-authorizer",
      "ap-werft-api-internal",
      "ap-werft-api-pods",
      "ap-werft-egress-proxy",
      "ap-werft-proxy-pods",
      "ap-werft-metrics",
      "ap-werft-metrics-pods",
    ];
    const helm = {
      env: {
        DATABASE_URL: "postgresql://user:pw@db.corp:5432/sessions",
        WORKER_GATEWAY_URL: "http://ap-werft-api-internal:3200",
        KUBERNETES_SERVICE_HOST: "10.96.0.1",
        EGRESS_PRIVATE_DENY_HOSTS: helmServices.slice(0, 4).join(","),
        INSTALLATION_COMPONENT_HOSTS: helmServices.join(","),
      },
      answers: {
        "db.corp": ["10.20.0.11"],
        "ap-werft-api": ["10.96.0.10"],
        "ap-werft-api-authorizer": ["10.96.0.11"],
        "ap-werft-api-internal": ["10.96.0.12"],
        "ap-werft-api-pods": ["10.244.1.3", "10.244.2.3"],
        "ap-werft-egress-proxy": ["10.96.0.20"],
        "ap-werft-proxy-pods": ["10.244.1.6", "fd00:244::6"],
        "ap-werft-metrics": ["10.96.0.30"],
        "ap-werft-metrics-pods": ["10.244.3.9"],
        // The Service's full name answers with the same ClusterIP.
        "ap-werft-egress-proxy.werft.svc.cluster.local": ["10.96.0.20"],
      },
      targets: [
        "http://ap-werft-egress-proxy:3128/mcp",
        "http://ap-werft-egress-proxy:3129/mcp",
        "http://AP-WERFT-EGRESS-PROXY.:3129/mcp",
        "http://ap-werft-egress-proxy.werft.svc.cluster.local:3129/mcp",
        "http://ap-werft-proxy-pods:3128/mcp",
        "http://10.96.0.20:3129/mcp",
        "http://10.244.1.6:3129/mcp",
        "http://[fd00:244::6]:3128/mcp",
        "http://ap-werft-metrics:9465/mcp",
        "http://10.244.3.9:9464/mcp",
        "http://ap-werft-api-pods:3000/mcp",
      ],
    };
    return { compose, helm };
  }

  const external = {
    "llm.corp": ["10.0.0.5"],
    "mcp.corp": ["192.168.40.10"],
  };

  for (const shape of ["compose", "helm"] as const) {
    test(`${shape}: every component, by name, alias and address, is refused with the acknowledgement; an outside private server is not`, async () => {
      const { env, answers, targets } = (await shapes())[shape];
      const lookup = resolver(withAddresses({ ...answers, ...external }));
      const own = createInstallationHosts({
        names: installationHostNames(env),
        components: componentHostNames(env),
        interfaces: () => [],
        lookup,
      });
      // The judge discovery and registration both ask (serverNetwork).
      const check = connectionNetworkCheck(own, lookup);
      for (const target of targets) {
        expect([target, await check(target)]).toEqual([
          target,
          { problem: "address_not_allowed" },
        ]);
      }
      for (const target of [
        "http://llm.corp:4000/mcp",
        "http://mcp.corp/mcp",
      ]) {
        expect([target, await check(target)]).toEqual([
          target,
          { network: "private" },
        ]);
      }
    });

    test(`${shape}: without the deployment's component list nothing private is opened`, async () => {
      const { env, answers } = (await shapes())[shape];
      const lookup = resolver(withAddresses({ ...answers, ...external }));
      const blind = { ...env, INSTALLATION_COMPONENT_HOSTS: undefined };
      const own = createInstallationHosts({
        names: installationHostNames(blind),
        components: componentHostNames(blind),
        interfaces: () => [],
        lookup,
      });
      const check = connectionNetworkCheck(own, lookup);
      expect(await check("http://llm.corp:4000/mcp")).toEqual({
        problem: "installation_hosts_unavailable",
      });
      expect(await own()).toBeNull();
    });

    test(`${shape}: a name registered outside that now answers with a component's address is not sent to, and the grant denies that address`, async () => {
      const { env, answers } = (await shapes())[shape];
      const named: Record<string, string[]> = answers;
      const proxyAddress = named[
        shape === "compose" ? "egress-proxy" : "ap-werft-proxy-pods"
      ]?.[0] as string;
      let rebound = ["10.0.0.5"];
      const base = resolver(withAddresses({ ...answers, ...external }));
      const lookup = async (host: string) =>
        host === "rebound.corp"
          ? rebound.map((address) => ({ address, family: 4 }))
          : base(host);
      const own = createInstallationHosts({
        names: installationHostNames(env),
        components: componentHostNames(env),
        interfaces: () => [],
        lookup,
      });
      const url = "http://rebound.corp:4000/mcp";
      expect(await connectionNetworkCheck(own, lookup)(url)).toEqual({
        network: "private",
      });
      rebound = [proxyAddress];
      const sent: string[] = [];
      const outbound = privateConnectionOutbound(
        own,
        createProviderRequest({
          lookup,
          fetch: (async (target: URL | string) => {
            sent.push(String(target));
            return new Response("{}", { status: 200 });
          }) as unknown as typeof fetch,
          exchange: recordedExchange(sent),
        }),
      );
      const error = await outbound({ url, method: "GET" }).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(OutboundRefusedError);
      expect((error as OutboundRefusedError).reason).toBe(
        "address_not_allowed",
      );
      expect(sent).toEqual([]);
      // The deny list every private grant carries to the proxy, which
      // refuses an upstream at any of these by name or address.
      expect(await own()).toEqual(expect.arrayContaining([proxyAddress]));
    });
  }
});

/** The reporting list compose.core.yml gives the API. */
async function composeReporting(): Promise<string> {
  const reporting = /^ {6}INSTALLATION_REPORTING_HOSTS: (.*)$/m.exec(
    await Bun.file(COMPOSE).text(),
  )?.[1];
  if (reporting === undefined)
    throw new Error("no INSTALLATION_REPORTING_HOSTS");
  return reporting;
}

describe("reportingHostNames", () => {
  const components = ["api", "egress-proxy", "slack?", "postgres"];

  test("reads the deployment's reporting components, each once, as the components spell them", () => {
    expect(
      reportingHostNames(
        { INSTALLATION_REPORTING_HOSTS: " Egress-Proxy , slack,,api,slack" },
        components,
      ),
    ).toEqual(["egress-proxy", "slack", "api"]);
  });

  test("none named is none known, never an empty list", () => {
    for (const value of [undefined, "", " , "]) {
      expect(
        reportingHostNames({ INSTALLATION_REPORTING_HOSTS: value }, components),
      ).toBeNull();
    }
  });

  test("a name the components do not hold stops the start", () => {
    for (const [value, held] of [
      ["metrics", components],
      ["egress-proxy,scheduler", components],
      ["slack?", components],
      ["api", null],
    ] as const) {
      expect(() =>
        reportingHostNames({ INSTALLATION_REPORTING_HOSTS: value }, held),
      ).toThrow(
        "INSTALLATION_REPORTING_HOSTS names a host INSTALLATION_COMPONENT_HOSTS does not",
      );
    }
  });

  test("compose names the five that report, each a component there and in the dev overlay, which adds no list of its own", async () => {
    const reporting = await composeReporting();
    expect(reporting).toBe("api,egress-proxy,scheduler,reconciler,slack");
    for (const list of [
      (await composeShape()).components,
      (await devShape()).components,
    ]) {
      expect(
        reportingHostNames(
          { INSTALLATION_REPORTING_HOSTS: reporting },
          componentHostNames({ INSTALLATION_COMPONENT_HOSTS: list }),
        ),
      ).toEqual(reporting.split(","));
    }
    expect(
      await Bun.file(
        new URL("../../../../../infra/compose.dev.yml", import.meta.url),
      ).text(),
    ).not.toContain("INSTALLATION_REPORTING_HOSTS");
  });
});

describe("how long an address is remembered, and which failures are absence", () => {
  const MINUTE = 60_000;

  test("an address a name moved off is still denied at 4 minutes 59 seconds, and let go once five have passed", async () => {
    let clock = 7_000_000;
    let answer = ["172.20.0.3"];
    const hosts = createInstallationHosts({
      names: ["api"],
      interfaces: () => [],
      lookup: async () => answer.map((address) => ({ address, family: 4 })),
      now: () => clock,
    });
    expect(await hosts()).toEqual(["api", "172.20.0.3"]);
    answer = ["172.20.0.8"];
    for (const after of [1, MINUTE, 2 * MINUTE, 4 * MINUTE + 59_000]) {
      clock = 7_000_000 + after;
      expect([after, await hosts()]).toEqual([
        after,
        ["api", "172.20.0.3", "172.20.0.8"],
      ]);
    }
    clock = 7_000_000 + 5 * MINUTE + 1;
    expect(await hosts()).toEqual(["api", "172.20.0.8"]);
  });

  test("a component that left its name is still denied at its last address at 4 minutes 59 seconds, and let go once five have passed", async () => {
    let clock = 0;
    let answer: string[] | Error = ["172.20.0.6"];
    const hosts = createInstallationHosts({
      names: [],
      components: ["conversation-runtime?"],
      interfaces: () => [],
      lookup: async () => {
        if (answer instanceof Error) throw answer;
        return answer.map((address) => ({ address, family: 4 }));
      },
      now: () => clock,
    });
    expect(await hosts()).toEqual(["conversation-runtime", "172.20.0.6"]);
    answer = Object.assign(new Error("gone"), { code: "ENOTIMP" });
    for (const after of [1, MINUTE, 4 * MINUTE + 59_000]) {
      clock = after;
      expect([after, await hosts()]).toEqual([
        after,
        ["conversation-runtime", "172.20.0.6"],
      ]);
    }
    clock = 5 * MINUTE + 1;
    expect(await hosts()).toEqual(["conversation-runtime"]);
  });

  test("a component that may be left out is absent on the answers that say so; any other failure leaves no list", async () => {
    const failing = (code: string | undefined) =>
      createInstallationHosts({
        names: [],
        components: ["worker?"],
        interfaces: () => ["172.20.0.3"],
        lookup: async () => {
          throw Object.assign(new Error("lookup failed"), { code });
        },
      })();
    for (const code of ["ENOTFOUND", "ENODATA", "ENOTIMP", "EAI_AGAIN"]) {
      expect([code, await failing(code)]).toEqual([
        code,
        ["worker", "172.20.0.3"],
      ]);
    }
    // The resolver did not say the name is gone: the component may be
    // running at an address nothing knows.
    for (const code of [
      "ESERVFAIL",
      "ETIMEOUT",
      "ECONNREFUSED",
      "EREFUSED",
      "ENOTIMP_X",
      "enotimp",
      undefined,
    ]) {
      expect([code, await failing(code)]).toEqual([code, null]);
    }
  });
});

describe("a name that fails while its process restarts", () => {
  const MINUTE = 60_000;
  const failure = (code: string) => Object.assign(new Error(code), { code });
  type Answer = string[] | Error | "hang";
  const answering = (answer: () => Answer) => async (host: string) => {
    const now = answer();
    if (now === "hang") return new Promise<never>(() => {});
    if (now instanceof Error) throw now;
    expect(host).toBe("slack");
    return now.map((address) => ({ address, family: 4 }));
  };
  // Slack as compose has it: a component that reports, whose name has to
  // answer.
  const slack = (deps: {
    answer: () => Answer;
    now: () => number;
    reported?: () => string[];
    told?: string[];
  }) =>
    createInstallationHosts({
      names: [],
      components: ["slack"],
      reporting: ["slack"],
      reported: async () => [
        { addresses: deps.reported?.() ?? ["172.20.0.8"], live: true },
      ],
      interfaces: () => [],
      lookup: answering(deps.answer),
      now: deps.now,
      unanswered: (host, reason, held) =>
        deps.told?.push(`${host} | ${reason} | ${held}`),
    });

  test("a name that answered and fails on EAI_AGAIN, ENOTFOUND or a lookup past its time is held at its last address, told once", async () => {
    let clock = 0;
    let answer: Answer = ["172.20.0.8"];
    const told: string[] = [];
    const hosts = slack({ answer: () => answer, now: () => clock, told });
    expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
    for (const code of ["EAI_AGAIN", "ENOTFOUND"]) {
      answer = failure(code);
      clock += 1_000;
      expect([code, await hosts()]).toEqual([code, ["slack", "172.20.0.8"]]);
    }
    answer = "hang";
    clock += 1_000;
    jest.useFakeTimers();
    try {
      const late = hosts();
      jest.advanceTimersByTime(5_000);
      expect(await late).toEqual(["slack", "172.20.0.8"]);
    } finally {
      jest.useRealTimers();
    }
    expect(told).toEqual([
      "slack | EAI_AGAIN, held off at its last addresses | true",
    ]);
  });

  test("a name that never answered, or not since the API started, leaves no list", async () => {
    for (const code of ["EAI_AGAIN", "ENOTFOUND", "ETIMEOUT"]) {
      const hosts = slack({ answer: () => failure(code), now: () => 0 });
      expect([code, await hosts()]).toEqual([code, null]);
    }
    let answer: Answer = ["172.20.0.8"];
    const before = slack({ answer: () => answer, now: () => 0 });
    expect(await before()).toEqual(["slack", "172.20.0.8"]);
    answer = failure("EAI_AGAIN");
    // What the API before the restart was answered stays with it.
    const after = slack({ answer: () => answer, now: () => 1 });
    expect(await after()).toBeNull();
  });

  test("failing on past five minutes since the name last answered leaves no list, told again", async () => {
    let clock = 0;
    let answer: Answer = ["172.20.0.8"];
    const told: string[] = [];
    const hosts = slack({ answer: () => answer, now: () => clock, told });
    expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
    answer = failure("EAI_AGAIN");
    clock = 5 * MINUTE - 1;
    expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
    clock = 5 * MINUTE;
    expect(await hosts()).toBeNull();
    expect(told).toEqual([
      "slack | EAI_AGAIN, held off at its last addresses | true",
      "slack | EAI_AGAIN | false",
    ]);
  });

  test("a memory that lapses between the question and the list leaves no list", async () => {
    let clock = 0;
    let answer: Answer = ["172.20.0.8"];
    // The reports are read after the names were asked: the clock passes
    // five minutes in between.
    const hosts = slack({
      answer: () => answer,
      now: () => clock,
      reported: () => {
        if (answer instanceof Error) clock = 5 * MINUTE;
        return ["172.20.0.8"];
      },
    });
    expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
    answer = failure("EAI_AGAIN");
    clock = 5 * MINUTE - 1;
    expect(await hosts()).toBeNull();
  });

  test("a memory that lapses while what is asked directly is awaited leaves no list", async () => {
    let clock = 0;
    let answer: Answer = ["10.0.0.8"];
    let slow = false;
    const hosts = createInstallationHosts({
      names: ["slack"],
      components: [],
      reporting: [],
      interfaces: () => [],
      lookup: answering(() => answer),
      direct: [
        async () => {
          if (slow) clock = 5 * MINUTE;
          return ["10.9.9.9"];
        },
      ],
      now: () => clock,
    });
    expect([...((await hosts()) ?? [])].sort()).toEqual([
      "10.0.0.8",
      "10.9.9.9",
      "slack",
    ]);
    answer = failure("EAI_AGAIN");
    clock = 5 * MINUTE - 1;
    slow = true;
    expect(await hosts()).toBeNull();
  });

  test("a failure with a code beyond the three leaves no list, whatever the name answered a moment ago", async () => {
    for (const code of ["ESERVFAIL", "ECONNREFUSED", "EREFUSED"]) {
      let answer: Answer = ["172.20.0.8"];
      const hosts = slack({ answer: () => answer, now: () => 0 });
      expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
      answer = failure(code);
      expect([code, await hosts()]).toEqual([code, null]);
    }
  });

  test("a new address while held, with no report of it, leaves no list; once reported, the old address and the new are both in it", async () => {
    let answer: Answer = ["172.20.0.8"];
    let reported = ["172.20.0.8"];
    const hosts = slack({
      answer: () => answer,
      now: () => 0,
      reported: () => reported,
    });
    expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
    answer = failure("EAI_AGAIN");
    expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
    answer = ["172.20.0.9"];
    expect(await hosts()).toBeNull();
    reported = ["172.20.0.9"];
    expect(await hosts()).toEqual(["slack", "172.20.0.9", "172.20.0.8"]);
  });

  test("a held failure beside a call that is answered closes no call; one with nothing to hold closes both", async () => {
    for (const [remembered, expected] of [
      [
        true,
        [
          ["slack", "172.20.0.8"],
          ["slack", "172.20.0.8"],
        ],
      ],
      [false, [null, null]],
    ] satisfies [boolean, (string[] | null)[]][]) {
      let release: (address: string) => void = () => {};
      let held: "first" | "slow" | "fail" = remembered ? "first" : "slow";
      const hosts = createInstallationHosts({
        names: ["slack"],
        interfaces: () => [],
        lookup: async () => {
          if (held === "first") {
            held = "slow";
            return [{ address: "172.20.0.8", family: 4 }];
          }
          if (held === "fail") throw failure("EAI_AGAIN");
          held = "fail";
          const address = await new Promise<string>((resolve) => {
            release = resolve;
          });
          return [{ address, family: 4 }];
        },
        now: () => 0,
      });
      if (remembered) expect(await hosts()).toEqual(["slack", "172.20.0.8"]);
      // The first is asked first and answered last.
      const answered = hosts();
      const failed = hosts();
      const second = await failed;
      release("172.20.0.8");
      expect([remembered, [await answered, second]]).toEqual([
        remembered,
        expected,
      ]);
    }
  });

  test("whatever order a name answers and fails in, a list holds every address it answered within five minutes, and there is none only when nothing that recent stands for it", async () => {
    const outcome = fc.oneof(
      fc.subarray(["172.20.0.8", "172.20.0.9", "172.20.0.10"], {
        minLength: 1,
      }),
      fc.constantFrom("EAI_AGAIN", "ENOTFOUND", "ETIMEOUT"),
    );
    const steps = fc.array(
      fc.record({
        advance: fc.constantFrom(0, 1, MINUTE, 5 * MINUTE - 1, 5 * MINUTE),
        outcome,
      }),
      { minLength: 1, maxLength: 12 },
    );
    await assertProperty(
      fc.asyncProperty(steps, async (steps) => {
        let clock = 0;
        let now: string[] | string = [];
        const hosts = createInstallationHosts({
          names: ["slack"],
          interfaces: () => [],
          lookup: answering(() =>
            typeof now === "string" ? failure(now) : now,
          ),
          now: () => clock,
        });
        const answered: { at: number; addresses: string[] }[] = [];
        for (const [index, step] of steps.entries()) {
          clock += step.advance;
          now = step.outcome;
          if (typeof now !== "string") {
            answered.push({ at: clock, addresses: now });
          }
          const recent = answered
            .filter(({ at }) => clock - at < 5 * MINUTE)
            .flatMap(({ addresses }) => addresses);
          const list = await hosts();
          const failed = typeof now === "string";
          expect([index, list === null]).toEqual([
            index,
            failed && recent.length === 0,
          ]);
          if (list !== null) {
            expect([index, [...list].sort()]).toEqual([
              index,
              [...new Set(["slack", ...recent])].sort(),
            ]);
          }
        }
      }),
      { runs: 300 },
    );
  });
});

describe("a component on a network its name does not answer for", () => {
  const notFound = () =>
    Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  // A name answers as given, an address literal as itself, as the system
  // resolver does.
  const resolver =
    (answers: Record<string, string[] | Error>) => async (host: string) => {
      const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
      const answer =
        answers[bare] ?? (/^[0-9a-f:.]+$/.test(bare) ? [bare] : notFound());
      if (answer instanceof Error) throw answer;
      return answer.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
      }));
    };
  const sorted = (hosts: readonly string[] | null) =>
    hosts === null ? null : [...hosts].sort();
  /** One row, of a process still reporting. */
  const live = (addresses: readonly string[]) => [{ addresses, live: true }];

  test("every address a component's process reported is in the list, beside the one its name answers with", async () => {
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy", "scheduler", "postgres"],
      reporting: ["egress-proxy", "scheduler"],
      reported: async () => [
        // The proxy: the default network, one added beside the API in
        // both families, a worker's network, and loopback.
        ...live([
          "172.30.0.6",
          "10.244.46.3",
          "FD24:2469:0:0:0:0:0:3",
          "172.31.7.2",
          "127.0.0.1",
        ]),
        ...live(["172.30.0.12"]),
      ],
      interfaces: () => ["172.30.0.10", "10.244.46.2"],
      // Docker's DNS: one address a name, the default network's.
      lookup: resolver({
        "egress-proxy": ["172.30.0.6"],
        scheduler: ["172.30.0.12"],
        postgres: ["172.30.0.5"],
      }),
    });
    expect(sorted(await hosts())).toEqual(
      [
        "egress-proxy",
        "scheduler",
        "postgres",
        "172.30.0.10",
        "10.244.46.2",
        "172.30.0.6",
        "10.244.46.3",
        "fd24:2469::3",
        "172.31.7.2",
        "127.0.0.1",
        "172.30.0.12",
        "172.30.0.5",
      ].sort(),
    );
  });

  test("a reporting component that answers with an address no process reported leaves no list, told once each time", async () => {
    let reported: string[] = [];
    let proxy = ["172.30.0.6"];
    const told: string[] = [];
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => live(reported),
      unreported: (host) => told.push(host),
      interfaces: () => ["172.30.0.10"],
      lookup: async () => proxy.map((address) => ({ address, family: 4 })),
    });
    // An image from before reports, or a proxy that has not reported yet.
    expect(await hosts()).toBeNull();
    expect(await hosts()).toBeNull();
    expect(told).toEqual(["egress-proxy"]);
    // Another process's report does not stand in for it.
    reported = ["172.30.0.12", "10.244.46.3"];
    expect(await hosts()).toBeNull();
    reported = ["172.30.0.6", "10.244.46.3"];
    expect(sorted(await hosts())).toEqual(
      ["egress-proxy", "172.30.0.10", "172.30.0.6", "10.244.46.3"].sort(),
    );
    // Recreated at another address: unknown again until it reports.
    proxy = ["172.30.0.7"];
    expect(await hosts()).toBeNull();
    expect(told).toEqual(["egress-proxy", "egress-proxy"]);
    reported = ["172.30.0.7", "10.244.46.4"];
    expect(await hosts()).toEqual(
      expect.arrayContaining(["172.30.0.7", "10.244.46.4", "172.30.0.6"]),
    );
  });

  test("each replica a name answers with has to have reported, not one of them", async () => {
    let reported = ["10.244.1.6", "10.99.0.6"];
    const hosts = createInstallationHosts({
      names: [],
      components: ["ap-werft-proxy-pods", "ap-werft-egress-proxy"],
      reporting: ["ap-werft-proxy-pods"],
      reported: async () => live(reported),
      interfaces: () => [],
      lookup: resolver({
        "ap-werft-proxy-pods": ["10.244.1.6", "10.244.2.6"],
        // A ClusterIP no Pod holds: its name is not a reporting one.
        "ap-werft-egress-proxy": ["10.96.0.20"],
      }),
    });
    expect(await hosts()).toBeNull();
    reported = ["10.244.1.6", "10.99.0.6", "10.244.2.6", "10.99.0.7"];
    expect(sorted(await hosts())).toEqual(
      [
        "ap-werft-proxy-pods",
        "ap-werft-egress-proxy",
        "10.96.0.20",
        "10.244.1.6",
        "10.244.2.6",
        "10.99.0.6",
        "10.99.0.7",
      ].sort(),
    );
  });

  test("this process's own addresses need no report; another replica's do", async () => {
    let reported: string[] = [];
    let api = ["172.30.0.10"];
    const hosts = createInstallationHosts({
      names: ["api"],
      components: ["api"],
      reporting: ["api"],
      reported: async () => live(reported),
      interfaces: () => ["172.30.0.10", "10.244.46.2"],
      lookup: async () => api.map((address) => ({ address, family: 4 })),
    });
    expect(sorted(await hosts())).toEqual(
      ["api", "172.30.0.10", "10.244.46.2"].sort(),
    );
    api = ["172.30.0.10", "172.30.0.11"];
    expect(await hosts()).toBeNull();
    reported = ["172.30.0.11", "10.244.46.9"];
    expect(await hosts()).toEqual(expect.arrayContaining(["10.244.46.9"]));
  });

  test("a process that stopped reporting still has its addresses held off, and does not stand for the one now at its address", async () => {
    let rows = [{ addresses: ["172.30.0.6", "10.244.46.3"], live: false }];
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => rows,
      interfaces: () => ["172.30.0.10"],
      lookup: resolver({ "egress-proxy": ["172.30.0.6"] }),
    });
    // The proxy was recreated at the address it had, from an image that
    // reports nothing: the row the old process left is not its report.
    expect(await hosts()).toBeNull();
    rows = [...rows, { addresses: ["172.30.0.6", "10.244.47.3"], live: true }];
    expect(sorted(await hosts())).toEqual(
      [
        "egress-proxy",
        "172.30.0.10",
        "172.30.0.6",
        "10.244.46.3",
        "10.244.47.3",
      ].sort(),
    );
  });

  test("a reporting component that is gone from its name leaves no list, unless the deployment marks it as one it may leave out", async () => {
    for (const code of ["ENOTFOUND", "ENODATA"]) {
      const gone = resolver({
        "egress-proxy": Object.assign(new Error("no"), { code }),
      });
      const base = {
        names: [],
        // Still reporting, from wherever its name does not show.
        reported: async () => live(["10.244.46.3"]),
        interfaces: () => ["172.30.0.10"],
        lookup: gone,
      };
      expect([
        code,
        await createInstallationHosts({
          ...base,
          components: ["egress-proxy"],
          reporting: ["egress-proxy"],
        })(),
      ]).toEqual([code, null]);
      // Not a reporting one: held off by name, as before.
      expect(
        sorted(
          await createInstallationHosts({
            ...base,
            components: ["egress-proxy"],
            reporting: [],
          })(),
        ),
      ).toEqual(["10.244.46.3", "172.30.0.10", "egress-proxy"]);
      expect(
        sorted(
          await createInstallationHosts({
            ...base,
            components: ["egress-proxy?"],
            reporting: ["egress-proxy"],
          })(),
        ),
      ).toEqual(["10.244.46.3", "172.30.0.10", "egress-proxy"]);
    }
  });

  test("a reporting name that answers with no address leaves no list, whatever was reported", async () => {
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => live(["10.244.46.3"]),
      interfaces: () => ["172.30.0.10"],
      lookup: resolver({ "egress-proxy": [] }),
    });
    expect(await hosts()).toBeNull();
  });

  test("a call is held to the answer it was given itself, not only to the newest: a replica it saw that no process reported leaves it no list", async () => {
    // The first call is answered with a replica that has not reported and
    // waits on the reports; a call asked meanwhile is answered with the
    // one that has.
    const answers = [["172.30.0.7"], ["172.30.0.6"]];
    let reads = 0;
    let release: () => void = () => undefined;
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => {
        reads += 1;
        if (reads === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return live(["172.30.0.6"]);
      },
      interfaces: () => [],
      lookup: async () =>
        (answers.shift() ?? ["172.30.0.6"]).map((address) => ({
          address,
          family: 4,
        })),
    });
    const first = hosts();
    while (reads === 0) await Bun.sleep(1);
    expect(sorted(await hosts())).toEqual([
      "172.30.0.6",
      "172.30.0.7",
      "egress-proxy",
    ]);
    release();
    expect(await first).toBeNull();
  });

  test("a call is held to every answer given since it began: a replica another call saw that no process reported leaves it no list, whatever a third was answered", async () => {
    // A is answered with the replica that reported and waits on the
    // reports; B is answered with one that has not; C with the first again.
    const answers = [["172.30.0.6"], ["172.30.0.7"], ["172.30.0.6"]];
    let reads = 0;
    let release: () => void = () => undefined;
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => {
        reads += 1;
        if (reads === 1) {
          await new Promise<void>((resolve) => {
            release = resolve;
          });
        }
        return live(["172.30.0.6"]);
      },
      interfaces: () => [],
      lookup: async () =>
        (answers.shift() ?? ["172.30.0.6"]).map((address) => ({
          address,
          family: 4,
        })),
    });
    const a = hosts();
    while (reads === 0) await Bun.sleep(1);
    expect(await hosts()).toBeNull();
    expect(sorted(await hosts())).toEqual([
      "172.30.0.6",
      "172.30.0.7",
      "egress-proxy",
    ]);
    release();
    expect(await a).toBeNull();
    // Nothing of it is kept once no call that began before it is running.
    expect(sorted(await hosts())).toEqual([
      "172.30.0.6",
      "172.30.0.7",
      "egress-proxy",
    ]);
  });

  test("interfaces that cannot be read after the reports were leave no list either", async () => {
    let reads = 0;
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => live(["172.30.0.6"]),
      interfaces: () => {
        reads += 1;
        if (reads === 2) throw new Error("uv_interface_addresses");
        return ["172.30.0.10"];
      },
      lookup: resolver({ "egress-proxy": ["172.30.0.6"] }),
    });
    expect(await hosts()).toBeNull();
    expect(reads).toBe(2);
    expect(await hosts()).not.toBeNull();
  });

  test("interfaces that cannot be read leave no list", async () => {
    let broken = false;
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => live(["172.30.0.6"]),
      interfaces: () => {
        if (broken) throw new Error("uv_interface_addresses");
        return ["172.30.0.10"];
      },
      lookup: resolver({ "egress-proxy": ["172.30.0.6"] }),
    });
    expect(await hosts()).not.toBeNull();
    broken = true;
    expect(await hosts()).toBeNull();
  });

  test("the reports are read after the names answered", async () => {
    const order: string[] = [];
    const hosts = createInstallationHosts({
      names: [],
      components: ["egress-proxy"],
      reporting: ["egress-proxy"],
      reported: async () => {
        order.push("reports");
        return live(["172.30.0.6"]);
      },
      interfaces: () => [],
      lookup: async () => {
        await Bun.sleep(5);
        order.push("name");
        return [{ address: "172.30.0.6", family: 4 }];
      },
    });
    expect(await hosts()).toEqual(["egress-proxy", "172.30.0.6"]);
    expect(order).toEqual(["name", "reports"]);
  });

  test("reports that cannot be read, or a deployment that names no reporting component, leave no list", async () => {
    const base = {
      names: [],
      components: ["egress-proxy"],
      interfaces: () => ["172.30.0.10"],
      lookup: resolver({ "egress-proxy": ["172.30.0.6"] }),
    };
    for (const reported of [
      async () => null,
      async () => {
        throw new Error("database away");
      },
      // What is no address is no report.
      async () => live(["172.30.0.6", "egress-proxy"]),
    ]) {
      expect(
        await createInstallationHosts({
          ...base,
          reporting: ["egress-proxy"],
          reported,
        })(),
      ).toBeNull();
    }
    expect(
      await createInstallationHosts({
        ...base,
        reporting: reportingHostNames({}, base.components),
        reported: async () => live(["172.30.0.6"]),
      })(),
    ).toBeNull();
    // Unread is not none: with every answer this process's own, what other
    // processes hold elsewhere is still unknown.
    const own = {
      names: [],
      components: ["api"],
      reporting: ["api"],
      interfaces: () => ["172.30.0.10"],
      lookup: resolver({ api: ["172.30.0.10"] }),
    };
    expect(
      sorted(
        await createInstallationHosts({ ...own, reported: async () => [] })(),
      ),
    ).toEqual(["172.30.0.10", "api"]);
    for (const reported of [
      async () => null,
      async () => {
        throw new Error("database away");
      },
    ]) {
      expect(await createInstallationHosts({ ...own, reported })()).toBeNull();
    }
  });

  test("a reporting component that is not running needs no report, and one that does not report is held off by its name's answer", async () => {
    const hosts = createInstallationHosts({
      names: [],
      components: ["slack?", "postgres", "egress-proxy"],
      reporting: ["slack", "egress-proxy"],
      reported: async () => live(["172.30.0.6"]),
      interfaces: () => [],
      lookup: resolver({
        slack: Object.assign(new Error("no"), { code: "ENOTIMP" }),
        postgres: ["172.30.0.5"],
        "egress-proxy": ["172.30.0.6"],
      }),
    });
    expect(sorted(await hosts())).toEqual(
      ["slack", "postgres", "172.30.0.5", "egress-proxy", "172.30.0.6"].sort(),
    );
  });

  test("a report only adds to the list, and what it adds counts against what the proxy reads", async () => {
    const listWith = (reported: string[]) =>
      createInstallationHosts({
        names: ["postgres"],
        components: ["egress-proxy", "scheduler?"],
        reporting: ["egress-proxy"],
        reported: async () => live(reported),
        interfaces: () => ["172.30.0.10"],
        lookup: resolver({
          postgres: ["172.30.0.5"],
          "egress-proxy": ["172.30.0.6"],
        }),
      })();
    const bare = (await listWith(["172.30.0.6"])) ?? [];
    expect(bare.length).toBeGreaterThan(0);
    const more =
      (await listWith(["172.30.0.6", "10.244.46.3", "192.168.246.3"])) ?? [];
    for (const host of bare) expect(more).toContain(host);
    expect(more).toHaveLength(bare.length + 2);
    const many = Array.from(
      { length: MAX_DENIED_HOSTS },
      (_, index) => `10.7.${index >> 8}.${index & 255}`,
    );
    expect(await listWith(["172.30.0.6", ...many])).toBeNull();
  });

  // The layout of the recheck: the API and the proxy both attached to a
  // network of the operator's, 10.244.46.0/24, beside compose's default.
  // `database` is what the database server is asked for its own addresses
  // (createDatabaseAddresses over the server's files), as the API wires it.
  async function extraNetwork(
    proxyReports: boolean,
    database?: () => Promise<readonly string[] | null>,
  ) {
    const { components } = await composeShape();
    const env = {
      DATABASE_URL: "postgresql://user:pw@postgres:5432/sessions",
      WORKER_GATEWAY_URL: "http://api:3200",
      AWS_ENDPOINT_URL: "http://localstack:4566",
      EGRESS_PRIVATE_DENY_HOSTS: "api,",
      INSTALLATION_COMPONENT_HOSTS: components,
      INSTALLATION_REPORTING_HOSTS: await composeReporting(),
    };
    let rebound = ["10.0.0.5"];
    const base = resolver({
      // One address a name, the default network's: Docker's DNS gives no
      // other, with an alias on the added network or without.
      postgres: ["172.30.0.5"],
      api: ["172.30.0.10"],
      localstack: ["172.30.0.7"],
      "egress-proxy": ["172.30.0.6"],
      slack: ["172.30.0.9"],
      scheduler: ["172.30.0.12"],
      reconciler: ["172.30.0.8"],
      maintenance: ["172.30.0.11"],
      "mcp.corp": ["10.244.46.10"],
      "api.example.com": ["93.184.216.34"],
    });
    const lookup = async (host: string) =>
      host === "rebound.corp"
        ? rebound.map((address) => ({ address, family: 4 }))
        : base(host);
    const componentHosts = componentHostNames(env);
    const own = createInstallationHosts({
      names: installationHostNames(env),
      components: componentHosts,
      reporting: reportingHostNames(env, componentHosts),
      reported: async () => [
        ...(proxyReports
          ? live([
              "127.0.0.1",
              "::1",
              "172.30.0.6",
              "10.244.46.3",
              "192.168.246.3",
              "fd24:2469::3",
              // A worker's network, which the API is not on.
              "172.31.7.2",
            ])
          : []),
        ...live(["172.30.0.9"]),
        ...live(["172.30.0.12"]),
        ...live(["172.30.0.8"]),
      ],
      interfaces: () => ["127.0.0.1", "172.30.0.10", "10.244.46.2"],
      lookup,
      ...(database === undefined ? {} : { direct: [database] }),
    });
    return {
      own,
      lookup,
      rebind: (addresses: string[]) => {
        rebound = addresses;
      },
    };
  }

  const PROXY_THERE = [
    "http://10.244.46.3:3129/mcp",
    "http://10.244.46.3:3128/mcp",
    "http://10.244.46.3:8080/mcp",
    "http://192.168.246.3:3129/mcp",
    "http://[fd24:2469::3]:3129/mcp",
    "http://[FD24:2469:0:0:0:0:0:3]:3128/mcp",
    // 10.244.46.3 as one number, in hex and in octal parts.
    "http://183774723:3129/mcp",
    "http://0x0af42e03:3128/mcp",
    "http://012.0364.056.03:3129/mcp",
    "http://[::ffff:10.244.46.3]:3129/mcp",
    "http://172.31.7.2:3129/mcp",
  ];

  test("compose, the proxy and the API on an added network: the proxy's address there is refused at discovery and registration with the acknowledgement; a server of the operator's on that network is not", async () => {
    const { own, lookup } = await extraNetwork(true);
    // The judge discovery and registration both ask (serverNetwork).
    const check = connectionNetworkCheck(own, lookup);
    for (const target of [
      ...PROXY_THERE,
      "http://egress-proxy:3129/mcp",
      "http://172.30.0.6:3129/mcp",
      // The API's own address on the added network.
      "http://10.244.46.2:3000/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { problem: "address_not_allowed" },
      ]);
    }
    for (const target of [
      "http://10.244.46.10:8080/mcp",
      "http://mcp.corp:8080/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { network: "private" },
      ]);
    }
  });

  test("compose, the same layout: the control host sends nothing to the proxy's address there, written or rebound to", async () => {
    const { own, lookup, rebind } = await extraNetwork(true);
    const sent: string[] = [];
    const outbound = privateConnectionOutbound(
      own,
      createProviderRequest({
        lookup,
        fetch: (async (target: URL | string) => {
          sent.push(String(target));
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch,
        exchange: recordedExchange(sent),
      }),
    );
    const refused = async (url: string) => {
      const error = await outbound({ url, method: "POST" }).catch(
        (thrown: unknown) => thrown,
      );
      expect([url, error instanceof OutboundRefusedError]).toEqual([url, true]);
      expect((error as OutboundRefusedError).reason).toBe(
        "address_not_allowed",
      );
    };
    // What a tools refresh or a stored bearer would ride on.
    await refused("http://10.244.46.3:3129/mcp");
    await refused("http://10.244.46.3:3128/mcp");
    // Registered while it answered outside, then answering with the proxy.
    const url = "http://rebound.corp:4000/mcp";
    expect(await connectionNetworkCheck(own, lookup)(url)).toEqual({
      network: "private",
    });
    rebind(["10.244.46.3"]);
    await refused(url);
    expect(sent).toEqual([]);
    // The grant's deny list carries it to the proxy too.
    expect(await own()).toEqual(
      expect.arrayContaining(["10.244.46.3", "192.168.246.3", "fd24:2469::3"]),
    );
  });

  test("compose, the same layout with a proxy that reports nothing: nothing private is opened, a server of the operator's included", async () => {
    const { own, lookup } = await extraNetwork(false);
    const check = connectionNetworkCheck(own, lookup);
    expect(await own()).toBeNull();
    for (const target of [
      "http://10.244.46.10:8080/mcp",
      "http://mcp.corp:8080/mcp",
      ...PROXY_THERE,
    ]) {
      const judged = await check(target);
      expect([target, "network" in judged]).toEqual([target, false]);
    }
    expect(await check("http://mcp.corp:8080/mcp")).toEqual({
      problem: "installation_hosts_unavailable",
    });
  });

  // postgres attached to the operator's network too, at 10.244.46.5: what
  // its own kernel lists, as the database function returns it.
  const POSTGRES_ON_BOTH = [
    "127.0.0.1",
    "172.30.0.5",
    "10.244.46.5",
    "192.168.246.5",
    "0000:0000:0000:0000:0000:0000:0000:0001",
    "fd24:2469:0000:0000:0000:0000:0000:0005",
    "fe80:0000:0000:0000:dcf6:cfff:fecb:c301",
  ];
  const POSTGRES_THERE = [
    "http://10.244.46.5:5432/mcp",
    "http://10.244.46.5:8080/mcp",
    "http://192.168.246.5:5432/mcp",
    "http://[fd24:2469::5]:5432/mcp",
    "http://[FD24:2469:0:0:0:0:0:5]:5432/mcp",
    // 10.244.46.5 as one number, in hex and in octal parts.
    "http://183774725:5432/mcp",
    "http://0x0af42e05:5432/mcp",
    "http://012.0364.056.05:5432/mcp",
    "http://[::ffff:10.244.46.5]:5432/mcp",
  ];

  test("compose, postgres on an added network beside the API: its address there, read from the server itself, is refused at discovery and registration however it is written; a server of the operator's on that network is not", async () => {
    const { own, lookup } = await extraNetwork(
      true,
      async () => POSTGRES_ON_BOTH,
    );
    const check = connectionNetworkCheck(own, lookup);
    for (const target of [
      ...POSTGRES_THERE,
      "http://postgres:5432/mcp",
      "http://172.30.0.5:5432/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { problem: "address_not_allowed" },
      ]);
    }
    for (const target of [
      "http://10.244.46.10:8080/mcp",
      "http://mcp.corp:8080/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { network: "private" },
      ]);
    }
    // Without the read, the layout before: the name gives the default
    // address alone, and the one on the added network is a private upstream.
    const before = await extraNetwork(true);
    expect(
      await connectionNetworkCheck(
        before.own,
        before.lookup,
      )("http://10.244.46.5:5432/mcp"),
    ).toEqual({ network: "private" });
  });

  test("compose, the same layout: the control host sends nothing to postgres's address there, written or rebound to, and every private grant denies it", async () => {
    const { own, lookup, rebind } = await extraNetwork(
      true,
      async () => POSTGRES_ON_BOTH,
    );
    const sent: string[] = [];
    const outbound = privateConnectionOutbound(
      own,
      createProviderRequest({
        lookup,
        fetch: (async (target: URL | string) => {
          sent.push(String(target));
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch,
        exchange: recordedExchange(sent),
      }),
    );
    const refused = async (url: string) => {
      const error = await outbound({ url, method: "POST" }).catch(
        (thrown: unknown) => thrown,
      );
      expect([url, error instanceof OutboundRefusedError]).toEqual([url, true]);
      expect((error as OutboundRefusedError).reason).toBe(
        "address_not_allowed",
      );
    };
    // What a stored bearer would ride on to the database's socket.
    await refused("http://10.244.46.5:5432/mcp");
    await refused("http://[fd24:2469::5]:5432/mcp");
    const url = "http://rebound.corp:4000/mcp";
    expect(await connectionNetworkCheck(own, lookup)(url)).toEqual({
      network: "private",
    });
    rebind(["10.244.46.5"]);
    await refused(url);
    expect(sent).toEqual([]);
    expect(await own()).toEqual(
      expect.arrayContaining([
        "10.244.46.5",
        "192.168.246.5",
        "fd24:2469::5",
        "fe80::dcf6:cfff:fecb:c301",
      ]),
    );
  });

  test("compose, postgres attached while it runs: the first list told after holds its address there, and the first after it is detached does not", async () => {
    let now = ["127.0.0.1", "172.30.0.5"];
    const { own, lookup } = await extraNetwork(true, async () => now);
    const check = connectionNetworkCheck(own, lookup);
    const there = "http://10.244.46.5:5432/mcp";
    expect(await check(there)).toEqual({ network: "private" });
    now = [...now, "10.244.46.5"];
    expect(await check(there)).toEqual({ problem: "address_not_allowed" });
    now = ["127.0.0.1", "172.30.0.5"];
    expect(await check(there)).toEqual({ network: "private" });
    expect(await own()).not.toContain("10.244.46.5");
  });

  test("compose, while the database server's addresses cannot be read: nothing private is opened or sent, and a public endpoint waits too", async () => {
    for (const database of [
      async () => null,
      async () => {
        throw new Error("permission denied");
      },
      // Read once and then not: nothing of the first read is used.
      (() => {
        let reads = 0;
        return async () => {
          reads += 1;
          return reads === 1 ? POSTGRES_ON_BOTH : null;
        };
      })(),
    ]) {
      const { own, lookup } = await extraNetwork(true, database);
      await own();
      expect(await own()).toBeNull();
      const check = connectionNetworkCheck(own, lookup);
      for (const target of [
        "http://10.244.46.10:8080/mcp",
        "http://mcp.corp:8080/mcp",
        ...POSTGRES_THERE,
      ]) {
        const judged = await check(target);
        expect([target, "network" in judged]).toEqual([target, false]);
      }
      expect(await check("http://mcp.corp:8080/mcp")).toEqual({
        problem: "installation_hosts_unavailable",
      });
      // What is public waits on the list too, under its own word.
      expect(await check("https://api.example.com/mcp")).toEqual({
        problem: "installation_hosts_pending",
      });
      const sent: string[] = [];
      const error = await privateConnectionOutbound(
        own,
        createProviderRequest({
          lookup,
          fetch: (async (target: URL | string) => {
            sent.push(String(target));
            return new Response("{}", { status: 200 });
          }) as unknown as typeof fetch,
          exchange: recordedExchange(sent),
        }),
      )({ url: "http://mcp.corp:8080/mcp", method: "POST" }).catch(
        (thrown: unknown) => thrown,
      );
      expect(error).toBeInstanceOf(OutboundRefusedError);
      expect(sent).toEqual([]);
    }
  });

  describe("what is asked directly at the end of a call", () => {
    const base = {
      names: ["postgres"],
      components: ["egress-proxy", "postgres"],
      reporting: ["egress-proxy"],
      reported: async () => live(["172.30.0.6"]),
      interfaces: () => ["172.30.0.10"],
      lookup: resolver({
        "egress-proxy": ["172.30.0.6"],
        postgres: ["172.30.0.5"],
      }),
    };
    const BASE = [
      "egress-proxy",
      "postgres",
      "172.30.0.10",
      "172.30.0.6",
      "172.30.0.5",
    ];

    test("the addresses given are in the list as keys, each once, beside the names and the reports", async () => {
      const hosts = createInstallationHosts({
        ...base,
        direct: [
          async () => [
            "172.30.0.5",
            "10.244.46.5",
            "FD24:2469:0:0:0:0:0:5",
            "fd24:2469:0000:0000:0000:0000:0000:0005",
          ],
          async () => ["192.168.246.5", "10.244.46.5"],
        ],
      });
      expect(sorted(await hosts())).toEqual(
        [...BASE, "10.244.46.5", "fd24:2469::5", "192.168.246.5"].sort(),
      );
    });

    test("they stand for no reporting process: a reporting name that answers with an address only they gave leaves no list", async () => {
      const told: string[] = [];
      const hosts = createInstallationHosts({
        ...base,
        reported: async () => [],
        unreported: (host) => told.push(host),
        direct: [async () => ["172.30.0.6"]],
      });
      expect(await hosts()).toBeNull();
      expect(told).toEqual(["egress-proxy"]);
    });

    test("one that gives null, throws or gives what is no address leaves no list, whatever another gives", async () => {
      for (const failing of [
        async () => null,
        async () => {
          throw new Error("refused");
        },
        (() => {
          throw new Error("thrown before any promise");
        }) as () => Promise<readonly string[] | null>,
        async () => ["172.30.0.5", "postgres"],
        async () => ["10.244.46.5:5432"],
        async () => [""],
      ]) {
        for (const direct of [
          [failing],
          [async () => ["10.244.46.5"], failing],
          [failing, async () => ["10.244.46.5"]],
        ]) {
          expect(
            await createInstallationHosts({ ...base, direct })(),
          ).toBeNull();
        }
      }
    });

    test("nothing is kept between calls: what one call was given is not in the next, and a call that is given nothing has no list", async () => {
      let now: readonly string[] | null = ["10.244.46.5"];
      const hosts = createInstallationHosts({
        ...base,
        direct: [async () => now],
      });
      expect(await hosts()).toContain("10.244.46.5");
      now = null;
      expect(await hosts()).toBeNull();
      now = ["192.168.246.5"];
      expect(sorted(await hosts())).toEqual([...BASE, "192.168.246.5"].sort());
      now = [];
      expect(sorted(await hosts())).toEqual([...BASE].sort());
    });

    test("they are asked after the names answered and the reports were read, once a call", async () => {
      const order: string[] = [];
      const lookup = resolver({
        "egress-proxy": ["172.30.0.6"],
        postgres: ["172.30.0.5"],
      });
      const hosts = createInstallationHosts({
        ...base,
        lookup: async (host) => {
          const answer = await lookup(host);
          order.push("name");
          return answer;
        },
        reported: async () => {
          order.push("reports");
          return live(["172.30.0.6"]);
        },
        direct: [
          async () => {
            order.push("direct");
            return [];
          },
        ],
      });
      await hosts();
      expect(order).toEqual(["name", "name", "reports", "direct"]);
    });

    test("they are not asked when there is no list to add to", async () => {
      let asked = 0;
      const direct = [
        async () => {
          asked += 1;
          return ["10.244.46.5"];
        },
      ];
      for (const without of [
        // A reporting name with an address no process reported.
        { reported: async () => [] },
        // Reports that cannot be read.
        { reported: async () => null },
        // A wired name that does not answer.
        { lookup: resolver({ "egress-proxy": ["172.30.0.6"] }) },
        // A deployment that names no component, or no reporting one.
        { components: null },
        { reporting: null },
        // Interfaces that cannot be read.
        {
          interfaces: () => {
            throw new Error("no interfaces");
          },
        },
      ]) {
        expect(
          await createInstallationHosts({ ...base, ...without, direct })(),
        ).toBeNull();
      }
      expect(asked).toBe(0);
      expect(await createInstallationHosts({ ...base, direct })()).toContain(
        "10.244.46.5",
      );
      expect(asked).toBe(1);
    });

    test("what they give counts against what the proxy reads", async () => {
      const room = MAX_DENIED_HOSTS - BASE.length;
      const addresses = (count: number) =>
        Array.from(
          { length: count },
          (_, index) => `10.99.${Math.floor(index / 250)}.${(index % 250) + 1}`,
        );
      expect(
        await createInstallationHosts({
          ...base,
          direct: [async () => addresses(room)],
        })(),
      ).toHaveLength(MAX_DENIED_HOSTS);
      expect(
        await createInstallationHosts({
          ...base,
          direct: [async () => addresses(room + 1)],
        })(),
      ).toBeNull();
    });

    test("null is not knowing what to ask, and no list; left out or empty, nothing is asked", async () => {
      expect(
        await createInstallationHosts({ ...base, direct: null })(),
      ).toBeNull();
      expect(sorted(await createInstallationHosts(base)())).toEqual(
        [...BASE].sort(),
      );
      expect(
        sorted(await createInstallationHosts({ ...base, direct: [] })()),
      ).toEqual([...BASE].sort());
    });

    test("each is handed what a name answered this call with, by the name however it is written", async () => {
      let answer = ["172.30.0.6", "172.30.0.16"];
      const seen: (readonly string[])[] = [];
      const hosts = createInstallationHosts({
        ...base,
        reported: async () =>
          live(["172.30.0.6", "172.30.0.16", "172.30.0.26"]),
        lookup: async (host) =>
          (host === "egress-proxy" ? answer : ["172.30.0.5"]).map(
            (address) => ({ address, family: 4 }),
          ),
        direct: [
          async ({ answersOf }) => {
            seen.push(
              [...answersOf("egress-proxy")].sort(),
              [...answersOf("Egress-Proxy.")].sort(),
              answersOf("postgres"),
              answersOf("nobody"),
              answersOf("172.30.0.6"),
            );
            return [];
          },
        ],
      });
      await hosts();
      expect(seen).toEqual([
        ["172.30.0.16", "172.30.0.6"],
        ["172.30.0.16", "172.30.0.6"],
        ["172.30.0.5"],
        [],
        [],
      ]);
      // The next call's answer, not the one before it.
      answer = ["172.30.0.26"];
      seen.length = 0;
      await hosts();
      expect(seen[0]).toEqual(["172.30.0.26"]);
    });

    test("what one throws is told to the call that asked it, and to no call beside it; a null is told to none", async () => {
      const refused = new Error("refused");
      let release = () => {};
      let calls = 0;
      const hosts = createInstallationHosts({
        ...base,
        direct: [
          async () => {
            calls += 1;
            // The first call's read fails late; the second's, begun
            // meanwhile, reads.
            if (calls === 1) {
              await new Promise<void>((resolve) => {
                release = resolve;
              });
              throw refused;
            }
            return calls === 3 ? null : ["10.244.46.5"];
          },
        ],
      });
      const told: [string, unknown][] = [];
      const watch = (who: string) => ({
        failed: (error: unknown) => {
          told.push([who, error]);
        },
      });
      const first = hosts(watch("first"));
      while (calls === 0) await Promise.resolve();
      expect(await hosts(watch("second"))).toContain("10.244.46.5");
      release();
      expect(await first).toBeNull();
      expect(told).toEqual([["first", refused]]);
      expect(await hosts(watch("third"))).toBeNull();
      expect(told).toEqual([["first", refused]]);
      // One that watches for nothing, or whose watcher throws, has no list
      // all the same.
      calls = 0;
      const again = hosts({
        failed: () => {
          throw new Error("the watcher's own");
        },
      });
      while (calls === 0) await Promise.resolve();
      release();
      expect(await again).toBeNull();
    });

    describe("while they are awaited, a call beside this one may see what this one has not", () => {
      // The first call's reader waits to be released; a later call's
      // answers at once.
      const slowFirst = () => {
        let release = () => {};
        let reached = () => {};
        const waiting = new Promise<void>((resolve) => {
          reached = resolve;
        });
        let first = true;
        const direct = [
          async () => {
            if (first) {
              first = false;
              reached();
              await new Promise<void>((resolve) => {
                release = resolve;
              });
            }
            return ["10.244.46.5"];
          },
        ];
        return { direct, waiting, release: () => release() };
      };
      const fresh = () => ({
        "egress-proxy": ["172.30.0.6"] as readonly string[] | Error,
        postgres: ["172.30.0.5"] as readonly string[] | Error,
      });
      const lookupOf =
        (answers: ReturnType<typeof fresh>) => async (host: string) => {
          const answer = answers[host as keyof typeof answers];
          if (answer instanceof Error) throw answer;
          return (answer ?? []).map((address) => ({ address, family: 4 }));
        };

      test("this process takes an address and a reporting name answers a call beside this one with it: its own address needs no report, and the call that waited has its list", async () => {
        const answers = fresh();
        let interfaces = ["172.30.0.10"];
        const { direct, waiting, release } = slowFirst();
        const hosts = createInstallationHosts({
          ...base,
          names: ["postgres"],
          components: ["api", "egress-proxy", "postgres"],
          reporting: ["api", "egress-proxy"],
          interfaces: () => interfaces,
          lookup: async (host) =>
            host === "api"
              ? interfaces.map((address) => ({ address, family: 4 }))
              : lookupOf(answers)(host),
          direct,
        });
        const first = hosts();
        await waiting;
        interfaces = ["172.30.0.10", "10.244.46.10"];
        expect(await hosts()).toContain("10.244.46.10");
        release();
        expect(sorted(await first)).toEqual(
          [...BASE, "api", "10.244.46.5", "10.244.46.10"].sort(),
        );
      });
    });
  });
});

describe("proxyAddressesEndpoint", () => {
  const reporting = ["api", "egress-proxy"];

  test("reads where the proxies are asked: the name as the reporting names spell it, and the port", () => {
    for (const value of [
      "http://egress-proxy:3129",
      " http://Egress-Proxy:3129/ ",
    ]) {
      expect(
        proxyAddressesEndpoint(
          { INSTALLATION_PROXY_ADDRESSES_URL: value },
          reporting,
        ),
      ).toEqual({ host: "egress-proxy", port: 3129 });
    }
  });

  test("unset is nowhere to ask, never somewhere guessed", () => {
    for (const value of [undefined, "", "  "]) {
      expect(
        proxyAddressesEndpoint(
          { INSTALLATION_PROXY_ADDRESSES_URL: value },
          reporting,
        ),
      ).toBeNull();
    }
  });

  test("a value that is not a name and a port over http stops the start, and so does a name that does not report", () => {
    for (const value of [
      "egress-proxy:3129",
      "https://egress-proxy:3129",
      "http://egress-proxy",
      "http://egress-proxy:3129/own-addresses",
      "http://user@egress-proxy:3129",
      "http://egress-proxy:3129?replica=1",
      "http://egress-proxy:3129#one",
    ]) {
      expect(() =>
        proxyAddressesEndpoint(
          { INSTALLATION_PROXY_ADDRESSES_URL: value },
          reporting,
        ),
      ).toThrow("INSTALLATION_PROXY_ADDRESSES_URL is not http://<name>:<port>");
    }
    for (const held of [reporting, ["api"], null]) {
      expect(() =>
        proxyAddressesEndpoint(
          { INSTALLATION_PROXY_ADDRESSES_URL: "http://scheduler:3129" },
          held,
        ),
      ).toThrow(
        "INSTALLATION_PROXY_ADDRESSES_URL names a host INSTALLATION_REPORTING_HOSTS does not",
      );
    }
  });

  test("compose asks at its proxy service, a reporting name, on the port the proxy's credential listener is given", async () => {
    const text = await Bun.file(COMPOSE).text();
    const value = /^ {6}INSTALLATION_PROXY_ADDRESSES_URL: (.*)$/m.exec(
      text,
    )?.[1];
    const listener = /^ {6}EGRESS_CREDENTIAL_PORT: \*(\S+)$/m.exec(text)?.[1];
    const port = new RegExp(`&${listener} "(\\d+)"`).exec(text)?.[1];
    expect(
      proxyAddressesEndpoint(
        { INSTALLATION_PROXY_ADDRESSES_URL: value },
        (await composeReporting()).split(","),
      ),
    ).toEqual({ host: "egress-proxy", port: Number(port) });
    expect(Number(port)).toBeGreaterThan(0);
    // Not a value: no ${…} for an operator to shorten it through.
    expect(value).not.toContain("$");
    expect(
      await Bun.file(
        new URL("../../../../../infra/compose.dev.yml", import.meta.url),
      ).text(),
    ).not.toContain("INSTALLATION_PROXY_ADDRESSES_URL");
  });
});

describe("an address a proxy took since its last report", () => {
  const resolver =
    (answers: Record<string, string[]>) => async (host: string) => {
      const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
      const answer =
        answers[bare] ?? (/^[0-9a-f:.]+$/.test(bare) ? [bare] : null);
      if (answer === null) {
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      }
      return answer.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
      }));
    };
  const sorted = (hosts: readonly string[] | null) =>
    hosts === null ? null : [...hosts].sort();
  type Proxies = Parameters<typeof proxyAddressesDirect>[0];
  // The API and the proxy both on the operator's network 10.244.46.0/24.
  // The proxy joined it a moment ago: its reports hold its default address
  // alone, and its watch has not come round.
  const joined = (
    proxies: Proxies | null | undefined,
    over: Partial<Parameters<typeof createInstallationHosts>[0]> = {},
  ) =>
    createInstallationHosts({
      names: [],
      components: ["egress-proxy", "postgres"],
      reporting: ["egress-proxy"],
      reported: async () => [
        { addresses: ["172.30.0.6", "127.0.0.1"], live: true },
      ],
      interfaces: () => ["172.30.0.10", "10.244.46.2"],
      lookup: resolver({
        "egress-proxy": ["172.30.0.6"],
        postgres: ["172.30.0.5"],
        "mcp.corp": ["10.244.46.10"],
      }),
      ...(proxies === undefined
        ? {}
        : {
            direct: proxies === null ? null : [proxyAddressesDirect(proxies)],
          }),
      ...over,
    });
  const says =
    (addresses: readonly string[] | null, asked: string[][] = []) =>
    async (at: readonly string[]) => {
      asked.push([...at]);
      return addresses;
    };
  const THERE = "http://10.244.46.3:3129/mcp";

  test("without the proxies asked, the address is open until its report lands: the window", async () => {
    const own = joined(undefined);
    expect(await own()).not.toContain("10.244.46.3");
    expect(await connectionNetworkCheck(own, resolver({}))(THERE)).toEqual({
      network: "private",
    });
  });

  test("asked itself, the proxy says it: refused from the first question, with no report of it yet, and a server of the operator's beside it is not", async () => {
    const asked: string[][] = [];
    const own = joined({
      host: "egress-proxy",
      ask: says(
        ["127.0.0.1", "172.30.0.6", "10.244.46.3", "FD24:2469:0:0:0:0:0:3"],
        asked,
      ),
    });
    expect(sorted(await own())).toEqual(
      [
        "egress-proxy",
        "postgres",
        "172.30.0.10",
        "10.244.46.2",
        "172.30.0.6",
        "127.0.0.1",
        "172.30.0.5",
        "10.244.46.3",
        "fd24:2469::3",
      ].sort(),
    );
    // At the address its name answered with, which is where it listens.
    expect(asked).toEqual([["172.30.0.6"]]);
    const check = connectionNetworkCheck(
      own,
      resolver({ "mcp.corp": ["10.244.46.10"] }),
    );
    for (const target of [
      THERE,
      "http://10.244.46.3:3128/mcp",
      "http://[fd24:2469::3]:3129/mcp",
      "http://[::ffff:10.244.46.3]:3129/mcp",
      "http://183774723:3129/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { problem: "address_not_allowed" },
      ]);
    }
    for (const target of [
      "http://10.244.46.10:8080/mcp",
      "http://mcp.corp:8080/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { network: "private" },
      ]);
    }
  });

  test("the control host sends nothing there, bearer or not, and the grant's deny list carries the address", async () => {
    const own = joined({
      host: "egress-proxy",
      ask: says(["172.30.0.6", "10.244.46.3"]),
    });
    const sent: string[] = [];
    const outbound = privateConnectionOutbound(
      own,
      createProviderRequest({
        lookup: resolver({}),
        fetch: (async (target: URL | string) => {
          sent.push(String(target));
          return new Response("{}", { status: 200 });
        }) as unknown as typeof fetch,
        exchange: recordedExchange(sent),
      }),
    );
    const error = await outbound({ url: THERE, method: "POST" }).catch(
      (thrown: unknown) => thrown,
    );
    expect(error).toBeInstanceOf(OutboundRefusedError);
    expect((error as OutboundRefusedError).reason).toBe("address_not_allowed");
    expect(sent).toEqual([]);
    expect(await own()).toContain("10.244.46.3");
  });

  test("every proxy process the name answers with is asked, on every call, and nothing said a call ago is kept", async () => {
    const asked: string[][] = [];
    let said = ["172.30.0.6", "172.30.0.7", "10.244.46.3"];
    const own = joined(
      {
        host: "egress-proxy",
        ask: async (at) => {
          asked.push([...at].sort());
          return said;
        },
      },
      {
        reported: async () => [
          { addresses: ["172.30.0.6"], live: true },
          { addresses: ["172.30.0.7"], live: true },
        ],
        lookup: resolver({
          "egress-proxy": ["172.30.0.6", "172.30.0.7"],
          postgres: ["172.30.0.5"],
        }),
      },
    );
    expect(await own()).toContain("10.244.46.3");
    // Detached again: nothing reported it, and nothing remembers it.
    said = ["172.30.0.6", "172.30.0.7"];
    expect(await own()).not.toContain("10.244.46.3");
    expect(asked).toEqual([
      ["172.30.0.6", "172.30.0.7"],
      ["172.30.0.6", "172.30.0.7"],
    ]);
  });

  test("while one of them does not say there is no list, and nothing private is opened; once it says, there is", async () => {
    let answer: "none" | "throws" | "says" = "none";
    const own = joined({
      host: "egress-proxy",
      ask: async () => {
        if (answer === "throws") throw new Error("connection refused");
        return answer === "none" ? null : ["172.30.0.6"];
      },
    });
    const check = connectionNetworkCheck(
      own,
      resolver({ "mcp.corp": ["10.244.46.10"] }),
    );
    for (const state of ["none", "throws"] as const) {
      answer = state;
      expect([state, await own()]).toEqual([state, null]);
      expect(await check("http://mcp.corp:8080/mcp")).toEqual({
        problem: "installation_hosts_unavailable",
      });
      expect(await check(THERE)).toEqual({
        problem: "installation_hosts_unavailable",
      });
    }
    answer = "says";
    expect(await check("http://mcp.corp:8080/mcp")).toEqual({
      network: "private",
    });
  });

  test("with nowhere to ask told there is no list", async () => {
    expect(await joined(null)()).toBeNull();
  });

  test("the proxies are asked after the names and the reports, and not at all when those already leave no list", async () => {
    const order: string[] = [];
    let reported = [{ addresses: ["172.30.0.6"], live: true }];
    const lookup = resolver({
      "egress-proxy": ["172.30.0.6"],
      postgres: ["172.30.0.5"],
    });
    const own = joined(
      {
        host: "egress-proxy",
        ask: async () => {
          order.push("asked");
          return ["172.30.0.6"];
        },
      },
      {
        lookup: async (host) => {
          order.push("name");
          return lookup(host);
        },
        reported: async () => {
          order.push("reports");
          return reported;
        },
      },
    );
    expect(await own()).not.toBeNull();
    expect(order).toEqual(["name", "name", "reports", "asked"]);
    // What a proxy says is held off; it is not its report. A proxy no
    // report holds leaves no list whatever it would say.
    reported = [];
    order.length = 0;
    expect(await own()).toBeNull();
    expect(order).toEqual(["name", "name", "reports"]);
  });

  test("what they say counts against what the proxy reads, and a thing said that is no address leaves no list", async () => {
    const many = Array.from(
      { length: MAX_DENIED_HOSTS },
      (_, index) => `10.9.${index >> 8}.${index & 255}`,
    );
    expect(
      await joined({
        host: "egress-proxy",
        ask: says(["172.30.0.6", ...many]),
      })(),
    ).toBeNull();
    expect(
      await joined({
        host: "egress-proxy",
        ask: says(["172.30.0.6", "egress-proxy"]),
      })(),
    ).toBeNull();
  });

  test("a call asks at every address the name answered since it began, not only at its own answer", async () => {
    // Two calls overlap: the first is answered late and with one replica,
    // the second meanwhile with two.
    const asked: string[][] = [];
    let release: () => void = () => undefined;
    let questions = 0;
    const own = joined(
      {
        host: "egress-proxy",
        ask: async (at) => {
          asked.push([...at].sort());
          return [...at];
        },
      },
      {
        components: ["egress-proxy"],
        reported: async () => [
          { addresses: ["172.30.0.6"], live: true },
          { addresses: ["172.30.0.7"], live: true },
        ],
        lookup: async () => {
          questions += 1;
          if (questions === 1) {
            await new Promise<void>((resolve) => {
              release = resolve;
            });
            return [{ address: "172.30.0.6", family: 4 }];
          }
          return [
            { address: "172.30.0.6", family: 4 },
            { address: "172.30.0.7", family: 4 },
          ];
        },
      },
    );
    const first = own();
    await Bun.sleep(5);
    const second = own();
    await Bun.sleep(5);
    release();
    expect(await first).not.toBeNull();
    expect(await second).not.toBeNull();
    expect(asked).toEqual([
      ["172.30.0.6", "172.30.0.7"],
      ["172.30.0.6", "172.30.0.7"],
    ]);
  });

  describe("while the proxies are asked, other calls ask the names", () => {
    // The first call waits on the proxy; `meanwhile` runs, and a second
    // call from start to end, before the proxy answers the first.
    const waited = async (
      over: Partial<Parameters<typeof createInstallationHosts>[0]>,
      meanwhile: () => void,
    ) => {
      let release: () => void = () => undefined;
      let asks = 0;
      const own = joined(
        {
          host: "egress-proxy",
          ask: async (at) => {
            asks += 1;
            if (asks === 1) {
              await new Promise<void>((resolve) => {
                release = resolve;
              });
            }
            return [...at];
          },
        },
        over,
      );
      const first = own();
      await Bun.sleep(5);
      expect(asks).toBe(1);
      meanwhile();
      const second = await own();
      release();
      return { first: await first, second };
    };
    const SCHEDULED = {
      components: ["egress-proxy", "postgres", "scheduler"],
      reporting: ["egress-proxy", "scheduler"],
      reported: async () => [
        { addresses: ["172.30.0.6"], live: true },
        { addresses: ["172.30.0.7"], live: true },
        { addresses: ["172.30.0.12"], live: true },
      ],
    };
    const answering = (answers: Record<string, string[]>) => ({
      answers,
      lookup: async (host: string) => resolver(answers)(host),
    });

    test("an address this process took meanwhile is in the waiting call's list, and one a reporting name answers with is its own", async () => {
      let mine = ["172.30.0.10", "10.244.46.2"];
      const { first } = await waited({ interfaces: () => mine }, () => {
        mine = [...mine, "10.244.47.2"];
      });
      expect(first).toContain("10.244.47.2");
      // A reporting name answering with an address this process took in
      // that time: held by a running process, this one.
      const { answers, lookup } = answering({
        "egress-proxy": ["172.30.0.6"],
        postgres: ["172.30.0.5"],
        scheduler: ["172.30.0.12"],
      });
      const shared = await waited(
        { ...SCHEDULED, interfaces: () => mine, lookup },
        () => {
          mine = [...mine, "10.244.48.2"];
          answers.scheduler = ["172.30.0.12", "10.244.48.2"];
        },
      );
      expect(shared.first).toContain("10.244.48.2");
    });

    test("a check a reader asks to be held to at the end is run once, after every reader answered and the rest was weighed again: false or a throw leaves no list", async () => {
      for (const [verdict, listed] of [
        [() => true, true],
        [() => false, false],
        [
          () => {
            throw new Error("the check's own");
          },
          false,
        ],
      ] as const) {
        const order: string[] = [];
        const own = joined(undefined, {
          interfaces: () => {
            order.push("interfaces");
            return ["172.30.0.10", "10.244.46.2"];
          },
          direct: [
            async ({ last }) => {
              last(() => {
                order.push("check");
                return verdict();
              });
              return ["10.244.46.5"];
            },
            async () => {
              await Bun.sleep(2);
              order.push("the other reader");
              return [];
            },
          ],
        });
        const list = await own();
        expect(list === null ? false : list.includes("10.244.46.5")).toBe(
          listed,
        );
        // Read before the names, after them, and after the readers; then
        // the check, and nothing after it.
        expect(order).toEqual([
          "interfaces",
          "interfaces",
          "the other reader",
          "interfaces",
          "check",
        ]);
      }
      // A reader that asks for none is as it was.
      expect(
        await joined(undefined, { direct: [async () => ["10.244.46.5"]] })(),
      ).toContain("10.244.46.5");
    });

    test("nothing is awaited between the check and the list: a proxy the name answered with any number of turns after the proxies said, and before the list, is seen as not asked", async () => {
      // Lookups that answer by promises alone, so an answer can land in any
      // turn. The second proxy reports, so its address is in the list
      // already and only the proxies' own check tells it was not asked.
      const others = resolver({
        postgres: ["172.30.0.5"],
        scheduler: ["172.30.0.12"],
      });
      let landedBeforeTheList = 0;
      for (let depth = 0; depth <= 12; depth += 1) {
        let lookups = 0;
        let late: () => void = () => undefined;
        let asks = 0;
        let probes = 0;
        let seen: readonly string[] = [];
        const own = joined(undefined, {
          ...SCHEDULED,
          lookup: async (host) => {
            if (host !== "egress-proxy") return others(host);
            lookups += 1;
            if (lookups === 2) {
              await new Promise<void>((resolve) => {
                late = resolve;
              });
              return [
                { address: "172.30.0.6", family: 4 },
                { address: "172.30.0.7", family: 4 },
              ];
            }
            return [{ address: "172.30.0.6", family: 4 }];
          },
          direct: [
            // What the name has answered with by the time the checks run,
            // for the first call: registered first, so run first.
            async ({ answersOf, last }) => {
              probes += 1;
              const mine = probes;
              last(() => {
                if (mine === 1) seen = answersOf("egress-proxy");
                return true;
              });
              return [];
            },
            proxyAddressesDirect({
              host: "egress-proxy",
              ask: async (at) => {
                asks += 1;
                if (asks === 1) {
                  // The second call's answer is let go `depth` turns
                  // after the proxies said.
                  let turn = () => late();
                  for (let n = 0; n < depth; n += 1) {
                    const next = turn;
                    turn = () => queueMicrotask(next);
                  }
                  turn();
                }
                return [...at];
              },
            }),
            // Another reader, still answering some turns after the proxies
            // said: the list waits on it, and the answer lands meanwhile.
            async () => {
              for (let n = 0; n < 40; n += 1) await null;
              return [];
            },
          ],
        });
        const first = own();
        const second = own();
        const list = await first;
        expect([depth, await second]).toEqual([
          depth,
          expect.arrayContaining(["172.30.0.7"]),
        ]);
        if (seen.includes("172.30.0.7")) {
          landedBeforeTheList += 1;
          expect([depth, list]).toEqual([depth, null]);
        }
      }
      // In the turn the proxies said in, and in every turn after it.
      expect(landedBeforeTheList).toBe(13);
    });
  });

  test("the database server's reader asked with the proxies is as it is asked alone: null leaves no list, what it throws is told to the call that asked and worded as the database's cause", async () => {
    const proxies = {
      host: "egress-proxy",
      ask: says(["172.30.0.6", "10.244.46.3"]),
    };
    type Reader = () => Promise<readonly string[] | null>;
    // With the proxies, as the API wires it, and with no proxy to ask.
    const wired = (reader: Reader) => [
      joined(undefined, { direct: [reader, proxyAddressesDirect(proxies)] }),
      joined(undefined, { direct: [reader] }),
    ];
    // As the API words what a reader threw.
    const causeOf = (error: unknown) => {
      if (!(error instanceof DatabaseServerAddressesError)) return null;
      return error.problem === "refused"
        ? ("database_function_refused" as const)
        : ("database_addresses_unreadable" as const);
    };
    const lookup = resolver({ "mcp.corp": ["10.244.46.10"] });
    const PRIVATE = "http://mcp.corp:8080/mcp";

    for (const [problem, cause] of [
      ["refused", "database_function_refused"],
      ["unreadable", "database_addresses_unreadable"],
    ] as const) {
      const database = createDatabaseAddresses({
        read: async () => {
          throw new DatabaseServerAddressesError(problem);
        },
        changed: () => undefined,
        failed: () => undefined,
      });
      for (const own of wired(() => database.read())) {
        const told: unknown[] = [];
        expect(await own({ failed: (error) => told.push(error) })).toBeNull();
        expect(told).toHaveLength(1);
        expect(told[0]).toBeInstanceOf(DatabaseServerAddressesError);
        expect((told[0] as DatabaseServerAddressesError).problem).toBe(problem);
        expect(
          await connectionNetworkCheck(own, lookup, causeOf)(PRIVATE),
        ).toEqual({ problem: "installation_hosts_unavailable", cause });
        // What is public waits on it too, with the same cause.
        expect(
          await connectionNetworkCheck(
            own,
            resolver({ "api.example.com": ["93.184.216.34"] }),
            causeOf,
          )("https://api.example.com/mcp"),
        ).toEqual({ problem: "installation_hosts_pending", cause });
      }
    }

    // Null is not knowing, told to no one and worded with no cause.
    for (const own of wired(async () => null)) {
      const told: unknown[] = [];
      expect(await own({ failed: (error) => told.push(error) })).toBeNull();
      expect(told).toEqual([]);
      expect(
        await connectionNetworkCheck(own, lookup, causeOf)(PRIVATE),
      ).toEqual({ problem: "installation_hosts_unavailable" });
    }

    // Read, its addresses are in the list beside what the proxies said.
    const [beside, alone] = wired(async () => ["10.244.46.5"]);
    const list = sorted((await beside?.()) ?? null);
    expect(list).toContain("10.244.46.5");
    expect(list).toContain("10.244.46.3");
    // What the proxies said is all the two lists differ by.
    expect((list ?? []).filter((host) => host !== "10.244.46.3")).toEqual(
      sorted((await alone?.()) ?? null) ?? [],
    );
    expect(
      await connectionNetworkCheck(
        beside as NonNullable<typeof beside>,
        lookup,
        causeOf,
      )(PRIVATE),
    ).toEqual({ network: "private" });
  });

  test("a proxy given by its address is asked at that address, an IPv6 one as a URL spells it among them", async () => {
    for (const [host, address] of [
      ["172.30.0.6", "172.30.0.6"],
      ["[fd24:2469::6]", "fd24:2469::6"],
      ["[FD24:2469:0:0:0:0:0:6]", "fd24:2469::6"],
    ] as const) {
      const over = {
        components: [host, "postgres"],
        reporting: [host],
        reported: async () => [{ addresses: [address], live: true }],
      };
      const asked: string[][] = [];
      const own = joined(
        { host, ask: says([address, "10.244.46.3"], asked) },
        over,
      );
      expect([host, await own()]).toEqual([
        host,
        expect.arrayContaining(["10.244.46.3"]),
      ]);
      expect([host, asked]).toEqual([host, [[address]]]);
      // And unheard, there is no list: nothing lets it go unasked.
      expect([host, await joined({ host, ask: says(null) }, over)()]).toEqual([
        host,
        null,
      ]);
    }
  });
});

describe("while the list cannot be told, what is known of it is held off", () => {
  const notFound = () =>
    Object.assign(new Error("not found"), { code: "ENOTFOUND" });
  const resolver =
    (answers: Record<string, string[] | Error>, asked: string[] = []) =>
    async (host: string) => {
      asked.push(host);
      const bare = host
        .replace(/^\[|\]$/g, "")
        .toLowerCase()
        .replace(/\.$/, "");
      const answer =
        answers[bare] ?? (/^[0-9a-f:.]+$/.test(bare) ? [bare] : notFound());
      if (answer instanceof Error) throw answer;
      return answer.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
      }));
    };
  // A managed database and a front VIP the operator lists, both public; the
  // deployment's own components on its network.
  const env = {
    DATABASE_URL: "postgresql://user@db.example.net:5432/sessions",
    EGRESS_PRIVATE_DENY_HOSTS: "vip.example.com",
  };
  const answers: Record<string, string[] | Error> = {
    "db.example.net": ["93.184.216.40"],
    "vip.example.com": ["93.184.216.50"],
    postgres: ["172.30.0.5"],
    "egress-proxy": ["172.30.0.6"],
    // Endpoints an owner may register.
    "vip-alias.example.org": ["93.184.216.50"],
    "db-alias.example.org": ["93.184.216.40"],
    "api.example.com": ["93.184.216.34"],
    "llm.corp": ["10.0.0.5"],
    "pg-alias.corp": ["172.30.0.5"],
  };
  const base = {
    names: installationHostNames(env),
    components: ["egress-proxy", "postgres"],
    interfaces: () => ["127.0.0.1", "172.30.0.10"],
    lookup: resolver(answers),
    direct: [async () => ["172.30.0.5"]],
  };
  // Each a reason the list cannot be told, the names answering all the same.
  const blind = {
    "a direct ask that cannot tell": { direct: [async () => null] },
    "a direct ask that throws": {
      direct: [
        async () => {
          throw new Error("refused");
        },
      ],
    },
    "nowhere to ask directly": { direct: null },
    "no components named": { components: null },
    "no reporting names": { reporting: null },
    "reports that cannot be read": { reported: async () => null },
    "interfaces that cannot be read": {
      interfaces: () => {
        throw new Error("no interfaces");
      },
    },
    "a component that does not answer": {
      lookup: resolver({ ...answers, "egress-proxy": new Error("timed out") }),
    },
  } as const;

  test("registration and discovery refuse what is known, public or not; a private endpoint is still unknown and a public one waits under its own word", async () => {
    const judged = (endpoint: string, hosts: typeof base) =>
      connectionNetworkCheck(
        createInstallationHosts(hosts),
        resolver(answers),
      )(endpoint);
    const refused = [
      // The operator's front VIP, by name however it is written, by address,
      // and by another name that answers with it.
      "https://vip.example.com",
      "https://VIP.example.com.",
      "https://93.184.216.50",
      "https://vip-alias.example.org",
      // The managed database, public.
      "https://db.example.net",
      "https://db-alias.example.org",
      // A component and its address: refused as the whole list refuses it.
      "http://postgres:5432",
      "http://pg-alias.corp:5432",
    ];
    for (const [why, without] of Object.entries(blind)) {
      const hosts = { ...base, ...without } as typeof base;
      // With no components named, a component is a private endpoint whose
      // hosts cannot be told.
      for (const endpoint of "components" in without
        ? refused.slice(0, 6)
        : refused) {
        expect([why, endpoint, await judged(endpoint, hosts)]).toEqual([
          why,
          endpoint,
          { problem: "address_not_allowed" },
        ]);
      }
      expect([why, await judged("http://llm.corp:4000", hosts)]).toEqual([
        why,
        { problem: "installation_hosts_unavailable" },
      ]);
      expect([why, await judged("https://api.example.com", hosts)]).toEqual([
        why,
        { problem: "installation_hosts_pending" },
      ]);
    }
    // With the list told, the same answers, and the private one registers.
    for (const endpoint of refused) {
      expect([endpoint, await judged(endpoint, base)]).toEqual([
        endpoint,
        { problem: "address_not_allowed" },
      ]);
    }
    expect(await judged("http://llm.corp:4000", base)).toEqual({
      network: "private",
    });
    expect(await judged("https://api.example.com", base)).toEqual({
      network: "public",
    });
  });
});

describe("what a call reads on its way is known, though the list stops short of it", () => {
  const lookup = async (host: string) => {
    const answer = (
      {
        "vip.example.com": ["93.184.216.50"],
        postgres: ["172.30.0.5"],
        "egress-proxy": ["172.30.0.6"],
        "late.example.org": ["93.184.216.77"],
      } as Record<string, string[]>
    )[host.toLowerCase()];
    if (answer === undefined) {
      throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
    }
    return answer.map((address) => ({ address, family: 4 }));
  };
  const base = {
    names: installationHostNames({
      EGRESS_PRIVATE_DENY_HOSTS: "vip.example.com",
    }),
    components: ["egress-proxy", "postgres"],
    interfaces: () => ["127.0.0.1", "172.30.0.10"],
    lookup,
    direct: [async () => ["172.30.0.5"]],
  };
  const knownBy = async (
    deps: Parameters<typeof createInstallationHosts>[0],
  ) => {
    let keys: readonly string[] = [];
    const hosts = await createInstallationHosts(deps)({
      known: (told) => {
        keys = told;
      },
    });
    return { hosts, keys };
  };

  test("what one direct ask heard is known when it cannot tell the whole", async () => {
    const { hosts, keys } = await knownBy({
      ...base,
      direct: [
        async ({ known }) => {
          known(["10.244.46.5", "not an address", "FD24:2469:0:0:0:0:0:5"]);
          return null;
        },
      ],
    });
    expect(hosts).toBeNull();
    expect(keys).toContain("10.244.46.5");
    expect(keys).toContain("fd24:2469::5");
    // The list is judged without what was heard.
    expect(
      await createInstallationHosts({
        ...base,
        direct: [
          async ({ known }) => {
            known(["10.244.46.9"]);
            return ["10.244.46.5"];
          },
        ],
      })(),
    ).not.toContain("10.244.46.9");
  });

  test("what a call read of the names' memory stays known though the memory lets it go before the call ends", async () => {
    let at = 0;
    let vip = "93.184.216.50";
    let release: (() => void) | undefined;
    const waiting: (() => void)[] = [];
    const hosts = createInstallationHosts({
      ...base,
      now: () => at,
      lookup: async (host) =>
        host === "vip.example.com"
          ? [{ address: vip, family: 4 }]
          : lookup(host),
      direct: [
        async () => {
          if (release === undefined) return ["172.30.0.5"];
          await new Promise<void>((resolve) => waiting.push(resolve));
          return null;
        },
      ],
    });
    expect(await hosts()).toContain("93.184.216.50");
    // The name answers anew; what it said before is held from the memory,
    // which lets it go while the direct ask waits.
    at = 4 * 60_000;
    vip = "93.184.216.51";
    release = () => {
      for (const resolve of waiting.splice(0)) resolve();
    };
    let keys: readonly string[] = [];
    const pending = hosts({
      known: (told) => {
        keys = told;
      },
    });
    while (waiting.length === 0) await Bun.sleep(1);
    // A call beside it, while it waits, is answered with a third address.
    vip = "93.184.216.52";
    const beside = hosts();
    while (waiting.length < 2) await Bun.sleep(1);
    at = 20 * 60_000;
    release();
    expect(await pending).toBeNull();
    await beside;
    for (const key of ["93.184.216.50", "93.184.216.51", "93.184.216.52"]) {
      expect([key, keys.includes(key)]).toEqual([key, true]);
    }
  });

  test("an address only the first ask of a check knew is refused when the second gives no list", async () => {
    let calls = 0;
    const own = async (watch?: {
      known?: (keys: readonly string[]) => void;
    }) => {
      calls += 1;
      if (calls === 1) return ["93.184.216.77"];
      watch?.known?.([]);
      return null;
    };
    expect(
      await connectionNetworkCheck(own, lookup)("https://late.example.org"),
    ).toEqual({ problem: "address_not_allowed" });
    // Another public one is not refused for it, and waits for the list.
    calls = 0;
    expect(
      await connectionNetworkCheck(own, lookup)("https://vip.example.com"),
    ).toEqual({ problem: "installation_hosts_pending" });
  });

  test("an address only the first ask of a check knew, giving no list, is refused when the second gives none either", async () => {
    let calls = 0;
    const check = connectionNetworkCheck(async (watch) => {
      calls += 1;
      watch?.known?.(calls === 1 ? ["93.184.216.77"] : []);
      return null;
    }, lookup);
    expect(await check("https://late.example.org")).toEqual({
      problem: "address_not_allowed",
    });
  });

  test("an address only the second ask of a check knew is refused", async () => {
    let calls = 0;
    const check = connectionNetworkCheck(async (watch) => {
      calls += 1;
      watch?.known?.(calls === 1 ? [] : ["93.184.216.77"]);
      return null;
    }, lookup);
    expect(await check("https://late.example.org")).toEqual({
      problem: "address_not_allowed",
    });
  });

  test("a known name is refused before it is looked up, as the proxy refuses it", async () => {
    const looked: string[] = [];
    const check = connectionNetworkCheck(
      async (watch) => {
        watch?.known?.(["vip.example.com"]);
        return null;
      },
      async (host) => {
        looked.push(host);
        throw Object.assign(new Error("not found"), { code: "ENOTFOUND" });
      },
    );
    expect(await check("https://VIP.example.com.")).toEqual({
      problem: "address_not_allowed",
    });
    expect(looked).toEqual([]);
    expect(await check("https://other.example.com")).toEqual({
      problem: "unreachable",
    });
    expect(looked).toEqual(["other.example.com"]);
  });
});

describe("reportingHostComponents", () => {
  const components = [
    "api",
    "egress-proxy",
    "ap-werft-api-pods",
    "ap-werft-proxy-pods",
  ];

  test("a name alone is its own component, as compose's services are; name=component is the chart's", () => {
    expect([
      ...(reportingHostComponents(
        {
          INSTALLATION_REPORTING_HOSTS:
            " api , Egress-Proxy,ap-werft-api-pods=API,ap-werft-proxy-pods=egress-proxy",
        },
        components,
      ) ?? []),
    ]).toEqual([
      ["api", "api"],
      ["egress-proxy", "egress-proxy"],
      ["ap-werft-api-pods", "api"],
      ["ap-werft-proxy-pods", "egress-proxy"],
    ]);
    expect(
      reportingHostNames(
        { INSTALLATION_REPORTING_HOSTS: "ap-werft-api-pods=api,api" },
        components,
      ),
    ).toEqual(["ap-werft-api-pods", "api"]);
    for (const value of [undefined, "", " , "]) {
      expect(
        reportingHostComponents(
          { INSTALLATION_REPORTING_HOSTS: value },
          components,
        ),
      ).toBeNull();
    }
  });

  test("a component that reports no addresses stops the start: a name nothing could cover", () => {
    for (const value of [
      // A chart from before names its headless Services alone.
      "ap-werft-api-pods",
      "ap-werft-api-pods=postgres",
      "ap-werft-api-pods=",
      "ap-werft-api-pods=api=egress-proxy",
    ]) {
      expect(() =>
        reportingHostComponents(
          { INSTALLATION_REPORTING_HOSTS: value },
          components,
        ),
      ).toThrow(
        `INSTALLATION_REPORTING_HOSTS names a component that reports no addresses: "${value}". A component is one of api, egress-proxy, scheduler, reconciler, slack; a host of another name is written name=component, as in proxy=egress-proxy`,
      );
    }
    // An installation that renamed a compose service and wrote that name
    // here: the entry at fault is the one named, as it was written, and the
    // form the message gives starts.
    const renamed = ["api", "proxy", "scheduler"];
    expect(() =>
      reportingHostComponents(
        { INSTALLATION_REPORTING_HOSTS: "api, Proxy ,scheduler" },
        renamed,
      ),
    ).toThrow('reports no addresses: "Proxy". A component is one of');
    expect([
      ...(reportingHostComponents(
        { INSTALLATION_REPORTING_HOSTS: "api,proxy=egress-proxy,scheduler" },
        renamed,
      ) ?? []),
    ]).toEqual([
      ["api", "api"],
      ["proxy", "egress-proxy"],
      ["scheduler", "scheduler"],
    ]);
    expect(() =>
      reportingHostComponents(
        { INSTALLATION_REPORTING_HOSTS: "=api" },
        components,
      ),
    ).toThrow(
      "INSTALLATION_REPORTING_HOSTS names a host INSTALLATION_COMPONENT_HOSTS does not",
    );
  });
});

describe("a reporting name answers only with its own component's processes", () => {
  const reporting = ["api", "egress-proxy", "reconciler", "slack"];
  const answersOf = (names: Record<string, string[]>) => async (host: string) =>
    (names[host] ?? []).map((address) => ({ address, family: 4 }));
  const rows = (
    by: Record<string, string[]>,
  ): { component: string; addresses: string[]; live: boolean }[] =>
    Object.entries(by).map(([component, addresses]) => ({
      component,
      addresses,
      live: true,
    }));
  const base = {
    names: [],
    components: reporting,
    reporting,
    componentOf: new Map(reporting.map((name) => [name, name])),
    interfaces: () => ["172.30.0.10"],
  };
  const names = {
    api: ["172.30.0.10"],
    "egress-proxy": ["172.30.0.6"],
    reconciler: ["172.30.0.8"],
    slack: ["172.30.0.9"],
  };
  const reported = {
    "egress-proxy": ["172.30.0.6"],
    reconciler: ["172.30.0.8"],
    slack: ["172.30.0.9"],
  };

  test("an address another component's process reported covers nothing under this name, and is still held off", async () => {
    const told: string[] = [];
    const taken = { ...names, slack: ["172.30.0.9", "172.30.0.13"] };
    const hosts = (
      by: Record<string, string[]>,
      componentOf = base.componentOf,
    ) =>
      createInstallationHosts({
        ...base,
        componentOf,
        reported: async () => rows(by),
        unreported: (host) => told.push(host),
        lookup: answersOf(taken),
      })();
    // A killed reconciler's row still says 172.30.0.13; Slack's name answers
    // with it.
    const stale = { ...reported, reconciler: ["172.30.0.8", "172.30.0.13"] };
    expect(await hosts(stale)).toBeNull();
    expect(told).toEqual(["slack"]);
    // A Slack process that reports it covers it.
    expect(
      await hosts({ ...stale, slack: ["172.30.0.9", "172.30.0.13"] }),
    ).toContain("172.30.0.13");
    // With no component told for the names, any report covers, as before.
    const { componentOf: _, ...loose } = base;
    expect(
      await createInstallationHosts({
        ...loose,
        reported: async () => rows(stale),
        lookup: answersOf(taken),
      })(),
    ).toContain("172.30.0.13");
  });

  test("this process's own addresses cover its own component's name and no other", async () => {
    const list = (answers: Record<string, string[]>, self?: string) =>
      createInstallationHosts({
        ...base,
        ...(self === undefined ? {} : { self }),
        reported: async () => rows(reported),
        lookup: answersOf(answers),
      })();
    // The API's name answers with this process: no row is needed.
    expect(await list(names)).toContain("172.30.0.10");
    // Slack's name answers with this process's address: no Slack reported it.
    expect(
      await list({ ...names, slack: ["172.30.0.9", "172.30.0.10"] }),
    ).toBeNull();
    // A process of another component covers the API's name with nothing.
    expect(await list(names, "slack")).toBeNull();
  });

  test("a row that names no component, and a name with no component, cover nothing", async () => {
    const unnamed = async () => [
      { addresses: ["172.30.0.6"], live: true },
      ...rows({ reconciler: ["172.30.0.8"], slack: ["172.30.0.9"] }),
    ];
    expect(
      await createInstallationHosts({
        ...base,
        reported: unnamed,
        lookup: answersOf(names),
      })(),
    ).toBeNull();
    const partial = new Map(base.componentOf);
    partial.delete("slack");
    expect(
      await createInstallationHosts({
        ...base,
        componentOf: partial,
        reported: async () => rows(reported),
        lookup: answersOf(names),
      })(),
    ).toBeNull();
    // All named, the same rows give the list.
    expect(
      await createInstallationHosts({
        ...base,
        reported: async () => rows(reported),
        lookup: answersOf(names),
      })(),
    ).toEqual(
      expect.arrayContaining(["172.30.0.6", "172.30.0.8", "172.30.0.9"]),
    );
  });

  test("a stopped process's row covers nothing, whatever its component", async () => {
    expect(
      await createInstallationHosts({
        ...base,
        reported: async () => [
          ...rows({
            "egress-proxy": ["172.30.0.6"],
            reconciler: ["172.30.0.8"],
          }),
          { component: "slack", addresses: ["172.30.0.9"], live: false },
        ],
        lookup: answersOf(names),
      })(),
    ).toBeNull();
  });
});

describe("the containers that report none are read by the scheduler", () => {
  // An address answers with itself; a name nothing holds has none.
  const answersOf =
    (names: Record<string, string[]>) => async (host: string) => {
      const bare = host.replace(/^\[|\]$/g, "").toLowerCase();
      const answer = names[bare] ?? (/^[0-9a-f:.]+$/.test(bare) ? [bare] : []);
      return answer.map((address) => ({
        address,
        family: address.includes(":") ? 6 : 4,
      }));
    };
  const reporting = ["api", "scheduler"];
  const names = {
    api: ["172.30.0.10"],
    scheduler: ["172.30.0.12"],
    maintenance: ["172.30.0.11"],
  };
  const base = {
    names: [],
    components: ["api", "scheduler", "maintenance", "conversation-runtime?"],
    reporting,
    componentOf: new Map(reporting.map((name) => [name, name])),
    interfaces: () => ["172.30.0.10"],
    lookup: answersOf(names),
    inspected: true,
  };
  const scheduler = {
    component: "scheduler",
    addresses: ["172.30.0.12"],
    live: true,
  };
  const read = (addresses: string[], live = true) => ({
    component: "inspected",
    addresses,
    live,
  });
  // maintenance on a network attached beside the default one, and the
  // conversation runtime on its own network, which the API is not on.
  const THERE = ["172.30.0.11", "10.244.46.11", "172.30.45.3", "fd24:2469::b"];

  test("every address it read is in the list: maintenance's on a network attached beside the default one, the runtime's on its own", async () => {
    const list = await createInstallationHosts({
      ...base,
      reported: async () => [scheduler, read(THERE)],
    })();
    for (const address of ["10.244.46.11", "172.30.45.3", "fd24:2469::b"]) {
      expect(list).toContain(address);
    }
  });

  test("compose, maintenance, the runtime and the object store on networks the API is not on: their addresses there are refused at discovery and registration; a server of the operator's there is not; unread, they were private upstreams", async () => {
    const { components } = await composeShape();
    const env = {
      DATABASE_URL: "postgresql://user:pw@postgres:5432/sessions",
      WORKER_GATEWAY_URL: "http://api:3200",
      AWS_ENDPOINT_URL: "http://localstack:4566",
      EGRESS_PRIVATE_DENY_HOSTS: "api,",
      INSTALLATION_COMPONENT_HOSTS: components,
      INSTALLATION_REPORTING_HOSTS: await composeReporting(),
    };
    const lookup = answersOf({
      postgres: ["172.30.0.5"],
      api: ["172.30.0.10"],
      localstack: ["172.30.0.7"],
      "egress-proxy": ["172.30.0.6"],
      slack: ["172.30.0.9"],
      scheduler: ["172.30.0.12"],
      reconciler: ["172.30.0.8"],
      maintenance: ["172.30.0.11"],
    });
    const componentHosts = componentHostNames(env);
    const own = (inspected: { component: string; addresses: string[] }[]) =>
      createInstallationHosts({
        names: installationHostNames(env),
        components: componentHosts,
        reporting: reportingHostNames(env, componentHosts),
        componentOf: reportingHostComponents(env, componentHosts) ?? new Map(),
        inspected: true,
        reported: async () =>
          [
            { component: "egress-proxy", addresses: ["172.30.0.6"] },
            { component: "slack", addresses: ["172.30.0.9"] },
            { component: "scheduler", addresses: ["172.30.0.12"] },
            { component: "reconciler", addresses: ["172.30.0.8"] },
            ...inspected,
          ].map((row) => ({ ...row, live: true })),
        interfaces: () => ["127.0.0.1", "172.30.0.10"],
        lookup,
      });
    const told = [
      {
        component: "inspected",
        addresses: [
          "172.30.0.5",
          "172.30.0.7",
          "172.30.0.11",
          // maintenance and the object store on an added network.
          "10.244.46.11",
          "10.244.46.7",
          // The conversation runtime on its own network.
          "172.30.45.3",
        ],
      },
    ];
    const check = connectionNetworkCheck(own(told), lookup);
    for (const target of [
      "http://10.244.46.11:3000/mcp",
      "http://10.244.46.7:4566/mcp",
      "http://172.30.45.3:3000/mcp",
      "http://[::ffff:172.30.45.3]:3000/mcp",
    ]) {
      expect([target, await check(target)]).toEqual([
        target,
        { problem: "address_not_allowed" },
      ]);
    }
    expect(await check("http://10.244.46.10:8080/mcp")).toEqual({
      network: "private",
    });
    // The object store's own grant asks without the store, as the API wires
    // it: the address its name answers with is private there, and its
    // address on the added network stays held.
    const hosts = own(told);
    const withoutStore = (watch?: InstallationHostsWatch) =>
      hosts(watch, { except: "localstack" });
    expect(
      await connectionNetworkCheck(
        withoutStore,
        lookup,
      )("http://localstack:4566"),
    ).toEqual({ network: "private" });
    const denied = await withoutStore();
    expect(denied).not.toContain("172.30.0.7");
    expect(denied).toContain("10.244.46.7");
    expect(await check("http://localstack:4566/v1")).toEqual({
      problem: "address_not_allowed",
    });
    // What the scheduler did not read is unknown to the list, as before it
    // read anything.
    const before = connectionNetworkCheck(
      own([{ component: "inspected", addresses: ["172.30.0.11"] }]),
      lookup,
    );
    expect(await before("http://172.30.45.3:3000/mcp")).toEqual({
      network: "private",
    });
  });

  describe("the object store's own ask, where the scheduler reads the store's container", () => {
    // The store's container on the default network and on one attached
    // beside it, with everything else the scheduler read.
    const STORE = "172.30.0.7";
    const rows = [scheduler, read([STORE, "10.244.46.7", ...THERE])];
    const withStore = (
      store: string[],
      reported: {
        component: string;
        addresses: string[];
        live: boolean;
      }[] = rows,
    ) => {
      const lookup = answersOf({
        ...names,
        localstack: store,
        "alias.corp": [STORE],
      });
      const hosts = createInstallationHosts({
        ...base,
        names: ["localstack"],
        lookup,
        reported: async () => reported,
      });
      return {
        hosts,
        // As the API wires them: the store's judgment asks without the
        // store, a connection's or an MCP server's with it.
        store: connectionNetworkCheck(
          (watch) => hosts(watch, { except: "localstack" }),
          lookup,
        ),
        registered: connectionNetworkCheck(hosts, lookup),
      };
    };

    test("the address its name answers with is left out of what was read too, so its grant is judged private; every other ask holds it, and a connection or MCP server there is refused as before", async () => {
      const { hosts, store, registered } = withStore([STORE]);
      const own = await hosts(undefined, { except: "localstack" });
      expect(own).not.toContain(STORE);
      expect(own).not.toContain("localstack");
      expect(await store("http://localstack:4566")).toEqual({
        network: "private",
      });
      // After the store's ask as before it: nothing of it outlives the call.
      const whole = await hosts();
      expect(whole).toContain(STORE);
      expect(whole).toContain("localstack");
      for (const target of [
        "http://localstack:4566/v1",
        "http://localstack:8080/mcp",
        `http://${STORE}:4566/mcp`,
        "http://alias.corp:4566/v1",
      ]) {
        expect([target, await registered(target)]).toEqual([
          target,
          { problem: "address_not_allowed" },
        ]);
      }
    });

    test("nothing else is left out: the rest of what was read, the store's address on another network, and an address another name or a reporting process holds", async () => {
      const { hosts } = withStore([STORE]);
      const own = await hosts(undefined, { except: "localstack" });
      for (const address of ["10.244.46.7", ...THERE]) {
        expect(own).toContain(address);
      }
      // maintenance's name holds the address the store's name answers with.
      const shared = withStore(["172.30.0.11"]);
      expect(await shared.hosts(undefined, { except: "localstack" })).toContain(
        "172.30.0.11",
      );
      expect(await shared.store("http://localstack:4566")).toEqual({
        problem: "address_not_allowed",
      });
      // A scheduler still reporting holds it as its own.
      const reporting = withStore(
        ["172.30.0.12"],
        [scheduler, read(["172.30.0.12", ...THERE])],
      );
      expect(
        await reporting.hosts(undefined, { except: "localstack" }),
      ).toContain("172.30.0.12");
      expect(await reporting.store("http://localstack:4566")).toEqual({
        problem: "address_not_allowed",
      });
    });

    // What is left open: the mark is for the store's one host:port, so this
    // is one port of that container.
    test("a store name that answers with another read container's address leaves that one out alone, and the store's own container stays held", async () => {
      const { hosts, registered } = withStore(["172.30.45.3"]);
      const own = await hosts(undefined, { except: "localstack" });
      expect(own).not.toContain("172.30.45.3");
      for (const address of [STORE, "10.244.46.7", "10.244.46.11"]) {
        expect(own).toContain(address);
      }
      expect(await registered("http://172.30.45.3:3000/mcp")).toEqual({
        problem: "address_not_allowed",
      });
    });

    test("while the hosts cannot be told the store's judgment waits, never refuses: its address read is not known to its own ask, and is to any other", async () => {
      // The scheduler that read them went silent: no list.
      const silent = [scheduler, read([STORE, ...THERE], false)];
      const { hosts, store, registered } = withStore([STORE], silent);
      const known: string[] = [];
      expect(
        await hosts(
          { known: (keys) => known.push(...keys) },
          { except: "localstack" },
        ),
      ).toBeNull();
      expect(known).not.toContain(STORE);
      expect(known).toContain("172.30.45.3");
      expect(await store("http://localstack:4566")).toEqual({
        problem: "installation_hosts_unavailable",
      });
      expect(await registered("http://alias.corp:4566/v1")).toEqual({
        problem: "address_not_allowed",
      });
    });
  });

  test("while no running scheduler reports them there is no list, told once each time; with one there is", async () => {
    let rows = [scheduler];
    let told = 0;
    const hosts = createInstallationHosts({
      ...base,
      reported: async () => rows,
      uninspected: () => {
        told += 1;
      },
    });
    expect(await hosts()).toBeNull();
    expect(await hosts()).toBeNull();
    expect(told).toBe(1);
    rows = [scheduler, read(THERE)];
    expect(await hosts()).toContain("172.30.45.3");
    rows = [scheduler];
    expect(await hosts()).toBeNull();
    expect(told).toBe(2);
  });

  test("a row of a scheduler that stopped or went silent is no report of now: no list, and what it read is known all the same", async () => {
    const known: string[] = [];
    expect(
      await createInstallationHosts({
        ...base,
        reported: async () => [scheduler, read(THERE, false)],
      })({ known: (keys) => known.push(...keys) }),
    ).toBeNull();
    expect(known).toContain("172.30.45.3");
    // Another component's running process is not the one that reads them.
    expect(
      await createInstallationHosts({
        ...base,
        reported: async () => [
          scheduler,
          { component: "reconciler", addresses: THERE, live: true },
        ],
      })(),
    ).toBeNull();
  });

  test("where the deployment has nothing read, nothing is waited on, and such a row only adds", async () => {
    const { inspected: _, ...unread } = base;
    for (const deps of [unread, { ...base, inspected: false }]) {
      const none = await createInstallationHosts({
        ...deps,
        reported: async () => [scheduler],
      })();
      expect(none).not.toBeNull();
      expect(none).not.toContain("172.30.45.3");
      expect(
        await createInstallationHosts({
          ...deps,
          reported: async () => [scheduler, read(THERE)],
        })(),
      ).toContain("172.30.45.3");
    }
  });

  test("what it read stands for no process: an address a reporting name answers with is not covered by it, with the names' components told or not", async () => {
    // The scheduler's name answers with an address only the read holds.
    const lookup = answersOf({
      ...names,
      scheduler: ["172.30.0.12", "172.30.0.13"],
    });
    const rows = [scheduler, read([...THERE, "172.30.0.13"])];
    const { componentOf: _, ...loose } = base;
    for (const deps of [base, loose]) {
      const told: string[] = [];
      expect(
        await createInstallationHosts({
          ...deps,
          lookup,
          reported: async () => rows,
          unreported: (host) => told.push(host),
        })(),
      ).toBeNull();
      expect(told).toEqual(["scheduler"]);
    }
  });

  test("inspectedByDeployment: set by the deployment it is waited on; unset or blank it is not", () => {
    expect(
      inspectedByDeployment({ INSTALLATION_INSPECTED_SERVICES: "maintenance" }),
    ).toBe(true);
    for (const value of [undefined, "", " , "]) {
      expect(
        inspectedByDeployment({ INSTALLATION_INSPECTED_SERVICES: value }),
      ).toBe(false);
    }
  });

  test("compose names the same services to the API and the scheduler: every component that reports nothing and the object store, read from this project alone", async () => {
    const text = await Bun.file(COMPOSE).text();
    const value = /^x-inspected-services: &inspected-services (.*)$/m.exec(
      text,
    )?.[1];
    if (value === undefined) throw new Error("no x-inspected-services");
    // Not a value: no ${…} for an operator to shorten it through.
    expect(value).not.toContain("$");
    const inspected = value.split(",");
    const { components, services } = await composeShape();
    const reports = new Set((await composeReporting()).split(","));
    const silent = components
      .split(",")
      .map((entry) => entry.replace(/\?$/, ""))
      .filter((name) => !reports.has(name));
    expect(silent.length).toBeGreaterThan(0);
    for (const name of silent) expect(inspected).toContain(name);
    expect(inspected).toContain("localstack");
    // Nothing that reports for itself, and nothing this file does not run
    // but the object store an overlay adds.
    for (const name of inspected) {
      expect(reports.has(name)).toBe(false);
      if (name !== "localstack") expect(services).toContain(name);
    }
    const given = (service: string) => {
      const from = text.indexOf(`\n  ${service}:\n`);
      const block = text.slice(from + 1);
      const end = block.slice(1).search(/\n {2}[a-z0-9-]+:\n/);
      return (end < 0 ? block : block.slice(0, end + 1))
        .split("\n")
        .filter((line) => /^ {6}INSTALLATION_INSPECTED_/.test(line))
        .map((line) => line.trim());
    };
    expect(given("api")).toEqual([
      "INSTALLATION_INSPECTED_SERVICES: *inspected-services",
    ]);
    expect(given("scheduler")).toEqual([
      "INSTALLATION_INSPECTED_SERVICES: *inspected-services",
      // The project compose itself names, never one an operator spells.
      ["INSTALLATION_INSPECTED_PROJECT: $", "{COMPOSE_PROJECT_NAME}"].join(""),
    ]);
    expect(
      await Bun.file(
        new URL("../../../../../infra/compose.dev.yml", import.meta.url),
      ).text(),
    ).not.toContain("INSTALLATION_INSPECTED_");
  });
});

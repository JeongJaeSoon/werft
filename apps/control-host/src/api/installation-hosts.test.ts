import { describe, expect, test } from "bun:test";
import { OutboundRefusedError } from "@werft-ai/platform";
import {
  connectionNetworkCheck,
  privateConnectionOutbound,
} from "./connection-network.ts";
import {
  componentHostNames,
  createInstallationHosts,
  installationHostNames,
  MAX_DENIED_HOSTS,
} from "./installation-hosts.ts";
import { createProviderRequest } from "./oidc/provider-http.ts";

const COMPOSE = new URL("../../../../infra/compose.core.yml", import.meta.url);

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
    new URL("../../../../infra/compose.dev.yml", import.meta.url),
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

  test("the interfaces are read on every call", async () => {
    let addresses = ["172.20.0.3"];
    const hosts = createInstallationHosts({
      names: [],
      interfaces: () => addresses,
    });
    expect(await hosts()).toEqual(["172.20.0.3"]);
    addresses = ["172.20.0.9"];
    expect(await hosts()).toEqual(["172.20.0.9"]);
  });

  test("a name that does not resolve leaves no list at all", async () => {
    for (const answers of [
      { postgres: ["172.20.0.2"] },
      { postgres: ["172.20.0.2"], api: [] as string[] },
      { postgres: ["172.20.0.2"], api: ["not-an-address"] },
    ]) {
      const hosts = createInstallationHosts({
        names: ["postgres", "api"],
        interfaces: () => [],
        lookup: answering(answers),
      });
      expect(await hosts()).toBeNull();
    }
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
    const over = createInstallationHosts({
      names: [],
      interfaces: () => many(MAX_DENIED_HOSTS + 1),
    });
    expect(await over()).toBeNull();
  });

  test("a name is asked on every call, and an address it moved off stays denied for five minutes", async () => {
    let clock = 1_000_000;
    let answer = ["172.20.0.3"];
    const asked: string[] = [];
    const hosts = createInstallationHosts({
      names: ["api"],
      interfaces: () => [],
      lookup: async (host) => {
        asked.push(host);
        return answer.map((address) => ({ address, family: 4 }));
      },
      now: () => clock,
    });
    expect(await hosts()).toEqual(["api", "172.20.0.3"]);
    answer = ["172.20.0.8"];
    clock += 1;
    // The replica that answered before is gone from the name's answer, and
    // is still held off.
    expect(await hosts()).toEqual(["api", "172.20.0.3", "172.20.0.8"]);
    expect(asked).toHaveLength(2);
    clock += 5 * 60_000 - 1;
    expect(await hosts()).toEqual(["api", "172.20.0.8"]);
    expect(asked).toHaveLength(3);
  });

  test("each call asks every name itself, and its list holds what any call has learnt", async () => {
    const answers: Array<(addresses: string[] | Error) => void> = [];
    const hosts = createInstallationHosts({
      names: ["api"],
      interfaces: () => [],
      lookup: () =>
        new Promise((resolve, reject) => {
          answers.push((addresses) =>
            addresses instanceof Error
              ? reject(addresses)
              : resolve(addresses.map((address) => ({ address, family: 4 }))),
          );
        }),
    });
    const first = hosts();
    const second = hosts();
    await Bun.sleep(1);
    // Not one question shared: the second call's is asked after it was made.
    expect(answers).toHaveLength(2);
    // The later question answers first, with the address the name moved to.
    answers[1]?.(["172.20.0.9"]);
    expect(await second).toEqual(["api", "172.20.0.9"]);
    // The earlier one answers late with the older address: it is added, and
    // nothing the later one learnt is lost.
    answers[0]?.(["172.20.0.8"]);
    expect(await first).toEqual(["api", "172.20.0.9", "172.20.0.8"]);
  });

  test("a call waiting on a slow name is closed when a later question of another name fails", async () => {
    let store: string[] | Error = ["172.20.0.5"];
    const slow: Array<(addresses: string[]) => void> = [];
    const hosts = createInstallationHosts({
      names: ["store", "db"],
      interfaces: () => [],
      // A clock that reads the same all along: the order of the questions
      // does not come from it.
      now: () => 7,
      lookup: (host) => {
        if (host === "db") {
          return new Promise((resolve) => {
            slow.push((addresses) =>
              resolve(addresses.map((address) => ({ address, family: 4 }))),
            );
          });
        }
        return store instanceof Error
          ? Promise.reject(store)
          : Promise.resolve(store.map((address) => ({ address, family: 4 })));
      },
    });
    const first = hosts();
    await Bun.sleep(1);
    // The store moves and its name cannot be asked for a moment: the call
    // that asked before does not go out on the address it left.
    store = new Error("EAI_AGAIN");
    const second = hosts();
    await Bun.sleep(1);
    for (const answer of slow) answer(["172.20.0.2"]);
    expect(await second).toBeNull();
    expect(await first).toBeNull();
    // Asked again and answered, the list is whole, with both addresses.
    store = ["172.20.0.6"];
    const third = hosts();
    await Bun.sleep(1);
    slow.at(-1)?.(["172.20.0.2"]);
    expect(await third).toEqual([
      "store",
      "db",
      "172.20.0.5",
      "172.20.0.6",
      "172.20.0.2",
    ]);
  });

  test("an address this process took while the names were asked is in the list", async () => {
    let addresses = ["172.20.0.3"];
    let answer: (() => void) | undefined;
    const hosts = createInstallationHosts({
      names: ["db"],
      interfaces: () => addresses,
      lookup: () =>
        new Promise((resolve) => {
          answer = () => resolve([{ address: "172.20.0.2", family: 4 }]);
        }),
    });
    const list = hosts();
    await Bun.sleep(1);
    addresses = ["172.20.0.3", "10.9.0.3"];
    answer?.();
    expect(await list).toEqual(["db", "172.20.0.3", "10.9.0.3", "172.20.0.2"]);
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
    for (const [names, components, answers] of [
      // Asked and not answered: it may be running at an address unknown.
      [[], ["egress-proxy"], { "egress-proxy": new Error("EAI_AGAIN") }],
      // Not implemented is absence only of one that may be left out.
      [[], ["egress-proxy"], { "egress-proxy": notImplemented }],
      [["migrate"], ["migrate?"], { migrate: notImplemented }],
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

  test("a name that stops resolving leaves no list, whatever it answered before", async () => {
    let clock = 0;
    let fail = false;
    const hosts = createInstallationHosts({
      names: ["api"],
      interfaces: () => [],
      lookup: async () => {
        if (fail) throw new Error("EAI_AGAIN");
        return [{ address: "172.20.0.3", family: 4 }];
      },
      now: () => clock,
    });
    expect(await hosts()).toEqual(["api", "172.20.0.3"]);
    fail = true;
    clock += 1;
    expect(await hosts()).toBeNull();
    fail = false;
    expect(await hosts()).toEqual(["api", "172.20.0.3"]);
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

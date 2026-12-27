import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  MONITORING_FAILURE_VALUES,
  type MonitoringTarget,
} from "@werft-ai/contracts";
import {
  fakeReceivers,
  PRIVATE_ADDRESS,
  PUBLIC_ADDRESS,
  partialSuccess,
} from "../testing/monitoring.ts";
import type { Delivery, Receiver } from "./delivery.ts";
import { headersOfLine } from "./destinations.ts";
import { environmentCollector } from "./environment.ts";

const BODY = new Uint8Array([1, 2, 3]);
const newKey = () => randomBytes(12).toString("hex");

const custom = (endpoint: string): MonitoringTarget => ({
  destination: "custom",
  endpoint,
});
const receiver = (
  target: MonitoringTarget,
  given: Partial<Receiver> = {},
): Receiver => ({ target, credential: null, environmentUrl: null, ...given });

const reasonOf = (delivery: Delivery) =>
  delivery.ok ? "ok" : delivery.failure.reason;

function world() {
  return fakeReceivers({
    "otlp-gateway-prod-us-east-0.grafana.net": [PUBLIC_ADDRESS],
    "otlp.us5.datadoghq.com": [PUBLIC_ADDRESS],
    "jp.cloud.langfuse.com": [PUBLIC_ADDRESS],
    "collector.example.com": [PUBLIC_ADDRESS],
    "collector.corp": [PRIVATE_ADDRESS],
  });
}

describe("what each destination is sent", () => {
  test("its own address and its own headers, and no others", async () => {
    const net = world();
    const deliver = net.deliverFrom();
    const value = newKey();
    const sent = async (
      target: MonitoringTarget,
      signal: "logs" | "metrics" | "traces",
      credential: Receiver["credential"] = { value },
    ) => {
      net.received.length = 0;
      expect(
        await deliver(receiver(target, { credential }), signal, BODY),
      ).toEqual({ ok: true });
      const [{ url, headers, body }, ...more] = net.received as [
        (typeof net.received)[number],
      ];
      expect(more).toEqual([]);
      expect(body).toEqual(BODY);
      const { "content-type": type, "user-agent": agent, ...own } = headers;
      expect([type, agent]).toEqual(["application/x-protobuf", "werft"]);
      return [url, own];
    };

    expect(
      await sent(
        {
          destination: "grafana_cloud",
          endpoint: "https://otlp-gateway-prod-us-east-0.grafana.net/otlp",
          instance_id: "123456",
        },
        "metrics",
      ),
    ).toEqual([
      "https://otlp-gateway-prod-us-east-0.grafana.net/otlp/v1/metrics",
      {
        authorization: `Basic ${Buffer.from(`123456:${value}`).toString("base64")}`,
      },
    ]);
    expect(
      await sent({ destination: "datadog", site: "us5.datadoghq.com" }, "logs"),
    ).toEqual([
      "https://otlp.us5.datadoghq.com/v1/logs",
      { "dd-api-key": value },
    ]);
    expect(
      await sent(
        { destination: "langfuse", region: "jp", project_id: "project-1" },
        "traces",
      ),
    ).toEqual([
      "https://jp.cloud.langfuse.com/api/public/otel/v1/traces",
      {
        authorization: `Bearer ${value}`,
        "langfuse-project-id": "project-1",
        "x-langfuse-ingestion-version": "4",
      },
    ]);
    expect(
      await sent(custom("https://collector.example.com/in"), "traces", {
        headers: { "X-Collector-Key": value },
      }),
    ).toEqual([
      "https://collector.example.com/in/v1/traces",
      { "x-collector-key": value },
    ]);
  });
});

describe("[보안] where an address typed in the console may lead", () => {
  const credential = { value: newKey() };

  test("plain http and no credential go to the internal network alone", async () => {
    const net = world();
    const deliver = net.deliverFrom();
    expect(
      await deliver(
        receiver(custom("http://collector.corp:4318")),
        "logs",
        BODY,
      ),
    ).toEqual({ ok: true });
    expect(net.received).toMatchObject([
      {
        url: "http://collector.corp:4318/v1/logs",
        address: PRIVATE_ADDRESS,
      },
    ]);

    net.received.length = 0;
    const open = custom("http://collector.example.com");
    expect(
      reasonOf(await deliver(receiver(open, { credential }), "logs", BODY)),
    ).toBe("https_required");
    const bare = receiver(custom("https://collector.example.com"));
    expect(reasonOf(await deliver(bare, "logs", BODY))).toBe(
      "credential_required",
    );
    expect(net.received).toEqual([]);
  });

  test("a name is judged at each sending: one that moved to a public address is sent nothing", async () => {
    const net = world();
    const deliver = net.deliverFrom();
    const [plain, bare] = [
      receiver(custom("http://collector.corp:4318"), { credential }),
      receiver(custom("https://collector.corp")),
    ];
    for (const one of [plain, bare])
      expect(await deliver(one, "logs", BODY)).toEqual({ ok: true });
    net.names.set("collector.corp", [PUBLIC_ADDRESS]);
    net.received.length = 0;
    expect(reasonOf(await deliver(plain, "logs", BODY))).toBe("https_required");
    expect(reasonOf(await deliver(bare, "logs", BODY))).toBe(
      "credential_required",
    );
    expect(net.received).toEqual([]);
  });

  test("never to a metadata service, link-local, loopback, Werft's own or a name half inside", async () => {
    const net = world();
    const deliver = net.deliverFrom();
    net.own = ["db", "10.20.0.9"];
    const names: Record<string, string[]> = {
      "metadata.corp": ["169.254.169.254"],
      "link.corp": ["169.254.10.1"],
      "loop.corp": ["127.0.0.1"],
      db: ["10.20.0.8"],
      "alias.corp": ["10.20.0.9"],
      "half.corp": [PRIVATE_ADDRESS, PUBLIC_ADDRESS],
    };
    for (const [name, addresses] of Object.entries(names))
      net.names.set(name, addresses);
    for (const host of [
      ...Object.keys(names),
      "169.254.169.254",
      "metadata.google.internal",
      "localhost",
      "[::1]",
    ]) {
      net.names.set("localhost", ["127.0.0.1"]);
      for (const scheme of ["http", "https"]) {
        const to = receiver(custom(`${scheme}://${host}:4318`), {
          credential,
        });
        expect([host, reasonOf(await deliver(to, "traces", BODY))]).toEqual([
          host,
          "address_not_allowed",
        ]);
      }
    }
    expect(net.received).toEqual([]);
  });

  test("a tool in the cloud is sent nothing over plain http or without its key, and nobody is without one that does not open", async () => {
    const net = world();
    const datadog = { destination: "datadog", site: "us5.datadoghq.com" };
    const plain = {
      destination: "grafana_cloud",
      endpoint: "http://collector.corp:4318",
      instance_id: "1",
    };
    const reasons = [];
    for (const to of [
      receiver(plain as MonitoringTarget, { credential }),
      receiver(datadog as MonitoringTarget, { credential: null }),
      receiver(custom("http://collector.corp:4318"), {
        credential: "unreadable",
      }),
    ])
      reasons.push(reasonOf(await net.deliverFrom()(to, "logs", BODY)));
    expect(reasons).toEqual([
      "https_required",
      "credential_required",
      "credential_unreadable",
    ]);
    expect(net.received).toEqual([]);
  });

  test("a tool in the cloud whose name answers an internal address is sent nothing", async () => {
    const net = world();
    net.names.set("otlp.us5.datadoghq.com", [PRIVATE_ADDRESS]);
    const to = receiver(
      { destination: "datadog", site: "us5.datadoghq.com" },
      { credential },
    );
    expect(reasonOf(await net.deliverFrom()(to, "logs", BODY))).toBe(
      "address_not_allowed",
    );
    expect(net.received).toEqual([]);
  });

  test("a redirect is a failure, and where it points is asked nothing", async () => {
    const net = world();
    for (const status of [301, 302, 303, 307, 308]) {
      net.received.length = 0;
      net.answer = () =>
        new Response(null, {
          status,
          headers: { location: "http://collector.corp:4318/v1/logs" },
        });
      for (const endpoint of [
        "https://collector.example.com",
        "http://collector.corp:4318",
      ]) {
        const to = receiver(custom(endpoint), { credential });
        expect(await net.deliverFrom()(to, "logs", BODY)).toMatchObject({
          failure: { reason: "redirected", status },
          again: false,
        });
      }
      expect(net.received).toHaveLength(2);
    }
  });
});

describe("why data did not go", () => {
  const credential = { value: newKey() };
  const to = receiver(custom("https://collector.example.com"), { credential });

  test("every reason there is comes of something, and none carries a word the receiver wrote", async () => {
    const net = world();
    const deliver = net.deliverFrom();
    const said = `refused ${credential.value}`;
    const seen = new Map<string, Delivery>();
    const note = (delivery: Delivery) => seen.set(reasonOf(delivery), delivery);

    for (const status of [400, 401, 404, 413, 429, 500, 302]) {
      net.answer = () => new Response(said, { status });
      note(await deliver(to, "logs", BODY));
    }
    net.answer = () => partialSuccess(2, said);
    note(await deliver(to, "logs", BODY));
    net.answer = () => {
      throw new Error(said);
    };
    note(await deliver(to, "logs", BODY));
    net.answer = () => new Promise(() => {});
    net.timeoutMs = 20;
    note(await deliver(to, "logs", BODY));
    net.timeoutMs = 10_000;
    note(await deliver({ ...to, credential: "unreadable" }, "logs", BODY));
    note(await deliver({ ...to, credential: null }, "logs", BODY));
    for (const endpoint of [
      "http://collector.example.com",
      "https://127.0.0.1",
    ])
      note(
        await deliver(receiver(custom(endpoint), { credential }), "logs", BODY),
      );
    net.own = null;
    note(await deliver(to, "logs", BODY));

    expect([...seen.keys()].sort()).toEqual(
      [...MONITORING_FAILURE_VALUES].sort(),
    );
    expect(JSON.stringify([...seen.values()])).not.toContain(credential.value);
  });

  test("only what OTLP has a sender repeat is sent again, as late as the receiver asks and never past a minute", async () => {
    const net = world();
    const after = async (status: number, wait?: string) => {
      net.answer = () =>
        new Response(null, {
          status,
          headers: wait === undefined ? {} : { "retry-after": wait },
        });
      const delivery = await net.deliverFrom()(to, "logs", BODY);
      return delivery.ok ? null : [delivery.again, delivery.retryAfterMs];
    };
    expect(await after(429, "7")).toEqual([true, 7_000]);
    expect(await after(503, "86400")).toEqual([true, 60_000]);
    expect(await after(502)).toEqual([true, null]);
    expect(await after(504, "soon")).toEqual([true, null]);
    expect(await after(500)).toEqual([false, null]);
    expect(await after(400)).toEqual([false, null]);
    expect(await after(202)).toBeNull();
  });

  test("[데이터] it is said to have taken none only where that is sure, and is asked again where it could not be told", async () => {
    const net = world();
    const said = async () => {
      const delivery = await net.deliverFrom()(to, "metrics", BODY);
      return delivery.ok
        ? null
        : [delivery.failure.reason, delivery.again, delivery.untaken];
    };
    const thrown = (code: string) => () => {
      throw Object.assign(new Error("gone"), { code });
    };
    net.answer = thrown("ECONNREFUSED");
    expect(await said()).toEqual(["unreachable", true, true]);
    net.answer = thrown("ECONNRESET");
    expect(await said()).toEqual(["unreachable", true, false]);

    net.answer = () => new Response(null, { status: 200 });
    net.received.length = 0;
    net.own = null;
    expect(await said()).toEqual(["addresses_pending", true, true]);
    net.own = [new URL((to.target as { endpoint: string }).endpoint).hostname];
    expect(await said()).toEqual(["address_not_allowed", false, true]);
    net.own = [];
    net.names.clear();
    expect(await said()).toEqual(["unreachable", true, true]);
    expect(net.received).toEqual([]);
  });
});

describe("the collector the environment names", () => {
  // Each worked in the release before, when the environment alone said where
  // traces went, and the console's rules would now refuse each.
  const WORKED: Record<string, [endpoint: string, addresses: string[]]> = {
    "a service of the same Compose network": [
      "http://otel-collector:4318",
      ["172.18.0.9"],
    ],
    "the host of Werft's own database": ["http://db:4318", ["172.18.0.2"]],
    loopback: ["http://localhost:4318", ["127.0.0.1"]],
    "plain http at a public name": [
      "http://collector.example.com:4318",
      [PUBLIC_ADDRESS],
    ],
    "a public name with no header": [
      "https://collector.example.com",
      [PUBLIC_ADDRESS],
    ],
  };
  const env = (endpoint: string, more: Record<string, string> = {}) =>
    environmentCollector({
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_ENDPOINT: endpoint,
      ...more,
    });

  for (const [what, [endpoint, addresses]] of Object.entries(WORKED)) {
    test(`${what} is sent traces as before, until the environment or the connection says another`, async () => {
      const net = world();
      net.own = ["db", "172.18.0.2", "otel-collector"];
      net.names.set(new URL(endpoint).hostname, addresses);
      // One that would take what is sent to it.
      net.names.set("elsewhere", [PUBLIC_ADDRESS]);
      const environment = env(endpoint);
      const carried = receiver(custom(endpoint), {
        environmentUrl: environment?.storedUrl ?? null,
      });
      expect(
        await net.deliverFrom(environment)(carried, "traces", BODY),
      ).toEqual({ ok: true });
      expect(net.received).toMatchObject([
        {
          url: `${new URL(endpoint).origin}/v1/traces`,
          address: addresses[0],
        },
      ]);

      net.received.length = 0;
      const refused = [
        // Another signal is the console's to switch on.
        await net.deliverFrom(environment)(carried, "logs", BODY),
        // The variable was taken away, or names another address now.
        await net.deliverFrom(null)(carried, "traces", BODY),
        await net.deliverFrom(env("http://elsewhere:4318"))(
          carried,
          "traces",
          BODY,
        ),
        // Saved again in the console.
        await net.deliverFrom(environment)(
          { ...carried, environmentUrl: null },
          "traces",
          BODY,
        ),
      ];
      expect(refused.map((delivery) => delivery.ok)).toEqual([
        false,
        false,
        false,
        false,
      ]);
      expect(net.received).toEqual([]);
    });
  }

  test("[보안] not even it may be a metadata service or link-local", async () => {
    const net = world();
    net.names.set("collector.corp", ["169.254.10.1"]);
    for (const endpoint of [
      "http://169.254.169.254",
      "http://metadata.google.internal",
      "http://collector.corp:4318",
    ]) {
      const environment = env(endpoint);
      const carried = receiver(custom(endpoint), {
        environmentUrl: environment?.storedUrl ?? null,
      });
      const delivery = await net.deliverFrom(environment)(
        carried,
        "traces",
        BODY,
      );
      expect([endpoint, reasonOf(delivery)]).toEqual([
        endpoint,
        "address_not_allowed",
      ]);
    }
    expect(net.received).toEqual([]);
  });

  test("its tenant header goes with the traces of each workspace, over a shared one of its name, and to no other address", async () => {
    const net = world();
    const environment = env("https://collector.example.com", {
      OTEL_EXPORTER_OTLP_HEADERS: "x-scope-orgid=shared,x-key=k1",
      TRACE_TENANT_HEADER: "X-Scope-OrgID: tenant-{workspace_id}",
      TRACE_INSTALL_TENANT: "install",
    });
    if (environment === null) throw new Error("a collector was named");
    const carried = receiver(custom("https://collector.example.com"), {
      environmentUrl: environment.storedUrl,
    });
    const deliver = net.deliverFrom(environment);
    await deliver(carried, "traces", BODY, "w1");
    await deliver(carried, "traces", BODY);
    // The headers stored with it are sent, not the environment's, unless
    // they do not open.
    await deliver(
      { ...carried, credential: { headers: { "X-Key": "stored" } } },
      "traces",
      BODY,
    );
    await deliver({ ...carried, credential: "unreadable" }, "traces", BODY);
    await deliver(
      {
        ...carried,
        environmentUrl: null,
        credential: { headers: { Authorization: "Bearer typed" } },
      },
      "traces",
      BODY,
      "w1",
    );
    await deliver(
      receiver(custom("https://collector.example.com/elsewhere"), {
        credential: { headers: { Authorization: "Bearer other" } },
      }),
      "traces",
      BODY,
      "w1",
    );
    // It is the traces' alone.
    await deliver(
      { ...carried, credential: { headers: { "X-Key": "stored" } } },
      "logs",
      BODY,
    );
    expect(
      net.received.map(({ headers }) => [
        headers["x-scope-orgid"],
        headers["x-key"],
      ]),
    ).toEqual([
      ["tenant-w1", "k1"],
      ["tenant-install", "k1"],
      ["tenant-install", "stored"],
      ["tenant-install", "k1"],
      // Typed in the console, at the environment's own address.
      ["tenant-w1", undefined],
      [undefined, undefined],
      [undefined, "stored"],
    ]);
  });
});

test("[보안] a typed header may not be one the request itself is made of", () => {
  for (const name of ["Host", "host", "Content-Length", "Transfer-Encoding"])
    expect([name, headersOfLine(`${name}: other.example`)]).toEqual([
      name,
      null,
    ]);
  expect(headersOfLine("X-Key: k")).toEqual({ "X-Key": "k" });
});

import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { createLogger, MemoryLogSink } from "@werft-ai/observability";
import {
  expectRefusal,
  recordingLogger,
} from "../../testing/listener-refusal.ts";
import {
  COMPONENT_ADDRESSES_PATH,
  createComponentAddressHandler,
  routeComponentAddresses,
} from "./component-addresses.ts";

const TOKEN = "fixture";
const logger = createLogger({ sinks: [] });

function handling(record?: () => Promise<boolean>) {
  const recorded: {
    instanceId: string;
    addresses: readonly string[];
    stopped?: true;
  }[] = [];
  const handler = createComponentAddressHandler({
    record:
      record ??
      (async (report) => {
        recorded.push(report);
        return true;
      }),
    logger,
    token: TOKEN,
  });
  const send = (
    body: unknown,
    init: { method?: string; authorization?: string | null } = {},
  ) =>
    handler(
      new Request(`http://api:3100${COMPONENT_ADDRESSES_PATH}`, {
        method: init.method ?? "POST",
        headers: {
          ...(init.authorization === null
            ? {}
            : { authorization: init.authorization ?? `Bearer ${TOKEN}` }),
          "content-type": "application/json",
        },
        ...((init.method ?? "POST") === "POST"
          ? { body: typeof body === "string" ? body : JSON.stringify(body) }
          : {}),
      }),
    );
  return { recorded, send };
}

describe("refusals", () => {
  test("each refusal keeps its status, in the /v1 shape, and its log line names the same request id", async () => {
    const bearer = "addresses-listener-bearer";
    const report = { instance: randomUUID(), addresses: ["172.30.0.6"] };
    const ask = (
      init: { method?: string; bearer?: string; body?: unknown } = {},
      headers: Record<string, string> = {},
    ) =>
      new Request(`http://api:3100${COMPONENT_ADDRESSES_PATH}`, {
        method: init.method ?? "POST",
        headers: {
          authorization: `Bearer ${init.bearer ?? bearer}`,
          "content-type": "application/json",
          ...headers,
        },
        ...((init.method ?? "POST") === "POST"
          ? {
              body:
                typeof init.body === "string"
                  ? init.body
                  : JSON.stringify(init.body ?? report),
            }
          : {}),
      });
    const over = String(64 * 1024 + 1);
    // Each status is the one this listener answered before the `/v1` shape.
    const cases: Array<[number, string, Request, (() => Promise<boolean>)?]> = [
      [405, "BAD_REQUEST", ask({ method: "GET" })],
      [401, "UNAUTHORIZED", ask({ bearer: "another" })],
      [413, "PAYLOAD_TOO_LARGE", ask({}, { "content-length": over })],
      [413, "PAYLOAD_TOO_LARGE", ask({ body: "x".repeat(64 * 1024 + 1) })],
      [400, "BAD_REQUEST", ask({ body: "not json" })],
      [400, "BAD_REQUEST", ask({ body: { instance: "not a uuid" } })],
      [
        503,
        "BACKEND_UNAVAILABLE",
        ask(),
        async () => {
          throw new Error("database away");
        },
      ],
      [409, "ALREADY_EXISTS", ask(), async () => false],
    ];
    for (const [status, code, request, record] of cases) {
      const { logger, records } = recordingLogger();
      const handler = createComponentAddressHandler({
        record: record ?? (async () => true),
        logger,
        token: bearer,
      });
      await expectRefusal(await handler(request), records, status, code);
    }
  });
});

describe("the egress proxy's address reports", () => {
  test("a report under the proxy's bearer is recorded as it came: the instance and every address", async () => {
    const { recorded, send } = handling();
    const instance = randomUUID();
    const response = await send({
      instance,
      addresses: ["172.30.0.6", "10.244.46.3", "fd24:2469::3", "127.0.0.1"],
    });
    expect(response.status).toBe(204);
    expect(recorded).toEqual([
      {
        instanceId: instance,
        addresses: ["172.30.0.6", "10.244.46.3", "fd24:2469::3", "127.0.0.1"],
      },
    ]);
  });

  test("a proxy's last report is recorded as stopped; one that says it is not stopped is no report", async () => {
    const { recorded, send } = handling();
    const instance = randomUUID();
    const addresses = ["172.30.0.6", "10.244.46.3"];
    expect((await send({ instance, addresses, stopped: true })).status).toBe(
      204,
    );
    expect(recorded).toEqual([
      { instanceId: instance, addresses, stopped: true },
    ]);
    for (const stopped of [false, "true", 1, null]) {
      expect((await send({ instance, addresses, stopped })).status).toBe(400);
    }
    expect(recorded).toHaveLength(1);
  });

  test("without the proxy's bearer nothing is recorded", async () => {
    const { recorded, send } = handling();
    const report = { instance: randomUUID(), addresses: ["172.30.0.6"] };
    for (const authorization of [null, "Bearer other", TOKEN, ""]) {
      expect((await send(report, { authorization })).status).toBe(401);
    }
    expect(recorded).toEqual([]);
  });

  test("only a POST of an instance id and addresses is a report", async () => {
    const { recorded, send } = handling();
    const instance = randomUUID();
    expect((await send(null, { method: "GET" })).status).toBe(405);
    for (const body of [
      "not json",
      {},
      { instance },
      { instance: "proxy-1", addresses: [] },
      // A name, a host:port and a CIDR are no address.
      { instance, addresses: ["egress-proxy"] },
      { instance, addresses: ["172.30.0.6:3129"] },
      { instance, addresses: ["10.0.0.0/8"] },
      { instance, addresses: "172.30.0.6" },
      // Nothing else rides in: a report names no component and allows nothing.
      { instance, addresses: ["172.30.0.6"], component: "api" },
      { instance, addresses: ["172.30.0.6"], allow: ["10.0.0.5"] },
      {
        instance,
        addresses: Array.from(
          { length: 1025 },
          (_, index) => `10.9.${index >> 8}.${index & 255}`,
        ),
      },
    ]) {
      expect([body, (await send(body)).status]).toEqual([body, 400]);
    }
    expect((await send("x".repeat(64 * 1024 + 1))).status).toBe(413);
    expect(recorded).toEqual([]);
  });

  test("an instance id that is another component's is a conflict, and a store that is away is a 503", async () => {
    const report = { instance: randomUUID(), addresses: ["172.30.0.6"] };
    expect((await handling(async () => false).send(report)).status).toBe(409);
    expect(
      (
        await handling(async () => {
          throw new Error("database away");
        }).send(report)
      ).status,
    ).toBe(503);
  });

  test("a stop that found no row of the proxy's is a conflict, told as that and not as another component's id", async () => {
    const sink = new MemoryLogSink();
    const handler = createComponentAddressHandler({
      record: async () => false,
      logger: createLogger({ sinks: [sink] }),
      token: TOKEN,
    });
    const send = (body: unknown) =>
      handler(
        new Request(`http://api:3100${COMPONENT_ADDRESSES_PATH}`, {
          method: "POST",
          headers: {
            authorization: `Bearer ${TOKEN}`,
            "content-type": "application/json",
          },
          body: JSON.stringify(body),
        }),
      );
    const report = { instance: randomUUID(), addresses: ["172.30.0.6"] };
    expect((await send({ ...report, stopped: true })).status).toBe(409);
    expect((await send(report)).status).toBe(409);
    // Each refusal's own line, with its request id, follows the warning.
    const warned = sink.records.filter((record) => record.level === "warn");
    expect(warned).toHaveLength(2);
    expect(JSON.stringify(warned[0])).toContain(
      "Component stop for an instance id with no row of the proxy's",
    );
    expect(JSON.stringify(warned[1])).toContain(
      "Component address report under another component's instance id",
    );
  });

  test("the instance id comes back in no answer and goes into no log line", async () => {
    const sink = new MemoryLogSink();
    const outcomes: Array<
      (report: { instanceId: string }) => Promise<boolean>
    > = [
      async () => true,
      async () => false,
      // As a failed query tells it: with the parameters it was given.
      async (report) => {
        throw new Error(`Failed query: insert … params: ${report.instanceId}`);
      },
    ];
    for (const record of outcomes) {
      const instance = randomUUID();
      const handler = createComponentAddressHandler({
        record,
        logger: createLogger({ sinks: [sink] }),
        token: TOKEN,
      });
      const send = (body: unknown, authorization = `Bearer ${TOKEN}`) =>
        handler(
          new Request(`http://api:3100${COMPONENT_ADDRESSES_PATH}`, {
            method: "POST",
            headers: { authorization, "content-type": "application/json" },
            body: JSON.stringify(body),
          }),
        );
      for (const response of [
        await send({ instance, addresses: ["172.30.0.6"] }),
        await send({ instance, addresses: ["not-an-address"] }),
        await send({ instance, addresses: ["172.30.0.6"] }, "Bearer other"),
      ]) {
        expect(await response.text()).not.toContain(instance);
        expect(JSON.stringify([...response.headers])).not.toContain(instance);
      }
      expect(JSON.stringify(sink.records)).not.toContain(instance);
    }
    // The refusals above were logged, so the sink was the one written to.
    expect(sink.records.length).toBeGreaterThan(0);
  });

  test("the path is taken off the front of the authorizer's listener, and no other", async () => {
    const route = routeComponentAddresses(
      async () => new Response("addresses"),
      async () => new Response("authorizer"),
    );
    const to = async (path: string) =>
      (await route(new Request(`http://api:3100${path}`))).text();
    expect(await to("/component-addresses")).toBe("addresses");
    expect(await to("/component-addresses?x=1")).toBe("addresses");
    expect(await to("/authorize")).toBe("authorizer");
    expect(await to("/component-addresses/x")).toBe("authorizer");
  });
});

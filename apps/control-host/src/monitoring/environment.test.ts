import { expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { recordingLogger } from "../testing/listener-refusal.ts";
import {
  carryOverEnvironmentCollector,
  environmentCollector,
  environmentTarget,
} from "./environment.ts";

type Carry = Parameters<typeof carryOverEnvironmentCollector>[0]["store"];

const password = randomBytes(8).toString("hex");
const token = randomBytes(8).toString("hex");
const ENV = {
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://otel-collector:4318/",
  OTEL_EXPORTER_OTLP_HEADERS: `x-key=${token}`,
};

function carrying(
  outcomes: Awaited<ReturnType<Carry["carry"]>>[] | Error,
  given: { env?: Record<string, string>; canStoreSecrets?: boolean } = {},
) {
  const asked: Parameters<Carry["carry"]>[0][] = [];
  let carried = 0;
  const { logger, records } = recordingLogger();
  const run = carryOverEnvironmentCollector({
    environment: environmentCollector(given.env ?? ENV),
    store: {
      carry: async (environment) => {
        asked.push(environment);
        if (outcomes instanceof Error) throw outcomes;
        return outcomes.shift() ?? "had_one";
      },
    },
    canStoreSecrets: given.canStoreSecrets ?? true,
    carried: async () => {
      carried += 1;
    },
    logger,
    retryMs: 5,
  });
  return { run, asked, records, carried: () => carried };
}

test("a collector nobody named is none, and a value it cannot be read from still stops the process", () => {
  expect(environmentCollector({})).toBeNull();
  expect(environmentCollector({ OTEL_TRACES_EXPORTER: "none" })).toBeNull();
  expect(() =>
    environmentCollector({ OTEL_TRACES_EXPORTER: "otlp" }),
  ).toThrow();
});

test("[보안] the address stored and shown holds nothing the environment put in it as a secret", () => {
  const collector = environmentCollector({
    OTEL_TRACES_EXPORTER: "otlp",
    OTEL_EXPORTER_OTLP_TRACES_ENDPOINT: `https://user:${password}@collector.example.com/in/v1/traces?token=${token}`,
    // Of the request's own making: never the environment's to set.
    OTEL_EXPORTER_OTLP_HEADERS: "content-type=text/plain,x-key=k1",
  });
  if (collector === null) throw new Error("a collector was named");
  expect(collector.storedUrl).toBe(
    "https://collector.example.com/in/v1/traces",
  );
  expect(environmentTarget(collector)).toEqual({
    destination: "custom",
    endpoint: "https://collector.example.com/in",
  });
  // Sent all the same, as before.
  expect(collector.url).toBe(
    `https://collector.example.com/in/v1/traces?token=${token}`,
  );
  expect(Object.keys(collector.headers).sort()).toEqual([
    "authorization",
    "x-key",
  ]);
});

test("it is carried over with its headers, once it can be: a new installation has no workspace yet", async () => {
  const { run, asked, records, carried } = carrying([
    "no_workspace",
    "no_workspace",
    "carried",
  ]);
  await run;
  await Bun.sleep(60);
  expect(asked).toHaveLength(3);
  expect(asked[0]).toEqual({
    target: { destination: "custom", endpoint: "http://otel-collector:4318" },
    url: "http://otel-collector:4318/v1/traces",
    headers: { "x-key": token },
  });
  expect(carried()).toBe(1);
  expect(JSON.stringify(records)).not.toContain(token);
});

test("one there ever was is not carried over again, and says nothing", async () => {
  const { run, asked, records, carried } = carrying(["had_one"]);
  await run;
  await Bun.sleep(30);
  expect([asked.length, carried(), records]).toEqual([1, 0, []]);
});

test("without a master key its headers stay in the environment, and are not asked to be stored", async () => {
  const { run, asked } = carrying(["carried"], { canStoreSecrets: false });
  await run;
  expect(asked[0]?.headers).toBeNull();
});

test("a database that is away is asked again, and stops nothing", async () => {
  const { run, asked, records } = carrying(new Error("the database is away"));
  await run;
  await Bun.sleep(30);
  expect(asked.length).toBeGreaterThan(1);
  expect(records[0]).toMatchObject({
    level: "warn",
    event: "monitoring.carry_failed",
  });
});

import { afterEach, describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import {
  createLogger,
  imageVersion,
  MemoryLogSink,
  setLogIdentity,
  turnTraceId,
} from "@werft-ai/observability";
import { LOG_LEVELS, logError } from "@werft-ai/system/log-record";
import { LOG_IDS, type LogIdName } from "@werft-ai/system/wire-values";
import { Glob } from "bun";

import { LOG_SERVICES } from "../apps/control-host/src/role-start.ts";
import {
  createProxyLogger,
  PROXY_SERVICE,
} from "../apps/egress-proxy/src/logger.ts";
import {
  CONVERSATION_RUNTIME_SERVICE,
  createConsoleLogger,
  WORKER_SERVICE,
} from "../apps/worker/src/console-logger.ts";
import { MIGRATE_SERVICE } from "../packages/db/src/app-role.ts";
import { DATADOG_OVERLAY, servicesOf } from "./compose-layers.ts";

/** Every process's `service`, as each entry point names it. */
const SERVICES: Record<string, string> = {
  api: "werft-api",
  metrics: "werft-metrics",
  scheduler: "werft-scheduler",
  reconciler: "werft-reconciler",
  slack: "werft-slack",
  cli: "werft-cli",
  worker: "werft-worker",
  "conversation-runtime": "werft-conversation-runtime",
  "egress-proxy": "werft-egress-proxy",
  migrate: "werft-migrate",
};

const ROOT = join(import.meta.dir, "..");

/** Each call of a logger in `source`, from its name to its closing bracket. */
function logCallsIn(source: string): string[] {
  return [
    ...source.matchAll(/\blogger\??\.(?:debug|info|warn|error|withContext)\(/g),
  ].map(({ 0: head, index }) => {
    let end = index + head.length;
    for (let depth = 1; depth > 0 && end < source.length; end += 1) {
      if (source[end] === "(") depth += 1;
      else if (source[end] === ")") depth -= 1;
    }
    return source.slice(index, end);
  });
}

afterEach(() => setLogIdentity(undefined));

/** One warn line from each of the three loggers, from the same facts. */
function threeLines(identity: { service?: string; version?: string } = {}) {
  const sink = new MemoryLogSink();
  if (identity.service !== undefined) {
    setLogIdentity({ service: identity.service, version: identity.version });
  }
  createLogger({ sinks: [sink] }).warn("Checkpoint capture failed", {
    event: "worker.checkpoint.failed",
    stage: "finalize",
    duration_ms: 812,
  });
  const platform = JSON.parse(JSON.stringify(sink.records[0]));

  let worker: Record<string, unknown> = {};
  createConsoleLogger({
    ...identity,
    write: (line) => {
      worker = JSON.parse(line);
    },
  }).warn("worker.checkpoint.failed", {
    message: "Checkpoint capture failed",
    stage: "finalize",
    duration_ms: 812,
  });

  let proxy: Record<string, unknown> = {};
  createProxyLogger(
    "info",
    (line) => {
      proxy = JSON.parse(line);
    },
    identity,
  ).warn("Checkpoint capture failed", {
    event: "worker.checkpoint.failed",
    stage: "finalize",
    duration_ms: 812,
  });
  return { platform, worker, proxy };
}

describe("one log record shape for every process", () => {
  test("the worker and the proxy write the platform logger's keys, in its order", () => {
    const { platform, worker, proxy } = threeLines();
    const without = ({ timestamp: _, ...rest }: Record<string, unknown>) =>
      rest;

    expect(Object.keys(platform)).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "fields",
    ]);
    expect(without(worker)).toEqual(without(platform));
    expect(without(proxy)).toEqual(without(platform));
    expect(Object.keys(worker)).toEqual(Object.keys(platform));
    expect(Object.keys(proxy)).toEqual(Object.keys(platform));
  });

  test("service and version follow the level when a process names them", () => {
    const { platform, worker, proxy } = threeLines({
      service: "werft-test",
      version: "v9.9.9",
    });

    for (const line of [platform, worker, proxy]) {
      expect(Object.keys(line)).toEqual([
        "timestamp",
        "level",
        "service",
        "version",
        "event",
        "message",
        "fields",
      ]);
      expect(line).toMatchObject({ service: "werft-test", version: "v9.9.9" });
    }
  });

  test("the platform logger names the process on every line once it is named, loggers made before included", () => {
    const sink = new MemoryLogSink();
    const early = createLogger({ sinks: [sink] });
    early.info("before");
    setLogIdentity({ service: "werft-api", version: "v1.2.3" });
    early.info("after");
    setLogIdentity(undefined);
    early.info("forgotten");

    expect(sink.records.map((record) => Object.keys(record))).toEqual([
      ["timestamp", "level", "message"],
      ["timestamp", "level", "service", "version", "message"],
      ["timestamp", "level", "message"],
    ]);
    expect(sink.records[1]).toMatchObject({
      service: "werft-api",
      version: "v1.2.3",
    });
  });

  test("a process that names no version carries the image's, or a local build's", () => {
    const saved = process.env.WERFT_VERSION;
    const sink = new MemoryLogSink();
    const logger = createLogger({ sinks: [sink] });
    try {
      process.env.WERFT_VERSION = " v0.9.0 ";
      setLogIdentity({ service: "werft-scheduler" });
      logger.info("built");
      process.env.WERFT_VERSION = "";
      setLogIdentity({ service: "werft-scheduler" });
      logger.info("local");
    } finally {
      if (saved === undefined) delete process.env.WERFT_VERSION;
      else process.env.WERFT_VERSION = saved;
    }

    expect(
      sink.records.map(({ service, version }) => [service, version]),
    ).toEqual([
      ["werft-scheduler", "v0.9.0"],
      ["werft-scheduler", "0.0.0-unknown"],
    ]);
  });

  test("each entry point names its own werft- service", () => {
    expect<Record<string, string>>({
      ...LOG_SERVICES,
      worker: WORKER_SERVICE,
      "conversation-runtime": CONVERSATION_RUNTIME_SERVICE,
      "egress-proxy": PROXY_SERVICE,
      migrate: MIGRATE_SERVICE,
    }).toEqual(SERVICES);
  });

  test("an Error becomes the same error key between the identity keys and fields", () => {
    const failure = () => Object.assign(new Error("boom"), { code: "E_BOOM" });
    let worker: Record<string, unknown> = {};
    createConsoleLogger({
      write: (line) => {
        worker = JSON.parse(line);
      },
    }).error("worker.failed", { error: failure(), session_id: "ses_1", n: 1 });
    let proxy: Record<string, unknown> = {};
    createProxyLogger("info", (line) => {
      proxy = JSON.parse(line);
    }).error("worker.failed", { error: failure(), n: 1 });

    const expected = { kind: "Error", message: "boom", source_code: "E_BOOM" };
    expect(worker.error).toEqual(expected);
    expect(proxy.error).toEqual(expected);
    expect(Object.keys(worker)).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "session_id",
      "error",
      "fields",
    ]);
    expect(Object.keys(proxy)).toEqual([
      "timestamp",
      "level",
      "message",
      "error",
      "fields",
    ]);
  });

  test("the same identity keys and Error give every logger the same record", () => {
    const facts = () => ({
      session_id: "ses_1",
      turn_id: 3,
      attempt_id: "att_1",
      workspace_id: "ws_1",
      request_id: "req_1",
      error: Object.assign(new TypeError("boom"), { code: "E_BOOM" }),
      stage: "finalize",
    });
    const sink = new MemoryLogSink();
    createLogger({ sinks: [sink] }).error("Checkpoint capture failed", {
      event: "worker.checkpoint.failed",
      ...facts(),
    });
    const platform = JSON.parse(JSON.stringify(sink.records[0]));
    let worker: Record<string, unknown> = {};
    createConsoleLogger({
      write: (line) => {
        worker = JSON.parse(line);
      },
    }).error("worker.checkpoint.failed", {
      message: "Checkpoint capture failed",
      ...facts(),
    });
    let proxy: Record<string, unknown> = {};
    createProxyLogger("info", (line) => {
      proxy = JSON.parse(line);
    }).error("Checkpoint capture failed", {
      event: "worker.checkpoint.failed",
      ...facts(),
    });
    const without = ({ timestamp: _, ...rest }: Record<string, unknown>) =>
      rest;

    expect(Object.keys(platform)).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "request_id",
      "session_id",
      "turn_id",
      "attempt_id",
      "workspace_id",
      "trace_id",
      "error",
      "fields",
    ]);
    expect(platform).toMatchObject({
      turn_id: "3",
      // No span is active, so it is the turn's own trace.
      trace_id: turnTraceId("ses_1", 3),
      error: { kind: "TypeError", message: "boom", source_code: "E_BOOM" },
      fields: { stage: "finalize" },
    });
    expect(without(worker)).toEqual(without(platform));
    expect(without(proxy)).toEqual(without(platform));
    expect(Object.keys(worker)).toEqual(Object.keys(platform));
    expect(Object.keys(proxy)).toEqual(Object.keys(platform));
  });

  test("every logger lifts the ids LOG_IDS names, in its order, and leaves any other under fields", () => {
    const ids = Object.fromEntries(LOG_IDS.map((name, at) => [name, `n${at}`]));
    const others = { input_id: "in_1", conversation_id: "c_1", turnId: 3 };
    const sink = new MemoryLogSink();
    createLogger({ sinks: [sink] }).info("probe", { ...others, ...ids });
    const lines: Record<string, unknown>[] = [
      JSON.parse(JSON.stringify(sink.records[0])),
    ];
    const write = (line: string) => lines.push(JSON.parse(line));
    createConsoleLogger({ write }).info("probe", { ...others, ...ids });
    createProxyLogger("info", write).info("probe", { ...others, ...ids });

    expect(lines).toHaveLength(3);
    for (const line of lines) {
      expect(line).toMatchObject({
        ...ids,
        // Its name says "token", so a call's own value is masked.
        runtime_token_id: expect.any(String),
        fields: others,
      });
      expect(
        Object.keys(line).filter(
          (key) =>
            !["timestamp", "level", "event", "message", "fields"].includes(key),
        ),
      ).toEqual([...LOG_IDS]);
    }
  });

  test("a log call names an HTTP request's number and a session's turn only: an approval, an MCP call and a conversation's turn have their own names", async () => {
    const misnamed: string[] = [];
    for await (const path of new Glob("{apps,packages}/*/src/**/*.ts").scan(
      ROOT,
    )) {
      if (/\.test\.ts$|\/testing\//.test(path)) continue;
      const source = await Bun.file(join(ROOT, path)).text();
      // A folder whose turns are conversation turns.
      const conversations = /\/conversations?\//.test(path);
      for (const call of logCallsIn(source)) {
        const wrong =
          /\brequest_id: (?!requestId\b|input\.requestId\b)/.test(call) ||
          (conversations && /\bturn_id:/.test(call));
        if (wrong) misnamed.push(`${path}: ${call.slice(0, 80)}`);
      }
    }
    expect(misnamed).toEqual([]);
  });

  test("the scan of log calls sees a wrong name, and not one beside the call", () => {
    const [call, ...rest] = logCallsIn(
      'send({ request_id: a.id }); deps.logger?.warn("x (y)", {\n request_id: allow.requestId,\n}); reply({ turn_id: 1 });',
    );
    expect(call).toContain("request_id: allow.requestId");
    expect(call).not.toContain("turn_id: 1");
    expect(rest).toEqual([]);
  });

  test("the image's version, and a local build's", () => {
    expect(imageVersion({ WERFT_VERSION: " v0.9.0 " })).toBe("v0.9.0");
    expect(imageVersion({ WERFT_VERSION: "" })).toBe("0.0.0-unknown");
    expect(imageVersion({})).toBe("0.0.0-unknown");
  });
});

describe("the Datadog definitions read the record the loggers write", () => {
  const definition = (name: string) =>
    JSON.parse(
      readFileSync(
        join(import.meta.dir, "../infra/datadog/definitions", name),
        "utf8",
      ),
    );
  // A workspace is one of few, and a runtime token's id is one of its seats'.
  const MANY = [
    "session_id",
    "turn_id",
    "conversation_turn_id",
    "attempt_id",
    "exchange_id",
    "request_id",
  ] as const satisfies readonly LogIdName[];

  test("the ids of many values are kept out of facets at the top, never under fields", () => {
    const excluded: string[] =
      definition("log-facets.json").excluded_high_cardinality_attributes;

    for (const key of MANY) {
      expect(excluded).toContain(`@${key}`);
      expect(excluded).not.toContain(`@fields.${key}`);
    }
    expect(excluded).toContain("@trace_id");
  });

  test("the labels, checks and monitors name the services the loggers write, and the pipeline takes them all", () => {
    const names: string[] = Object.values(SERVICES);
    const overlay = servicesOf(DATADOG_OVERLAY) as Record<
      string,
      { labels?: Record<string, string> }
    >;
    const labelled = Object.entries(overlay).flatMap(([compose, service]) => {
      const logs = service.labels?.["com.datadoghq.ad.logs"];
      if (logs === undefined) return [];
      const [config] = JSON.parse(logs) as {
        source: string;
        service: string;
      }[];
      return [
        {
          compose,
          logs: config?.service,
          tag: service.labels?.["com.datadoghq.tags.service"],
        },
      ];
    });
    expect(labelled).toEqual([
      { compose: "api", logs: "werft-api", tag: "werft-api" },
      { compose: "scheduler", logs: "werft-scheduler", tag: "werft-scheduler" },
      {
        compose: "reconciler",
        logs: "werft-reconciler",
        tag: "werft-reconciler",
      },
      {
        compose: "egress-proxy",
        logs: "werft-egress-proxy",
        tag: "werft-egress-proxy",
      },
    ]);

    const check = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../infra/datadog/conf.d/http_check.d/conf.yaml"),
        "utf8",
      ),
    ) as { instances: { tags: string[] }[] };
    const tagged = [
      ...check.instances.flatMap(({ tags }) => tags),
      ...definition("monitors.json").requests.flatMap(
        ({ tags }: { tags: string[] }) => tags,
      ),
    ]
      .filter((tag) => tag.startsWith("service:"))
      .map((tag) => tag.slice("service:".length));
    expect(tagged.length).toBeGreaterThan(0);
    // The host's disk and inode monitors watch the daemon, no Werft process.
    expect(
      tagged.filter(
        (service) => !names.includes(service) && service !== "docker",
      ),
    ).toEqual([]);

    expect(definition("log-pipeline.json").requests[0].filter.query).toBe(
      "source:werft OR service:werft-*",
    );
    expect(names.filter((name) => !name.startsWith("werft-"))).toEqual([]);
  });

  test("the error kind is a facet, and the pipeline's sample is a record in the loggers' order", () => {
    const facets: { path: string }[] = definition("log-facets.json").facets;
    expect(facets.map(({ path }) => path)).toEqual(
      expect.arrayContaining([
        "@error.code",
        "@error.kind",
        "@error.source_code",
      ]),
    );

    const [sample] =
      definition("log-pipeline.json").requests[0].processors[0].samples;
    const order = [
      "timestamp",
      "level",
      "service",
      "version",
      "event",
      "message",
      ...LOG_IDS,
      "trace_id",
      "span_id",
      "error",
      "fields",
    ];
    const keys = Object.keys(JSON.parse(sample));
    expect(keys).toEqual(order.filter((key) => keys.includes(key)));
    expect(keys.every((key) => order.includes(key))).toBe(true);
  });
});

describe("the operator's pages say what the loggers write", () => {
  const page = (name: string, language: string) =>
    readFileSync(
      join(
        import.meta.dir,
        "../apps/docs/content/docs/run-server/self-hosting",
        `${name}${language}.mdx`,
      ),
      "utf8",
    );

  test.each(["", ".en", ".ja"])(
    "each level, each key of an error and each id on top is on the page%s",
    (language) => {
      const observability = page("observability", language);
      for (const level of LOG_LEVELS) {
        expect(observability).toContain(`| \`${level}\` |`);
      }
      const { stack, ...shown } = logError(
        Object.assign(new Error("x", { cause: new Error("y") }), {
          code: "PROVIDER_BUSY",
          category: "outside",
          retryable: true,
          source: "model",
          sourceCode: "overloaded_error",
        }),
        true,
      );
      expect(stack).toBeString();
      expect(Object.keys(shown)).toHaveLength(8);
      for (const key of [...Object.keys(shown), "error.stack"]) {
        expect(observability).toContain(`\`${key}\``);
      }
      for (const id of LOG_IDS) {
        expect(observability).toContain(`\`${id}\``);
        for (const text of [observability, page("incident-response", language)])
          expect(text).not.toContain(`fields.${id}`);
      }
    },
  );
});

describe("the worker's line", () => {
  function written() {
    const lines: Array<Record<string, unknown>> = [];
    const logger = createConsoleLogger({
      level: "debug",
      write: (line) => lines.push(JSON.parse(line)),
    });
    return { lines, logger };
  }

  test("keeps the identity keys on top, the turn as text, and the rest under fields", () => {
    const { lines, logger } = written();

    logger.info("turn.started", {
      session_id: "ses_1",
      turn_id: 3,
      attempt_id: "att_1",
      input_id: "inp_1",
    });

    expect(lines[0]).toMatchObject({
      event: "turn.started",
      message: "turn.started",
      session_id: "ses_1",
      turn_id: "3",
      attempt_id: "att_1",
      fields: { input_id: "inp_1" },
    });
    expect(Object.keys(lines[0] ?? {})).toEqual([
      "timestamp",
      "level",
      "event",
      "message",
      "session_id",
      "turn_id",
      "attempt_id",
      "trace_id",
      "fields",
    ]);
  });

  test("a field named like a record key stays under fields and cannot replace it", () => {
    const { lines, logger } = written();

    logger.warn("worker.probe", {
      level: "debug",
      timestamp: "never",
      status: "completed",
      host: "fake-git",
    });

    expect(lines[0]).toMatchObject({
      level: "warn",
      event: "worker.probe",
      fields: {
        level: "debug",
        timestamp: "never",
        status: "completed",
        host: "fake-git",
      },
    });
    expect(lines[0]?.status).toBeUndefined();
    expect(lines[0]?.host).toBeUndefined();
  });

  test("a message that is not text stays under fields", () => {
    const { lines, logger } = written();

    logger.info("worker.probe", { message: { parts: 2 } });

    expect(lines[0]).toMatchObject({
      message: "worker.probe",
      fields: { message: { parts: 2 } },
    });
  });

  test("writes debug lines when LOG_LEVEL asks for them", () => {
    const { lines, logger } = written();

    logger.debug("worker.detail");

    expect(lines).toEqual([
      expect.objectContaining({ level: "debug", event: "worker.detail" }),
    ]);
    expect(lines[0]?.fields).toBeUndefined();
  });
});

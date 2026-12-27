import { afterEach, describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { createLogger, MemoryLogSink } from "../index.ts";
import {
  parseCollectorSettings,
  parseTracingSettings,
  type SamplerKind,
} from "./config.ts";
import { createTelemetryPolicy } from "./telemetry-policy.ts";
import { sampleByTraceId } from "./tracer.ts";

const ON = {
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
  TRACE_INGEST_URL: "http://api.internal:4319",
};

const settings = (extra: Record<string, string> = {}) =>
  parseTracingSettings({ ...ON, ...extra });

function collector(extra: Record<string, string> = {}) {
  const parsed = parseCollectorSettings({ ...ON, ...extra });
  if (parsed === undefined) throw new Error("a collector should be named");
  return parsed;
}

const dirs: string[] = [];
afterEach(() => {
  for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true });
});

function headersFile(content: string, mode = 0o600) {
  const dir = mkdtempSync(join(tmpdir(), "trace-headers-"));
  dirs.push(dir);
  const path = join(dir, "headers.json");
  writeFileSync(path, content);
  chmodSync(path, mode);
  return path;
}

describe("sampler keys", () => {
  test("default to always_on with ratio 1.0", () => {
    expect(settings().sampler).toEqual({ kind: "always_on", ratio: 1 });
    expect(settings({ OTEL_TRACES_SAMPLER: "traceidratio" }).sampler).toEqual({
      kind: "traceidratio",
      ratio: 1,
    });
  });

  test("accept only the three kinds and a 0..1 ratio", () => {
    const kinds: SamplerKind[] = ["always_on", "always_off", "traceidratio"];
    for (const kind of kinds) {
      expect(settings({ OTEL_TRACES_SAMPLER: kind }).sampler.kind).toBe(kind);
    }
    for (const kind of [
      "parentbased_always_on",
      "jaeger_remote",
      "ALWAYS_ON",
    ]) {
      expect(() => settings({ OTEL_TRACES_SAMPLER: kind })).toThrow(
        "OTEL_TRACES_SAMPLER",
      );
    }
    for (const arg of ["-0.1", "1.5", "abc"]) {
      expect(() =>
        settings({
          OTEL_TRACES_SAMPLER: "traceidratio",
          OTEL_TRACES_SAMPLER_ARG: arg,
        }),
      ).toThrow("OTEL_TRACES_SAMPLER_ARG");
    }
    expect(
      settings({
        OTEL_TRACES_SAMPLER: "traceidratio",
        OTEL_TRACES_SAMPLER_ARG: "0.25",
      }).sampler.ratio,
    ).toBe(0.25);
  });

  test("traceidratio reads the low 8 bytes against floor(ratio * 2^64)", () => {
    const high = "ffffffffffffffff";
    // Only the low 8 bytes decide: the high half is ignored.
    expect(sampleByTraceId(`${high}0000000000000000`, 0.5)).toBe(true);
    expect(sampleByTraceId(`0000000000000000${high}`, 0.5)).toBe(false);
    // 0x8000000000000000 is exactly floor(0.5 * 2^64): not below it.
    expect(sampleByTraceId("00000000000000008000000000000000", 0.5)).toBe(
      false,
    );
    expect(sampleByTraceId("00000000000000007fffffffffffffff", 0.5)).toBe(true);
    // Two fixed vectors.
    expect(sampleByTraceId("0".repeat(32), 0.5)).toBe(true);
    expect(sampleByTraceId("f".repeat(32), 0.5)).toBe(false);
  });
});

// The keys migrate carried into the installation settings.
const MOVED = {
  TRACE_CONTENT_MODE: "partial",
  TRACE_CONTENT_MAX_BYTES: "1e3",
  TRACE_INGEST_MAX_REQUEST_BYTES: "-4",
  TRACE_INGEST_MAX_BYTES_PER_MIN: "0",
  TRACE_MAX_BYTES_PER_TRACE: "-1",
};

describe("listener keys", () => {
  test("an installation that sets none gets the documented defaults, whether or not it names a collector", () => {
    expect(settings().ingest).toEqual({
      url: "http://api.internal:4319",
      port: 4319,
      fencedGraceSec: 300,
    });
    expect(parseTracingSettings({}).ingest).toEqual({
      url: undefined,
      port: 4319,
      fencedGraceSec: 300,
    });
  });

  test("the content and ingest size keys are read here no more, whatever they hold", () => {
    expect(settings(MOVED)).toEqual(settings());
  });

  test("a bad value stops startup and names its key", () => {
    const bad: [string, string][] = [
      ["TRACE_INGEST_PORT", "70000"],
      ["TRACE_INGEST_PORT", "abc"],
      ["TRACE_INGEST_URL", "ftp://api:4319"],
      ["TRACE_INGEST_URL", "not a url"],
    ];
    for (const [key, value] of bad) {
      expect(() => settings({ [key]: value })).toThrow(key);
    }
  });

  test("a protocol other than http/protobuf is refused", () => {
    expect(() => collector({ OTEL_EXPORTER_OTLP_PROTOCOL: "grpc" })).toThrow(
      "OTEL_EXPORTER_OTLP_PROTOCOL",
    );
  });
});

describe("claim telemetry", () => {
  const SAMPLED = {
    OTEL_TRACES_SAMPLER: "traceidratio",
    OTEL_TRACES_SAMPLER_ARG: "0.1",
  };

  test("a worker is told to send while logs or traces go somewhere, asked at each claim, and never to send a word", async () => {
    const wanted = { logs: false, traces: false };
    const policy = createTelemetryPolicy(
      settings({ ...SAMPLED, TRACE_CONTENT_MODE: "full" }),
      (signal) => wanted[signal],
    );
    expect(await policy.claim()).toEqual({ enabled: false });
    expect(await policy.contentMode()).toBeUndefined();

    wanted.traces = true;
    const on = {
      enabled: true,
      ingest_url: "http://api.internal:4319",
      content_mode: "metadata",
      content_max_bytes: 1,
    } as const;
    expect(await policy.claim()).toEqual({
      ...on,
      sampler: "traceidratio",
      sampler_arg: 0.1,
    });
    expect(await policy.contentMode()).toBe("metadata");

    // Its lines alone are wanted: it draws no span.
    wanted.traces = false;
    wanted.logs = true;
    expect(await policy.claim()).toEqual({
      ...on,
      sampler: "always_off",
      sampler_arg: 0,
    });
    expect(await policy.contentMode()).toBe("metadata");
  });

  test("with no address of the listener a worker has nowhere to send", async () => {
    const policy = createTelemetryPolicy(parseTracingSettings({}), () => true);
    expect(await policy.claim()).toEqual({ enabled: false });
    expect(await policy.contentMode()).toBeUndefined();
  });
});

describe("tenant headers file", () => {
  test("adds per-workspace headers that win a shared name over TRACE_TENANT_HEADER", () => {
    const file = headersFile(
      JSON.stringify({
        "ws-1": { "X-Scope-OrgID": "tenant-from-file", "X-Extra": "1" },
      }),
    );
    const s = collector({
      TRACE_TENANT_HEADER: "X-Scope-OrgID: {workspace_id}",
      TRACE_TENANT_HEADERS_FILE: file,
    });
    expect(s.tenantHeaders("ws-1")).toEqual({
      "x-scope-orgid": "tenant-from-file",
      "x-extra": "1",
    });
    expect(s.tenantHeaders("ws-2")).toEqual({ "x-scope-orgid": "ws-2" });
  });

  test("a file that is not mode 600 is refused without its content", () => {
    const file = headersFile(
      JSON.stringify({ "ws-1": { Authorization: "SECRET-FILE-VALUE" } }),
      0o644,
    );
    try {
      collector({ TRACE_TENANT_HEADERS_FILE: file });
      throw new Error("expected a throw");
    } catch (error) {
      expect(String(error)).toContain("TRACE_TENANT_HEADERS_FILE");
      expect(String(error)).not.toContain("SECRET-FILE-VALUE");
    }
  });

  test.each([
    ["not json SECRET-FILE-VALUE", "valid JSON"],
    [JSON.stringify(["SECRET-FILE-VALUE"]), "object of workspace id"],
    [JSON.stringify({ w: "SECRET-FILE-VALUE" }), "object of workspace id"],
    [
      JSON.stringify({ w: { "bad name": "SECRET-FILE-VALUE" } }),
      "invalid header name",
    ],
    [JSON.stringify({ w: { ok: "SECRET\n€" } }), "invalid value for ok"],
  ])("a malformed file never echoes its values (%#)", (content, message) => {
    try {
      collector({ TRACE_TENANT_HEADERS_FILE: headersFile(content) });
      throw new Error("expected a throw");
    } catch (error) {
      expect(String(error)).toContain(message);
      expect(String(error)).not.toContain("SECRET");
    }
  });

  test("a missing file is named by key, not by path", () => {
    expect(() =>
      collector({
        TRACE_TENANT_HEADERS_FILE: "/nonexistent/secret-dir/h.json",
      }),
    ).toThrow("TRACE_TENANT_HEADERS_FILE cannot be read");
  });

  // Bun prints a cause's own fields: a JSON SyntaxError quotes the word it
  // stopped at, and a file system error keeps the path.
  test.each([
    [
      "is not valid JSON",
      () => headersFile('{"w": {"Authorization": FAKE_SECRET_JSON}}'),
    ],
    ["cannot be read", () => "/nonexistent/FAKE_SECRET_DIR/h.json"],
  ])(
    "a file that %s is kept out of the error, its cause and its printout",
    (refusal, file) => {
      let thrown: unknown;
      try {
        collector({ TRACE_TENANT_HEADERS_FILE: file() });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      const error = thrown as Error;
      expect(error.message).toBe(`TRACE_TENANT_HEADERS_FILE ${refusal}`);
      for (const shown of [Bun.inspect(error.cause), Bun.inspect(error)])
        expect(shown).not.toContain("FAKE_SECRET");
    },
  );
});

describe("an address that is not a URL", () => {
  // Bun prints a cause's own fields, and a URL's TypeError keeps its input,
  // userinfo included.
  test.each([
    [
      "OTEL_EXPORTER_OTLP_TRACES_ENDPOINT",
      "The OTLP traces endpoint is not a valid URL",
      collector,
    ],
    ["TRACE_INGEST_URL", "TRACE_INGEST_URL is not a valid URL", settings],
  ])(
    "%s is kept out of the error, its cause and its printout",
    (key, message, read) => {
      const secret = `FAKE_SECRET_${randomBytes(8).toString("hex")}`;
      let thrown: unknown;
      try {
        read({ [key]: `http://operator:${secret}@collector:99999999` });
      } catch (error) {
        thrown = error;
      }
      expect(thrown).toBeInstanceOf(Error);
      const error = thrown as Error;
      expect(error.message).toBe(message);
      expect(error.cause).toBeUndefined();
      for (const shown of [String(error), Bun.inspect(error)])
        expect(shown).not.toContain(secret);
    },
  );
});

describe("the collector the environment names", () => {
  test("is none while export is off", () => {
    expect(parseCollectorSettings({})).toBeUndefined();
    expect(
      parseCollectorSettings({ OTEL_TRACES_EXPORTER: "none" }),
    ).toBeUndefined();
  });

  test("the traces headers win over the shared ones, in any letter case", () => {
    expect(
      collector({
        OTEL_EXPORTER_OTLP_HEADERS: "X-Team=a,x-team=b,x-kept=yes",
        OTEL_EXPORTER_OTLP_TRACES_HEADERS: "X-TEAM=traces",
      }).headers,
    ).toEqual({ "x-team": "traces", "x-kept": "yes" });
  });

  // The address is stored and shown in the console.
  test("a user and password in the address leave it for the Authorization header, which one set outright wins", () => {
    const word = randomBytes(8).toString("hex");
    const at = `http://operator:${word}%2F@collector:4318`;
    const named = collector({ OTEL_EXPORTER_OTLP_ENDPOINT: at });
    expect(named.endpoint).toBe("http://collector:4318/v1/traces");
    expect(named.headers).toEqual({
      authorization: `Basic ${btoa(`operator:${word}/`)}`,
    });
    expect(
      collector({
        OTEL_EXPORTER_OTLP_ENDPOINT: at,
        OTEL_EXPORTER_OTLP_HEADERS: "authorization=set",
      }).headers,
    ).toEqual({ authorization: "set" });
  });

  test("a bad collector value stops it and names its key", () => {
    expect(() =>
      parseCollectorSettings({
        OTEL_TRACES_EXPORTER: "otlp",
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
        OTEL_EXPORTER_OTLP_PROTOCOL: "grpc",
      }),
    ).toThrow("OTEL_EXPORTER_OTLP_PROTOCOL");
    expect(() =>
      parseCollectorSettings({ OTEL_TRACES_EXPORTER: "otlp" }),
    ).toThrow("OTEL_EXPORTER_OTLP_ENDPOINT");
  });
});

describe("secrets never reach a log line", () => {
  test("a startup failure logged with its message carries no header value", () => {
    const sink = new MemoryLogSink();
    const logger = createLogger({ sinks: [sink] });
    try {
      collector({ OTEL_EXPORTER_OTLP_HEADERS: "SECRET-HEADER-VALUE" });
    } catch (error) {
      logger.error("Refusing to start", {
        error: error instanceof Error ? error.message : "error",
      });
    }
    expect(sink.records).toHaveLength(1);
    expect(JSON.stringify(sink.records)).toContain(
      "OTEL_EXPORTER_OTLP_HEADERS",
    );
    expect(JSON.stringify(sink.records)).not.toContain("SECRET-HEADER-VALUE");
  });
});

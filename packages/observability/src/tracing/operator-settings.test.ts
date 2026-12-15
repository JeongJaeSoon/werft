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
import {
  createTelemetryPolicy,
  effectiveContentMode,
} from "./telemetry-policy.ts";
import { sampleByTraceId } from "./tracer.ts";

const ON = {
  OTEL_TRACES_EXPORTER: "otlp",
  OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
  TRACE_INGEST_URL: "http://api.internal:4319",
};

function settings(extra: Record<string, string> = {}) {
  const parsed = parseTracingSettings({ ...ON, ...extra });
  if (parsed === undefined) throw new Error("tracing should be on");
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

const FULL = { mode: "full", maxBytes: 32_768 } as const;

describe("listener keys", () => {
  test("a bare otlp installation gets the documented defaults", () => {
    expect(settings().ingest).toEqual({
      url: "http://api.internal:4319",
      port: 4319,
      fencedGraceSec: 300,
    });
  });

  test("an off installation reads none of them", () => {
    expect(parseTracingSettings({ TRACE_INGEST_PORT: "-1" })).toBeUndefined();
  });

  test("the content and ingest size keys are read here no more, whatever they hold", () => {
    const { tenantHeaders: _, ...moved } = settings(MOVED);
    const { tenantHeaders: __, ...bare } = settings();
    expect(moved).toEqual(bare);
    expect(Object.keys(moved).sort()).toEqual([
      "endpoint",
      "headers",
      "ingest",
      "sampler",
      "serviceName",
    ]);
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

  test("TRACE_INGEST_URL is required once export is on", () => {
    expect(() =>
      parseTracingSettings({
        OTEL_TRACES_EXPORTER: "otlp",
        OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      }),
    ).toThrow("TRACE_INGEST_URL");
  });

  test("a protocol other than http/protobuf is refused", () => {
    expect(() => settings({ OTEL_EXPORTER_OTLP_PROTOCOL: "grpc" })).toThrow(
      "OTEL_EXPORTER_OTLP_PROTOCOL",
    );
  });
});

describe("content mode ceiling", () => {
  test("a workspace can lower the installation's mode but never raise it", () => {
    expect(effectiveContentMode("full", undefined)).toBe("full");
    expect(effectiveContentMode("full", "metadata")).toBe("metadata");
    expect(effectiveContentMode("metadata", "full")).toBe("metadata");
    expect(effectiveContentMode("metadata", undefined)).toBe("metadata");
  });

  test("the installation setting is the ceiling: a workspace's full never raises its metadata, in the claim and nextInput", async () => {
    const policy = createTelemetryPolicy(settings(), {
      traceContent: async () => ({ mode: "metadata", maxBytes: 32_768 }),
    });
    for (const workspace of ["full", "metadata", undefined] as const) {
      expect(await policy.claim(workspace)).toMatchObject({
        enabled: true,
        content_mode: "metadata",
      });
      expect(await policy.contentMode(workspace)).toBe("metadata");
    }
  });

  test("under the installation's full, a workspace's metadata lowers it", async () => {
    const policy = createTelemetryPolicy(settings(), {
      traceContent: async () => FULL,
    });
    expect(await policy.claim("metadata")).toMatchObject({
      content_mode: "metadata",
    });
    expect(await policy.contentMode("metadata")).toBe("metadata");
    expect(await policy.contentMode(undefined)).toBe("full");
  });

  test("a setting that cannot be read sends no content, and the claim still carries tracing", async () => {
    let reads = 0;
    const policy = createTelemetryPolicy(settings(), {
      traceContent: async () => {
        reads += 1;
        throw new Error("trace_content_mode is blocked");
      },
    });
    expect(await policy.claim("full")).toEqual({
      enabled: true,
      ingest_url: "http://api.internal:4319",
      content_mode: "metadata",
      content_max_bytes: 1,
      sampler: "always_on",
      sampler_arg: 1,
    });
    expect(await policy.contentMode("full")).toBe("metadata");
    expect(reads).toBe(2);
  });
});

describe("claim telemetry from settings", () => {
  test("an installation with no keys sends enabled: false and no content mode, reading no setting", async () => {
    let reads = 0;
    const policy = createTelemetryPolicy(parseTracingSettings({}), {
      traceContent: async () => {
        reads += 1;
        return FULL;
      },
    });
    expect(await policy.claim()).toEqual({ enabled: false });
    expect(await policy.contentMode("full")).toBeUndefined();
    expect(reads).toBe(0);
  });

  test("carries the ingest address, the content settings as they stand at each claim, and the sampler", async () => {
    let maxBytes = 1000;
    const policy = createTelemetryPolicy(
      settings({
        OTEL_TRACES_SAMPLER: "traceidratio",
        OTEL_TRACES_SAMPLER_ARG: "0.1",
        // Read by nothing: the setting decides.
        TRACE_CONTENT_MAX_BYTES: "5",
        TRACE_CONTENT_MODE: "metadata",
      }),
      { traceContent: async () => ({ mode: "full", maxBytes }) },
    );
    expect(await policy.claim()).toEqual({
      enabled: true,
      ingest_url: "http://api.internal:4319",
      content_mode: "full",
      content_max_bytes: 1000,
      sampler: "traceidratio",
      sampler_arg: 0.1,
    });
    maxBytes = 2000;
    expect(await policy.claim()).toMatchObject({ content_max_bytes: 2000 });
  });
});

describe("tenant headers file", () => {
  test("adds per-workspace headers that win a shared name over TRACE_TENANT_HEADER", () => {
    const file = headersFile(
      JSON.stringify({
        "ws-1": { "X-Scope-OrgID": "tenant-from-file", "X-Extra": "1" },
      }),
    );
    const s = settings({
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
      settings({ TRACE_TENANT_HEADERS_FILE: file });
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
      settings({ TRACE_TENANT_HEADERS_FILE: headersFile(content) });
      throw new Error("expected a throw");
    } catch (error) {
      expect(String(error)).toContain(message);
      expect(String(error)).not.toContain("SECRET");
    }
  });

  test("a missing file is named by key, not by path", () => {
    expect(() =>
      settings({ TRACE_TENANT_HEADERS_FILE: "/nonexistent/secret-dir/h.json" }),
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
        settings({ TRACE_TENANT_HEADERS_FILE: file() });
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
    ],
    ["TRACE_INGEST_URL", "TRACE_INGEST_URL is not a valid URL"],
  ])(
    "%s is kept out of the error, its cause and its printout",
    (key, message) => {
      const secret = `FAKE_SECRET_${randomBytes(8).toString("hex")}`;
      let thrown: unknown;
      try {
        settings({ [key]: `http://operator:${secret}@collector:99999999` });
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

describe("the collector's part, as the slack role reads it", () => {
  test("is off as the API's is", () => {
    expect(parseCollectorSettings({})).toBeUndefined();
    expect(
      parseCollectorSettings({ OTEL_TRACES_EXPORTER: "none" }),
    ).toBeUndefined();
  });

  test("reads the API's collector, sampler and tenant rule without the listener or content keys", () => {
    const file = headersFile(
      JSON.stringify({ "ws-1": { "X-Scope-OrgID": "tenant-from-file" } }),
    );
    const shared = {
      OTEL_TRACES_EXPORTER: "otlp",
      OTEL_EXPORTER_OTLP_ENDPOINT: "http://collector:4318",
      OTEL_EXPORTER_OTLP_HEADERS: "x-api-team=werft",
      OTEL_TRACES_SAMPLER: "traceidratio",
      OTEL_TRACES_SAMPLER_ARG: "0.25",
      TRACE_TENANT_HEADER: "X-Scope-OrgID: {workspace_id}",
      TRACE_TENANT_HEADERS_FILE: file,
      TRACE_INSTALL_TENANT: "install",
    };
    const api = settings(shared);
    // No TRACE_INGEST_URL.
    const collector = parseCollectorSettings(shared);
    if (collector === undefined) throw new Error("tracing should be on");
    expect(collector.endpoint).toBe(api.endpoint);
    expect(collector.headers).toEqual(api.headers);
    expect(collector.sampler).toEqual({ kind: "traceidratio", ratio: 0.25 });
    for (const workspace of ["ws-1", "ws-2", undefined]) {
      expect(collector.tenantHeaders(workspace)).toEqual(
        api.tenantHeaders(workspace),
      );
    }
    expect(collector.tenantHeaders("ws-2")).toEqual({
      "x-scope-orgid": "ws-2",
    });
    expect(collector.tenantHeaders(undefined)).toEqual({
      "x-scope-orgid": "install",
    });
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
      settings({ OTEL_EXPORTER_OTLP_HEADERS: "SECRET-HEADER-VALUE" });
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

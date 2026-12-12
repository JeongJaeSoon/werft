import { describe, expect, test } from "bun:test";
import { schedulerConfigFromEnv, schedulerEnvWarnings } from "./config.ts";

const base = {
  AWS_REGION: "ap-northeast-1",
  DATABASE_URL: "postgresql://127.0.0.1:5432/sessions",
  EXECUTION_EGRESS_PROXY_URL: "http://egress-proxy:3128",
  EXECUTION_INSTALLATION_ID: "dev-a",
  S3_BUCKET: "claude-sessions",
  WORKER_GATEWAY_URL: "http://host.docker.internal:3000",
  WORKER_IMAGE: "werft-worker:dev",
};

describe("schedulerEnvWarnings", () => {
  test("says nothing when no removed setting is left", () => {
    expect(schedulerEnvWarnings(base)).toEqual([]);
    expect(
      schedulerEnvWarnings({ ...base, WORKER_MAX_TURN_TOOL_CALLS: " " }),
    ).toEqual([]);
  });

  test.each(["500", "0", "many"])(
    "a turn tool call count of %j left set is named, without its value, and changes nothing",
    (value) => {
      const environment = { ...base, WORKER_MAX_TURN_TOOL_CALLS: value };
      const warnings = schedulerEnvWarnings(environment);
      expect(warnings).toEqual([
        "Ignored removed settings: WORKER_MAX_TURN_TOOL_CALLS",
      ]);
      expect(warnings.join("\n")).not.toContain(value);
      expect(schedulerConfigFromEnv(environment)).toEqual(
        schedulerConfigFromEnv(base),
      );
    },
  );
});

import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { receiptOperationSchema } from "../api/receipt.ts";
import { sessionAttentionSchema } from "../api/session.ts";
import { apiErrorCodeSchema, canonicalJson } from "../shared/index.ts";
import {
  bootstrapClaimRequestSchema,
  runtimeConfigSchema,
  workerCapabilitiesSchema,
} from "../worker-protocol/index.ts";
import { type AgentCard, agentCardSchema } from "./agents.ts";
import {
  ENV_RESERVED_NAMES,
  ENV_RESERVED_PREFIXES,
  ENV_VARIABLE_VALUE_MAX_BYTES,
  type EnvNameProblem,
  envNameProblem,
  envValueProblem,
  runtimeEnvSchema,
} from "./env-variables.ts";

const card = {
  role: "재무 분석가",
  instructions: "분기 보고서를 읽고 이상치를 요약한다.",
  model: "claude-sonnet-5",
  capabilities: { mcp: null },
} satisfies Record<string, unknown>;

function cardHash(value: AgentCard): string {
  return createHash("sha256")
    .update(canonicalJson(value), "utf8")
    .digest("hex");
}

describe("variable names", () => {
  test.each<[string, EnvNameProblem | null]>([
    ["A", null],
    ["API_BASE_URL", null],
    ["X1_2", null],
    ["A".repeat(64), null],
    // Close to a reserved name without being one.
    ["PATHS", null],
    ["MY_GIT_TOKEN", null],
    ["GITHUB", null],
    ["a", "invalid"],
    ["api_base_url", "invalid"],
    ["http_proxy", "invalid"],
    ["1A", "invalid"],
    ["_A", "invalid"],
    ["A-B", "invalid"],
    ["A B", "invalid"],
    ["", "invalid"],
    ["A".repeat(65), "invalid"],
    ["É", "invalid"],
  ])("%p is %p", (name, problem) => {
    expect(envNameProblem(name)).toBe(problem);
  });

  test("every reserved name and prefix is refused, and nothing else under the prefix is spared", () => {
    for (const name of ENV_RESERVED_NAMES) {
      expect(envNameProblem(name)).toBe("reserved");
    }
    for (const prefix of ENV_RESERVED_PREFIXES) {
      expect(envNameProblem(`${prefix}X`)).toBe("reserved");
      expect(envNameProblem(prefix)).toBe("reserved");
    }
  });

  test("the names the Claude adapter sets itself are reserved", () => {
    // profile.ts: runtimeEnvironment.
    for (const name of [
      "ANTHROPIC_BASE_URL",
      "ANTHROPIC_AUTH_TOKEN",
      "CLAUDE_CONFIG_DIR",
      "CLAUDE_CODE_MAX_RETRIES",
      "CLAUDE_CODE_API_KEY_FILE_DESCRIPTOR",
      "CLAUDE_CODE_DISABLE_NONESSENTIAL_TRAFFIC",
      "GIT_CONFIG_COUNT",
      "NODE_EXTRA_CA_CERTS",
      "HOME",
      "LANG",
      "PATH",
      "TMPDIR",
      "HTTPS_PROXY",
    ]) {
      expect(envNameProblem(name)).toBe("reserved");
    }
  });

  test("[보안] the five TLS variables a session's tools trust the egress authorities by are reserved", () => {
    // profile.ts: trustedCaBundle and COMBINED_CA_VARIABLES.
    expect(
      [
        "NODE_EXTRA_CA_CERTS",
        "SSL_CERT_FILE",
        "GIT_SSL_CAINFO",
        "CURL_CA_BUNDLE",
        "REQUESTS_CA_BUNDLE",
      ].map((name) => [name, envNameProblem(name)]),
    ).toEqual([
      ["NODE_EXTRA_CA_CERTS", "reserved"],
      ["SSL_CERT_FILE", "reserved"],
      ["GIT_SSL_CAINFO", "reserved"],
      ["CURL_CA_BUNDLE", "reserved"],
      ["REQUESTS_CA_BUNDLE", "reserved"],
    ]);
  });
});

describe("variable values", () => {
  test("a plain value may be empty and may hold line breaks", () => {
    expect(envValueProblem("", "plain")).toBeNull();
    expect(
      envValueProblem("-----BEGIN KEY-----\nabc\n-----END KEY-----\n", "plain"),
    ).toBeNull();
  });

  test("a leading byte order mark is text and is kept", () => {
    expect(envValueProblem("﻿abc", "plain")).toBeNull();
  });

  test("NUL and a lone surrogate are refused", () => {
    expect(envValueProblem("a\0b", "plain")).toBe("invalid_text");
    expect(envValueProblem("a\ud800b", "plain")).toBe("invalid_text");
  });

  test("the limit counts UTF-8 bytes, not characters", () => {
    const limit = ENV_VARIABLE_VALUE_MAX_BYTES;
    expect(envValueProblem("a".repeat(limit), "plain")).toBeNull();
    expect(envValueProblem("a".repeat(limit + 1), "plain")).toBe("too_large");
    // Three bytes each: fewer characters than the limit, more bytes.
    expect(envValueProblem("가".repeat(limit / 3), "plain")).toBeNull();
    expect(envValueProblem("가".repeat(limit / 3 + 1), "plain")).toBe(
      "too_large",
    );
  });

  test("a secret under eight bytes is refused, eight is not", () => {
    expect(envValueProblem("1234567", "secret")).toBe("too_short_secret");
    expect(envValueProblem("12345678", "secret")).toBeNull();
    // Two characters, six bytes.
    expect(envValueProblem("가나", "secret")).toBe("too_short_secret");
    expect(envValueProblem("1234567", "plain")).toBeNull();
  });
});

describe("a card's env declaration", () => {
  const withEnv = (env: unknown) =>
    agentCardSchema.safeParse({
      ...card,
      capabilities: { ...card.capabilities, env },
    });

  test("a card without it keeps the hash it had before it existed", () => {
    // `language` is spelled out: its default is not the one this hash was taken with.
    const parsed = agentCardSchema.parse({ ...card, language: "ko" });
    expect("env" in parsed.capabilities).toBe(false);
    // This card's hash on origin/main 7868c9e78, before `env` existed. Cards
    // then still carried `forbidden: []`, removed since.
    const thenShaped = {
      ...parsed,
      capabilities: { ...parsed.capabilities, forbidden: [] },
    } as AgentCard;
    expect(cardHash(thenShaped)).toBe(
      "ba95aea2832381eb7f18abe16cf770fde71619377cd28bbbc0051f2c38da190a",
    );
  });

  test("naming variables is a new version", () => {
    const named = agentCardSchema.parse({
      ...card,
      capabilities: { ...card.capabilities, env: [{ name: "API_URL" }] },
    });
    expect(named.capabilities.env).toEqual([{ name: "API_URL" }]);
    expect(cardHash(named)).not.toBe(cardHash(agentCardSchema.parse(card)));
  });

  test("a reserved name parses: the names do nothing, so none is refused", () => {
    expect(withEnv([{ name: "PATH" }]).success).toBe(true);
    expect(withEnv([{ name: "GITHUB_TOKEN" }]).success).toBe(true);
  });

  test("an empty list and any count are allowed; a repeat or a malformed name is not", () => {
    expect(withEnv([]).success).toBe(true);
    for (const length of [32, 33, 500]) {
      expect(
        withEnv(Array.from({ length }, (_, i) => ({ name: `V${i}` }))).success,
      ).toBe(true);
    }
    for (const env of [
      [{ name: "A_B" }, { name: "A_B" }],
      [{ name: "lower" }],
      [{ name: "A_B", value: "x" }],
    ]) {
      expect(withEnv(env).success).toBe(false);
    }
  });
});

describe("runtime_config.env", () => {
  const config = {
    model: "claude-sonnet-5",
    tools: [],
    permission_mode: "default",
    provider: {
      kind: "litellm",
      endpoint: "http://litellm:4000",
      auth: { kind: "egress_token", token: "t" },
    },
  };

  test("a config without it parses to the same object, with no env key", () => {
    const parsed = runtimeConfigSchema.parse(config);
    expect("env" in parsed).toBe(false);
    // Pinned, so a default or a reordered key added next to `env` shows up.
    expect(JSON.stringify(parsed)).toBe(
      '{"model":"claude-sonnet-5","tools":[],"permission_mode":"default","provider":{"kind":"litellm","endpoint":"http://litellm:4000","auth":{"kind":"egress_token","token":"t"}}}',
    );
  });

  test("it carries names and values, and an empty record is refused", () => {
    expect(
      runtimeConfigSchema.parse({ ...config, env: { A: "1", B: "" } }).env,
    ).toEqual({ A: "1", B: "" });
    expect(runtimeConfigSchema.safeParse({ ...config, env: {} }).success).toBe(
      false,
    );
  });

  test("a reserved or lowercase name, or a bad value, is refused", () => {
    for (const env of [
      { PATH: "/x" },
      { lower: "1" },
      { A: "a\0b" },
      { A: "a".repeat(ENV_VARIABLE_VALUE_MAX_BYTES + 1) },
    ]) {
      expect(runtimeConfigSchema.safeParse({ ...config, env }).success).toBe(
        false,
      );
    }
    expect(runtimeEnvSchema.safeParse({ A: 1 }).success).toBe(false);
  });

  test("a worker announces user_env as a literal true", () => {
    expect(workerCapabilitiesSchema.parse({ user_env: true })).toEqual({
      user_env: true,
    });
    expect(
      workerCapabilitiesSchema.safeParse({ user_env: false }).success,
    ).toBe(false);
  });

  // Both keys go the release after workers stop announcing user_env.
  test("a claim that announces user_env still parses, so a server takes this release's workers", () => {
    expect(
      bootstrapClaimRequestSchema.parse({
        capabilities: { user_env: true },
        execution_id: "exec_1",
        execution_generation: 2,
        credential: { kind: "launch_nonce", nonce: "one-time" },
      }).capabilities,
    ).toEqual({ user_env: true });
  });
});

describe("codes", () => {
  test("the code stored receipts hold stays; the ones only the retired routes answered are gone", () => {
    expect(apiErrorCodeSchema.safeParse("VARIABLE_UNRESOLVED").success).toBe(
      true,
    );
    for (const code of [
      "VARIABLE_NAME_INVALID",
      "VARIABLE_NAME_RESERVED",
      "VARIABLE_VALUE_INVALID",
      "VARIABLE_VALUE_TOO_LARGE",
      "VARIABLE_QUOTA_EXCEEDED",
      "SECRET_ACK_REQUIRED",
      "SECRET_GRANT_ALL_FORBIDDEN",
      "SECRET_ENV_UNSUPPORTED",
    ]) {
      expect(apiErrorCodeSchema.safeParse(code).success).toBe(false);
    }
  });

  test("VARIABLE_REFUSED names a cause, never a variable", () => {
    expect(
      sessionAttentionSchema.parse({
        code: "VARIABLE_REFUSED",
        reason: "not_granted",
      }),
    ).toEqual({ code: "VARIABLE_REFUSED", reason: "not_granted" });
    expect(
      sessionAttentionSchema.safeParse({
        code: "VARIABLE_REFUSED",
        reason: "API_URL",
      }).success,
    ).toBe(false);
  });

  test("the five receipt operations exist", () => {
    for (const operation of [
      "set_env_variable",
      "delete_env_variable",
      "set_env_variable_grants",
      "resolve_session_env",
      "reject_session_env",
    ]) {
      expect(receiptOperationSchema.safeParse(operation).success).toBe(true);
    }
  });
});

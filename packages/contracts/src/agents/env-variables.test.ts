import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";

import { receiptOperationSchema } from "../api/receipt.ts";
import { sessionAttentionSchema } from "../api/session.ts";
import { apiErrorCodeSchema, canonicalJson } from "../shared/index.ts";
import {
  runtimeConfigSchema,
  workerCapabilitiesSchema,
} from "../worker-protocol/index.ts";
import { type AgentCard, agentCardSchema } from "./agents.ts";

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

  test("a card that names variables reads with them, under its own hash", () => {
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

describe("the claim, now that no session takes variables", () => {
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

  test("runtime_config takes no env: a worker of this build refuses a claim that carries one", () => {
    expect(runtimeConfigSchema.safeParse(config).success).toBe(true);
    expect(
      runtimeConfigSchema.safeParse({ ...config, env: { A: "1" } }).success,
    ).toBe(false);
  });

  test("a worker in the support window may still announce user_env, as a literal true", () => {
    expect(workerCapabilitiesSchema.parse({ user_env: true })).toEqual({
      user_env: true,
    });
    expect(
      workerCapabilitiesSchema.safeParse({ user_env: false }).success,
    ).toBe(false);
  });
});

describe("codes that stored rows hold", () => {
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

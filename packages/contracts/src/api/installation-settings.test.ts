import { describe, expect, test } from "bun:test";
import { CONNECTION_KIND_VALUES } from "../shared/provider-kind.ts";
import {
  createSettingsConnectionRequestSchema,
  setConnectionModelBillingRequestSchema,
  setSettingsCredentialRequestSchema,
} from "./installation-settings.ts";

// A connection is the installation's own key for a provider API: an API key,
// or a bearer token for its own LiteLLM gateway. A claude.ai login or a
// subscription's credential has no field to arrive in.
const valid = {
  id: "console",
  kind: "anthropic",
  auth_kind: "api_key",
  value: "example-key",
};

describe("creating a connection takes only the installation's API key", () => {
  test("the kinds are the three provider APIs, and no other", () => {
    expect([...CONNECTION_KIND_VALUES]).toEqual([
      "anthropic",
      "litellm",
      "openai_decisions",
    ]);
  });

  test("the request takes an API key or a bearer token for every kind; the catalog holds each kind to its own", () => {
    for (const kind of CONNECTION_KIND_VALUES) {
      for (const auth_kind of ["api_key", "bearer"]) {
        expect(
          createSettingsConnectionRequestSchema.safeParse({
            ...valid,
            kind,
            auth_kind,
          }).success,
        ).toBe(true);
      }
    }
  });

  test("a value of fewer than 8 characters is refused, as the server refuses it", () => {
    for (const [length, success] of [
      [7, false],
      [8, true],
    ] as const) {
      const value = "k".repeat(length);
      expect(
        createSettingsConnectionRequestSchema.safeParse({ ...valid, value })
          .success,
      ).toBe(success);
      expect(
        setSettingsCredentialRequestSchema.safeParse({ value }).success,
      ).toBe(success);
    }
  });

  test("a login or subscription credential kind is refused", () => {
    for (const auth_kind of [
      "oauth",
      "subscription",
      "claude_ai",
      "session",
      "setup_token",
    ]) {
      expect(
        createSettingsConnectionRequestSchema.safeParse({ ...valid, auth_kind })
          .success,
      ).toBe(false);
    }
  });

  test("a connection kind outside the list is refused", () => {
    for (const kind of ["claude_ai", "claude_code", "bedrock", "vertex"]) {
      expect(
        createSettingsConnectionRequestSchema.safeParse({ ...valid, kind })
          .success,
      ).toBe(false);
    }
  });

  test("no field carries a login, an OAuth token or a subscription", () => {
    for (const field of [
      "oauth_token",
      "refresh_token",
      "session_key",
      "subscription",
      "login",
    ]) {
      expect(
        createSettingsConnectionRequestSchema.safeParse({
          ...valid,
          [field]: "example",
        }).success,
      ).toBe(false);
    }
  });
});

describe("an operator's rate is a decimal string from 0 to 10000 with at most 6 decimals", () => {
  const RANGE =
    "must be a decimal string from 0 to 10000 with at most 6 decimal places";
  // Every rate field takes the same values: input stands in for the input
  // and output, and each cache part is checked once below.
  const withInput = (input: unknown) =>
    setConnectionModelBillingRequestSchema.safeParse({
      model: "deepseek-chat",
      billing: "per_token",
      rates: { input, output: "1" },
    });
  const messages = (input: unknown) => {
    const parsed = withInput(input);
    return parsed.success ? [] : parsed.error.issues.map((i) => i.message);
  };

  test("0 is taken: an operator may mean a model to cost nothing", () => {
    expect(withInput("0").success).toBe(true);
    expect(withInput("0.000000").success).toBe(true);
  });

  test("the smallest step, 0.000001, is taken", () => {
    expect(withInput("0.000001").success).toBe(true);
  });

  test("10000 is taken", () => {
    expect(withInput("10000").success).toBe(true);
    expect(withInput("10000.000000").success).toBe(true);
  });

  test("one step past 10000 is refused, the message naming the range", () => {
    expect(messages("10000.000001")).toEqual([RANGE]);
    expect(messages("10001")).toEqual([RANGE]);
    expect(messages("99999.999999")).toEqual([RANGE]);
  });

  test("a seventh decimal place is refused", () => {
    expect(messages("1.2345678")).toEqual([RANGE]);
    expect(messages("0.0000001")).toEqual([RANGE]);
  });

  test("a negative rate is refused", () => {
    expect(messages("-1")).toEqual([RANGE]);
    expect(messages("-0.000001")).toEqual([RANGE]);
  });

  test("a value that is not a plain decimal is refused", () => {
    for (const input of [
      "abc",
      "",
      "1e3",
      " 1",
      "1 ",
      "01",
      "1.",
      ".5",
      "+1",
    ]) {
      expect({ input, messages: messages(input) }).toEqual({
        input,
        messages: [RANGE],
      });
    }
  });

  test("a JSON number is refused: only the typed string is stored", () => {
    expect(withInput(3).success).toBe(false);
  });

  test("input and output are required, the cache parts are optional and checked alike, and no other part is taken", () => {
    const parse = (rates: unknown) =>
      setConnectionModelBillingRequestSchema.safeParse({
        model: "deepseek-chat",
        billing: "per_token",
        rates,
      }).success;
    expect(parse({ input: "1" })).toBe(false);
    expect(parse({ output: "1" })).toBe(false);
    expect(
      parse({
        input: "1",
        output: "2",
        cache_read: "0.1",
        cache_write: "1.25",
        cache_write_long: "2",
      }),
    ).toBe(true);
    for (const part of ["cache_read", "cache_write", "cache_write_long"]) {
      expect({
        part,
        ok: parse({ input: "1", output: "2", [part]: "-1" }),
      }).toEqual({ part, ok: false });
    }
    expect(parse({ input: "1", output: "2", cache_write_5m: "1" })).toBe(false);
  });
});

import { describe, expect, test } from "bun:test";
import { CONNECTION_KIND_VALUES } from "@werft-ai/contracts";
import { CONNECTION_ENDPOINT_DEFAULTS } from "./catalog.ts";
import { CONNECTION_KINDS, connectionKindOf } from "./connection-kinds.ts";

describe("the connection kinds table", () => {
  test("has a row for every kind the contracts list, and no other", () => {
    expect(Object.keys(CONNECTION_KINDS).sort()).toEqual(
      [...CONNECTION_KIND_VALUES].sort(),
    );
  });

  test("the endpoint defaults are anthropic's and openai_decisions', in that order; litellm has none", () => {
    expect(Object.entries(CONNECTION_ENDPOINT_DEFAULTS)).toEqual([
      ["anthropic", "https://api.anthropic.com"],
      ["openai_decisions", "https://api.openai.com"],
    ]);
    expect(CONNECTION_KINDS.litellm.endpointDefault).toBeNull();
  });

  test("only openai_decisions runs no agent, and only it lists no models", () => {
    expect(
      Object.entries(CONNECTION_KINDS).map(([kind, row]) => [
        kind,
        row.runsAgents,
        row.modelListing === null,
      ]),
    ).toEqual([
      ["anthropic", true, false],
      ["litellm", true, false],
      ["openai_decisions", false, true],
    ]);
  });

  test("only anthropic pages its model list, sends anthropic-version and names models", () => {
    expect(CONNECTION_KINDS.anthropic.modelListing).toEqual({
      paged: true,
      anthropicVersion: true,
      displayNames: true,
    });
    expect(CONNECTION_KINDS.litellm.modelListing).toEqual({
      paged: false,
      anthropicVersion: false,
      displayNames: false,
    });
  });

  test("connectionKindOf finds a kind's row and nothing for any other value", () => {
    expect(connectionKindOf("litellm")).toBe(CONNECTION_KINDS.litellm);
    expect(connectionKindOf("codex")).toBeUndefined();
    expect(connectionKindOf("toString")).toBeUndefined();
    expect(connectionKindOf(undefined)).toBeUndefined();
    expect(connectionKindOf(7)).toBeUndefined();
  });
});

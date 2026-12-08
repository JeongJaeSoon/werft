import { describe, expect, test } from "bun:test";
import { repositoryModeSchema } from "../api/repository-ceiling.ts";
import { PERMISSION_MODE_VALUES, RUNTIME_KIND_VALUES } from "../api/session.ts";
import {
  deriveRuntimeSpec,
  permissionModeOf,
  runtimeSpecSchema,
  type SpecSource,
  specSourceSchema,
} from "./runtime-spec.ts";

const source: SpecSource = {
  derivation_version: 2,
  runtime: { kind: "claude_agent_sdk", version: "0.3.319" },
  connection: {
    id: "conn-1",
    kind: "anthropic",
    endpoint: "https://api.anthropic.com",
    billing: "per_token",
  },
  model: "claude-sonnet-5",
  permission_mode: "default",
  tools: ["Read", "Bash"],
  repository_mode: "required",
};

describe("runtime spec contract", () => {
  // The module repeats these enums to avoid an import cycle; a value added to
  // the original and not here would make a valid release underivable.
  test("the repeated enums match the originals", () => {
    const shape = specSourceSchema.shape;
    expect(shape.repository_mode.options).toEqual(repositoryModeSchema.options);
  });

  test("a runtime kind the session contract does not name is refused", () => {
    const runtime = { ...source.runtime, kind: "unknown_runtime" };
    expect(specSourceSchema.safeParse({ ...source, runtime }).success).toBe(
      false,
    );
    expect(
      runtimeSpecSchema.safeParse({ ...deriveRuntimeSpec(source), runtime })
        .success,
    ).toBe(false);
  });

  test("every runtime kind the session contract names is accepted", () => {
    for (const kind of RUNTIME_KIND_VALUES) {
      expect(
        specSourceSchema.safeParse({
          ...source,
          runtime: { ...source.runtime, kind },
        }).success,
      ).toBe(true);
    }
  });

  test("a source records default or auto; the engine's other modes are refused", () => {
    for (const mode of PERMISSION_MODE_VALUES) {
      expect([
        mode,
        specSourceSchema.safeParse({ ...source, permission_mode: mode })
          .success,
      ]).toEqual([mode, mode === "default" || mode === "auto"]);
    }
  });

  // Before: the worker ran the mode the release recorded. After: the mode
  // is decided again from runtime, connection and model.
  test.each([
    [
      "a Claude release made with default",
      {
        kind: "claude_agent_sdk",
        connection: "anthropic",
        model: "claude-sonnet-5",
        recorded: "default",
      },
      "auto",
    ],
    [
      "a Claude release made with auto",
      {
        kind: "claude_agent_sdk",
        connection: "anthropic",
        model: "claude-sonnet-5",
        recorded: "auto",
      },
      "auto",
    ],
    [
      "a non-Claude model on litellm",
      {
        kind: "claude_agent_sdk",
        connection: "litellm",
        model: "gpt-5",
        recorded: "default",
      },
      "default",
    ],
    [
      "a Claude model on litellm",
      {
        kind: "claude_agent_sdk",
        connection: "litellm",
        model: "anthropic/claude-sonnet-5",
        recorded: "default",
      },
      "auto",
    ],
  ] as const)("%s runs %p", (_name, release, mode) => {
    const spec: SpecSource = {
      ...source,
      runtime: { ...source.runtime, kind: release.kind },
      connection: { ...source.connection, kind: release.connection },
      model: release.model,
      permission_mode: release.recorded,
    };
    expect(permissionModeOf(spec)).toBe(mode);
  });

  test("a spec is a pure function of its source and parses", () => {
    const spec = deriveRuntimeSpec(source);
    expect(runtimeSpecSchema.parse(spec)).toEqual(spec);
    expect(deriveRuntimeSpec(structuredClone(source))).toEqual(spec);
    expect(spec.execution_mode).toBe("auto");
    expect(spec).not.toHaveProperty("permission_mode");
    expect(spec).not.toHaveProperty("mcp_deny");
  });

  test("optional inputs reach the spec, an empty mcp_deny does not", () => {
    const spec = deriveRuntimeSpec({
      ...source,
      permission_mode: "auto",
      project_settings: { claude_md: true },
      mcp_deny: ["mcp__docs__write"],
    });
    expect(spec.execution_mode).toBe("auto");
    expect(spec.project_settings).toEqual({ claude_md: true });
    expect(spec.mcp_deny).toEqual(["mcp__docs__write"]);
    expect(deriveRuntimeSpec({ ...source, mcp_deny: [] })).not.toHaveProperty(
      "mcp_deny",
    );
  });

  // A provider that matches no connection row runs nothing today, so its
  // release gets no spec; a null id would leave nothing to pick a credential.
  test("a connection must be named by id", () => {
    for (const id of [null, ""]) {
      expect(
        specSourceSchema.safeParse({
          ...source,
          connection: { ...source.connection, id },
        }).success,
      ).toBe(false);
    }
  });

  // The catalog sets no cap on these, so a release made on a valid connection
  // has to be derivable.
  test("what the catalog allows without a cap is accepted", () => {
    const large = {
      ...source,
      model: `claude-${"m".repeat(600)}`,
      tools: Array.from({ length: 300 }, (_, i) => `Tool${i}`),
      connection: {
        ...source.connection,
        endpoint: `https://gateway.example.test/${"p".repeat(2500)}`,
      },
    };
    const parsed = specSourceSchema.parse(large);
    expect(runtimeSpecSchema.parse(deriveRuntimeSpec(parsed))).toBeDefined();
  });

  test.each([
    ["userinfo", "https://user:pass@gateway.example.test"],
    ["a username only", "https://user@gateway.example.test"],
    ["a query credential", "https://gateway.example.test/?api_key=k"],
    ["a fragment", "https://gateway.example.test/#x"],
    ["a file URL", "file:///etc/passwd"],
    ["an ssh URL", "ssh://gateway.example.test"],
    ["no URL at all", "gateway.example.test"],
  ])("an endpoint with %s is refused", (_name, endpoint) => {
    expect(
      specSourceSchema.safeParse({
        ...source,
        connection: { ...source.connection, endpoint },
      }).success,
    ).toBe(false);
  });

  // `none` only fits an endpoint the operator runs (billingFitsEndpoint), so
  // it is checked on a private one, through to the derived spec.
  test("billing takes the catalog's two values, none on a private endpoint", () => {
    const privateNone = {
      ...source,
      connection: {
        id: "conn-local",
        kind: "litellm" as const,
        endpoint: "http://litellm.internal:4000",
        billing: "none" as const,
      },
    };
    const parsed = specSourceSchema.parse(privateNone);
    expect(deriveRuntimeSpec(parsed).connection.billing).toBe("none");
    expect(
      specSourceSchema.safeParse({
        ...source,
        connection: { ...source.connection, billing: "per_token" },
      }).success,
    ).toBe(true);
    expect(
      specSourceSchema.safeParse({
        ...source,
        connection: { ...source.connection, billing: "metered" },
      }).success,
    ).toBe(false);
  });

  test("a runtime kind is Claude's or Pi's, so a stored Pi release still reads, and a Codex release's is refused", () => {
    expect([...RUNTIME_KIND_VALUES]).toEqual([
      "claude_agent_sdk",
      "pi_coding_agent",
    ]);
    const withKind = (kind: string) =>
      specSourceSchema.safeParse({
        ...source,
        runtime: { ...source.runtime, kind },
      }).success;
    expect(withKind("pi_coding_agent")).toBe(true);
    expect(withKind("codex_app_server")).toBe(false);
  });

  test("a connection kind is one of the two the catalog knows", () => {
    for (const kind of ["anthropic", "litellm"]) {
      expect(
        specSourceSchema.safeParse({
          ...source,
          connection: { ...source.connection, kind },
        }).success,
      ).toBe(true);
    }
    expect(
      specSourceSchema.safeParse({
        ...source,
        connection: { ...source.connection, kind: "openai" },
      }).success,
    ).toBe(false);
    expect(
      specSourceSchema.safeParse({
        ...source,
        connection: { ...source.connection, kind: "openai_responses" },
      }).success,
    ).toBe(false);
  });

  test.each([
    ["an unknown key", { ...source, secret: "x" }],
    [
      "a credential-shaped connection",
      { ...source, connection: { ...source.connection, auth: {} } },
    ],
    ["a release id", { ...source, release_id: "sha256:abc" }],
    ["an unsupported derivation version", { ...source, derivation_version: 1 }],
    ["an empty model", { ...source, model: "" }],
  ])("a source with %s is refused", (_name, value) => {
    expect(specSourceSchema.safeParse(value).success).toBe(false);
  });

  test("a spec holding the legacy mode name is refused", () => {
    expect(
      runtimeSpecSchema.safeParse({
        ...deriveRuntimeSpec(source),
        permission_mode: "default",
      }).success,
    ).toBe(false);
  });
});

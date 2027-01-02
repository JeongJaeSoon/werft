import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import { z } from "zod";

import {
  CONVERSATION_TOPIC_SESSION_MAX_BYTES,
  CONVERSATION_TURN_FRESH_TEXT_MAX,
  canonicalJson,
  conversationFreshTextExcess,
} from "../shared/index.ts";
import {
  AGENT_SUMMARY_INSTRUCTIONS_MAX,
  type AgentCard,
  activateAgentRequestSchema,
  agentActivationOf,
  agentCardRequestSchema,
  agentCardSchema,
  agentDetailSchema,
  agentGitHubSchema,
  agentGitHubSettingsInputSchema,
  agentListItemSchema,
  agentReleaseSchema,
  agentSchema,
  agentsMdWarnings,
  agentVersionSchema,
  behaviorKey,
  CARD_FORBIDDEN_REMOVED_MESSAGE,
  type CardToolPolicy,
  createAgentReleaseRequestSchema,
  createAgentRequestSchema,
  DEFAULT_TOOL_POLICY,
  JUDGMENT_INSTRUCTIONS_MAX_BYTES,
  judgmentInstructionsOf,
  listAgentsQuerySchema,
  listAgentsResponseSchema,
  policyPinsSchema,
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
  releaseInstructionsSchema,
  saveAgentResponseSchema,
  storedAgentCardSchema,
  updateAgentRequestSchema,
  withToolPolicy,
} from "./agents.ts";

const AGENT_ID = "019a0000-0000-7000-8000-0000000000a1";
const VERSION_ID = "019a0000-0000-7000-8000-0000000000a2";
const WORKSPACE_ID = "019a0000-0000-7000-8000-0000000000a3";
const TEAM = "019a0000-0000-7000-8000-0000000000a4";
const AT = "2026-09-22T01:00:00Z";
const PINS = {
  tools: {
    default: { builtin: "allow", mcp: "ask" },
    per_tool: { Read: "allow" },
  },
} as const;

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

describe("canonical JSON", () => {
  test("sorts object keys so structurally equal values hash alike", () => {
    expect(canonicalJson({ b: 1, a: 2 })).toBe(canonicalJson({ a: 2, b: 1 }));
    expect(canonicalJson({ a: 2, b: 1 })).toBe('{"a":2,"b":1}');
    expect(canonicalJson({ outer: { z: 1, a: { y: 2, b: 3 } } })).toBe(
      '{"outer":{"a":{"b":3,"y":2},"z":1}}',
    );
  });

  test("keeps array order, because order is data", () => {
    expect(canonicalJson([1, 2])).not.toBe(canonicalJson([2, 1]));
  });

  test("refuses values it cannot represent the same way twice", () => {
    expect(() => canonicalJson(undefined)).toThrow(TypeError);
    expect(() => canonicalJson(Number.NaN)).toThrow(TypeError);
    expect(() => canonicalJson(Number.POSITIVE_INFINITY)).toThrow(TypeError);
    expect(() => canonicalJson(() => 1)).toThrow(TypeError);
    expect(() => canonicalJson(new Date(AT))).toThrow(TypeError);
    expect(() => canonicalJson({ nested: [1, undefined] })).toThrow(TypeError);
    expect(() => canonicalJson(10n)).toThrow(TypeError);
  });

  test("refuses what JSON would drop on the floor", () => {
    // A hole serialises as `null`, so `[ , ]` and `[null]` would hash alike.
    // biome-ignore lint/suspicious/noSparseArray: that is the case under test
    expect(() => canonicalJson([, 1])).toThrow(TypeError);
    expect(() => canonicalJson(Array(1))).toThrow(TypeError);
    const withExtra = [1];
    (withExtra as unknown as Record<string, unknown>).note = "dropped";
    expect(() => canonicalJson(withExtra)).toThrow(TypeError);
    const key = Symbol("hidden");
    expect(() => canonicalJson({ a: 1, [key]: 2 })).toThrow(TypeError);
    // JSON.stringify(-0) is "0", so two values JavaScript tells apart would
    // hash alike — and identity is the whole job here.
    expect(Object.is(-0, 0)).toBe(false);
    expect(() => canonicalJson({ x: -0 })).toThrow(TypeError);
  });
});

describe("AgentCard", () => {
  test("hashes the same however the author ordered the keys", () => {
    const reordered = {
      capabilities: card.capabilities,
      model: card.model,
      instructions: card.instructions,
      role: card.role,
    };
    expect(cardHash(agentCardSchema.parse(reordered))).toBe(
      cardHash(agentCardSchema.parse(card)),
    );
  });

  test("changing any part of the card changes the hash", () => {
    const changed = { ...card, instructions: "다르게 행동한다." };
    expect(cardHash(agentCardSchema.parse(changed))).not.toBe(
      cardHash(agentCardSchema.parse(card)),
    );
  });

  test("an omitted default hashes like the value spelled out", () => {
    expect(
      cardHash(agentCardSchema.parse({ ...card, language: "follow-user" })),
    ).toBe(cardHash(agentCardSchema.parse(card)));
    expect(
      cardHash(agentCardSchema.parse({ ...card, language: "en" })),
    ).not.toBe(cardHash(agentCardSchema.parse(card)));
  });

  test("an unset optional stays absent rather than becoming undefined", () => {
    // canonicalJson throws on undefined, so a parser that materialised the key
    // would fail the hash outright instead of quietly re-hashing every card.
    const parsed = agentCardSchema.parse(card);
    expect(Object.hasOwn(parsed.capabilities, "tool_policy")).toBe(false);
    expect(parsed.language).toBe("follow-user");
    expect("rules" in parsed).toBe(false);
  });

  test("a new card cannot carry a tone", () => {
    const withTone = { ...card, tone: "공손하게" };
    expect(agentCardSchema.safeParse(withTone).success).toBe(false);
    expect(
      createAgentRequestSchema.safeParse({
        slug: "finance",
        name: "Finance",
        card: withTone,
      }).success,
    ).toBe(false);
    expect(updateAgentRequestSchema.safeParse({ card: withTone }).success).toBe(
      false,
    );
  });

  test("a stored card with a tone reads without it", () => {
    const stored = storedAgentCardSchema.parse({ ...card, tone: "공손하게" });
    expect(Object.hasOwn(stored, "tone")).toBe(false);
    expect(stored).toEqual(agentCardSchema.parse(card));
    expect(storedAgentCardSchema.parse(card)).toEqual(
      agentCardSchema.parse(card),
    );
    expect(
      storedAgentCardSchema.safeParse({ ...card, api_key: "x" }).success,
    ).toBe(false);
  });

  describe("a card from before the built-in tool fields were dropped", () => {
    const old = {
      ...card,
      capabilities: {
        tools: ["Read", "Grep"],
        mcp: [{ server: "docs" }],
        forbidden: ["Bash"],
        tool_policy: {
          default: { builtin: "deny", mcp: "deny" },
          per_tool: { Read: "ask", mcp__docs__search: "allow" },
        },
        credential_refs: ["docs"],
      },
    };
    const current = {
      ...card,
      capabilities: {
        mcp: [{ server: "docs" }],
        tool_policy: { per_tool: { mcp__docs__search: "allow" } },
      },
    };

    test("a request with the old fields is accepted and keeps only MCP entries", () => {
      const parsed = agentCardRequestSchema.parse(old);
      expect(parsed).toEqual(agentCardSchema.parse(current));
      expect(Object.hasOwn(parsed.capabilities, "tools")).toBe(false);
      expect(
        createAgentRequestSchema.shape.card.parse(old).capabilities,
      ).toEqual(parsed.capabilities);
    });

    test("a request whose old fields held nothing for MCP has no policy at all", () => {
      const parsed = agentCardRequestSchema.parse({
        ...card,
        capabilities: {
          tools: null,
          mcp: null,
          forbidden: ["Bash"],
          tool_policy: {
            default: { builtin: "ask" },
            per_tool: { Read: "ask" },
          },
        },
      });
      expect(parsed).toEqual(agentCardSchema.parse(card));
      expect(Object.hasOwn(parsed.capabilities, "tool_policy")).toBe(false);
    });

    test("what is wrong besides the dropped fields is still refused", () => {
      for (const capabilities of [
        { ...old.capabilities, mcp: [] },
        { ...old.capabilities, extra: true },
        {
          ...old.capabilities,
          tool_policy: { per_tool: { mcp__docs__search: "auto" } },
        },
        { ...old.capabilities, tool_policy: "allow" },
        {
          ...old.capabilities,
          tool_policy: { per_tools: { mcp__docs__search: "deny" } },
        },
        { ...old.capabilities, forbidden: "Bash" },
      ]) {
        expect(
          agentCardRequestSchema.safeParse({ ...card, capabilities }).success,
        ).toBe(false);
      }
      expect(
        agentCardRequestSchema.safeParse({ ...old, api_key: "x" }).success,
      ).toBe(false);
    });

    test("a stored card reads without them, and its stored JSON is not touched", () => {
      const before = canonicalJson(old);
      expect(storedAgentCardSchema.parse(old)).toEqual(
        withToolPolicy(agentCardSchema.parse(current)),
      );
      expect(canonicalJson(old)).toBe(before);
    });

    test("a policy that names no tool says none differs, and is not left out", () => {
      const sent = (tool_policy: unknown) =>
        agentCardRequestSchema.parse({
          ...card,
          capabilities: { mcp: null, tool_policy },
        }).capabilities.tool_policy;
      expect(sent({ per_tool: {} })).toEqual({ per_tool: {} });
      expect(sent({ builtin: { shell: "block" } })).toEqual({
        builtin: { shell: "block" },
      });
    });

    test("the request schema documents the new shape", () => {
      const schema = z.toJSONSchema(createAgentRequestSchema, { io: "input" });
      const body = JSON.stringify(schema);
      expect(body).not.toContain('"credential_refs"');
      expect(body).not.toContain('"tools"');
    });
  });

  describe("the removed forbidden list", () => {
    const sending = (forbidden: unknown) => ({
      ...card,
      capabilities: { ...card.capabilities, forbidden },
    });

    test("a card read back has no forbidden field, even when the stored one held MCP tools", () => {
      const stored = sending(["mcp__docs__delete"]);
      const read = storedAgentCardSchema.parse(stored);
      expect(Object.hasOwn(read.capabilities, "forbidden")).toBe(false);
      expect(read).toEqual(agentCardSchema.parse(card));
      expect(
        JSON.stringify(z.toJSONSchema(agentDetailSchema, { io: "output" })),
      ).not.toContain('"forbidden":');
    });

    test("an empty list or built-in names only, as older consoles sent, is dropped", () => {
      for (const forbidden of [[], ["Bash"], ["Read", "Edit"]]) {
        const parsed = agentCardRequestSchema.parse(sending(forbidden));
        expect(Object.hasOwn(parsed.capabilities, "forbidden")).toBe(false);
        expect(cardHash(parsed)).toBe(cardHash(agentCardSchema.parse(card)));
      }
    });

    const refusedAs = (forbidden: unknown) =>
      [
        createAgentRequestSchema.safeParse({
          slug: "finance",
          name: "Finance",
          managing_team_id: TEAM,
          card: sending(forbidden),
        }),
        updateAgentRequestSchema.safeParse({ card: sending(forbidden) }),
      ].map((result) =>
        result.error?.issues.map((issue) => ({
          path: issue.path.join("."),
          message: issue.message,
          code: issue.code === "custom" ? issue.params?.code : undefined,
        })),
      );

    test("an MCP tool name is refused on create and update with the MCP issue code", () => {
      for (const forbidden of [
        ["mcp__docs__delete"],
        ["Bash", "mcp__docs__delete"],
        [5, "mcp__docs__delete"],
      ])
        for (const issues of refusedAs(forbidden))
          expect(issues).toEqual([
            {
              path: "card.capabilities.forbidden",
              message: CARD_FORBIDDEN_REMOVED_MESSAGE,
              code: "card_forbidden_mcp",
            },
          ]);
    });

    test("a shape that is not a list of names is a plain format error, not the MCP guidance", () => {
      for (const forbidden of [[1], {}, "mcp__docs__delete", "Bash", [["x"]]])
        for (const issues of refusedAs(forbidden))
          expect(issues).toEqual([
            {
              path: "card.capabilities.forbidden",
              message: "capabilities.forbidden must be a list of tool names",
              code: "card_forbidden_shape",
            },
          ]);
    });

    test("null, an empty list and built-in names are accepted", () => {
      for (const forbidden of [null, undefined, [], ["Bash"], ["Read", "Edit"]])
        for (const issues of refusedAs(forbidden))
          expect(issues).toBeUndefined();
    });
  });

  test("has nowhere to put a credential", () => {
    expect(
      agentCardSchema.safeParse({ ...card, api_key: "sk-live-example" })
        .success,
    ).toBe(false);
    expect(
      agentCardSchema.safeParse({
        ...card,
        capabilities: { ...card.capabilities, token: "t" },
      }).success,
    ).toBe(false);
  });

  test("rejects an empty or oversized card body", () => {
    expect(
      agentCardSchema.safeParse({ ...card, instructions: "" }).success,
    ).toBe(false);
    expect(
      agentCardSchema.safeParse({ ...card, instructions: "a".repeat(20_001) })
        .success,
    ).toBe(false);
    expect(agentCardSchema.safeParse({ ...card, model: "" }).success).toBe(
      false,
    );
  });

  test("holds no built-in tool field: the runtime decides the tools", () => {
    const parsed = agentCardSchema.safeParse({
      ...card,
      capabilities: { ...card.capabilities, tools: ["Read"] },
    });
    expect(parsed.success).toBe(false);
    for (const capabilities of [
      { ...card.capabilities, forbidden: ["Bash"] },
      {
        ...card.capabilities,
        tool_policy: { per_tool: { Read: "allow" } },
      },
      {
        ...card.capabilities,
        tool_policy: { default: { mcp: "deny" }, per_tool: {} },
      },
    ]) {
      expect(agentCardSchema.safeParse({ ...card, capabilities }).success).toBe(
        false,
      );
    }
  });

  test("names at most one catalog MCP server, and null for none", () => {
    expect(
      agentCardSchema.safeParse({
        ...card,
        capabilities: { mcp: [{ server: "notion" }] },
      }).success,
    ).toBe(true);
    for (const mcp of [
      [],
      ["notion"],
      [{ server: "notion" }, { server: "fake" }],
      [{ server: "a__b" }],
      [{ server: "notion", url: "https://x.test" }],
    ]) {
      expect(
        agentCardSchema.safeParse({
          ...card,
          capabilities: { mcp },
        }).success,
      ).toBe(false);
    }
  });

  test("the retired rules are read from a card that holds some, stay out of the instructions, and are dropped from a request", () => {
    const rules = [
      { id: "r1", text: "수치는 항상 출처를 단다.", source: "correction" },
    ];
    const old = { ...card, agents_md: "표로 쓴다.", rules };
    expect(storedAgentCardSchema.parse(old)).toMatchObject({
      agents_md: "표로 쓴다.",
      rules,
    });
    const { rules: _retired, ...current } = old;
    for (const sent of [old, { ...old, rules: [] }]) {
      expect(agentCardRequestSchema.parse(sent)).toStrictEqual(
        agentCardRequestSchema.parse(current),
      );
    }
    expect("rules" in storedAgentCardSchema.parse({ ...old, rules: [] })).toBe(
      false,
    );
    expect(
      JSON.stringify(z.toJSONSchema(createAgentRequestSchema, { io: "input" })),
    ).not.toContain('"rules"');
  });
});

describe("behaviorKey", () => {
  const key = (capabilities: Record<string, unknown>) =>
    behaviorKey(
      agentCardSchema.parse({ ...card, capabilities }),
      "claude-sonnet-5",
      "coding",
    );
  const base = { mcp: null };

  test("leaves the tool policy out, which is the agent's own", () => {
    const mcp = { ...base, tool_policy: { per_tool: { mcp__a__b: "block" } } };
    expect(key(mcp)).toBe(key(base));
  });

  test("keeps agents_md, still leaving the legacy role, instructions and rules out", () => {
    const keyOf = (extra: Record<string, unknown>) =>
      behaviorKey(
        agentCardSchema.parse({ ...card, ...extra }),
        "claude-sonnet-5",
        "coding",
      );
    expect(keyOf({ agents_md: "보고서는 표로 쓴다." })).not.toBe(keyOf({}));
    const rules = [{ id: "r1", text: "출처를 단다.", source: "user" }];
    expect(keyOf({ instructions: "다르게", role: "다른 역할", rules })).toBe(
      keyOf({}),
    );
  });
});

describe("agents_md", () => {
  test("a card without it keeps the hash it had before the field existed", () => {
    const parsed = agentCardSchema.parse(card);
    expect("agents_md" in parsed).toBe(false);
    expect(
      cardHash(agentCardSchema.parse({ ...card, agents_md: "표로 쓴다." })),
    ).not.toBe(cardHash(parsed));
  });

  test("a stored card and a request read it back as written", () => {
    const text = "# 역할\n\n재무 보고서를 요약한다.";
    expect(
      storedAgentCardSchema.parse({ ...card, agents_md: text }).agents_md,
    ).toBe(text);
    expect(
      agentCardRequestSchema.parse({ ...card, agents_md: text }).agents_md,
    ).toBe(text);
  });

  test("refuses empty text and a NUL, which jsonb cannot hold", () => {
    for (const agents_md of ["", "a\u0000b", 1]) {
      expect(agentCardSchema.safeParse({ ...card, agents_md }).success).toBe(
        false,
      );
    }
  });

  test("takes 256 KiB of UTF-8 and refuses one byte more", () => {
    const accepts = (agents_md: string) =>
      agentCardRequestSchema.safeParse({ ...card, agents_md }).success;
    const full = "a".repeat(REPOSITORY_INSTRUCTIONS_MAX_BYTES);
    expect(accepts(full)).toBe(true);
    expect(accepts(`${full}a`)).toBe(false);
    // Bytes, not characters: three-byte characters reach the line sooner.
    const korean = "가".repeat(
      Math.floor(REPOSITORY_INSTRUCTIONS_MAX_BYTES / 3),
    );
    expect(accepts(korean)).toBe(true);
    expect(accepts(`${korean}가`)).toBe(false);
  });

  test("warns past 40,000 characters and never at or under it", () => {
    const atLine = "가".repeat(REPOSITORY_INSTRUCTIONS_WARN_LENGTH);
    expect(agentsMdWarnings(undefined)).toEqual([]);
    expect(agentsMdWarnings(atLine)).not.toContain("agents_md_long");
    expect(agentsMdWarnings(`${atLine}a`)).toContain("agents_md_long");
  });

  test("warns when a conversation turn cannot carry them, by length and by escaped bytes", () => {
    const past = "agents_md_past_conversation_turn";
    const korean = "가".repeat(40_000);
    expect(agentsMdWarnings(korean)).toEqual([]);
    expect(agentsMdWarnings(`${korean}a`)).toContain(past);
    const ascii = "a".repeat(120_000);
    expect(agentsMdWarnings(ascii)).not.toContain(past);
    expect(agentsMdWarnings(`${ascii}a`)).toContain(past);
    // A line break and a quote are two bytes each in a request.
    const escaped = '\n"'.repeat(30_000);
    expect(agentsMdWarnings(escaped)).not.toContain(past);
    expect(agentsMdWarnings(`${escaped}a`)).toContain(past);
  });

  test("what a turn may start from is its own bound and its instructions' bytes, by length and by escaped bytes", () => {
    const ascii = "a".repeat(CONVERSATION_TURN_FRESH_TEXT_MAX);
    expect(conversationFreshTextExcess(ascii)).toBe(0);
    expect(conversationFreshTextExcess(`${ascii}ab`)).toBe(2);
    expect(conversationFreshTextExcess(`${ascii}ab`, 2)).toBe(0);
    // Two quotes around the text.
    const korean = "가".repeat(
      CONVERSATION_TOPIC_SESSION_MAX_BYTES / 2 / 3 - 1,
    );
    expect(conversationFreshTextExcess(`${korean}a`)).toBe(0);
    expect(conversationFreshTextExcess(`${korean}a가`)).toBe(3);
    expect(conversationFreshTextExcess(`${korean}a가`, 3)).toBe(0);
  });

  test("a save answer's warnings are absent or name at least one known warning", () => {
    const warnings = saveAgentResponseSchema.shape.warnings;
    expect(warnings.parse(undefined)).toBeUndefined();
    expect(warnings.parse(["agents_md_long"])).toEqual(["agents_md_long"]);
    for (const refused of [[], ["other"]]) {
      expect(warnings.safeParse(refused).success).toBe(false);
    }
  });
});

describe("tool policy", () => {
  test("defaults to built-in allow and MCP ask", () => {
    expect(DEFAULT_TOOL_POLICY).toEqual({ builtin: "allow", mcp: "ask" });
  });

  test("a card names a permission per MCP tool and built-in group and nothing else", () => {
    const named = {
      per_tool: {
        mcp__docs__read: "ask",
        mcp__docs__search: "block",
        mcp__docs__write: "deny",
      },
      builtin: { file_edit: "ask" },
    };
    expect(
      agentCardSchema.parse({
        ...card,
        capabilities: { ...card.capabilities, tool_policy: named },
      }).capabilities.tool_policy,
    ).toEqual(named as CardToolPolicy);
    for (const tool_policy of [
      { builtin: { shell: "deny" } },
      { builtin: { Bash: "block" } },
      { per_tool: { mcp__docs__read: "auto" } },
      { per_tool: { Read: "allow" } },
      { default: { mcp: "deny" }, per_tool: {} },
      { per_tool: {}, rules: [] },
    ]) {
      expect(
        agentCardSchema.safeParse({
          ...card,
          capabilities: { ...card.capabilities, tool_policy },
        }).success,
      ).toBe(false);
    }
  });

  test("a release pins both defaults and a policy per tool", () => {
    expect(policyPinsSchema.parse(PINS)).toEqual(PINS);
    // A release stored before tool policies existed still reads.
    expect(policyPinsSchema.parse({})).toEqual({});
    for (const pins of [
      { tools: {} },
      { tools: { per_tool: { Read: "allow" } } },
      { tools: { default: { builtin: "allow" }, per_tool: {} } },
      { tools: { ...PINS.tools, per_tool: { Read: "maybe" } } },
      { ...PINS, extra: true },
    ]) {
      expect(policyPinsSchema.safeParse(pins).success).toBe(false);
    }
  });
});

describe("agent, version and release", () => {
  test("names the agent on the row, not inside the immutable card", () => {
    expect(Object.hasOwn(agentCardSchema.parse(card), "name")).toBe(false);
    const agent = agentSchema.parse({
      id: AGENT_ID,
      workspace_id: WORKSPACE_ID,
      slug: "finance-analyst",
      name: "재무 분석가",
      description: null,
      managing_team_id: TEAM,
      managing_team_name: "Finance",
      status: "active",
      active_settings_id: null,
      activation_revision: -1,
      packages_enabled: false,
      security_level: "standard",
      docker_policy: "repository",
      agent_account_public_channels: false,
      dm_enabled: true,
      without_manager: false,
      without_manager_since: null,
      created_by: null,
      created_at: AT,
      updated_at: AT,
    });
    expect(agent.activation_revision).toBe(-1);
    expect(
      agentSchema.safeParse({ ...agent, activation_revision: -2 }).success,
    ).toBe(false);
    expect(agentSchema.safeParse({ ...agent, team: "finance" }).success).toBe(
      false,
    );
    expect(
      agentSchema.safeParse({ ...agent, slug: "Finance Analyst" }).success,
    ).toBe(false);
    expect(agentSchema.safeParse({ ...agent, status: "deleted" }).success).toBe(
      false,
    );
  });

  test("a version pins the card by hash", () => {
    const version = agentVersionSchema.parse({
      id: VERSION_ID,
      agent_id: AGENT_ID,
      version_no: 1,
      card,
      content_sha256: cardHash(agentCardSchema.parse(card)),
      created_by: null,
      created_at: AT,
    });
    expect(version.content_sha256).toHaveLength(64);
    expect(
      agentVersionSchema.safeParse({ ...version, content_sha256: "nothex" })
        .success,
    ).toBe(false);
    expect(
      agentVersionSchema.safeParse({ ...version, version_no: 0 }).success,
    ).toBe(false);
  });

  test("a release carries the resolved runtime config, never a credential value", () => {
    const release = agentReleaseSchema.parse({
      id: "rel_9f2c",
      agent_id: AGENT_ID,
      version_id: VERSION_ID,
      card_sha256: "a".repeat(64),
      connection_id: "fake-messages",
      repository_id: null,
      runtime_config_snapshot: {
        model: "claude-sonnet-5",
        api_key_ref: "env:KEY",
      },
      effective_tools: { tools: ["Read"], mcp: [] },
      policy_pins: PINS,
      instructions_snapshot: null,
      created_by: null,
      created_at: AT,
      approved_by: null,
      approved_at: null,
      label: "2026-10-30_14:30:28",
      activated_at: null,
      deactivated_at: null,
    });
    expect(release.effective_tools.tools).toEqual(["Read"]);
    for (const [label, ok] of [
      ["2026-10-30_14:30:28-2", true],
      ["2026-10-30_14:30:28-12", true],
      ["2026-10-30_14:30:28-1", false],
      ["2026-10-30 14:30:28", false],
      ["v1", false],
    ] as const) {
      expect(agentReleaseSchema.safeParse({ ...release, label }).success).toBe(
        ok,
      );
    }
    expect(
      agentReleaseSchema.safeParse({
        ...release,
        effective_tools: { tools: [] },
      }).success,
    ).toBe(false);
    expect(
      agentReleaseSchema.safeParse({ ...release, note: null }).success,
    ).toBe(false);
  });

  test("a release carries no pull request settings: the request is strict, so they are refused, not dropped", () => {
    const request = (extra: object) =>
      createAgentReleaseRequestSchema.safeParse({
        version_id: VERSION_ID,
        connection_id: "fake-messages",
        ...extra,
      });
    expect(request({}).success).toBe(true);
    for (const key of [
      "pull_request",
      "pull_request_template",
      "formatting",
      "template",
      "template_name",
    ]) {
      expect(
        request({
          [key]: { formatting: "off", template: null, template_name: null },
        }).success,
      ).toBe(false);
    }
  });

  test("a release request carrying a note is refused", () => {
    const request = (extra: Record<string, unknown>) =>
      createAgentReleaseRequestSchema.safeParse({
        version_id: VERSION_ID,
        connection_id: "fake-messages",
        ...extra,
      }).success;
    expect(request({})).toBe(true);
    expect(request({ note: "hotfix" })).toBe(false);
    expect(request({ note: null })).toBe(false);
  });

  test("a release request carrying a repository or GitHub settings is refused", () => {
    const request = {
      version_id: VERSION_ID,
      connection_id: "fake-messages",
    };
    for (const extra of [
      { repository_id: "sample-app" },
      { repository_id: null },
      { github: { repositories: [] } },
    ]) {
      expect(
        createAgentReleaseRequestSchema.safeParse({ ...request, ...extra })
          .success,
      ).toBe(false);
    }
  });

  test("saved settings may not allow a workflow on an agent/ branch or twice; a stored pin still reads", () => {
    const github = (actions_allow: unknown[]) => ({
      repositories: ["sample-app"],
      features: {
        workflows: false,
        actions: true,
        checks: false,
        review: false,
      },
      actions_allow,
    });
    const request = (actions_allow: unknown[]) =>
      agentGitHubSettingsInputSchema.safeParse(github(actions_allow)).success;
    expect(request([{ workflow: "ci.yml", ref: "release/*" }])).toBe(true);
    // The retired approval switch is no longer a field a client sends.
    for (const push_approval of [true, false]) {
      expect(
        agentGitHubSettingsInputSchema.safeParse({
          ...github([]),
          push_approval,
        }).success,
      ).toBe(false);
    }
    expect(request([{ workflow: "ci.yml", ref: "agent/fix" }])).toBe(false);
    expect(request([{ workflow: "ci.yml" }, { workflow: "ci.yml" }])).toBe(
      false,
    );
    expect(
      agentGitHubSchema.safeParse(
        github([
          { workflow: "ci.yml", ref: "agent/*" },
          { workflow: "ci.yml", ref: "agent/*" },
        ]),
      ).success,
    ).toBe(true);
  });

  test("a sent name is trimmed and whitespace alone refused; an empty description is none", () => {
    expect(
      updateAgentRequestSchema.parse({ name: " 재무 ", description: "" }),
    ).toEqual({ name: "재무", description: null });
    expect(updateAgentRequestSchema.safeParse({ name: "  " }).success).toBe(
      false,
    );
    expect(agentSchema.shape.name.safeParse(" padded ").success).toBe(true);
  });

  test("a release snapshot has no room for a live credential", () => {
    const release = {
      id: "rel_9f2c",
      agent_id: AGENT_ID,
      version_id: VERSION_ID,
      card_sha256: "a".repeat(64),
      connection_id: "fake-messages",
      repository_id: null,
      runtime_config_snapshot: { model: "claude-sonnet-5" },
      effective_tools: { tools: ["Read"], mcp: [] },
      policy_pins: PINS,
      instructions_snapshot: null,
      created_by: null,
      created_at: AT,
      approved_by: null,
      approved_at: null,
      label: "2026-10-30_14:30:28",
      activated_at: null,
      deactivated_at: null,
    };
    // This is the repository's own ClaudeRuntimeConfig shape: handing a
    // resolved runtime config straight to the release used to persist the key.
    expect(
      agentReleaseSchema.safeParse({
        ...release,
        runtime_config_snapshot: {
          endpoint: "https://api.anthropic.com",
          profile: { kind: "anthropic", auth: { kind: "api_key", value: "x" } },
        },
      }).success,
    ).toBe(false);
    expect(
      agentReleaseSchema.safeParse({
        ...release,
        runtime_config_snapshot: { headers: [{ authorization: "Bearer x" }] },
      }).success,
    ).toBe(false);
    // A resolved MCP environment hides live values behind names no word list
    // can recognise, so the container itself has no place in a release.
    expect(
      agentReleaseSchema.safeParse({
        ...release,
        runtime_config_snapshot: {
          mcpServers: { notion: { env: { NOTION_API: "live-value" } } },
        },
      }).success,
    ).toBe(false);
    // The names that actually appear in a runtime config are compound.
    for (const key of [
      "api_key",
      "apiKey",
      "client_secret",
      "signing_secret",
      "botToken",
      "secretAccessKey",
      "private_key",
    ]) {
      expect(
        agentReleaseSchema.safeParse({
          ...release,
          runtime_config_snapshot: { [key]: "x" },
        }).success,
      ).toBe(false);
    }
    // An acronym must not swallow the word after it.
    for (const key of ["APIKey", "JWTToken", "AWSSecretKey"]) {
      expect(
        agentReleaseSchema.safeParse({
          ...release,
          runtime_config_snapshot: { [key]: "x" },
        }).success,
      ).toBe(false);
    }
    // A reference is how a credential is meant to travel, and naming the
    // scheme is not holding it.
    expect(
      agentReleaseSchema.safeParse({
        ...release,
        runtime_config_snapshot: {
          api_key_ref: "env:ANTHROPIC_API_KEY",
          auth_kind: "api_key",
        },
      }).success,
    ).toBe(true);
    // The `_ref` suffix is an exemption from the word scan, so the value has
    // to actually be a reference — otherwise it is the easiest way through.
    expect(
      agentReleaseSchema.safeParse({
        ...release,
        runtime_config_snapshot: { api_key_ref: "sk-live-example" },
      }).success,
    ).toBe(false);
  });

  test("an instruction snapshot holds at most the judgment's share, and only text reaches a judgment", () => {
    const text = (body: string) => ({
      kind: "text",
      repository_id: "app",
      commit: "c".repeat(40),
      file: "AGENTS.md",
      text: body,
      bytes: 99_999,
      truncated: true,
    });
    expect(
      releaseInstructionsSchema.safeParse(
        text("가".repeat(Math.floor(JUDGMENT_INSTRUCTIONS_MAX_BYTES / 3))),
      ).success,
    ).toBe(true);
    expect(
      releaseInstructionsSchema.safeParse(
        text("a".repeat(JUDGMENT_INSTRUCTIONS_MAX_BYTES + 1)),
      ).success,
    ).toBe(false);
    expect(
      releaseInstructionsSchema.safeParse({
        kind: "read_failed",
        repository_id: "app",
        reason: "rate_limited",
      }).success,
    ).toBe(false);
    expect(
      judgmentInstructionsOf(releaseInstructionsSchema.parse(text("규칙"))),
    ).toBe("규칙");
    expect(
      judgmentInstructionsOf(releaseInstructionsSchema.parse(text("  "))),
    ).toBeNull();
    expect(judgmentInstructionsOf({ kind: "no_repository" })).toBeNull();
    expect(judgmentInstructionsOf(null)).toBeNull();
  });

  test("a release snapshot must be hashable, since its id is the hash", () => {
    const release = {
      id: "rel_9f2c",
      agent_id: AGENT_ID,
      version_id: VERSION_ID,
      card_sha256: "a".repeat(64),
      connection_id: "fake-messages",
      repository_id: null,
      runtime_config_snapshot: { model: "claude-sonnet-5" },
      effective_tools: { tools: ["Read"], mcp: [] },
      policy_pins: PINS,
      instructions_snapshot: null,
      created_by: null,
      created_at: AT,
      approved_by: null,
      approved_at: null,
      label: "2026-10-30_14:30:28",
      activated_at: null,
      deactivated_at: null,
    };
    // A snapshot canonicalJson refuses is a release that parses and then has
    // no identity, so the two rules have to be the same rule.
    for (const snapshot of [
      { released_at: new Date(AT) },
      { retries: 10n },
      { nested: [1, undefined] },
      { limit: Number.POSITIVE_INFINITY },
    ]) {
      expect(
        agentReleaseSchema.safeParse({
          ...release,
          runtime_config_snapshot: snapshot,
        }).success,
      ).toBe(false);
    }
  });

  test("activation is a compare-and-swap on the agent's revision", () => {
    expect(
      activateAgentRequestSchema.parse({
        settings_id: "sha256:abc",
        expected_revision: -1,
      }).expected_revision,
    ).toBe(-1);
    expect(
      activateAgentRequestSchema.safeParse({ settings_id: "sha256:abc" })
        .success,
    ).toBe(false);
    expect(
      activateAgentRequestSchema.safeParse({
        settings_id: "sha256:abc",
        expected_revision: -2,
      }).success,
    ).toBe(false);
  });

  test("request bodies stay closed and never empty", () => {
    expect(
      createAgentRequestSchema.safeParse({
        slug: "finance-analyst",
        name: "재무 분석가",
        managing_team_id: TEAM,
        card,
      }).success,
    ).toBe(true);
    expect(
      createAgentRequestSchema.safeParse({
        slug: "finance-analyst",
        name: "재무 분석가",
        managing_team_id: TEAM,
      }).success,
    ).toBe(false);
    expect(
      createAgentRequestSchema.safeParse({
        slug: "finance-analyst",
        name: "재무 분석가",
        card,
      }).error?.issues,
    ).toMatchObject([
      { path: ["managing_team_id"], message: "managing_team_id is required" },
    ]);
    expect(updateAgentRequestSchema.safeParse({}).success).toBe(false);
    expect(updateAgentRequestSchema.safeParse({ team: null }).success).toBe(
      false,
    );
    expect(updateAgentRequestSchema.safeParse({ card }).success).toBe(true);
  });

  test("an update may carry a security level alone, one of the three; the agent always carries one", () => {
    for (const security_level of ["reduced", "standard", "highest"] as const) {
      expect(updateAgentRequestSchema.parse({ security_level })).toEqual({
        security_level,
      });
    }
    for (const security_level of ["maximum", "HIGHEST", "", null, 1]) {
      expect(
        updateAgentRequestSchema.safeParse({ security_level }).success,
      ).toBe(false);
    }
    const agent = {
      id: AGENT_ID,
      workspace_id: WORKSPACE_ID,
      slug: "finance-analyst",
      name: "재무 분석가",
      description: null,
      managing_team_id: TEAM,
      managing_team_name: "Finance",
      status: "active",
      active_settings_id: null,
      activation_revision: -1,
      packages_enabled: false,
      security_level: "highest",
      docker_policy: "blocked",
      agent_account_public_channels: false,
      dm_enabled: true,
      without_manager: false,
      without_manager_since: null,
      created_by: null,
      created_at: AT,
      updated_at: AT,
    };
    expect(agentSchema.parse(agent).security_level).toBe("highest");
    expect(agentSchema.parse(agent).docker_policy).toBe("blocked");
    // An older api sends none: the reader sees the default.
    const { docker_policy: _policy, ...older } = agent;
    expect(agentSchema.parse(older).docker_policy).toBe("repository");
    expect(
      agentSchema.safeParse({ ...agent, docker_policy: "allowed" }).success,
    ).toBe(false);
    const { security_level: _level, ...without } = agent;
    expect(agentSchema.safeParse(without).success).toBe(false);
    expect(
      agentSchema.safeParse({ ...agent, security_level: "maximum" }).success,
    ).toBe(false);
  });

  // Saving without it would answer as if the switch were stored.
  test("an update that names the removed automatic model move switch is refused, whatever else it changes", () => {
    for (const value of [true, false]) {
      expect(
        updateAgentRequestSchema.safeParse({
          name: "재무",
          auto_model_migration: value,
        }).success,
      ).toBe(false);
    }
    expect(updateAgentRequestSchema.safeParse({ name: "재무" }).success).toBe(
      true,
    );
  });

  test("a description is the row's: up to 2000 characters, null clears it on update", () => {
    const create = (description: unknown) =>
      createAgentRequestSchema.safeParse({
        slug: "finance-analyst",
        name: "재무 분석가",
        description,
        managing_team_id: TEAM,
        card,
      }).success;
    expect(create("x".repeat(2000))).toBe(true);
    expect(create("")).toBe(true);
    expect(create("x".repeat(2001))).toBe(false);
    expect(create("a\u0000b")).toBe(false);
    expect(create(null)).toBe(false);
    expect(
      updateAgentRequestSchema.safeParse({ description: null }).success,
    ).toBe(true);
    expect(
      updateAgentRequestSchema.safeParse({ description: "x".repeat(2001) })
        .success,
    ).toBe(false);
  });
});

describe("card read and request shapes", () => {
  const { role: _role, instructions: _instructions, ...bare } = card;

  test("a stored card reads without role and instructions, and drops the retired agent_instructions key", () => {
    expect(storedAgentCardSchema.parse(bare)).toMatchObject({
      model: card.model,
    });
    for (const retired of ["Answer in Korean.", "", "x".repeat(20_001)]) {
      const read = storedAgentCardSchema.parse({
        ...bare,
        agent_instructions: retired,
      });
      expect(read).toEqual(storedAgentCardSchema.parse(bare));
      expect("agent_instructions" in read).toBe(false);
    }
    // The strict card schema itself no longer knows the key.
    expect(
      agentCardSchema.safeParse({ ...bare, agent_instructions: "x" }).success,
    ).toBe(false);
  });

  // Writing this shape waited for the rollback floor (bc5f14ad): every image
  // since reads a card without role and instructions.
  test("a request writes the read shape, and an edit may send a stored card back", () => {
    const body = (requestCard: unknown) => ({
      slug: "finance-analyst",
      name: "재무 분석가",
      managing_team_id: TEAM,
      card: requestCard,
    });
    expect(createAgentRequestSchema.safeParse(body(bare)).success).toBe(true);
    // A client from before the field was retired may still send it: the key is
    // dropped, never stored.
    const sentOld = createAgentRequestSchema.parse(
      body({ ...bare, agent_instructions: "Answer in Korean." }),
    );
    expect(sentOld.card).toEqual(
      createAgentRequestSchema.parse(body(bare)).card,
    );
    expect("agent_instructions" in sentOld.card).toBe(false);
    expect(
      updateAgentRequestSchema.safeParse({
        card: { ...card, agent_instructions: "x".repeat(20_001) },
      }).success,
    ).toBe(true);
    expect(
      updateAgentRequestSchema.safeParse({ card: { ...card, secret: "x" } })
        .success,
    ).toBe(false);
  });
});

describe("agent list summary", () => {
  const agent = {
    id: AGENT_ID,
    workspace_id: WORKSPACE_ID,
    slug: "finance-analyst",
    name: "재무 분석가",
    description: "분기 보고서를 읽는다",
    managing_team_id: TEAM,
    managing_team_name: "Finance",
    status: "active",
    active_settings_id: null,
    activation_revision: -1,
    packages_enabled: false,
    security_level: "standard",
    docker_policy: "repository",
    agent_account_public_channels: false,
    dm_enabled: true,
    without_manager: false,
    without_manager_since: null,
    created_by: null,
    created_at: AT,
    updated_at: AT,
    activation: "draft",
  } as const;
  const summary = {
    version: {
      version_no: 1,
      role: card.role,
      instructions: card.instructions,
      mcp_servers: [],
    },
    connection_id: null,
    settings_label: null,
    settings_model: null,
    managers: ["Kim"],
    needs_input_count: 1,
    running_count: 2,
    parked_wait_count: 0,
    slack_action: "home_unset" as const,
    pending_channel_count: 0,
    engine: "other_runtime",
    channels: ["slack" as const, "github" as const],
  };

  test("is asked for, and a page without it is the agents and their activation", () => {
    expect(listAgentsQuerySchema.parse({ limit: 50 })).toEqual({ limit: 50 });
    expect(
      listAgentsQuerySchema.parse({ limit: 50, include: "summary" }).include,
    ).toBe("summary");
    expect(
      listAgentsQuerySchema.safeParse({ limit: 50, include: "detail" }).success,
    ).toBe(false);
    const page = { items: [agent], next_cursor: null };
    expect(listAgentsResponseSchema.parse(page)).toMatchObject(page);
    const { activation: _, ...row } = agent;
    expect(agentSchema.parse(row)).toEqual(row);
    expect(agentListItemSchema.safeParse(row).success).toBe(false);
    expect(
      agentListItemSchema.safeParse({ ...agent, activation: "on" }).success,
    ).toBe(false);
  });

  test("activation is the counts bucket the agent falls in", () => {
    const of = (
      status: "active" | "paused" | "archived",
      active_settings_id: string | null,
    ) => agentActivationOf({ status, active_settings_id });
    expect([
      of("active", null),
      of("active", "sha256:a"),
      of("paused", "sha256:a"),
      of("archived", "sha256:a"),
    ]).toEqual(["draft", "active", "inactive", "inactive"]);
    // Each value is one counts bucket: a paused draft is still a draft.
    expect([of("paused", null), of("archived", null)]).toEqual([
      "draft",
      "inactive",
    ]);
  });

  test("names the engine and the channels, and nothing else as a channel", () => {
    const parse = (patch: object) =>
      agentListItemSchema.safeParse({
        ...agent,
        summary: { ...summary, ...patch },
      }).success;
    expect(parse({ engine: null, channels: [] })).toBe(true);
    expect(parse({ engine: "claude_agent_sdk", channels: ["github"] })).toBe(
      true,
    );
    expect(parse({ engine: "" })).toBe(false);
    expect(parse({ channels: ["web"] })).toBe(false);
    const { channels: _, ...withoutChannels } = summary;
    expect(
      agentListItemSchema.safeParse({ ...agent, summary: withoutChannels })
        .success,
    ).toBe(false);
  });

  test("the session, connection and routine counts are optional and non-negative integers", () => {
    const parse = (patch: object) =>
      agentListItemSchema.safeParse({
        ...agent,
        summary: { ...summary, ...patch },
      }).success;
    // A server older than the fields leaves all three out.
    expect(parse({})).toBe(true);
    expect(
      parse({
        session_count: 74,
        connection_counts: { slack_channels: 2, github_repositories: 3 },
        routine_count: 4,
      }),
    ).toBe(true);
    expect(parse({ session_count: -1 })).toBe(false);
    expect(parse({ session_count: 1.5 })).toBe(false);
    expect(parse({ routine_count: -1 })).toBe(false);
    expect(parse({ connection_counts: { slack_channels: 2 } })).toBe(false);
    expect(
      parse({
        connection_counts: {
          slack_channels: 2,
          github_repositories: 3,
          web: 1,
        },
      }),
    ).toBe(false);
  });

  test("carries a clipped card, never the whole one", () => {
    expect(agentListItemSchema.parse({ ...agent, summary })).toMatchObject({
      ...agent,
      summary,
    });
    const long = "가".repeat(AGENT_SUMMARY_INSTRUCTIONS_MAX + 1);
    expect(
      agentListItemSchema.safeParse({
        ...agent,
        summary: {
          ...summary,
          version: { ...summary.version, instructions: long },
        },
      }).success,
    ).toBe(false);
    expect(
      agentListItemSchema.safeParse({
        ...agent,
        summary: { ...summary, version: { ...summary.version, card } },
      }).success,
    ).toBe(false);
    expect(
      agentListItemSchema.safeParse({
        ...agent,
        summary: { ...summary, key: "x" },
      }).success,
    ).toBe(false);
  });
});

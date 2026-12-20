import { z } from "zod";
import {
  agentsMdSchema,
  CARD_LEGACY_INSTRUCTIONS_MAX_LENGTH,
  REPOSITORY_INSTRUCTIONS_MAX_BYTES,
  REPOSITORY_INSTRUCTIONS_WARN_LENGTH,
} from "../shared/agent-card.ts";
import { isRecord } from "../shared/record.ts";
import { forbiddenIssue } from "./card-forbidden.ts";
import { cardEnvDeclarationSchema } from "./env-variables.ts";

/**
 * The language an agent answers in. `follow-user`, also the default for a
 * card that names none, adds no instruction: the model answers in the
 * person's language. The others add one that holds whatever the person writes.
 */
export const AGENT_CARD_LANGUAGE_VALUES = [
  "follow-user",
  "ko",
  "en",
  "ja",
] as const;
/** The languages that add an instruction; a release records only these or `follow-user`. */
export const RESPONSE_LANGUAGE_VALUES = ["ko", "en", "ja"] as const;
export const AGENT_RULE_SOURCE_VALUES = ["user", "correction"] as const;

export const toolNameSchema = z.string().min(1).max(128);

/**
 * The name of a credential held outside Werft — a secret store entry, a
 * remote MCP server connection — never its value.
 */
export const CREDENTIAL_REF_PATTERN = "^[a-z0-9][a-z0-9._:/-]{0,127}$";
export const credentialRefSchema = z
  .string()
  .regex(
    new RegExp(CREDENTIAL_REF_PATTERN),
    "must be a lowercase credential name, not a value",
  );
export const CREDENTIAL_BINDING_TARGET_VALUES = [
  "agent",
  "agent_identity",
] as const;

/** What happens when the agent calls a tool. The session runtime evaluates it per call. */
export const TOOL_POLICY_VALUES = ["allow", "ask", "deny"] as const;
export const toolPolicySchema = z.enum(TOOL_POLICY_VALUES);

/** Remote MCP server tools are named `mcp__<server>__<tool>` by the SDK. */
export const MCP_TOOL_PREFIX = "mcp__";

export const toolPolicyDefaultsSchema = z
  .object({ builtin: toolPolicySchema, mcp: toolPolicySchema })
  .strict();

/** Same defaults as Managed Agents. */
export const DEFAULT_TOOL_POLICY = {
  builtin: "allow",
  mcp: "ask",
} as const satisfies z.infer<typeof toolPolicyDefaultsSchema>;

export const mcpPrefixedToolNameSchema = toolNameSchema.refine(
  (name) => name.startsWith(MCP_TOOL_PREFIX),
  `must be an ${MCP_TOOL_PREFIX} tool name`,
);

/**
 * A card's say over the MCP tools it calls. Built-in tools are the runtime's
 * and have no entry here.
 */
export const cardToolPolicySchema = z
  .object({ per_tool: z.record(mcpPrefixedToolNameSchema, toolPolicySchema) })
  .strict();

export const agentRuleSchema = z
  .object({
    id: z.string().min(1).max(64),
    text: z.string().min(1).max(2_000),
    source: z.enum(AGENT_RULE_SOURCE_VALUES),
  })
  .strict();

/** Its tools are `mcp__<id>__<tool>`, so the id holds no `__`. */
export const MCP_SERVER_ID_PATTERN = "^[a-z0-9](?:[a-z0-9-]|_(?!_)){0,31}$";
export const mcpServerIdSchema = z
  .string()
  .regex(new RegExp(MCP_SERVER_ID_PATTERN), "must be a catalog MCP server id");
/** Shown wherever an installation catalog MCP entry is refused. */
export const RETIRED_CATALOG_MCP_MESSAGE =
  "설치 카탈로그 MCP는 없어졌다. 워크스페이스 MCP 서버로 등록해 고른다";

/**
 * The installation catalog server a stored card names, or null. The one
 * reader of `capabilities.mcp[0].server`: a session leaves that server, its
 * tools, pins and credential name out, and only a restore brings it back.
 */
export function retiredCatalogServerOf(card: unknown): string | null {
  const capabilities =
    typeof card === "object" && card !== null
      ? (card as { capabilities?: unknown }).capabilities
      : undefined;
  const mcp =
    typeof capabilities === "object" && capabilities !== null
      ? (capabilities as { mcp?: unknown }).mcp
      : undefined;
  const first: unknown = Array.isArray(mcp) ? mcp[0] : undefined;
  const server =
    typeof first === "object" && first !== null
      ? (first as { server?: unknown }).server
      : undefined;
  return typeof server === "string" ? server : null;
}

export const cardMcpServerSchema = z
  .object({ server: mcpServerIdSchema })
  .strict();

/**
 * An agent's MCP settings as a session starts with them (`sessions.mcp_start`).
 * Not strict, so a later field does not make an older image refuse the
 * snapshot; one that does not parse closes the session's MCP.
 */
export const mcpStartSchema = z.object({
  server: mcpServerIdSchema.nullable(),
  allowed_tools: z.array(toolNameSchema),
  credential_refs: z.array(credentialRefSchema),
  /** `agent_mcp_settings.revision` the snapshot was taken from. */
  revision: z.number().int().positive(),
});
export type McpStart = z.infer<typeof mcpStartSchema>;

/**
 * How many workspace servers a reader older than SESSION_WORKSPACE_MCP_SERVERS_MAX
 * takes from a snapshot or a claim. Agents are not held to it.
 */
export const LEGACY_WORKER_MCP_SERVERS = 8;

/**
 * How many workspace servers a reader older than SESSION_EXTENSIONS_BYTES
 * takes from a snapshot or a claim; nothing counts servers now. That reader
 * read a larger snapshot as no servers, and its worker refuses a claim with
 * more, so a claim that holds more (or names servers left out) goes only to
 * a worker that announced `workspace_mcp_ordered`. A claim of more than
 * LEGACY_WORKER_MCP_SERVERS still also needs `workspace_mcp_wide`.
 */
export const SESSION_WORKSPACE_MCP_SERVERS_MAX = 64;

export const agentCapabilitiesSchema = z
  .object({
    /**
     * The remote MCP server the agent calls, by the operator catalog's id
     * (`mcp_servers.<id>`), which fixes its URL, credential and workspaces.
     * Null for none, so a card written before it keeps its content hash.
     */
    mcp: z.array(cardMcpServerSchema).min(1).max(1).nullable(),
    /**
     * Optional, with no default, so a card written before it existed keeps
     * its content hash. Changing it makes a new version, hence a new release.
     */
    tool_policy: cardToolPolicySchema.optional(),
    /**
     * The credentials the agent runs with, by name. Optional for the same
     * reason as `tool_policy`. Each must be bound to the agent before a
     * release of this version activates or starts a session.
     */
    credential_refs: z
      .array(credentialRefSchema)
      .max(32)
      .refine(
        (refs) => new Set(refs).size === refs.length,
        "credential_refs must not repeat a name",
      )
      .optional(),
    /**
     * The variable names the release takes as input; only these reach a
     * session. Optional for the same reason as `tool_policy`.
     */
    env: cardEnvDeclarationSchema.optional(),
  })
  .strict();

/**
 * A card as read: model and capability range. `name` and
 * `description` live on the agent row, not here, so editing them does not
 * mint a new immutable version.
 *
 * `role` and `instructions` never reach a run: new cards leave them out and
 * older ones keep theirs. The agent's own instructions are `agents_md`; the
 * repository's CLAUDE.md / AGENTS.md holds the rest.
 *
 * `.strict()` is what enforces "a card holds no secrets": there is
 * structurally nowhere to put one, and a credential field is rejected rather
 * than silently stored. Credentials stay with the provider connection.
 */
export const agentCardSchema = z
  .object({
    role: z.string().min(1).max(200).optional(),
    instructions: z
      .string()
      .min(1)
      .max(CARD_LEGACY_INSTRUCTIONS_MAX_LENGTH)
      .optional(),
    /** No default, so a card written before it keeps its content hash. */
    agents_md: agentsMdSchema.optional().meta({
      description: `The agent's own instructions in Markdown, written like a CLAUDE.md: who it is, its role and tone, the work it takes on and what it must not do. Refused past ${REPOSITORY_INSTRUCTIONS_MAX_BYTES} UTF-8 bytes; past ${REPOSITORY_INSTRUCTIONS_WARN_LENGTH} characters it is stored and the save answers \`warnings: ["agents_md_long"]\`. Changing it alone makes a new release. The agent's conversation replies read the active release's from their next turn, and the judgment of whether to speak reads its first 4 KiB; work sessions don't read it yet. Too long for a reply to carry, the save also answers \`agents_md_past_conversation_turn\`.`,
    }),
    language: z.enum(AGENT_CARD_LANGUAGE_VALUES).default("follow-user"),
    /** Must be one of the models the release's connection offers. */
    model: z.string().min(1).max(128),
    /**
     * The model the agent's conversation judgments and channel summary folds
     * call, on the release's connection. Absent: `model`. Must be one of the
     * models the connection offers. Not the workspace's decision model.
     */
    judgment_model: z.string().min(1).max(128).optional(),
    capabilities: agentCapabilitiesSchema,
    rules: z.array(agentRuleSchema).default([]),
  })
  .strict();

const isMcpTool = (name: unknown) =>
  typeof name === "string" && name.startsWith(MCP_TOOL_PREFIX);

/**
 * Capabilities as an older client or an older stored card wrote them, without
 * what no longer exists: `tools`, `forbidden`, built-in names in
 * `tool_policy.per_tool`, and `tool_policy.default`. None of them was read
 * when a release is made, so they are dropped rather than refused. MCP
 * `per_tool` entries pass through.
 */
function withoutRetiredToolFields(capabilities: unknown): unknown {
  if (!isRecord(capabilities)) return capabilities;
  const {
    tools: _tools,
    forbidden: _forbidden,
    tool_policy: policy,
    ...rest
  } = capabilities;
  return {
    ...rest,
    ...(policy === undefined ? {} : withoutRetiredPolicy(policy)),
  };
}

/**
 * Only the retired `default` and the built-in `per_tool` names go; any other
 * key stays, so a misspelled one is still refused by the strict schema.
 */
function withoutRetiredPolicy(policy: unknown): { tool_policy?: unknown } {
  if (!isRecord(policy)) return { tool_policy: policy };
  const { default: _default, per_tool: perTool, ...others } = policy;
  const mcp = isRecord(perTool)
    ? Object.fromEntries(
        Object.entries(perTool).filter(([tool]) => isMcpTool(tool)),
      )
    : perTool;
  const kept = {
    ...others,
    ...(mcp === undefined || (isRecord(mcp) && Object.keys(mcp).length === 0)
      ? {}
      : { per_tool: mcp }),
  };
  return Object.keys(kept).length === 0 ? {} : { tool_policy: kept };
}

// The card's `agent_instructions` key is retired: cards saved while it existed
// still hold it, and an older client may still send it. It is dropped, never
// refused, and never reaches a run.
function withoutRetiredCardFields(card: unknown): unknown {
  if (!isRecord(card)) return card;
  const { agent_instructions: _retired, ...rest } = card;
  return { ...rest, capabilities: withoutRetiredToolFields(card.capabilities) };
}

/**
 * The card a request may write: the shape it is read in, so an edit can send
 * back the stored card it started from. A request from before the card lost
 * its built-in tool fields is still accepted; see `withoutRetiredToolFields`.
 * Its documented shape is `agentCardSchema`.
 */
export const agentCardRequestSchema = z.preprocess((card, ctx) => {
  const issue = forbiddenIssue(card, isMcpTool);
  if (issue)
    ctx.addIssue({
      code: "custom",
      path: ["capabilities", "forbidden"],
      message: issue.message,
      params: { code: issue.code },
    });
  return withoutRetiredCardFields(card);
}, agentCardSchema);

/** `capabilities` of a stored card, read by the agent list's summaries. */
export const storedAgentCapabilitiesSchema = z.preprocess(
  withoutRetiredToolFields,
  agentCapabilitiesSchema,
);

/**
 * A card as stored. Cards written before `tone` was dropped still
 * hold it, and cards from before the built-in tool fields were dropped
 * hold those; they are accepted and left out of what is read. The version's
 * `content_sha256` and its releases' `card_sha256` keep hashing the stored
 * card, so nothing re-hashes what this returns.
 */
export const storedAgentCardSchema = z
  .preprocess(
    withoutRetiredCardFields,
    agentCardSchema.extend({ tone: z.string().optional() }),
  )
  .transform(({ tone: _dropped, ...card }): AgentCard => card);

export type AgentCard = z.infer<typeof agentCardSchema>;
export type AgentCardRequest = z.infer<typeof agentCardRequestSchema>;
export type ToolPolicy = z.infer<typeof toolPolicySchema>;

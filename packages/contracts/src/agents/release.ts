import { z } from "zod";
import {
  agentIdSchema,
  agentReleaseIdSchema,
  agentVersionIdSchema,
  canonicalJson,
  sha256HexSchema,
  timestampSchema,
  userIdSchema,
} from "../shared/index.ts";
import {
  toolNameSchema,
  toolPolicyDefaultsSchema,
  toolPolicySchema,
} from "./card.ts";
import { releasePinGitHubSchema } from "./github-policy.ts";
import { releaseInstructionsSchema } from "./release-instructions.ts";

export const effectiveToolsSchema = z
  .object({
    tools: z.array(toolNameSchema),
    mcp: z.array(toolNameSchema),
  })
  .strict();

// A structural guard at the trust boundary, not secret detection: the
// repository's own `ClaudeRuntimeConfig` carries the live key at
// `provider.auth.value`, so handing a resolved config straight to this schema
// used to persist it. Rejecting the key names that hold a credential makes
// that mistake fail loudly at the parse instead of quietly in the database.
//
// The match is on a *word* inside the key, not on the whole key, because the
// names that actually appear are compound: `client_secret`, `signing_secret`,
// `botToken`, `secretAccessKey`. A credential travels as a reference —
// `api_key_ref: "env:ANTHROPIC_API_KEY"` — so a key whose last word is `ref`
// is allowed, and that is the only exemption.
//
// It errs wide on purpose: a false positive is a parse error the author fixes
// by renaming or by storing a reference, a false negative is a live key in an
// immutable row.
//
// `auth`, `env` and `headers` are rejected as whole keys rather than by word.
// They are containers of resolved values — `mcpServers.notion.env.NOTION_API`
// is a live credential under a name no word list can recognise — and a release
// snapshot has no business holding a resolved environment at all: the runtime
// resolves it at launch from `env_ref`. `auth_kind` and `header_order` name
// one of these without holding it, which is why the match is on the whole key.
//
// What this cannot see: a credential under a name that says nothing, at the
// top level (`notion: "live-value"`). The guard is structural — whoever builds
// the release is still the one responsible for not putting it there.
const CREDENTIAL_WORD =
  /^(key|keys|token|tokens|secret|secrets|password|passphrase|credential|credentials)$/i;
const CREDENTIAL_KEY = /^(auth|authorization|env|environment|headers)$/i;

// `signingSecret` → [signing, Secret]; `client_secret` → [client, secret];
// `APIKey` → [API, Key]. Without the second boundary an acronym swallows the
// word after it and `JWTToken` reads as one unknown word.
function keyWords(key: string): string[] {
  return key
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .replace(/([A-Z]+)([A-Z][a-z])/g, "$1 $2")
    .split(/[^A-Za-z0-9]+/)
    .filter((word) => word.length > 0);
}

// `env:ANTHROPIC_API_KEY`, `secret:[REDACTED]`, `vault:kv/data/x#field`. A
// reference names where the value lives; it is not the value.
const REFERENCE_VALUE = /^[a-z][a-z0-9+.-]*:.+$/;

function namesReference(key: string): boolean {
  const last = keyWords(key).at(-1);
  return last !== undefined && /^refs?$/i.test(last);
}

function holdsCredential(key: string): boolean {
  if (CREDENTIAL_KEY.test(key)) return true;
  if (namesReference(key)) return false;
  return keyWords(key).some((word) => CREDENTIAL_WORD.test(word));
}

function assertCredentialFree(
  value: unknown,
  path: (string | number)[],
  ctx: z.RefinementCtx,
): void {
  if (Array.isArray(value)) {
    value.forEach((item, index) => {
      assertCredentialFree(item, [...path, index], ctx);
    });
    return;
  }
  if (value === null || typeof value !== "object") return;
  for (const [key, nested] of Object.entries(value)) {
    if (holdsCredential(key)) {
      ctx.addIssue({
        code: "custom",
        path: [...path, key],
        message: `${key} may not travel in a release snapshot; store a reference instead`,
      });
      continue;
    }
    // The `_ref` suffix buys an exemption from the word scan, so the value
    // has to earn it: a key named like a reference holding a literal
    // credential would otherwise be the easiest way through this guard.
    if (
      namesReference(key) &&
      !(typeof nested === "string" && REFERENCE_VALUE.test(nested))
    ) {
      ctx.addIssue({
        code: "custom",
        path: [...path, key],
        message: `${key} must be a reference such as env:NAME, not a value`,
      });
      continue;
    }
    assertCredentialFree(nested, [...path, key], ctx);
  }
}

/** The resolved runtime config, with every credential left behind. */
export const runtimeConfigSnapshotSchema = z
  .record(z.string(), z.unknown())
  .superRefine((snapshot, ctx) => {
    // The release id is a hash of this, so a snapshot `canonicalJson` cannot
    // represent — a Date, a Map, an undefined optional — is a release that
    // parses and then cannot be identified. Reuse the hash's own rule rather
    // than restate it.
    try {
      canonicalJson(snapshot);
    } catch (error) {
      ctx.addIssue({
        code: "custom",
        message: `not canonically representable: ${(error as Error).message}`,
      });
      return;
    }
    assertCredentialFree(snapshot, [], ctx);
  });

/**
 * The tool policy a release runs under, resolved: `per_tool` names every
 * effective tool, plus any MCP tool the card named. `default.mcp` covers the
 * MCP tools a remote server only reveals at run time.
 *
 * `tools` is absent only on a release stored before policies existed
 * (`{}`); every release created now carries it.
 */
export const policyPinsSchema = z
  .object({
    tools: z
      .object({
        default: toolPolicyDefaultsSchema,
        per_tool: z.record(toolNameSchema, toolPolicySchema),
      })
      .strict()
      .optional(),
    /**
     * Absent on every release made before it, and on one with no repository.
     * Read as stored: a switch a newer build pinned is kept, for the id.
     */
    github: releasePinGitHubSchema.optional(),
  })
  .strict();

/**
 * How people name a release: the second it was made in Asia/Seoul, as
 * `2026-10-30_14:30:28`. A release made later in the same second of the
 * same agent gets `-2`, `-3`, … in (created_at, id) order. The release id
 * stays the identifier.
 */
export const releaseLabelSchema = z
  .string()
  .regex(/^\d{4}-\d{2}-\d{2}_\d{2}:\d{2}:\d{2}(-([2-9]|[1-9]\d+))?$/);

/**
 * A version pinned to the runtime settings it was released against.
 *
 * The resolved config travels with the release so a connection or card
 * edit cannot change an in-flight session. Everything but `created_by`,
 * `approved_by`, `label` and the timestamps goes into the release id.
 */
export const agentReleaseSchema = z
  .object({
    id: agentReleaseIdSchema,
    agent_id: agentIdSchema,
    version_id: agentVersionIdSchema,
    card_sha256: sha256HexSchema,
    /** The provider connection the release's model is called through. */
    connection_id: z.string().min(1).max(128),
    /**
     * The catalog repository a session of the release starts on when it names
     * none and the agent has no GitHub settings; an agent with settings starts
     * without one. Null: none.
     */
    repository_id: z.string().min(1).max(128).nullable(),
    runtime_config_snapshot: runtimeConfigSnapshotSchema,
    effective_tools: effectiveToolsSchema,
    policy_pins: policyPinsSchema,
    /** Null on a release made before the snapshot was taken. */
    instructions_snapshot: releaseInstructionsSchema.nullable(),
    /**
     * The whole instruction file's JS string length when the snapshot read it,
     * else null (no file, or a release made before it was kept). A column of
     * its own, outside the snapshot and the release id, so a build that does
     * not know it still reads the row. Absent from an API older than it.
     */
    instructions_length: z.number().int().nonnegative().nullable().optional(),
    created_by: userIdSchema.nullable(),
    created_at: timestampSchema,
    /** Set by the first activation, never by creating the release. */
    approved_by: userIdSchema.nullable(),
    approved_at: timestampSchema.nullable(),
    label: releaseLabelSchema,
    /** Its latest activation, read from the activation history. */
    activated_at: timestampSchema.nullable(),
    /** When the next activation replaced it; null while it is active. */
    deactivated_at: timestampSchema.nullable(),
  })
  .strict();

/**
 * Why a stored release row does not read in this build: its `policy_pins`
 * (a key or a switch value a newer build wrote), or another column.
 */
export const UNREADABLE_RELEASE_REASON_VALUES = [
  "policy_pins_unreadable",
  "row_unreadable",
] as const;
export const unreadableReleaseReasonSchema = z.enum(
  UNREADABLE_RELEASE_REASON_VALUES,
);

/**
 * A release row of the agent this build cannot read. It carries no stored
 * value, only which row and why, so nothing a newer build pinned is echoed.
 */
export const unreadableReleaseSchema = z
  .object({
    // As stored: the id may be what this build cannot read.
    id: z.string(),
    reason_code: unreadableReleaseReasonSchema,
  })
  .strict();

export type EffectiveTools = z.infer<typeof effectiveToolsSchema>;
export type AgentRelease = z.infer<typeof agentReleaseSchema>;
/** What the API and the console call a release row. */
export type SavedSettings = AgentRelease;
export type PolicyPins = z.infer<typeof policyPinsSchema>;
export type UnreadableRelease = z.infer<typeof unreadableReleaseSchema>;
export type UnreadableReleaseReason = z.infer<
  typeof unreadableReleaseReasonSchema
>;

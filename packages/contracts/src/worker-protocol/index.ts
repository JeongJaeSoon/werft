import { z } from "zod";
import { CALLER_LIMIT_DIMENSION_VALUES } from "../access-control/agent-caller-limits.ts";
import { repositoryAttachFailureSchema } from "../action/github-mcp.ts";
import {
  mcpServerIdSchema,
  RESPONSE_LANGUAGE_VALUES,
  SESSION_WORKSPACE_MCP_SERVERS_MAX,
} from "../agents/agents.ts";
import { runtimeEnvSchema } from "../agents/env-variables.ts";
import { surfaceKindSchema } from "../agents/surfaces.ts";
import {
  postSessionAnswerRequestSchema,
  rememberRuleSchema,
} from "../api/answer.ts";
import {
  approvalCheckpointFailureSchema,
  sessionEventVariants,
} from "../api/event.ts";
import { MAX_TURN_SECONDS_MAX } from "../api/installation-config.ts";
import {
  MAX_UNRESTORED_PATHS,
  UNRESTORED_PATH_PATTERN,
} from "../api/neutral-event.ts";
import {
  pendingQuestionSchema,
  permissionClassifierSchema,
} from "../api/pending.ts";
import {
  PERMISSION_RULE_MAX_LENGTH,
  PERMISSION_RULES_MAX,
} from "../api/permission-rules.ts";
import {
  attemptStateSchema,
  permissionModeSchema,
  sessionRuntimeSchema,
  terminalTurnStatusSchema,
} from "../api/session.ts";
import {
  REGISTERED_SKILL_NAME_PATTERN,
  SKILL_NAME_PATTERN,
} from "../api/skill-name.ts";
import {
  MEMORY_DROPPED_MAX_PATHS,
  MEMORY_DROPPED_MORE_MAX,
  MEMORY_FOLDER_MAX_FILES,
  MEMORY_HARVEST_REFUSAL_REASON_VALUES,
  MEMORY_HARVEST_TURN_REFUSAL_VALUES,
  memoryAccessSchema,
  memoryPathSchema,
} from "../domain/memory.ts";
import { AGENT_DESCRIPTION_MAX_LENGTH } from "../shared/agent-card.ts";
import { workspaceEnforceSchema } from "../shared/execution.ts";
import {
  attemptIdSchema,
  epochSchema,
  executionIdSchema,
  INT4_MAX,
  opaqueCursorSchema,
  requestIdSchema,
  requiredUnknownSchema,
  revisionSchema,
  sessionIdSchema,
  sha256HexSchema,
  timestampSchema,
  turnIdSchema,
} from "../shared/index.ts";
import { toolDecisionsFieldSchema } from "./tool-call-audit.ts";

export * from "./tool-call-audit.ts";

// Every post-claim call carries the fenced identity the gateway verifies in
// the same transaction as the write.
export const workerScopeSchema = z.object({
  session_id: sessionIdSchema,
  turn_id: turnIdSchema.nullable(),
  attempt_id: attemptIdSchema,
  lease_epoch: epochSchema,
  execution_generation: epochSchema,
  auth_revision: epochSchema,
});

// An object store version id (S3 VersionId): opaque UTF-8, at most 1024
// bytes. "null" is S3's name for the replaceable unversioned slot, so it
// never counts as a pinned version. Same rules as the manifest codec's.
export const objectVersionSchema = z
  .string()
  .min(1)
  .refine((version) => version !== "null", {
    message: 'version "null" is not an immutable version',
  })
  .refine((version) => new TextEncoder().encode(version).byteLength <= 1024, {
    message: "a version id is at most 1024 bytes of UTF-8",
  });

export const checkpointRefSchema = z.object({
  revision: revisionSchema,
  manifest_ref: z.string().min(1),
  manifest_sha256: sha256HexSchema,
  // The version `putImmutable` answered for the manifest. The server verifies
  // that version, records it on the pointer and restores from it; a server
  // that requires versions refuses a checkpoint without one.
  manifest_version: objectVersionSchema.optional(),
});

// What this worker's image can do beyond the protocol's first version, sent
// on the calls whose answer the server shapes by it (the claim and the
// pending-control poll). The server never stores it: the worker that is
// asking is the one that has to parse the answer. Each key is a promise to
// parse a field an older worker's strict schemas refuse. A server older
// than a key refuses the body as a 400 whose `details.issues` names it; the
// worker sends once more without the refused key, so neither side has to
// deploy first.
export const workerCapabilitiesSchema = z
  .object({
    /** A permission answer may carry `remember`. */
    approval_remember: z.literal(true).optional(),
    /**
     * An `mcp_servers` entry may carry `platform` and `trusted`, and the
     * worker lets the named tools past the engine's permission stage.
     */
    platform_tool_trust: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `env`, the user variables the engine process
     * is started with.
     */
    user_env: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `disallowed_tools`, the deny rules the engine
     * is started with in every permission mode.
     */
    permission_rules: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `engine_settings`, the merged permission and
     * auto mode rules the engine's settings are extended with. Run rules no
     * longer apply: the server sends neither field and ignores the key, which
     * a worker in the support window may still announce.
     */
    engine_settings: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `response_language`, the language the engine
     * is asked to answer in.
     */
    response_language: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `skip_web_fetch_preflight`, which turns off
     * the engine's check of a WebFetch host with Anthropic.
     */
    web_fetch_preflight: z.literal(true).optional(),
    /**
     * A pending-control answer may carry `answer_surface`, where the
     * person answered.
     */
    answer_surface: z.literal(true).optional(),
    /**
     * An additional repository and an attach order may carry `commit`, which
     * the worker fetches instead of the branch tip, and the worker reports
     * what it pinned on `/repository-pins`.
     */
    repository_pins: z.literal(true).optional(),
    /**
     * `runtime_config.mcp_servers` may hold the workspace's remote MCP servers
     * besides a catalog server and `github`, up to 10 entries.
     */
    workspace_mcp: z.literal(true).optional(),
    /**
     * With `workspace_mcp`: `runtime_config.mcp_servers` may hold up to
     * `2 + SESSION_WORKSPACE_MCP_SERVERS_MAX` entries. A worker without it is
     * never handed a claim of more than AGENT_WORKSPACE_MCP_SERVERS_MAX
     * workspace servers.
     */
    workspace_mcp_wide: z.literal(true).optional(),
    /**
     * `runtime_config.extensions[].name` may be a repository skill's
     * `<source>:<name>`. A worker without it is never handed a claim that
     * pins such a name.
     */
    qualified_extension_names: z.literal(true).optional(),
    /**
     * The worker gives the engine `runtime_config.extensions[].plugin_name`
     * in place of the bundle's own plugin name. A worker without it is never
     * handed a claim that carries one.
     */
    renamed_extension_plugins: z.literal(true).optional(),
    /**
     * `runtime_config.mcp_servers` may hold the built-in `werft` server. The
     * worker leaves that entry out of the checkpoint fingerprint, shows the
     * engine what the server says of itself, and serves the tools its
     * `trusted` names though no `tools` list holds them.
     */
    werft_mcp: z.literal(true).optional(),
    /**
     * The worker keeps a permission answer's `remember` itself, never in the
     * engine, and asks before each call it would cover (`/allow-check`, or
     * `/session-allow` from an older image). A worker without the key gets no
     * `remember`, in answers or grants.
     */
    session_allow_check: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `classifier_approval`, and the worker then
     * asks a person about a call auto mode refused (a permission request
     * with `classifier`) and lets the same call through once if allowed.
     */
    classifier_approval: z.literal(true).optional(),
    /**
     * A grant may carry `policy_digest`, and the worker spends it only on
     * a run whose permission policy has that digest.
     */
    grant_policy: z.literal(true).optional(),
    /**
     * `runtime_config.project_settings` may name its switch
     * `repository_instructions` in place of the engine's `claude_md`.
     */
    repository_instructions: z.literal(true).optional(),
    /**
     * A claim may carry `agent_memory`: the worker then lays the agent's
     * memory folder out from `/memory-files` before its engine starts, turns
     * the engine's own memory on at that folder, and lets a turn write there
     * only as its `memory_access` says. A worker without the key is handed
     * no folder, and its engine's memory stays off.
     */
    agent_memory: z.literal(true).optional(),
  })
  .strict();

export const bootstrapClaimRequestSchema = z
  .object({
    capabilities: workerCapabilitiesSchema.optional(),
    execution_id: executionIdSchema,
    execution_generation: epochSchema,
    credential: z.discriminatedUnion("kind", [
      z.object({ kind: z.literal("launch_nonce"), nonce: z.string().min(1) }),
      z.object({
        kind: z.literal("workload_identity"),
        job_uid: z.string().min(1),
      }),
    ]),
    // The worker image's own combination (`imageFingerprint()`). The claim is
    // refused when it is not the one the launch was reserved under. Absent
    // from workers that predate it.
    image_runtime: z
      .object({
        engine: z.string().min(1),
        sdk_version: z.string().min(1),
        cli_version: z.string().min(1),
        profile_digest_scheme: z.number().int().positive(),
      })
      .strict()
      .optional(),
  })
  .strict();
// Retrying bootstrapClaim issues a new credential and revokes the previous
// one, so two retries in flight at once can leave a worker holding the token
// that lost. Before its first accepted call a worker that is answered 401
// claims again: while the attempt has not used a token, the same binding
// comes back with a working credential.

// A capability for one of the egress proxy's credential routes
// never an upstream credential: the proxy asks the gateway what it stands
// for on every request and injects the provider key or repository
// credential itself. It lives exactly as long as the attempt's session
// credential and authorizes nothing on the gateway.
export const egressTokenAuthSchema = z
  .object({ kind: z.literal("egress_token"), token: z.string().min(1) })
  .strict();

// What the session was created against. It is copied from the session row,
// not looked up in the catalog at claim time, so a repository that has since
// left the catalog still describes the workspace this session lives in.
export const workspaceRepositorySchema = z
  .object({
    // Catalog key at creation; null for rows that predate the catalog.
    id: z.string().min(1).nullable(),
    // As the session row holds it. The catalog refuses a URL that carries a
    // credential, but a row from before it may still hold one, so
    // the worker never stores this in a checkout unstripped.
    url: z.string().min(1),
    branch: z.string().min(1),
    // How the worker reaches the repository over the network: an
    // attempt-scoped token for the egress proxy's read-only repository
    // route, which injects the upstream credential the worker never sees.
    // Absent when the URL is not http(s), which only tests use.
    access: egressTokenAuthSchema.optional(),
  })
  .strict();
// The commit a session fetched an attached repository at first, which every
// later fetch of it in that session takes again, whatever the branch did
// since. SHA-1 or SHA-256 object names, as git reports them.
export const repositoryPinCommitSchema = z
  .string()
  .regex(/^[0-9a-f]{40}([0-9a-f]{24})?$/);

// Another catalog repository the session's release lets it work on: a git remote named `id` in the
// workspace, its `branch` fetched through the egress route for `id`, at
// `commit` when the session has pinned one (sent only to a worker that
// announced `repository_pins`).
export const additionalWorkspaceRepositorySchema = workspaceRepositorySchema
  .extend({
    id: z.string().min(1),
    commit: repositoryPinCommitSchema.optional(),
  })
  .strict();

// Null for a session accepted without a repository. `additional_repositories`
// is sent only when there is one.
export const workspaceDescriptorSchema = z
  .object({
    repository: workspaceRepositorySchema.nullable(),
    additional_repositories: z
      .array(additionalWorkspaceRepositorySchema)
      .optional(),
  })
  .strict();

// Who the session acts for: its owner partition (`AuthorizationContext.
// owner_scope`), copied from the session row. The worker hashes it into the
// checkpoint fingerprint, which is what keeps two partitions on one
// shared provider endpoint from resuming each other's checkpoints. It is an
// identifier, never a credential, and it names a partition rather than the
// caller of the moment so another member of the same partition can resume.
export const claimPrincipalSchema = z
  .object({ owner_scope: z.string().min(1) })
  .strict();

// `endpoint` is the upstream the proxy will call, not where the worker sends
// its requests: it names the provider for the checkpoint fingerprint and
// the adapter's allowlist, while the traffic goes to the proxy's route.
export const runtimeProviderSchema = z.discriminatedUnion("kind", [
  z
    .object({
      kind: z.literal("anthropic"),
      endpoint: z.url(),
      auth: egressTokenAuthSchema,
    })
    .strict(),
  z
    .object({
      kind: z.literal("litellm"),
      endpoint: z.url(),
      auth: egressTokenAuthSchema,
    })
    .strict(),
]);
// Which of the checked-out repository's own Claude project settings the run
// takes in. Only its root CLAUDE.md can be let in, as text the worker reads
// itself; the repository's settings.json never loads, because it can carry
// hooks that run commands no permission callback sees, `env` that points the
// engine (and the provider credential) at another endpoint, and permission
// rules that pre-approve tools — and that surface grows with every CLI
// release. There is deliberately no `hooks` switch: the strict object refuses
// one. It becomes a field when an operator-reviewed repository has to run its
// hooks, which also needs a sandbox for what they execute.
//
// Absent on the wire means off, and the gateway leaves it out when it is off:
// a worker built before the field refuses unknown keys, and off is what that
// worker already does. When it is on, such a worker refuses the claim — the
// right answer from a worker that could not honour it.
//
// The switch is `repository_instructions` for a worker that announced that
// capability, and `claude_md`, the name a worker before it parses, for any
// other. Either way it is the one key.
export const projectSettingsSchema = z.union([
  z.object({ claude_md: z.boolean() }).strict(),
  z.object({ repository_instructions: z.boolean() }).strict(),
]);

/** Whether the repository's own instruction file is let in, by either name. */
export function repositoryInstructionsOn(
  settings: z.infer<typeof projectSettingsSchema> | undefined,
): boolean {
  if (settings === undefined) return false;
  return "repository_instructions" in settings
    ? settings.repository_instructions
    : settings.claude_md;
}

// Everything the engine needs beyond the identity in `runtime`: resolved by
// the server from the spec the session was created with. The provider
// key does not ride here: the egress proxy injects it, and what the
// worker holds is a token that is worthless off the worker network and dies
// with the attempt. That token is still a secret for as long as it lives, so
// nothing here may reach an event, a manifest or a log.
// The remote MCP server the session's agent release names. Like the
// provider, `endpoint` is the upstream the proxy calls, named for the
// checkpoint fingerprint, and `binding` is what the token was issued
// against (server, URL and credential name), which the fingerprint names in
// place of the token. The worker calls the proxy's `/mcp/<name>` route from
// its own process and never hands the token to the engine.
//
// Absent when the release names none: a worker built before the field
// refuses unknown keys, which is the right answer from a worker that could
// not call it.
//
// `platform` marks a built-in server and `trusted` names the tools of it
// the server judges itself (push, pull request, repository read), which the
// worker lets past the engine's permission stage. Both are left out for a
// worker that did not announce `platform_tool_trust`: its strict schema
// refuses them, and without them the engine asks as it always did.
//
// The built-in `werft` server is given to every worker that announced
// `werft_mcp`, whatever the session's release says. Its `trusted` tools
// are in no `tools` list: the server decides what it serves, and the worker
// leaves the entry out of the checkpoint fingerprint, so neither the server
// nor a tool it gains stops a checkpoint from restoring.
export const runtimeMcpServerSchema = z
  .object({
    name: mcpServerIdSchema,
    endpoint: z.url(),
    binding: z.string().regex(/^sha256:[0-9a-f]{64}$/),
    access: egressTokenAuthSchema,
    platform: z.literal(true).optional(),
    trusted: z.array(z.string().min(1)).min(1).optional(),
  })
  .strict();

// `owner/repo`, the name people know a GitHub repository by; a catalog URL
// with any other path names no repository here.
export const githubRepositoryNameSchema = z
  .string()
  .max(201)
  .regex(/^[A-Za-z0-9_.-]+\/[A-Za-z0-9_.-]+$/);

export const PLATFORM_PROMPT_SURFACE_VALUES = [
  "slack_channel",
  "slack_dm",
  "console",
  "api",
] as const;

// What an older worker rendered the platform's paragraph of the system prompt
// from: who the agent is, where the session started and its repository, as
// the session was created. Nothing creates it any more and a worker of this
// release reads none of it, but the claim of a session that has it still carries it, so the
// schema stays to parse that claim.
export const platformPromptSchema = z
  .object({
    // 2 differs from 1 only in how the worker words `request_push`: this
    // turn's commit is pushed (AGENT_ACTION_FLOWS on at session creation).
    // 3 adds to 2 that the pull request is scheduled in the same turn and
    // that a push carries one repository's commit per turn. 4 and 5 are 1 and
    // 3 with the paragraph for a session that starts without a repository.
    // 6 pushes each repository
    // from its own local branch in the one reply.
    prompt_revision: z.union([
      z.literal(1),
      z.literal(2),
      z.literal(3),
      z.literal(4),
      z.literal(5),
      z.literal(6),
    ]),
    agent_identity: z
      .object({
        name: z.string().min(1).max(120),
        description: z
          .string()
          .min(1)
          .max(AGENT_DESCRIPTION_MAX_LENGTH)
          .nullable(),
      })
      .strict(),
    origin_surface: z.enum(PLATFORM_PROMPT_SURFACE_VALUES),
    // Only what a revision-0..6 session was created with; the card's wider
    // `language` reaches the engine as `runtime_config.response_language`.
    language: z.enum(["ko", "en"]),
    // The session's own repository.
    repository: githubRepositoryNameSchema.nullable(),
  })
  .strict();

export const runtimeExtensionSchema = z
  .object({
    // The workspace's name for it, which only labels the bundle: the engine
    // reads the plugin name the bundle's own manifest carries.
    name: z.string().regex(REGISTERED_SKILL_NAME_PATTERN),
    digest: sha256HexSchema,
    scope: z.enum(["workspace", "agent", "session"]),
    // The plugin name the engine reads instead of the manifest's, when two
    // pinned sources would give it the same one.
    plugin_name: z.string().regex(SKILL_NAME_PATTERN).optional(),
  })
  .strict();

// The workspace's and the agent's run rules a claim once carried. Run rules
// no longer apply, so the server never sends this; the schema stays while a
// worker or a stored restore config in the support window may hold it.
const ENGINE_SETTINGS_RULES_MAX = 128;
// Classifier rules are sentences, not patterns.
const ENGINE_CLASSIFIER_RULES_MAX = 64;
const ENGINE_CLASSIFIER_RULE_MAX_LENGTH = 1024;
const settingsRuleListSchema = z
  .array(z.string().min(1).max(PERMISSION_RULE_MAX_LENGTH))
  .min(1)
  .max(ENGINE_SETTINGS_RULES_MAX);
const classifierRuleListSchema = z
  .array(z.string().min(1).max(ENGINE_CLASSIFIER_RULE_MAX_LENGTH))
  .min(1)
  .max(ENGINE_CLASSIFIER_RULES_MAX);

export const engineSettingsSchema = z
  .object({
    permissions: z
      .object({
        allow: settingsRuleListSchema.optional(),
        ask: settingsRuleListSchema.optional(),
        deny: settingsRuleListSchema.optional(),
      })
      .strict()
      .refine((rules) => Object.keys(rules).length > 0, {
        message: "must not be empty",
      })
      .optional(),
    autoMode: z
      .object({
        allow: classifierRuleListSchema.optional(),
        soft_deny: classifierRuleListSchema.optional(),
        // A rule in the classifier's prompt, not a deterministic permission
        // rule: what must hold goes in `permissions.deny`.
        hard_deny: classifierRuleListSchema.optional(),
        environment: classifierRuleListSchema.optional(),
      })
      .strict()
      .refine((rules) => Object.keys(rules).length > 0, {
        message: "must not be empty",
      })
      .optional(),
  })
  .strict()
  .refine((settings) => Object.keys(settings).length > 0, {
    message: "must not be empty",
  });

export const runtimeConfigSchema = z
  .object({
    model: z.string().min(1),
    // With an MCP server, also its `mcp__<name>__<tool>` names the release
    // allows.
    tools: z.array(z.string().min(1)),
    // Whole built-in tool denies in the engine's spelling. The engine gets
    // them as `disallowedTools`, which holds in every permission mode.
    // Absent when nothing is denied. In the strict claim config, so a
    // worker that does not know the field refuses the claim instead of
    // running without the rules. Not part of any fingerprint.
    disallowed_tools: z
      .array(z.string().min(1).max(PERMISSION_RULE_MAX_LENGTH))
      .min(1)
      .max(PERMISSION_RULES_MAX)
      .optional(),
    // No longer sent (see `engineSettingsSchema`); a worker ignores it.
    engine_settings: engineSettingsSchema.optional(),
    // The language the agent's release asks the engine to answer in; absent
    // for `follow-user` and for a release made before the field. Only sent to
    // a worker that announced `response_language`, and not part of any
    // fingerprint: a session must resume whichever worker built it.
    response_language: z.enum(RESPONSE_LANGUAGE_VALUES).optional(),
    // Present when the workspace turned off the engine's WebFetch host check
    // (`workspace.settings.web_fetch_preflight`). Only sent to a worker that
    // announced `web_fetch_preflight`, and not part of any fingerprint.
    skip_web_fetch_preflight: z.literal(true).optional(),
    // A call auto mode refuses goes to a person, who may let the same call
    // through once. Only sent to a worker that announced
    // `classifier_approval`, and not part of any fingerprint.
    classifier_approval: z.literal(true).optional(),
    permission_mode: permissionModeSchema,
    provider: runtimeProviderSchema,
    project_settings: projectSettingsSchema.optional(),
    // A catalog server (a restore config only), the workspace's servers the
    // agent has on (only for a worker that announced `workspace_mcp`), the
    // built-in `github`, then the built-in `werft` (only for a worker that
    // announced `werft_mcp`, and in no restore config).
    mcp_servers: z
      .array(runtimeMcpServerSchema)
      .min(1)
      .max(2 + SESSION_WORKSPACE_MCP_SERVERS_MAX)
      .refine(
        (servers) =>
          new Set(servers.map((s) => s.name)).size === servers.length,
        { message: "must not repeat a server" },
      )
      .optional(),
    // Here and not at the claim's top level, where an older worker would
    // drop it and run without it: such a worker refuses the claim instead.
    // Absent for a session created without it (revision 0), so its claims
    // and fingerprints stay what they were.
    platform_prompt: platformPromptSchema.optional(),
    // The user variables the session's engine process starts with. Only sent
    // to a worker that announced `user_env`, and absent when there are none,
    // so a session without variables claims exactly as before. Not part of
    // any fingerprint: changing a value must not break a running session.
    env: runtimeEnvSchema.optional(),
    // In the strict claim config, so a worker that does not know the field
    // refuses the claim instead of running without a required bundle.
    extensions: z
      .array(runtimeExtensionSchema)
      .min(1)
      .refine(
        (bundles) =>
          new Set(bundles.map((b) => b.name)).size === bundles.length,
        { message: "must not repeat a bundle name" },
      )
      .optional(),
  })
  .strict();

// The name for the settings in `runtime_config`: the session's spec digest,
// which holds no credential. The settings still ride in full — the engine
// needs them — and this is what a log line or a later comparison can hold
// instead.
export const specDigestSchema = z
  .string()
  .regex(/^sha256:[0-9a-f]{64}$/, "must be sha256:<64 hex>");

// The lease as the worker may track it: what was left of it on the
// database clock at an instant after the request was sent. Counted from its
// own send time on a monotonic clock, it can only end early, never late,
// whatever either side's wall clock says. `lease_expires_at` is that same
// deadline as the database clock names it, for logs; no worker judges by it.
export const leaseRemainingMsSchema = z.number().int().nonnegative();

// The worker's lease clock when the launcher sets neither
// WORKER_HEARTBEAT_INTERVAL_SEC nor WORKER_LEASE_SAFETY_MARGIN_SEC, which no
// launcher does. The API refuses a HEARTBEAT_TTL_SEC that cannot cover both:
// with less, every attempt gives its lease up at or near its first beat.
// A beat that cannot renew — its session row held by another transaction —
// costs the next one a whole interval, so the default lease's 20s budget
// rides out a stall of that budget less one interval: 18s here. A database
// outage is such a stall, so the interval is short rather than the lease long.
export const WORKER_HEARTBEAT_INTERVAL_MS = 2_000;
export const WORKER_LEASE_SAFETY_MARGIN_MS = 10_000;

// The worker's exit status once it stopped owning its session, so whoever
// reclaims the execution can record that without reading its output.
export const WORKER_EXIT_LEASE_LOST = 75;

// How many earlier runtime configs a claim offers for a restore: one per
// change the checkpoints still reachable from the pointer went through, at
// most.
export const MAX_RESTORE_CONFIGS = 16;

// What a restore plan request may list: for the claim's config and each earlier
// config, the digest of its current form, of the form an older session was
// stamped with, and of each of those under the one earlier digest scheme an
// image still resumes. Platform deploys before worker, so a gateway that
// reads this limit is up before a worker sends past the old one.
export const MAX_RESTORE_ALTERNATES = 4 * (MAX_RESTORE_CONFIGS + 1);

export const permissionGrantSchema = z
  .object({
    request_id: requestIdSchema,
    turn_id: turnIdSchema,
    tool: z.string().min(1),
    input_hash: sha256HexSchema,
    // The rules the person agreed to keep allowing for the session. Present
    // only for a worker that announced `approval_remember`; the resumed
    // engine asks again, and installs a rule only if it offers exactly these.
    remember_offer: z.array(rememberRuleSchema).min(1).optional(),
    // The permission policy the request was asked under. Present only for a
    // worker that announced `grant_policy` and a request registered with
    // one; such a worker spends no grant without it, nor one whose digest
    // is not its own run's.
    policy_digest: sha256HexSchema.optional(),
  })
  .strict();

// No CR, LF or NUL: each value becomes one trailer line.
const trailerValueSchema = z
  .string()
  .min(1)
  .max(2048)
  .regex(/^[^\r\n\0]+$/);

export const claimGitSchema = z
  .object({
    co_author: z
      .object({ name: trailerValueSchema, email: trailerValueSchema })
      .strict()
      .nullable(),
    session_url: trailerValueSchema.nullable(),
  })
  .strict();

export const claimGitAuthorSchema = z
  .object({ name: trailerValueSchema, email: trailerValueSchema })
  .strict();

/**
 * The emails of the co-author lines engines add on their own, which no
 * session commit keeps. The one list: claims
 * hand it to the worker's hook, and the push check reads it here. A list only
 * grows while an image that still adds a removed email may run.
 */
export const ENGINE_COAUTHOR_EMAILS = ["noreply@anthropic.com"] as const;

/**
 * The author and committer of a worker image's commits when a claim names no
 * App bot (apps/worker/Dockerfile sets the same pair in the image's git
 * config). A push expects it for such a claim.
 */
export const IMAGE_GIT_AUTHOR = {
  name: "Werft",
  email: "noreply@werft.invalid",
} as const;

export const claimGitStripSchema = z
  .array(
    z
      .string()
      .min(3)
      .max(254)
      .regex(/^[^\s<>@]+@[^\s<>@]+$/),
  )
  .max(32);

export const TRACE_CONTENT_MODE_VALUES = ["full", "metadata"] as const;
export const traceContentModeSchema = z.enum(TRACE_CONTENT_MODE_VALUES);

export const TRACE_SAMPLER_VALUES = [
  "always_on",
  "always_off",
  "traceidratio",
] as const;
export const traceSamplerSchema = z.enum(TRACE_SAMPLER_VALUES);

// What the API tells the worker about tracing, once per attempt. Off is only
// `enabled: false`: no address and no mode to act on. `sampler` and
// `sampler_arg` are optional because an API that predates them sends neither;
// read the pair with `claimTelemetrySampler`, never field by field.
export const claimTelemetrySchema = z.discriminatedUnion("enabled", [
  z.object({ enabled: z.literal(false) }).strict(),
  z
    .object({
      enabled: z.literal(true),
      ingest_url: z.url(),
      content_mode: traceContentModeSchema,
      content_max_bytes: z.number().int().positive(),
      sampler: traceSamplerSchema.optional(),
      sampler_arg: z.number().min(0).max(1).optional(),
    })
    .strict(),
]);

export type ClaimTelemetry = z.infer<typeof claimTelemetrySchema>;
export type TraceContentMode = z.infer<typeof traceContentModeSchema>;

/**
 * The sampler a claim asks for. A claim without the pair (an older API) reads
 * as `always_on`; a `traceidratio` without its ratio reads as 1, the key's
 * default. `ratio` feeds `sampleByTraceId`.
 */
export function claimTelemetrySampler(telemetry: ClaimTelemetry | undefined): {
  kind: (typeof TRACE_SAMPLER_VALUES)[number];
  ratio: number;
} {
  if (telemetry?.enabled !== true) return { kind: "always_on", ratio: 1 };
  switch (telemetry.sampler) {
    case "always_off":
      return { kind: "always_off", ratio: 0 };
    case "traceidratio":
      return { kind: "traceidratio", ratio: telemetry.sampler_arg ?? 1 };
    default:
      return { kind: "always_on", ratio: 1 };
  }
}

export const bootstrapClaimResponseSchema = workerScopeSchema.extend({
  // Absent from an older API: the worker traces nothing. Top-level so an
  // older worker drops it.
  telemetry: claimTelemetrySchema.optional(),
  // The session's agent has a memory folder for this attempt to lay out
  // (`/memory-files`). Only for a worker that announced `agent_memory`, and
  // absent while the agent's memory is off or from an older API: the engine's
  // own memory then stays off. Top-level so an older worker drops it.
  agent_memory: z.literal(true).optional(),
  session_credential: z.string().min(1),
  lease_expires_at: timestampSchema,
  lease_remaining_ms: leaseRemainingMsSchema,
  runtime: sessionRuntimeSchema,
  spec_digest: specDigestSchema,
  runtime_config: runtimeConfigSchema,
  workspace: workspaceDescriptorSchema,
  // The object store route's capability: the worker holds no
  // object store credential, only this token, which reaches its session's
  // prefix for as long as the attempt owns the session.
  object_store: z.object({ access: egressTokenAuthSchema }).strict(),
  // The packages route's capability: public package registries, read
  // through the egress proxy with no credential.
  // `github` names the GitHub Packages owners the workspace allows, so the
  // worker can point their npm scopes and gem sources at the route; whether
  // a request is allowed is still the authorizer's to decide.
  packages: z
    .object({
      access: egressTokenAuthSchema,
      github: z
        .object({
          npm: z.array(z.string().min(1).max(39)).max(200),
          rubygems: z.array(z.string().min(1).max(39)).max(200),
        })
        .strict()
        .optional(),
    })
    .strict(),
  principal: claimPrincipalSchema,
  restore: checkpointRefSchema.nullable(),
  // Present when the session's checkpoints up to `restore` were committed
  // under other configs than the one it runs now (its model was moved):
  // the checkpoint restored, the pointer's or a fallback's, may be checked
  // against any of these configs. The engine runs on runtime_config.
  restore_runtime_configs: z
    .array(runtimeConfigSchema)
    .min(1)
    .max(MAX_RESTORE_CONFIGS)
    .optional(),
  // SESSION_COST_LIMIT_USD less what the session had spent at the claim: the
  // most this attempt's engine may spend before it ends the turn in flight.
  // A second line only; the gate stays the stored sum against the
  // limit, checked before every turn. Null when the session's connection
  // declared `billing: none`: no dollar limit applies to it.
  remaining_budget_usd: z.number().nonnegative().nullable(),
  // Applied at claim time; older workers drop this top-level field.
  workspace_enforce: workspaceEnforceSchema.optional(),
  // The installation's checkpoint_workspace_limit_bytes at the claim: what
  // one checkpoint may pin of the workspace. Absent from an older API; the
  // worker then holds to the setting's default.
  checkpoint_workspace_limit_bytes: z.number().int().positive().optional(),
  // The answers the turn this attempt resumes was parked on, as allows it
  // may apply once each: a permission request of that turn whose tool and
  // input hash match a grant is answered allow_once without asking, and the
  // grant is spent. `request_id` is the parked request the grant answers.
  // Absent when there are none; a worker older than the field drops it and
  // asks again.
  grants: z.array(permissionGrantSchema).min(1).optional(),
  // What the platform's commit-msg hook adds to each commit the session
  // makes, read fresh at every claim: the starter's GitHub co-author when
  // they linked one, and the session's console URL. Absent from an older
  // API; a worker then adds no trailer.
  git: claimGitSchema.optional(),
  // The author and committer of the session's commits: the bot user of the
  // workspace's author GitHub App, when the session's repository uses it.
  // Null or absent, the image's default stays. Beside `git`, not in it: an
  // older worker's strict `git` would refuse the whole claim over a new key,
  // where an unknown top-level key is dropped.
  git_author: claimGitAuthorSchema.nullable().optional(),
  // The emails whose Co-authored-by lines the hook removes from the
  // session's commits (ENGINE_COAUTHOR_EMAILS). Sent with `git`; top-level for
  // the reason `git_author` is.
  git_strip: claimGitStripSchema.optional(),
  // Every bundle the server's ledger holds for the session, so a restarted
  // worker judges commits by what the push check accepts and not by what it
  // remembers. Top-level for the reason `git_author` is.
  git_issued: z
    .array(
      z
        .object({
          author: claimGitAuthorSchema,
          co_author: claimGitAuthorSchema.nullable(),
          agent_session: trailerValueSchema.nullable(),
        })
        .strict(),
    )
    .max(5000)
    .optional(),
  // The attempt's repository route token, also when the claim names no
  // repository: a repository the agent attaches mid-session is fetched with
  // it. Top-level so an older
  // worker drops it.
  repository_access: egressTokenAuthSchema.optional(),
  // The attempt's marker for the forward proxy: the engine's proxy variables
  // carry it as userinfo, so a refusal the proxy reports names its attempt.
  // It opens nothing: no route authorizes it, and the proxy reads it only off
  // a request it already refused. Top-level so an older worker drops it.
  egress_report: egressTokenAuthSchema.optional(),
});

export const nextInputRequestSchema = workerScopeSchema
  .extend({ wait_ms: z.number().int().nonnegative().optional() })
  .strict();
/**
 * The most one finalize may report a turn cost. Far above any real turn; the
 * worker clamps to it rather than send a terminal the gateway would refuse.
 */
export const MAX_TURN_COST_USD = 1_000_000;

export const nextInputResponseSchema = z.object({
  input: z
    .object({
      turn_id: turnIdSchema,
      input_id: z.string().min(1),
      message: z.string().min(1),
      delivery_started_at: timestampSchema,
      // The co-author this turn's commits name: the turn's requester, not the
      // session's starter. Absent from a control host that predates it (the
      // claim's value stands); null when the requester has no linked GitHub
      // account or there is no requester.
      co_author: z
        .object({ name: trailerValueSchema, email: trailerValueSchema })
        .strict()
        .nullable()
        .optional(),
      // The W3C traceparent of the API request that queued this turn, for the
      // worker to link its turn trace to. Absent when the request was
      // untraced, and from a control host that predates it.
      trace_context: z
        .string()
        .regex(/^00-[0-9a-f]{32}-[0-9a-f]{16}-[0-9a-f]{2}$/)
        .optional(),
      // How much content this turn's spans may carry, read again every turn
      // because the workspace can change it between turns. Never above the
      // installation's ceiling. Absent while tracing is off and from a
      // control host that predates it; the claim's `content_mode` stands.
      content_mode: traceContentModeSchema.optional(),
      // How the agent's memory folder reaches this turn, as the server judged
      // the turn's place when it first handed it out: the worker lets the
      // engine write the folder only for `read_write`. `off` too for a turn
      // an older API handed out, whose place nobody judged. Absent from a
      // control host that predates it; the worker then keeps the folder closed.
      memory_access: memoryAccessSchema.optional(),
      // How long this turn may go with no model request and no tool output
      // before the worker ends it `turn_stalled`, read again every turn so a
      // saved change needs no new launch. Absent from a control host that
      // predates it; the worker then watches nothing, as before.
      stall_after_sec: z
        .number()
        .int()
        .min(1)
        .max(MAX_TURN_SECONDS_MAX)
        .optional(),
    })
    .nullable(),
  lease_expires_at: timestampSchema,
  // Nothing more is coming to this attempt: release and exit rather than
  // hold the execution slot. `reason` says why when it is not the attempt's
  // own drain. Optional so older workers still parse it.
  draining: z.boolean().optional(),
  reason: z.enum(["BUDGET_EXCEEDED"]).optional(),
});

// Why a run refuses to be checkpointed right now, or why the publisher
// failed to (runtime-core CheckpointBlockReason, mirrored here so the wire
// schema is closed).
export const checkpointBlockReasonSchema = z.enum([
  "background_writer",
  "checkpoint_lease_held",
  "mirror_error",
  "no_engine_session",
  "publish_failed",
  "tool_in_flight",
  "transcript_part_too_large",
  "transcript_too_large",
  "turn_in_flight",
  "workspace_too_large",
]);

// The worker's view of its transcript mirror, reported with each heartbeat.
// `persisted_at` is the last mirror write that succeeded; `mirror_error` is
// set while a batch has been dropped and the mirror no longer describes the
// engine session. The server records the error as the session's pending
// reason, which holds new turns and completed terminals back until a
// checkpoint that reads the whole transcript commits.
export const transcriptReportSchema = z
  .object({
    persisted_at: timestampSchema.nullable(),
    mirror_error: z.string().min(1).nullable(),
  })
  .strict();

export const heartbeatRequestSchema = workerScopeSchema
  .extend({
    attempt_state: attemptStateSchema,
    // Optional so a worker that does not mirror yet heartbeats unchanged.
    transcript: transcriptReportSchema.optional(),
  })
  .strict();
export const heartbeatResponseSchema = z.object({
  lease_expires_at: timestampSchema,
  lease_remaining_ms: leaseRemainingMsSchema,
  // The server stopped sending it: the write is fenced on the request's
  // auth_revision, so it only echoed that. Nothing reads it.
  auth_revision: epochSchema.optional(),
  control_pending: z.boolean(),
});

const v = sessionEventVariants;
// Per attempt, source_sequence starts at 1 and increases by one. Subscribers
// read the stream back in the order it was stored, so an event whose
// predecessor is missing is refused rather than written out of order: the
// worker resends from the acknowledged prefix.
function sourced<V extends (typeof v)[keyof typeof v]>(variant: V) {
  return variant.extend({
    source_sequence: z.number().int().positive().max(INT4_MAX),
    occurred_at: timestampSchema,
  });
}
export const workerEventSchema = z.discriminatedUnion("event", [
  sourced(v.system),
  sourced(v.assistant),
  sourced(v.tool_use),
  sourced(v.tool_result),
  sourced(v.question),
  sourced(v.result),
  sourced(v.status),
  sourced(v.error),
]);
export const appendEventsRequestSchema = workerScopeSchema
  .extend({
    // Nothing reads it: a replay is told apart by its source_sequence range.
    // Optional so a later worker can stop sending it.
    batch_key: z.string().min(1).optional(),
    events: z.array(workerEventSchema).min(1),
    tool_decisions: toolDecisionsFieldSchema.optional(),
  })
  .strict();
export const appendEventsResponseSchema = z.object({
  // The attempt's durable prefix: 0 until sequence 1 is stored.
  accepted_through: z.number().int().nonnegative(),
  cursor: opaqueCursorSchema,
});

// A permission or question the attempt is holding a live callback for. The
// worker registers it before anyone is told about it, so every request a
// client can see is one an answer can reach. `input_hash` is taken over the
// callback's own arguments, before redaction: the display copy below is
// redacted, and two different arguments must never share an approval.
export const registerPendingRequestSchema = workerScopeSchema
  .extend({
    turn_id: turnIdSchema,
    request_id: requestIdSchema,
    input_hash: sha256HexSchema,
    request: z.discriminatedUnion("kind", [
      z
        .object({
          kind: z.literal("permission"),
          tool: z.string().min(1),
          input: requiredUnknownSchema,
          // The rules the engine proposed to keep allowing for the session,
          // already filtered and redacted by the run. Stored with the row for
          // the card and for checking an answer's `remember`; never part of
          // what the API lists. An older worker leaves it out, and that
          // request offers nothing.
          remember_offer: z.array(rememberRuleSchema).min(1).optional(),
          // The run hands an allow's `reason` to the model. Without it the
          // server refuses an allow with a reason rather than drop the text.
          accepts_note: z.literal(true).optional(),
          // Auto mode refused the call: `blocked` by its verdict, or
          // `unavailable` when it gave none. The person may let the same call
          // through once; never for the session.
          classifier: permissionClassifierSchema.optional(),
          // The run's permission policy (`policy_digest` on a grant).
          policy_digest: sha256HexSchema.optional(),
        })
        .strict(),
      z
        .object({
          kind: z.literal("question"),
          questions: z.array(pendingQuestionSchema).min(1),
        })
        .strict(),
    ]),
    // What the `question` event needs beyond the request. Present, it hands
    // the event to the control plane: the gateway writes it with the row, in
    // the same transaction as the status it opens, and the worker publishes
    // nothing. An older worker leaves it out and publishes the event itself.
    announce: z
      .object({ tool_use_id: z.string().min(1), tool: z.string().min(1) })
      .strict()
      .optional(),
    // The approval-wait checkpoint captured while the engine waits on this
    // request, committed with the row and never moved onto the session
    // pointer here. `answers_through` is the last answer sequence the worker
    // had applied when it captured: an answer delivered past it may have let
    // a tool run that the checkpoint does not hold. A server older than the
    // field refuses the body, so servers deploy first.
    checkpoint: checkpointRefSchema
      .extend({ answers_through: z.number().int().nonnegative() })
      .strict()
      .optional(),
    // Why the request goes without the approval-wait checkpoint the worker
    // tried to take for it. A new row records it as an
    // `approval_checkpoint_failed` event; a replay records nothing. Absent
    // when none was tried. Servers deploy first, as for `checkpoint`.
    checkpoint_failure: approvalCheckpointFailureSchema.optional(),
    // This worker may decline a park `not_now`, so the server may give the
    // request a park time. A server older than the field refuses the body
    // (400); the worker sends it again without and parks only when asked,
    // as before.
    timed_park: z.literal(true).optional(),
  })
  .strict()
  .refine(
    (body) =>
      body.checkpoint === undefined || body.checkpoint_failure === undefined,
    {
      message: "checkpoint and checkpoint_failure are exclusive",
      path: ["checkpoint_failure"],
    },
  );
// `expires_in_ms` is what is left, measured on the server's clock: a replay
// never restarts the lifetime, and the worker needs no clock agreement to
// know how long answers are still accepted.
export const registerPendingResponseSchema = z.object({
  request_id: requestIdSchema,
  expires_at: timestampSchema,
  expires_in_ms: z.number().int().nonnegative(),
});

// How a registered request ended on the worker: `answered` once the callback
// got the delivered answer (a deny included), `expired` when nothing reached
// it in time, `cancelled` when the callback went away first.
//
// `reason` says why the worker cancelled it, so a cancel is never read as a
// person's deny. `answer_result` is what the run said of a delivered answer:
// `unknown` stays answered (the engine may have acted on it), `stale` never
// reached it. An older worker sends neither; a server older than them
// refuses the poll, so servers deploy first.
export const PENDING_CANCEL_REASON_VALUES = [
  "park",
  "shutdown",
  "interrupt",
  "refused",
] as const;
export const pendingSettlementSchema = z
  .object({
    request_id: requestIdSchema,
    outcome: z.enum(["answered", "expired", "cancelled"]),
    reason: z.enum(PENDING_CANCEL_REASON_VALUES).optional(),
    answer_result: z.enum(["applied", "stale", "unknown"]).optional(),
  })
  .strict()
  .superRefine((settlement, context) => {
    if (settlement.reason !== undefined && settlement.outcome !== "cancelled") {
      context.addIssue({
        code: "custom",
        message: "Only a cancelled request has a reason",
        path: ["reason"],
      });
    }
    const result = settlement.answer_result;
    if (
      result !== undefined &&
      settlement.outcome !== (result === "stale" ? "cancelled" : "answered")
    ) {
      context.addIssue({
        code: "custom",
        message:
          "A stale answer settles as cancelled, an applied or unknown one as answered",
        path: ["answer_result"],
      });
    }
  });

export const PENDING_SETTLEMENTS_MAX = 256;

// How the answer to a parked request reached the turn that resumed it, where
// no callback was left to take it: `input_delivered` once the turn's input
// carried it (a question's answer, a deny, an expiry), `grant_consumed` when
// an allow was spent on the matching call, `grant_unused` when the turn
// ended with that allow unspent.
export const parkedDeliverySchema = z
  .object({
    request_id: requestIdSchema,
    outcome: z.enum(["input_delivered", "grant_consumed", "grant_unused"]),
  })
  .strict();

// A repository the agent attached mid-session, for the worker to add as a
// remote and fetch with the claim's `repository_access`. `receipt_id` names the
// request: a result settles only the request it echoes, so a resent result
// for an earlier one never settles a later request for the same repository.
// `commit` is the session's pin of the repository, as on
// `additionalWorkspaceRepositorySchema`.
export const repositoryAttachOrderSchema = z
  .object({
    id: z.string().min(1),
    url: z.string().min(1),
    branch: z.string().min(1),
    receipt_id: z.string().min(1),
    commit: repositoryPinCommitSchema.optional(),
  })
  .strict();
export const repositoryAttachResultSchema = z.discriminatedUnion("status", [
  z
    .object({
      repository_id: z.string().min(1),
      receipt_id: z.string().min(1),
      status: z.literal("attached"),
      commit: repositoryPinCommitSchema,
    })
    .strict(),
  z
    .object({
      repository_id: z.string().min(1),
      receipt_id: z.string().min(1),
      status: z.literal("failed"),
      failure: repositoryAttachFailureSchema,
    })
    .strict(),
]);

// Answers are redelivered until the worker advances answers_after, so a crash
// between applying an answer and the next poll replays the same sequence.
// Settlements ride along and are resent until a call carrying them succeeds;
// they are independent of the cursor, which only says what was seen.
export const pendingControlRequestSchema = workerScopeSchema
  .extend({
    // The poller is the one that parses the answers it gets back, so it
    // declares here what it parses (see `workerCapabilitiesSchema`).
    capabilities: workerCapabilitiesSchema.optional(),
    answers_after: z.number().int().nonnegative(),
    settled: z
      .array(pendingSettlementSchema)
      .max(PENDING_SETTLEMENTS_MAX)
      .optional(),
    // Resent like `settled`. Sent only by a turn resumed from a park, which
    // only a server that parks hands out.
    delivered: z
      .array(parkedDeliverySchema)
      .min(1)
      .max(PENDING_SETTLEMENTS_MAX)
      .optional(),
    // The fetches of `attachments` this worker ran, resent like `settled`.
    // Sent only for attachments a server handed out.
    attached: z
      .array(repositoryAttachResultSchema)
      .min(1)
      .max(PENDING_SETTLEMENTS_MAX)
      .optional(),
  })
  .strict();
// `park` is a pause the platform asked for because the turn's requests went
// unanswered: unlike `pause` it does not wait for the turn to end. The worker
// cancels the open callbacks, interrupts the turn, finalizes it interrupted
// with TURN_INPUT_WAIT_PARKED_REASON and its checkpoint, and releases with
// `pause_control_id: control_id`; or it declines (parkDeclinedRequest) before
// it touches the turn. Only a server that parks sends it, and a worker older
// than the kind refuses the whole response, so workers deploy first.
export const controlIntentSchema = z.object({
  control_id: z.string().min(1),
  kind: z.enum(["interrupt", "pause", "park"]),
  target_turn_id: turnIdSchema.nullable(),
  issued_at: timestampSchema,
});
// In ascending sequence order.
export const pendingControlResponseSchema = z.object({
  control: controlIntentSchema.nullable(),
  answers: z.array(
    z.object({
      sequence: z.number().int().positive(),
      answer: postSessionAnswerRequestSchema,
      // The registered hash, so the worker applies the answer only to the
      // callback it was given for.
      input_hash: sha256HexSchema,
      // Where the person answered, for the worker's permission-wait span.
      // Absent from an older server and for an answer with no recorded surface.
      answer_surface: surfaceKindSchema.optional(),
    }),
  ),
  // Repositories the agent attached that no worker has reported fetching
  // yet, handed out again until one does. Absent from an older server.
  attachments: z.array(repositoryAttachOrderSchema).optional(),
});

// The worker will not park after all, and says so before it has cancelled a
// callback or interrupted the turn: `answer_applied` when the wait the park
// was for is already gone (an answer the same poll brought and the worker
// applied, a request that expired, a turn that ended on its own),
// `checkpoint_unavailable` when it could not leave a checkpoint to park on,
// `not_now` when what stops it passes on its own (a tool still running), so
// a timed park is asked again a minute later. Only a worker whose
// registrations a server took with `timed_park` sends `not_now`.
// The server puts the session back to active only while the park is still
// the open pause; a person's pause that took it over stands.
export const PARK_DECLINED_REASON_VALUES = [
  "answer_applied",
  "checkpoint_unavailable",
  "not_now",
] as const;
export const parkDeclinedRequestSchema = workerScopeSchema
  .extend({
    pause_control_id: z.string().min(1),
    reason: z.enum(PARK_DECLINED_REASON_VALUES),
  })
  .strict();
// `reverted` is false when the park was no longer the open pause: the worker
// then follows whatever control the next poll delivers.
export const parkDeclinedResponseSchema = z.object({ reverted: z.boolean() });

// The worker parks its own turn, which is about to run past its deadline
// with nothing left but unanswered requests: the server opens the same
// system pause a timed park would and names it, and only then may the
// worker interrupt, finalize and release under that id. A refusal is a 409;
// a server without the route answers 404, and the worker drains as before.
export const requestParkRequestSchema = workerScopeSchema
  .extend({ turn_id: turnIdSchema })
  .strict();
export const requestParkResponseSchema = z.object({
  pause_control_id: z.string().min(1),
});

// Sent before the engine admits a tool after an approval-wait checkpoint was
// committed: past this, that checkpoint no longer holds what the workspace
// will. `invalidated` is false only when no such checkpoint of this attempt
// exists; the worker admits the tool either way once the call succeeds.
export const invalidateApprovalCheckpointRequestSchema = workerScopeSchema
  .extend({ manifest_ref: z.string().min(1) })
  .strict();
export const invalidateApprovalCheckpointResponseSchema = z.object({
  invalidated: z.boolean(),
});

// Asks the server where the next checkpoint goes. The runtime's own verdict
// travels with it: the server decides which refusals outlive the turn and
// records those as the session's pending reason. The answer is authoritative —
// the revision and manifest key come from the committed pointer, never from
// the worker's memory of its restore point.
export const checkpointRequestSchema = workerScopeSchema
  .extend({
    preparation: z.discriminatedUnion("status", [
      z.object({ status: z.literal("ready") }).strict(),
      z
        .object({
          status: z.literal("rejected"),
          reason: checkpointBlockReasonSchema,
          detail: z.string().min(1),
        })
        .strict(),
    ]),
  })
  .strict();
export const checkpointRequestResponseSchema = z.discriminatedUnion("status", [
  z.object({
    status: z.literal("ready"),
    revision: revisionSchema,
    manifest_ref: z.string().min(1),
  }),
  z.object({
    status: z.literal("blocked"),
    reason: checkpointBlockReasonSchema,
    detail: z.string().min(1),
  }),
]);

// Commits a checkpoint outside a turn: onto the turn this attempt finalized
// last, which stays as it ended. Only that turn's id is accepted, and only
// while no later turn has started; anything else is a 409. A server without
// the route answers 404, and the worker goes on as before it existed.
export const checkpointCommitRequestSchema = workerScopeSchema
  .extend({ turn_id: turnIdSchema, checkpoint: checkpointRefSchema })
  .strict();
export const checkpointCommitResponseSchema = z.object({
  turn_id: turnIdSchema,
  checkpoint_revision: revisionSchema,
});

// The commits the worker's attribution repair must never remake: the
// workspace commit of each of the session's recent confirmed checkpoints. A
// push request pins exactly such a commit, so what a request already holds,
// or a later one can, is inside. Newest first; the server bounds the list.
export const MAX_PROTECTED_COMMITS = 32;
export const protectedCommitsRequestSchema = workerScopeSchema.strict();
export const protectedCommitsResponseSchema = z
  .object({
    commits: z
      .array(z.string().regex(/^[0-9a-f]{40}$/))
      .max(MAX_PROTECTED_COMMITS),
  })
  .strict();

// The commits a worker fetched the claim's unpinned additional repositories
// at, reported before its engine starts. The session keeps the first commit
// it ever records for a repository; the answer names the kept one for each
// reported repository, which the worker fetches instead when it differs.
// `restore_failed` names the pinned ones the worker could not fetch at
// their pin, for whatever reason: the session stops handing them out until
// the agent attaches them again. Called only by a worker that announced
// `repository_pins`.
export const REPOSITORY_PINS_MAX = 256;
const repositoryPinSchema = z
  .object({
    repository_id: z.string().min(1),
    commit: repositoryPinCommitSchema,
  })
  .strict();
export const repositoryPinsRequestSchema = workerScopeSchema
  .extend({
    pins: z.array(repositoryPinSchema).max(REPOSITORY_PINS_MAX),
    restore_failed: z
      .array(repositoryPinSchema)
      .max(REPOSITORY_PINS_MAX)
      .optional(),
  })
  .strict()
  .refine(
    (request) =>
      request.pins.length + (request.restore_failed?.length ?? 0) > 0,
    { message: "Report at least one pin or restore failure" },
  );
export const repositoryPinsResponseSchema = z
  .object({ pins: z.array(repositoryPinSchema).max(REPOSITORY_PINS_MAX) })
  .strict();

// One file of an agent's memory folder as an attempt mounts it: its path
// under the folder, and the revision its body is.
export const memoryFolderFileSchema = z.object({
  path: memoryPathSchema,
  revision: z.number().int().positive(),
  body_sha256: sha256HexSchema,
  body: z.string(),
});
// The agent's memory folder as it stands now, for the attempt to lay out
// before its engine starts; the server keeps which revisions it handed over.
// Empty while the agent's memory is off. Called only by a worker that
// announced `agent_memory`, on a claim that carried it.
export const memoryFilesRequestSchema = workerScopeSchema.strict();

/** How many files a turn hands in without their bodies, at most. */
export const MEMORY_HARVEST_UNREAD_MAX_FILES = 1_000;
/** The longest path a harvest names; a longer one is never handed in. */
export const MEMORY_HARVEST_PATH_MAX_LENGTH = 1_024;
// Any path, so that one outside the folder is refused and recorded by the
// server rather than answered as a bad request.
const memoryHarvestPathSchema = z
  .string()
  .min(1)
  .max(MEMORY_HARVEST_PATH_MAX_LENGTH);
// Files a read-write turn of the session changed and could not hand in, not
// yet told to a turn of it, by path; `more` counts the ones past the paths
// named (past the session's limit, or with a path longer than a harvest
// names). A release carries what its attempt could not tell; a mount answers
// what the session's earlier attempts left, for its first turn's input.
// Optional on both: a gateway older than it refuses it in a release with
// BAD_REQUEST, and a worker older than it drops it from the answer.
export const memoryDroppedSchema = z.object({
  paths: z.array(memoryHarvestPathSchema).max(MEMORY_DROPPED_MAX_PATHS),
  more: z.number().int().min(0).max(MEMORY_DROPPED_MORE_MAX),
});
export const memoryFilesResponseSchema = z.object({
  files: z.array(memoryFolderFileSchema),
  dropped: memoryDroppedSchema.optional(),
});
// What a turn that ended changed in the agent's memory folder, handed in by
// its worker after the turn's finalize was taken, in as many requests as the
// request size makes it: for each file the revision its copy came from (null
// for a new file) and its new body, or null when the session deleted it. The
// server reads the turn's own row for whether it may write, never the
// worker's word. `unread` names a file by path, size and hash without its
// body, for the record of what was not taken: one too large for a request
// (`size`; one larger than the folder holds is not read, and is named by its
// size under the hash of no body), every file of a turn that changed more
// than the folder holds (`file_count`, `folder_size`), or what the folder
// holds under a name or at a depth no memory file has (`path`: a name that
// is no UTF-8 written with `%XX` for each such byte, a directory by its path
// and a slash, and a folder that could not be listed as the whole turn's
// path, under the hash the server's own refusal of the turn has).
export const memoryHarvestRequestSchema = workerScopeSchema
  .extend({
    turn_id: turnIdSchema,
    files: z
      .array(
        z
          .object({
            path: memoryHarvestPathSchema,
            base_revision: z.number().int().positive().nullable(),
            body: z.string().nullable(),
          })
          .strict(),
      )
      .max(MEMORY_FOLDER_MAX_FILES),
    unread: z
      .array(
        z
          .object({
            path: memoryHarvestPathSchema,
            bytes: z.number().int().nonnegative(),
            body_sha256: sha256HexSchema,
            reason: z.enum(["size", "file_count", "folder_size", "path"]),
          })
          .strict(),
      )
      .max(MEMORY_HARVEST_UNREAD_MAX_FILES),
  })
  .strict();
// Refused whole, or each file's outcome: taken as the folder's current
// revision, held for a person, deleted, already so, or refused. A file
// another session changed since this one's copy was laid out is merged line
// by line: `body` is the merged file when it differs from what was handed
// in, and `unmerged` the lines this session wrote in the place of lines the
// other changed too (both are in the file). A file refused only as merged,
// where what was handed in passed alone, or as changed too much by both to
// be merged, says `merged`. The worker leaves its folder as the answer says
// and tells its next turn of the unmerged lines and of the files refused as
// merged. A file changed too much by both sessions to be lined up is
// refused so too, and says more: `held`, the revision this session's file
// was kept apart as, and `current`, the file as the folder has it, which
// the worker lays out so that the session's next change starts from it. A
// deletion of a file another session wrote since this one's copy was laid
// out is not carried out: it is answered `accepted` with that session's
// revision and the file's body, which the worker lays out and tells its
// next turn of. The new fields are optional and no outcome or reason is
// new: a worker from before them reads the answer. A request sent again
// after its answer was lost is answered as it was, whatever its files'
// outcomes were and whoever wrote them since.
export const memoryHarvestResponseSchema = z.union([
  z.object({ refused: z.enum(MEMORY_HARVEST_TURN_REFUSAL_VALUES) }),
  z.object({
    files: z.array(
      z.discriminatedUnion("outcome", [
        z.object({
          path: z.string(),
          outcome: z.literal("accepted"),
          revision: z.number().int().positive(),
          body: z.string().nullable(),
          unmerged: z.array(z.string()).optional(),
        }),
        z.object({
          path: z.string(),
          outcome: z.literal("quarantined"),
          revision: z.number().int().positive(),
        }),
        z.object({ path: z.string(), outcome: z.literal("deleted") }),
        z.object({ path: z.string(), outcome: z.literal("unchanged") }),
        z.object({
          path: z.string(),
          outcome: z.literal("refused"),
          reason: z.enum(MEMORY_HARVEST_REFUSAL_REASON_VALUES),
          merged: z.literal(true).optional(),
          held: z.number().int().positive().optional(),
          current: z
            .object({
              revision: z.number().int().positive(),
              body: z.string(),
            })
            .optional(),
        }),
      ]),
    ),
  }),
]);

// Whether a session allow still stands for one more call: the person who
// gave it is judged again as they stand now. `grant_request_id` is the
// request the allow answered; the rest names the call, for the record.
export const sessionAllowRequestSchema = workerScopeSchema
  .extend({
    turn_id: turnIdSchema,
    grant_request_id: requestIdSchema,
    tool_call_id: z.string().min(1).max(512),
    input_hash: sha256HexSchema,
  })
  .strict();
export const sessionAllowResponseSchema = z
  .object({ allowed: z.boolean() })
  .strict();

// Whether an allow a person gave still stands for one more call, from a
// worker that holds the allows itself: `session` for a session allow it
// keeps, `grant` for the allow a parked request left for the call its
// resumed turn makes again. The giver is judged again as they stand now. A
// turn's requester whose caller limits now leave out something the session
// loads gets `caller_limited`, with the words an input refused for that
// gets: the call is refused, not put to a person.
export const allowCheckRequestSchema = workerScopeSchema
  .extend({
    turn_id: turnIdSchema,
    allow: z.enum(["session", "grant"]),
    request_id: requestIdSchema,
    tool_call_id: z.string().min(1).max(512),
    input_hash: sha256HexSchema,
  })
  .strict();
export const allowCheckResponseSchema = z
  .object({
    allowed: z.boolean(),
    caller_limited: z
      .object({
        dimension: z.enum(CALLER_LIMIT_DIMENSION_VALUES),
        message: z.string().min(1).max(512),
      })
      .strict()
      .optional(),
  })
  .strict();

// What the worker runs, so the server can say whether the committed
// checkpoint can be resumed by it (runtime-core RuntimeFingerprint).
export const runtimeFingerprintSchema = z
  .object({
    engine: z.string().min(1),
    sdk_version: z.string().min(1),
    cli_version: z.string().min(1),
    profile_sha256: sha256HexSchema,
  })
  .strict();
export const restorePlanRequestSchema = workerScopeSchema
  .extend({
    runtime: runtimeFingerprintSchema,
    // The profile digests of the claim's restore_runtime_configs: a manifest
    // stamped with one of them is as compatible as one stamped with
    // runtime's. Sent only when there are some, so an older gateway's strict
    // parse never sees the field.
    alternate_profile_sha256s: z
      .array(sha256HexSchema)
      .min(1)
      .max(MAX_RESTORE_ALTERNATES)
      .optional(),
  })
  .strict();

// `version`, when present, is the only thing the worker may download: the
// key's current object can be a later write than the one the checkpoint
// verified.
const restoreObjectSchema = z.object({
  key: z.string().min(1),
  bytes: z.number().int().nonnegative(),
  sha256: sha256HexSchema,
  version: objectVersionSchema.optional(),
});
export const restoreArtifactSchema = z.discriminatedUnion("kind", [
  z.object({
    kind: z.enum([
      "transcript_root",
      "transcript_subagent",
      "workspace_bundle",
    ]),
    label: z.string(),
    objects: z.array(restoreObjectSchema),
  }),
  z.object({
    kind: z.literal("workspace_untracked"),
    label: z.string(),
    objects: z.array(
      restoreObjectSchema.extend({
        path: z.string().min(1),
        // Absent for a file restored without execute bits.
        executable: z.literal(true).exactOptional(),
        // Where in the file at `path` this part starts; absent for the start.
        offset: z.number().int().positive().exactOptional(),
      }),
    ),
  }),
]);
// Every revision tried and refused before the one restored, newest first,
// starting with the pointer's.
const restoreFallbackSchema = z.object({
  pointer_revision: revisionSchema,
  skipped: z
    .array(z.object({ revision: revisionSchema, reason: z.string().min(1) }))
    .min(1),
});
export const restorePlanSchema = z.object({
  revision: revisionSchema,
  manifest_ref: z.string().min(1),
  // What the restored revision's manifest must hash to. It equals the
  // claim's restore digest unless `fallback` says an earlier revision is
  // restored, and then only this names it.
  manifest_sha256: sha256HexSchema,
  manifest_version: objectVersionSchema.optional(),
  engine: z.string().min(1),
  resume: z.string().min(1),
  cwd: z.string().min(1),
  git_commit: z.string().regex(/^[0-9a-f]{40}$/),
  artifacts: z.array(restoreArtifactSchema),
  object_keys: z.array(z.string().min(1)),
  // Present only when the pointer's own checkpoint was damaged and the plan
  // restores an earlier revision (`revision` above) instead. The
  // resumed session is then older than the pointer says, so the worker must
  // not treat this as the checkpoint its claim named.
  fallback: restoreFallbackSchema.optional(),
});
// `none` is a new session. `unavailable` and `incompatible` are refusals the
// worker must fail its claim on: starting a fresh engine session on top of a
// session that has a checkpoint is exactly what the pointer exists to stop.
export const restorePlanResponseSchema = z.discriminatedUnion("status", [
  z.object({ status: z.literal("none") }),
  z.object({ status: z.literal("ready"), plan: restorePlanSchema }),
  z.object({
    status: z.literal("unavailable"),
    code: z.literal("CHECKPOINT_UNAVAILABLE"),
    reason: z.string().min(1),
  }),
  z.object({
    status: z.literal("incompatible"),
    code: z.literal("INCOMPATIBLE_CHECKPOINT"),
    mismatches: z.array(
      z.object({
        field: z.enum(["cliVersion", "engine", "profileSha256", "sdkVersion"]),
        expected: z.string(),
        found: z.string(),
      }),
    ),
    // Set when the pointer's checkpoint was damaged and it is the earlier
    // `revision` the runtime cannot resume.
    fallback: restoreFallbackSchema
      .extend({ revision: revisionSchema })
      .optional(),
  }),
]);

/**
 * The terminal reason of a turn the budget ended mid-turn: the engine ran out
 * of what the claim gave it (`remaining_budget_usd`), or finalize found the
 * session already spent when the engine reported a provider failure. Its
 * receipt fails with BUDGET_EXCEEDED rather than INTERNAL_ERROR.
 */
export const TURN_BUDGET_EXCEEDED_REASON = "budget_exceeded";

export const TURN_WORKSPACE_QUOTA_EXCEEDED_REASON = "workspace_quota_exceeded";

/**
 * The terminal reason of a turn its worker cut at the call one past
 * `WORKER_MAX_TURN_TOOL_CALLS`. Only the turn ends: the session takes its
 * next input as after any failed turn.
 */
export const TURN_TOOL_CALL_LIMIT_REASON = "tool_call_limit";

/**
 * The terminal reason of a turn its worker cut after `stall_after_sec` with
 * no model request and no tool output. Only the turn ends: the session takes
 * its next input as after any failed turn.
 */
export const TURN_STALLED_REASON = "turn_stalled";

/**
 * The terminal reason of a turn failed because its worker lost the lease
 * mid-turn: the session stays and goes on from its last checkpoint.
 */
export const TURN_WORKER_OWNERSHIP_LOST_REASON = "worker_ownership_lost";

/**
 * The terminal reason of a turn an emergency stop of its Slack channel cut
 * off (POST /v1/agents/{id}/slack-bindings/{binding_id}/emergency-stop): the
 * session is paused and goes on from its last checkpoint only when a person
 * continues the turn. The next turn is never given its input on its own.
 */
export const TURN_EMERGENCY_STOPPED_REASON = "emergency_stopped";

/** A turn that ended before its result: a person may go on from it. */
export const CUT_OFF_TURN_REASONS = [
  TURN_WORKER_OWNERSHIP_LOST_REASON,
  TURN_EMERGENCY_STOPPED_REASON,
] as const;

export function isCutOffTurnReason(reason: string | null | undefined) {
  return (CUT_OFF_TURN_REASONS as readonly unknown[]).includes(reason);
}

/** An interrupt that came before the turn's input reached the engine. */
export const TURN_INTERRUPTED_BEFORE_INPUT_REASON = "interrupted_before_input";
/** The turn's time ran out before its input reached the engine. */
export const TURN_TIMEOUT_BEFORE_INPUT_REASON = "turn_timeout_before_input";

/**
 * A turn that ended before its input reached the engine: nothing of it ran,
 * so it needs no checkpoint, and none has to cover it.
 */
export const BEFORE_INPUT_TURN_REASONS = [
  TURN_INTERRUPTED_BEFORE_INPUT_REASON,
  TURN_TIMEOUT_BEFORE_INPUT_REASON,
] as const;

/**
 * The terminal reason of a turn interrupted to park it on unanswered
 * requests. Its requests stay open, and the checkpoint it commits is what an
 * answer resumes from, so it is only ever an `interrupted` turn with one.
 */
export const TURN_INPUT_WAIT_PARKED_REASON = "input_wait_parked";

/**
 * `details.reason_code` of the egress authorizer's refusal of an attempt's
 * call once the turn it was handed last was stopped, or a stop of it was
 * accepted: nothing more goes out for that turn. A person's stop, not a
 * failure of the worker or the platform.
 */
export const EGRESS_TURN_STOPPED_REASON = "turn_stopped";

// Not strict, as `terminal` is not: a key a newer worker adds is dropped
// here, never a reason to refuse the turn's terminal.
const reportedCountSchema = z.number().int().nonnegative();

/**
 * Where the engine summarizes the conversation on its own: `threshold_tokens`
 * when it names one, and `max_tokens`, the window it fills (the model's, or
 * a smaller auto-compact window).
 */
export const turnCompactionReportSchema = z.object({
  threshold_tokens: z.number().int().positive().nullable(),
  max_tokens: z.number().int().positive(),
});

/**
 * What the model's context held when the turn ended: the last main-thread
 * call's prompt and answer, which the next turn sends again. `window` is the
 * model's context window as the engine knew it; null when it did not say.
 * `compacted_from_tokens`: the engine summarized the conversation during
 * the turn, and this is what it held before the last such summary.
 * `compaction`: where the engine summarizes on its own, as it said at the
 * end of the turn; null when it does not, or did not say.
 */
export const turnContextReportSchema = z.object({
  tokens: reportedCountSchema,
  window: z.number().int().positive().nullable(),
  model: z.string().min(1).max(200).nullable(),
  compacted_from_tokens: reportedCountSchema.nullable(),
  compaction: turnCompactionReportSchema.nullable(),
});

/**
 * How the worker spent the turn, by wall clock, in parts that do not
 * overlap: `run` is from the turn's delivery to the finalize, and the
 * others add up to it. `approval_wait` is time a person's answer was
 * awaited, `tool` time a tool call was open without one, `wrap_up` time
 * after the engine's result (the checkpoint), `model` the rest.
 */
export const turnPhasesReportSchema = z.object({
  run: reportedCountSchema,
  model: reportedCountSchema,
  tool: reportedCountSchema,
  approval_wait: reportedCountSchema,
  wrap_up: reportedCountSchema,
});

/**
 * `details.reason_code` of the egress authorizer's refusal of a public
 * package registry: the session's agent has them switched off.
 */
export const EGRESS_PACKAGES_OFF_REASON = "packages_off";

export const finalizeRequestSchema = workerScopeSchema
  .extend({
    turn_id: turnIdSchema,
    finalize_key: z.string().min(1),
    // The last source_sequence this attempt produced before the terminal.
    // The turn only closes once the stream is durable through it, so a
    // finalize can never overtake its own event tail. Zero means
    // the attempt has written no events yet.
    final_source_sequence: z.number().int().nonnegative().max(INT4_MAX),
    terminal: z.object({
      status: terminalTurnStatusSchema.exclude(["cancelled"]),
      reason: z.string().min(1).nullable(),
      result: z.unknown().nullable(),
      usage: z.unknown().nullable(),
      // What the engine says this turn cost, in USD; an estimate, not a bill.
      // Kept on the turn; the session's spend is what the egress proxy
      // metered. Absent or null when it gave no usable figure: the
      // turn reads as unreported. A turn known to have cost
      // nothing sends 0.
      cost_usd: z
        .number()
        .nonnegative()
        .max(MAX_TURN_COST_USD)
        .nullable()
        .optional(),
      // Absent from a worker that predates them; the turn then reads as
      // having no record of them.
      context: turnContextReportSchema.nullable().optional(),
      phases_ms: turnPhasesReportSchema.optional(),
    }),
    checkpoint: checkpointRefSchema.nullable(),
  })
  .strict()
  .refine(
    (request) =>
      request.terminal.reason !== TURN_INPUT_WAIT_PARKED_REASON ||
      (request.terminal.status === "interrupted" &&
        request.checkpoint !== null),
    {
      message: `${TURN_INPUT_WAIT_PARKED_REASON} is an interrupted turn with a checkpoint`,
      path: ["terminal", "reason"],
    },
  );
export const finalizeResponseSchema = z.object({
  turn_id: turnIdSchema,
  status: terminalTurnStatusSchema,
  checkpoint_revision: revisionSchema.nullable(),
});

// `pause_control_id` makes the release the drained attempt's answer to that
// pause: the coordinator commits the pause with it or refuses it (409
// CHECKPOINT_UNAVAILABLE while no safe checkpoint covers the session, 409
// REQUEST_STALE once the pause is not the open one), and a refused attempt
// keeps its lease. Without it the release is unconditional.
// `stop_kind: "drain"` says the worker was asked to stop (SIGTERM), not that
// it failed: a startup it ends is not counted against the session.
// A gateway older than `stop_kind` refuses it with BAD_REQUEST.
// `memory_dropped`: what the attempt's turns could not hand in and no turn
// of it was told, kept for the session's next attempt; the worker resends
// the release once without it when a gateway older than it refuses it.
export const releaseRequestSchema = workerScopeSchema
  .extend({
    reason: z.string().min(1),
    pause_control_id: z.string().min(1).optional(),
    stop_kind: z.literal("drain").optional(),
    memory_dropped: memoryDroppedSchema.optional(),
  })
  .strict();
export const releaseResponseSchema = z.object({ released: z.boolean() });

// Sent once the attempt restored what its claim named and the engine has
// loaded that session, before the first input poll. A session resumed from
// `paused` waits on it: this report is what makes it active again and
// settles the resume receipt, so no queued input is handed out before the
// restore is proven. For any other session it changes nothing.
// `unrestored_paths`: what the restored checkpoint left out because
// .gitignore kept it from being stored, for the session's thread. A gateway
// older than the field refuses it with BAD_REQUEST, and the worker then
// reports ready without it.
export const unrestoredPathsSchema = z
  .object({
    paths: z
      .array(z.string().regex(UNRESTORED_PATH_PATTERN))
      .max(MAX_UNRESTORED_PATHS),
    count: z.number().int().positive(),
  })
  .strict();
export const workerReadyRequestSchema = workerScopeSchema
  .extend({
    restored_revision: revisionSchema.nullable(),
    unrestored_paths: unrestoredPathsSchema.optional(),
  })
  .strict();
export const workerReadyResponseSchema = z.object({ activated: z.boolean() });

export type WorkerScope = z.infer<typeof workerScopeSchema>;
export type CheckpointRef = z.infer<typeof checkpointRefSchema>;
export type BootstrapClaimRequest = z.infer<typeof bootstrapClaimRequestSchema>;
export type BootstrapClaimResponse = z.infer<
  typeof bootstrapClaimResponseSchema
>;
export type ClaimGit = z.infer<typeof claimGitSchema>;
export type ClaimGitAuthor = z.infer<typeof claimGitAuthorSchema>;
export type WorkspaceRepository = z.infer<typeof workspaceRepositorySchema>;
export type WorkspaceDescriptor = z.infer<typeof workspaceDescriptorSchema>;
export type AdditionalWorkspaceRepository = z.infer<
  typeof additionalWorkspaceRepositorySchema
>;
export type ClaimPrincipal = z.infer<typeof claimPrincipalSchema>;
export type RuntimeConfig = z.infer<typeof runtimeConfigSchema>;
export type PlatformPrompt = z.infer<typeof platformPromptSchema>;
export type NextInputRequest = z.infer<typeof nextInputRequestSchema>;
export type NextInputResponse = z.infer<typeof nextInputResponseSchema>;
export type CheckpointBlockReason = z.infer<typeof checkpointBlockReasonSchema>;
export type TranscriptReport = z.infer<typeof transcriptReportSchema>;
export type HeartbeatRequest = z.infer<typeof heartbeatRequestSchema>;
export type CheckpointRequest = z.infer<typeof checkpointRequestSchema>;
export type CheckpointRequestResponse = z.infer<
  typeof checkpointRequestResponseSchema
>;
export type CheckpointCommitRequest = z.infer<
  typeof checkpointCommitRequestSchema
>;
export type CheckpointCommitResponse = z.infer<
  typeof checkpointCommitResponseSchema
>;
export type ProtectedCommitsRequest = z.infer<
  typeof protectedCommitsRequestSchema
>;
export type ProtectedCommitsResponse = z.infer<
  typeof protectedCommitsResponseSchema
>;
export type RepositoryPinsRequest = z.infer<typeof repositoryPinsRequestSchema>;
export type RepositoryPinsResponse = z.infer<
  typeof repositoryPinsResponseSchema
>;
export type MemoryFilesRequest = z.infer<typeof memoryFilesRequestSchema>;
export type MemoryFilesResponse = z.infer<typeof memoryFilesResponseSchema>;
export type MemoryDropped = z.infer<typeof memoryDroppedSchema>;
export type MemoryHarvestRequest = z.infer<typeof memoryHarvestRequestSchema>;
export type MemoryHarvestResponse = z.infer<typeof memoryHarvestResponseSchema>;
export type SessionAllowRequest = z.infer<typeof sessionAllowRequestSchema>;
export type SessionAllowResponse = z.infer<typeof sessionAllowResponseSchema>;
export type AllowCheckRequest = z.infer<typeof allowCheckRequestSchema>;
export type AllowCheckResponse = z.infer<typeof allowCheckResponseSchema>;
export type RestorePlanRequest = z.infer<typeof restorePlanRequestSchema>;
export type RestorePlanWire = z.infer<typeof restorePlanSchema>;
export type RestorePlanResponse = z.infer<typeof restorePlanResponseSchema>;
export type HeartbeatResponse = z.infer<typeof heartbeatResponseSchema>;
export type WorkerReadyRequest = z.infer<typeof workerReadyRequestSchema>;
export type UnrestoredPaths = z.infer<typeof unrestoredPathsSchema>;
export type WorkerReadyResponse = z.infer<typeof workerReadyResponseSchema>;
export type WorkerEvent = z.infer<typeof workerEventSchema>;
export type AppendEventsRequest = z.infer<typeof appendEventsRequestSchema>;
export type AppendEventsResponse = z.infer<typeof appendEventsResponseSchema>;
export type RegisterPendingRequest = z.infer<
  typeof registerPendingRequestSchema
>;
export type RegisterPendingResponse = z.infer<
  typeof registerPendingResponseSchema
>;
export type PendingSettlement = z.infer<typeof pendingSettlementSchema>;
export type WorkerCapabilities = z.infer<typeof workerCapabilitiesSchema>;
export type PendingControlRequest = z.infer<typeof pendingControlRequestSchema>;
export type ControlIntent = z.infer<typeof controlIntentSchema>;
export type PendingControlResponse = z.infer<
  typeof pendingControlResponseSchema
>;
export type FinalizeRequest = z.infer<typeof finalizeRequestSchema>;
export type TurnContextReport = z.infer<typeof turnContextReportSchema>;
export type TurnCompactionReport = z.infer<typeof turnCompactionReportSchema>;
export type TurnPhasesReport = z.infer<typeof turnPhasesReportSchema>;
export type PermissionGrant = z.infer<typeof permissionGrantSchema>;
export type PermissionClassifier = z.infer<typeof permissionClassifierSchema>;
export type ParkedDelivery = z.infer<typeof parkedDeliverySchema>;
export type RepositoryAttachOrder = z.infer<typeof repositoryAttachOrderSchema>;
export type RepositoryAttachResult = z.infer<
  typeof repositoryAttachResultSchema
>;
export type ParkDeclinedRequest = z.infer<typeof parkDeclinedRequestSchema>;
export type ParkDeclinedResponse = z.infer<typeof parkDeclinedResponseSchema>;
export type RequestParkRequest = z.infer<typeof requestParkRequestSchema>;
export type RequestParkResponse = z.infer<typeof requestParkResponseSchema>;
export type InvalidateApprovalCheckpointRequest = z.infer<
  typeof invalidateApprovalCheckpointRequestSchema
>;
export type InvalidateApprovalCheckpointResponse = z.infer<
  typeof invalidateApprovalCheckpointResponseSchema
>;

// What the engine made of the proxy's refusal: a 403 it calls an
// authentication failure, the refusal text, the last retry's status.
const PROVIDER_DIAGNOSIS = [
  "api_error_status",
  "provider_error",
  "last_retry_status",
  "result",
] as const;

/**
 * A provider failure on a session already spent, recorded as the budget
 * ending the turn. The caller decides from the session's spend; this only
 * rewrites, nulling the engine's diagnosis so the stored result does not
 * read as a credential fault.
 */
export function budgetEndedTerminal(
  terminal: FinalizeRequest["terminal"],
): FinalizeRequest["terminal"] {
  if (terminal.status !== "failed" || terminal.reason !== "api_error") {
    return terminal;
  }
  const { result } = terminal;
  return {
    ...terminal,
    reason: TURN_BUDGET_EXCEEDED_REASON,
    result:
      typeof result === "object" && result !== null
        ? {
            ...result,
            ...Object.fromEntries(
              PROVIDER_DIAGNOSIS.filter((key) => key in result).map((key) => [
                key,
                null,
              ]),
            ),
          }
        : result,
  };
}
export type FinalizeResponse = z.infer<typeof finalizeResponseSchema>;
export type ReleaseRequest = z.infer<typeof releaseRequestSchema>;
export type ReleaseResponse = z.infer<typeof releaseResponseSchema>;

// Every POST under /internal/worker. The control-host registers exactly
// these, and the compatibility baseline (./compat) is keyed by them: a worker
// still in the support window calls the routes and reads the responses of
// its own release.
export const WORKER_PROTOCOL_ROUTES = {
  "/bootstrap-claim": {
    request: bootstrapClaimRequestSchema,
    response: bootstrapClaimResponseSchema,
  },
  "/next-input": {
    request: nextInputRequestSchema,
    response: nextInputResponseSchema,
  },
  "/heartbeat": {
    request: heartbeatRequestSchema,
    response: heartbeatResponseSchema,
  },
  "/append-events": {
    request: appendEventsRequestSchema,
    response: appendEventsResponseSchema,
  },
  "/checkpoint-request": {
    request: checkpointRequestSchema,
    response: checkpointRequestResponseSchema,
  },
  "/checkpoint-commit": {
    request: checkpointCommitRequestSchema,
    response: checkpointCommitResponseSchema,
  },
  "/protected-commits": {
    request: protectedCommitsRequestSchema,
    response: protectedCommitsResponseSchema,
  },
  "/repository-pins": {
    request: repositoryPinsRequestSchema,
    response: repositoryPinsResponseSchema,
  },
  "/memory-files": {
    request: memoryFilesRequestSchema,
    response: memoryFilesResponseSchema,
  },
  "/memory-harvest": {
    request: memoryHarvestRequestSchema,
    response: memoryHarvestResponseSchema,
  },
  "/restore-plan": {
    request: restorePlanRequestSchema,
    response: restorePlanResponseSchema,
  },
  "/ready": {
    request: workerReadyRequestSchema,
    response: workerReadyResponseSchema,
  },
  "/session-allow": {
    request: sessionAllowRequestSchema,
    response: sessionAllowResponseSchema,
  },
  "/allow-check": {
    request: allowCheckRequestSchema,
    response: allowCheckResponseSchema,
  },
  "/register-pending": {
    request: registerPendingRequestSchema,
    response: registerPendingResponseSchema,
  },
  "/pending-control": {
    request: pendingControlRequestSchema,
    response: pendingControlResponseSchema,
  },
  "/park-declined": {
    request: parkDeclinedRequestSchema,
    response: parkDeclinedResponseSchema,
  },
  "/request-park": {
    request: requestParkRequestSchema,
    response: requestParkResponseSchema,
  },
  "/invalidate-approval-checkpoint": {
    request: invalidateApprovalCheckpointRequestSchema,
    response: invalidateApprovalCheckpointResponseSchema,
  },
  "/finalize": {
    request: finalizeRequestSchema,
    response: finalizeResponseSchema,
  },
  "/release": {
    request: releaseRequestSchema,
    response: releaseResponseSchema,
  },
} as const;
export type WorkerProtocolRoute = keyof typeof WORKER_PROTOCOL_ROUTES;

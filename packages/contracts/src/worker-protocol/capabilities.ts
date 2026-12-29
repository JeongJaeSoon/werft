import { z } from "zod";

// What this worker's image can do beyond the protocol's first version, sent on
// the calls whose answer the server shapes by it (the claim and the
// pending-control poll). The server never stores it: the worker that is asking
// is the one that has to parse the answer. Each key is a promise to parse a
// field an older worker's strict schemas refuse. A server older than a key
// refuses the body as a 400 whose `details.issues` names it; the worker sends
// once more without the refused key, so neither side has to deploy first.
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
     * Retired user variables: the server ignores the key, and no
     * `runtime_config` carries `env`. Workers from v0.6.15 do not announce
     * it; the key stays for older workers that do, until the worker protocol
     * baseline is a release that does not.
     */
    user_env: z.literal(true).optional(),
    /** Per-attempt values, separate from the runtime fingerprint. */
    session_environment: z.literal(true).optional(),
    /**
     * The worker gives a `repository_file` entry to the agent's commands
     * alone. Without it the server sends none.
     */
    session_shell_environment: z.literal(true).optional(),
    /**
     * After an `attach_repository` call the worker asks for the repository's
     * values (`/attached-environment`) and sets them for the agent's commands
     * while that repository is checked out. A worker without the key has them
     * told to the model as text.
     */
    attached_environment: z.literal(true).optional(),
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
     * `runtime_config` may carry `follow_user_language`: the engine is told
     * to answer in the language the person writes in.
     */
    follow_user_language: z.literal(true).optional(),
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
     * never handed a claim of more than LEGACY_WORKER_MCP_SERVERS workspace
     * servers.
     */
    workspace_mcp_wide: z.literal(true).optional(),
    /**
     * With `workspace_mcp_wide`: `mcp_servers` is not counted, and the worker
     * tells the engine of `workspace_mcp_left_out` once an attempt.
     */
    workspace_mcp_ordered: z.literal(true).optional(),
    /**
     * The worker tells the engine of `workspace_mcp_sign_in_again` once an
     * attempt. A worker without the key is not sent it.
     */
    workspace_mcp_sign_in_again: z.literal(true).optional(),
    /**
     * The worker tells the engine of `workspace_mcp_agent_account_off` once an
     * attempt. A worker without the key is not sent it.
     */
    workspace_mcp_agent_account_off: z.literal(true).optional(),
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
     * `runtime_config` may carry `session_allow_rules`: the server then takes
     * `approval_rules` on the report of a call such an allow covered. An
     * older server would drop the whole report for the field.
     */
    session_allow_rules: z.literal(true).optional(),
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
     * `runtime_config` may carry `classifier_park`: the worker then parks a
     * turn that waits on a person for a call auto mode refused, and the turn
     * that carries it on spends the allow (a grant with `refused_call`) on
     * its next same call. A worker without the key is sent neither.
     */
    classifier_park: z.literal(true).optional(),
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
    /**
     * With `agent_memory`: `/memory-files` answers the folders of the agent's
     * memory a turn may read (`folders`, `index`, and each file's `folder`),
     * the worker lays each out as a directory, and opens only the one a turn's
     * `memory_folder` names. A worker without the key is handed no memory: it
     * would open every folder to a turn that may write one.
     */
    agent_memory_folders: z.literal(true).optional(),
    /**
     * A pending-control answer may carry a `boundary_stop`: the worker stops
     * the turn before its next tool, or says on a later poll that it will
     * not (`boundary_stop_declined`). A worker without the key is sent none.
     */
    boundary_stop: z.literal(true).optional(),
    /**
     * The worker binds the claim's egress trace ID to its own address
     * through the egress proxy (`POST /egress-bind`) before its engine starts,
     * and starts the engine without the ID when that fails. A worker
     * without the key is issued none.
     */
    egress_start_bind: z.literal(true).optional(),
    /**
     * A claim may carry `workspace_restore`, a checkpoint whose conversation
     * is given up: the worker starts a new engine session, keeps a sound
     * checkout it finds on the volume as it is, and where there is none
     * brings back that checkpoint's workspace alone (`/restore-plan` with
     * `workspace_only`). A worker without the key is not handed such a
     * session: it would clone anew where the volume is gone.
     */
    workspace_restore: z.literal(true).optional(),
    /**
     * A claim may carry `workspace_stale`: the volume is behind the session's
     * workspace, and the worker keeps nothing it finds there. It writes the
     * claim's `restore` or `workspace_restore` over it, or with neither clears
     * it and prepares a new one, and `workspace_damaged` then says that a
     * checkpoint is there but is damaged. A worker without the key is handed such a
     * session only with a `restore`, which replaces the volume anyway.
     */
    workspace_stale: z.literal(true).optional(),
    /**
     * A claim may carry `workspace_reuse`: the volume was sealed as what
     * `restore` brings back (`/workspace-stamp`), and the worker keeps it
     * once it has checked that itself. A worker without the key restores.
     */
    workspace_reuse: z.literal(true).optional(),
    /**
     * A claim may carry a checkpoint whose bundles leave out the history the
     * session's remote has: the worker fetches the commits the manifest's
     * `remoteBase` names before it opens them. A worker without the key is
     * not handed a session whose checkpoint needs that, since it would find
     * the bundles unusable.
     */
    remote_base_restore: z.literal(true).optional(),
    /**
     * The same, where some of that history is of repositories the session
     * attached (`remoteBase.attached`), which the worker fetches from each.
     */
    attached_base_restore: z.literal(true).optional(),
    /**
     * A claim may carry `egress_trust`, the authorities the egress proxy
     * signs inspected HTTPS with: the worker hands them to the engine's
     * tools before it starts. The attempt of a worker without the key is
     * handed none and trusts none of them.
     */
    egress_trust: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `agents_md`, the agent's instructions the
     * engine's system prompt holds, and the worker puts a turn's `preface`
     * ahead of its input. A worker without the key runs with no agent
     * instructions.
     */
    agents_md: z.literal(true).optional(),
    /**
     * The worker checks the files a turn's agent picked to send (`/sent-files`)
     * before any goes out. The agent of a worker without the key has no tool
     * to pick one with.
     */
    file_check: z.literal(true).optional(),
    /**
     * A claim's grant may carry `folder`, and the worker spends it only on the
     * call made there. A worker without the key is not handed such a grant,
     * and asks again.
     */
    grant_folder: z.literal(true).optional(),
    /**
     * `runtime_config` may carry `classifier_blocked`: the server then takes
     * the key of that name on the report of a call auto mode blocked with no
     * person asked. An older server would drop the whole report for it.
     */
    classifier_blocked: z.literal(true).optional(),
    /**
     * The claim's repository may carry `contents_on_demand`: the worker clones
     * it without the contents of old files, and can save and restore a session
     * that works in such a clone. A worker without the key clones everything.
     */
    contents_on_demand: z.literal(true).optional(),
  })
  .strict();

/** A certificate authority's SHA-256 over its DER, lower case hex. */
export const egressCaFingerprintSchema = z.string().regex(/^[0-9a-f]{64}$/);

/**
 * The claim's `egress_trust`: the public certificates, PEM, of the
 * authorities a session starting now trusts for inspected HTTPS. Only for a
 * worker that announced the key; the server keeps their fingerprints on the
 * attempt as what it trusts. Top-level on the claim: older workers drop it.
 */
export const egressTrustSchema = z
  .object({
    certificates: z
      .array(
        z
          .object({
            fingerprint: egressCaFingerprintSchema,
            pem: z.string().min(1).max(16_384),
          })
          .strict(),
      )
      .min(1)
      .max(16),
  })
  .strict();
export type EgressTrust = z.infer<typeof egressTrustSchema>;

import type { WorkerCapabilities } from "@werft-ai/contracts";

/**
 * What this image parses beyond the protocol's first version, announced on
 * the claim and on every pending-control poll so the server shapes the answers
 * it hands this worker by it.
 */
export const WORKER_CAPABILITIES: WorkerCapabilities = {
  approval_remember: true,
  platform_tool_trust: true,
  permission_rules: true,
  // composition.ts hands `runtime_config.builtin_tools` to the runtime, and
  // the Claude adapter keeps them (builtin-tools.ts).
  builtin_tool_values: true,
  // composition.ts hands `runtime_config.response_language` to the runtime,
  // and the Claude adapter appends its instruction.
  response_language: true,
  // composition.ts hands `runtime_config.follow_user_language` to the runtime,
  // and the Claude adapter appends the sentence to the system prompt.
  follow_user_language: true,
  // composition.ts hands `runtime_config.skip_web_fetch_preflight` to the
  // runtime, and the Claude adapter sets the engine's skipWebFetchPreflight.
  web_fetch_preflight: true,
  answer_surface: true,
  // GitWorkspace fetches an additional repository's `commit` by name, and
  // the host reports what it pinned (worker-host.ts `pinRepositories`).
  repository_pins: true,
  // mcpServersOf (composition.ts) routes every `mcp_servers` entry, however
  // many, through its own `/mcp/<name>` proxy path.
  workspace_mcp: true,
  // The claim schema this image parses takes as many as a session may hold.
  workspace_mcp_wide: true,
  // The claim schema counts no servers, and worker-host.ts tells the engine
  // once an attempt of `runtime_config.workspace_mcp_left_out`
  // (workspace-mcp-left-out.ts).
  workspace_mcp_ordered: true,
  // worker-host.ts tells the engine once an attempt
  // (workspace-mcp-left-out.ts).
  workspace_mcp_sign_in_again: true,
  // The Claude adapter marks the tools an entry's `asks` names, so the engine
  // asks a person before each call of them (remote-mcp.ts).
  workspace_mcp_asks: true,
  workspace_mcp_agent_account_off: true,
  // The claim schema this image parses takes a repository skill's
  // `<source>:<name>`; extension names only label bundles here.
  qualified_extension_names: true,
  // publishExtensionBundles gives the engine a renamed copy of a bundle whose
  // claim names a `plugin_name`.
  renamed_extension_plugins: true,
  // The adapters leave the built-in `werft` server out of the checkpoint
  // fingerprint and relay its instructions, resources and prompts.
  werft_mcp: true,
  // worker-host.ts holds a session allow and asks `/allow-check` before
  // each call it covers; the engine is never handed the rule.
  session_allow_check: true,
  // tool-audit.ts reports a covered call with the rules offered for it, when
  // `runtime_config.session_allow_rules` says the server takes them.
  session_allow_rules: true,
  // The Claude adapter puts a call auto mode refused to a person when
  // `runtime_config.classifier_approval` says so (composition.ts).
  classifier_approval: true,
  // takeGrant spends a grant only under the policy its `policy_digest` names.
  grant_policy: true,
  // worker-host-approvals.ts checkpoints the wait for a call auto mode
  // refused, so its turn parks, and spends the allow carried for one
  // (`refused_call`) on the same call the resumed engine is made to ask for.
  classifier_park: true,
  // composition.ts reads the project settings switch by either name.
  repository_instructions: true,
  // worker-host.ts lays the claim's memory folder out (memory-folder.ts)
  // before the engine starts, and closes it to a turn that may not write it.
  agent_memory: true,
  // memory-folder.ts lays each of its folders out, and opens the turn's own
  agent_memory_folders: true,
  // worker-host.ts judges a `boundary_stop` before each tool of the turn it
  // names (boundary-stop.ts), and declines it on a later poll.
  boundary_stop: true,
  // The gateway client binds the claim's egress trace ID through the egress
  // proxy before the claim reaches the host, and hands the host a claim
  // without the ID when that fails (egress-bind.ts).
  egress_start_bind: true,
  // session-checkpoints.ts brings the claim's `workspace_restore` back, its
  // workspace alone, where the volume holds none, and starts a new engine
  // session either way.
  workspace_restore: true,
  // session-checkpoints.ts keeps nothing of a volume the claim calls
  // `workspace_stale`: written over, or cleared before the preparer runs.
  workspace_stale: true,
  // egress-trust.ts writes the claim's `egress_trust` under home, and the
  // Claude adapter points the engine's TLS variables at those files.
  egress_trust: true,
  // composition.ts hands `runtime_config.agents_md` to the runtime, and
  // worker-host.ts puts a turn's `preface` ahead of its input.
  agents_md: true,
  session_environment: true,
  // session-environment.ts keeps a repository's values out of the engine's
  // environment, and the Claude adapter hands them to Bash commands alone.
  session_shell_environment: true,
  // The Claude adapter asks for an attached repository's values once the
  // attach call ends (session-environment.ts), and sets them for the commands
  // run while that repository is checked out.
  attached_environment: true,
  // session-checkpoints.ts fetches what a light checkpoint leaves out before
  // it opens the bundles, or merges its changes onto a fresh clone.
  remote_base_restore: true,
  attached_base_restore: true,
  // session-checkpoints.ts takes a sealed volume as it is, where the claim
  // hands its seal and the disk answers to it.
  workspace_reuse: true,
  // sent-files.ts checks the files a turn's agent picked to send, once the
  // turn is finalized.
  file_check: true,
  // takeGrant spends a grant that names a `folder` only on the call made there.
  grant_folder: true,
  // tool-audit.ts marks the report of a call auto mode blocked, when
  // `runtime_config.classifier_blocked` says the server takes the mark.
  classifier_blocked: true,
  // GitWorkspace clones such a repository without the contents of old files,
  // and workspace-capture.ts downloads those a checkpoint of it has to hold.
  contents_on_demand: true,
};

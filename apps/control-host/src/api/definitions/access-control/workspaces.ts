import {
  auditRetentionRequestSchema,
  auditRetentionResponseSchema,
  auditSlackTextRequestSchema,
  auditSlackTextResponseSchema,
  channelReadingRequestSchema,
  channelReadingResponseSchema,
  githubSetupSkipRequestSchema,
  githubSetupSkipResponseSchema,
  newAgentPackagesRequestSchema,
  newAgentPackagesResponseSchema,
  publicWebReadRequestSchema,
  publicWebReadResponseSchema,
  renameWorkspaceRequestSchema,
  renameWorkspaceResponseSchema,
  sharedChannelsRequestSchema,
  sharedChannelsResponseSchema,
  webFetchPreflightRequestSchema,
  webFetchPreflightResponseSchema,
  webSearchRequestSchema,
  webSearchResponseSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

export const workspacesApi = defineApi({
  renameWorkspace: {
    method: "patch",
    path: "/v1/workspaces/{id}",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Rename the workspace (owner)",
    description:
      "Changes the name people see in the console. The workspace's id and slug stay as they are, and so do the names of Slack apps already created. Send the name you last read as `expected_name`: if someone else renamed the workspace since, the call answers 412 `VERSION_MISMATCH` and changes nothing. A change writes a `rename_workspace` receipt with `name_before` and `name_after` in its result. The name it already has answers 200 with `receipt_id: null` and writes nothing. The current name is `workspace.name` in GET /v1/auth/me. Owners, signed in; API keys are refused, and the caller is refused before the body is read.",
    auth: "session",
    body: renameWorkspaceRequestSchema,
    requestExample: { name: "Acme Robotics", expected_name: "Acme" },
    success: {
      status: 200,
      schema: renameWorkspaceResponseSchema,
      description: "The name as it is now and the change's receipt.",
      example: { name: "Acme Robotics", receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 412, 413, 503],
    errorCodes: { 412: ["VERSION_MISMATCH"] },
    idempotent: false,
  },
  setAuditRetention: {
    method: "post",
    path: "/v1/workspaces/{id}/audit-retention",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Set the audit log's retention window in days (primary owner only)",
    description:
      "At least 30 days; the default is 90. It sets the window the audit log lists; no audit row is deleted when it passes. A change writes a `set_audit_retention` receipt in the same transaction, with `audit_retention_days_before` (null when no value had been stored, not the default it stood for) and `audit_retention_days_after` in its result; setting the value already stored writes one too, and a refused change writes none. The current value is `workspace.settings.audit_retention_days` in GET /v1/auth/me.",
    auth: "session",
    body: auditRetentionRequestSchema,
    success: {
      status: 200,
      schema: named("AuditRetentionResponse", auditRetentionResponseSchema),
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setAuditSlackText: {
    method: "post",
    path: "/v1/workspaces/{id}/audit-slack-text",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Hide or show what people wrote in Slack in Audit view (primary owner only)",
    description:
      "Off by default. While on, an audit read of a conversation or a session leaves out the text a person wrote in Slack and keeps the link to it in Slack. Text written on the web, the agent's answers and the rest of the session record still show, and so does any of the Slack text that an answer or a summary repeats. Everyone's own reads of their conversations and sessions do not change. A change writes a `set_audit_slack_text` receipt in the same transaction. The current value is `workspace.settings.audit_slack_text_hidden` in GET /v1/auth/me.",
    auth: "session",
    body: auditSlackTextRequestSchema,
    requestExample: { audit_slack_text_hidden: true },
    success: {
      status: 200,
      schema: auditSlackTextResponseSchema,
      description: "The setting as saved, with the receipt of the change.",
      example: {
        audit_slack_text_hidden: true,
        receipt_id: "0199a0a0-1111-7000-8000-000000000001",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setWebFetchPreflight: {
    method: "post",
    path: "/v1/workspaces/{id}/web-fetch-preflight",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Turn the engine's WebFetch host check with Anthropic on or off (owner)",
    description:
      "Off by default. While on, the engine sends the host name to api.anthropic.com and asks whether it may fetch it before WebFetch dials it, so the worker must reach that host; when the check cannot be made, the call fails without fetching. While off, sessions the workspace starts or resumes from then on skip the check. Either way the egress allowlist decides which hosts a session may reach. Writes a `set_web_fetch_preflight` receipt. The current value is `workspace.settings.web_fetch_preflight` in GET /v1/auth/me.",
    auth: "session",
    body: webFetchPreflightRequestSchema,
    success: { status: 200, schema: webFetchPreflightResponseSchema },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setWebSearch: {
    method: "post",
    path: "/v1/workspaces/{id}/web-search",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Turn the engine's WebSearch on or off and set its domain list (owner)",
    description:
      "Off for a workspace made from this release on; a workspace made before stays on. While off, sessions the workspace claims from then on run without the WebSearch tool, and the egress proxy refuses any model call of its sessions that carries the web search tool (403), recording a `web_search_off` refusal on the session. An agent can be turned off on its own (PUT /v1/agents/{id}/web-search). The query goes to the model provider's search; allowed addresses and public web reads neither open nor close it. `web_search_domains` narrows the results only: `allow` keeps the ones of the domains the model chose that are on the list, or the whole list when none is; `block` adds the list to the ones the model kept out. Either way the other key the model sent is dropped. Null leaves the choice to the model. A domain has no scheme and covers its subdomains; it may end in a path. Send at least one of the two values; the one left out stays as it is. With `web_search_domains`, send what you last read of it as `expected_web_search_domains`: when that is not what is saved, or a request without it would change the list, the answer is 409 `settings_changed` and nothing is saved. Writes a `set_web_search` receipt with each value that changed, before and after. The current values are `workspace.settings.web_search` and `workspace.settings.web_search_domains` in GET /v1/auth/me.",
    auth: "session",
    body: webSearchRequestSchema,
    requestExample: {
      web_search: true,
      web_search_domains: { kind: "allow", domains: ["docs.example.com"] },
    },
    success: {
      status: 200,
      schema: webSearchResponseSchema,
      description: "Saved; the values as stored and the receipt's id.",
      example: {
        web_search: true,
        web_search_domains: { kind: "allow", domains: ["docs.example.com"] },
        receipt_id: "019a0000-0000-7000-8000-0000000000c1",
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  setPublicWebRead: {
    method: "post",
    path: "/v1/workspaces/{id}/public-web-read",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Turn public web read on or off for the workspace (owner)",
    description:
      "Off by default. While on, the egress proxy opens a public address that no allowed address lists, for GET, HEAD and OPTIONS requests only, to the sessions of every agent in the workspace. It reads each request under the workspace's certificate authority for inspected HTTPS, so a tool that does not trust that authority fails. It applies to hosts written as names. An IP address opens only when an allowed address lists it. A name that resolves to a private, metadata, link-local, loopback or installation address stays refused, and so does an address a credential is carried to. An allowed address that lists the host keeps deciding it. A change applies from the next new connection, at most 5 s later, and open connections are asked about again every 30 s. The access record of an address opened this way carries `allowed_by` `public:web_read`. One agent can be turned on while the workspace is off (PUT /v1/agents/{id}/public-web-read). Web search is a separate switch. Writes a `set_public_web_read` receipt with the values before and after. The current value is `workspace.settings.public_web_read` in GET /v1/auth/me.",
    auth: "session",
    body: publicWebReadRequestSchema,
    requestExample: { public_web_read: true },
    success: {
      status: 200,
      schema: publicWebReadResponseSchema,
      description: "Saved; the value as stored and the receipt's id.",
      example: {
        public_web_read: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c2",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setNewAgentPackages: {
    method: "post",
    path: "/v1/workspaces/{id}/new-agent-packages",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Turn the public package registries on or off for new agents (owner)",
    description:
      "Whether an agent made from now on starts with `packages_enabled` on: its sessions then download from the public npm, RubyGems, Go, PyPI, crates.io and Maven Central registries, and no other address opens. No agent that exists already changes; each is switched with `packages_enabled` (PATCH /v1/agents/{id}). On in an installation first set up with this version or later, off in one upgraded from an earlier version until an owner turns it on. Writes a `set_new_agent_packages` receipt with the values before and after. The current value is `workspace.settings.new_agent_packages` in GET /v1/auth/me.",
    auth: "session",
    body: newAgentPackagesRequestSchema,
    requestExample: { new_agent_packages: true },
    success: {
      status: 200,
      schema: newAgentPackagesResponseSchema,
      description: "Saved; the value as stored and the receipt's id.",
      example: {
        new_agent_packages: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c6",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setGitHubSetupSkipped: {
    method: "post",
    path: "/v1/workspaces/{id}/github-setup-skip",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Leave GitHub out of the workspace's first steps (owner)",
    description:
      "Whether the console's first steps leave out connecting the GitHub App, for every owner of the workspace. It connects and disconnects nothing: a GitHub App connected later still shows as connected. Writes a `set_github_setup_skipped` receipt with the values before and after. The current value is `workspace.settings.github_setup_skipped` in GET /v1/auth/me.",
    auth: "session",
    body: named("GitHubSetupSkipRequest", githubSetupSkipRequestSchema),
    requestExample: { github_setup_skipped: true },
    success: {
      status: 200,
      schema: named("GitHubSetupSkipResponse", githubSetupSkipResponseSchema),
      description: "Saved; the value as stored and the receipt's id.",
      example: {
        github_setup_skipped: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c7",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setChannelReading: {
    method: "post",
    path: "/v1/workspaces/{id}/channel-reading",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Set how the workspace's agents read Slack channels (owner)",
    description:
      "How far back (`channel_history_days`, 7 days at first) and how many posts at a time (`channel_history_posts`, 50 at first) a conversation reads a channel its agent is in; it may go on to earlier posts from there. `channel_search` (true at first) is whether an agent someone calls in Slack may search every public channel, those it is not in too; while false, agents read only the channels they are in, and no agent can be turned on by itself (PUT /v1/agents/{id}/channel-search). A conversation turn that starts reading after the change goes by the new values. Send at least one of the three values; the ones left out stay as they are. Writes a `set_channel_reading` receipt with each value that changed, before and after. The current values are in `workspace.settings` of GET /v1/auth/me.",
    auth: "session",
    body: channelReadingRequestSchema,
    requestExample: {
      channel_history_days: 7,
      channel_history_posts: 50,
      channel_search: true,
    },
    success: {
      status: 200,
      schema: channelReadingResponseSchema,
      description: "Saved; the values as stored and the receipt's id.",
      example: {
        channel_history_days: 7,
        channel_history_posts: 50,
        channel_search: true,
        receipt_id: "019a0000-0000-7000-8000-0000000000c3",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  setSharedChannels: {
    method: "post",
    path: "/v1/workspaces/{id}/shared-channels",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary:
      "Set what agents may do in Slack channels shared with another organization (owner)",
    description:
      "`shared_channel_calls` (true at first) is whether members may call agents in Slack channels shared with another organization; while false, no agent posts anything there, routine results included, and only the person who called is told. `shared_channel_tools` (false at first) is whether an agent's managers may turn on connected tools for such a channel: MCP servers, GitHub and API connections, on the workspace's own accounts alone. `shared_channel_files` (false at first) is the same for the files an agent made. Both are then turned on channel by channel (`shared_tools` and `shared_files` in PATCH /v1/agents/{id}/slack-bindings), and neither holds while `shared_channel_calls` is false. A channel keeps its own values while the workspace has them off. A channel with an invitation to another organization still pending counts as shared, and so does one Slack does not answer about. Applies from the next call. Send at least one of the three values; the ones left out stay as they are. Writes a `set_shared_channels` receipt with each value that changed, before and after. The current values are in `workspace.settings` of GET /v1/auth/me.",
    auth: "session",
    body: sharedChannelsRequestSchema,
    requestExample: {
      shared_channel_calls: true,
      shared_channel_tools: true,
      shared_channel_files: false,
    },
    success: {
      status: 200,
      schema: sharedChannelsResponseSchema,
      description: "Saved; the values as stored and the receipt's id.",
      example: {
        shared_channel_calls: true,
        shared_channel_tools: true,
        shared_channel_files: false,
        receipt_id: "019a0000-0000-7000-8000-0000000000c3",
      },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
});

import {
  RECEIPT_OPERATION_VALUES,
  type ReceiptOperation,
  type ReceiptRead,
} from "@werft-ai/contracts";
import { NOT_FOUND } from "../access-control/index.ts";

/**
 * The agent whose settings a receipt records: a change to the agent itself
 * or to one of its Slack bindings, read as agent.settings_read
 * (agent-rbac (b)). Null for any other receipt. A start refused for unbound
 * credentials also targets the agent, but records only what its caller
 * asked for, so it stays readable as before.
 */
export function settingsAgentOf(receipt: ReceiptRead): string | null {
  const target = receipt.target_ref;
  if (!("resource" in target) || receipt.operation === "create_session") {
    return null;
  }
  if (target.resource.kind === "agent") return target.resource.id;
  if (target.resource.kind !== "surface_binding") return null;
  const agentId = (receipt.result as { agent_id?: unknown } | null)?.agent_id;
  // Every binding receipt names its agent; one that does not is shown to
  // nobody rather than to everybody.
  if (typeof agentId !== "string") {
    throw NOT_FOUND();
  }
  return agentId;
}

/**
 * Where a receipt names an agent or one of its releases, so a
 * reader who may not use that agent (a private agent outside their teams) is
 * not told its id. One row per operation that carries one; an operation with
 * no row declares it carries none, and `tests/receipt-agent-refs.test.ts`
 * fails when the code that writes an operation's receipt puts an agent or
 * release id in it and this table has no row for that operation.
 */
export type AgentRefs = {
  /** `result` fields (a dotted path reaches into an object) holding an agent id, or an array of them. */
  agents?: readonly string[];
  /** `result` fields holding a release id, or an array of them. */
  releases?: readonly string[];
  /**
   * `target_ref` is that resource, not a session: its id is the agent's (or
   * the release's) own. A reader who may not use it gets 404.
   */
  target?: "agent" | "agent_release";
  /**
   * `result` fields saying what something of that agent's, or the
   * workspace's own when no agent is named, is called and reaches; null for
   * who is not told of it.
   */
  names?: readonly string[];
};

/** The routine a receipt is aimed at, which is there for who is told of its agent. */
export function targetRoutineOf({
  target_ref: target,
}: ReceiptRead): string | null {
  return "resource" in target && target.resource.kind === "routine"
    ? target.resource.id
    : null;
}

/**
 * Whether a receipt is aimed at a person's own API key and `userId` is not
 * known to be that person: true for a receipt that names no owner.
 */
export function onAnothersKey(
  { target_ref: target, result, actor }: ReceiptRead,
  userId: string | null,
): boolean {
  if (!("resource" in target) || target.resource.kind !== "api_key") {
    return false;
  }
  const { agent_id: agentId, owner_user_id: owner } = (result ?? {}) as Record<
    string,
    unknown
  >;
  if (typeof agentId === "string") return false;
  // A workspace owner's revoke names whose key it was; any other act on a key
  // is by the one whose it is.
  return userId === null || (owner ?? actor?.actor_user_id) !== userId;
}

/** Whether the receipt names an API connection of the whole workspace, no agent's. */
export function namesWorkspaceConnection(receipt: ReceiptRead): boolean {
  const { target_ref: target } = receipt;
  const row = agentRefsRowOf(receipt);
  const result = (receipt.result ?? {}) as Record<string, unknown>;
  return (
    row?.names !== undefined &&
    "resource" in target &&
    target.resource.kind === "workspace" &&
    !row.agents?.some((field) => typeof valueAt(result, field) === "string")
  );
}

/** The receipt without what its table row's `names` hold. */
export function withoutNames(receipt: ReceiptRead): ReceiptRead {
  const { result } = receipt;
  if (typeof result !== "object" || result === null || Array.isArray(result)) {
    return receipt;
  }
  const shown: Record<string, unknown> = { ...result };
  for (const name of agentRefsRowOf(receipt)?.names ?? []) {
    if (name in shown) shown[name] = null;
  }
  return { ...receipt, result: shown };
}

const ON_AGENT = { target: "agent" } as const;
// What the GitHub gate writes on a session: the agent and the release it ran.
const GATE = {
  // `opened_by_agent_id` is the agent that opened the pull request reviewed.
  agents: ["agent_id", "opened_by_agent_id"],
  releases: ["agent_release_id"],
} as const;
// What an egress exchange writes on a session.
const EXCHANGE = { agents: ["agent_id"], releases: ["release_id"] } as const;

export const RECEIPT_AGENT_REFS: Partial<Record<ReceiptOperation, AgentRefs>> =
  {
    // The usage listing of a team that went, and the agents it left.
    delete_team: {
      agents: ["agent_ids", "usage_agent_ids", "limits_agent_ids"],
    },

    // The agent that remembered the person.
    delete_departed_memory: { agents: ["agent_id"] },

    // The agent's own settings: the target is the agent.
    create_agent: ON_AGENT,
    update_agent: ON_AGENT,
    save_agent_settings: { ...ON_AGENT, releases: ["settings_id"] },
    create_agent_release: { ...ON_AGENT, releases: ["release_id"] },
    // `release_id` and `previous_release_id` on receipts from before the
    // rename.
    activate_agent: {
      ...ON_AGENT,
      releases: [
        "settings_id",
        "previous_settings_id",
        "release_id",
        "previous_release_id",
      ],
    },
    delete_agent: ON_AGENT,
    set_agent_managing_team: ON_AGENT,
    keep_agent_api_keys: ON_AGENT,
    set_agent_usage: ON_AGENT,
    set_agent_caller_limits: ON_AGENT,
    add_agent_manager: ON_AGENT,
    remove_agent_manager: ON_AGENT,
    add_additional_team: ON_AGENT,
    remove_additional_team: ON_AGENT,
    assign_agent_manager: ON_AGENT,
    add_agent_admin: ON_AGENT,
    remove_agent_admin: ON_AGENT,
    assign_ownerless_agent_admin: ON_AGENT,
    bind_credential: ON_AGENT,
    unbind_credential: ON_AGENT,
    link_agent_identity: ON_AGENT,
    revoke_agent_identity: ON_AGENT,
    set_agent_github: { ...ON_AGENT, agents: ["agent_id"] },
    set_agent_mcp: { ...ON_AGENT, agents: ["agent_id"] },
    set_agent_workspace_mcp: { ...ON_AGENT, agents: ["agent_id"] },
    set_agent_workspace_mcp_tools: { ...ON_AGENT, agents: ["agent_id"] },
    set_agent_pull_request_settings: { ...ON_AGENT, agents: ["agent_id"] },
    // The target is the workspace; the agent is named in the result.
    set_agent_api_connection: { agents: ["agent_id"] },
    create_api_connection: { agents: ["agent_id"], names: ["name", "hosts"] },
    // Of the workspace's connections alone.
    update_api_connection: {
      names: ["name", "hosts", "path_patterns", "path_patterns_before"],
    },
    // Receipts of earlier releases name the agent under `subject`.
    set_api_connection_key: {
      agents: ["agent_id", "subject.agent_id"],
      names: ["name", "hosts"],
    },
    delete_api_connection: { agents: ["agent_id"], names: ["name", "hosts"] },
    set_slack_allowed_bots: { target: "agent", agents: ["agent_id"] },
    // The conversation call's agent, null for a session's call.
    resolve_unknown_budget: { agents: ["agent_id"] },
    adjust_unknown_budget: { agents: ["agent_id"] },
    approve_slack_notice: { target: "agent", agents: ["agent_id"] },
    // An agent app's delete targets the agent; the link app's, the workspace.
    delete_slack_app: { agents: ["agent_id"] },
    recheck_slack_app_delete: { agents: ["agent_id"] },
    recreate_slack_app: { agents: ["agent_id"] },
    start_slack_app_approval: { target: "agent", agents: ["agent_id"] },
    approve_slack_app: { target: "agent", agents: ["agent_id"] },
    revoke_slack_notice: { target: "agent", agents: ["agent_id"] },
    set_conversation_rollout: { target: "agent", agents: ["agent_id"] },
    set_agent_proactive: { target: "agent", agents: ["agent_id"] },
    emergency_stop_agent: { target: "agent" },
    reenable_agent: { target: "agent" },
    set_agent_budget_limit: { target: "agent" },
    // An allowed address of the workspace; its agent, null for the whole one.
    allow_egress_destination: { agents: ["agent_id"] },
    remove_egress_destination: { agents: ["agent_id"] },
    // The agent that asked; the agents a decided request was asked by.
    request_egress_destination: { agents: ["agent_id"] },
    decide_egress_request: { agents: ["agent_ids"] },
    // A key made for an agent, or revoked.
    create_api_key: { agents: ["agent_id"], names: ["name"] },
    revoke_api_key: { agents: ["agent_id"], names: ["name"] },
    // Settings of one agent or of the workspace; the target says which.
    set_agent_engine_settings: { target: "agent", agents: ["target_id"] },
    set_agent_memory_access: { target: "agent" },
    set_env_variable: { target: "agent" },
    delete_env_variable: { target: "agent" },
    set_env_variable_grants: {
      target: "agent",
      agents: ["before.agents", "after.agents"],
    },
    // `approved_by` is the policy that approved (its release) or the actor
    // that did (an agent key's agent).
    resolve_push: {
      agents: ["approved_by.agent_id"],
      releases: ["approved_by.agent_release_id"],
    },
    push: {
      agents: ["approved_by.agent_id"],
      releases: ["approved_by.agent_release_id"],
    },
    // A skill moved to another directory of its repository: the agents it
    // was taken from (`optional` only on receipts from before that mode went).
    set_skill_repository_switch: {
      agents: ["detached.required", "detached.optional"],
    },
    // A file of the agent's memory folder; the target is the agent.
    revert_memory_file: { target: "agent" },
    purge_memory_file: { target: "agent" },
    release_memory_file: { target: "agent" },
    move_memory_file: { target: "agent" },
    move_memory_file_back: { target: "agent" },
    edit_memory_file: { target: "agent" },
    delete_memory_file_lines: { target: "agent" },
    erase_memory_revision: { target: "agent" },
    delete_memory_again: { target: "agent" },
    // A workspace MCP server's connection: the workspace's, a person's, or
    // an agent's; the target says which.
    set_workspace_mcp_credential: { target: "agent" },
    connect_workspace_mcp_server: { target: "agent" },
    disconnect_workspace_mcp_server: { target: "agent" },
    read_workspace_mcp_tools: { target: "agent" },
    // An extension on one agent (the bundle's own receipts carry no agent).
    attach_extension: { target: "agent" },
    detach_extension: { target: "agent" },
    // The target is the binding; its agent is in the result.
    set_surface_binding: { agents: ["agent_id"] },
    request_surface_binding: { agents: ["agent_id"] },
    resolve_surface_binding: { agents: ["agent_id"] },
    emergency_stop_surface_binding: { agents: ["agent_id"] },

    // A start or an input refused for an unbound credential, or an env value
    // refused: on the agent when no session exists yet, else on the session.
    create_session: {
      ...ON_AGENT,
      agents: ["agent_id"],
      releases: ["release_id"],
    },
    append_message: {
      ...ON_AGENT,
      agents: ["agent_id"],
      releases: ["release_id"],
    },
    reject_session_env: {
      ...ON_AGENT,
      agents: ["agent_id"],
      releases: ["release_id"],
    },

    // On a session.
    attach_repository: {
      agents: ["agent_id"],
      releases: ["agent_release_id"],
    },
    mint_github_token: GATE,
    dispatch_workflow: GATE,
    rerun_workflow: GATE,
    review_pull_request: GATE,
    merge_pull_request: GATE,
    // On the session a comment on GitHub went to; on the agent it called, or
    // the workspace, where it went to none.
    github_mention: { target: "agent", agents: ["agent_id"] },
    answer_comment: { agents: ["agent_id"] },
    // On a session or a conversation.
    arm_wait: { agents: ["agent_id"] },
    hand_off_work: { agents: ["agent_id", "receiver_agent_id"] },
    call_mcp: EXCHANGE,
    fetch_github_package: EXCHANGE,
    fetch_package: EXCHANGE,
  };

const KNOWN_OPERATIONS: ReadonlySet<string> = new Set(RECEIPT_OPERATION_VALUES);
// An operation a newer replica wrote has no row here, and reading it as one
// that carries no ids would show a private agent's ids, so it is read as one
// that may carry any id the rows above name, under any of their fields.
const UNKNOWN_OPERATION_REFS: AgentRefs = {
  agents: [
    ...new Set(
      Object.values(RECEIPT_AGENT_REFS).flatMap((r) => r.agents ?? []),
    ),
  ],
  releases: [
    ...new Set(
      Object.values(RECEIPT_AGENT_REFS).flatMap((r) => r.releases ?? []),
    ),
  ],
};

/** The row for the receipt's operation; none for a known one that carries no ids. */
export function agentRefsRowOf(receipt: ReceiptRead): AgentRefs | undefined {
  const { operation, target_ref: target } = receipt;
  if (Object.hasOwn(RECEIPT_AGENT_REFS, operation)) {
    return RECEIPT_AGENT_REFS[operation as ReceiptOperation];
  }
  if (KNOWN_OPERATIONS.has(operation)) return undefined;
  const kind = "resource" in target ? target.resource.kind : null;
  return kind === "agent" || kind === "agent_release"
    ? { ...UNKNOWN_OPERATION_REFS, target: kind }
    : UNKNOWN_OPERATION_REFS;
}

type Hidden = {
  agentIds: ReadonlySet<string>;
  releaseIds: ReadonlySet<string>;
};

/** The ids a receipt names through its table row, to ask which of them are hidden. */
export function agentRefsOf(receipt: ReceiptRead): {
  agentIds: string[];
  releaseIds: string[];
} {
  const row = agentRefsRowOf(receipt);
  const found = { agentIds: [] as string[], releaseIds: [] as string[] };
  // Whichever the operation, an agent key's receipt names that agent as actor.
  if (receipt.actor?.agent_id) found.agentIds.push(receipt.actor.agent_id);
  if (row === undefined) return found;
  const result = (receipt.result ?? {}) as Record<string, unknown>;
  for (const [fields, into] of [
    [row.agents ?? [], found.agentIds],
    [row.releases ?? [], found.releaseIds],
  ] as const) {
    for (const field of fields) {
      const value = valueAt(result, field);
      for (const id of Array.isArray(value) ? value : [value]) {
        if (typeof id === "string") into.push(id);
      }
    }
  }
  const target = receipt.target_ref;
  if (
    row.target !== undefined &&
    "resource" in target &&
    target.resource.kind === row.target
  ) {
    (row.target === "agent" ? found.agentIds : found.releaseIds).push(
      target.resource.id,
    );
  }
  return found;
}

/** Whether the receipt's own target is a hidden agent or release. */
export function targetsHidden(receipt: ReceiptRead, hidden: Hidden): boolean {
  const row = agentRefsRowOf(receipt);
  const target = receipt.target_ref;
  if (
    row?.target === undefined ||
    !("resource" in target) ||
    target.resource.kind !== row.target
  ) {
    return false;
  }
  return row.target === "agent"
    ? hidden.agentIds.has(target.resource.id.toLowerCase())
    : hidden.releaseIds.has(target.resource.id);
}

/**
 * The receipt without the hidden ids its table row names: a scalar becomes
 * null and a list loses them. Everything else stays, so the receipt reads as
 * it did for a person who could see the agent, minus what names it.
 */
export function maskAgentRefs(
  receipt: ReceiptRead,
  hidden: Hidden,
): ReceiptRead {
  const actor = receipt.actor;
  return maskResult(
    actor?.agent_id && hidden.agentIds.has(actor.agent_id.toLowerCase())
      ? { ...receipt, actor: { ...actor, agent_id: null } }
      : receipt,
    hidden,
  );
}

function maskResult(receipt: ReceiptRead, hidden: Hidden): ReceiptRead {
  const row = agentRefsRowOf(receipt);
  if (
    row === undefined ||
    typeof receipt.result !== "object" ||
    receipt.result === null ||
    Array.isArray(receipt.result)
  ) {
    return receipt;
  }
  const result = { ...(receipt.result as Record<string, unknown>) };
  for (const [fields, ids, lower] of [
    [row.agents ?? [], hidden.agentIds, true],
    [row.releases ?? [], hidden.releaseIds, false],
  ] as const) {
    const hides = (id: unknown) =>
      typeof id === "string" && ids.has(lower ? id.toLowerCase() : id);
    for (const field of fields) {
      const value = valueAt(result, field);
      if (Array.isArray(value)) {
        setAt(
          result,
          field,
          value.filter((id) => !hides(id)),
        );
      } else if (hides(value)) {
        setAt(result, field, null);
        for (const name of row.names ?? []) {
          if (name in result) result[name] = null;
        }
      }
    }
  }
  return { ...receipt, result };
}

function valueAt(root: Record<string, unknown>, path: string): unknown {
  let node: unknown = root;
  for (const key of path.split(".")) {
    if (typeof node !== "object" || node === null) return undefined;
    node = (node as Record<string, unknown>)[key];
  }
  return node;
}

// Copies each object on the path, so the receipt the caller passed stays as it was.
function setAt(root: Record<string, unknown>, path: string, value: unknown) {
  const keys = path.split(".");
  let node = root;
  for (const key of keys.slice(0, -1)) {
    node = node[key] = { ...(node[key] as Record<string, unknown>) };
  }
  node[keys[keys.length - 1] as string] = value;
}

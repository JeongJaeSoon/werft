import {
  AUTO_MODE_ALLOW_RULE_CHANGES_MAX,
  AUTO_MODE_ALLOW_RULE_LIMITS,
  agentAutoModeAllowRuleParamsSchema,
  agentAutoModeAllowRulesSchema,
  agentIdParamsSchema,
  autoModeAllowRuleChangesSchema,
  autoModeAllowRuleRequestSchema,
  deletedAutoModeAllowRuleSchema,
  savedAutoModeAllowRuleSchema,
  workspaceAutoModeAllowRuleParamsSchema,
  workspaceAutoModeAllowRulesSchema,
  workspaceParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

const USER_ID = "3e7f1a90-5c2d-4b8e-8f61-2a9d0c4b7e35";

const RULE = {
  id: "019a0000-0000-7000-8000-0000000000d1",
  text: "Deploying to the staging cluster (stg-) is allowed. It is separate from production.",
  updated_by: USER_ID,
  updated_at: "2027-01-04T01:00:00.000Z",
} as const;

const AGENT_RULE = {
  ...RULE,
  id: "019a0000-0000-7000-8000-0000000000d2",
  text: "Creating and deleting preview environments whose names start with preview- is allowed.",
} as const;

const PEOPLE = [
  { user_id: USER_ID, display_name: "Ada Owner", active: true },
] as const;

const RECEIPT_ID = "019a0000-0000-7000-8000-0000000000d3";

const { rule, total, count } = AUTO_MODE_ALLOW_RULE_LIMITS;

const LIMITS = `One rule holds up to ${rule} characters (UTF-16 code units), and the workspace, like each agent, up to ${count} rules of ${total} characters together. Past a limit it is 400 and nothing is saved: \`details.reason_code\` is \`allow_rule_too_long\`, \`too_many_allow_rules\` or \`allow_rules_too_long\`, \`details.max\` the limit and \`details.over\` how many characters, or rules, have to go.`;

const OWNERS =
  "Owners of the workspace, signed in; an agent's managers, members and API keys are 403, refused before the body is read.";

const AGENT_READERS =
  "Whoever reads the agent's settings (`agent.settings_read`), signed in: the agent is not found for anyone else, and an API key is 403.";

const WHAT =
  "Auto mode takes what a rule describes for allowed when it judges a call, as the rule is written: nothing is added to it or changed. A rule opens no call that is refused or asked about before auto mode, and no address, secret or budget. A session follows a change from its next request.";

const AUTO_MODE_ALLOW_RULES_RULE_ID_PARAMETER =
  "The allow rule's id, from the list.";

export const autoModeAllowRulesApi = defineApi({
  listWorkspaceAutoModeAllowRules: {
    method: "get",
    path: "/v1/workspaces/{id}/auto-mode-allow-rules",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "List the workspace's allow rules for auto mode",
    description: `${WHAT} These apply to every agent in the workspace. Oldest first. Every signed-in member of the workspace; an API key is 403.`,
    auth: "session",
    success: {
      status: 200,
      schema: workspaceAutoModeAllowRulesSchema,
      description: "The workspace's rules.",
      example: { rules: [RULE], people: PEOPLE },
    },
    errors: [401, 403, 404, 503],
  },
  addWorkspaceAutoModeAllowRule: {
    method: "post",
    path: "/v1/workspaces/{id}/auto-mode-allow-rules",
    params: workspaceParamsSchema,
    tag: "Workspace settings",
    summary: "Add an allow rule for every agent in the workspace (owner)",
    description: `${WHAT} ${LIMITS} Writes an \`add_auto_mode_allow_rule\` receipt with \`text_before\` (null) and \`text_after\`. ${OWNERS}`,
    auth: "session",
    body: autoModeAllowRuleRequestSchema,
    bodyAfterAccess: true,
    requestExample: { text: RULE.text },
    success: {
      status: 201,
      schema: savedAutoModeAllowRuleSchema,
      description: "The rule as stored and the receipt's id.",
      example: { rule: RULE, receipt_id: RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  editWorkspaceAutoModeAllowRule: {
    method: "patch",
    path: "/v1/workspaces/{id}/auto-mode-allow-rules/{rule_id}",
    params: workspaceAutoModeAllowRuleParamsSchema,
    parameters: { rule_id: AUTO_MODE_ALLOW_RULES_RULE_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Change the text of a workspace allow rule (owner)",
    description: `${LIMITS} Writes an \`edit_auto_mode_allow_rule\` receipt with \`text_before\` and \`text_after\`; saving the text already stored writes none. ${OWNERS}`,
    auth: "session",
    body: autoModeAllowRuleRequestSchema,
    bodyAfterAccess: true,
    requestExample: { text: RULE.text },
    success: {
      status: 200,
      schema: savedAutoModeAllowRuleSchema,
      description: "The rule as stored and the receipt's id.",
      example: { rule: RULE, receipt_id: RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  deleteWorkspaceAutoModeAllowRule: {
    method: "delete",
    path: "/v1/workspaces/{id}/auto-mode-allow-rules/{rule_id}",
    params: workspaceAutoModeAllowRuleParamsSchema,
    parameters: { rule_id: AUTO_MODE_ALLOW_RULES_RULE_ID_PARAMETER },
    tag: "Workspace settings",
    summary: "Delete a workspace allow rule (owner)",
    description: `A session follows it from its next request; the request under way ends with the rules it began with. Writes a \`delete_auto_mode_allow_rule\` receipt with \`text_before\` and \`text_after\` (null). To take it back, add the text again. ${OWNERS}`,
    auth: "session",
    success: {
      status: 200,
      schema: deletedAutoModeAllowRuleSchema,
      description: "Deleted; the receipt's id.",
      example: { receipt_id: RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  listAgentAutoModeAllowRules: {
    method: "get",
    path: "/v1/agents/{id}/auto-mode-allow-rules",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "List the allow rules auto mode has for the agent",
    description: `${WHAT} \`rules\` are the agent's own and \`workspace_rules\` its workspace's, which apply to it too, each oldest first. They reach the agent's sessions only while they run in auto mode, which their model and its connection decide: \`in_auto_mode\` says it for the settings in use, and is null while there are none. The rules are kept either way. ${AGENT_READERS}`,
    auth: "session",
    success: {
      status: 200,
      schema: agentAutoModeAllowRulesSchema,
      description: "The agent's rules and its workspace's.",
      example: {
        rules: [AGENT_RULE],
        workspace_rules: [RULE],
        in_auto_mode: true,
        people: PEOPLE,
      },
    },
    errors: [401, 403, 404, 503],
  },
  listAgentAutoModeAllowRuleChanges: {
    method: "get",
    path: "/v1/agents/{id}/auto-mode-allow-rules/changes",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "List the latest changes to an agent's allow rules",
    description: `Up to ${AUTO_MODE_ALLOW_RULE_CHANGES_MAX}, newest first: who added, edited or deleted which of the agent's own rules, with its text before and after. A change to a workspace rule is in the audit log alone. ${AGENT_READERS}`,
    auth: "session",
    success: {
      status: 200,
      schema: autoModeAllowRuleChangesSchema,
      description: "The changes.",
      example: {
        items: [
          {
            receipt_id: RECEIPT_ID,
            change: "added",
            text_before: null,
            text_after: AGENT_RULE.text,
            changed_by: USER_ID,
            changed_at: AGENT_RULE.updated_at,
          },
        ],
        people: PEOPLE,
      },
    },
    errors: [401, 403, 404, 503],
  },
  addAgentAutoModeAllowRule: {
    method: "post",
    path: "/v1/agents/{id}/auto-mode-allow-rules",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Add an allow rule for one agent (owner)",
    description: `${WHAT} ${LIMITS} It makes no new settings version. Writes an \`add_auto_mode_allow_rule\` receipt with \`text_before\` (null) and \`text_after\`. ${OWNERS}`,
    auth: "session",
    body: autoModeAllowRuleRequestSchema,
    bodyAfterAccess: true,
    requestExample: { text: AGENT_RULE.text },
    success: {
      status: 201,
      schema: savedAutoModeAllowRuleSchema,
      description: "The rule as stored and the receipt's id.",
      example: { rule: AGENT_RULE, receipt_id: RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  editAgentAutoModeAllowRule: {
    method: "patch",
    path: "/v1/agents/{id}/auto-mode-allow-rules/{rule_id}",
    params: agentAutoModeAllowRuleParamsSchema,
    parameters: { rule_id: AUTO_MODE_ALLOW_RULES_RULE_ID_PARAMETER },
    tag: "Agents",
    summary: "Change the text of an agent's allow rule (owner)",
    description: `${LIMITS} A workspace rule is not changed here. Writes an \`edit_auto_mode_allow_rule\` receipt with \`text_before\` and \`text_after\`; saving the text already stored writes none. ${OWNERS}`,
    auth: "session",
    body: autoModeAllowRuleRequestSchema,
    bodyAfterAccess: true,
    requestExample: { text: AGENT_RULE.text },
    success: {
      status: 200,
      schema: savedAutoModeAllowRuleSchema,
      description: "The rule as stored and the receipt's id.",
      example: { rule: AGENT_RULE, receipt_id: RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  deleteAgentAutoModeAllowRule: {
    method: "delete",
    path: "/v1/agents/{id}/auto-mode-allow-rules/{rule_id}",
    params: agentAutoModeAllowRuleParamsSchema,
    parameters: { rule_id: AUTO_MODE_ALLOW_RULES_RULE_ID_PARAMETER },
    tag: "Agents",
    summary: "Delete an agent's allow rule (owner)",
    description: `A session follows it from its next request; the request under way ends with the rules it began with. Writes a \`delete_auto_mode_allow_rule\` receipt with \`text_before\` and \`text_after\` (null). To take it back, add the text again. ${OWNERS}`,
    auth: "session",
    success: {
      status: 200,
      schema: deletedAutoModeAllowRuleSchema,
      description: "Deleted; the receipt's id.",
      example: { receipt_id: RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});

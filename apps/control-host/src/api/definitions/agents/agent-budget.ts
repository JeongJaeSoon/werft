import {
  agentBudgetLimitResponseSchema,
  agentIdParamsSchema,
  listAgentBudgetsQuerySchema,
  listAgentBudgetsResponseSchema,
  putAgentBudgetLimitRequestSchema,
  putAgentBudgetLimitResponseSchema,
} from "@werft-ai/contracts";
import { defineApi, named } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_TEAM,
  EXAMPLE_TEAM_ID,
} from "../shared.ts";

export const agentBudgetApi = defineApi({
  getAgentBudgetLimit: {
    method: "get",
    path: "/v1/agents/{id}/budget-limit",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "An agent's monthly budget",
    description:
      "Owners, the agent's managers and the people in its managing team and additional teams (`agent.budget_read`); anyone else is 403. An id that is no live agent of this workspace is 404. The budget is what the agent may spend each month in USD, months cut in the installation's budget time zone (`usage.time_zone`). It is 0 until an owner sets it, and at 0 the agent does not run for anyone. `revision` is opaque: compare it, never read it as a number or a time. It changes on every write of the budget and is `null` while none was ever set.\n\n`usage` is the agent's account this month. `cost_usd.spent` is taken from the budget and is the sum of two parts: `billed`, what the provider charges, and `converted`, what calls on connections nobody is billed for (`billing: none`) would have cost at the model's list price. A call settled from an estimate counts too. `reserved` is what running calls hold. `stopped` says that no call goes through now: the budget is spent, or too little of it is left for any call (`short_of_percent`). It lifts once a call goes through again, the budget is raised or the month ends. `agent_stopped` is the same.\n\n`unpriced_model` names the model the agent runs on when nothing prices it: its calls take nothing from the budget until an owner enters its rates (`PUT /v1/installation/settings/connections/{id}/model-billing`). It is `null` otherwise.\n\n`turn_call_usd` is what one model call of the agent's turn in a conversation holds of the budget while it runs, the most it can cost at the model's price. A budget that is not more than this lets no such call through. It is `null` while the agent has no model or nothing prices it.",
    auth: "session",
    success: {
      status: 200,
      schema: agentBudgetLimitResponseSchema,
      description: "The agent's budget and its account this month.",
      example: {
        agent_id: EXAMPLE_AGENT_ID,
        limit: { cost_usd: 50 },
        revision: "1764892800123456",
        usage: {
          period_start: "2026-12-01",
          time_zone: "Asia/Seoul",
          agent_stop_percent: 100,
          estimated_call_count: 1,
          cost_usd: {
            spent: 41.6,
            billed: 30.2,
            converted: 11.4,
            converted_in_workspace: true,
            reserved: 0.5,
            agent_stopped: false,
            stopped: false,
          },
          tokens: { spent: 1250000, reserved: 8000 },
        },
        unpriced_model: null,
        turn_call_usd: 2.87,
      },
    },
    errors: [401, 403, 404, 503],
  },
  putAgentBudgetLimit: {
    method: "put",
    path: "/v1/agents/{id}/budget-limit",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Set an agent's monthly budget",
    description:
      "Owners (`agent.budget.manage`); the agent's managers and anyone else are 403. An id that is no live agent of this workspace is 404. `cost_usd` is the new budget in USD, kept to six decimals (an amount below 0.0000005 is kept as 0). There is no unlimited budget. At 0 the agent stops for everyone: it starts nothing new, and its open sessions stop at their next model call. The budget holds from the next model call on, against what the agent has spent and holds this month, so raising it lets the agent run at once. It is no part of the saved settings. Writes a `set_agent_budget_limit` receipt with the budget before and after unless nothing changed (`receipt_id` null). Send the `revision` you read as `expected_revision` (`null` when it was `null`): a budget changed since (another tab, another owner) is 409 REVISION_CONFLICT and nothing is written. Left out, the budget is replaced whatever it is now.",
    auth: "session",
    body: putAgentBudgetLimitRequestSchema,
    requestExample: {
      cost_usd: 50,
      expected_revision: "1764892800123456",
    },
    success: {
      status: 200,
      schema: putAgentBudgetLimitResponseSchema,
      description: "The budget now held.",
      example: {
        agent_id: EXAMPLE_AGENT_ID,
        limit: { cost_usd: 50 },
        revision: "1764892800234567",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  listAgentBudgets: {
    method: "get",
    path: "/v1/agent-budgets",
    tag: "Agents",
    summary: "Every agent's monthly budget",
    description:
      "Owners only. An agent's managers and the people in its managing team and additional teams read their own agent with `GET /v1/agents/{id}/budget-limit` and are 403 here, as is anyone else.\n\nLists every agent of this workspace that is not deleted, drafts included, with the fields of that route plus the agent's `name`, its managing `team` and `days`.\n\n`days` is what the agent's account was charged each day this month, cut in `usage.time_zone`. Days with no charge are left out. A call counts on the day it ended, and a corrected amount that arrives later counts on the day it came, so a day can be negative. The days add up to `usage.cost_usd.spent` and `usage.tokens.spent`.\n\nSorted by `name`, then `agent_id`, `limit` per page. Pass `next_cursor` back as `cursor` for the next page. It is null on the last one. An agent renamed while you page can show twice or not at all.",
    auth: "session",
    query: named("ListAgentBudgetsQuery", listAgentBudgetsQuerySchema),
    success: {
      status: 200,
      schema: listAgentBudgetsResponseSchema,
      description: "A page of the workspace's agents and their budgets.",
      example: {
        items: [
          {
            agent_id: EXAMPLE_AGENT_ID,
            name: "release keeper",
            team: { id: EXAMPLE_TEAM_ID, name: EXAMPLE_TEAM.name },
            limit: { cost_usd: 50 },
            revision: "1764892800123456",
            usage: {
              period_start: "2026-12-01",
              time_zone: "Asia/Seoul",
              agent_stop_percent: 100,
              estimated_call_count: 0,
              cost_usd: {
                spent: 12.75,
                billed: 8.25,
                converted: 4.5,
                converted_in_workspace: true,
                reserved: 0.5,
                agent_stopped: false,
                stopped: false,
              },
              tokens: { spent: 410000, reserved: 8000 },
            },
            unpriced_model: null,
            days: [
              { date: "2026-12-01", cost_usd: 4.5, tokens: 150000 },
              { date: "2026-12-03", cost_usd: 8.25, tokens: 260000 },
            ],
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
});

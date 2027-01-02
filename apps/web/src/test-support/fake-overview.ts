import type {
  AgentBudgetLimitResponse,
  ListAgentBudgetsResponse,
  OverviewResponse,
  SettingsConnection,
} from "@werft-ai/contracts";
import demo from "../demo/fixtures.json";
import {
  GITHUB_SETTINGS,
  githubConnection,
  githubInstallation,
  githubSettings,
  json,
  me,
  memberPage,
  USER_ID,
} from "./fake-api.ts";

export const MODEL_CONNECTION: SettingsConnection = {
  id: "anthropic-main",
  origin: "console",
  state: "active",
  kind: "anthropic",
  endpoint: "https://api.anthropic.com",
  billing: "per_token",
  auth_kind: "api_key",
  credential: { source: "stored", last4: "abcd" },
  models: ["claude-sonnet-5"],
  created_at: "2026-10-01T00:00:00.000Z",
  disabled_at: null,
};

export const modelConnections =
  (...items: readonly SettingsConnection[]) =>
  () =>
    json(200, { items, credential_hosts: null, endpoint_defaults: {} });

const member = (user_id: string) => ({
  user_id,
  email: "someone@example.com",
  display_name: "Someone",
  role: "owner" as const,
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
});

/** A workspace owner whose first steps are all done, so none are listed. */
export const settledAdmin = {
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(
      200,
      memberPage({
        items: [
          member(USER_ID),
          member("1b1d0c7e-1f27-4a3e-8a8e-9c1b2d3e4f50"),
        ],
        next_cursor: null,
      }),
    ),
  "GET /v1/invites": () => json(200, { items: [] }),
  "GET /v1/agents": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/agents/counts": () =>
    json(200, {
      counts: {
        all: 1,
        assigned: 1,
        active: 1,
        draft: 0,
        inactive: 0,
        without_manager: 0,
        slack_installed: 1,
      },
    }),
  "GET /v1/sessions": () =>
    json(200, {
      items: [recorded("/v1/sessions").items[0]],
      next_cursor: null,
    }),
  "GET /v1/installation/settings/connections":
    modelConnections(MODEL_CONNECTION),
  [`GET ${GITHUB_SETTINGS}`]: () =>
    json(200, {
      ...githubSettings(),
      connections: [
        githubConnection({ installations: [githubInstallation()] }),
      ],
    }),
};

/**
 * An answer the demo build recorded: the client holds every answer to the
 * contract, so the long ones start from these.
 */
export function recorded(path: string) {
  const found = Object.entries(demo.responses).find(
    ([key]) => key === path || key.startsWith(`${path}?`),
  );
  return JSON.parse(JSON.stringify((found?.[1] as { json: unknown }).json));
}

/** What the overview reads: nothing done and nothing waiting, but for `own`. */
export const overview = ({
  day,
  ...own
}: {
  readonly day?: Partial<OverviewResponse["day"]>;
} & Partial<Omit<OverviewResponse, "day">> = {}): OverviewResponse => ({
  day: {
    finished: 0,
    failed: 0,
    replies: 0,
    running: 0,
    finished_without_asking: 0,
    queued: 0,
    ...day,
  },
  agents: [],
  long_waits: { sessions: 0, oldest_at: null, people: [] },
  stopped_routines: [],
  ...own,
});

export const overviewAgent = (
  id: string,
  name: string,
  own: Partial<Omit<OverviewResponse["agents"][number], "agent">> = {},
): OverviewResponse["agents"][number] => ({
  agent: { id: id as never, name },
  finished: 0,
  failed: 0,
  replies: 0,
  running: 0,
  last_active_at: new Date().toISOString(),
  ...own,
});

/** An agent's month, ten days in, its own work stopped from 80%. */
export const monthOf = (
  id: string,
  spent: number,
  {
    limit = 100,
    stopped = false,
  }: { readonly limit?: number; readonly stopped?: boolean } = {},
): AgentBudgetLimitResponse =>
  ({
    agent_id: id,
    limit: { cost_usd: limit },
    revision: "1",
    usage: {
      time_zone: "UTC",
      agent_stop_percent: 80,
      estimated_call_count: 0,
      period_start: new Date(Date.now() - 10 * 86_400_000)
        .toISOString()
        .slice(0, 10),
      cost_usd: {
        spent,
        billed: spent,
        converted: 0,
        converted_in_workspace: false,
        reserved: 0,
        agent_stopped: stopped || spent >= limit * 0.8,
        stopped,
      },
      tokens: { spent: 0, reserved: 0 },
    },
    unpriced_model: null,
  }) as AgentBudgetLimitResponse;

/** The list a workspace owner reads every agent's month from. */
export const budgetList =
  (
    ...rows: readonly (readonly [
      name: string,
      month: AgentBudgetLimitResponse,
    ])[]
  ) =>
  () =>
    json(200, {
      items: rows.map(([name, month]) => ({
        ...month,
        name,
        team: null,
        days: [],
      })),
      next_cursor: null,
    } as unknown as ListAgentBudgetsResponse);

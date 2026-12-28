import {
  type AgentListItem,
  agentListItemSchema,
  type SessionDetail,
  type SessionSummary,
  sessionDetailSchema,
  sessionSummarySchema,
} from "@werft-ai/contracts";
import { json, USER_ID, WORKSPACE_ID } from "./fake-api.ts";

const AT = "2026-12-18T01:00:00.000Z";

/** An agent of the list, as GET /v1/agents?include=summary gives it. */
export function workAgent(
  name: string,
  {
    waiting = 0,
    running = 0,
    stopped = false,
    activation = "active",
    audienceLimited,
    summary = {},
  }: {
    readonly waiting?: number;
    readonly running?: number;
    readonly stopped?: boolean;
    readonly activation?: AgentListItem["activation"];
    readonly audienceLimited?: boolean;
    /** Fields of the card's summary beyond the counts, as the roster reads them. */
    readonly summary?: Record<string, unknown>;
  } = {},
): AgentListItem {
  const live = activation === "active" || stopped;
  return agentListItemSchema.parse({
    id: crypto.randomUUID(),
    workspace_id: WORKSPACE_ID,
    slug: `agent-${crypto.randomUUID().slice(0, 8)}`,
    name,
    description: null,
    managing_team_id: crypto.randomUUID(),
    managing_team_name: "플랫폼팀",
    ...(audienceLimited === undefined
      ? {}
      : { audience_limited: audienceLimited }),
    status: stopped || activation === "inactive" ? "paused" : "active",
    emergency_stop: stopped
      ? { stopped_at: AT, stopped_by: null, reason: "점검" }
      : null,
    active_settings_id: live ? crypto.randomUUID() : null,
    activation_revision: 1,
    auto_model_migration: false,
    packages_enabled: false,
    security_level: "standard",
    docker_policy: "repository",
    dm_enabled: true,
    model_migration_failure: null,
    without_manager: false,
    without_manager_since: null,
    created_by: USER_ID,
    created_at: AT,
    updated_at: AT,
    activation: stopped ? "inactive" : activation,
    summary: {
      version: {
        version_no: 1,
        role: null,
        instructions: null,
        mcp_servers: [],
      },
      connection_id: null,
      settings_label: null,
      settings_model: null,
      managers: ["Owner"],
      needs_input_count: waiting,
      running_count: running,
      slack_action: null,
      pending_channel_count: 0,
      parked_wait_count: 0,
      engine: null,
      channels: [],
      ...summary,
    },
  });
}

/** A session for the agent named, by default one the signed-in person started. */
export function workSession(
  title: string,
  status: SessionSummary["status"],
  agent = "결제 담당",
  startedBy: string = USER_ID,
): SessionSummary {
  return sessionSummarySchema.parse({
    id: crypto.randomUUID(),
    title,
    agent: { id: crypto.randomUUID(), name: agent, settings_version_no: 1 },
    created_by: { user_id: startedBy, display_name: "Owner" },
    revision: 1,
    admission_state: "active",
    status,
    runtime: {
      kind: "claude_agent_sdk",
      version: "1.0.0",
      connection_id: "default",
      model: "model-default",
      permission_mode: "default",
    },
    repository_id: "demo",
    current_turn_id: "1",
    queued_turn_count: 0,
    model: "model-default",
    last_event_at: AT,
    created_at: AT,
    updated_at: AT,
  });
}

/** GET /v1/sessions/{id} for a summary, as its screen reads it. */
export function workSessionDetail(summary: SessionSummary): SessionDetail {
  return sessionDetailSchema.parse({
    ...summary,
    execution: null,
    checkpoint_revision: null,
    pending_request_count: 0,
    attention: null,
    durability: {
      last_transcript_persisted_at: null,
      checkpoint_committed_at: null,
      checkpoint_revision: null,
      last_completed_turn_id: null,
      last_checkpointed_turn_id: null,
      checkpoint_pending_reason: null,
      checkpoint_fallback_revision: null,
      context_reset_turn_id: null,
    },
  });
}

/**
 * The reads behind the work side's lists. `sessions` are newest first; a
 * read by status keeps that status, and `limit` cuts as the server does.
 */
export function workRoutes({
  agents = [],
  sessions = [],
  total = sessions.length,
}: {
  readonly agents?: readonly AgentListItem[];
  readonly sessions?: readonly SessionSummary[];
  readonly total?: number;
}) {
  return {
    "GET /v1/agents": () => json(200, { items: agents, next_cursor: null }),
    "GET /v1/sessions": (request: Request) => {
      const query = new URL(request.url).searchParams;
      const status = query.get("status");
      const items = sessions
        .filter((session) => status === null || session.status === status)
        .slice(0, Number(query.get("limit") ?? 50));
      return json(200, { items, next_cursor: null });
    },
    // None of them has ended: a count of the ended ones is of nothing.
    "GET /v1/sessions/counts": (request: Request) => {
      const states = new URL(request.url).searchParams.get("admission_state");
      const counted = states?.split(",").includes("closed") ? 0 : total;
      return json(200, {
        counts: {
          queued: 0,
          running: 0,
          needs_input: 0,
          idle: counted,
          failed: 0,
          stopped: 0,
          cut_off: 0,
        },
        total: counted,
      });
    },
  };
}

import { expect, test } from "bun:test";
import { scopesForRole, type WorkspaceRole } from "@werft-ai/contracts";
import {
  callerFor,
  createAuthorizationPolicy,
  workspaceWideSessions,
} from "../access-control/policy.ts";
import { testCatalog, testSpecSource } from "../testing/catalog-fakes.ts";
import type { SessionDetailRecord } from "./ports/session-unit-of-work.ts";
import { createSessionService } from "./session-service.ts";

// Who stopped a session's agent and why are the agent's to show: GET
// /v1/agents/{id} decides it (agent.settings_read). A reader of the session
// alone learns when.
const WORKSPACE = "019a0000-0000-7000-8000-0000000000d1";
const AGENT = "019a0000-0000-7000-8000-00000000d0a1";
const SESSION = "019a0000-0000-7000-8000-00000000e0d1";
const KEY = "019a0000-0000-7000-8000-00000000f0d1";
const PEOPLE = {
  admin: ["admin", "019a0000-0000-7000-8000-0000000000e1"],
  team: ["member", "019a0000-0000-7000-8000-0000000000e2"],
  shared: ["member", "019a0000-0000-7000-8000-0000000000e3"],
} as const satisfies Record<string, readonly [WorkspaceRole, string]>;

const STOP = {
  stopped_at: "2026-12-22T01:00:00.000Z",
  stopped_by: { user_id: PEOPLE.admin[1], name: "the admin" },
  reason: "a leak",
};

function service() {
  const authorization = createAuthorizationPolicy({
    identity: {
      // The key is the admin's own: even so, no key reads an agent.
      reread: async (subject) => ({
        status: "ok",
        principal: subject.principal,
        ...(subject.principal.kind === "api_key"
          ? { keyCreator: { userId: PEOPLE.admin[1], role: PEOPLE.admin[0] } }
          : {}),
      }),
    },
    agents: {
      agentOf: async (_workspace, resource) =>
        (resource.kind === "agent" && resource.id === AGENT) ||
        (resource.kind === "session" && resource.id === SESSION)
          ? AGENT
          : null,
      isAdmin: async () => false,
      // Only the managing team's member is inside the agent.
      isInside: async (_workspace, _agent, userId) => userId === PEOPLE.team[1],
    },
    // Every one of them reads the session: the shared member by a share.
    sessions: workspaceWideSessions,
  });
  const unreachable = new Proxy(
    {},
    {
      get: () => () => {
        throw new Error("unexpected store call");
      },
    },
  ) as never;
  const record: SessionDetailRecord = {
    id: SESSION,
    title: "Stopped",
    title_deleted_at: null,
    agent: {
      id: AGENT,
      name: "Deployer",
      settings_version_no: 1,
      settings_label: null,
      settings_is_active: true,
      settings_unapplied_reason: null,
      archived: false,
    },
    preview: false,
    agent_hidden: false,
    created_by: null,
    channel: null,
    slack_permalink: null,
    slack_channel: null,
    revision: 3,
    admission_state: "paused",
    pause_reason: "emergency_stopped",
    status: "idle",
    repository_id: "app",
    repository: { id: "app", full_name: "app", branch: "main" },
    current_turn_id: null,
    queued_turn_count: 0,
    turn_time_ms: 0,
    last_turn_cut_off: false,
    last_event_at: null,
    created_at: "2026-12-22T00:00:00.000Z",
    updated_at: "2026-12-22T01:00:00.000Z",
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
    model: "claude-sonnet-5",
    spec: testSpecSource(),
    spent_usd: 0,
    provider_tokens: 0,
    repo_url: "https://example.invalid/app.git",
    branch: "main",
    repository_mode: "repository",
    github_policy_source: "release",
    holds_execution: false,
    budget_account_refused: null,
    session_limit_refused: null,
    agent_emergency_stop: STOP,
  };
  return createSessionService({
    place: { observe: async () => {} },
    authorization,
    inputs: unreachable,
    controls: unreachable,
    catalog: testCatalog(),
    limits: {
      storageLimitBytes: 1e15,
      sessionCostLimitUsd: 1_000,
      sessionTokenLimit: null,
    },
    reader: {
      getSession: async () => record,
    } as never,
  });
}

const person = (who: keyof typeof PEOPLE) =>
  callerFor(
    {
      kind: "user",
      id: PEOPLE[who][1],
      workspace_id: WORKSPACE,
      role: PEOPLE[who][0],
      scopes: [...scopesForRole(PEOPLE[who][0])],
    },
    { kind: "web" },
    "r",
  );
const key = callerFor(
  {
    kind: "api_key",
    id: KEY,
    owner_id: WORKSPACE,
    workspace_id: WORKSPACE,
    scopes: [...scopesForRole("admin")],
  },
  { kind: "api" },
  "r",
  { creatorId: PEOPLE.admin[1], kind: "personal" },
);

test.each([
  ["a workspace admin", person("admin"), STOP],
  ["a member of the agent's managing team", person("team"), STOP],
  [
    "a member who reads the session by a share but not its agent",
    person("shared"),
    { stopped_at: STOP.stopped_at, stopped_by: null, reason: null },
  ],
  [
    "an API key, whoever made it",
    key,
    { stopped_at: STOP.stopped_at, stopped_by: null, reason: null },
  ],
])(
  "the agent stop that paused a session, read by %s",
  async (_name, caller, expected) => {
    const detail = await service().getSession(caller, SESSION);
    expect(detail.agent_emergency_stop).toEqual(expected);
  },
);

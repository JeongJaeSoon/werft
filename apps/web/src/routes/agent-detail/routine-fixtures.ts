import type { components } from "@werft-ai/client";
import type { MemberView } from "@werft-ai/contracts";
import { AGENT_ID } from "../../test-support/fake-agents.ts";
import {
  apiError,
  json,
  me,
  memberPage,
  USER_ID,
  WORKSPACE_ID,
} from "../../test-support/fake-api.ts";

export type Routine =
  components["schemas"]["ListRoutinesResponse"]["items"][number];
export type Run = components["schemas"]["RoutineDetail"]["runs"][number];
type Binding =
  components["schemas"]["ListSlackBindingsResponse"]["items"][number];

export const TAB = `/agents/${AGENT_ID}?tab=routines`;
export const LIST = `/v1/agents/${AGENT_ID}/routines`;
export const PREVIEW = `${LIST}/preview`;
export const routinePath = (id: string) => `/v1/routines/${id}`;
export const detailAt = (id: string) => `/agents/${AGENT_ID}/routines/${id}`;
export const OTHER_ID = crypto.randomUUID();
export const BINDING_ID = "6f1d3b5a-8c2e-4a7f-9b0d-1e3c5a7b9d20";
const NEXT = "2026-12-18T00:00:00.000Z";

const owner: MemberView = {
  user_id: USER_ID,
  email: "owner@example.com",
  display_name: "Owner",
  role: "admin",
  disabled_at: null,
  created_at: "2026-10-01T00:00:00.000Z",
};
const kim: MemberView = {
  ...owner,
  user_id: OTHER_ID,
  email: "kim@example.com",
  display_name: "Kim",
  role: "member",
};

export const EVERYTHING = {
  pause: true,
  resume: true,
  delete: true,
  edit: true,
};
export const NOTHING = {
  pause: false,
  resume: false,
  delete: false,
  edit: false,
};

export function routine(over: Partial<Routine> = {}): Routine {
  return {
    id: crypto.randomUUID(),
    agent_id: AGENT_ID,
    name: "어제 실패한 배포",
    instructions: "어제 실패한 배포와 맡은 사람을 정리해 줘.",
    schedule: { kind: "weekdays", time: "09:00" },
    time_zone: "Asia/Seoul",
    channel_id: "C0DEPLOY",
    thread_ts: null,
    run_token_max: null,
    kind: "task",
    sources: null,
    state: "on",
    paused_reason: null,
    next_run_at: NEXT,
    consecutive_misses: 0,
    created_by_user_id: OTHER_ID,
    created_at: "2026-12-16T00:00:00.000Z",
    revision: 3,
    allowed: EVERYTHING,
    ...over,
  };
}

export function run(over: Partial<Run> = {}): Run {
  return {
    id: crypto.randomUUID(),
    scheduled_at: "2026-12-17T00:00:00.000Z",
    state: "ended",
    reason: null,
    missed_count: 0,
    session_id: crypto.randomUUID(),
    tokens_used: 48210,
    cost_usd: "0.42",
    ended_at: "2026-12-17T00:03:00.000Z",
    github_write_blocked_at: null,
    ...over,
  };
}

export const BINDING: Binding = {
  id: BINDING_ID,
  workspace_id: WORKSPACE_ID,
  owner_id: WORKSPACE_ID,
  surface: "slack",
  installation_id: crypto.randomUUID(),
  external_surface_id: "C0DEPLOY",
  surface_kind: "public_channel",
  agent_id: AGENT_ID,
  mode: "on",
  listen: "free",
  m1_judgments_per_hour: 12,
  report_mode: null,
  ceiling: { actions: ["session.read"], disclosure: "summary" },
  home: true,
  memory_write_policy: "deny",
  status: "ready",
  muted: false,
  revision: 0,
  created_at: "2026-12-01T00:00:00.000Z",
  revoked_at: null,
};
export const DM: Binding = {
  ...BINDING,
  id: crypto.randomUUID(),
  external_surface_id: null,
  surface_kind: "dm",
  home: false,
};

export const listed = (
  items: Routine[],
  on = items.length,
  runs = items.length,
) => json(200, { on_count: on, runs_within_day: runs, items });

export const detailOf = (line: Routine, runs: Run[] = []) =>
  json(200, { routine: line, runs, next_cursor: null });

export const managerRoutes = {
  "GET /v1/auth/me": () => json(200, me()),
  "GET /v1/members": () =>
    json(200, memberPage({ items: [owner, kim], next_cursor: null })),
  [`GET /v1/agents/${AGENT_ID}/slack-channels`]: () =>
    json(200, { items: [{ id: "C0DEPLOY", name: "deploys", state: "known" }] }),
  [`GET /v1/agents/${AGENT_ID}/slack-bindings`]: () =>
    json(200, { items: [BINDING, DM] }),
};

export const memberRoutes = {
  "GET /v1/auth/me": () => json(200, me(undefined, "member")),
  "GET /v1/my-teams": () => json(200, { items: [], next_cursor: null }),
  "GET /v1/members": () => apiError(403, "FORBIDDEN", "forbidden"),
};

/** The state as a dot and its word, and the dot's colour name. */
export const stateOf = (row: HTMLElement) => ({
  text: row.querySelector("[data-slot=status-text]")?.textContent,
  dot: row.querySelector("[data-slot=status-dot]")?.getAttribute("data-status"),
});

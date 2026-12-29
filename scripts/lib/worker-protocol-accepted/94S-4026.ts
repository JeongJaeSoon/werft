import type { Accepted } from "../worker-protocol-accepted.ts";

export default [
  {
    problem: 'error $.error.code: the receiver refuses "LAST_TEAM_MANAGER"',
    why: "Only the console's team member routes (/v1/teams/{id}/members, a person's session) answer it; no worker protocol route changes a team, so a worker never reads it.",
    proof: "packages/platform/src/access-control/team-service.test.ts",
  },
  {
    problem: 'error $.error.code: the receiver refuses "LAST_OWNER"',
    why: "Only the console's member routes (/v1/members/{user_id}, a person's session) answer it; no worker protocol route changes a member, so a worker never reads it.",
    proof: "packages/platform/src/access-control/member-service.test.ts",
  },
  ...[
    "LAST_AGENT_MANAGER",
    "MANAGER_SUBJECT_INACTIVE",
    "AGENT_HAS_MANAGER",
  ].map((code) => ({
    problem: `error $.error.code: the receiver refuses "${code}"`,
    why: "Only the console's agent manager routes (/v1/agents/{id}/managers, /additional-teams and /v1/agents-without-manager, a person's session) answer it; no worker protocol route changes who manages an agent, so a worker never reads it.",
    proof: "packages/platform/src/access-control/agent-admin-service.test.ts",
  })),
] satisfies Accepted[];

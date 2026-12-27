/**
 * Differences from the worker protocol baseline that do not break a worker of
 * that release, each with the test that shows why. `problem` is the
 * contract test's line, word for word; `proof` is a repository path.
 *
 * Example: a field a control-host adds to a strict response object only for
 * workers that announce a capability the baseline worker cannot send, proved
 * by the gateway test that leaves it out without that capability.
 *
 * Refreshing the baseline turns entries stale; the contract test then fails
 * until they are removed.
 */
const TURN = "conversation-runtime/next-turn response $.turn<0>";
const TURNS = "packages/platform/src/conversations/conversation-turns.test.ts";
const DECIDED = "conversation-runtime/decision-tool response $<1>";
const DECISIONS =
  "packages/platform/src/conversations/conversation-read-tools.test.ts";
const WAITING = "conversation-runtime/wait-tool response $<0>";
const WAITS = "packages/platform/src/waits/conversation-wait-tool.test.ts";
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";

export const ACCEPTED: readonly {
  problem: string;
  why: string;
  proof: string;
}[] = [
  {
    problem: `${TURN}: ${NO_BRANCH}`,
    why: "the lines under it",
    proof: TURNS,
  },
  ...["handoff_tools", "scheduled_work_tools", "tasks_read_files"].map(
    (field) => ({
      problem: `  ${TURN}.${field}: the receiver refuses this key (additionalProperties: false)`,
      why: "handed only to a runtime that names it in takes",
      proof: TURNS,
    }),
  ),
  {
    problem: `${DECIDED}: ${NO_BRANCH}`,
    why: "the two lines under it",
    proof: DECISIONS,
  },
  ...["results_in_thread", "results_in_channel"].map((reason) => ({
    problem: `  ${DECIDED}.reason: the receiver refuses "${reason}"`,
    why: "answered only to a propose_routine that says results_in, which that worker never sends",
    proof: DECISIONS,
  })),
  {
    problem: `${WAITING}: ${NO_BRANCH}`,
    why: "the line under it",
    proof: WAITS,
  },
  {
    problem: `  ${WAITING}.until_local: the receiver refuses this key (additionalProperties: false)`,
    why: "answered only to a runtime that says it takes it (`local_until`)",
    proof: WAITS,
  },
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
];

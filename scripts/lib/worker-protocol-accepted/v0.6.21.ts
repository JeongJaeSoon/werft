import type { Accepted } from "../worker-protocol-accepted.ts";

const TURN = "conversation-runtime/next-turn response $.turn<0>";
const TURNS = "packages/platform/src/conversations/conversation-turns.test.ts";
const DECIDED = "conversation-runtime/decision-tool response $<1>";
const DECISIONS =
  "packages/platform/src/conversations/conversation-read-tools.test.ts";
const WAITING = "conversation-runtime/wait-tool response $<0>";
const WAITS = "packages/platform/src/waits/conversation-wait-tool.test.ts";
const NO_BRANCH =
  "no branch of the receiver's union accepts the sender; the closest one refuses:";

export default [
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
] satisfies Accepted[];

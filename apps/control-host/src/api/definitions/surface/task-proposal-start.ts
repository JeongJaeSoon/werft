import {
  startTaskProposalResponseSchema,
  taskProposalParamsSchema,
} from "@werft-ai/contracts";
import {
  listTaskProposalsQuerySchema,
  listTaskProposalsResponseSchema,
  skipTaskProposalParamsSchema,
} from "@werft-ai/contracts/task-proposals-api";
import { defineApi } from "../define.ts";

export const taskProposalStartApi = defineApi({
  listTaskProposals: {
    method: "get",
    path: "/v1/task-proposals",
    parameters: {
      agent_id:
        "Lists only this agent's open proposals; one the caller is not inside lists nothing.",
      routine_id:
        "Only the proposals this look-around routine's runs made. A routine of an agent the caller is not inside, or none, lists nothing.",
      unposted:
        "`true` lists the look-around proposals that never went up in Slack in place of the open ones.",
    },
    tag: "Agents",
    summary: "Open task proposals of the agents the caller is inside",
    description:
      "The tasks agents proposed on their own, in their Slack threads or on a look-around routine's run, that are still open and not past `expires_at`, oldest `opened_at` first (ties by `id`), `limit` per page (default 50, at most 100). Pass `next_cursor` back as `cursor`; it is null on the last page, and a cursor that does not decode answers 400. `agent_id` lists that agent's proposals alone; an agent the caller is not inside, or none, lists nothing. Only the agents the caller is inside are listed: the workspace's owners, the agent's managers and the active people in its managing team and additional teams; anyone else gets no line and no count, and another workspace's proposals are never listed. A started, expired or withdrawn proposal is not listed, nor one the caller skipped (POST /v1/task-proposals/{proposal_id}/skip); others still see that one. A look-around run's proposal is listed once its card is in Slack; `routine` is the routine it came from, with that run as `run_id` (GET /v1/routines/{id} lists it), null for a thread's proposal, a deleted routine, or a caller who may not read the routine, and `routine_id` keeps one routine's proposals alone. A proposal is listed only when the caller may view its conversation (a DM is its person's alone; a private channel's is its members' now), with what it says: `title` (the first line of `goal`), `goal`, `done_when`, `words` (the proposing turn's answer), `reason` (its one-line reason), `repository_reads` (places it read, never what, as GET /v1/agents/{id}/conversation-turns/{turn_id} gives them) and `slack_thread`; a look-around run's has no `words` or `reason`, and `looked_at` holds the Slack channels that run read, named only when the list is read with `routine_id`. What a run that watched any channel but its routine's own proposed is listed to no guest. `unposted=true` lists in their place the look-around proposals that never went up in Slack, each with why as `unposted_reason`, until `expires_at` or until the same is proposed again; none of them can be started. `withheld` is always false. No count for a badge is given. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    query: listTaskProposalsQuerySchema,
    success: {
      status: 200,
      schema: listTaskProposalsResponseSchema,
      description: "A page of the open proposals the caller may see.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-0000000000d1",
            agent_id: "019a0000-0000-7000-8000-0000000000b1",
            agent_name: "Release helper",
            routine: null,
            opened_at: "2026-11-24T00:00:09.000Z",
            expires_at: "2026-11-25T00:00:09.000Z",
            title: "Bump the lodash advisory fix",
            goal: "Bump the lodash advisory fix",
            done_when: "A pull request with the bump is open",
            words: "Shall I open a pull request that bumps lodash?",
            reason: "A security advisory names the version in use",
            repository_reads: [],
            slack_thread: {
              team_id: "T0123456",
              channel_id: "C0123456",
              thread_ts: "1763942400.000100",
              url: "https://slack.com/archives/C0123456/p1763942400000100",
            },
            withheld: false,
          },
        ],
        next_cursor: null,
      },
    },
    errors: [400, 401, 403, 503],
  },
  skipTaskProposal: {
    method: "post",
    path: "/v1/task-proposals/{proposal_id}/skip",
    params: skipTaskProposalParamsSchema,
    tag: "Agents",
    summary: "Take an open task proposal off the caller's own list",
    description:
      "GET /v1/task-proposals no longer lists the proposal to the caller. Nothing else changes: the proposal stays open, its Slack card keeps its [Start], it stays on everyone else's list, and the caller may still start it. Only a proposal that list gives the caller can be skipped: open, not past `expires_at`, of an agent the caller is inside. Anything else, another workspace's proposal or none answers 404. Skipping it again answers the same and keeps the first time. Signed in; API keys are refused. Writes no receipt.",
    auth: "session",
    success: { status: 204, description: "The proposal is off the list." },
    errors: [401, 403, 404, 503],
    errorNotes: {
      FORBIDDEN: "The caller is not a cookie session (an API key).",
      NOT_FOUND:
        "No open proposal of an agent the caller is inside has this id.",
    },
    idempotent: false,
  },
  startTaskProposal: {
    method: "post",
    path: "/v1/agents/{id}/task-proposals/{proposal_id}/start",
    params: taskProposalParamsSchema,
    tag: "Agents",
    summary: "Start a task the agent proposed, as its requester",
    description:
      "Presses the proposal's [Start] as the caller's own Slack account linked in the proposal's Slack team, as if they had pressed it in its thread: the same judgment makes the caller the task's requester (their linked account, `task.spawn`, a private channel's membership), the proposal starts once whoever presses it in Slack or here, and one past its time does not start. `result` is `started`, `already_started` (someone started it first; nothing opens), `expired`, `refused` (the caller may not ask for a task there) or `unavailable` (it cannot start now). A refusal or a task that did not open is also told to the caller in Slack, as a press there is; a line that cannot be sent changes no result. With no active Slack account of the caller's linked in that team nothing is pressed: `result` is `refused` and `reason` `unlinked`; `reason` is null otherwise. `session_id` names the session the proposal opened, on `started` and `already_started` alike, when the caller may read it; it is left out when they may not and when no session is open yet. The proposal's id is the `id` of GET /v1/task-proposals or the `proposal.id` of GET /v1/agents/{id}/conversation-turns/{turn_id}. Those inside the agent may press it: the workspace's owners, the agent's managers and the live members of its managing team and additional teams; anyone else, a proposal of another agent's, or none, answers 404. A task started from a thread carries that thread on, so one who may not view the proposal's conversation (the proposal is `withheld` to them) is refused with 403 FORBIDDEN and `details.reason_code` `conversation_withheld`, and nothing is pressed; that decision is recorded. The console says so in its own words (ko: \"이 대화를 볼 수 있는 사람만 시작할 수 있습니다.\"). Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: startTaskProposalResponseSchema,
      description: "What the press came to.",
      example: {
        result: "started",
        reason: null,
        session_id: "019a0000-0000-7000-8000-0000000000e1",
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});

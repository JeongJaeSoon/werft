import {
  agentIdParamsSchema,
  createRoutineRequestSchema,
  deleteRoutineResponseSchema,
  editRoutineRequestSchema,
  getRoutineQuerySchema,
  listRoutinesResponseSchema,
  pauseRoutineResponseSchema,
  previewRoutineRequestSchema,
  resumeRoutineRequestSchema,
  resumeRoutineResponseSchema,
  routineCountsSchema,
  routineDetailSchema,
  routineIdParamsSchema,
  routineReceiptResponseSchema,
  runRoutineResponseSchema,
  saveRoutineInstructionsRequestSchema,
  setRoutineChannelsRequestSchema,
  setRoutineChannelsResponseSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  CONFLICTS,
  EXAMPLE_RECEIPT_ID,
  EXAMPLE_ROUTINE,
  EXAMPLE_SESSION_ID,
} from "../shared.ts";

const ROUTINE_WHO_SEES =
  "Whoever may read the agent sees its routines, instructions and watched places included; a Slack guest's `sources` leave out the channels. Someone who made the routine but may not read the agent gets `instructions` and `sources` null in the answer to stopping or making one.";

export const routinesApi = defineApi({
  listAgentRoutines: {
    method: "get",
    path: "/v1/agents/{id}/routines",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The agent's routines",
    description: `The agent's routines that are on or paused, newest first, with \`on_count\`, how many are on, and \`runs_within_day\`, how many runs those have in the next 24 hours, a \`look_around\` routine counted as a \`task\` one is. The counts are only shown: no number of routines or runs is refused. ${ROUTINE_WHO_SEES} Signed in; API keys are refused. It changes nothing.`,
    auth: "session",
    success: {
      status: 200,
      schema: listRoutinesResponseSchema,
      description: "The routines and the counts.",
      example: { on_count: 1, runs_within_day: 1, items: [EXAMPLE_ROUTINE] },
    },
    errors: [401, 403, 404, 503],
  },
  previewAgentRoutine: {
    method: "post",
    path: "/v1/agents/{id}/routines/preview",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "The counts the agent would show with one more routine",
    description:
      "`on_count` and `runs_within_day` as the agent's routine list would show them with this routine on, counted in, whatever its `kind`. Nothing is saved and nothing is refused for its count. Judged as making it: the workspace's owners, the agent's managers and the people in its managing team and additional teams who may start work through the binding (`session.submit` on it). The binding must be the agent's and live, in a Slack channel; a DM binding is 400 `binding_not_channel`. With `talk_team_id` in its place, as making one in that talk. A time zone not known here, a date not on the calendar, or a schedule that can never run is 400 with `details.reason_code`. Signed in; API keys are refused.",
    auth: "session",
    body: previewRoutineRequestSchema,
    requestExample: {
      schedule: { kind: "weekdays", time: "09:00" },
      time_zone: "Asia/Seoul",
      binding_id: "6f1d3b5a-8c2e-4a7f-9b0d-1e3c5a7b9d20",
    },
    success: {
      status: 200,
      schema: routineCountsSchema,
      description: "The counts with this routine in.",
      example: { on_count: 2, runs_within_day: 2 },
    },
    errors: [400, 401, 403, 404, 413, 503],
    idempotent: false,
  },
  createAgentRoutine: {
    method: "post",
    path: "/v1/agents/{id}/routines",
    params: agentIdParamsSchema,
    tag: "Agents",
    summary: "Make a routine: the agent's task on a schedule",
    description:
      "Turns a routine on: at each scheduled time the agent is asked `instructions` in the binding's Slack channel, in a new thread under a notice each run, or in `thread_ts` when given. A `thread_ts` is asked of Slack with the agent's app: one that is not a message of the channel is 400 `thread_not_found`, and 503 when Slack could not be asked. `run_token_max` (default null: none) is the tokens one run may use before its session pauses; it must be a whole number above zero. For the workspace's owners, the agent's managers and the people in its managing team and additional teams, judged as a start through the binding (`session.submit` on it); anyone else who may use the agent is 403 `role`. The binding must be the agent's and live, in a Slack channel (a DM binding is 400 `binding_not_channel`). In a private channel only a person in it makes one: anyone else is 403 `not_channel_member`, and 503 when Slack could not say. With `talk_team_id` in place of `binding_id`, the results go to that team's talk with the agent, each run as a new thread there, whether or not the workspace uses Slack. Exactly one of the two is given. The person must be in that talk now and able to start work with the agent: a team that does not manage the agent, or a talk they are not in, is 404. Only a `task` is made there (400 `look_around_in_talk`), and no `thread_ts` goes with it. However many routines the agent has, making one is not refused. A one-time routine whose time is past is 400 `no_run_left`; a time zone, date or schedule that cannot run is 400 with `details.reason_code`. `updates_repository_id` makes a `task` one that keeps that repository's packages updated, for the workspace's owners alone: each run is told which packages to update and opens one pull request, no session it works in has a tool that merges, and a time with nothing to update or with an update under way is skipped as `unchanged`, where the run's `update_under_way` tells the two apart. It takes the place of the workspace's present one for the repository, which is deleted. It is made in a channel, not a thread, and is no look-around (400 `updates_not_task`), for a repository the agent's GitHub settings turn on (400 `repository_not_on`), and in a channel only the workspace's own people are in (400 `channel_guests`, also when Slack could not say so): while a guest or someone of another organization is in it later, its runs are skipped as `channel_guests`, which does not count toward the skips in a row that pause a routine. A run is told the most serious packages first, as many as one message holds, and how many more there are. With `includes_dependabot_alerts` true, runs also update what the repository's Dependabot alerts name, so everyone in the channel sees those alerts; without it they are left out. Either way a package that Dependabot has a pull request open for is skipped. `kind` `look_around` (default `task`) makes one whose runs only read the places in `sources`, each given an `id`. Its run posts no notice and opens its session on its own at every scheduled time; a time with a place the agent may no longer read is skipped as `source_unreadable`, and a run whose session waits for a person fails as `awaited_input`. Only whoever may also read the agent makes one; anyone else is 404 before its places are looked at. It is made in a channel, not a thread (400 `look_around_in_thread`), never one another organization shares (400 `look_around_shared_channel`; 503 `sharing_unconfirmed` when Slack could not say), with one place or more (400 `no_sources`), none named twice (400 `source_repeated`), and each one the agent may read now: a repository its GitHub settings turn on while GitHub is on, or a workspace MCP server it has on (400 `source_unreadable`). A `task` routine takes no `sources` (400 `sources_not_look_around`). When the agent's managing team changes while it is being made, nothing is made: 409 `REVISION_CONFLICT`, ask again. Writes a `create_routine` receipt. A replayed Idempotency-Key answers the routine it made with 200. Signed in; API keys are refused.",
    auth: "session",
    body: createRoutineRequestSchema,
    requestExample: {
      name: "Yesterday's failed deploys",
      instructions:
        "Sum up yesterday's failed deploys and who is looking at each.",
      schedule: { kind: "weekdays", time: "09:00" },
      time_zone: "Asia/Seoul",
      binding_id: "6f1d3b5a-8c2e-4a7f-9b0d-1e3c5a7b9d20",
      run_token_max: 200000,
    },
    success: {
      status: 201,
      schema: routineReceiptResponseSchema,
      description: "Made and on; the receipt that records it.",
      example: { routine: EXAMPLE_ROUTINE, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [...CONFLICTS, 403, 413, 503],
    errorCodes: { 409: ["IDEMPOTENCY_CONFLICT", "REVISION_CONFLICT"] },
  },
  getRoutine: {
    method: "get",
    path: "/v1/routines/{id}",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "A routine and its runs",
    description: `The routine and its runs, newest scheduled time first, \`limit\` per page; pass \`next_cursor\` back as \`cursor\` for the next page. Each run's \`tokens_used\` is what its session used from the run's start: to now while it is \`open\`, to its end once ended; null for a skipped run, one with no session, and one that ended before this was kept. Its \`cost_usd\` is what its session cost, null when other work shares the session and for a caller who may not see the session or is not told its cost. A \`skipped\` run with \`reason\` \`server_down\` stands for \`missed_count\` scheduled times the server was down for. One with \`reason\` \`budget_zero\` came while the agent's monthly budget was 0: it does not count toward the skips in a row that pause a routine. Nor does a \`look_around\` routine's run skipped as \`sharing_unconfirmed\` when Slack could not say whether another organization shares the channel: its next time asks again. A \`failed\` run says why in \`reason\` too: \`budget_refused\` when a budget refused its model call, what was in the way when that stopped it, else \`failed\`; null only on one that failed before reasons were kept. A run whose work stops because a message it rests on was deleted is closed as \`failed\` with \`reason\` \`source_deleted\`: it does not count toward the skips in a row that pause a routine, and the next time opens as usual. A \`look_around\` routine's runs count their \`proposals\` by how each stands, and \`this_month\` sums its calendar month so far in its own time zone, in a month the agent's managing team changed in only since the change (\`team_since\`); its \`cost_usd\` is null for a caller who may not read the agent's usage. Both are null for a \`task\` routine. A run's \`channels\` are the Slack channels it watched: how many posts of the day before it each read, or in \`reason\` why it was skipped, and never what a post said; a guest is not given them. A paused routine's \`next_run_at\` is null: it does not run until it is on again. ${ROUTINE_WHO_SEES} \`people\` names who made the routine, for a caller who may read the agent and is no guest. A deleted routine, or one of another workspace, is 404. Signed in; API keys are refused. It changes nothing.`,
    auth: "session",
    query: getRoutineQuerySchema,
    success: {
      status: 200,
      schema: routineDetailSchema,
      description: "The routine and one page of its runs.",
      example: {
        routine: EXAMPLE_ROUTINE,
        runs: [
          {
            id: "9a3e5c7b-1d2f-4e6a-8b0c-3d5f7a9c1e42",
            scheduled_at: "2026-12-14T00:00:00.000Z",
            state: "ended",
            reason: null,
            missed_count: 0,
            session_id: EXAMPLE_SESSION_ID,
            tokens_used: 48210,
            cost_usd: "0.17",
            ended_at: "2026-12-14T00:03:12.000Z",
            proposals: null,
            github_write_blocked_at: null,
          },
        ],
        next_cursor: null,
        this_month: null,
      },
    },
    errors: [400, 401, 403, 404, 503],
  },
  pauseRoutine: {
    method: "post",
    path: "/v1/routines/{id}/pause",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Stop a routine",
    description:
      "Pauses the routine: no run is opened until it is turned on again; a run already open goes on. Whoever may make one in its channel (the workspace's owners, the agent's managers and the people in its managing team and additional teams, by `session.submit` on the agent's live binding there) may stop it, as may those with `routine.pause` on the agent and the person who made the routine, who needs no channel. Writes a `pause_routine` receipt; a routine already paused or ended writes none and `receipt_id` is null. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: pauseRoutineResponseSchema,
      description:
        "Paused; the receipt, or null when it already was. `agent_id` is null to a maker who is no longer told of the agent.",
      example: {
        routine: {
          ...EXAMPLE_ROUTINE,
          state: "paused",
          paused_reason: "person",
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
  resumeRoutine: {
    method: "post",
    path: "/v1/routines/{id}/resume",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Turn a routine on again",
    description:
      "Turns the routine on from its next scheduled time after now, its misses in a row cleared; times that passed while it was paused are not run. Those with `routine.manage` on the agent may, and so may its maker while they may still make one in its channel (`session.submit` on the agent's live binding there, inside the agent), but not one they made before the agent's managing team last changed. In a private channel, connected to the agent still or not, only a person in it now does: anyone else is 403 `not_channel_member`, and 503 when Slack could not say. A one-time routine whose time is past is 400 `no_run_left`. Deleting an agent ends its routines for good: whoever holds `routine.resume` is 403 `agent_deleted`, anyone else 404. When the managing team changes meanwhile it stays off: 409 `REVISION_CONFLICT`, ask again. `binding_id` or `talk_team_id` moves its results there as it is turned on, judged as making one there; with neither, or no body, they go where they went. A routine of a team's talk is turned on by who is in the agent's talk now, and one whose team manages the agent no more is 409 `REVISION_CONFLICT` with `routine_place_needed` until a place is named. A `look_around` routine is not moved (400 `look_around_stays`). Writes a `resume_routine` receipt; a routine already on writes none and `receipt_id` is null. `unposted` is true for a routine proposed from what a package update's session said, when a guest or someone of another organization is in its channel or that could not be told: its runs post nothing there. Signed in; API keys are refused.",
    auth: "session",
    body: resumeRoutineRequestSchema,
    requestExample: { talk_team_id: "2c7e9a14-5b3d-4f68-8a1e-9d0c6b4f7e25" },
    success: {
      status: 200,
      schema: resumeRoutineResponseSchema,
      description: "On; the receipt, or null when it already was.",
      example: { routine: EXAMPLE_ROUTINE, receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  setRoutineChannels: {
    method: "put",
    path: "/v1/routines/{id}/channels",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Set the public channels a look-around routine reads",
    description:
      "Adds `add_channel_ids` to the channels each run of a `look_around` routine reads beside its other places, and takes `remove_channel_ids` out. Both apply to the list as it is when saved, so what someone else saved meanwhile stays. `channel_ids`, the whole list, is still taken and answers 409 REVISION_CONFLICT with `details.reason_code` `list_changed` when it is not the saved list. For those with `routine.manage` on the agent, and for its maker while they have `routine.pause` on it and may read the agent; for a routine in a private channel, only one in it now, as `resume` judges it, its 403 `not_channel_member` and `agent_deleted` and its 503 included. Each new channel is judged as Slack has it now: a private one, one another organization shares, or one the agent is turned off in is not taken. The agent joins a new one it is not in, and answers there only when mentioned until the channel is set otherwise; where it could not join, the channel is not taken and no setting for it is left. `refused` names each channel not taken with its `reason` (`private_channel`, `external_shared`, `sharing_unconfirmed`, `channel_off` or `not_in_channel`); the others are saved. A channel the routine reads already is not judged again: a run skips it, and says why, when it may no longer be read. A channel you are not told of is answered of the same whether the routine reads it or not: added, it is judged as a new one; removed, nothing changes; in `channel_ids`, it is `list_changed`. A `task` routine is 400 `sources_not_look_around`. Writes a `set_routine_channels` receipt with the channel ids before and after, and a `set_surface_binding` receipt for each channel joined; the same channels again write none and `receipt_id` is null. Signed in; API keys are refused.",
    auth: "session",
    body: setRoutineChannelsRequestSchema,
    requestExample: { add_channel_ids: ["C0123456789", "C0987654321"] },
    success: {
      status: 200,
      schema: setRoutineChannelsResponseSchema,
      description: "The routine as it is now, and what was not taken.",
      example: {
        routine: {
          ...EXAMPLE_ROUTINE,
          kind: "look_around",
          sources: [
            {
              id: "4d0b9a57-6c1e-4f38-9a2d-7e5c3b1f8d60",
              kind: "channel",
              channel_id: "C0123456789",
            },
          ],
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
        refused: [{ channel_id: "C0987654321", reason: "external_shared" }],
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  saveRoutineInstructions: {
    method: "put",
    path: "/v1/routines/{id}/instructions",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Save a routine's instructions",
    description:
      "Keeps `instructions`, changed or not, as the word of whoever saves them; runs from then on are asked them. A routine with a `held_reason` opens runs again once a member of the workspace saves it. For those who read the agent and may turn the routine on again, judged as `resume` is, its 403 `not_channel_member` and `agent_deleted` and its 503 included. With `revision`, the save is refused as 409 `routine_changed` when another was made since the caller read the routine. When the managing team changes meanwhile nothing is saved: 409 `REVISION_CONFLICT` with no reason, ask again. A paused routine stays paused; one that ended is 400 `no_run_left`. Writes a `save_routine_instructions` receipt. Signed in; API keys are refused.",
    auth: "session",
    body: saveRoutineInstructionsRequestSchema,
    requestExample: {
      instructions:
        "Sum up yesterday's failed deploys and who is looking at each.",
    },
    success: {
      status: 200,
      schema: routineReceiptResponseSchema,
      description: "Saved; the receipt that records it.",
      example: {
        routine: { ...EXAMPLE_ROUTINE, held_reason: null },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  editRoutine: {
    method: "put",
    path: "/v1/routines/{id}",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Edit a routine",
    description:
      "Saves the routine's `name`, `instructions`, `schedule` and `time_zone`, all four whether changed or not. `binding_id` or `talk_team_id` moves its results to that channel or that team's talk, judged as making one there, and a thread it was made in is left; with neither they go where they went, and a `look_around` routine is not moved (400 `look_around_stays`). Its kind, watched places and `run_token_max` stay as they are. `includes_dependabot_alerts` changes whether a routine that updates a repository's packages also updates what its Dependabot alerts name. Only the workspace's owners may send it (403 `role`), and only for such a routine (400 `updates_not_task`); left out, it stays as it is. For those who read the agent and may turn the routine on again, judged as `resume` is, its 403 `not_channel_member` and `agent_deleted` and its 503 included. `revision` is the one the caller read: when another save was made since, nothing is saved and the answer is 409 `routine_changed`. The instructions count as the word of whoever saves them, as with `PUT /v1/routines/{id}/instructions`. A run already open goes on with the instructions it was asked; the next one is asked the new ones. A schedule that changed moves the next run time, and one that cannot run is refused as when a routine is made. When the managing team changes meanwhile nothing is saved: 409 `REVISION_CONFLICT` with no reason, ask again. A paused routine stays paused; one that ended is 400 `no_run_left`. Writes an `edit_routine` receipt naming what changed, without its text. Signed in; API keys are refused.",
    auth: "session",
    body: editRoutineRequestSchema,
    requestExample: {
      name: "Yesterday's failed deploys",
      instructions:
        "Sum up yesterday's failed deploys and who is looking at each.",
      schedule: { kind: "weekdays", time: "10:00" },
      time_zone: "Asia/Seoul",
      revision: 0,
    },
    success: {
      status: 200,
      schema: routineReceiptResponseSchema,
      description: "Saved; the receipt that records it.",
      example: {
        routine: {
          ...EXAMPLE_ROUTINE,
          schedule: { kind: "weekdays", time: "10:00" },
          next_run_at: "2026-12-15T01:00:00.000Z",
          revision: 1,
          held_reason: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  runRoutine: {
    method: "post",
    path: "/v1/routines/{id}/run",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Run a routine now",
    description:
      "Opens one run of the routine now, listed among its runs with `manual` true. Its next scheduled time stays as it is, and a paused routine stays paused. For whoever may edit the routine (`PUT /v1/routines/{id}`), its 403s and 503 included. What would stop a scheduled run stops this one too: the answer is 409 `AGENT_NOT_RUNNABLE` with the reason in `details.reason_code`, as a skipped run gives it, and no run is recorded. A run still open is `previous_run_open`, so two calls at once open one run. Only `unchanged` does not apply: a `look_around` routine looks again though nothing it watches changed. How the run ends does not count toward the runs in a row that pause a routine. A one-time routine that ended is 400 `no_run_left`; one still to come keeps its time, and a time that comes while this run is open waits for it to end. When the managing team changes meanwhile no run opens: 409 `REVISION_CONFLICT`, ask again. Writes a `run_routine` receipt, a failed one when no run opened. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 201,
      schema: runRoutineResponseSchema,
      description: "The run opened; the receipt that records it.",
      example: {
        run_id: "7b2e4c90-1d5f-4a83-b6c7-0e9a3f8d2b14",
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["AGENT_NOT_RUNNABLE", "REVISION_CONFLICT"] },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "Here `details.reason_code` is why no run opened, in the words of a skipped run's `reason`: `previous_run_open`, `budget_zero`, `agent_stopped` and the others. For a routine that updates packages, `unchanged` comes with `details.update_under_way`, `pull_request` or `session`, when an update is open already. No run is recorded.",
    },
    idempotent: false,
  },
  deleteRoutine: {
    method: "delete",
    path: "/v1/routines/{id}",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Delete a routine",
    description:
      "The routine opens no more runs and is no longer listed; its runs are kept as a record, and a run already open goes on. Its maker and those with `routine.manage` on the agent. Writes a `delete_routine` receipt; a routine already deleted is 404. Signed in; API keys are refused.",
    auth: "session",
    success: {
      status: 200,
      schema: deleteRoutineResponseSchema,
      description: "Deleted; the receipt that records it.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});

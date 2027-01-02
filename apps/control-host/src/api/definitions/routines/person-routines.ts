import {
  createPersonRoutineRequestSchema,
  deletePersonRoutineResponseSchema,
  editPersonRoutineRequestSchema,
  listPersonRoutinesResponseSchema,
  personRoutineResponseSchema,
  routineIdParamsSchema,
  startPersonRoutineRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_RECEIPT_ID } from "../shared.ts";

const EXAMPLE_PERSON_ROUTINE = {
  id: "2f6c8e1a-4b7d-4c9e-a1f3-6d8b0c2e4a58",
  name: "Today's list",
  instructions: "Gather what is due today from my calendar and tracker.",
  schedule: { kind: "weekdays", time: "09:00" },
  time_zone: "Asia/Seoul",
  state: "on",
  paused_reason: null,
  next_run_at: "2026-12-15T00:00:00.000Z",
  replaces_id: null,
  revision: 0,
  created_at: "2026-12-14T02:10:00.000Z",
  last_run: null,
};

export const personRoutinesApi = defineApi({
  listMyRoutines: {
    method: "get",
    path: "/v1/assistant/routines",
    tag: "Agents",
    summary: "Your routines with the assistant",
    description:
      "The caller's own routines with the assistant, newest first, each with its latest run. Each run opens a new thread in the caller's conversation with the assistant and works there. Nobody else reads or changes them, workspace owners included: another person's id is 404. Signed in; API keys are refused. 404 while the workspace has no assistant.",
    auth: "session",
    success: {
      status: 200,
      schema: listPersonRoutinesResponseSchema,
      description: "The caller's routines.",
      example: { routines: [EXAMPLE_PERSON_ROUTINE] },
    },
    errors: [401, 403, 404, 503],
  },
  createMyRoutine: {
    method: "post",
    path: "/v1/assistant/routines",
    tag: "Agents",
    summary: "Make a routine with the assistant",
    description:
      "Turned on at once. Sent again with the same `Idempotency-Key` and body, it makes nothing and answers the routine as it is now, with the receipt of the first request. `id` is the caller's own choice: the same `id` under another key makes nothing either and answers `receipt_id: null`. A run asks nobody to allow anything: what would need an allow is not sent, and the result says so. A schedule with no run left is 400 `no_run_left`. Whoever may not use the assistant is 403, and so is a Slack guest. Signed in; API keys are refused. Writes a `create_routine` receipt that holds none of its words.",
    auth: "session",
    body: createPersonRoutineRequestSchema,
    requestExample: {
      id: EXAMPLE_PERSON_ROUTINE.id,
      name: EXAMPLE_PERSON_ROUTINE.name,
      instructions: EXAMPLE_PERSON_ROUTINE.instructions,
      schedule: EXAMPLE_PERSON_ROUTINE.schedule,
      time_zone: EXAMPLE_PERSON_ROUTINE.time_zone,
    },
    success: {
      status: 200,
      schema: personRoutineResponseSchema,
      description:
        "The routine; the receipt that records it, or null when the `id` had been sent under another key.",
      example: {
        routine: EXAMPLE_PERSON_ROUTINE,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["IDEMPOTENCY_CONFLICT"] },
  },
  editMyRoutine: {
    method: "put",
    path: "/v1/assistant/routines/{id}",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Edit your routine with the assistant",
    description:
      "Saves `name`, `instructions`, `schedule` and `time_zone`, all four whether changed or not. `revision` is the one the caller read: when it was saved since, nothing is saved and the answer is 409. A draft stays a draft until it is started. A run already open goes on with what it was asked. Whoever may not use the assistant is 403, and so is a Slack guest. Signed in; API keys are refused. Writes an `edit_routine` receipt that holds none of its words.",
    auth: "session",
    body: editPersonRoutineRequestSchema,
    requestExample: {
      name: EXAMPLE_PERSON_ROUTINE.name,
      instructions: EXAMPLE_PERSON_ROUTINE.instructions,
      schedule: { kind: "weekdays", time: "10:00" },
      time_zone: EXAMPLE_PERSON_ROUTINE.time_zone,
      revision: 0,
    },
    success: {
      status: 200,
      schema: personRoutineResponseSchema,
      description: "Saved; the receipt, or null for a draft.",
      example: {
        routine: {
          ...EXAMPLE_PERSON_ROUTINE,
          schedule: { kind: "weekdays", time: "10:00" },
          next_run_at: "2026-12-15T01:00:00.000Z",
          revision: 1,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  startMyRoutine: {
    method: "post",
    path: "/v1/assistant/routines/{id}/start",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Start a routine the assistant wrote, or one that stopped",
    description:
      "Turns a draft or a paused routine on, as the caller read it at `revision`: when it changed since, nothing starts and the answer is 409, so nobody starts words they were not shown. A draft that takes the place of a routine (`replaces_id`) gives that routine its words, and the answer is that routine. Whoever may not use the assistant is 403, and so is a Slack guest. Signed in; API keys are refused. Writes a `create_routine`, `edit_routine` or `resume_routine` receipt; one already on writes none.",
    auth: "session",
    body: startPersonRoutineRequestSchema,
    requestExample: { revision: 0 },
    success: {
      status: 200,
      schema: personRoutineResponseSchema,
      description: "On; the receipt, or null when it already was.",
      example: {
        routine: EXAMPLE_PERSON_ROUTINE,
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 409, 413, 503],
    errorCodes: { 409: ["REVISION_CONFLICT"] },
    idempotent: false,
  },
  pauseMyRoutine: {
    method: "post",
    path: "/v1/assistant/routines/{id}/pause",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Stop your routine with the assistant",
    description:
      "No run opens until the caller starts it again; a run already open goes on. A draft or an ended routine is 400. Signed in; API keys are refused. Writes a `pause_routine` receipt; one already paused writes none.",
    auth: "session",
    success: {
      status: 200,
      schema: personRoutineResponseSchema,
      description: "Paused; the receipt, or null when it already was.",
      example: {
        routine: {
          ...EXAMPLE_PERSON_ROUTINE,
          state: "paused",
          paused_reason: "person",
          next_run_at: null,
        },
        receipt_id: EXAMPLE_RECEIPT_ID,
      },
    },
    errors: [400, 401, 403, 404, 503],
    idempotent: false,
  },
  deleteMyRoutine: {
    method: "delete",
    path: "/v1/assistant/routines/{id}",
    params: routineIdParamsSchema,
    tag: "Agents",
    summary: "Delete your routine with the assistant",
    description:
      "It opens no more runs, and its name and instructions are gone. The threads its runs opened stay, and a run already open goes on. Signed in; API keys are refused. Writes a `delete_routine` receipt; one already deleted is 404.",
    auth: "session",
    success: {
      status: 200,
      schema: deletePersonRoutineResponseSchema,
      description: "Deleted; the receipt, or null for a draft.",
      example: { receipt_id: EXAMPLE_RECEIPT_ID },
    },
    errors: [401, 403, 404, 503],
    idempotent: false,
  },
});

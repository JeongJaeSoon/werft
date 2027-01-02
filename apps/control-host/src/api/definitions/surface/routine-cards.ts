import {
  listRoutineCardsQuerySchema,
  listRoutineCardsResponseSchema,
  pressRoutineCardRequestSchema,
  pressRoutineCardResponseSchema,
  routineCardIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import {
  EXAMPLE_AGENT_ID,
  EXAMPLE_ROUTINE,
  EXAMPLE_USER_ID,
} from "../shared.ts";

const EXAMPLE_ROUTINE_CARD = {
  id: "4d9b1f3e-6a2c-4e8b-9d57-1c0f8a6b3e25",
  agent_id: EXAMPLE_AGENT_ID,
  act: "change",
  routine_id: EXAMPLE_ROUTINE.id,
  version: 1,
  state: "open",
  before: {
    name: EXAMPLE_ROUTINE.name,
    instructions: EXAMPLE_ROUTINE.instructions,
    schedule: EXAMPLE_ROUTINE.schedule,
    time_zone: EXAMPLE_ROUTINE.time_zone,
  },
  after: {
    name: EXAMPLE_ROUTINE.name,
    instructions: EXAMPLE_ROUTINE.instructions,
    schedule: { kind: "weekdays", time: "10:00" },
    time_zone: EXAMPLE_ROUTINE.time_zone,
  },
  channel_id: EXAMPLE_ROUTINE.channel_id,
  channel_name: "deploys",
  in_thread: false,
  turn_id: "42",
  decided_by_user_id: null,
  decided_at: null,
};

export const routineCardsApi = defineApi({
  listRoutineCards: {
    method: "get",
    path: "/v1/routine-cards",
    tag: "Agents",
    summary: "The routine cards of a session or a conversation",
    description:
      "The cards the agent put up when it was asked in words to make, change, stop, run or turn on a routine: the latest 200, oldest first. Give `session_id`, or `topic_id` for a one-to-one conversation of the caller's own. Nothing on a card is done until a person presses it (`POST /v1/routine-cards/{id}/press`). For whoever reads the session or the conversation: a session they may not read is 404, and a conversation that is not theirs has no cards. `channel_id` and `channel_name` are null when the caller is not told the channel. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    query: listRoutineCardsQuerySchema,
    success: {
      status: 200,
      schema: listRoutineCardsResponseSchema,
      description: "The cards.",
      example: { items: [EXAMPLE_ROUTINE_CARD] },
    },
    errors: [400, 401, 403, 404, 503],
  },
  pressRoutineCard: {
    method: "post",
    path: "/v1/routine-cards/{id}/press",
    params: routineCardIdParamsSchema,
    tag: "Agents",
    summary: "Do what a routine card says",
    description:
      "Makes, changes, stops, runs or turns on the routine as the card says, as the caller: judged now, as the same act on the routine's own page is, its refusals included, and a refused card stays open. `version` is the one the caller was shown. `outcome` is `done` when it was carried out. It is `changed` when the card or the routine was changed since: nothing was done, and `card` is how it stands now, to be pressed anew. It is `over` when the card was already used, so a card is carried out once however many press it. A card in a session or conversation the caller may not read is 404. Writes the receipt of the act, which also names the agent and that a card was pressed. Signed in; API keys are refused.",
    auth: "session",
    body: pressRoutineCardRequestSchema,
    requestExample: { version: 1 },
    success: {
      status: 200,
      schema: pressRoutineCardResponseSchema,
      description: "What came of the press, and the card after it.",
      example: {
        outcome: "done",
        card: {
          ...EXAMPLE_ROUTINE_CARD,
          state: "done",
          decided_by_user_id: EXAMPLE_USER_ID,
          decided_at: "2026-12-14T02:10:00.000Z",
        },
      },
    },
    errors: [400, 401, 403, 404, 409, 503],
    errorCodes: { 409: ["AGENT_NOT_RUNNABLE", "REVISION_CONFLICT"] },
    errorNotes: {
      AGENT_NOT_RUNNABLE:
        "For a card that runs the routine: `details.reason_code` is why no run opened, as with `POST /v1/routines/{id}/run`.",
    },
    idempotent: false,
  },
});

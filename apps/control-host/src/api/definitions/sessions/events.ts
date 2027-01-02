import { sessionIdParamsSchema, sseEventSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SESSION_ID } from "../shared.ts";

export const eventsApi = defineApi({
  streamSessionEvents: {
    method: "get",
    path: "/v1/sessions/{id}/events",
    params: sessionIdParamsSchema,
    tag: "Events",
    summary: "Durable event replay and live stream (SSE)",
    description:
      "Streams the session's events as Server-Sent Events: first the stored events after `Last-Event-ID` (all of them without it), then new ones as they are written. Each frame's `id` is its cursor, `event` its kind (`system`, `assistant`, `tool_use`, `tool_result`, `question`, `result`, `status`, `error`), and `data` a versioned envelope naming the session, turn and attempt. Frames arrive in `id` order, the order to rely on; a new event's `occurred_at` is no earlier than the one before it. An event an attempt publishes while it has no turn open is put on the turn that attempt ended last, with `after_turn: true` in its data; when that attempt has ended no turn, it belongs to no turn (`turn_id` null). `question` events announce pending requests; `status` events report the session's status and, after a pause, resume, terminate or recovery decision, its `admission_state`. An event of work that could not start names the kind of failure only (`code` or `resume_failed.code` on a `status` event, `reason` on `startup_failed` and `checkpoint_restore_failed`, where `worker_failed` is any end the worker put in its own words); the details are in the server log. `system` events with a platform `subtype` are the control plane's own: `session_closed` when a close commits, and `input_wait` with `stage` (`parked` when a turn parks on its unanswered requests, `expired` when a parked turn's requests expire and count as declined, `held` when they expire while the session stays paused on them, still taking an answer, `ended` when they expire on a turn that had no checkpoint to park on and the turn ends there, `lost` when the worker holding them went away unanswered, `unused` when the turn that went on with what a person allowed ended without running it) and the `request_ids` it covers, and `approval_checkpoint_failed` once for a pending request registered without the checkpoint the worker tried to take for it, with its `request_id` and `reason` (`capture_failed`, `capture_timed_out`, or `verification_failed` when the control plane could not verify the one taken): unless a later approval-wait checkpoint of the turn covers the request, a crash before it is answered leaves the turn `outcome_unknown`. The event records the registration and stays after later checkpoints clear `durability.checkpoint_pending_reason`. `archived_events_lost` stands in the place of `event_count` old events whose file the installation's file storage lost, and `turn_ids` names the turns they may have been of; the events around it are as they were. The stream does not end with a turn or the session: it stays open until the client disconnects, the credential is revoked, the session's share stops covering the caller (the reconnect then answers 404), the stream is put to rest, or the server starts shutting down. Reading changes nothing.\n\nReconnect after backoff with the last complete event id in `Last-Event-ID`; replay resumes strictly after that event. The stream sends a comment keepalive every 15 seconds, and a `: connected` comment as soon as it opens with nothing to replay.\n\nNo stream is refused for how many are open. A person keeps eight streams awake, whether through the console or through keys they made (an agent's key counts on its own): opening a ninth puts to rest the one that sent its last event longest ago, which gets a `: rested` comment and ends. Reconnect a rested stream with `Last-Event-ID` when it is wanted again (the console does so when its tab is seen again), not at once: that would put another of the same person's streams to rest. `410 CURSOR_EXPIRED` means the cursor fell outside retained history and the client must resynchronize from resource state; alpha does not trim events, so this response is reserved. A `result` event is engine output, not durable completion: confirm the turn with `GET /v1/sessions/{id}/turns/{turn_id}` and treat only `completed`, `failed`, `interrupted`, `cancelled`, or `outcome_unknown` as terminal.",
    scope: "read",
    lastEventId: true,
    success: {
      status: 200,
      schema: sseEventSchema,
      sse: true,
      description:
        "`text/event-stream`: one frame per event, each an `id:`, an `event:` and a `data:` line, with the envelope as JSON on the `data:` line.",
      example: {
        id: "ev_2s",
        event: "status",
        data: {
          schema_version: 1,
          session_id: EXAMPLE_SESSION_ID,
          turn_id: "2",
          attempt_id: "att_01",
          occurred_at: "2026-10-11T08:14:02Z",
          data: { phase: "running" },
        },
      },
    },
    // 410 CURSOR_EXPIRED is declared for clients but never produced in alpha:
    // events are not trimmed.
    errors: [400, 401, 404, 410, 503],
  },
});

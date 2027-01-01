import { consoleEventSchema } from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SESSION_ID } from "../shared.ts";

export const consoleStreamApi = defineApi({
  streamConsoleEvents: {
    method: "get",
    path: "/v1/console/stream",
    tag: "Events",
    summary: "What changed in the sessions you see (SSE)",
    description:
      "Streams, as Server-Sent Events, how the sessions of your workspace that you see stand right after they change, so a screen can show it before its next read. A `sessions` frame lists each changed session with its status and the ids of the requests a person can still answer in it; a session you do not see (as GET /v1/sessions decides it at that moment) is never in it. The first change after a quiet spell is sent at once; the changes that follow within the next second are sent together when it ends. A `talk` frame means that your own DM with the agent of `agent_id` changed: read GET /v1/agents/{id}/dm/talk again; no one else's DM is told of. A `resync` frame means some changes may have gone untold: read what the screen shows again. Frames can be lost, so they only hurry a screen along: keep reading on a clock of your own. The stream sends a `: connected` comment as soon as it opens and a comment keepalive every 15 seconds, and stays open until the client disconnects, the credential is revoked, or the server starts shutting down; then reconnect after backoff. No stream is refused for how many are open, and these streams are counted apart from the session event streams. Reading changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: consoleEventSchema,
      sse: true,
      description:
        "`text/event-stream`: one frame per change, an `event:` and a `data:` line, with the frame's `data` as JSON.",
      example: {
        event: "sessions",
        data: {
          items: [
            {
              session_id: EXAMPLE_SESSION_ID,
              status: "needs_input",
              open_request_ids: ["req_7f3a"],
            },
          ],
        },
      },
    },
    errors: [401],
  },
});

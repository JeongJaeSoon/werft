import {
  listTurnToolCallsResponseSchema,
  turnIdParamsSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_SESSION_ID } from "../shared.ts";

export const turnToolCallsApi = defineApi({
  listSessionTurnToolCalls: {
    method: "get",
    path: "/v1/sessions/{id}/turns/{turn_id}/tool-calls",
    params: turnIdParamsSchema,
    tag: "Messages & turns",
    summary: "The tool calls of one turn, one line each",
    description:
      "Lists the tool calls the turn's events record, oldest first, subagents' calls included, each once. Read from the events whenever asked; nothing is stored for it. `kind` is what the call did (`read`, `edit`, `run`, `search`, `web`), as the codec of the session's runtime tells it from the tool's name and input; a tool it does not know, an input it cannot read, or a session whose runtime no installed codec reads is `other` with a null `target`. `name` is the engine's own tool name. `target` is the one thing the call is about, cut at 200 characters: a file path, a search pattern or query, a URL without its login, query or fragment (also when it has no scheme), and for `run` only the command's name (its first word that is not a `NAME=value` setting; null when that word still holds an `=`), never the rest of the command line, which may carry a key. A turn whose Slack message was deleted keeps `kind` and `name` with a null `target`. `is_error` and `duration_ms` are null until the call's result arrives, and `is_error` stays null when the engine said neither; `duration_ms` runs from `started_at`, when the call was published, to its result. Whoever may read the turn (`GET /v1/sessions/{id}/turns/{turn_id}`) may read them and is refused alike. It changes nothing.",
    scope: "read",
    auth: "session",
    success: {
      status: 200,
      schema: listTurnToolCallsResponseSchema,
      description: "The turn's tool calls as its events stand now.",
      example: {
        session_id: EXAMPLE_SESSION_ID,
        turn_id: "1",
        items: [
          {
            kind: "read",
            name: "Read",
            target: "src/server.ts",
            is_error: false,
            started_at: "2026-10-11T08:00:07Z",
            duration_ms: 42,
          },
          {
            kind: "run",
            name: "Bash",
            target: "bun",
            is_error: true,
            started_at: "2026-10-11T08:00:09Z",
            duration_ms: 5310,
          },
          {
            kind: "other",
            name: "TodoWrite",
            target: null,
            is_error: null,
            started_at: "2026-10-11T08:00:15Z",
            duration_ms: null,
          },
        ],
      },
    },
    errors: [401, 404, 503],
    errorNotes: {
      NOT_FOUND: "Also when `turn_id` names no turn of the session.",
    },
  },
});

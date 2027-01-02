import {
  sessionIdParamsSchema,
  sessionOwnAccountWorkSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";
import { EXAMPLE_USER_ID } from "../shared.ts";

export const ownAccountWorkApi = defineApi({
  listSessionOwnAccountWork: {
    method: "get",
    path: "/v1/sessions/{id}/own-account-work",
    params: sessionIdParamsSchema,
    tag: "Sessions",
    summary: "Work in the session that waits on a person's own account",
    description:
      "In a session others read too, work that needs its requester's own account of an MCP server is done in a private session of theirs, once they agree, and what they choose to post of it is read here. `items` is one per turn that came to need it: `status` is `waiting` while it waits for that person, `posted` once they posted an answer, and `stopped` when nothing more comes of it. `yours` is what the caller, as that person, is told besides, and null for everyone else: `step` is `ask` (answer `ask_id` with POST /v1/account-asks/{id}/answer), `connect` (connect an account of `server_name`; they are asked once it is), `working`, `review` (the answer waits as a pending request of `session_id`, to post or not), `posted`, `declined`, `unposted` (that session ended with nothing posted) or `stopped`; take any other as `working`. `posts` is what was posted, oldest first, with whose account of which servers it was made. Whoever may read the session may read this. Signed in; API keys are refused. It changes nothing.",
    auth: "session",
    success: {
      status: 200,
      schema: sessionOwnAccountWorkSchema,
      description: "The work and the posts; both empty when there was none.",
      example: {
        items: [
          {
            turn_id: "3",
            status: "posted",
            requester: { user_id: EXAMPLE_USER_ID, name: "Ada" },
            yours: null,
          },
        ],
        posts: [
          {
            id: "019a0000-0000-7000-8000-0000000000e4",
            turn_id: "3",
            requester: { user_id: EXAMPLE_USER_ID, name: "Ada" },
            text: "The launch notes list two open items.",
            server_names: ["notion"],
            posted_at: "2027-01-02T06:00:00.000Z",
          },
        ],
      },
    },
    errors: [401, 403, 404, 503],
  },
});

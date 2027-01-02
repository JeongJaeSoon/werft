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
      "In a session others read too, work that needs its requester's own account of an MCP server is done in a private session of theirs, once they agree, and what they choose to post of it is read here. `items` has one for everyone else per turn that came to need it, and for that person one per account it asked about. `status` is what everybody is told: `asked` while it waits for that person, `working`, `posted` once they posted an answer, `kept_private` when they chose not to, `post_failed` or `unposted` when it could not go up, `no_reply` when it ended with nothing to post, `not_started`, `failed` or `stopped`. `rest` says whether the turn's own answer already told part of the work, so that `status` is of what was left. `yours` is what the caller, as that person, is told besides, and null for everyone else: `step` is `ask` (answer `ask_id` with POST /v1/account-asks/{id}/answer), `connect` (connect an account of `server_name`; they are asked once it is), `review` (the answer waits as a pending request of `session_id`, to post or not), or how it goes on or came out, with the cause `status` leaves out; take one you do not know as what `status` says. `answer` is the text that was not posted, and `work_turn_id` the turn of `session_id` the work ended in. `posts` is what was posted, oldest first, with whose account of which servers it was made. Whoever may read the session may read this. Signed in; API keys are refused. It changes nothing.",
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
            rest: false,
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

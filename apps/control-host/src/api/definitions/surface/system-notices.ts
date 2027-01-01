import {
  listSystemNoticesQuerySchema,
  listSystemNoticesResponseSchema,
  markSystemNoticesReadRequestSchema,
} from "@werft-ai/contracts";
import { defineApi } from "../define.ts";

export const systemNoticesApi = defineApi({
  listSystemNotices: {
    method: "get",
    path: "/v1/notices",
    tag: "Notices",
    summary: "What Werft told you",
    description:
      "Lists the notices Werft sent you, newest first, whether or not Slack told you of them too, written in `locale`. One stays for 90 days, and one with something left to do (`todo` is not null) until that is done by you or by anyone else. `band` is not null for one the console also tells above its screens: `first` is about your own account and comes before the `rest`. `title`, `who`, `fact` and the `value` of a line are pieces to put one after another: a text, a person (`user` is null for one known by name alone, `off` is true for one who can no longer sign in), a time (`day`: show the date alone) or a Slack channel. People and agents are called what they are called now, and an agent or a session you may not see is not named. `open` is where the console shows more, as a path of it, and `ref` the start of the id of the conversation a notice is about. One meant for an owner or for a manager of an agent is listed only while you still are one. Signed in; API keys are refused. The call changes nothing.",
    auth: "session",
    query: listSystemNoticesQuerySchema,
    success: {
      status: 200,
      schema: listSystemNoticesResponseSchema,
      description: "Your notices; empty when there are none.",
      example: {
        items: [
          {
            id: "019a0000-0000-7000-8000-00000000f0a1",
            kind: "api_key_revoked",
            created_at: "2026-12-30T08:14:30.000Z",
            read: false,
            band: "first",
            icon: "key-round",
            short: "API key revoked",
            who: [{ text: "Owner" }],
            fact: [{ text: "deploy script" }],
            todo: null,
            title: [{ text: "An owner revoked your API key “deploy script”" }],
            lines: [],
            note: "Nothing can connect with this key anymore.",
            more: [],
            links: [],
            open: { label: "See the reason", path: "/account#api-keys" },
            ref: null,
          },
        ],
      },
    },
    errors: [400, 401, 403, 503],
  },
  markSystemNoticesRead: {
    method: "post",
    path: "/v1/notices/read",
    tag: "Notices",
    summary: "Mark notices as read",
    description:
      "Marks those of `ids` that are yours as read; any other id is passed over. It changes nothing else: what a notice asks for stays asked until it is done. Signed in; API keys are refused.",
    auth: "session",
    body: markSystemNoticesReadRequestSchema,
    requestExample: { ids: ["019a0000-0000-7000-8000-00000000f0a1"] },
    success: { status: 204, description: "Marked as read." },
    errors: [400, 401, 403, 413, 503],
    idempotent: false,
  },
});

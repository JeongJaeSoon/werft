import type {
  AuthMeResponse,
  HiddenConversationView,
  ListHiddenConversationsResponse,
} from "@werft-ai/contracts";
import { DEMO_FIXTURES } from "./harness.ts";

/** An owner's hidden conversations, one to open in each state. */

const LIST = "/v1/workspace/hidden-conversations";
const at = (days: number) =>
  new Date(
    Date.parse(DEMO_FIXTURES.recorded_at) + days * 86_400_000,
  ).toISOString();
const recorded = <T>(path: string) =>
  (DEMO_FIXTURES.responses[path] as { json: T }).json;

const [seen, unseen] = recorded<ListHiddenConversationsResponse>(
  `${LIST}?limit=100`,
).items as [HiddenConversationView, HiddenConversationView];
const me = recorded<AuthMeResponse>("/v1/auth/me");

export const HIDDEN = seen.id;
export const UNSEEN = unseen.id;
export const BOOKED = "00000000-0000-4000-8000-00c000000001";

const booked: HiddenConversationView = {
  ...seen,
  id: BOOKED,
  state: "delete_scheduled",
  delete_reason: "requested",
  delete_after: at(6),
  delete_by_user_id: me.user?.id as HiddenConversationView["delete_by_user_id"],
  deletion_cancellable: true,
  restorable: false,
};

/** What an owner who proves it is them by a password reads. */
export const hiddenConversations = (): Record<string, unknown> => ({
  "/v1/auth/me": {
    ...me,
    permissions: [...me.permissions, "conversation.delete"],
  },
  "/v1/auth/me/login-methods": {
    methods: [
      {
        id: "00000000-0000-4000-8000-00c000000002",
        kind: "password",
        provider: null,
        issuer: null,
        email_at_link: null,
        created_at: at(-90),
        last_login_at: null,
        usable: true,
      },
    ],
    linkable: [],
    can_change: true,
  },
  [`${LIST}?limit=100`]: { items: [seen, unseen, booked], next_cursor: null },
  ...Object.fromEntries(
    [seen, unseen, booked].map((row) => [`${LIST}/${row.id}`, row]),
  ),
});

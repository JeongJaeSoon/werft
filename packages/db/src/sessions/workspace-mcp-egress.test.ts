import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { requesterSlackKindOf } from "./workspace-mcp-egress.ts";

const slackLink = {
  method: "slack_link",
  installation_id: randomUUID(),
  linked_account_id: randomUUID(),
  linked_account_revision: 1,
};
const push = {
  method: "push_decision",
  push_request_id: randomUUID(),
  decision: "approve",
};
const root = (requesterAuth: unknown) => ({
  requester_kind: "user",
  requester_id: randomUUID(),
  requester_auth: requesterAuth,
  via: [],
});

describe("who a turn's Slack requester is, for the workspace MCP egress", () => {
  test("a push decision follows the requester of the turn it follows", () => {
    expect(
      requesterSlackKindOf({
        ...push,
        root: root({ ...slackLink, slack_user_kind: "guest" }),
      }),
    ).toBe("guest");
    expect(
      requesterSlackKindOf({
        ...push,
        root: root({ method: "web_session", web_session_id: randomUUID() }),
      }),
    ).toBeNull();
  });

  test("a push decision with no turn to follow, or one that kept no requester, is unknown", () => {
    expect(requesterSlackKindOf(push)).toBe("unknown");
    expect(requesterSlackKindOf({ ...push, root: root(null) })).toBe("unknown");
  });
});

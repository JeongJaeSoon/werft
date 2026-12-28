import { describe, expect, test } from "bun:test";
import {
  slackChannelSharesOf,
  slackChannelSharingOf,
  slackUnheardReasonOf,
} from "./slack-audience.ts";

describe("slackChannelSharingOf", () => {
  test.each([
    [{ is_ext_shared: true, is_pending_ext_shared: false }, "external"],
    // An invitation is out and not yet accepted.
    [{ is_ext_shared: false, is_pending_ext_shared: true }, "external"],
    // Shared among one Enterprise's workspaces: Slack sets is_org_shared only.
    [{ is_ext_shared: false, is_pending_ext_shared: false }, "internal"],
    [{ is_ext_shared: false }, "external"],
    [{ is_pending_ext_shared: false }, "external"],
    [{}, "external"],
  ] as const)("%o is %s", (channel, sharing) => {
    expect(slackChannelSharingOf(channel)).toBe(sharing);
  });
});

test("an organization invited is another than the same one once it has joined", () => {
  const shared = { is_ext_shared: true, is_pending_ext_shared: false };
  const invited = { is_ext_shared: false, is_pending_ext_shared: true };
  for (const [channel, organizations] of [
    [{ ...invited, pending_connected_team_ids: ["T2"] }, ["pending:T2"]],
    [invited, ["pending"]],
    [{ ...shared, connected_team_ids: ["T3", "T2", "T3"] }, ["T2", "T3"]],
    [{ is_ext_shared: false, is_pending_ext_shared: false }, []],
  ] as const) {
    expect(slackChannelSharesOf(channel).organizations).toEqual([
      ...organizations,
    ]);
  }
});

describe("slackUnheardReasonOf", () => {
  test.each([
    ["internal", "member", null],
    ["external", "member", "external_shared_channel"],
    ["external", null, "external_shared_channel"],
    ["internal", "guest", "guest_author"],
    ["internal", "external", "external_author"],
    [null, "member", "audience_unconfirmed"],
    ["internal", null, "audience_unconfirmed"],
  ] as const)("channel %s, author %s: %s", (sharing, author, reason) => {
    expect(slackUnheardReasonOf({ sharing, author })).toBe(reason);
  });
});

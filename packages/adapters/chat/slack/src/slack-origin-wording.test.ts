import { expect, test } from "bun:test";
import { slackOriginWording } from "./slack-origin-wording.ts";

// The API's words before they moved out of the session service (94S-2631).
test("Slack's words for a refusal are the API's before they moved here", () => {
  expect(slackOriginWording("source_deleted")).toBe(
    "This session holds a deleted Slack message",
  );
  expect(slackOriginWording("session_source_deleted")).toBe(
    "A Slack message this session drew on was deleted; it takes no messages and cannot be resumed, only closed",
  );
  expect(slackOriginWording("emergency_stopped")).toBe(
    "An admin emergency-stopped this agent in the session's Slack channel; it takes no input and cannot be resumed until the channel is turned on again",
  );
});

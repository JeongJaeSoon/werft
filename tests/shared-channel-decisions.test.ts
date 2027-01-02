// What an agent may do in a channel another organization shares is decided by
// `sharedChannelRefusal` (packages/platform/src/access-control), from who
// shares it and what was turned on for it. Code that decides on the stored
// word alone passes the settings by: one more is red until it is listed here,
// under why no setting changes it.
import { expect, test } from "bun:test";
import { uses } from "./slack-writers.ts";

/** The stored word as a condition, in SQL or in TypeScript. */
const DECIDES =
  /(?:\b(?:NOT|AND|OR)\s+|\(\s*)(?:\$\{[^}]+\}|\w+)\.external_?[sS]hared\b(?!\s*,)|\bexternal_?[sS]hared(?=\s*(?:\?(?!:)|\|\||&&|===(?! true,)|!==))|![\w.?]*\bexternalShared\b/g;

test("each place that decides on a channel's stored sharing alone is one of these", () => {
  // The console shows what the server decided.
  const deciding = Object.entries(uses(DECIDES)).filter(
    ([file]) => !file.startsWith("apps/web/"),
  );
  expect(Object.fromEntries(deciding)).toEqual({
    // Reads the word for the decision, or for the settings themselves.
    "packages/platform/src/surface/channel-sharing-now.ts": 2,
    "packages/adapters/chat/slack/src/slack-decision.ts": 1,
    "packages/adapters/chat/slack/src/slack-session-place.ts": 1,
    "packages/db/src/surface/shared-channel-sql.ts": 3,
    "packages/db/src/surface/session-slack-place.ts": 2,
    // The other of its two: the agent's own account is off there, always.
    "packages/db/src/surface/surface-binding-record.ts": 2,
    // So is listening to every message.
    "packages/db/src/conversations/conversation-call-store.ts": 1,
    "packages/db/src/conversations/judgment-buffer.ts": 1,
    "packages/db/src/surface/channel-introduction-turns.ts": 1,
    "packages/db/src/surface/channel-introductions.ts": 1,
    "packages/db/src/surface/m1-judgments.ts": 2,
    "packages/db/src/surface/slack-channel-notices.ts": 1,
    "packages/db/src/surface/surface-binding-listen.ts": 1,
    "packages/platform/src/surface/surface-binding-service.ts": 2,
    // What was said elsewhere, a budget or a personal session is not told
    // there, nor work moved from there.
    "packages/adapters/chat/slack/src/slack-start-refusals.ts": 1,
    "packages/db/src/surface/attached-outbox-rows.ts": 1,
    "packages/db/src/surface/budget-notices.ts": 1,
    "packages/db/src/surface/slack-owner-prompts.ts": 1,
    "packages/db/src/surface/code-channel-links.ts": 1,
    "packages/db/src/surface/slack-channel-left.ts": 1,
    // The line that it is shared goes to who asked alone, while it still is.
    "packages/db/src/surface/shared-channel-notices.ts": 1,
    "packages/db/src/surface/standing-rows.ts": 1,
  });
});

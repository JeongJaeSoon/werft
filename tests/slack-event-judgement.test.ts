import { expect, test } from "bun:test";
import { join } from "node:path";

// A Slack event of now is judged by what it says, and only an answer kept and
// judged again by its giver's linked accounts too. It sits here because it
// walks every product source.

const ROOT = join(import.meta.dir, "..");

async function filesWith(pattern: RegExp): Promise<string[]> {
  const found: string[] = [];
  const glob = new Bun.Glob("{apps,packages}/*/**/*.{ts,tsx}");
  for await (const path of glob.scan({ cwd: ROOT })) {
    if (/node_modules\/|\/testing\/|\.test\.tsx?$/.test(path)) continue;
    if (pattern.test(await Bun.file(join(ROOT, path)).text())) found.push(path);
  }
  return found.sort();
}

test("one place reads a person off a Slack event, and every way in asks it", async () => {
  const SLACK = "packages/adapters/chat/slack/src";
  expect(await filesWith(/slack_user_kind: slackUserKindOf\(/)).toEqual([
    `${SLACK}/slack-decision.ts`,
  ]);
  expect(await filesWith(/\bauthorizeSlackInput\(/)).toEqual([
    "apps/control-host/src/wiring/slack-account-asks.ts",
    "apps/control-host/src/wiring/slack-handoff-view.ts",
    "apps/control-host/src/wiring/slack-listen-change.ts",
    "apps/control-host/src/wiring/slack-proposal-start.ts",
    "apps/control-host/src/wiring/slack-requester-check.ts",
    "apps/control-host/src/wiring/slack-routine-pause.ts",
    "apps/control-host/src/wiring/slack-routine-proposal-start.ts",
    "apps/control-host/src/wiring/slack-run-continue.ts",
    "apps/control-host/src/wiring/slack-wait-rearm.ts",
    "apps/control-host/src/wiring/slack-wait-turn-off.ts",
    `${SLACK}/slack-code-channel-events.ts`,
    `${SLACK}/slack-decision.ts`,
    `${SLACK}/slack-hide-ask.ts`,
    `${SLACK}/slack-interactions.ts`,
    `${SLACK}/slack-session-handler.ts`,
    `${SLACK}/slack-session-stopped.ts`,
    `${SLACK}/slack-thread-commands.ts`,
  ]);
}, 30_000);

test("only a kept answer's subject, and whom a woken turn is for, are marked as judged again", async () => {
  expect(await filesWith(/judged_again: true/)).toEqual([
    "packages/contracts/src/access-control/authorization-requests.ts",
    "packages/db/src/conversations/turn-asks.ts",
  ]);
  expect(await filesWith(/\bgivenSubjectSchema\.\w*[pP]arse\(/)).toEqual([
    "packages/platform/src/action/tools/approval.ts",
  ]);
}, 30_000);

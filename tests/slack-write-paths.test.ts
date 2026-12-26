// Every way a word of the product reaches Slack. A row of the outbox that names
// its session goes only while its thread is the session's
// (`packages/db/src/surface/detached-threads.ts`), so what is listed here is
// the rest: rows that name none, and calls that pass the outbox by. A new one
// is red until it is listed, and it is listed only if it says nothing of a
// session, or judges who may see the session itself.
import { expect, test } from "bun:test";
import { readFile } from "node:fs/promises";
import { join, relative, sep } from "node:path";
import { typescriptFiles } from "./typescript-files.ts";

const root = join(import.meta.dir, "..");

const sources = await Promise.all(
  (
    await Promise.all(
      ["packages", "apps"].map((directory) =>
        typescriptFiles(
          join(root, directory),
          (name) => !name.endsWith(".test.ts") && !name.endsWith(".d.ts"),
        ),
      ),
    )
  )
    .flat()
    .map((path) => relative(root, path).split(sep).join("/"))
    .filter((path) => /^\w+\/(?:[\w-]+\/)+?src\//.test(path))
    .filter((path) => !/\/(?:testing|testkit|node_modules|dist)\//.test(path))
    .map(async (path) => ({
      path,
      text: await readFile(join(root, path), "utf8"),
    })),
);

function uses(pattern: RegExp): Record<string, number> {
  return Object.fromEntries(
    sources
      .map(
        ({ path, text }) => [path, text.match(pattern)?.length ?? 0] as const,
      )
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => (a < b ? -1 : 1)),
  );
}

const db = "packages/db/src/surface";
const slack = "packages/adapters/chat/slack/src";
const host = "apps/control-host/src";

test("each outbox row that names no session is one of these", () => {
  expect(
    uses(/session(?:Link)?Id: null,\s*session(?:Link)?Id: null,/g),
  ).toEqual({
    // Notices alone to a writer, a thread's day lines, and web inputs of a
    // conversation, which its channel reads.
    [`${slack}/slack-budget-notice.ts`]: 1,
    [`${slack}/slack-channel-notice.ts`]: 1,
    // Asks for a new thread, and says nothing of the hidden one.
    [`${slack}/slack-hidden-work.ts`]: 1,
    // To the one who asked to be told: a link, sent while they may open it.
    [`${slack}/slack-finish-tell.ts`]: 1,
    // Said in a conversation's thread in place of an answer it may not have.
    [`${slack}/slack-outbox.ts`]: 1,
    [`${slack}/slack-outbox-enqueue.ts`]: 2,
    [`${slack}/slack-publish-notice.ts`]: 2,
    [`${slack}/slack-shared-work.ts`]: 1,
    [`${slack}/slack-thread-claim.ts`]: 1,
    [`${slack}/slack-thread-commands.ts`]: 1,
    [`${slack}/slack-thread-day-lines.ts`]: 1,
    [`${slack}/slack-welcome.ts`]: 1,
    // To the requester alone.
    [`${db}/action-notices.ts`]: 1,
    [`${db}/address-requests-cancelled-notices.ts`]: 1,
    // What the conversation itself says, not a session.
    [`${db}/channel-introduction-turns.ts`]: 2,
    [`${db}/conversation-proposals.ts`]: 1,
    [`${db}/conversation-replies.ts`]: 1,
    [`${db}/conversation-rollout.ts`]: 1,
    [`${db}/conversation-routes.ts`]: 1,
    [`${db}/conversation-tasks.ts`]: 1,
    [`${db}/follow-up-notices.ts`]: 1,
    // The second names the places a run did not read, and nothing it read.
    [`${db}/look-around-posts.ts`]: 2,
    [`${db}/mention-turn-retries.ts`]: 1,
    [`${db}/muted-lines.ts`]: 2,
    [`${db}/routine-proposals.ts`]: 1,
    [`${db}/routine-run-notices.ts`]: 3,
    // What a person asked for in the thread itself, or pressed there.
    [`${db}/scheduled-work.ts`]: 1,
    // The one line that says the thread's part has ended.
    [`${db}/detached-threads.ts`]: 1,
    // Of work handed on: who may see its sessions is judged as it is sent.
    [`${db}/handoff-lines.ts`]: 1,
    // That a stop word ended work handed on, and nothing of the work.
    [`${slack}/slack-stop-request.ts`]: 1,
    // Of the agent and its channels.
    [`${db}/isolation-lowered-notices.ts`]: 1,
    [`${db}/repository-docker-notices.ts`]: 1,
    [`${db}/shared-channel-notices.ts`]: 1,
    [`${db}/slack-channel-notices.ts`]: 1,
    [`${db}/surface-binding-listen.ts`]: 1,
    [`${db}/surface-guest-pause.ts`]: 2,
  });
});

test("each writer of outbox rows past the store is one of these", () => {
  expect(uses(/insert\(slackOutbox\)|INSERT INTO slack_outbox\b/g)).toEqual({
    [`${db}/action-notices.ts`]: 2,
    [`${db}/address-requests-cancelled-notices.ts`]: 1,
    [`${db}/approval-wait-notices.ts`]: 2,
    [`${db}/channel-stop.ts`]: 2,
    [`${db}/detached-threads.ts`]: 2,
    [`${db}/ending-notices.ts`]: 1,
    [`${db}/handoff-lines.ts`]: 1,
    [`${db}/isolation-lowered-notices.ts`]: 1,
    // To the person who asked for the turn, alone in the thread or in their
    // direct message.
    [`${db}/mcp-refusal-notices.ts`]: 1,
    [`${db}/model-cut-notices.ts`]: 1,
    [`${db}/muted-lines.ts`]: 2,
    [`${db}/outside-stop-notices.ts`]: 1,
    [`${db}/repository-docker-notices.ts`]: 1,
    [`${db}/session-cleanup-notice.ts`]: 2,
    [`${db}/shared-channel-notices.ts`]: 1,
    [`${db}/slack-channel-notices.ts`]: 1,
    // An input's mirror again, as it was.
    [`${db}/slack-input-mirrors.ts`]: 1,
    // A stop word's line, with the stop of what the thread handed on.
    [`${db}/slack-thread-conversation.ts`]: 1,
    [`${db}/surface-binding-listen.ts`]: 1,
    [`${db}/surface-guest-pause.ts`]: 2,
    // What a personal session posts to the thread it is attached to, and why
    // one was held back, to its requester alone.
    [`${db}/thread-posts.ts`]: 2,
    // Names its session and link.
    [`${db}/wait-notices.ts`]: 1,
  });
});

test("each call that writes in Slack is one of these", () => {
  expect(
    uses(
      /(?:(?:slack|[aA]pi)\s*\.(?:postMessage|editMessage|deleteMessage|updateMessage|postEphemeral|setStatus|openView|pushView|updateView|publishView|addReaction)\??\.?|\bpostAgentEphemeral)\(/g,
    ),
  ).toEqual({
    // Alone to the person who wrote or pressed.
    [`${host}/slack/main.ts`]: 1,
    [`${host}/wiring/slack-account-asks.ts`]: 1,
    [`${slack}/slack-app-home.ts`]: 1,
    // Windows over the Home tab, to a presser confirmed at the press.
    [`${slack}/slack-home-press.ts`]: 4,
    [`${slack}/slack-emoji-ask.ts`]: 1,
    // The window of an exchange: only the work its presser may see.
    [`${slack}/slack-handoff-line.ts`]: 3,
    [`${slack}/slack-owner-card.ts`]: 3,
    // `postAgentEphemeral` and the post in it, for the callers listed here.
    [`${slack}/slack-sender-name.ts`]: 2,
    // The workspace's own app, to one member of their own account.
    [`${slack}/slack-member-notice.ts`]: 1,
    // Proposals and routines, before any session of theirs.
    [`${host}/wiring/slack-proposal-start.ts`]: 2,
    [`${host}/wiring/slack-routine-pause.ts`]: 1,
    // The outbox's own sender, past `beginSend`.
    [`${slack}/outbox-delivery.ts`]: 6,
    // Posts already up: a card once its request ended, a pressed button's.
    [`${slack}/slack-card-settle.ts`]: 1,
    [`${slack}/slack-interactions.ts`]: 7,
    [`${slack}/slack-thread-commands.ts`]: 1,
    // A thread's status, claimed as the outbox claims, and that of a message
    // just taken into its session.
    [`${slack}/slack-session-handler.ts`]: 1,
    [`${slack}/slack-session-status.ts`]: 2,
  });
});

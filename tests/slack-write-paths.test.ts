// Every way a word of the product reaches Slack. A row of the outbox that names
// its session goes only while its thread is the session's
// (`packages/db/src/surface/detached-threads.ts`), so what is listed here is
// the rest: rows that name none, and calls that pass the outbox by. A new one
// is red until it is listed, and it is listed only if it says nothing of a
// session, or judges who may see the session itself.
import { expect, test } from "bun:test";
import {
  DIRECT_SLACK_WRITE,
  directSlackWrites,
  inSlackCode,
  SLACK_WRITES,
  uses,
} from "./slack-writers.ts";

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
    // Which agent an emoji was for, to whoever put it on.
    [`${slack}/slack-emoji-ask.ts`]: 1,
    // Asks for a new thread, and says nothing of the hidden one.
    [`${slack}/slack-hidden-work.ts`]: 1,
    // To the one who asked to be told: a link, sent while they may open it.
    [`${slack}/slack-finish-tell.ts`]: 1,
    // Said in a conversation's thread in place of an answer it may not have.
    [`${slack}/slack-outbox.ts`]: 1,
    [`${slack}/slack-outbox-enqueue.ts`]: 2,
    [`${slack}/slack-publish-notice.ts`]: 2,
    // Of runs everyone in the channel may read, judged as it is read, and
    // dropped if an owner hides one before it goes.
    [`${slack}/slack-routine-digest.ts`]: 1,
    [`${slack}/slack-shared-work.ts`]: 1,
    [`${slack}/slack-thread-claim.ts`]: 1,
    [`${slack}/slack-thread-commands.ts`]: 1,
    [`${slack}/slack-thread-day-lines.ts`]: 1,
    [`${slack}/slack-welcome.ts`]: 1,
    // To the requester alone.
    [`${db}/action-notices.ts`]: 1,
    [`${db}/address-requests-cancelled-notices.ts`]: 1,
    // Why an answer to the conversation's question was not read, and nothing
    // of a session.
    [`${db}/answer-notices.ts`]: 1,
    // What the conversation itself says, not a session.
    [`${db}/channel-introduction-turns.ts`]: 2,
    [`${db}/conversation-proposals.ts`]: 1,
    [`${db}/conversation-replies.ts`]: 1,
    [`${db}/conversation-rollout.ts`]: 1,
    [`${db}/conversation-routes.ts`]: 1,
    [`${db}/conversation-tasks.ts`]: 1,
    [`${db}/follow-up-notices.ts`]: 1,
    // Links to the conversation's own messages, and nothing of a session.
    [`${db}/late-work.ts`]: 1,
    // The second names the places a run did not read, and nothing it read.
    [`${db}/look-around-posts.ts`]: 2,
    // That a proposal was started, in fixed words.
    [`${db}/look-around-start-posts.ts`]: 1,
    [`${db}/mention-turn-retries.ts`]: 2,
    [`${db}/muted-lines.ts`]: 1,
    // The name of a person's own routine, to that person alone.
    [`${db}/person-routine-lines.ts`]: 1,
    // To that person alone, and names no draft.
    [`${db}/assistant-deletions.ts`]: 1,
    [`${db}/routine-proposals.ts`]: 1,
    [`${db}/routine-run-notices.ts`]: 4,
    // What a person asked for in the thread itself, or pressed there.
    [`${db}/scheduled-work.ts`]: 1,
    // The one line that says the thread's part has ended.
    [`${db}/detached-threads.ts`]: 1,
    // Of work handed on: who may see its sessions is judged as it is sent.
    [`${db}/handoff-lines.ts`]: 1,
    // That a stop word ended work handed on, and nothing of the work.
    [`${slack}/slack-stop-request.ts`]: 1,
    // To each manager of the agent: counts, and the session only to one sure to
    // be able to open it.
    [`${db}/session-signals-notices.ts`]: 1,
    // To the channel its memory was moved out of: how many files and where to,
    // and nothing of a file or a session.
    [`${db}/memory-channels.ts`]: 1,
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
    [`${db}/address-asks.ts`]: 1,
    [`${db}/address-requests-cancelled-notices.ts`]: 1,
    [`${db}/approval-wait-notices.ts`]: 2,
    // To the person who asked for the turn, alone in the thread or in their
    // direct message; so is what became of work that waited for a connection.
    [`${db}/asker-notices.ts`]: 1,
    [`${db}/connection-waits.ts`]: 1,
    [`${db}/channel-stop.ts`]: 4,
    [`${db}/code-channel-stops.ts`]: 1,
    // The last edit of a progress post its work left, and a code channel's
    // last answer again for the thread it came from.
    [`${db}/code-channels.ts`]: 2,
    [`${db}/detached-threads.ts`]: 2,
    [`${db}/ending-notices.ts`]: 1,
    [`${db}/handoff-lines.ts`]: 1,
    [`${db}/isolation-lowered-notices.ts`]: 1,
    [`${db}/memory-channels.ts`]: 1,
    [`${db}/model-cut-notices.ts`]: 1,
    [`${db}/muted-lines.ts`]: 1,
    [`${db}/outside-stop-notices.ts`]: 1,
    [`${db}/repository-docker-notices.ts`]: 1,
    [`${db}/session-cleanup-notice.ts`]: 1,
    [`${db}/session-signals-notices.ts`]: 1,
    [`${db}/shared-channel-notices.ts`]: 1,
    [`${db}/slack-channel-notices.ts`]: 1,
    // An input's mirror again, as it was.
    [`${db}/slack-input-mirrors.ts`]: 1,
    // A stop word's line, with the stop of what the thread handed on.
    [`${db}/slack-thread-conversation.ts`]: 1,
    [`${db}/surface-binding-listen.ts`]: 1,
    [`${db}/surface-guest-pause.ts`]: 2,
    // Told already, for a stop met it first: never sent.
    [`${db}/silent-attached-turns.ts`]: 1,
    // What a personal session posts to the thread it is attached to, and why
    // one it asked about can go there no more, to its requester alone.
    [`${db}/thread-posts.ts`]: 1,
    [`${db}/withdrawn-posts.ts`]: 1,
    // Name their session and link: a wait's line, and the woken turn's own in
    // whose place it stands, never sent.
    [`${db}/wait-notices.ts`]: 2,
  });
});

// `surfaceOutboxSaid` and a `SurfaceOutboxEntry` (`rowOf`) both make the row
// name its notice; the store's own `enqueue` takes nothing but the latter.
test("each row written past the store says which notice it is, but for one that says nothing new", () => {
  const written = uses(/insert\(slackOutbox\)|INSERT INTO slack_outbox\b/g);
  const said = uses(/\bsurfaceOutboxSaid\(|\browOf\(/g);
  expect(
    Object.fromEntries(
      Object.entries(written)
        .map(([path, rows]) => [path, rows - (said[path] ?? 0)] as const)
        .filter(([, rows]) => rows > 0),
    ),
  ).toEqual({
    // Told already, with no words: never sent.
    [`${db}/channel-stop.ts`]: 3,
    [`${db}/code-channel-stops.ts`]: 1,
    [`${db}/silent-attached-turns.ts`]: 1,
    [`${db}/wait-notices.ts`]: 1,
    // A row already written, again as it was.
    [`${db}/code-channels.ts`]: 1,
    [`${db}/slack-input-mirrors.ts`]: 1,
  });
});

// A notice links an address by the name of what it opens, `[name](url)` or
// `<url|name>`, and never shows the address.
test("no words of Werft's put an address in them as it is, but for one beside the agent's answer", () => {
  const bare = uses(
    /(?: |\\n)\$\{(?:\w+\.)?(?:url|link_url|\w+Url)\}|\\n\$\{link\}/g,
  );
  const says = [db, slack, "packages/platform/src/surface"];
  const notices = "packages/contracts/src/domain/slack-";
  expect(
    Object.fromEntries(
      Object.entries(bare).filter(
        ([path]) =>
          path.startsWith(notices) || says.some((dir) => path.startsWith(dir)),
      ),
    ),
  ).toEqual({ [`${slack}/slack-code-channel-pass.ts`]: 1 });
});

test("each call that writes in Slack is one of these", () => {
  expect(directSlackWrites()).toEqual({
    // Alone to the person who wrote or pressed.
    [`${slack}/slack-ask-menu.ts`]: 1,
    [`${host}/slack/conversation-tasks.ts`]: 1,
    [`${host}/wiring/slack-account-asks.ts`]: 1,
    [`${slack}/slack-app-home.ts`]: 1,
    // Windows over the Home tab, to a presser confirmed at the press.
    [`${slack}/slack-home-press.ts`]: 4,
    [`${slack}/slack-emoji-ask.ts`]: 1,
    // The window of an exchange: only the work its presser may see.
    [`${slack}/slack-handoff-line.ts`]: 2,
    [`${slack}/slack-owner-card.ts`]: 3,
    // The window of a request, to a presser its card would take an answer of.
    [`${slack}/slack-request-window.ts`]: 2,
    // The window of a routine draft, to a presser judged as its [Start] is.
    [`${slack}/slack-routine-proposal-window.ts`]: 2,
    // The windows the files here fill, with their notes signed.
    [`${slack}/slack-view-note.ts`]: 2,
    // `postWerftEphemeral` and the post in it, for the callers listed here.
    [`${slack}/slack-sender-name.ts`]: 2,
    // The workspace's own app, to one member of their own account, and what
    // became of a request it sent an owner.
    [`${slack}/slack-member-notice.ts`]: 2,
    // Why a proposal did not start.
    [`${host}/wiring/slack-proposal-start.ts`]: 1,
    // The outbox's own sender, past `beginSend`.
    [`${slack}/outbox-delivery.ts`]: 6,
    // A file's bytes, judged as its answer is and seen by nobody until its
    // row goes.
    [`${slack}/slack-sent-files.ts`]: 1,
    // Posts already up: a card or a notice once it is over, a pressed button's.
    [`${slack}/slack-card-settle.ts`]: 2,
    [`${slack}/slack-interactions.ts`]: 6,
    // A card only its presser sees, closed or taken away.
    [`${slack}/slack-close-card.ts`]: 1,
    [`${slack}/slack-emoji-pick.ts`]: 1,
    // One of an emptied session: only how it ended, in fixed words.
    [`${slack}/slack-post-removals.ts`]: 3,
    // Joins a public channel, and says nothing there.
    [`${slack}/slack-channel-join.ts`]: 1,
    // A code channel made, named, filled with who asked and put away, and its
    // pull request's state; what is said there goes by the outbox.
    [`${slack}/slack-code-channel-pass.ts`]: 7,
    // A thread's status, claimed as the outbox claims, and that of a message
    // just taken into its session.
    [`${slack}/slack-session-handler.ts`]: 1,
    [`${slack}/slack-session-status.ts`]: 2,
  });
});

test("the list sees a call of every way to write in Slack, whatever its object is called", () => {
  const calls = [
    ...SLACK_WRITES.flatMap((name) => [
      `await named.${name}(token, {`,
      `deps.slack\n  .${name}?.(token, {`,
    ]),
    "await postWerftEphemeral(named, from, {",
    "await emoji\n  .answer(payload.response_url, {",
    "slack\n  .invite(token, {",
  ];
  expect(
    calls.filter((call) => call.match(DIRECT_SLACK_WRITE)?.length !== 1),
  ).toEqual([]);
});

test("Slack's own methods are named only where the functions above are made", () => {
  const method =
    /["`](?:chat\.(?!getPermalink)|views\.|reactions\.|files\.complete|conversations\.(?:open|join|invite|create|archive|rename|set)|agents\.(?:conversations|sessions)\.|assistant\.threads\.)[\w.]+["`]/g;
  expect(Object.keys(inSlackCode(method))).toEqual([
    `${slack}/slack-code-channel-api.ts`,
    `${slack}/slack-config-api.ts`,
    // The status it asks for, by name, and no call.
    `${slack}/slack-session-status.ts`,
  ]);
});

// A new post in a channel is judged as it goes, which only the outbox does.
test("the function that puts up a new post is handed to the outbox alone", () => {
  expect(Object.keys(inSlackCode(/\bpostMessage\b/g))).toEqual([
    // A member's own direct message, from the workspace's app.
    `${host}/slack/member-notices.ts`,
    `${slack}/outbox-delivery.ts`,
    `${slack}/slack-config-api.ts`,
    `${slack}/slack-member-notice.ts`,
    // The name of the field it draws.
    `${slack}/slack-outbox-render.ts`,
  ]);
});

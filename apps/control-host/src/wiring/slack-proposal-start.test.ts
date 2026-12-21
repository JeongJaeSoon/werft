import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationDecision,
  type ConversationTopicId,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { SessionServiceError, STARTER_WORDS_LABEL } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  PROPOSAL_DRAFT,
  proposalPost,
  proposalPressStage,
  proposalRow,
  REPLY_TS,
  settleProposalPost,
  startLine,
  wiredProposalPresses,
} from "../testing/proposal-press.ts";

let client: PGlite;
let db: Database;

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

// The API role's interactions as wireSlackInteractions builds them: a signed
// press of a proposal's [Start] reaches the starter over the database.
describe("a proposal's [Start] through the API role's interactions", () => {
  test("a linked member's press starts the proposal once and opens its task as theirs, the session recorded on it", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    const answer = await wired.press(slackUserId);
    expect(answer).toEqual({
      kind: "ok",
      body: { ok: true },
      result: "accepted",
    });
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    expect(wired.created).toHaveLength(1);
    const [made] = wired.created;
    expect(made?.input).toMatchObject({
      body: { message: PROPOSAL_DRAFT.goal },
      task: {
        requestText: PROPOSAL_DRAFT.goal,
        interpretation: {
          goal: PROPOSAL_DRAFT.goal,
          doneWhen: PROPOSAL_DRAFT.doneWhen,
        },
      },
    });
    expect(made?.caller).toMatchObject({ actor: { userId } });
    expect(
      wired.asked.filter((request) => request.action === "task.spawn"),
    ).toHaveLength(1);

    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("started");
    expect(row?.started_by_user_id).toBe(userId);
    expect(row?.started_session_id).toBe(made?.sessionId ?? "none");
    expect(wired.ephemerals).toEqual([]);
  });

  test("a start whose session opened sets its post to be redrawn: one line of who started it and the session, its [Start] gone", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "due",
      settle_rendered: null,
    });

    const edits = await settleProposalPost(db, stage);
    expect(edits).toHaveLength(1);
    const [edit] = edits;
    expect(startLine(edit?.blocks ?? [])).toEqual([
      `:white_check_mark: *Started* · <@${slackUserId}>`,
      `<https://console.example/sessions/${wired.created[0]?.sessionId}|Open on the web>`,
    ]);
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "settled",
      settle_rendered: "started",
    });
  });

  test("a presser a mention of theirs would refuse starts nothing, though task.spawn would allow them: judged on the release, refused, no session, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "session.submit"
        ? ({
            outcome: "deny",
            reason_code: "credential_unbound",
            effective_scopes: [],
          } as unknown as AuthorizationDecision)
        : ({
            outcome: "allow",
            reason_code: "role",
            effective_scopes: [],
          } as unknown as AuthorizationDecision),
    );

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);

    const judged = wired.asked.filter(
      (request) => request.action === "session.submit",
    );
    expect(judged).toHaveLength(1);
    expect(judged[0]?.resource).toMatchObject({
      kind: "surface_binding",
      release_id: stage.releaseId,
    });
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    expect((await proposalPost(db, stage))?.settle_state).toBeNull();
    expect(wired.ephemerals).toEqual([
      { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en.taskNoRight },
    ]);
  });

  test("a start refused for good leaves the proposal open for the next press, the refusal and its reason on the audit log", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const later = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("GITHUB_REFUSED", "no", undefined, {
        reason_code: "repository_not_allowed",
      }),
    );

    await wired.press(first.slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("open");
    expect(row?.started_by_user_id).toBeNull();
    const denied = await client.query(
      `SELECT action, reason_code, actor_user_id FROM authz_decisions
       WHERE owner_id = $1 AND outcome = 'deny'`,
      [stage.workspaceId],
    );
    expect(denied.rows).toEqual([
      {
        action: "task.spawn",
        reason_code: "repository_not_allowed",
        actor_user_id: first.userId,
      },
    ]);

    await wired.press(later.slackUserId);
    await wired.results(2);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      later.userId,
    );
    expect(wired.created).toHaveLength(1);
  });

  test.each([
    ["werft-sandbox", "sandbox"],
    // Not the agent's: kept as written, for the session start to refuse.
    ["acme/elsewhere", "acme/elsewhere"],
  ])("a draft naming %s opens its task asking for %s", async (named, asked) => {
    const stage = await proposalPressStage(db, named);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    expect(wired.created[0]?.input).toMatchObject({
      body: { repository_id: asked },
    });
  });

  test("another member pressing after the start opens nothing and is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const later = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(first.slackUserId);
    await wired.results(1);
    expect(await settleProposalPost(db, stage)).toHaveLength(1);
    await wired.press(later.slackUserId);
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);
    // The later press leaves the post as the start drew it.
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "settled",
      settle_rendered: "started",
    });
    expect(await settleProposalPost(db, stage)).toEqual([]);

    expect(wired.created).toHaveLength(1);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      first.userId,
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: later.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
      },
    ]);
  });
});

// A reply M1 read as telling the agent to go ahead: the same starter, the
// replier its presser, the reply's text after the draft.
describe("a reply read as starting the proposal, through the M1 runner's starter", () => {
  test("starts it once as the replier's, its first turn the draft then the reply's words, the reply among its sources", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect(await wired.reply(slackUserId, "go ahead, look at the cache")).toBe(
      "started",
    );
    expect(wired.created).toHaveLength(1);
    const [made] = wired.created;
    const message = `${PROPOSAL_DRAFT.goal}\n\n${STARTER_WORDS_LABEL}\ngo ahead, look at the cache`;
    expect(made?.input).toMatchObject({
      body: { message },
      task: {
        requestText: message,
        interpretation: {
          goal: PROPOSAL_DRAFT.goal,
          doneWhen: PROPOSAL_DRAFT.doneWhen,
        },
      },
    });
    expect(JSON.stringify(made?.input)).toContain(REPLY_TS);
    expect(made?.caller).toMatchObject({ actor: { userId } });
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.started_by_user_id).toBe(userId);
    expect(row?.started_session_id).toBe(made?.sessionId ?? "none");
    expect(wired.ephemerals).toEqual([]);
  });

  test("a replier a mention of theirs would refuse starts nothing: judged on the release, refused, told alone, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "session.submit"
        ? ({
            outcome: "deny",
            reason_code: "credential_unbound",
            effective_scopes: [],
          } as unknown as AuthorizationDecision)
        : ({
            outcome: "allow",
            reason_code: "role",
            effective_scopes: [],
          } as unknown as AuthorizationDecision),
    );

    expect(await wired.reply(slackUserId, "go")).toBe("refused");
    const judged = wired.asked.filter(
      (request) => request.action === "session.submit",
    );
    expect(judged.map((request) => request.resource)).toEqual([
      expect.objectContaining({
        kind: "surface_binding",
        release_id: stage.releaseId,
      }),
    ]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    expect(wired.ephemerals).toEqual([
      { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en.taskNoRight },
    ]);
  });

  test("its starter's press after a refusal waiting may clear reads the reply again from Slack, as it is now, and the task opens with it", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("BACKEND_UNAVAILABLE", "busy"),
    );

    expect(await wired.reply(slackUserId, "go ahead")).toBe("started");
    expect(wired.created).toEqual([]);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.start_reply_ts).toBe(REPLY_TS);
    expect(row?.started_session_id).toBeNull();

    wired.thread.push({
      ts: REPLY_TS,
      user: slackUserId,
      text: "go ahead, look at the cache &amp; the lockfile",
    });
    await wired.press(slackUserId);
    await wired.results(1);
    expect(wired.created).toHaveLength(1);
    const message = `${PROPOSAL_DRAFT.goal}\n\n${STARTER_WORDS_LABEL}\ngo ahead, look at the cache & the lockfile`;
    expect(wired.created[0]?.input).toMatchObject({
      body: { message },
      task: { requestText: message },
    });
    expect(JSON.stringify(wired.created[0]?.input)).toContain(REPLY_TS);
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalStartUnfinished,
      },
    ]);
  });

  test("a reply Slack no longer gives as its starter's opens the draft alone, and its starter alone is told the words were left out", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const other = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("BACKEND_UNAVAILABLE", "busy"),
    );
    expect(await wired.reply(slackUserId, "go ahead")).toBe("started");

    // Deleted, and another person's post is all Slack gives at its ts.
    wired.thread.push({
      ts: REPLY_TS,
      user: other.slackUserId,
      text: "not the starter's words",
    });
    await wired.press(slackUserId);
    await wired.results(1);
    expect(wired.created).toHaveLength(1);
    expect(wired.created[0]?.input).toMatchObject({
      body: { message: PROPOSAL_DRAFT.goal },
    });
    expect(JSON.stringify(wired.created[0]?.input)).not.toContain(
      "not the starter's words",
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalStartUnfinished,
      },
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalStartWordsUnread,
      },
    ]);
  });

  test("a reply read in another topic than the proposal's starts nothing, though its proposal id is open: unavailable, no session, no line, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect(
      await wired.reply(
        slackUserId,
        "go ahead",
        randomUUID() as ConversationTopicId,
      ),
    ).toBe("unavailable");
    expect(wired.created).toEqual([]);
    expect(wired.ephemerals).toEqual([]);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("open");
    expect(row?.started_session_id).toBeNull();
  });

  test("a reply after a press started it opens nothing, and its replier alone is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const later = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(first.slackUserId);
    await wired.results(1);
    expect(await wired.reply(later.slackUserId, "go")).toBe("already_started");
    expect(wired.created).toHaveLength(1);
    expect(wired.ephemerals).toEqual([
      {
        userId: later.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
      },
    ]);
  });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationDecision,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import {
  PROPOSAL_DRAFT,
  proposalPost,
  proposalPressStage,
  proposalRow,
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

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { SLACK_NOTICE_MESSAGES } from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import {
  createTempDatabase,
  type TempDatabase,
  testDatabaseUrl,
} from "@werft-ai/testkit/postgres";
import { drizzle } from "drizzle-orm/node-postgres";
import { Pool } from "pg";
import {
  proposalPost,
  proposalPressStage,
  proposalRow,
  settleProposalPost,
  startLine,
  wiredProposalPresses,
} from "../testing/proposal-press.ts";

const integration = testDatabaseUrl() ? describe : describe.skip;

// Two people may press one proposal's [Start] at the same moment: each reads
// it open, and only the database's single start lets one of them win. It
// takes connections of their own to show.
integration("two presses of one proposal's [Start] on PostgreSQL", () => {
  let database: TempDatabase;
  let pool: Pool;
  let db: Database;

  beforeAll(async () => {
    database = await createTempDatabase({ prefix: "proposal_press_it" });
    // A wait it should not have fails here, not past the test.
    pool = new Pool({
      connectionString: database.url,
      max: 8,
      options: "-c lock_timeout=5000",
    });
    db = drizzle(pool, { schema }) as unknown as Database;
  }, 60_000);

  const presses: ReturnType<typeof wiredProposalPresses>[] = [];
  const wiredTo = (
    stage: Awaited<ReturnType<typeof proposalPressStage>>,
  ): ReturnType<typeof wiredProposalPresses> => {
    const wired = wiredProposalPresses(db, stage);
    presses.push(wired);
    return wired;
  };

  afterAll(async () => {
    for (const { postsDone } of presses) await postsDone();
    await pool.end();
    await database.drop();
  }, 60_000);

  test("two members pressing at once open one task; the other is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const second = await stage.member();
    const wired = wiredTo(stage);

    await Promise.all([
      wired.press(first.slackUserId),
      wired.press(second.slackUserId),
    ]);
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);

    expect(wired.created).toHaveLength(1);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("started");
    expect(row?.started_session_id).toBe(wired.created[0]?.sessionId ?? "none");
    const winner = [first, second].find(
      (m) => m.userId === row?.started_by_user_id,
    );
    const loser = [first, second].find((m) => m !== winner);
    expect(wired.created[0]?.caller).toMatchObject({
      actor: { userId: winner?.userId },
    });
    expect(wired.ephemerals).toEqual([
      {
        userId: loser?.slackUserId ?? "none",
        text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
      },
    ]);

    // Only the start redraws the post, once: its winner named, its session
    // linked, its [Start] gone.
    const edits = await settleProposalPost(db, stage);
    expect(edits).toHaveLength(1);
    expect(startLine(edits[0]?.blocks ?? [])).toEqual([
      `:white_check_mark: *Started* · <@${winner?.slackUserId}>`,
      `<https://console.example/sessions/${row?.started_session_id}|Open on the web>`,
    ]);
    expect(await proposalPost(db, stage)).toEqual({
      settle_state: "settled",
      settle_rendered: "started",
    });
    expect(await settleProposalPost(db, stage)).toEqual([]);
  }, 60_000);

  test("a console press and a Slack press at once open one task; the other is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const web = await stage.member();
    const slack = await stage.member();
    const wired = wiredTo(stage);

    const [answered] = await Promise.all([
      wired.web(web.userId),
      wired.press(slack.slackUserId),
    ]);
    const [slackResult] = await wired.results(1);

    expect(wired.created).toHaveLength(1);
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("started");
    expect(row?.started_session_id).toBe(wired.created[0]?.sessionId ?? "none");
    if (row?.started_by_user_id === web.userId) {
      expect(answered).toEqual({
        result: "started",
        reason: null,
        session_id: row?.started_session_id ?? "none",
      });
      expect(slackResult).toBe("proposal:already_started");
      expect(wired.ephemerals).toEqual([
        {
          userId: slack.slackUserId,
          text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
        },
      ]);
    } else {
      expect(row?.started_by_user_id).toBe(slack.userId);
      // The Slack press may not have opened the session by then.
      expect(answered).toMatchObject({ result: "already_started" });
      expect([undefined, row?.started_session_id]).toContain(
        answered.session_id,
      );
      expect(slackResult).toBe("proposal:started");
      expect(wired.ephemerals).toEqual([]);
    }
  }, 60_000);
});

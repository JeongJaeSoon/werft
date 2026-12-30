import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationDecision,
  type LookAroundSource,
  SLACK_INTERACTION_ACTIONS,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  type ProposalPressStage,
  proposalPressStage,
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

const DRAFT = {
  name: "Nightly report",
  instructions: "Sum up the day's failed builds.",
  schedule: { kind: "daily", time: "09:00" },
  timeZone: "Asia/Seoul",
  runTokenMax: 50_000,
};
const SERVER = randomUUID();
const LOOK_AROUND = {
  ...DRAFT,
  sources: [
    { kind: "ci", repositoryId: "sandbox", name: "acme/werft-sandbox" },
    { kind: "connector", serverId: SERVER, name: "tracker" },
    { kind: "past_tasks" },
  ],
};

/**
 * A routine draft's proposal open in the stage's thread, on a turn of its
 * own, and its card sent there beside the task proposal's. A look-around's
 * runs are never the thread's.
 */
async function routineCard(
  stage: ProposalPressStage,
  draft: typeof DRAFT | typeof LOOK_AROUND = DRAFT,
) {
  const turnId = randomUUID();
  const proposalId = randomUUID();
  const cardTs = `${1792900000 + Math.floor(Math.random() * 1e6)}.000500`;
  await db.execute(sql`
    INSERT INTO conversation_turns (id, workspace_id, agent_id,
      conversation_id, topic_id, origin, state, requester_kind, requester_id)
    SELECT ${turnId}::uuid, t.workspace_id, t.agent_id, t.conversation_id,
      t.id, 'm2', 'running', 'agent', t.agent_id::text
    FROM conversation_topics t WHERE t.id = ${stage.topicId}::uuid`);
  await db.execute(sql`
    INSERT INTO routine_proposals (id, workspace_id, agent_id,
      conversation_id, topic_id, turn_id, installation_id, channel_id,
      thread_ts, draft, state, expires_at)
    SELECT ${proposalId}::uuid, t.workspace_id, t.agent_id, t.conversation_id,
      t.id, ${turnId}::uuid, ${stage.installationId}::uuid, t.slack_channel_id,
      ${"sources" in draft ? sql`NULL` : sql`t.slack_thread_ts`},
      ${JSON.stringify(draft)}::jsonb, 'open',
      now() + interval '1 hour'
    FROM conversation_topics t WHERE t.id = ${stage.topicId}::uuid`);
  await db.execute(sql`
    INSERT INTO slack_outbox (id, workspace_id, agent_id, slack_app_id,
      installation_id, kind, channel_id, thread_ts, body, dedupe_key,
      conversation_turn_id, status, slack_ts)
    SELECT ${randomUUID()}::uuid, o.workspace_id, o.agent_id, o.slack_app_id,
      o.installation_id, 'routine_proposal', o.channel_id, o.thread_ts,
      ${JSON.stringify({ text: "I can post it nightly.", proposal_id: proposalId, locale: "en" })}::jsonb,
      ${`routine_proposal:${turnId}`}, ${turnId}::uuid, 'sent', ${cardTs}
    FROM slack_outbox o
    WHERE o.workspace_id = ${stage.workspaceId}::uuid
      AND o.kind = 'task_proposal'`);
  return {
    proposalId,
    press: {
      actionId: SLACK_INTERACTION_ACTIONS.routineProposalStart,
      proposalId,
      ts: cardTs,
    },
  };
}

async function proposalOf(proposalId: string) {
  const { rows } = await client.query<{
    state: string;
    started_by_user_id: string | null;
    routine_id: string | null;
  }>(
    "SELECT state, started_by_user_id, routine_id FROM routine_proposals WHERE id = $1",
    [proposalId],
  );
  return rows[0];
}

async function routinesOf(workspaceId: string) {
  const { rows } = await client.query<{
    id: string;
    created_by_user_id: string;
    name: string;
  }>(
    "SELECT id, created_by_user_id, name FROM routines WHERE workspace_id = $1",
    [workspaceId],
  );
  return rows;
}

async function cardOf(proposalId: string) {
  const { rows } = await client.query<{ settle_state: string | null }>(
    `SELECT o.settle_state FROM slack_outbox o
     JOIN routine_proposals p ON p.turn_id = o.conversation_turn_id
     WHERE p.id = $1 AND o.kind = 'routine_proposal'`,
    [proposalId],
  );
  return rows[0];
}

// The API role's interactions as wireSlackInteractions builds them: a signed
// press of a routine draft's [Start] reaches its starter over the database.
describe("a routine draft's [Start] through the API role's interactions", () => {
  test("a linked member's press turns the routine on as theirs, judged as a message of theirs in the channel, and sets its card to be redrawn", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    const judged = wired.asked.filter(
      (request) => request.action === "session.submit",
    );
    expect(judged).toHaveLength(1);
    // As [Pause] is: on the channel's binding. Turning a routine on starts no
    // session; each run is judged when it runs.
    expect(judged[0]?.resource).toMatchObject({
      kind: "surface_binding",
      channel_change: true,
    });
    const made = await routinesOf(stage.workspaceId);
    expect(made).toEqual([
      { id: expect.any(String), created_by_user_id: userId, name: DRAFT.name },
    ]);
    expect(await proposalOf(card.proposalId)).toEqual({
      state: "started",
      started_by_user_id: userId,
      routine_id: made[0]?.id ?? "none",
    });
    expect(await cardOf(card.proposalId)).toEqual({ settle_state: "due" });
    expect(wired.created).toEqual([]);
    expect(wired.ephemerals).toEqual([]);
  });

  test("a look-around's press turns on a routine that watches the draft's places, each under an id of its own", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage, LOOK_AROUND);
    // Shared channels that are not this one: another of the install's, the
    // same one under a binding taken off since, and another install's.
    const other = await proposalPressStage(db);
    for (const [channel, revoked] of [
      [sql`'C0ELSEWHERE'`, false],
      [sql`external_surface_id`, true],
    ] as const) {
      await db.execute(sql`
        INSERT INTO surface_bindings (id, workspace_id, agent_id, surface,
          installation_id, external_surface_id, surface_kind, mode,
          ceiling_actions, ceiling_disclosure, external_shared, status,
          revoked_at)
        SELECT ${randomUUID()}::uuid, workspace_id, agent_id, surface,
          installation_id, ${channel}, surface_kind, 'off', ceiling_actions,
          ceiling_disclosure, true, ${revoked ? "revoked" : "ready"},
          ${revoked ? sql`now()` : sql`NULL::timestamptz`}
        FROM surface_bindings
        WHERE installation_id = ${stage.installationId}::uuid
          AND revoked_at IS NULL AND NOT external_shared`);
    }
    await db.execute(sql`
      UPDATE surface_bindings SET external_shared = true
      WHERE installation_id = ${other.installationId}::uuid`);
    // Slack said just now that this one is not shared: it is not asked again.
    // Written last, its row is read after the one taken off.
    await db.execute(sql`
      UPDATE surface_bindings SET external_shared_at = now()
      WHERE installation_id = ${stage.installationId}::uuid
        AND revoked_at IS NULL`);
    const wired = wiredProposalPresses(db, stage);
    wired.sharingIs(null);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    const { rows } = await client.query<{
      kind: string;
      sources: LookAroundSource[];
    }>("SELECT kind, sources FROM routines WHERE workspace_id = $1", [
      stage.workspaceId,
    ]);
    const id = expect.any(String);
    expect(rows).toEqual([
      {
        kind: "look_around",
        sources: [
          { id, kind: "ci", repositoryId: "sandbox" },
          { id, kind: "connector", serverId: SERVER },
          { id, kind: "past_tasks" },
        ],
      },
    ]);
    expect(new Set(rows[0]?.sources.map((source) => source.id)).size).toBe(3);
    expect(wired.sharingAsks).toEqual([]);
  });

  test("a look-around in a channel another organization shares since is not turned on", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage, LOOK_AROUND);
    await db.execute(sql`
      UPDATE surface_bindings
      SET external_shared = true, external_shared_at = now()
      WHERE installation_id = ${stage.installationId}::uuid`);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:unavailable"]);
    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });

  test("a look-around in a channel Slack will not say who shares is not turned on, and the presser is told to try again; asked again and told not shared, it is", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage, LOOK_AROUND);
    const wired = wiredProposalPresses(db, stage);
    wired.sharingIs(null);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:sharing_unconfirmed"]);
    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalSharingUnconfirmed,
      },
    ]);

    wired.sharingIs("internal");
    await wired.press(slackUserId, card.press);
    expect(await wired.results(2)).toContain("proposal:started");
    expect(await routinesOf(stage.workspaceId)).toHaveLength(1);
    expect(wired.sharingAsks).toHaveLength(2);
  });

  test("a presser a message of theirs in the channel would refuse turns nothing on and is told they have no right here", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(
      db,
      stage,
      (request) =>
        ({
          outcome: request.action === "session.submit" ? "deny" : "allow",
          reason_code: "role",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);

    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
    expect((await cardOf(card.proposalId))?.settle_state).toBeNull();
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalNoRight,
      },
    ]);
  });

  test("a presser a message of theirs would only bring an approval ask for turns nothing on: only an allow turns a routine on", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(
      db,
      stage,
      (request) =>
        ({
          outcome:
            request.action === "session.submit" ? "require_approval" : "allow",
          reason_code: "role",
          effective_scopes: [],
        }) as unknown as AuthorizationDecision,
    );

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);

    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });

  test("a presser whose Slack account links to no one turns nothing on and is told they have no right here", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member(null);
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:refused"]);
    expect(wired.ephemerals).toEqual([
      {
        userId: slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalNoRight,
      },
    ]);

    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });

  test("another member pressing after it turned on makes no second routine and is told it is already on", async () => {
    const stage = await proposalPressStage(db);
    const first = await stage.member();
    const second = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(first.slackUserId, card.press);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    await wired.press(second.slackUserId, card.press);
    expect(await wired.results(2)).toEqual([
      "proposal:already_started",
      "proposal:started",
    ]);

    expect(await routinesOf(stage.workspaceId)).toHaveLength(1);
    expect((await proposalOf(card.proposalId))?.started_by_user_id).toBe(
      first.userId,
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: second.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.routineProposalAlreadyStarted,
      },
    ]);
  });

  test("the task proposal's [Start] in the same thread starts the task, not the routine", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await routineCard(stage);
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);

    expect(wired.created).toHaveLength(1);
    expect(await routinesOf(stage.workspaceId)).toEqual([]);
    expect((await proposalOf(card.proposalId))?.state).toBe("open");
  });

  /** The stage's card of a draft whose turn was told of a package update. */
  async function hiddenCard(stage: ProposalPressStage) {
    const card = await routineCard(stage);
    const update = randomUUID();
    await db.execute(sql`
      INSERT INTO sessions (id, workspace_id, owner_id, repository_mode,
        closed_to_guests, told_channel_ids)
      VALUES (${update}::uuid, ${stage.workspaceId}::uuid, ${stage.workspaceId},
        'none', true, '{}')`);
    await db.execute(sql`
      INSERT INTO agent_work_reads (turn_id, work_id, of_update)
      SELECT turn_id, ${update}::uuid, true FROM routine_proposals
      WHERE id = ${card.proposalId}::uuid`);
    const body = {
      text: "I can post it nightly.",
      locale: "en",
      routine_proposal: {
        id: card.proposalId,
        name: DRAFT.name,
        instructions: DRAFT.instructions,
        schedule: DRAFT.schedule,
        time_zone: DRAFT.timeZone,
        next_run_at: "2026-12-18T00:00:00.000Z",
        thread_ts: null,
        on_count: 1,
        runs_within_day: 1,
        run_token_max: DRAFT.runTokenMax,
        members_only: true,
      },
    };
    await db.execute(sql`
      UPDATE slack_outbox SET body = ${JSON.stringify(body)}::jsonb
      WHERE slack_ts = ${card.press.ts}`);
    return {
      ...card,
      view: {
        ...card.press,
        actionId: SLACK_INTERACTION_ACTIONS.routineProposalView,
      },
    };
  }

  test("[보안] a member reads a hidden draft in a window of their own, turns it on from there, and is told its runs are not posted where a guest may be", async () => {
    for (const guests of ["present", "unknown", "absent"] as const) {
      const stage = await proposalPressStage(db);
      const { userId, slackUserId } = await stage.member();
      const card = await hiddenCard(stage);
      const wired = wiredProposalPresses(db, stage);
      wired.guestsAre(guests);
      const quiet = guests !== "absent";

      await wired.press(slackUserId, card.view);
      expect(await wired.results(1)).toEqual(["routine_proposal_view:open"]);
      const window = JSON.stringify(wired.views.at(-1));
      expect(window).toContain(DRAFT.name);
      expect(window).toContain(DRAFT.instructions);
      expect(window.includes("Not posted in this channel")).toBe(quiet);
      expect(await routinesOf(stage.workspaceId)).toEqual([]);

      const answer = await wired.submit(slackUserId);
      expect(answer).toMatchObject({ body: { response_action: "clear" } });
      const started = quiet ? "started_unposted" : "started";
      expect(await wired.results(2)).toContain(`proposal:${started}`);
      expect(await routinesOf(stage.workspaceId)).toMatchObject([
        { created_by_user_id: userId, name: DRAFT.name },
      ]);
      expect((await cardOf(card.proposalId))?.settle_state).toBe("due");
      expect(wired.ephemerals).toEqual(
        quiet
          ? [
              {
                userId: slackUserId,
                text: SLACK_NOTICE_MESSAGES.en.routineProposalStartedUnposted,
              },
            ]
          : [],
      );
    }
  });

  test("[보안] a guest is told only that they cannot view a hidden draft, and turns nothing on", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const card = await hiddenCard(stage);
    const wired = wiredProposalPresses(db, stage);
    wired.guestIs(userId);

    await wired.press(slackUserId, card.view);
    expect(await wired.results(1)).toEqual(["routine_proposal_view:refused"]);
    const window = wired.views.at(-1);
    expect(window).toMatchObject({
      blocks: [{ type: "section", text: { text: "You can't view this" } }],
    });
    expect(window).not.toHaveProperty("submit");
    expect(JSON.stringify(window)).not.toContain(DRAFT.name);
    await wired.press(slackUserId, card.press);
    expect(await wired.results(2)).toContain("proposal:refused");
    expect(await routinesOf(stage.workspaceId)).toEqual([]);
  });

  test("a window of a draft turned on since says so and starts no second one", async () => {
    const stage = await proposalPressStage(db);
    const { slackUserId } = await stage.member();
    const card = await hiddenCard(stage);
    const wired = wiredProposalPresses(db, stage);
    await wired.press(slackUserId, card.view);
    await wired.results(1);
    await wired.submit(slackUserId);
    await wired.results(2);
    await wired.submit(slackUserId);
    expect(await wired.results(3)).toContain("proposal:already_started");
    await wired.press(slackUserId, card.view);
    expect(await wired.results(4)).toContain(
      "routine_proposal_view:already_started",
    );
    expect(await routinesOf(stage.workspaceId)).toHaveLength(1);
  });
});

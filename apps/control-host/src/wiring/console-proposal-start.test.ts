import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import {
  type AuthorizationDecision,
  type AuthorizationRequest,
  SLACK_NOTICE_MESSAGES,
} from "@werft-ai/contracts";
import type { Database } from "@werft-ai/db";
import * as schema from "@werft-ai/db/schema";
import { SessionServiceError } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import {
  lookAroundCardStage,
  PROPOSAL_MESSAGE,
  type ProposalPressStage,
  proposalPressStage,
  proposalRow,
  START_POST_TS,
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

const allow = {
  outcome: "allow",
  reason_code: "role",
  effective_scopes: [],
} as unknown as AuthorizationDecision;

const deny = {
  outcome: "deny",
  reason_code: "credential_unbound",
  effective_scopes: [],
} as unknown as AuthorizationDecision;

const notFound = {
  outcome: "deny",
  reason_code: "not_found",
  effective_scopes: [],
} as unknown as AuthorizationDecision;

/** A policy that refuses a mention's judgment of the presser alone. */
const mentionRefused = (request: AuthorizationRequest) =>
  request.action === "session.submit" ? deny : allow;

const judgedAsMention = (asked: AuthorizationRequest[]) =>
  asked.filter((request) => request.action === "session.submit");

async function expireProposal(stage: ProposalPressStage) {
  await db.execute(sql`
    UPDATE task_proposals
    SET opened_at = now() - interval '2 days', expires_at = now() - interval '1 second'
    WHERE id = ${stage.proposalId}::uuid`);
}

// The console's [Start] as the API role wires it: the signed-in person's
// linked Slack account presses it through the starter a press in Slack
// reaches, so the judgment, the one start and the expiry are that press's.
describe("a proposal's [Start] pressed in the console", () => {
  test("a linked member's press goes through the Slack starter: judged as their mention, task.spawn, started once as theirs", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect(await wired.web(userId)).toEqual({
      result: "started",
      reason: null,
      session_id: wired.created[0]?.sessionId ?? "none",
    });

    const judged = judgedAsMention(wired.asked);
    expect(judged).toHaveLength(1);
    expect(judged[0]?.resource).toMatchObject({
      kind: "surface_binding",
      release_id: stage.releaseId,
    });
    expect(
      wired.asked.filter((request) => request.action === "task.spawn"),
    ).toHaveLength(1);
    expect(wired.created).toHaveLength(1);
    expect(wired.created[0]?.caller).toMatchObject({ actor: { userId } });
    expect(wired.created[0]?.input).toMatchObject({
      body: { message: PROPOSAL_MESSAGE },
    });
    const row = await proposalRow(db, stage.proposalId);
    expect(row?.state).toBe("started");
    expect(row?.started_by_user_id).toBe(userId);
    expect(row?.started_session_id).toBe(wired.created[0]?.sessionId ?? "");
    expect(wired.ephemerals).toEqual([]);
  });

  test("a console press after a Slack press opens nothing and answers already_started", async () => {
    const stage = await proposalPressStage(db);
    const slack = await stage.member();
    const web = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await wired.press(slack.slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:started"]);
    // Every press goes to the one session, whoever opened it.
    for (const presser of [web, slack]) {
      expect(await wired.web(presser.userId)).toEqual({
        result: "already_started",
        reason: null,
        session_id: wired.created[0]?.sessionId ?? "none",
      });
    }

    expect(wired.created).toHaveLength(1);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      slack.userId,
    );
  });

  test("of two people, the one who may not read the started session is not told there is one", async () => {
    const stage = await proposalPressStage(db);
    const starter = await stage.member();
    const outsider = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "session.read" &&
      request.subject.actor_user_id === outsider.userId
        ? notFound
        : allow,
    );

    expect(await wired.web(starter.userId)).toEqual({
      result: "started",
      reason: null,
      session_id: wired.created[0]?.sessionId ?? "none",
    });
    expect(await wired.web(outsider.userId)).toEqual({
      result: "already_started",
      reason: null,
    });
    const session = {
      kind: "session" as const,
      id: wired.created[0]?.sessionId ?? "none",
      owner_scope: stage.workspaceId,
    };
    expect(
      wired.unrecorded
        .filter((request) => request.action === "session.read")
        .map((request) => request.resource),
    ).toEqual([session, session]);
  });

  test("a start whose session is not open yet names none, and the next press names the one it opens", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.refuseNextSession(
      new SessionServiceError("BACKEND_UNAVAILABLE", "not now"),
    );

    expect(await wired.web(userId)).toEqual({
      result: "started",
      reason: null,
    });
    expect(wired.created).toEqual([]);

    expect(await wired.web(userId)).toEqual({
      result: "started",
      reason: null,
      session_id: wired.created[0]?.sessionId ?? "none",
    });
    expect(wired.created).toHaveLength(1);
  });

  test("a start whose session cannot be judged now stands, naming none", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) => {
      if (request.action === "session.read") throw new Error("store down");
      return allow;
    });

    expect(await wired.web(userId)).toEqual({
      result: "started",
      reason: null,
    });
    expect(wired.created).toHaveLength(1);
  });

  test("a Slack press after a console press opens nothing and is told it already started", async () => {
    const stage = await proposalPressStage(db);
    const web = await stage.member();
    const slack = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect((await wired.web(web.userId)).result).toBe("started");
    await wired.press(slack.slackUserId);
    expect(await wired.results(1)).toEqual(["proposal:already_started"]);

    expect(wired.created).toHaveLength(1);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      web.userId,
    );
    expect(wired.ephemerals).toEqual([
      {
        userId: slack.slackUserId,
        text: SLACK_NOTICE_MESSAGES.en.proposalAlreadyStarted,
      },
    ]);
  });

  test("a member a mention of theirs would refuse starts nothing: refused, told in Slack, the proposal open", async () => {
    const stage = await proposalPressStage(db);
    const { userId, slackUserId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, mentionRefused);

    expect(await wired.web(userId)).toEqual({
      result: "refused",
      reason: null,
    });

    expect(judgedAsMention(wired.asked)).toHaveLength(1);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    expect(wired.ephemerals).toEqual([
      { userId: slackUserId, text: SLACK_NOTICE_MESSAGES.en.taskNoRight },
    ]);
  });

  test("a line Slack will not take (no response_url, the presser out of the channel) is logged and the console still gets its result", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, mentionRefused);
    wired.refuseEphemerals(new Error("user_not_in_channel"));

    expect(await wired.web(userId)).toEqual({
      result: "refused",
      reason: null,
    });

    expect(wired.ephemerals).toEqual([]);
    const warned = wired.warnings();
    expect(warned).toHaveLength(1);
    expect(warned[0]?.message).toEndWith(
      "proposal line not sent to its presser",
    );
    expect(warned[0]?.fields).toMatchObject({
      proposal_id: stage.proposalId,
      error: "Error",
    });
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a past-time proposal does not start: expired, no task", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    await expireProposal(stage);

    expect(await wired.web(userId)).toEqual({
      result: "expired",
      reason: null,
    });
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.started_by_user_id).toBe(
      null,
    );
  });

  test.each([
    ["no Slack link", null],
    ["a link in another team", { team: "T0OTHER" }],
    ["a stale link", { status: "stale" as const }],
  ])(
    "a person with %s presses nothing: refused as unlinked, nothing judged",
    async (_name, link) => {
      const stage = await proposalPressStage(db);
      const { userId } = await stage.member(link);
      const wired = wiredProposalPresses(db, stage);

      expect(await wired.web(userId)).toEqual({
        result: "refused",
        reason: "unlinked",
      });

      expect(judgedAsMention(wired.asked)).toEqual([]);
      expect(wired.created).toEqual([]);
      expect(wired.ephemerals).toEqual([]);
      expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
    },
  );

  test("a person whose only link in the team is GitHub's presses nothing: refused as unlinked, nothing judged", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member({ provider: "github" });
    const wired = wiredProposalPresses(db, stage);

    expect(await wired.web(userId)).toEqual({
      result: "refused",
      reason: "unlinked",
    });

    expect(judgedAsMention(wired.asked)).toEqual([]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a proposal whose install has no app of the agent's starts nothing: unavailable, logged, nothing judged", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    await db.execute(sql`
      UPDATE slack_apps SET app_id = ${`A${randomUUID().slice(0, 8).toUpperCase()}`}
      WHERE agent_id = ${stage.agentId}::uuid`);

    expect(await wired.web(userId)).toEqual({
      result: "unavailable",
      reason: null,
    });

    expect(judgedAsMention(wired.asked)).toEqual([]);
    expect(wired.created).toEqual([]);
    expect(wired.infos().map((record) => record.fields?.reason)).toContain(
      "no_app",
    );
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a person signed in to another workspace that holds an agent of the same id presses nothing: 404", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const elsewhere = randomUUID();
    const wired = wiredProposalPresses(db, stage);
    wired.agentAlsoIn(elsewhere);

    await expect(
      wired.web(userId, stage.proposalId, elsewhere),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
    expect(judgedAsMention(wired.asked)).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a proposal the agent does not have answers 404, nothing pressed", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await expect(wired.web(userId, randomUUID())).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(judgedAsMention(wired.asked)).toEqual([]);
  });

  test("a proposal of an archived agent presses nothing: 404, the open proposal left as it was", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);
    wired.agentArchived();

    await expect(wired.web(userId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(judgedAsMention(wired.asked)).toEqual([]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a person outside the agent presses nothing: 404, judged on agent.read of the agent", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "agent.read" ? notFound : allow,
    );

    await expect(wired.web(userId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      wired.asked
        .filter((request) => request.action === "agent.read")
        .map((request) => request.resource),
    ).toEqual([
      { kind: "agent", id: stage.agentId, owner_scope: stage.workspaceId },
    ]);
    expect(judgedAsMention(wired.asked)).toEqual([]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a managing team's member who is no manager of the agent gets past the console's gate and starts it", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "conversation_turn.read" ? deny : allow,
    );

    expect(await wired.web(userId)).toEqual({
      result: "started",
      reason: null,
      session_id: wired.created[0]?.sessionId ?? "none",
    });
    expect(wired.created).toHaveLength(1);
  });

  test("a member inside the agent who may not view the proposal's conversation presses nothing: 404, the decision recorded", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "conversation.view" ? notFound : allow,
    );

    const refused = await wired.web(userId).then(
      () => null,
      (error: unknown) => error,
    );
    expect(refused).toBeInstanceOf(SessionServiceError);
    expect(refused).toMatchObject({ code: "NOT_FOUND" });
    const viewed = wired.asked.filter(
      (request) => request.action === "conversation.view",
    );
    expect(viewed.map((request) => request.resource)).toEqual([
      {
        kind: "conversation",
        id: stage.conversationId,
        owner_scope: stage.workspaceId,
      },
    ]);
    expect(wired.unrecorded).toEqual([]);
    expect(judgedAsMention(wired.asked)).toEqual([]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a look-around run's card starts from the console as from Slack: once, as the presser's, under a post of its own", async () => {
    const stage = await lookAroundCardStage(
      db,
      await proposalPressStage(db),
      "listed",
    );
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    expect(await wired.web(userId)).toEqual({
      result: "started",
      reason: null,
      session_id: wired.created[0]?.sessionId ?? "none",
    });
    expect(wired.posts).toHaveLength(1);
    expect(wired.created).toHaveLength(1);
    expect(await proposalRow(db, stage.proposalId)).toMatchObject({
      state: "started",
      started_by_user_id: userId,
      started_session_id: wired.created[0]?.sessionId ?? "none",
      start_post_ts: START_POST_TS,
    });
  });

  test("a look-around run's card is judged on its channel's conversation: one who may not view it presses nothing, 404", async () => {
    const stage = await lookAroundCardStage(
      db,
      await proposalPressStage(db),
      "alone",
    );
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage, (request) =>
      request.action === "conversation.view" ? notFound : allow,
    );

    await expect(wired.web(userId)).rejects.toMatchObject({
      code: "NOT_FOUND",
    });
    expect(
      wired.asked
        .filter((request) => request.action === "conversation.view")
        .map((request) => request.resource.id),
    ).toEqual([stage.conversationId]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });

  test("a key presses nothing, though its maker may: 403, nothing judged", async () => {
    const stage = await proposalPressStage(db);
    const { userId } = await stage.member();
    const wired = wiredProposalPresses(db, stage);

    await expect(
      wired.web(userId, stage.proposalId, stage.workspaceId, "api_key"),
    ).rejects.toMatchObject({
      code: "FORBIDDEN",
      details: { reason_code: "role" },
    });
    expect(wired.asked).toEqual([]);
    expect(wired.created).toEqual([]);
    expect((await proposalRow(db, stage.proposalId))?.state).toBe("open");
  });
});

import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  ConversationTopicId,
  ConversationTurnId,
  TaskProposalId,
} from "@werft-ai/contracts";
import {
  type ConversationViewer,
  InvalidCursorError,
} from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq, sql } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { joinFixtureTeam } from "../testing/fixture-team.ts";
import { makeFixtureRelease } from "../testing/spec-pins.ts";
import { createPostgresConversationStore } from "./conversation-store.ts";
import { createPostgresTaskProposalStore } from "./task-proposals.ts";

const TEAM = "T0LIST";
const CHANNEL = "C0LIST";
const DAY_MS = 24 * 60 * 60 * 1000;
const draft = {
  goal: "Bump the lodash fix\nand open a pull request",
  doneWhen: "A pull request is open",
  repository: null,
};

let client: PGlite;
let db: Database;
const store = () => createPostgresTaskProposalStore(db);

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

let threads = 0;

/**
 * A workspace with one published agent, whose team's plain members are inside
 * it and administer none of it.
 */
async function world() {
  const workspaceId = randomUUID();
  const releaseId = await makeFixtureRelease(db, { workspaceId });
  const [agent] = await db
    .select({ id: schema.agentReleases.agentId })
    .from(schema.agentReleases)
    .where(eq(schema.agentReleases.id, releaseId));
  if (agent === undefined) throw new Error("no agent");
  const conversations = createPostgresConversationStore(db);
  const conversation = await conversations.findOrCreateConversation({
    kind: "channel",
    workspaceId,
    agentId: agent.id,
    teamId: TEAM,
    channelId: CHANNEL,
  });

  /** A live member of the workspace with `role`, on the managing team when `team`. */
  async function person(
    role: "member" | "owner" = "member",
    team = false,
  ): Promise<string> {
    const userId = randomUUID();
    await db.insert(schema.users).values({
      id: userId,
      email: `${userId}@example.invalid`,
      displayName: "person",
    });
    await db.insert(schema.memberships).values({ workspaceId, userId, role });
    if (team) await joinFixtureTeam(db, workspaceId, userId, "member");
    return userId;
  }

  /** An open proposal of the agent's own turn, in a thread of its own. */
  async function propose(): Promise<{
    proposalId: TaskProposalId;
    threadTs: string;
    turnId: ConversationTurnId;
  }> {
    threads += 1;
    const threadTs = `${1700000000 + threads}.000100`;
    const topic = await conversations.findOrCreateThreadTopic(conversation.id, {
      teamId: TEAM,
      channelId: CHANNEL,
      threadTs,
    });
    const turnId = randomUUID() as ConversationTurnId;
    await db.execute(sql`
      INSERT INTO conversation_turns (id, workspace_id, agent_id,
        conversation_id, topic_id, origin, state, requester_kind,
        requester_id, decision, answer_text, decision_reason, ended_at)
      VALUES (${turnId}::uuid, ${workspaceId}::uuid, ${agent?.id}::uuid,
        ${conversation.id}::uuid, ${topic.id}::uuid, 'm2', 'decided', 'agent',
        ${agent?.id}, 'propose_task', 'Shall I bump lodash?',
        'An advisory names the version', now())`);
    const proposalId = randomUUID() as TaskProposalId;
    const opened = await store().openAtomic({
      proposalId,
      workspaceId,
      agentId: agent?.id ?? "",
      conversationId: conversation.id,
      topicId: topic.id as ConversationTopicId,
      turnId,
      sourceTs: `${1700000000 + threads}.000200`,
      draft,
      openForMs: DAY_MS,
      skip: () => null,
    });
    if (opened.outcome !== "opened") throw new Error(opened.outcome);
    return { proposalId, threadTs, turnId };
  }

  /** Someone in the channel, unless a case takes it away. */
  const viewerOf = (userId: string, presentIn: string[] = [conversation.id]) =>
    ({ userId, agentIds: [agent.id], presentIn }) as const;

  const list = (
    userId: string,
    cursor?: string,
    limit = 50,
    viewer: ConversationViewer = viewerOf(userId),
  ) =>
    store().openPage({
      workspaceId,
      userId,
      viewer,
      ...(cursor === undefined ? {} : { cursor }),
      limit,
    });

  const skip = (
    userId: string,
    proposalId: TaskProposalId,
    viewer: ConversationViewer = viewerOf(userId),
  ) => store().skip({ workspaceId, userId, viewer, proposalId });

  return {
    workspaceId,
    agentId: agent.id,
    conversationId: conversation.id,
    person,
    propose,
    viewerOf,
    list,
    skip,
  };
}

async function skipRows(where: { proposalId?: string; workspaceId?: string }) {
  const result = await client.query<{
    user_id: string;
    skipped_at: string;
  }>(
    `SELECT user_id, skipped_at::text AS skipped_at FROM task_proposal_skips
     WHERE ($1::uuid IS NULL OR proposal_id = $1::uuid)
       AND ($2::uuid IS NULL OR workspace_id = $2::uuid)
     ORDER BY user_id`,
    [where.proposalId ?? null, where.workspaceId ?? null],
  );
  return result.rows;
}

const ids = (page: { items: { proposalId: string }[] }) =>
  page.items.map((item) => item.proposalId);

describe("open task proposals across agents", () => {
  test("a managing team's member who administers nothing lists the agent's open proposal, with what it says", async () => {
    const w = await world();
    const { proposalId, threadTs, turnId } = await w.propose();
    const elsewhere = await (await world()).propose();
    await db.execute(sql`
      INSERT INTO conversation_turn_repository_reads
        (turn_id, repository, kind, path, number, commit_sha, read_at)
      VALUES (${turnId}::uuid, 'acme/web', 'pull_request', NULL, 7, NULL,
        '2026-11-24T00:00:05Z'),
        (${elsewhere.turnId}::uuid, 'other/repo', 'pull_request', NULL, 8,
        NULL, '2026-11-24T00:00:06Z')`);
    const member = await w.person("member", true);

    const page = await w.list(member);

    expect(page.nextCursor).toBe(null);
    expect(page.items).toHaveLength(1);
    const [item] = page.items;
    expect(item?.expiresAt.getTime()).toBe(
      (item?.openedAt.getTime() ?? 0) + DAY_MS,
    );
    expect({ ...item, openedAt: null, expiresAt: null }).toEqual({
      proposalId,
      agentId: w.agentId,
      agentName: "fixture agent",
      routine: null,
      conversationId: w.conversationId,
      openedAt: null,
      expiresAt: null,
      draft: {
        goal: "Bump the lodash fix\nand open a pull request",
        doneWhen: "A pull request is open",
        repository: null,
      },
      words: "Shall I bump lodash?",
      reason: "An advisory names the version",
      repositoryReads: [
        {
          kind: "pull_request",
          repository: "acme/web",
          path: null,
          number: 7,
          commit: null,
          read_at: "2026-11-24T00:00:05.000Z",
        },
      ],
      thread: { teamId: "T0LIST", channelId: "C0LIST", threadTs },
      lookedAt: [],
      unpostedReason: null,
    });
  });

  test("a workspace owner off the managing team lists it", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const admin = await w.person("owner");

    expect(ids(await w.list(admin))).toEqual([proposalId]);
  });

  test("one of the agent's own managers off the managing team lists it", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const own = await w.person("member");
    await db.insert(schema.agentAdmins).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      userId: own,
    });

    expect(ids(await w.list(own))).toEqual([proposalId]);
  });

  test("a member outside the agent lists nothing", async () => {
    const w = await world();
    await w.propose();
    const outsider = await w.person("member");

    expect(await w.list(outsider)).toEqual({ items: [], nextCursor: null });
  });

  test("a member removed from the managing team lists nothing", async () => {
    const w = await world();
    await w.propose();
    const member = await w.person("member", true);
    // Someone else stays on the team, which never goes empty.
    await w.person("member", true);
    await db.execute(sql`
      UPDATE member_team_members SET removed_at = now()
      WHERE user_id = ${member}::uuid`);

    expect(await w.list(member)).toEqual({ items: [], nextCursor: null });
  });

  test("one in a channel the reader may not see is no line of the list nor theirs to skip, their agent's manager or not; its agent is still asked about", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const admin = await w.person("owner");
    const member = await w.person("member", true);
    for (const userId of [admin, member]) {
      const away = w.viewerOf(userId, []);
      expect(await w.list(userId, undefined, 1, away)).toEqual({
        items: [],
        nextCursor: null,
      });
      expect(await w.skip(userId, proposalId, away)).toBe(false);
      expect(await skipRows({ proposalId })).toEqual([]);
      expect(ids(await w.list(userId))).toEqual([proposalId]);
      expect(
        await store().openAgentIds({ workspaceId: w.workspaceId, userId }),
      ).toEqual([w.agentId]);
    }
    expect(
      await store().openAgentIds({
        workspaceId: w.workspaceId,
        userId: await w.person("member"),
      }),
    ).toEqual([]);
    // An owner from before workspaces has no id of that shape.
    const userId = await w.person("owner");
    expect(
      await store().openAgentIds({ workspaceId: "local", userId }),
    ).toEqual([]);
    expect(
      await store().openAgentIds({
        workspaceId: w.workspaceId,
        userId: "local",
      }),
    ).toEqual([]);
  });

  test("[보안] one of a turn that holds what a package update closed to guests says is no guest's to list or skip; one told of other work is", async () => {
    const w = await world();
    const userId = await w.person("owner");
    const member = w.viewerOf(userId);
    const guest = {
      ...member,
      guest: { publicIn: [w.conversationId], dms: true },
    };
    const [update, other] = [await w.propose(), await w.propose()];
    for (const [{ turnId }, ofUpdate] of [
      [update, true],
      [other, false],
    ] as const) {
      await db
        .insert(schema.agentWorkReads)
        .values({ turnId, workId: randomUUID(), channelIds: [], ofUpdate });
    }
    const list = async (viewer: ConversationViewer) =>
      ids(await w.list(userId, undefined, 10, viewer));
    expect(await list(member)).toEqual([update.proposalId, other.proposalId]);
    expect(await list(guest)).toEqual([other.proposalId]);
    expect(await w.skip(userId, update.proposalId, guest)).toBe(false);
    expect(await w.skip(userId, update.proposalId, member)).toBe(true);
  });

  test("another workspace's proposals are never listed", async () => {
    const here = await world();
    const there = await world();
    const mine = await here.propose();
    await there.propose();
    const admin = await here.person("owner");

    expect(ids(await here.list(admin))).toEqual([mine.proposalId]);
    expect(
      await store().openPage({
        workspaceId: there.workspaceId,
        userId: admin,
        viewer: { ...there.viewerOf(admin), agentIds: [there.agentId] },
        limit: 50,
      }),
    ).toEqual({ items: [], nextCursor: null });
  });

  test("a started, withdrawn, expired or past-expiry proposal is not listed", async () => {
    const w = await world();
    const open = await w.propose();
    const started = await w.propose();
    const withdrawn = await w.propose();
    const expired = await w.propose();
    const pastExpiry = await w.propose();
    const member = await w.person("member", true);
    await db.execute(sql`
      UPDATE task_proposals SET state = 'started', started_at = now(),
        started_by_user_id = ${member}::uuid
      WHERE id = ${started.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET state = 'withdrawn', ended_at = now(),
        withdrawn_reason = 'thread_work'
      WHERE id = ${withdrawn.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET state = 'expired', ended_at = now()
      WHERE id = ${expired.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET opened_at = now() - interval '2 days',
        expires_at = now() - interval '1 second'
      WHERE id = ${pastExpiry.proposalId}::uuid`);

    expect(ids(await w.list(member))).toEqual([open.proposalId]);
  });

  test("an archived agent's open proposal is not listed, to an owner either", async () => {
    const w = await world();
    await w.propose();
    const member = await w.person("member", true);
    const admin = await w.person("owner");
    await db.execute(sql`
      UPDATE agents SET status = 'archived', deleted_at = now(),
        deleted_by = ${admin}::uuid
      WHERE id = ${w.agentId}::uuid`);

    expect(await w.list(member)).toEqual({ items: [], nextCursor: null });
    expect(await w.list(admin)).toEqual({ items: [], nextCursor: null });
  });

  test("a page holds the oldest opened first, and its cursor reads on from there", async () => {
    const w = await world();
    const first = await w.propose();
    const second = await w.propose();
    const third = await w.propose();
    await db.execute(sql`
      UPDATE task_proposals SET opened_at = now() - interval '3 hours'
      WHERE id = ${third.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET opened_at = now() - interval '2 hours'
      WHERE id = ${first.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET opened_at = now() - interval '1 hour'
      WHERE id = ${second.proposalId}::uuid`);
    const member = await w.person("member", true);

    const one = await w.list(member, undefined, 2);
    expect(ids(one)).toEqual([third.proposalId, first.proposalId]);
    expect(one.nextCursor).not.toBe(null);
    const two = await w.list(member, one.nextCursor ?? undefined, 2);
    expect(ids(two)).toEqual([second.proposalId]);
    expect(two.nextCursor).toBe(null);
  });

  test("narrowed to one agent, it lists that agent's proposals and none of another's", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const admin = await w.person("owner");
    const page = (agentId: string) =>
      store().openPage({
        workspaceId: w.workspaceId,
        userId: admin,
        viewer: w.viewerOf(admin),
        agentId,
        limit: 50,
      });

    expect(ids(await page(w.agentId))).toEqual([proposalId]);
    expect(await page(randomUUID())).toEqual({ items: [], nextCursor: null });
    expect(await page("not-an-agent")).toEqual({
      items: [],
      nextCursor: null,
    });
  });

  test("a cursor that does not decode is refused as one", async () => {
    const w = await world();
    const member = await w.person("member", true);

    await expect(w.list(member, "nope")).rejects.toBeInstanceOf(
      InvalidCursorError,
    );
  });
});

describe("skipping an open task proposal in one's own list", () => {
  test("drops it from the skipper's list alone; another team member and the proposal keep it", async () => {
    const w = await world();
    const skipped = await w.propose();
    const kept = await w.propose();
    const skipper = await w.person("member", true);
    const other = await w.person("member", true);

    expect(await w.skip(skipper, skipped.proposalId)).toBe(true);

    expect(ids(await w.list(skipper))).toEqual([kept.proposalId]);
    expect(ids(await w.list(other))).toEqual([
      skipped.proposalId,
      kept.proposalId,
    ]);
    const proposal = await client.query<{ state: string }>(
      "SELECT state FROM task_proposals WHERE id = $1",
      [skipped.proposalId],
    );
    expect(proposal.rows).toEqual([{ state: "open" }]);
  });

  test("one who cannot see it in their list is refused and nothing is written", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const outsider = await w.person("member");

    expect(await w.skip(outsider, proposalId)).toBe(false);
    expect(await skipRows({ proposalId })).toEqual([]);
  });

  test("an agent's own manager and a workspace owner off the team may skip it", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const own = await w.person("member");
    await db.insert(schema.agentAdmins).values({
      workspaceId: w.workspaceId,
      agentId: w.agentId,
      userId: own,
    });
    const admin = await w.person("owner");

    expect(await w.skip(own, proposalId)).toBe(true);
    expect(await w.skip(admin, proposalId)).toBe(true);
    expect((await skipRows({ proposalId })).map((row) => row.user_id)).toEqual(
      [own, admin].sort(),
    );
  });

  test("a started, expired or past-expiry proposal, or a deleted agent's, is refused", async () => {
    const w = await world();
    const started = await w.propose();
    const expired = await w.propose();
    const pastExpiry = await w.propose();
    const member = await w.person("member", true);
    await db.execute(sql`
      UPDATE task_proposals SET state = 'started', started_at = now(),
        started_by_user_id = ${member}::uuid
      WHERE id = ${started.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET state = 'expired', ended_at = now()
      WHERE id = ${expired.proposalId}::uuid`);
    await db.execute(sql`
      UPDATE task_proposals SET opened_at = now() - interval '2 days',
        expires_at = now() - interval '1 second'
      WHERE id = ${pastExpiry.proposalId}::uuid`);

    expect(await w.skip(member, started.proposalId)).toBe(false);
    expect(await w.skip(member, expired.proposalId)).toBe(false);
    expect(await w.skip(member, pastExpiry.proposalId)).toBe(false);

    const live = await w.propose();
    await db.execute(sql`
      UPDATE agents SET status = 'archived', deleted_at = now(),
        deleted_by = ${member}::uuid
      WHERE id = ${w.agentId}::uuid`);
    expect(await w.skip(member, live.proposalId)).toBe(false);
    expect(await skipRows({ workspaceId: w.workspaceId })).toEqual([]);
  });

  test("skipping twice keeps one line, from the first time", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const member = await w.person("member", true);

    expect(await w.skip(member, proposalId)).toBe(true);
    const [first] = await skipRows({ proposalId });
    // The database clock reads to the millisecond.
    await Bun.sleep(20);
    expect(await w.skip(member, proposalId)).toBe(true);

    expect(await skipRows({ proposalId })).toEqual([
      { user_id: member, skipped_at: first?.skipped_at ?? "" },
    ]);
  });

  test("the line goes with its proposal", async () => {
    const w = await world();
    const { proposalId } = await w.propose();
    const member = await w.person("member", true);
    expect(await w.skip(member, proposalId)).toBe(true);

    await db.execute(sql`
      DELETE FROM task_proposals WHERE id = ${proposalId}::uuid`);

    expect(await skipRows({ proposalId })).toEqual([]);
  });

  test("another workspace's proposal is refused, writing nothing", async () => {
    const here = await world();
    const there = await world();
    const theirs = await there.propose();
    const admin = await here.person("owner");

    expect(await here.skip(admin, theirs.proposalId)).toBe(false);
    expect(await skipRows({ workspaceId: here.workspaceId })).toEqual([]);
    expect(await skipRows({ workspaceId: there.workspaceId })).toEqual([]);
  });
});

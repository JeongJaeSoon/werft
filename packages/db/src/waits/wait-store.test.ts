import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomBytes, randomUUID } from "node:crypto";
import type { PGlite } from "@electric-sql/pglite";
import type {
  AgentId,
  ConversationTopicId,
  ConversationTurnId,
  SessionId,
  WaitId,
  WorkspaceId,
} from "@werft-ai/contracts";
import {
  WAIT_END_REASON_VALUES,
  WAIT_HELD_REASON_VALUES,
  WAIT_STATE_VALUES,
  WAIT_TARGET_KIND_VALUES,
} from "@werft-ai/contracts";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { fixtureAgent } from "../testing/fixture-agent.ts";
import { fixtureTeam } from "../testing/fixture-team.ts";
import {
  type FollowUpWorld,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import { TIME_WAIT_NAMES } from "./schema.ts";
import {
  armWait,
  cancelWait,
  getWait,
  listOpenWaitsOfPlace,
  moveWait,
  type WaitArmInput,
} from "./wait-store.ts";

const NOW = new Date("2026-12-18T00:00:00.000Z");
const MENTION_TS = "1700000000.000100";
const MINUTE = 60_000;
const DAY = 86_400_000;
const later = (ms: number) => new Date(NOW.getTime() + ms);

type World = {
  workspaceId: WorkspaceId;
  agentId: AgentId;
  sessionId: SessionId;
  topicId: ConversationTopicId;
  armedTurnId: ConversationTurnId;
};

async function worldOf(db: Database, base: FollowUpWorld): Promise<World> {
  const topicId = await followUpThread(db, base, "1700000000.000100");
  const armedTurnId = await followUpTurn(db, base, topicId);
  const { sessionId } = await newPartitionedSession(db, "waits");
  return {
    workspaceId: base.workspaceId as WorkspaceId,
    agentId: base.agentId as AgentId,
    sessionId: sessionId as SessionId,
    topicId,
    armedTurnId,
  };
}

/** What constraint a write met: its name, "accepted" or the error text. */
async function outcome(work: Promise<unknown>): Promise<string> {
  try {
    await work;
    return "accepted";
  } catch (error) {
    const text = [error, (error as { cause?: unknown }).cause]
      .map((e) => (e instanceof Error ? e.message : ""))
      .join(" ");
    return /constraint "([^"]+)"/.exec(text)?.[1] ?? text;
  }
}

describe("agent waits", () => {
  let client: PGlite;
  let db: Database;
  let base: FollowUpWorld;
  let world: World;
  let other: World;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    base = await followUpWorld(db);
    world = await worldOf(db, base);
    other = await worldOf(db, await followUpWorld(db));
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const asker = randomUUID();

  const topicPlace = () => ({
    topicId: world.topicId,
    armedTurnId: world.armedTurnId,
    sourceTs: MENTION_TS,
  });

  const arm = (overrides: Partial<WaitArmInput> = {}): WaitArmInput => ({
    id: randomUUID() as WaitId,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    place: { sessionId: world.sessionId, armedTurnSequence: 3 },
    target: {
      kind: "pr_checks",
      repositoryId: "acme/api",
      pullRequestNumber: 412,
    },
    baseline: { last_review: 7 },
    note: "fix what the checks say",
    askedBy: { kind: "user", id: asker },
    expiresAt: later(7 * DAY),
    byWokenTurn: false,
    nextCheckAt: later(5 * MINUTE),
    now: NOW,
    ...overrides,
  });

  const armed = async (overrides: Partial<WaitArmInput> = {}) => {
    const record = await armWait(db, arm(overrides));
    if (record === null) throw new Error("wait was not armed");
    return record;
  };

  const countRows = async () =>
    (await db.select().from(schema.agentWaits)).length;

  describe("arming", () => {
    test("a session's wait on a pull request's checks is a row waiting from its start", async () => {
      const input = arm();
      expect(await armWait(db, input)).toEqual({
        id: input.id,
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        place: { sessionId: world.sessionId, armedTurnSequence: 3 },
        target: {
          kind: "pr_checks",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
        baseline: { last_review: 7 },
        note: "fix what the checks say",
        followsReviews: false,
        state: "waiting",
        askedBy: { kind: "user", id: asker },
        toldAt: null,
        failureShapes: [],
        heldReason: null,
        heldAt: null,
        expiresAt: new Date("2026-12-25T00:00:00.000Z"),
        wakeCount: 0,
        wokenAt: null,
        nextCheckAt: new Date("2026-12-18T00:05:00.000Z"),
        authorCheckAt: null,
        authorChecks: 0,
        createdAt: NOW,
        endedAt: null,
        endReason: null,
        rearmedFrom: null,
        askerRoot: null,
      });
    });

    test("a topic's wait on a Slack thread's reply names the turn that armed it", async () => {
      const record = await armed({
        place: topicPlace(),
        target: { kind: "slack_reply", slackThreadKey: "A1:C1:1700000000.1" },
        askedBy: { kind: "slack_user", id: "U0ASKER" },
      });
      expect(record.place).toEqual(topicPlace());
      expect(record.target).toEqual({
        kind: "slack_reply",
        slackThreadKey: "A1:C1:1700000000.1",
      });
      expect(record.askedBy).toEqual({ kind: "slack_user", id: "U0ASKER" });
    });

    test("two callers arming the same place and pull request at once leave one row", async () => {
      const [first, second] = await Promise.all([
        armWait(db, arm({ note: "first" })),
        armWait(db, arm({ note: "second" })),
      ]);
      expect(await countRows()).toBe(1);
      expect(first?.id).toBe(second?.id as WaitId);
    });

    test("two callers arming the same topic and thread at once leave one row", async () => {
      const topic = {
        place: topicPlace(),
        target: {
          kind: "slack_reply" as const,
          slackThreadKey: "A1:C1:1700000000.1",
        },
      };
      const [first, second] = await Promise.all([
        armWait(db, arm({ ...topic, note: "first" })),
        armWait(db, arm({ ...topic, note: "second" })),
      ]);
      expect(await countRows()).toBe(1);
      expect(first?.id).toBe(second?.id as WaitId);
    });

    test("arming again changes the open row instead of adding one, and puts it back to waiting", async () => {
      const first = await armed({ note: "first" });
      await moveWait(db, world.workspaceId, first.id, {
        to: "waking",
        now: later(MINUTE),
      });
      const again = await armed({
        note: "second",
        baseline: { last_review: 9 },
        nextCheckAt: later(10 * MINUTE),
      });
      expect(again).toMatchObject({
        id: first.id,
        state: "waiting",
        note: "second",
        baseline: { last_review: 9 },
        nextCheckAt: new Date("2026-12-18T00:10:00.000Z"),
        wakeCount: 1,
      });
      expect(await countRows()).toBe(1);
    });

    test("a wait on a push, as an earlier version left it, is one row by the push's branch", async () => {
      const onPush = (branch: string, intentId: string = randomUUID()) => ({
        target: {
          kind: "pr_checks" as const,
          repositoryId: "acme/api",
          pullRequestNumber: null,
          push: { intentId, branch },
        },
      });
      const first = await armed({ ...onPush("agent/one"), note: "first" });
      const second = onPush("agent/one");
      const again = await armed({ ...second, note: "second" });
      expect(again).toMatchObject({
        id: first.id,
        note: "second",
        target: second.target,
      });
      expect(await countRows()).toBe(1);
      const other = await armed(onPush("agent/two"));
      expect(other.id).not.toBe(first.id);
      expect(await countRows()).toBe(2);
    });

    test("a turn a person started takes a new end date and asker; a woken turn keeps both", async () => {
      const first = await armed();
      const person = randomUUID();
      const byPerson = await armed({
        askedBy: { kind: "user", id: person },
        expiresAt: later(14 * DAY),
      });
      expect(byPerson.id).toBe(first.id);
      expect(byPerson.expiresAt).toEqual(new Date("2027-01-01T00:00:00.000Z"));
      expect(byPerson.askedBy).toEqual({ kind: "user", id: person });

      const byWoken = await armed({
        askedBy: { kind: "user", id: randomUUID() },
        expiresAt: later(60 * DAY),
        byWokenTurn: true,
      });
      expect(byWoken.expiresAt).toEqual(new Date("2027-01-01T00:00:00.000Z"));
      expect(byWoken.askedBy).toEqual({ kind: "user", id: person });
    });

    test("another kind of wait, another pull request, or another place is another row", async () => {
      await armed();
      await armed({
        target: {
          kind: "pr_review",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
      });
      await armed({
        target: {
          kind: "pr_checks",
          repositoryId: "acme/api",
          pullRequestNumber: 413,
        },
      });
      await armed({
        place: topicPlace(),
      });
      expect(await countRows()).toBe(4);
    });

    test("an ended wait does not stand in the way of arming the same place and target", async () => {
      const first = await armed();
      await cancelWait(db, world.workspaceId, first.id, "person", NOW);
      const second = await armed();
      expect(second.id).not.toBe(first.id);
      expect(await countRows()).toBe(2);
    });

    test("an ended wait on a thread does not stand in the way of arming it again", async () => {
      const thread = {
        target: {
          kind: "slack_reply" as const,
          slackThreadKey: "A1:C1:1700000000.1",
        },
      };
      const first = await armed(thread);
      await cancelWait(db, world.workspaceId, first.id, "person", NOW);
      const second = await armed(thread);
      expect(second.id).not.toBe(first.id);
      expect(await countRows()).toBe(2);
    });

    test("arming a topic's wait from a later turn moves it to that turn, so it outlives the earlier one", async () => {
      const first = await armed({
        place: topicPlace(),
      });
      const turnId = await followUpTurn(db, base, world.topicId);
      await armed({
        place: { ...topicPlace(), armedTurnId: turnId },
      });
      await db
        .delete(schema.conversationTurns)
        .where(eq(schema.conversationTurns.id, world.armedTurnId));
      expect(await getWait(db, world.workspaceId, first.id)).toMatchObject({
        place: { ...topicPlace(), armedTurnId: turnId },
      });
    });

    test("arming again takes the kind of the person who asks, and a woken turn keeps it", async () => {
      await armed();
      const bySlack = await armed({
        askedBy: { kind: "slack_user", id: "U0ASKER" },
      });
      expect(bySlack.askedBy).toEqual({ kind: "slack_user", id: "U0ASKER" });
      const byWoken = await armed({
        askedBy: { kind: "user", id: asker },
        byWokenTurn: true,
      });
      expect(byWoken.askedBy).toEqual({ kind: "slack_user", id: "U0ASKER" });
    });

    test("arming a held wait again puts it back to waiting and keeps why it was held", async () => {
      const wait = await armed();
      await moveWait(db, world.workspaceId, wait.id, {
        to: "held",
        reason: "budget",
        now: later(MINUTE),
        nextCheckAt: null,
      });
      expect(await armed()).toMatchObject({
        id: wait.id,
        state: "waiting",
        heldReason: "budget",
        heldAt: later(MINUTE),
      });
    });

    test("a place that is another workspace's is refused and its row is left as it was", async () => {
      const theirs = await armed({ note: "theirs" });
      const refused = await armWait(
        db,
        arm({
          workspaceId: other.workspaceId,
          agentId: other.agentId,
          note: "mine",
        }),
      );
      expect(refused).toBeNull();
      expect(await getWait(db, world.workspaceId, theirs.id)).toMatchObject({
        note: "theirs",
        workspaceId: world.workspaceId,
      });
    });
  });

  describe("reading", () => {
    test("a wait is read in its own workspace only", async () => {
      const mine = await armed();
      expect((await getWait(db, world.workspaceId, mine.id))?.id).toBe(mine.id);
      expect(await getWait(db, other.workspaceId, mine.id)).toBeNull();
    });

    test("the open waits of a place are those of the workspace, oldest first, without the ended", async () => {
      const first = await armed({ now: NOW });
      const second = await armed({
        target: {
          kind: "pr_merged",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
        now: later(MINUTE),
        expiresAt: later(2 * DAY),
      });
      const ended = await armed({
        target: {
          kind: "pr_review",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
      });
      await cancelWait(db, world.workspaceId, ended.id, "agent", later(MINUTE));
      const place = { sessionId: world.sessionId };
      expect(
        (await listOpenWaitsOfPlace(db, world.workspaceId, place)).map(
          (wait) => wait.id,
        ),
      ).toEqual([first.id, second.id]);
      expect(await listOpenWaitsOfPlace(db, other.workspaceId, place)).toEqual(
        [],
      );
    });

    test("waits of one workspace are read, listed and moved one by one, each place its own", async () => {
      const { sessionId } = await newPartitionedSession(db, "waits-second");
      const places = [
        { sessionId: world.sessionId, armedTurnSequence: 1 },
        { sessionId: sessionId as SessionId, armedTurnSequence: 1 },
        topicPlace(),
      ];
      const waits = [];
      for (const place of places) waits.push(await armed({ place }));
      const [first, second, third] = waits.map((wait) => wait.id) as [
        WaitId,
        WaitId,
        WaitId,
      ];

      for (const [index, place] of places.entries()) {
        const listed = await listOpenWaitsOfPlace(db, world.workspaceId, place);
        expect(listed.map((wait) => wait.id)).toEqual([
          waits[index]?.id as WaitId,
        ]);
      }

      const stateOf = async (id: WaitId) => {
        const wait = await getWait(db, world.workspaceId, id);
        expect(wait?.id).toBe(id);
        return wait?.state;
      };
      await moveWait(db, world.workspaceId, second, {
        to: "waking",
        now: later(MINUTE),
      });
      await cancelWait(db, world.workspaceId, third, "person", NOW);
      expect([
        await stateOf(first),
        await stateOf(second),
        await stateOf(third),
      ]).toEqual(["waiting", "waking", "ended"]);
    });

    test("open waits are listed by when they were made, then by id", async () => {
      const [low, middle, high] = [randomUUID(), randomUUID(), randomUUID()]
        .sort()
        .map((id) => id as WaitId) as [WaitId, WaitId, WaitId];
      for (const [id, pullRequestNumber, now] of [
        [high, 1, NOW],
        [middle, 2, later(MINUTE)],
        [low, 3, later(MINUTE)],
      ] as const) {
        await armed({
          id,
          now,
          target: {
            kind: "pr_checks",
            repositoryId: "acme/api",
            pullRequestNumber,
          },
        });
      }
      const listed = await listOpenWaitsOfPlace(db, world.workspaceId, {
        sessionId: world.sessionId,
      });
      expect(listed.map((wait) => wait.id)).toEqual([high, low, middle]);
    });

    test("a wait that was told and failed reads back when and what", async () => {
      const failureShapes = [0, 1].map(() => randomBytes(32).toString("hex"));
      const id = randomUUID() as WaitId;
      await db.insert(schema.agentWaits).values({
        id,
        workspaceId: world.workspaceId,
        agentId: world.agentId,
        sessionId: world.sessionId,
        armedTurnSequence: 1,
        targetKind: "pr_checks",
        repositoryId: "acme/api",
        pullRequestNumber: 412,
        state: "waiting",
        askedByKind: "user",
        askedById: asker,
        toldAt: later(MINUTE),
        failureShapes,
        expiresAt: later(DAY),
        createdAt: NOW,
      });
      expect(await getWait(db, world.workspaceId, id)).toMatchObject({
        toldAt: later(MINUTE),
        failureShapes,
      });
    });
  });

  describe("moving", () => {
    test("a wait wakes, counts the wake, and goes back to waiting when the woken turn arms again", async () => {
      const wait = await armed();
      const woken = await moveWait(db, world.workspaceId, wait.id, {
        to: "waking",
        now: later(MINUTE),
      });
      expect(woken).toMatchObject({
        state: "waking",
        wakeCount: 1,
        wokenAt: new Date("2026-12-18T00:01:00.000Z"),
        nextCheckAt: null,
      });
      const waiting = await moveWait(db, world.workspaceId, wait.id, {
        to: "waiting",
        nextCheckAt: later(9 * MINUTE),
      });
      expect(waiting).toMatchObject({
        state: "waiting",
        wakeCount: 1,
        nextCheckAt: new Date("2026-12-18T00:09:00.000Z"),
      });
    });

    test("a held wait says why and when, and keeps both when it goes back to waiting", async () => {
      const wait = await armed();
      const held = await moveWait(db, world.workspaceId, wait.id, {
        to: "held",
        reason: "budget",
        now: later(MINUTE),
        nextCheckAt: later(30 * DAY),
      });
      expect(held).toMatchObject({
        state: "held",
        heldReason: "budget",
        heldAt: new Date("2026-12-18T00:01:00.000Z"),
        nextCheckAt: later(30 * DAY),
      });
      const resumed = await moveWait(db, world.workspaceId, wait.id, {
        to: "waiting",
        nextCheckAt: later(2 * MINUTE),
      });
      expect(resumed).toMatchObject({
        nextCheckAt: later(2 * MINUTE),
        state: "waiting",
        heldReason: "budget",
        heldAt: new Date("2026-12-18T00:01:00.000Z"),
      });
    });

    test("ending a wait says how and when, and empties the note", async () => {
      const wait = await armed();
      const ended = await moveWait(db, world.workspaceId, wait.id, {
        to: "ended",
        reason: "expired",
        now: later(7 * DAY),
      });
      expect(ended).toMatchObject({
        state: "ended",
        endReason: "expired",
        endedAt: new Date("2026-12-25T00:00:00.000Z"),
        note: null,
        nextCheckAt: null,
      });
    });

    test("taking a wait back ends it as cancelled by the person or the agent", async () => {
      const first = await armed();
      expect(
        await cancelWait(db, world.workspaceId, first.id, "person", NOW),
      ).toMatchObject({ state: "ended", endReason: "cancelled_by_person" });
      const second = await armed();
      expect(
        await cancelWait(db, world.workspaceId, second.id, "agent", NOW),
      ).toMatchObject({ state: "ended", endReason: "cancelled_by_agent" });
    });

    test("a move the state does not allow writes nothing", async () => {
      const moves = {
        waiting: { to: "waiting", nextCheckAt: later(MINUTE) },
        waking: { to: "waking", now: later(MINUTE) },
        held: {
          to: "held",
          reason: "same_failure",
          now: later(MINUTE),
          nextCheckAt: null,
        },
        ended: { to: "ended", reason: "expired", now: later(MINUTE) },
      } as const;
      const refused: string[] = [];
      for (const from of WAIT_STATE_VALUES) {
        for (const to of WAIT_STATE_VALUES) {
          const { id } = await armed();
          if (from !== "waiting") {
            await moveWait(db, world.workspaceId, id, moves[from]);
          }
          const before = await getWait(db, world.workspaceId, id);
          expect(before?.state).toBe(from);
          if ((await moveWait(db, world.workspaceId, id, moves[to])) === null) {
            refused.push(`${from} to ${to}`);
            expect(await getWait(db, world.workspaceId, id)).toEqual(before);
          }
          await cancelWait(db, world.workspaceId, id, "person", NOW);
        }
      }
      expect(refused).toEqual([
        "waiting to waiting",
        "waking to waking",
        // A held wait is judged again before it wakes.
        "held to waking",
        "ended to waiting",
        "ended to waking",
        "ended to held",
        "ended to ended",
      ]);
    });

    test("another workspace's move writes nothing", async () => {
      const wait = await armed();
      expect(
        await moveWait(db, other.workspaceId, wait.id, {
          to: "waking",
          now: later(MINUTE),
        }),
      ).toBeNull();
      expect(
        await cancelWait(db, other.workspaceId, wait.id, "person", NOW),
      ).toBeNull();
      expect(await getWait(db, world.workspaceId, wait.id)).toMatchObject({
        state: "waiting",
        wakeCount: 0,
        endReason: null,
      });
    });
  });

  describe("what the table refuses", () => {
    const hash = () => randomBytes(32).toString("hex");

    const row = (overrides: Record<string, unknown> = {}) => ({
      id: randomUUID(),
      workspaceId: world.workspaceId,
      agentId: world.agentId,
      sessionId: world.sessionId,
      armedTurnSequence: 1,
      targetKind: "pr_checks",
      repositoryId: "acme/api",
      pullRequestNumber: 412,
      state: "waiting",
      askedByKind: "user",
      askedById: asker,
      expiresAt: later(DAY),
      createdAt: NOW,
      ...overrides,
    });

    const insert = (overrides: Record<string, unknown> = {}) =>
      outcome(db.insert(schema.agentWaits).values(row(overrides) as never));

    const push = { pushIntentId: randomUUID(), pushBranch: "agent/x" };
    const time = { ...TIME_WAIT_NAMES, pullRequestNumber: null, dueAt: NOW };

    test("a row of the plain shape is accepted, so each refusal below is its own value", async () => {
      expect(await insert()).toBe("accepted");
      expect(await insert({ ...push, pullRequestNumber: null })).toBe(
        "accepted",
      );
    });

    // The first constraint a row breaks is named.
    const refusals: [string, string, () => Record<string, unknown>][] = [
      [
        "agent_waits_state_check",
        "a state that is not one",
        () => ({ state: "sleeping" }),
      ],
      [
        "agent_waits_target_kind_check",
        "a kind of target that is not one",
        () => ({ targetKind: "webhook" }),
      ],
      [
        "agent_waits_held_reason_check",
        "a held reason that is not one",
        () => ({ heldReason: "tired", heldAt: NOW }),
      ],
      [
        "agent_waits_end_reason_check",
        "an end reason that is not one",
        () => ({ state: "ended", endReason: "gave_up", endedAt: NOW }),
      ],
      [
        "agent_waits_place_check",
        "a session and a topic together",
        () => topicPlace(),
      ],
      [
        "agent_waits_place_check",
        "no place",
        () => ({ sessionId: null, armedTurnSequence: null }),
      ],
      [
        "agent_waits_place_check",
        "a session without its arming turn",
        () => ({ armedTurnSequence: null }),
      ],
      [
        "agent_waits_place_check",
        "a topic without its turn",
        () => ({
          sessionId: null,
          armedTurnSequence: null,
          topicId: world.topicId,
          sourceTs: MENTION_TS,
        }),
      ],
      [
        "agent_waits_place_check",
        "a topic without the mention it rests on",
        () => ({
          sessionId: null,
          armedTurnSequence: null,
          topicId: world.topicId,
          armedTurnId: world.armedTurnId,
        }),
      ],
      [
        "agent_waits_place_check",
        "a session with a topic's arming turn",
        () => ({ armedTurnId: world.armedTurnId }),
      ],
      [
        "agent_waits_place_check",
        "a session with a topic",
        () => ({ topicId: world.topicId }),
      ],
      [
        "agent_waits_place_check",
        "a turn without its topic",
        () => ({
          sessionId: null,
          armedTurnSequence: null,
          armedTurnId: world.armedTurnId,
        }),
      ],
      [
        "agent_waits_commit_check",
        "a commit that is not a whole id",
        () => ({ commitSha: "a".repeat(39) }),
      ],
      [
        "agent_waits_commit_check",
        "a commit on a wait for something else than checks",
        () => ({ targetKind: "pr_merged", commitSha: "a".repeat(40) }),
      ],
      [
        "agent_waits_target_check",
        "no pull request yet, and no commit",
        () => ({ pullRequestNumber: 0 }),
      ],
      [
        "agent_waits_target_check",
        "an empty repository",
        () => ({ repositoryId: "" }),
      ],
      [
        "agent_waits_target_check",
        "a repository past the longest",
        () => ({ repositoryId: "x".repeat(257) }),
      ],
      [
        "agent_waits_target_check",
        "an empty thread",
        () => ({
          targetKind: "slack_reply",
          repositoryId: null,
          pullRequestNumber: null,
          slackThreadKey: "",
        }),
      ],
      [
        "agent_waits_target_check",
        "a thread past the longest",
        () => ({
          targetKind: "slack_reply",
          repositoryId: null,
          pullRequestNumber: null,
          slackThreadKey: "x".repeat(257),
        }),
      ],
      [
        "agent_waits_target_check",
        "a reply with a repository",
        () => ({
          targetKind: "slack_reply",
          pullRequestNumber: null,
          slackThreadKey: "A1:C1:1.1",
        }),
      ],
      [
        "agent_waits_target_check",
        "a reply with a pull request number",
        () => ({
          targetKind: "slack_reply",
          repositoryId: null,
          slackThreadKey: "A1:C1:1.1",
        }),
      ],
      [
        "agent_waits_target_check",
        "a pull request without its number or a push that opens it",
        () => ({ pullRequestNumber: null }),
      ],
      [
        "agent_waits_target_check",
        "a pull request number of zero beside a push",
        () => ({ ...push, pullRequestNumber: 0 }),
      ],
      [
        "agent_waits_push_check",
        "a push without its branch",
        () => ({ pushIntentId: push.pushIntentId }),
      ],
      [
        "agent_waits_push_check",
        "a branch without its push",
        () => ({ pushBranch: push.pushBranch }),
      ],
      [
        "agent_waits_push_check",
        "an empty branch",
        () => ({ ...push, pushBranch: "" }),
      ],
      [
        "agent_waits_push_check",
        "a branch past the longest",
        () => ({ ...push, pushBranch: "x".repeat(257) }),
      ],
      [
        "agent_waits_push_check",
        "a topic's wait on a push",
        () => ({
          ...push,
          sessionId: null,
          armedTurnSequence: null,
          ...topicPlace(),
        }),
      ],
      [
        "agent_waits_push_check",
        "a reply's wait on a push",
        () => ({
          ...push,
          targetKind: "slack_reply",
          repositoryId: null,
          pullRequestNumber: null,
          slackThreadKey: "A1:C1:1.1",
        }),
      ],
      [
        "agent_waits_target_check",
        "a pull request number of zero",
        () => ({ pullRequestNumber: 0 }),
      ],
      [
        "agent_waits_target_check",
        "a pull request without its repository",
        () => ({ repositoryId: null }),
      ],
      [
        "agent_waits_target_check",
        "a pull request with a thread",
        () => ({ slackThreadKey: "A1:C1:1.1" }),
      ],
      [
        "agent_waits_target_check",
        "a reply without its thread",
        () => ({
          targetKind: "slack_reply",
          repositoryId: null,
          pullRequestNumber: null,
        }),
      ],
      [
        "agent_waits_target_check",
        "a reply with a pull request",
        () => ({ targetKind: "slack_reply", slackThreadKey: "A1:C1:1.1" }),
      ],
      [
        "agent_waits_target_check",
        "a time without when",
        () => ({ ...time, dueAt: null }),
      ],
      [
        "agent_waits_target_check",
        "a time that names a pull request",
        () => ({ ...time, pullRequestNumber: 1 }),
      ],
      [
        "agent_waits_target_check",
        "a time in a thread of its own",
        () => ({ ...time, slackThreadKey: "A1:C1:1.1" }),
      ],
      [
        "agent_waits_target_check",
        "a topic's wait for a time",
        () => ({
          ...time,
          sessionId: null,
          armedTurnSequence: null,
          ...topicPlace(),
        }),
      ],
      [
        "agent_waits_target_check",
        "a pull request with a time",
        () => ({ dueAt: NOW }),
      ],
      [
        "agent_waits_due_check",
        "a next look at a time with no time",
        () => ({ dueCheckAt: NOW }),
      ],
      [
        "agent_waits_baseline_check",
        "a baseline that is not an object",
        () => ({ baseline: [] }),
      ],
      ["agent_waits_note_check", "an empty note", () => ({ note: "" })],
      [
        "agent_waits_note_check",
        "a note past the longest",
        () => ({ note: "x".repeat(4001) }),
      ],
      [
        "agent_waits_asked_by_check",
        "an asker of no known kind",
        () => ({ askedByKind: "bot" }),
      ],
      [
        "agent_waits_asked_by_check",
        "an asker without an id",
        () => ({ askedById: "" }),
      ],
      [
        "agent_waits_asked_by_check",
        "an asker id past the longest",
        () => ({ askedById: "x".repeat(129) }),
      ],
      [
        "agent_waits_failure_shapes_check",
        "six failure shapes",
        () => ({ failureShapes: Array.from({ length: 6 }, hash) }),
      ],
      [
        "agent_waits_failure_shapes_check",
        "a failure shape that is text",
        () => ({ failureShapes: ["lint failed"] }),
      ],
      [
        "agent_waits_failure_shapes_check",
        "a hash with text before it",
        () => ({ failureShapes: [`x${hash()}`] }),
      ],
      [
        "agent_waits_failure_shapes_check",
        "a hash with text after it",
        () => ({ failureShapes: [`${hash()}x`] }),
      ],
      [
        "agent_waits_target_check",
        "a review of a pull request number of zero",
        () => ({ targetKind: "pr_review", pullRequestNumber: 0 }),
      ],
      [
        "agent_waits_target_check",
        "a merge of a pull request number of zero",
        () => ({ targetKind: "pr_merged", pullRequestNumber: 0 }),
      ],
      [
        "agent_waits_target_check",
        "a review of a pull request with a thread",
        () => ({ targetKind: "pr_review", slackThreadKey: "A1:C1:1.1" }),
      ],
      [
        "agent_waits_target_check",
        "a merge of a pull request with a thread",
        () => ({ targetKind: "pr_merged", slackThreadKey: "A1:C1:1.1" }),
      ],
      [
        "agent_waits_wake_count_check",
        "a negative wake count",
        () => ({ wakeCount: -1 }),
      ],
      [
        "agent_waits_expiry_check",
        "an end date that is not after the row was made",
        () => ({ expiresAt: NOW }),
      ],
      [
        "agent_waits_held_check",
        "a held wait without its reason",
        () => ({ state: "held" }),
      ],
      [
        "agent_waits_held_check",
        "a held reason without when",
        () => ({ heldReason: "budget" }),
      ],
      [
        "agent_waits_held_check",
        "a held time without its reason",
        () => ({ heldAt: NOW }),
      ],
      [
        "agent_waits_ended_check",
        "an ended wait without its reason",
        () => ({ state: "ended", endedAt: NOW }),
      ],
      [
        "agent_waits_ended_check",
        "an ended wait without its time",
        () => ({ state: "ended", endReason: "done" }),
      ],
      [
        "agent_waits_ended_check",
        "an ended wait that keeps its note",
        () => ({
          state: "ended",
          endReason: "done",
          endedAt: NOW,
          note: "still here",
        }),
      ],
      [
        "agent_waits_ended_check",
        "an open wait with an end reason",
        () => ({ endReason: "done", endedAt: NOW }),
      ],
      [
        "agent_waits_ended_check",
        "an open wait with only an end reason",
        () => ({ endReason: "done" }),
      ],
      [
        "agent_waits_ended_check",
        "an open wait with only an end time",
        () => ({ endedAt: NOW }),
      ],
    ];

    test("each of the values above is refused by its own check, and none leaves a row", async () => {
      const met: [string, string][] = [];
      for (const [, what, overrides] of refusals) {
        met.push([what, await insert(overrides())]);
      }
      expect(met).toEqual(refusals.map(([check, what]) => [what, check]));
      expect(await countRows()).toBe(0);
    });

    test("every check of the table is refused in a case above", async () => {
      const { rows } = await client.query<{ conname: string }>(`
        SELECT conname FROM pg_constraint
        WHERE conrelid = 'agent_waits'::regclass AND contype = 'c'`);
      expect(rows.map((row) => row.conname).sort()).toEqual(
        [...new Set(refusals.map(([name]) => name))].sort(),
      );
    });

    test("the longest repository, thread and asker id are accepted, and the shortest", async () => {
      const reply = {
        targetKind: "slack_reply",
        repositoryId: null,
        pullRequestNumber: null,
      };
      for (const length of [1, 256]) {
        expect(await insert({ repositoryId: "x".repeat(length) })).toBe(
          "accepted",
        );
        expect(
          await insert({ ...reply, slackThreadKey: "x".repeat(length) }),
        ).toBe("accepted");
      }
      expect(
        await insert({ pullRequestNumber: 2, askedById: "x".repeat(128) }),
      ).toBe("accepted");
    });

    test("every state, kind of target, held reason and end reason the words name is accepted", async () => {
      let number = 100;
      const outcomes: string[] = [];
      for (const state of WAIT_STATE_VALUES) {
        const open =
          state === "held"
            ? { heldReason: "budget", heldAt: NOW }
            : state === "ended"
              ? { endReason: "done", endedAt: NOW }
              : {};
        outcomes.push(
          await insert({ state, pullRequestNumber: ++number, ...open }),
        );
      }
      for (const kind of WAIT_TARGET_KIND_VALUES) {
        outcomes.push(
          await insert(
            kind === "slack_reply"
              ? {
                  targetKind: kind,
                  repositoryId: null,
                  pullRequestNumber: null,
                  slackThreadKey: "A1:C1:2.2",
                }
              : kind === "time"
                ? time
                : { targetKind: kind, pullRequestNumber: ++number },
          ),
        );
      }
      for (const heldReason of WAIT_HELD_REASON_VALUES) {
        outcomes.push(
          await insert({
            heldReason,
            heldAt: NOW,
            pullRequestNumber: ++number,
          }),
        );
      }
      for (const endReason of WAIT_END_REASON_VALUES) {
        outcomes.push(
          await insert({ state: "ended", endReason, endedAt: NOW }),
        );
      }
      expect(new Set(outcomes)).toEqual(new Set(["accepted"]));
    });

    test("a wait refers to a topic that exists and to an agent of its own workspace", async () => {
      expect(
        await insert({
          sessionId: null,
          armedTurnSequence: null,
          ...topicPlace(),
          topicId: randomUUID(),
        }),
      ).toBe("agent_waits_topic_fk");
      expect(await insert({ agentId: other.agentId })).toBe(
        "agent_waits_agent_fk",
      );
    });

    // A session has many other rows that hold it, so its delete is read from
    // the key: the wait goes with it, as the cleanup's "keep" relies on.
    test("a session's delete takes its waits", async () => {
      const { rows } = await client.query<{ confdeltype: string }>(`
        SELECT confdeltype FROM pg_constraint
        WHERE conname = 'agent_waits_session_id_sessions_id_fk'`);
      expect(rows).toEqual([{ confdeltype: "c" }]);
    });

    test("deleting the arming turn takes its waits", async () => {
      await armed({
        place: topicPlace(),
      });
      await db
        .delete(schema.conversationTurns)
        .where(eq(schema.conversationTurns.id, world.armedTurnId));
      expect(await countRows()).toBe(0);
    });

    test("an agent cannot be deleted while a wait of its own remains", async () => {
      const agentId = (await fixtureAgent(db, {
        id: randomUUID(),
        workspaceId: world.workspaceId,
        managingTeamId: await fixtureTeam(db, world.workspaceId),
        slug: "waiter",
        name: "waiter",
        status: "active",
      })) as AgentId;
      await armed({ agentId });
      await db
        .delete(schema.agentAdminTeams)
        .where(eq(schema.agentAdminTeams.agentId, agentId));
      expect(
        await outcome(
          db.delete(schema.agents).where(eq(schema.agents.id, agentId)),
        ),
      ).toBe("agent_waits_agent_fk");
    });

    test("two open rows of one place and pull request are refused, an ended one is not", async () => {
      expect(await insert()).toBe("accepted");
      expect(await insert()).toBe("agent_waits_open_pull_request_uniq");
      expect(
        await insert({ state: "ended", endReason: "done", endedAt: NOW }),
      ).toBe("accepted");
    });

    test("two open rows of one place and thread are refused", async () => {
      const thread = {
        targetKind: "slack_reply",
        repositoryId: null,
        pullRequestNumber: null,
        slackThreadKey: "A1:C1:1.1",
      };
      expect(await insert(thread)).toBe("accepted");
      expect(await insert(thread)).toBe("agent_waits_open_thread_uniq");
    });
  });
});

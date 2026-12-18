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
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import {
  type FollowUpWorld,
  followUpThread,
  followUpTurn,
  followUpWorld,
} from "../testing/follow-ups.ts";
import { newPartitionedSession } from "../testing/sessions.ts";
import {
  armWait,
  cancelWait,
  getWait,
  listOpenWaitsOfPlace,
  moveWait,
  type WaitArmInput,
} from "./wait-store.ts";

const NOW = new Date("2026-12-18T00:00:00.000Z");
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
  let world: World;
  let other: World;

  beforeEach(async () => {
    client = await migratedPGlite();
    db = drizzle(client, { schema }) as unknown as Database;
    world = await worldOf(db, await followUpWorld(db));
    other = await worldOf(db, await followUpWorld(db));
  }, 60_000);

  afterEach(async () => {
    await client.close();
  });

  const asker = randomUUID();

  const arm = (overrides: Partial<WaitArmInput> = {}): WaitArmInput => ({
    id: randomUUID() as WaitId,
    workspaceId: world.workspaceId,
    agentId: world.agentId,
    place: { sessionId: world.sessionId },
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
        place: { sessionId: world.sessionId },
        target: {
          kind: "pr_checks",
          repositoryId: "acme/api",
          pullRequestNumber: 412,
        },
        baseline: { last_review: 7 },
        note: "fix what the checks say",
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
        createdAt: NOW,
        endedAt: null,
        endReason: null,
      });
    });

    test("a topic's wait on a Slack thread's reply names the turn that armed it", async () => {
      const record = await armed({
        place: { topicId: world.topicId, armedTurnId: world.armedTurnId },
        target: { kind: "slack_reply", slackThreadKey: "A1:C1:1700000000.1" },
        askedBy: { kind: "slack_user", id: "U0ASKER" },
      });
      expect(record.place).toEqual({
        topicId: world.topicId,
        armedTurnId: world.armedTurnId,
      });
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
        place: { topicId: world.topicId, armedTurnId: world.armedTurnId },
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
        place: { topicId: world.topicId, armedTurnId: world.armedTurnId },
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
      });
      const resumed = await moveWait(db, world.workspaceId, wait.id, {
        to: "waiting",
        nextCheckAt: later(2 * MINUTE),
      });
      expect(resumed).toMatchObject({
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
      const wait = await armed();
      const refused = [
        // waiting to waiting
        await moveWait(db, world.workspaceId, wait.id, {
          to: "waiting",
          nextCheckAt: null,
        }),
      ];
      await moveWait(db, world.workspaceId, wait.id, {
        to: "held",
        reason: "same_failure",
        now: NOW,
        nextCheckAt: null,
      });
      // held to waking: a held wait is judged again before it wakes
      refused.push(
        await moveWait(db, world.workspaceId, wait.id, {
          to: "waking",
          now: later(MINUTE),
        }),
      );
      await cancelWait(db, world.workspaceId, wait.id, "person", NOW);
      // ended to anything
      refused.push(
        await moveWait(db, world.workspaceId, wait.id, {
          to: "waiting",
          nextCheckAt: null,
        }),
        await cancelWait(db, world.workspaceId, wait.id, "agent", later(DAY)),
      );
      expect(refused).toEqual([null, null, null, null]);
      expect(await getWait(db, world.workspaceId, wait.id)).toMatchObject({
        state: "ended",
        endReason: "cancelled_by_person",
        endedAt: NOW,
        wakeCount: 0,
      });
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

    test("a row of the plain shape is accepted, so each refusal below is its own value", async () => {
      expect(await insert()).toBe("accepted");
    });

    // One case for each check; the first constraint a row breaks is named.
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
        () => ({ topicId: world.topicId, armedTurnId: world.armedTurnId }),
      ],
      ["agent_waits_place_check", "no place", () => ({ sessionId: null })],
      [
        "agent_waits_place_check",
        "a topic without its turn",
        () => ({ sessionId: null, topicId: world.topicId }),
      ],
      [
        "agent_waits_place_check",
        "a session with an arming turn",
        () => ({ armedTurnId: world.armedTurnId }),
      ],
      [
        "agent_waits_target_check",
        "a pull request without its number",
        () => ({ pullRequestNumber: null }),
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
    ];

    for (const [constraint, what, overrides] of refusals) {
      test(`${constraint} refuses ${what}`, async () => {
        expect(await insert(overrides())).toBe(constraint);
      });
    }

    test("every check of the table is refused in a case above", () => {
      expect([...new Set(refusals.map(([name]) => name))].sort()).toEqual([
        "agent_waits_asked_by_check",
        "agent_waits_baseline_check",
        "agent_waits_end_reason_check",
        "agent_waits_ended_check",
        "agent_waits_expiry_check",
        "agent_waits_failure_shapes_check",
        "agent_waits_held_check",
        "agent_waits_held_reason_check",
        "agent_waits_note_check",
        "agent_waits_place_check",
        "agent_waits_state_check",
        "agent_waits_target_check",
        "agent_waits_target_kind_check",
        "agent_waits_wake_count_check",
      ]);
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

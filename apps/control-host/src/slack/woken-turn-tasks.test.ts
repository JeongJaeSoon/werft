// What a turn a follow-up or a thread's wait woke does with work it finds, as
// the Slack role wires it: what woke it is set, woken, queued, leased, decided
// and ended by the real stores, and its task judged by the real policy and
// made by the real session service. The post that asked, GitHub and Slack are
// stand-ins.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  type ConversationTurnId,
  type SessionId,
  scopesForRole,
  type WaitId,
  type WebSessionId,
} from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import {
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpHeld,
} from "@werft-ai/db/testing/follow-ups";
import { testWorkerGateway } from "@werft-ai/db/testing/gateway";
import { claimLaunch } from "@werft-ai/db/testing/sessions";
import { checksSeen } from "@werft-ai/db/testing/waits";
import { callerFor, type FollowUpRecord } from "@werft-ai/platform";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  MINUTE,
  SPAWN,
  type Thread,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";
import {
  createFollowUpWakes,
  slackFollowUpPlaces,
  threadWakeDeps,
} from "./follow-up-wakes.ts";
import { slackThreadWaitWakes } from "./thread-wait-wakes.ts";

let w: WokenTurnWorld;

beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
}, 60_000);

afterEach(async () => {
  await w.client.close();
});

const wakeDeps = () => ({
  db: w.db,
  secretKey: w.secretKey,
  catalog: w.catalog,
  door: {
    membership: async () => "member" as const,
    slackMembership: async () => "member" as const,
  },
  sharingOf: async () => "internal" as const,
  logger: w.logger,
  claimMs: MINUTE,
});
const onePass = () => ({ limit: 10, deadline: Date.now() + 30_000 });

type Woke = { id: string; askedTs: string };

/** The person's mention, answered, set a follow-up. */
async function followUpArmed(
  thread: Thread,
  askedBy: FollowUpRecord["askedBy"] = { kind: "user", id: w.person.userId },
): Promise<Woke> {
  const { turnId, ts } = await w.askedTurn(thread.topicId, askedBy);
  const armed = await followUpArm(
    w.db,
    followUpArmInput(w.world, turnId, { askedBy, sourceTs: ts }),
  );
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  await w.answered(turnId);
  return { id: armed.followUp.id, askedTs: ts };
}

/** The follow-up's time comes, and wakes the agent. */
async function followUpComes(id: string): Promise<void> {
  await followUpDueSince(w.db, id, MINUTE);
  const [due] = await schema.createPostgresFollowUpStore(w.db).due(10);
  if (due?.followUp.id !== id) throw new Error("the follow-up is not due");
  const woke = await createFollowUpWakes({
    ...threadWakeDeps(wakeDeps(), schema.createPostgresToldFollowUps(w.db)),
    late: async () => {
      throw new Error("not late");
    },
  })(due, {
    attempt: 1,
    late: false,
    dryRun: false,
    place: await slackFollowUpPlaces(w.db, wakeDeps())(due),
    text: due.followUp.note ?? "",
  });
  expect(woke.outcome).toBe("queued");
}

/** The person's mention, answered, waits for checks. */
async function waitArmed(thread: Thread): Promise<Woke> {
  const { turnId, ts } = await w.askedTurn(thread.topicId);
  const { holder, release } = await followUpHeld(w.db, turnId);
  const armed = await schema.createPostgresConversationWaitStore(w.db).arm({
    id: randomUUID() as WaitId,
    workspaceId: w.world.workspaceId,
    armedTurnId: turnId,
    askedBy: { kind: "user", id: w.person.userId },
    sourceTs: ts,
    holder,
    note: "check whether the pull request merged",
    target: {
      kind: "pr_checks",
      repositoryId: "acme/api",
      pullRequestNumber: 412,
    },
    baseline: {},
    againInMs: 0,
    until: null,
  });
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  await release();
  await w.answered(turnId);
  // The thread's open one for the same, when it had one, is armed anew.
  const { rows } = await w.client.query<{ id: string }>(
    "SELECT id FROM agent_waits WHERE state <> 'ended'",
  );
  return { id: rows[0]?.id ?? "", askedTs: ts };
}

/** The checks waited for finish, and wake the agent. */
async function checksFinish(): Promise<void> {
  const reads = schema.createPostgresWaitReadStore(w.db);
  for (const due of await reads.claimDue({ limit: 1, leaseMs: MINUTE })) {
    await reads.record(due, checksSeen());
  }
  const wakes = slackThreadWaitWakes({
    ...wakeDeps(),
    repositoriesOf: async () => [{ id: "acme/api", repo: {} as never }],
    kinds: { ask: async () => "member" },
  });
  expect(await wakes(onePass())).toMatchObject({ queued: 1 });
}

/** A member of the workspace, signed in on the web. */
const onTheWeb = (userId: string) => {
  const caller = callerFor(
    {
      kind: "user",
      id: userId,
      workspace_id: w.world.workspaceId,
      role: "member",
      scopes: [...scopesForRole("member")],
    },
    { kind: "web" },
    randomUUID(),
  );
  if (caller.actor === undefined) throw new Error("no actor");
  const webSessionId = randomUUID() as WebSessionId;
  return { ...caller, actor: { ...caller.actor, webSessionId } };
};

const sessionTurns = async () =>
  (
    await w.client.query<{
      session_id: string;
      sequence: number;
      message: string;
      actor_id: string | null;
      requester_kind: string;
      requester_id: string;
      requester_auth: { root?: { requester_id: string } };
      sources: { direct: { ts: string }[] } | null;
    }>(
      `SELECT session_id, sequence, message, actor_id, requester_kind,
         requester_id, requester_auth, sources
       FROM turns ORDER BY created_at, sequence`,
    )
  ).rows;

const effectOf = async (turnId: ConversationTurnId) =>
  (
    await w.client.query<{ decision: string; task_effect: string | null }>(
      "SELECT decision, task_effect FROM conversation_turns WHERE id = $1",
      [turnId],
    )
  ).rows[0];

describe.each([
  ["a follow-up", "follow_up", followUpArmed, followUpComes],
  ["a thread's wait", "wait", waitArmed, checksFinish],
] as const)("the task of a turn %s woke", (_what, method, arms, comes) => {
  const wakes = async (thread: Thread) => {
    const armed = await arms(thread);
    await comes(armed.id);
    return armed;
  };

  /**
   * What the person had set in the thread of their task ended with the task
   * started over, before its first turn or after it, and `by` set it again.
   */
  async function armedAgainBy(
    by: { userId: string },
    { ran }: { ran: boolean },
  ): Promise<string> {
    const thread = await w.newThread();
    await wakes(thread);
    await w.runNext(SPAWN);
    await w.endings();
    const [task] = await sessionTurns();
    const sessionId = (task?.session_id ?? "") as SessionId;
    if (ran) {
      await w.client.query(
        "UPDATE turns SET status = 'completed', started_at = now(), ended_at = now()",
      );
      await w.client.query("DELETE FROM queue_messages");
    }
    const { id } = await arms(thread);
    const over = await schema.createPostgresSessionStops(w.db).cancelQueued({
      principal: onTheWeb(w.person.userId),
      sessionId,
      idempotencyKey: randomUUID(),
      restart: true,
    });
    expect(over).toMatchObject({ outcome: "cancelled", closed: !ran });
    // The Slack role's pass, which lets the thread of a closed task go.
    const outbox = schema.createPostgresSlackOutboxStore(w.db);
    await outbox.advanceAnswered();
    expect(await outbox.closeFinishedLinks(10)).toBe(ran ? 0 : 1);
    const again = await schema.createPostgresSessionRestartStore(w.db).rearm({
      principal: onTheWeb(by.userId),
      sessionId,
      type: method,
      id,
      receiptId: randomUUID(),
    });
    if (again.outcome !== "armed") throw new Error(again.outcome);
    await comes(again.id);
    return again.id;
  }

  test.each([
    ["opens as theirs, the task before it closed unstarted", false, "opened"],
    ["goes to the open task as theirs", true, "routed"],
  ] as const)(
    "armed again by another member, it %s",
    async (_name, ran, effect) => {
      const other = await w.linkedPerson("U0OTHER");
      const id = await armedAgainBy(other, { ran });
      const { turnId } = await w.runNext(SPAWN);
      await w.endings();
      expect((await effectOf(turnId))?.task_effect).toBe(effect);
      const made = await sessionTurns();
      expect(made).toHaveLength(2);
      expect(made[1]).toMatchObject({
        requester_kind: "agent",
        requester_auth: {
          method,
          [`${method}_id`]: id,
          root: { requester_kind: "user", requester_id: other.userId },
        },
      });
      const auth = JSON.stringify(made[1]?.requester_auth);
      expect(auth).toContain(other.linkId);
      expect(auth).not.toContain(w.person.userId);
      expect(auth).not.toContain(w.person.linkId);
    },
  );

  test.each([
    [
      "took their Slack account back",
      "unlinked",
      "UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked' WHERE user_id = $1",
    ],
    [
      "is deactivated",
      "disabled",
      "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
    ],
  ])(
    "[보안] armed again by another member who %s, it is refused, whoever asked first",
    async (_name, reason, change) => {
      const other = await w.linkedPerson("U0OTHER");
      await armedAgainBy(other, { ran: false });
      const { turnId } = await w.runNext(SPAWN);
      await w.client.query(change, [other.userId]);
      expect(await w.tasks().spawn(turnId)).toBe("refused");
      expect(
        w.sink.records
          .filter((line) => line.message === "Conversation task refused")
          .at(-1)?.fields?.reason,
      ).toBe(reason);
      expect(await sessionTurns()).toHaveLength(1);
    },
  );

  test("opens in the thread as the agent's own work, the person who asked its root; run again it makes no other", async () => {
    const thread = await w.newThread();
    const woke = await wakes(thread);
    const { turnId, turn } = await w.runNext(SPAWN);
    expect(turn.decision_tools).toEqual(
      expect.arrayContaining(["spawn_task", "route_to_task"]),
    );
    expect(await w.endings()).toMatchObject({
      ended: 1,
      spawned: 1,
      failed: 0,
    });
    expect(await effectOf(turnId)).toEqual({
      decision: "spawn_task",
      task_effect: "opened",
    });
    // As after a crash between the session and the effect: it is found again.
    await w.client.query(
      "DELETE FROM conversation_turn_sessions WHERE turn_id = $1",
      [turnId],
    );
    await w.client.query(
      "UPDATE conversation_turns SET task_effect = NULL WHERE id = $1",
      [turnId],
    );
    expect(await w.tasks().spawn(turnId)).toBe("opened");
    const made = await sessionTurns();
    expect(made).toHaveLength(1);
    expect(made[0]).toMatchObject({
      actor_id: null,
      requester_kind: "agent",
      requester_id: w.world.agentId,
      requester_auth: {
        method,
        [`${method}_id`]: woke.id,
        root: { requester_kind: "user", requester_id: w.person.userId },
      },
    });
    expect(made[0]?.message).toContain("| Goal: fix the red check");
    // The authors of what the turn read are judged with the task's tools.
    expect(made[0]?.sources?.direct.map((read) => read.ts)).toContain(
      woke.askedTs,
    );
    const { rows } = await w.client.query(
      "SELECT thread_id, session_id FROM session_links",
    );
    expect(rows).toEqual([
      { thread_id: thread.threadTs, session_id: made[0]?.session_id },
    ]);
  });

  test("goes to the thread's open session when it has one, whichever tool it chose", async () => {
    const thread = await w.newThread();
    await wakes(thread);
    await w.runNext(SPAWN);
    await w.endings();
    const [first] = await sessionTurns();
    await wakes(thread);
    const again = await w.runNext(SPAWN);
    expect(await w.endings()).toMatchObject({ spawned: 0, routed: 1 });
    expect(await effectOf(again.turnId)).toEqual({
      decision: "route_to_task",
      task_effect: "routed",
    });
    await wakes(thread);
    const handed = await w.runNext({
      tool: "route_to_task",
      task_id: first?.session_id ?? "",
      reason: "it is the same work",
    });
    expect(await w.endings()).toMatchObject({ spawned: 0, routed: 1 });
    expect(await w.tasks().route(handed.turnId)).toBe("none");
    const made = await sessionTurns();
    expect(made.map((turn) => [turn.session_id, turn.sequence])).toEqual([
      [first?.session_id as string, 1],
      [first?.session_id as string, 2],
      [first?.session_id as string, 3],
    ]);
    for (const turn of made.slice(1)) {
      expect(turn).toMatchObject({
        actor_id: null,
        requester_kind: "agent",
        requester_auth: { root: { requester_id: w.person.userId } },
      });
      expect(turn.message).toContain("check whether the pull request merged");
    }
  });

  test("[보안] a session shown to fewer people since is not gone on with: the thread gets a new one", async () => {
    const thread = await w.newThread();
    await wakes(thread);
    await w.runNext(SPAWN);
    await w.endings();
    const [first] = await sessionTurns();
    const narrowed = await schema.createPostgresSessionShareStore(w.db).set({
      principal: onTheWeb(w.person.userId),
      ownerId: w.world.workspaceId,
      workspaceId: w.world.workspaceId,
      sessionId: first?.session_id ?? "",
      scope: "private",
      userIds: [],
      teamIds: [],
      updatedBy: w.person.userId,
      receiptId: randomUUID(),
    });
    expect(narrowed.outcome).toBe("changed");
    // Before what is set next, which its time coming moves back by an hour.
    await w.client.query(
      `UPDATE session_links SET revoked_at = now() - interval '2 hours'
       WHERE session_id = $1 AND revoked_at IS NOT NULL`,
      [first?.session_id],
    );
    await wakes(thread);
    const next = await w.runNext(SPAWN);
    await w.endings();
    expect(await effectOf(next.turnId)).toMatchObject({
      task_effect: "opened",
    });
    const made = await sessionTurns();
    expect(made).toHaveLength(2);
    expect(made[1]?.session_id).not.toBe(first?.session_id);
  });

  test.each([
    [
      "is deactivated",
      "disabled",
      () =>
        w.client.query(
          "UPDATE memberships SET disabled_at = now() WHERE user_id = $1",
          [w.person.userId],
        ),
    ],
    [
      "took their Slack account back",
      "unlinked",
      () =>
        w.client.query(
          "UPDATE linked_accounts SET status = 'revoked', revoked_at = now(), revoked_reason = 'unlinked' WHERE id = $1",
          [w.person.linkId],
        ),
    ],
    [
      "is in a channel that may start no work now",
      "surface_ceiling",
      () =>
        w.client.query("UPDATE surface_bindings SET ceiling_actions = '{}'"),
    ],
  ] as const)(
    "[보안] is refused when the person who asked %s: no session is made",
    async (_name, reason, change) => {
      await wakes(await w.newThread());
      const { turnId } = await w.runNext(SPAWN);
      await change();
      expect(await w.tasks().spawn(turnId)).toBe("refused");
      expect(
        w.sink.records
          .filter((line) => line.message === "Conversation task refused")
          .at(-1)?.fields?.reason,
      ).toBe(reason);
      expect(await sessionTurns()).toEqual([]);
    },
  );

  test.each([
    ["is a guest by then: it ends unrun", "guest", "cancelled"],
    ["is a member still: it runs", "member", "running"],
  ] as const)(
    "[보안] is judged again on who asked as a worker takes it: %s",
    async (_name, kind, status) => {
      await wakes(await w.newThread());
      await w.runNext(SPAWN);
      await w.endings();
      const [made] = await sessionTurns();
      await w.client.query(
        "UPDATE slack_people_kinds SET kind = $1, seen_at = now() WHERE slack_user_id = $2",
        [kind, w.person.slackUserId],
      );
      const gateway = testWorkerGateway(w.db, w.catalog as never);
      const { worker } = await claimLaunch(
        w.db,
        gateway,
        made?.session_id ?? "",
      );
      const { input } = await gateway.nextInput(worker.principal, worker.scope);
      expect(input === null).toBe(kind === "guest");
      const { rows } = await w.client.query("SELECT status FROM turns");
      expect(rows).toEqual([{ status }]);
    },
  );
});

test("[보안] with no Werft user behind the follow-up, its turn may only answer or keep quiet, and a task it decided anyway opens nothing", async () => {
  const { id } = await followUpArmed(await w.newThread(), {
    kind: "slack_user",
    id: w.person.slackUserId,
  });
  await followUpComes(id);
  const { turnId, turn } = await w.runNext(SPAWN);
  expect([...(turn.decision_tools ?? [])].sort()).toEqual([
    "no_reply",
    "reply",
  ]);
  expect(await w.endings()).toMatchObject({ ended: 1, spawned: 0, routed: 0 });
  expect(await effectOf(turnId)).toMatchObject({ task_effect: null });
  expect(await sessionTurns()).toEqual([]);
});

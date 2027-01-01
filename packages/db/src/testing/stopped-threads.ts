// Test fixture only: a session at work in a thread of its agent's channel, the
// ways a person has that work rest, and the thread's reminders beside it.
import { randomUUID } from "node:crypto";
import {
  type ConversationTurnId,
  conversationCallKeySchema,
  webSessionIdSchema,
} from "@werft-ai/contracts";
import {
  type Caller,
  type FollowUpRecord,
  type FollowUpWakeInput,
  hashConversationCallToken,
  type WorkerGateway,
} from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import { createPostgresConversationStore } from "../conversations/conversation-store.ts";
import {
  createPostgresSessionStops,
  createPostgresTurnInterrupts,
  createPostgresWorkerPendingStore,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { rowsOf } from "../statement-rows.ts";
import { createPostgresConversationHiding } from "../surface/conversation-hiding.ts";
import { createPostgresToldFollowUps } from "../surface/follow-up-notices.ts";
import { endedConversationTurn } from "./conversation-turn-ends.ts";
import {
  FOLLOW_UP_CHANNEL,
  FOLLOW_UP_TEAM,
  type FollowUpWorld,
  followUpArm,
  followUpArmInput,
  followUpDueSince,
  followUpLink,
  followUpPlace,
  followUpThread,
  followUpTurn,
} from "./follow-ups.ts";
import { testWorkerGateway } from "./gateway.ts";
import { actIn } from "./hiding.ts";
import { newWorkspaceAdmin } from "./people.ts";
import { type Running, sessionAtWork } from "./session-at-work.ts";
import { sampleAppSessionCatalog } from "./spec-pins.ts";

export const STOPPED_THREAD_TS = "1700000000.000100";
export const REMINDER_NOTE = "check whether the pull request merged";
const MINUTE = 60_000;

export const RESTS = [
  "stopped on the web",
  "stopped in Slack",
  "refused a call of",
] as const;
export type Rest = (typeof RESTS)[number];

/** A new workspace's signed-in owner, and a gateway for its sessions. */
export async function stoppedThreadOwner(
  db: Database,
): Promise<{ owner: Caller; gateway: WorkerGateway }> {
  // One install and one channel, whichever workspace has them.
  await db.execute(
    sql`UPDATE slack_installations SET app_id = app_id || id, team_id = id::text`,
  );
  await db.execute(sql`UPDATE slack_apps SET app_id = app_id || id`);
  const { actor, ...admin } = await newWorkspaceAdmin(db);
  if (!actor) throw new Error("no owner");
  const webSessionId = webSessionIdSchema.parse(randomUUID());
  return {
    owner: { ...admin, actor: { ...actor, webSessionId } },
    gateway: testWorkerGateway(db, sampleAppSessionCatalog(), {
      pending: createPostgresWorkerPendingStore(db),
    }),
  };
}

export function stoppedThreads(
  at: () => { db: Database; gateway: WorkerGateway; owner: Caller },
) {
  const work = sessionAtWork(at);

  const interrupts = async (
    db: Database,
    worker: Running,
    idempotencyKey: string,
  ) => {
    const { outcome } = await createPostgresTurnInterrupts(db).interruptAtomic({
      principal: at().owner,
      sessionId: worker.sessionId,
      idempotencyKey,
      payloadHash: idempotencyKey,
      targetTurnId: worker.turnId,
    });
    if (outcome !== "accepted") throw new Error(outcome);
  };

  /** Ready to have the work rest so, on the connection it is then given. */
  async function toRest(worker: Running, how: Rest) {
    if (how === "refused a call of") {
      const requestId = await work.asks(worker);
      return async (db: Database) => {
        await sessionAtWork(() => ({ ...at(), db })).denies(worker, requestId);
      };
    }
    return async (db: Database) => {
      const idempotencyKey = randomUUID();
      if (how === "stopped in Slack") {
        const { outcome } = await createPostgresSessionStops(db).cancelQueued({
          principal: at().owner,
          sessionId: worker.sessionId,
          idempotencyKey,
        });
        if (outcome !== "cancelled") throw new Error(outcome);
      }
      await interrupts(db, worker, idempotencyKey);
    };
  }

  const rests = async (worker: Running, how: Rest) =>
    (await toRest(worker, how))(at().db);

  const agentOf = async (sessionId: string) => {
    const [found] = rowsOf<{ id: string }>(
      await at().db.execute(sql`
        SELECT r.agent_id AS id FROM sessions s
        JOIN agent_releases r ON r.id = s.agent_release_id
        WHERE s.id = ${sessionId}::uuid`),
    );
    if (found === undefined) throw new Error("no agent");
    return found.id;
  };

  /** A session at work in a thread of the agent's channel. */
  async function inThread() {
    const { db, owner } = at();
    const worker = await work.running();
    const agentId = await agentOf(worker.sessionId);
    const { id: conversationId } = await createPostgresConversationStore(
      db,
    ).findOrCreateConversation({
      kind: "channel",
      workspaceId: owner.ownerId,
      agentId,
      teamId: FOLLOW_UP_TEAM,
      channelId: FOLLOW_UP_CHANNEL,
    });
    const world: FollowUpWorld = {
      workspaceId: owner.ownerId,
      agentId,
      conversationId,
    };
    const { installationId } = await followUpPlace(db, world, {
      unpublished: true,
    });
    await followUpLink(db, world, STOPPED_THREAD_TS, worker.sessionId);
    return { worker, world, installationId };
  }

  const decides = (
    turnId: ConversationTurnId,
    decision: "no_reply" | "reply",
  ) =>
    endedConversationTurn(at().db, {
      turnId,
      end: {
        state: "decided",
        decision,
        reason: null,
        answer: decision === "reply" ? "still open" : null,
      },
    });

  /** A follow-up of the thread, due `agoMs` ago. */
  async function sets(
    world: FollowUpWorld,
    {
      threadTs = STOPPED_THREAD_TS,
      agoMs = MINUTE,
      ...input
    }: { threadTs?: string; agoMs?: number; sourceTs?: string } = {},
  ): Promise<FollowUpRecord> {
    const { db } = at();
    const topicId = await followUpThread(db, world, threadTs);
    const turnId = await followUpTurn(db, world, topicId);
    const armed = await followUpArm(
      db,
      followUpArmInput(world, turnId, { note: REMINDER_NOTE, ...input }),
    );
    if (armed.outcome !== "armed") throw new Error(armed.outcome);
    await decides(turnId, "no_reply");
    await followUpDueSince(db, armed.followUp.id, agoMs);
    return armed.followUp;
  }

  const wake = (
    followUp: Pick<FollowUpRecord, "id">,
    overrides: Partial<FollowUpWakeInput> = {},
    db = at().db,
  ) => {
    const turnId = randomUUID() as ConversationTurnId;
    return createPostgresToldFollowUps(db).wakeAtomic({
      id: followUp.id,
      workspaceId: at().owner.ownerId,
      attempt: 1,
      block: null,
      asker: null,
      sharing: "internal",
      late: false,
      dryRun: false,
      turn: {
        turnId,
        tokenHash: hashConversationCallToken(randomUUID()),
        releaseId: null,
        connectionId: "conn-messages",
        path: "/v1/messages",
        model: "claude-haiku-4-5",
        maxTokens: 256,
        maxRequestBytes: 4_096,
        callKey: conversationCallKeySchema.parse(`${turnId}:m2`),
        ttlMs: 180_000,
      },
      claimMs: MINUTE,
      ...overrides,
    });
  };

  const listed = async (followUp: Pick<FollowUpRecord, "id">) => {
    const found = await createPostgresToldFollowUps(at().db).find(
      at().owner.ownerId,
      followUp.id,
    );
    if (found === null) throw new Error("not listed");
    return found;
  };

  const stateOf = async (followUp: Pick<FollowUpRecord, "id">) => {
    const { state, endReason, workStopped } = await listed(followUp);
    return { state, endReason, workStopped };
  };

  /**
   * The owner, who may use every agent and is in the private channels
   * `presentIn`, hides the session's conversation.
   */
  const hides = async (
    sessionId: string,
    presentIn: readonly string[] = [],
  ) => {
    const { db, owner } = at();
    const agentId = await agentOf(sessionId);
    const act = actIn({ workspaceId: owner.ownerId, agentId }, owner);
    const { outcome } = await createPostgresConversationHiding(
      db,
      "disabled",
    ).hide({
      ...act,
      viewer: { ...act.viewer, privateChannels: presentIn },
      ref: { by: "id", id: sessionId },
    });
    if (outcome !== "hidden") throw new Error(outcome);
  };

  return {
    work,
    toRest,
    rests,
    hides,
    inThread,
    decides,
    sets,
    wake,
    listed,
    stateOf,
  };
}

export const HELD = {
  outcome: "held",
  reason: "work_stopped",
  line: null,
} as const;

export const AT_HOLD = {
  state: "held",
  endReason: "work_stopped",
  workStopped: true,
} as const;

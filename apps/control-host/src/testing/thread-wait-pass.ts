// Test fixtures only: a thread's wait for checks, armed by the turn a person
// called there, and the checks finishing. The stores and the wake are the real
// ones; GitHub and who is in the channel are stand-ins.
import { randomUUID } from "node:crypto";
import type { WaitId } from "@werft-ai/contracts";
import * as schema from "@werft-ai/db";
import { followUpHeld } from "@werft-ai/db/testing/follow-ups";
import { checksSeen } from "@werft-ai/db/testing/waits";
import { slackThreadWaitWakes } from "../slack/thread-wait-wakes.ts";
import { MINUTE, type Thread, type WokenTurnWorld } from "./woken-turns.ts";

/** The person's mention, answered, waits for checks. */
export async function threadWaitArmed(
  w: WokenTurnWorld,
  { topicId }: Pick<Thread, "topicId">,
): Promise<{ id: string; askedTs: string }> {
  const { turnId, ts } = await w.askedTurn(topicId);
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

/** The checks waited for finish, and one pass of the Slack role sees it. */
export async function threadWaitChecksFinish(w: WokenTurnWorld) {
  const reads = schema.createPostgresWaitReadStore(w.db);
  for (const due of await reads.claimDue({ limit: 1, leaseMs: MINUTE })) {
    await reads.record(due, checksSeen());
  }
  return slackThreadWaitWakes({
    db: w.db,
    secretKey: w.secretKey,
    catalog: w.catalog,
    door: {
      membership: async () => "member",
      slackMembership: async () => "member",
    },
    sharingOf: async () => "internal",
    logger: w.logger,
    claimMs: MINUTE,
    repositoriesOf: async () => [{ id: "acme/api", repo: {} as never }],
    kinds: { ask: async () => "member" },
  })({ limit: 10, deadline: Date.now() + 30_000 });
}

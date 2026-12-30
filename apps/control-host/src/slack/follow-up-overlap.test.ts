// Two Slack roles' passes over one due reminder, as while an upgrade has the
// old one and the new one running: the second read it as never tried, and
// judges it once the first has written and queued its turn. The order is made
// by hand: PGlite has one connection.
import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import type { ConversationTurnId } from "@werft-ai/contracts";
import { createPostgresFollowUpStore } from "@werft-ai/db";
import { followUpArmInput } from "@werft-ai/db/testing/follow-ups";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import {
  followUpComesDue,
  followUpPass,
  followUpSet,
} from "../testing/follow-up-pass.ts";
import {
  REPLY,
  SPAWN,
  type WokenTurnWorld,
  wokenTurnWorld,
} from "../testing/woken-turns.ts";

let w: WokenTurnWorld;
beforeEach(async () => {
  w = await wokenTurnWorld(await migratedPGlite());
}, 60_000);
afterEach(async () => {
  await w.client.close();
});

/** A due reminder both passes came to. */
async function wokenByBoth() {
  const followUp = await followUpSet(w, await w.newThread());
  await followUpComesDue(w, followUp.id);
  await followUpPass(w, () => followUpPass(w));
  return followUp;
}

const rowOf = async (id: string) =>
  (
    await w.client.query<{
      state: string;
      woken_turn_id: string;
      queued: string[];
    }>(
      `SELECT state, woken_turn_id, ARRAY(SELECT q.turn_id::text
         FROM conversation_turn_queue q WHERE q.input_id = f.id) AS queued
       FROM conversation_follow_ups f WHERE id = $1`,
      [id],
    )
  ).rows[0];

describe("two passes over one due reminder", () => {
  test("queue one turn, which the reminder names, and it ends woken by that turn", async () => {
    const { id } = await wokenByBoth();
    const row = await rowOf(id);
    expect(row?.queued).toHaveLength(1);
    expect(row?.woken_turn_id).toBe(row?.queued[0] as string);
    const written = await w.client.query(
      "SELECT 1 FROM conversation_turns WHERE requester_kind = 'agent'",
    );
    expect(written.rows).toHaveLength(1);

    const { turnId } = await w.runNext(REPLY);
    await w.endings();
    // Its answer is not in the thread yet: it waits, and no second turn runs.
    expect(await followUpPass(w)).toMatchObject({ queued: 0, woken: 0 });
    await w.outboxSent();
    await followUpPass(w);
    await followUpPass(w);
    expect(await rowOf(id)).toEqual({
      state: "woken",
      woken_turn_id: turnId,
      queued: [turnId],
    });
  });

  test("the work the turn finds is opened for the one who asked", async () => {
    await wokenByBoth();
    const { turnId } = await w.runNext(SPAWN);
    await w.endings();
    const { rows } = await w.client.query(
      "SELECT task_effect FROM conversation_turns WHERE id = $1",
      [turnId],
    );
    expect(rows).toEqual([{ task_effect: "opened" }]);
  });

  test("turned off by its person while the turn runs, it sets no next one", async () => {
    const { id } = await wokenByBoth();
    const store = createPostgresFollowUpStore(w.db);
    let next: string | undefined;
    await w.runNext(REPLY, async (held) => {
      await store.cancelAtomic({
        workspaceId: w.world.workspaceId,
        target: { id },
        by: { kind: "person", userId: w.person.userId as never },
      });
      const armed = await store.armAtomic({
        ...followUpArmInput(w.world, held.turnId as ConversationTurnId, {
          askedBy: { kind: "user", id: w.person.userId },
        }),
        holder: { leaseId: held.leaseId, runtimeId: held.runtimeId } as never,
      });
      next = armed.outcome;
    });
    expect(next).toBe("cancelled_by_person");
  });

  test("[보안] its person a guest by then, no runtime is handed the turn", async () => {
    await wokenByBoth();
    await w.client.query(
      "UPDATE slack_people_kinds SET kind = 'guest', seen_at = now() WHERE slack_user_id = $1",
      [w.person.slackUserId],
    );
    await expect(w.runNext(REPLY)).rejects.toThrow("no turn is in line");
  });
});

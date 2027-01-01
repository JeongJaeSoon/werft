// Test fixtures only: a time a session's turn set for itself, and that time come.
import { randomUUID } from "node:crypto";
import type { SessionId, WaitId } from "@werft-ai/contracts";
import { WAIT_TIME_GRACE_MS } from "@werft-ai/platform";
import { sql } from "drizzle-orm";
import {
  createPostgresWaitArmStore,
  createPostgresWaitReadStore,
  runWaitWakes,
} from "../index.ts";
import type { Database } from "../queries.ts";
import { turnsOf, WAIT_SESSION_BUDGET } from "./waits.ts";

/** The running turn `turn` of the session sets a time `afterMinutes` away. */
export async function setsReminder(
  db: Database,
  sessionId: SessionId,
  turn: number,
  afterMinutes: number,
): Promise<WaitId> {
  const attemptId = randomUUID();
  await db.execute(sql`
    UPDATE turns SET status = 'running', attempt_id = ${attemptId}
    WHERE session_id = ${sessionId}::uuid AND sequence = ${turn}`);
  const id = randomUUID() as WaitId;
  const armed = await createPostgresWaitArmStore(db).armTime(
    { sessionId, attemptId },
    { id, at: { afterMinutes }, note: "say to send the report" },
    async () => "Asia/Seoul",
  );
  if (armed.outcome !== "armed") throw new Error(armed.reason);
  return id;
}

/** The time of wait `id` comes, every sign-in over by then: the turn it woke. */
export async function reminderComes(
  db: Database,
  sessionId: SessionId,
  id: WaitId,
): Promise<number> {
  const grace = `${WAIT_TIME_GRACE_MS} milliseconds`;
  await db.execute(sql`
    UPDATE agent_waits SET created_at = created_at - interval '30 days',
      due_at = now() - interval '1 second',
      due_check_at = now() - interval '1 second',
      expires_at = now() - interval '1 second' + ${grace}::interval,
      next_check_at = now() - interval '1 second' + ${grace}::interval
    WHERE id = ${id}::uuid`);
  await db.execute(sql`
    UPDATE web_sessions SET expires_at = now() - interval '1 second'`);
  const reads = createPostgresWaitReadStore(db);
  for (const wait of await reads.claimDue({ limit: 10, leaseMs: 120_000 })) {
    if (wait.look.at === "github") throw new Error("read from GitHub");
    await reads.record(wait, wait.look.reading);
  }
  const { woken } = await runWaitWakes(db, WAIT_SESSION_BUDGET, (_, error) => {
    throw error;
  });
  if (woken !== 1) throw new Error(`${woken} turns woken`);
  return (await turnsOf(db, sessionId)).at(-1)?.sequence as number;
}

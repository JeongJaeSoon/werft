import { publicStatus } from "@werft-ai/platform";
import { eq } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { sessions } from "../schema.ts";
import type { SessionRow } from "./fence.ts";
import { parkTurnRequests } from "./pending-requests.ts";
import { awaitingInputAt } from "./pending-status.ts";
import {
  recordInputWaitStage,
  recordStatus,
  settleStatus,
} from "./session-events.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

type ParkNotices = Pick<SessionThreadNotices, "redrawParkedCards">;

/** parkTurnRequests, then a redraw of the cards that name the old expiry. */
export async function parkAndRedraw(
  tx: Database,
  notices: ParkNotices,
  input: Parameters<typeof parkTurnRequests>[1],
): Promise<string[]> {
  const parked = await parkTurnRequests(tx, input);
  await notices.redrawParkedCards(tx, {
    sessionId: input.sessionId,
    requestIds: parked,
  });
  return parked;
}

/** Parks the ended turn's requests, and has the session read as parked. */
export async function parkSession(
  tx: Database,
  notices: ParkNotices,
  session: SessionRow,
  turnRowId: number,
  now: Date,
): Promise<void> {
  const at = { sessionId: session.id, turnRowId, now };
  const requestIds = await parkAndRedraw(tx, notices, at);
  await recordInputWaitStage(tx, { ...at, stage: "parked", requestIds });
  const takesInput = session.admissionState === "active";
  await tx
    .update(sessions)
    .set({
      ...(takesInput ? {} : { status: "idle" as const }),
      lastTurnAt: now,
      updatedAt: now,
    })
    .where(eq(sessions.id, session.id));
  if (takesInput) {
    await settleStatus(tx, at);
  } else if (session.status !== "idle") {
    await recordStatus(tx, {
      ...at,
      phase: publicStatus(
        "idle",
        await awaitingInputAt(tx, session.id, await dbNow(tx)),
      ),
    });
  }
}

import type { Database } from "../queries.ts";
import { parkTurnRequests } from "./pending-requests.ts";
import type { SessionThreadNotices } from "./thread-notices.ts";

/** parkTurnRequests, then a redraw of the cards that name the old expiry. */
export async function parkAndRedraw(
  tx: Database,
  notices: Pick<SessionThreadNotices, "redrawParkedCards">,
  input: Parameters<typeof parkTurnRequests>[1],
): Promise<string[]> {
  const parked = await parkTurnRequests(tx, input);
  await notices.redrawParkedCards(tx, {
    sessionId: input.sessionId,
    requestIds: parked,
  });
  return parked;
}

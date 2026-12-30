import type { SurfacePostedWords } from "@werft-ai/platform";
import { textsIn, writtenAddressesIn } from "@werft-ai/system/web-addresses";
import { keepTurnsAddresses } from "../conversations/index.ts";
import type { Database } from "../queries.ts";
import {
  assistantsPerson,
  keepSaid,
  type WebAddressBox,
} from "../sessions/index.ts";

/**
 * Keeps the web addresses of a post of the assistant's, as they stand in what
 * is about to go out: joined, converted and cut. `consoleOrigin`'s own are
 * Werft's words.
 */
export async function keepPostedWords(
  db: Database,
  box: WebAddressBox,
  consoleOrigin: string | null,
  {
    sessionId,
    conversationTurnId,
  }: Parameters<SurfacePostedWords["keepWords"]>[0],
  post: Parameters<SurfacePostedWords["keepWords"]>[1],
): Promise<void> {
  const own = consoleOrigin === null ? null : new URL(consoleOrigin).host;
  const addresses = [...writtenAddressesIn(textsIn(post).values)].filter(
    (address) => new URL(address).host !== own,
  );
  if (addresses.length === 0) return;
  await db.transaction(async (tx) => {
    if (sessionId !== null) {
      const personId = await assistantsPerson(tx, sessionId);
      if (personId === null) return;
      await keepSaid(tx, box, { personId, sessionId }, addresses);
      return;
    }
    if (conversationTurnId) {
      await keepTurnsAddresses(tx, box, conversationTurnId, addresses);
    }
  });
}

import type {
  SurfaceCardRendered,
  SurfaceCardStanding,
} from "@werft-ai/platform";
import type { Database } from "../queries.ts";
import { createPostgresSlackOutboxStore } from "../surface/slack-outbox.ts";

/**
 * One settle pass over the posted notices, with no Slack behind it: each post
 * drawn again, by its key, and how its thing stood. Taken as edited, unless
 * `lost`: then the edit's answer never came.
 */
export async function settledNotices(
  db: Database,
  options: { lost?: boolean } = {},
): Promise<({ key: string; tells?: string } & SurfaceCardStanding)[]> {
  const cards = createPostgresSlackOutboxStore(db).cards;
  if (cards === undefined) throw new Error("no settle store");
  await cards.markDue();
  const drawn = [];
  for (const claim of await cards.claim({
    limit: 50,
    leaseMs: 60_000,
    graceMs: 0,
  })) {
    const now = await cards.standing(claim);
    const { tells } = claim.body;
    drawn.push({
      key: claim.dedupeKey,
      ...(tells === undefined ? {} : { tells }),
      ...now,
    });
    const startedAt = await cards.beginSend(claim, 0);
    if (startedAt === null) throw new Error("the lease was lost");
    if (options.lost) {
      await cards.uncertain(claim, startedAt, 0);
      continue;
    }
    const rendered: SurfaceCardRendered =
      now.standing === "up"
        ? `said:${tells ?? ""}`
        : now.forNow
          ? `now:${now.standing}`
          : now.standing;
    await cards.finish(claim, {
      rendered,
      uncertainRev: claim.uncertainRev,
      windowMs: 0,
    });
  }
  return drawn;
}

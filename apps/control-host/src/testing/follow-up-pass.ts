// Test fixtures only: a Slack role's pass over the reminders of a world, and
// reminders due in it. The pass, the stores and the wake are the real ones;
// who is in the channel is a stand-in.
import * as schema from "@werft-ai/db";
import {
  followUpArm,
  followUpArmInput,
  followUpDueSince,
} from "@werft-ai/db/testing/follow-ups";
import {
  type ChannelSharingNow,
  type FollowUpPassDeps,
  type FollowUpRecord,
  runFollowUpPass,
} from "@werft-ai/platform";
import {
  createFollowUpWakes,
  slackFollowUpPlaces,
  threadWakeDeps,
} from "../slack/follow-up-wakes.ts";
import { MINUTE, type Thread, type WokenTurnWorld } from "./woken-turns.ts";

/** One Slack role's pass; `between` runs after it read a reminder's tries. */
export function followUpPass(
  w: WokenTurnWorld,
  between: () => Promise<unknown> = async () => undefined,
  sharingOf: ChannelSharingNow = async () => "internal",
) {
  const followUps = schema.createPostgresToldFollowUps(w.db);
  const wakeDeps = {
    db: w.db,
    secretKey: w.secretKey,
    catalog: w.catalog,
    claimMs: MINUTE,
  };
  const places = slackFollowUpPlaces(w.db, {
    door: {
      membership: async () => "member",
      slackMembership: async () => "member",
    },
    sharingOf,
  });
  const deps: FollowUpPassDeps = {
    store: followUps,
    placeOf: async (due) => {
      const place = await places(due);
      await between();
      return place;
    },
    wake: createFollowUpWakes({
      ...threadWakeDeps(wakeDeps, followUps),
      late: async () => {
        throw new Error("not late");
      },
    }),
    logger: w.logger,
  };
  return runFollowUpPass(deps, { limit: 10, deadline: Date.now() + 30_000 });
}

/** A reminder the person set by asking in the thread, `turnId` its turn. */
export async function followUpSet(
  w: WokenTurnWorld,
  { topicId }: Pick<Thread, "topicId">,
): Promise<FollowUpRecord> {
  const askedBy = { kind: "user", id: w.person.userId } as const;
  const { turnId, ts } = await w.askedTurn(topicId, askedBy);
  const armed = await followUpArm(
    w.db,
    followUpArmInput(w.world, turnId, { askedBy, sourceTs: ts }),
  );
  if (armed.outcome !== "armed") throw new Error(armed.outcome);
  await w.answered(turnId);
  return armed.followUp;
}

/** Its time came a minute ago. */
export const followUpComesDue = (w: WokenTurnWorld, id: string) =>
  followUpDueSince(w.db, id, MINUTE);

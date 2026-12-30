import { type SQL, sql } from "drizzle-orm";
import { UUID } from "../control-shared.ts";
import { readEach, rowsOfEach } from "../one-read.ts";
import type { Database } from "../queries.ts";
import type { Ids } from "./conversation-visibility.ts";

type Channels = {
  privateChannels?: readonly string[];
  guest?: { publicIn: readonly string[]; dms: boolean };
};

/** A viewer, whose channels a row of the statement may carry. */
export type DoorViewerOf<Viewer extends Channels> = Omit<
  Viewer,
  keyof Channels
> & {
  privateChannels?: Ids;
  guest?: { publicIn: Ids; dms: boolean };
};

/**
 * Whether `question`, asked of `asked.session_id`, has a row for each session
 * and viewer. Each session is asked about with the channels found for it
 * alone: another's, though the same person is in it, would open work one of
 * its sessions handed on.
 */
export const viewersTogether = <Viewer extends Channels, Act>(
  question: (
    db: Database,
    ownerId: string,
    viewer: DoorViewerOf<Viewer>,
    act: Act,
  ) => SQL,
) =>
  readEach(
    async (
      db,
      asked: [ownerId: string, sessionId: string, viewer: Viewer, act: Act][],
    ): Promise<boolean[]> => {
      const seen = asked.map(() => false);
      const alike: Record<string, number[]> = {};
      asked.forEach(
        ([ownerId, , { privateChannels: _, guest, ...viewer }, act], at) => {
          const key = JSON.stringify([ownerId, viewer, guest?.dms, act]);
          alike[key] = [...(alike[key] ?? []), at];
        },
      );
      await Promise.all(
        Object.values(alike).map(async (places) => {
          const calls = places.map((at) => asked[at] as (typeof asked)[number]);
          const [ownerId, , viewer, act] = calls[0] as (typeof asked)[number];
          const listed = (ids: readonly string[] = []) =>
            `{${ids.filter((id) => UUID.test(id)).join(",")}}`;
          const rows = await rowsOfEach(
            db,
            {
              session_id: ["uuid", calls.map(([, session]) => session)],
              present: [
                "text",
                calls.map(([, , of]) => listed(of.privateChannels)),
              ],
              public_in: [
                "text",
                calls.map(([, , of]) => listed(of.guest?.publicIn)),
              ],
            },
            question(
              db,
              ownerId,
              {
                ...viewer,
                privateChannels: sql`asked.present::uuid[]`,
                ...(viewer.guest && {
                  guest: {
                    publicIn: sql`asked.public_in::uuid[]`,
                    dms: viewer.guest.dms,
                  },
                }),
              },
              act,
            ),
          );
          places.forEach((at, i) => {
            seen[at] = rows[i]?.length === 1;
          });
        }),
      );
      return seen;
    },
  );

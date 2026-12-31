import { z } from "zod";
import type { TopicSessionEntry } from "./ports/topic-session-ledger.ts";
import {
  isStoredSourceSet,
  type StoredSourceSet,
  sourceSetOf,
  storedSourceSet,
} from "./source-sets.ts";

/** What an entry says its session may hold: messages, answers and tasks. */
export type TopicSessionHolds = Pick<
  TopicSessionEntry,
  "keys" | "toldWork" | "unposted" | "unseen" | "since"
>;

// Ids, places and times alone.
const storedSchema = z
  .object({
    messages: z.custom<StoredSourceSet>(isStoredSourceSet).nullable(),
    told_work: z.boolean(),
    unposted: z.boolean(),
    unseen: z.union([
      z.literal("all"),
      z.array(
        z
          .object({ session_id: z.uuid(), created_at: z.iso.datetime() })
          .strict(),
      ),
    ]),
    since: z.iso.datetime(),
  })
  .strict();

/** The stored shape: the ledger's jsonb `sources` column. */
export const storedTopicSessionHolds = (
  holds: TopicSessionHolds,
): z.infer<typeof storedSchema> => ({
  messages: storedSourceSet({
    direct: [...holds.keys],
    inherited: [],
    overflow: false,
  }),
  told_work: holds.toldWork,
  unposted: holds.unposted,
  unseen:
    holds.unseen === "all"
      ? "all"
      : holds.unseen.map(({ sessionId, createdAt }) => ({
          session_id: sessionId,
          created_at: createdAt.toISOString(),
        })),
  since: holds.since.toISOString(),
});

/**
 * Reads the column back; null for a value of no shape this reads, which may
 * name something the session holds that a turn is not to be told.
 */
export function topicSessionHoldsOf(stored: unknown): TopicSessionHolds | null {
  const held = storedSchema.safeParse(stored).data;
  if (held === undefined) return null;
  const messages = sourceSetOf(held.messages);
  if (messages.overflow) return null;
  return {
    keys: [...messages.direct, ...messages.inherited],
    toldWork: held.told_work,
    unposted: held.unposted,
    unseen:
      held.unseen === "all"
        ? "all"
        : held.unseen.map((task) => ({
            sessionId: task.session_id,
            createdAt: new Date(task.created_at),
          })),
    since: new Date(held.since),
  };
}

import type { ConversationRollout } from "@werft-ai/contracts";
import { and, eq } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { agents } from "../schema.ts";
import { notDeleted } from "../soft-delete.ts";

// Apart from the switch's changes, which queue Slack lines: what reads the
// switch on the way to a message must not load the Slack outbox.

type Place = { workspaceId: string; agentId: string };

/**
 * The live agent's switch, or null for none; `lock` locks its row so. A change
 * takes `no key update`: it waits for and holds off those reading the switch
 * under a share, yet lets a row naming the agent (a link's post, a turn's
 * status) take its key share, as the change itself waits on such rows.
 */
export async function rolloutOf(
  db: Database,
  place: Place,
  lock?: "no key update" | "share",
): Promise<ConversationRollout | null> {
  const query = db
    .select({ rollout: agents.conversationRollout })
    .from(agents)
    .where(
      and(
        eq(agents.workspaceId, place.workspaceId),
        eq(agents.id, place.agentId),
        notDeleted(agents),
      ),
    );
  const [agent] = await (lock === undefined ? query : query.for(lock));
  return agent?.rollout ?? null;
}

type AgentRow = typeof agents.$inferSelect;

/** The agent's first day, as a change of it writes it. */
export type DayColumns = Pick<AgentRow, "conversationShadowAwaitsInvite"> &
  Partial<
    Pick<
      AgentRow,
      | "conversationShadowSince"
      | "shadowDayStartedAt"
      | "shadowDayEndedAt"
      | "proactiveEnabled"
    >
  >;

/** Writes the agent's switch and first day, its row locked by the caller. */
export async function writeRollout(
  tx: Database,
  agentId: string,
  set: DayColumns & Partial<Pick<AgentRow, "conversationRollout">>,
): Promise<void> {
  await tx.update(agents).set(set).where(eq(agents.id, agentId));
}

export type ConversationGate =
  | { open: true; rollout: Exclude<ConversationRollout, "off"> }
  | { open: false; reason: "agent_not_found" | "rollout_off" };

/**
 * Whether the agent may take a conversation step now: its switch is raised.
 * Asked right before a model call and right before its result is written.
 * With `lock`, called in the transaction that writes, it holds the agent's
 * row shared until commit, so a change of the switch waits for that write or
 * is seen by it.
 */
export async function conversationGate(
  db: Database,
  place: Place,
  options: { lock?: boolean } = {},
): Promise<ConversationGate> {
  const rollout = await rolloutOf(
    db,
    place,
    options.lock ? "share" : undefined,
  );
  if (rollout === null) return { open: false, reason: "agent_not_found" };
  if (rollout === "off") return { open: false, reason: "rollout_off" };
  return { open: true, rollout };
}

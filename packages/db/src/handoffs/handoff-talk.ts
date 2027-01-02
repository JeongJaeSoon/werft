import type { HandoffId } from "@werft-ai/contracts";
import { type HandoffExchange, handoffTalkVerdict } from "@werft-ai/platform";
import { and, asc, eq, gte, inArray, isNotNull, sql } from "drizzle-orm";
import { dbNow } from "../db-clock.ts";
import type { Database } from "../queries.ts";
import { agentHandoffs, handoffMessages, turns } from "../schema.ts";
import type { HandoffRow } from "./handoff-rows.ts";

/** Where the two talk: the giver's one place, and the agent it hands to. */
export type HandoffPair = Pick<
  HandoffRow,
  "giverSessionId" | "giverTopicId" | "receiverAgentId"
> & {
  /** Of this handoff alone: a piece's words are not its siblings'. */
  only?: HandoffId;
};

const BY_GIVER = new Set(["request", "answer"]);

/**
 * Whether the two may go on, or wait for a person: read from all they wrote
 * each other in the giver's place since a person last wrote there. Work that
 * ended with no word back counts by why it ended.
 */
export async function talkVerdict(
  tx: Database,
  pair: HandoffPair,
  personWroteAt: Date,
): Promise<"run" | "wait_for_person"> {
  const written = await tx
    .select({
      handoffId: agentHandoffs.id,
      receiverSessionId: agentHandoffs.receiverSessionId,
      endReason: agentHandoffs.endReason,
      kind: handoffMessages.kind,
      body: handoffMessages.body,
      createdAt: handoffMessages.createdAt,
    })
    .from(handoffMessages)
    .innerJoin(agentHandoffs, eq(agentHandoffs.id, handoffMessages.handoffId))
    .where(
      and(
        pair.giverSessionId === null
          ? eq(agentHandoffs.giverTopicId, pair.giverTopicId ?? "")
          : eq(agentHandoffs.giverSessionId, pair.giverSessionId),
        eq(agentHandoffs.receiverAgentId, pair.receiverAgentId),
        pair.only === undefined ? undefined : eq(agentHandoffs.id, pair.only),
        gte(handoffMessages.createdAt, personWroteAt),
      ),
    )
    .orderBy(
      asc(agentHandoffs.createdAt),
      asc(agentHandoffs.id),
      asc(handoffMessages.sequence),
    );
  const exchanges: HandoffExchange[] = [];
  const said = new Map<HandoffId, string>();
  let askingSince: Date | null = null;
  for (const [at, one] of written.entries()) {
    const body = one.body ?? "";
    if (BY_GIVER.has(one.kind)) {
      said.set(one.handoffId, body);
      if (
        one.endReason !== null &&
        written[at + 1]?.handoffId !== one.handoffId
      ) {
        exchanges.push({ said: body, back: `[${one.endReason}]` });
      }
      continue;
    }
    exchanges.push({ said: said.get(one.handoffId) ?? "", back: body });
    askingSince =
      one.kind === "question" ? (askingSince ?? one.createdAt) : null;
  }
  const sessionIds = written.flatMap(
    ({ receiverSessionId }) => receiverSessionId ?? [],
  );
  return handoffTalkVerdict({
    now: await dbNow(tx),
    exchanges,
    askingSince,
    workedMs:
      askingSince === null || sessionIds.length === 0
        ? 0
        : await workedSince(tx, [...new Set(sessionIds)], askingSince),
  });
}

/** How long turns of these sessions ran since `since`, together. */
async function workedSince(
  tx: Database,
  sessionIds: string[],
  since: Date,
): Promise<number> {
  const from = sql`${since.toISOString()}::timestamptz`;
  const until = sql`coalesce(${turns.endedAt}, clock_timestamp())`;
  const [row] = await tx
    .select({
      ms: sql<
        string | null
      >`extract(epoch FROM sum(${until} - greatest(${turns.startedAt}, ${from}))) * 1000`,
    })
    .from(turns)
    .where(
      and(
        inArray(turns.sessionId, sessionIds),
        isNotNull(turns.startedAt),
        sql`${until} > ${from}`,
      ),
    );
  return Number(row?.ms ?? 0);
}

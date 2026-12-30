import type { AssistantWebAddresses } from "@werft-ai/platform";
import {
  webAddressDigest,
  webAddressesIn,
} from "@werft-ai/system/web-addresses";
import { eq, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import { sessions, webAddresses, webReadGrants } from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import {
  sessionAskedInDeleted,
  topicTurnAskedInDeleted,
} from "./asked-places.ts";
import { isAssistantSession } from "./assistant-session.ts";
import type { WebAddressKind } from "./schema-web-reads.ts";
import { type WebAddressBox, webAddressDigester } from "./web-address-key.ts";

/** Whose addresses they are, and the session or topic's turn they came up in. */
type Place = { personId: string } & (
  | { sessionId: string; topicId?: undefined; conversationTurnId?: undefined }
  | { topicId: string; conversationTurnId: string; sessionId?: undefined }
);

/** Keeps the addresses that came up in a place. */
export async function keepWebAddresses(
  tx: Database,
  box: WebAddressBox,
  place: Place,
  kind: WebAddressKind,
  addresses: Iterable<string>,
): Promise<void> {
  const found = [...new Set(addresses)];
  if (found.length === 0) return;
  const digester = await webAddressDigester(tx, box);
  // What a session stopped on a deleted message still comes upon is not kept.
  if (
    place.sessionId !== undefined &&
    (await stoppedOnDeleted(tx, place.sessionId))
  ) {
    return;
  }
  // In one order, so that two calls at once never wait on each other.
  const digests = found
    .map((address) => digester.ofPerson(place, webAddressDigest(address)))
    .sort(Buffer.compare);
  // Each row binds a few parameters, and a statement holds so many of them.
  for (let at = 0; at < digests.length; at += 1_000) {
    await tx
      .insert(webAddresses)
      .values(
        digests.slice(at, at + 1_000).map((digest) => ({
          personId: place.personId,
          sessionId: place.sessionId ?? null,
          topicId: place.topicId ?? null,
          conversationTurnId: place.conversationTurnId ?? null,
          kind,
          digest,
        })),
      )
      .onConflictDoNothing();
  }
}

async function stoppedOnDeleted(
  tx: Database,
  sessionId: string,
): Promise<boolean> {
  const [session] = await tx
    .select({
      stopped: sql<boolean>`${sessions.sourceDeletedAt} IS NOT NULL
        OR ${sessionAskedInDeleted(sessionId)}`,
    })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return session?.stopped === true;
}

/** SQL: the topic of `w` is one the session was opened from, was gone on with from, or is the thread of. */
const topicOfSession = (sessionId: string): SQL => sql`(
  EXISTS (SELECT 1 FROM conversation_topics th
    WHERE th.id = w.topic_id AND th.session_id = ${sessionId}::uuid)
  OR EXISTS (SELECT 1 FROM conversation_turn_sessions o
    JOIN conversation_turns ct ON ct.id = o.turn_id
    WHERE o.session_id = ${sessionId}::uuid AND ct.topic_id = w.topic_id)
  OR EXISTS (SELECT 1 FROM conversation_turns ct
    WHERE ct.topic_id = w.topic_id
      AND ct.routed_session_id = ${sessionId}::uuid))`;

/**
 * How the session came upon this very address, in `webAddressOf`'s spelling;
 * null when it did not. One that is `met` anywhere is met.
 */
export async function webAddressKindOf(
  db: Database,
  box: WebAddressBox,
  place: { personId: string; sessionId: string },
  address: string,
): Promise<WebAddressKind | null> {
  const digester = await webAddressDigester(db, box);
  const digest = digester.ofPerson(place, webAddressDigest(address));
  const [row] = rowsOf<{ kind: WebAddressKind }>(
    await db.execute(sql`
      SELECT w.kind FROM ${webAddresses} w
      WHERE w.person_id = ${place.personId}::uuid
        AND w.digest = decode(${digest.toString("hex")}, 'hex')
        AND ((w.session_id = ${place.sessionId}::uuid
            AND NOT ${sessionAskedInDeleted(place.sessionId)})
          OR ${topicOfSession(place.sessionId)})
        AND NOT ${topicTurnAskedInDeleted(sql`w.conversation_turn_id`)}
      ORDER BY w.kind = 'met' DESC
      LIMIT 1`),
  );
  return row?.kind ?? null;
}

/** Keeps the addresses in a person's own words, in their session or talk. */
export async function keepPersonsAddresses(
  tx: Database,
  box: WebAddressBox,
  place: Place,
  words: string,
): Promise<void> {
  await keepWebAddresses(
    tx,
    box,
    place,
    "met",
    webAddressesIn(words, { bare: true }),
  );
}

/** As `keepPersonsAddresses`, of what was sent to a session: its own person's alone. */
export async function keepSentAddresses(
  tx: Database,
  box: WebAddressBox,
  {
    sessionId,
    requesterId,
  }: { sessionId: string; requesterId?: string | null },
  words: readonly string[],
): Promise<void> {
  // Asked first: most words hold none, and any agent's come by here.
  if (webAddressesIn(words.join("\n"), { bare: true }).size === 0) return;
  const personId = await assistantsPerson(tx, sessionId);
  if (personId === null || personId !== requesterId) return;
  await keepPersonsAddresses(
    tx,
    box,
    { personId, sessionId },
    words.join("\n"),
  );
}

/** `keepSentAddresses` for what a person wrote as the answer to a question. */
export async function keepAnsweredAddresses(
  tx: Database,
  box: WebAddressBox,
  sessionId: string,
  actor: { readonly actor_user_id?: string | null } | null | undefined,
  answer:
    | { readonly answers: readonly { readonly free_text?: string }[] }
    | NonNullable<unknown>,
): Promise<void> {
  if (!("answers" in answer)) return;
  await keepSentAddresses(
    tx,
    box,
    { sessionId, requesterId: actor?.actor_user_id ?? null },
    answer.answers.flatMap((item) => item.free_text ?? []),
  );
}

/** What the egress proxy tells of, kept. */
export function createPostgresAssistantWebAddresses(
  db: Database,
  box: WebAddressBox,
): AssistantWebAddresses {
  return {
    keepFound: ({ sessionId, met, ask }) =>
      db.transaction(async (tx) => {
        const personId = await assistantsPerson(tx, sessionId);
        if (personId === null) return;
        const place = { personId, sessionId };
        // In the order of their kinds, as two calls at once keep them.
        await keepWebAddresses(tx, box, place, "ask", ask);
        await keepWebAddresses(tx, box, place, "met", met);
      }),
  };
}

/** Forgets the addresses of the rows `rows` selects of `w`; answers how many. */
async function drop(tx: Database, rows: SQL): Promise<number> {
  const gone = await tx.execute(
    sql`DELETE FROM ${webAddresses} w WHERE ${rows} RETURNING w.id`,
  );
  return rowsOf(gone).length;
}

/** `drop` for the topics `topics` selects, with their words. */
export const dropWebAddressesOfTopics = (tx: Database, topics: SQL) =>
  drop(tx, sql`w.topic_id IN (${topics})`);

/** `drop` for what came up in the topics by a message that is deleted. */
export const dropDeletedWebAddresses = (
  tx: Database,
  topicIds: readonly string[],
) =>
  drop(
    tx,
    sql`w.topic_id = ANY(${`{${topicIds.join(",")}}`}::uuid[])
      AND ${topicTurnAskedInDeleted(sql`w.conversation_turn_id`)}`,
  );

/** `drop` for a session that reads no more, with the pages it was let read. */
export const dropWebReadsOfSession = (db: Database, sessionId: string) =>
  db.transaction(async (tx) => {
    await tx
      .delete(webReadGrants)
      .where(eq(webReadGrants.sessionId, sessionId));
    await drop(tx, sql`w.session_id = ${sessionId}::uuid`);
  });

/** `drop` for a session, with its content. */
export const dropWebAddressesOfSession = (db: Database, sessionId: string) =>
  db.transaction((tx) => drop(tx, sql`w.session_id = ${sessionId}::uuid`));

/** The person whose session with the assistant this is; null for any other. */
export async function assistantsPerson(
  db: Database,
  sessionId: string,
): Promise<string | null> {
  if (!(await isAssistantSession(db, sessionId))) return null;
  const [row] = await db
    .select({ personId: sessions.createdByUserId })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return row?.personId ?? null;
}

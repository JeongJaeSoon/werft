import {
  eventText,
  eventToolCall,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import type { AssistantWebAddresses } from "@werft-ai/platform";
import {
  type GivenDigests,
  textsIn,
  type WebAddressDigests,
  webAddressDigests,
  webAddressesIn,
  writtenAddressesIn,
} from "@werft-ai/system/web-addresses";
import { and, eq, inArray, type SQL, sql } from "drizzle-orm";
import type { Database } from "../queries.ts";
import {
  agentReleases,
  agents,
  sessions,
  webAddresses,
  webReadGrants,
  writtenWebAddresses,
} from "../schema.ts";
import { rowsOf } from "../statement-rows.ts";
import { topicTurnAskedInDeleted } from "./asked-places.ts";
import { isAssistantSession } from "./assistant-session.ts";
import type { WebAddressKind } from "./schema-web-reads.ts";
import {
  type WebAddressBox,
  type WebAddressDigester,
  webAddressDigester,
} from "./web-address-key.ts";

/** Whose addresses they are, and the session or topic's turn they came up in. */
type Place = { personId: string } & (
  | { sessionId: string; topicId?: undefined; conversationTurnId?: undefined }
  | { topicId: string; conversationTurnId: string; sessionId?: undefined }
);

/**
 * Where an address came up. What each leaves out, because the assistant may
 * have made the address itself, is in `ownWords` alone.
 */
export type WebAddressSource = "person" | "search" | "page" | "tool";

/** Kept in one order, so that two calls at once never wait on each other. */
async function keep(
  tx: Database,
  place: Place,
  rows: readonly { kind: WebAddressKind; digest: Buffer }[],
): Promise<void> {
  // What a session stopped on a deleted message still comes upon is not met.
  const stopped =
    place.sessionId !== undefined &&
    (await stoppedOnDeleted(tx, place.sessionId));
  const kept = stopped ? rows.filter(({ kind }) => kind !== "met") : rows;
  const sorted = [...kept].sort(
    (a, b) =>
      a.kind.localeCompare(b.kind) || Buffer.compare(a.digest, b.digest),
  );
  // Each row binds a few parameters, and a statement holds so many of them.
  for (let at = 0; at < sorted.length; at += 1_000) {
    await tx
      .insert(webAddresses)
      .values(
        sorted.slice(at, at + 1_000).map((row) => ({
          personId: place.personId,
          sessionId: place.sessionId ?? null,
          topicId: place.topicId ?? null,
          conversationTurnId: place.conversationTurnId ?? null,
          ...row,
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
    .select({ at: sessions.sourceDeletedAt })
    .from(sessions)
    .where(eq(sessions.id, sessionId));
  return session != null && session.at !== null;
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

const hex = (digests: readonly Buffer[]) =>
  sql`ARRAY[${sql.join(
    digests.map((digest) => sql`decode(${digest.toString("hex")}, 'hex')`),
    sql`, `,
  )}]::bytea[]`;

/** Of `exact` digests, the ones already met where the text stands. */
async function metAmong(
  tx: Database,
  digester: WebAddressDigester,
  place: Place,
  exact: readonly string[],
): Promise<Set<string>> {
  if (exact.length === 0) return new Set();
  const byRow = new Map(
    exact.map((one) => [digester.ofPerson(place, one).toString("hex"), one]),
  );
  // An answer in the talk itself quotes what any of the person's sessions met.
  const within =
    place.sessionId === undefined
      ? sql`true`
      : sql`(w.session_id = ${place.sessionId}::uuid
          OR ${topicOfSession(place.sessionId)})`;
  const rows = rowsOf<{ digest: string }>(
    await tx.execute(sql`
      SELECT DISTINCT encode(w.digest, 'hex') AS digest
      FROM ${webAddresses} w
      WHERE w.person_id = ${place.personId}::uuid AND w.kind = 'met'
        AND w.digest = ANY(${hex([...byRow.keys()].map((one) => Buffer.from(one, "hex")))})
        AND ${within} AND NOT ${topicTurnAskedInDeleted(sql`w.conversation_turn_id`)}`),
  );
  return new Set(rows.flatMap((row) => byRow.get(row.digest) ?? []));
}

/**
 * The rows that would make a found address the assistant's own words: every
 * condition on what is left out of what a session met stands here.
 */
function ownWords(
  digester: WebAddressDigester,
  source: WebAddressSource,
  { personId, sessionId }: { personId: string; sessionId: string },
  found: WebAddressDigests,
): { kind: WebAddressKind; digest: Buffer; inSession: boolean }[] {
  if (source === "person") return [];
  const wrote = (kind: "given" | "said", inSession: boolean) => ({
    kind,
    digest: digester.ofPerson({ personId }, found.loose),
    inSession,
  });
  if (source === "search") return [wrote("given", true)];
  const anywhere = [wrote("given", false), wrote("said", false)];
  if (source === "page") return anywhere;
  return [
    ...anywhere,
    {
      kind: "host" as const,
      digest: digester.ofSession(sessionId, found.host),
      inSession: true,
    },
    ...found.values.map((value) => ({
      kind: "value" as const,
      digest: digester.ofSession(sessionId, value),
      inSession: true,
    })),
  ];
}

/** Keeps the addresses a session came upon, less the assistant's own words. */
export async function keepMetAddresses(
  tx: Database,
  box: WebAddressBox,
  place: { personId: string; sessionId: string },
  source: WebAddressSource,
  found: readonly WebAddressDigests[],
): Promise<void> {
  if (found.length === 0) return;
  const digester = await webAddressDigester(tx, box);
  const rows = found.map((one) => ({
    exact: digester.ofPerson(place, one.exact),
    own: ownWords(digester, source, place, one),
  }));
  const asked = rows.flatMap(({ own }) => own.map(({ digest }) => digest));
  const written = new Map<string, Set<string | null>>();
  const writtenBefore = new Set<string>();
  for (let at = 0; at < asked.length; at += 5_000) {
    const digests = asked.slice(at, at + 5_000);
    const kept = await tx
      .select({
        kind: webAddresses.kind,
        digest: webAddresses.digest,
        sessionId: webAddresses.sessionId,
      })
      .from(webAddresses)
      .where(
        and(
          eq(webAddresses.personId, place.personId),
          inArray(webAddresses.digest, digests),
        ),
      );
    for (const row of kept) {
      const key = `${row.kind}:${Buffer.from(row.digest).toString("hex")}`;
      written.set(key, (written.get(key) ?? new Set()).add(row.sessionId));
    }
    // Read second: a deletion under way moves a row from there to here.
    const left = await tx
      .select({ digest: writtenWebAddresses.digest })
      .from(writtenWebAddresses)
      .where(
        and(
          eq(writtenWebAddresses.personId, place.personId),
          inArray(writtenWebAddresses.digest, digests),
        ),
      );
    for (const { digest } of left) {
      writtenBefore.add(Buffer.from(digest).toString("hex"));
    }
  }
  await keep(
    tx,
    place,
    rows
      .filter(
        ({ own }) =>
          !own.some(({ kind, digest, inSession }) => {
            const key = digest.toString("hex");
            const where = written.get(`${kind}:${key}`);
            return inSession
              ? where?.has(place.sessionId)
              : where !== undefined || writtenBefore.has(key);
          }),
      )
      .map(({ exact }) => ({ kind: "met" as const, digest: exact })),
  );
}

/** Keeps the addresses in a person's own words, in their session or talk. */
export async function keepPersonsAddresses(
  tx: Database,
  box: WebAddressBox,
  place: Place,
  words: string,
): Promise<void> {
  if (!hasAddress([words])) return;
  const digester = await webAddressDigester(tx, box);
  await keep(
    tx,
    place,
    [...webAddressesIn(words, { bare: true })].map((address) => ({
      kind: "met" as const,
      digest: digester.ofPerson(place, webAddressDigests(address).exact),
    })),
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
  if (!hasAddress(words)) return;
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

/**
 * Keeps the addresses in the events an assistant's session stores: what it
 * says, and what it gives a tool of the worker's own. What goes to any other
 * tool is kept before it leaves (`keepGivenToTool`).
 */
export async function keepWrittenAddresses(
  tx: Database,
  box: WebAddressBox,
  { sessionId }: { sessionId: string },
  stored: readonly { type: string; payload: unknown; neutral: unknown }[],
): Promise<void> {
  const texts = stored.flatMap((event) => {
    if (event.type !== "assistant" && event.type !== "tool_use") return [];
    const data = withStoredNeutralFields(event.payload, event.neutral);
    const call = eventToolCall(data);
    if (call === null) return eventText(data) ?? [];
    return call.name.startsWith("mcp__") ? [] : textsIn(call.input).values;
  });
  if (writtenAddressesIn(texts).size === 0) return;
  const personId = await assistantsPerson(tx, sessionId);
  if (personId === null) return;
  await keepSaidAddresses(tx, box, { personId, sessionId }, texts);
}

/** Asked first: most text holds none, and any agent's comes by here. */
const hasAddress = (texts: readonly string[]) =>
  texts.some((text) => webAddressesIn(text, { bare: true }).size > 0);

/**
 * Keeps what the assistant puts into a tool, before the tool runs. An address
 * the session had met already is not of its own making, and stays met.
 */
export async function keepGivenToTool(
  tx: Database,
  box: WebAddressBox,
  place: { personId: string; sessionId: string },
  given: GivenDigests,
): Promise<void> {
  if (given.addresses.length === 0 && given.values.length === 0) return;
  const digester = await webAddressDigester(tx, box);
  const met = await metAmong(
    tx,
    digester,
    place,
    given.addresses.map(({ exact }) => exact),
  );
  const own = given.addresses.filter(({ exact }) => !met.has(exact));
  await keep(tx, place, [
    ...own.flatMap(({ loose, host }) => [
      { kind: "given" as const, digest: digester.ofPerson(place, loose) },
      {
        kind: "host" as const,
        digest: digester.ofSession(place.sessionId, host),
      },
    ]),
    ...given.values.map((value) => ({
      kind: "value" as const,
      digest: digester.ofSession(place.sessionId, value),
    })),
  ]);
}

/** As `keepGivenToTool`, for the session a call is from: the assistant's alone. */
export async function keepGivenOfSession(
  tx: Database,
  box: WebAddressBox,
  sessionId: string,
  given: GivenDigests,
): Promise<void> {
  const personId = await assistantsPerson(tx, sessionId);
  if (personId !== null) {
    await keepGivenToTool(tx, box, { personId, sessionId }, given);
  }
}

/** What the egress proxy tells of, kept. */
export function createPostgresAssistantWebAddresses(
  db: Database,
  box: WebAddressBox,
): AssistantWebAddresses {
  return {
    keepGiven: ({ sessionId, given }) =>
      db.transaction((tx) => keepGivenOfSession(tx, box, sessionId, given)),
    keepFound: ({ sessionId, source, given, found }) =>
      db.transaction(async (tx) => {
        const personId = await assistantsPerson(tx, sessionId);
        if (personId === null) return;
        const place = { personId, sessionId };
        if (given !== undefined) await keepGivenToTool(tx, box, place, given);
        await keepMetAddresses(tx, box, place, source, found);
      }),
  };
}

/** Keeps the addresses the assistant wrote in an answer without having met. */
export async function keepSaidAddresses(
  tx: Database,
  box: WebAddressBox,
  place: Place,
  texts: readonly string[],
): Promise<void> {
  const said = [...writtenAddressesIn(texts)].map(webAddressDigests);
  await keepSaidDigests(tx, box, place, said);
}

/** As `keepSaidAddresses`, of a text read elsewhere. */
export async function keepSaidDigests(
  tx: Database,
  box: WebAddressBox,
  place: Place,
  said: readonly Pick<WebAddressDigests, "exact" | "loose">[],
): Promise<void> {
  if (said.length === 0) return;
  const digester = await webAddressDigester(tx, box);
  const met = await metAmong(
    tx,
    digester,
    place,
    said.map(({ exact }) => exact),
  );
  await keep(
    tx,
    place,
    said
      .filter(({ exact }) => !met.has(exact))
      .map(({ loose }) => ({
        kind: "said" as const,
        digest: digester.ofPerson(place, loose),
      })),
  );
}

/** Whether the session came upon this very address, in `webAddressOf`'s spelling. */
export async function sessionMetAddress(
  db: Database,
  box: WebAddressBox,
  place: { personId: string; sessionId: string },
  address: string,
): Promise<boolean> {
  const { exact } = webAddressDigests(address);
  const digester = await webAddressDigester(db, box);
  return (await metAmong(db, digester, place, [exact])).has(exact);
}

/**
 * Forgets the addresses of the rows `rows` selects of `w`, but for whose they
 * are and the digests of those the assistant wrote. Of an assistant that is
 * deleted nothing is left. Answers how many rows went.
 */
async function drop(tx: Database, rows: SQL): Promise<number> {
  const agentOf = sql`coalesce(
    (SELECT t.agent_id FROM conversation_topics t WHERE t.id = w.topic_id),
    (SELECT r.agent_id FROM ${sessions} s
      JOIN ${agentReleases} r ON r.id = s.agent_release_id
      WHERE s.id = w.session_id))`;
  // Held to the end, so that a deletion of the assistant comes before this
  // reads it, or after what is left here can be seen.
  await tx.execute(sql`
    SELECT 1 FROM ${agents} a
    WHERE a.id IN (SELECT ${agentOf} FROM ${webAddresses} w WHERE ${rows})
    FOR SHARE`);
  await tx.execute(sql`
    INSERT INTO ${writtenWebAddresses} (person_id, digest)
    SELECT DISTINCT w.person_id, w.digest FROM ${webAddresses} w
    WHERE ${rows} AND w.kind IN ('given', 'said')
      AND EXISTS (SELECT 1 FROM ${agents} a
        WHERE a.id = ${agentOf} AND a.deleted_at IS NULL)
    ORDER BY 1, 2
    ON CONFLICT DO NOTHING`);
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

/**
 * Forgets what is left of deleted sessions with this agent, if it is the
 * assistant: a workspace has one, so all that its members have left.
 */
export async function dropWrittenAddressesOfAssistant(
  tx: Database,
  agentId: string,
): Promise<void> {
  await tx.execute(sql`
    DELETE FROM ${writtenWebAddresses} w
    USING memberships m, ${agents} a
    WHERE a.id = ${agentId}::uuid AND a.kind = 'assistant'
      AND m.workspace_id = a.workspace_id AND w.person_id = m.user_id`);
}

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

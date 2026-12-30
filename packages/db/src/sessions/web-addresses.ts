import {
  addEventText,
  eventToolCall,
  withStoredNeutralFields,
} from "@werft-ai/contracts";
import type { AssistantWebAddresses } from "@werft-ai/platform";
import {
  addressesWithin,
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
import {
  sessionAskedInDeleted,
  topicTurnAskedInDeleted,
} from "./asked-places.ts";
import { isAssistantSession } from "./assistant-session.ts";
import type { WebAddressKind } from "./schema-web-reads.ts";
import {
  beginningOf,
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

type Row = { kind: WebAddressKind; digest: Buffer; beginnings?: bigint[] };

/** Kept in one order, so that two calls at once never wait on each other. */
async function keep(
  tx: Database,
  place: Place,
  rows: readonly Row[],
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

const hex = (digests: readonly Buffer[]) =>
  sql`ARRAY[${sql.join(
    digests.map((digest) => sql`decode(${digest.toString("hex")}, 'hex')`),
    sql`, `,
  )}]::bytea[]`;

/** Of these digests, the ones already met where the text stands. */
async function metAmong(
  tx: Database,
  digester: WebAddressDigester,
  place: Place,
  digests: readonly string[],
): Promise<Set<string>> {
  const met = new Set<string>();
  // An answer in the talk itself quotes what any of the person's sessions met.
  const within =
    place.sessionId === undefined
      ? sql`true`
      : sql`((w.session_id = ${place.sessionId}::uuid
            AND NOT ${sessionAskedInDeleted(place.sessionId)})
          OR ${topicOfSession(place.sessionId)})`;
  for (const some of batches(digests)) {
    const byRow = new Map(
      some.map((one) => [digester.ofPerson(place, one).toString("hex"), one]),
    );
    const rows = rowsOf<{ digest: string }>(
      await tx.execute(sql`
        SELECT DISTINCT encode(w.digest, 'hex') AS digest
        FROM ${webAddresses} w
        WHERE w.person_id = ${place.personId}::uuid AND w.kind = 'met'
          AND w.digest = ANY(${hex([...byRow.keys()].map((one) => Buffer.from(one, "hex")))})
          AND ${within} AND NOT ${topicTurnAskedInDeleted(sql`w.conversation_turn_id`)}`),
    );
    for (const row of rows) met.add(byRow.get(row.digest) ?? "");
  }
  return met;
}

function* batches<T>(all: Iterable<T>, size = 5_000): Generator<T[]> {
  let some: T[] = [];
  for (const one of all) {
    if (some.push(one) < size) continue;
    yield some;
    some = [];
  }
  if (some.length > 0) yield some;
}

/** What says that an address of this host was met, whatever its path. */
const hostMet = (address: string) =>
  `host ${webAddressDigests(new URL("/", address).href).exact}`;

/** The rows of a met address: itself, and that its host came up. */
const metRows = (
  digester: WebAddressDigester,
  place: Place,
  address: string,
): Row[] =>
  [webAddressDigests(address).exact, hostMet(address)].map((one) => ({
    kind: "met",
    digest: digester.ofPerson(place, one),
  }));

/** Which addresses are the assistant's own, whatever was made of them since. */
type OwnWords = (found: readonly WebAddressDigests[]) => Promise<Set<string>>;

/** The part of `beginnings` that says a written address has this host. */
const ofHost = (digester: WebAddressDigester, place: Place, host: string) =>
  beginningOf(digester.ofPerson(place, `host ${host}`));

/**
 * What makes a found address the assistant's own words: every condition on
 * what is left out of what a session met stands here. It is one the assistant
 * wrote first, or goes on from one, or is one cut short. Of a tool's, so is
 * one with a host, or a value behind its `?`, that went into a tool of the
 * session.
 */
function ownWords(
  tx: Database,
  digester: WebAddressDigester,
  source: WebAddressSource,
  place: { personId: string; sessionId: string },
): OwnWords {
  const { personId, sessionId } = place;
  if (source === "person") return async () => new Set();
  const wrote =
    source === "search"
      ? sql`SELECT w.digest, w.beginnings FROM ${webAddresses} w
          WHERE w.session_id = ${sessionId}::uuid AND w.kind = 'given'`
      : // In one statement: a deletion moves a row from the first to the second.
        sql`SELECT w.digest, w.beginnings FROM ${webAddresses} w
          WHERE w.person_id = ${personId}::uuid AND w.kind IN ('given', 'said')
          UNION ALL
          SELECT w.digest, w.beginnings FROM ${writtenWebAddresses} w
          WHERE w.person_id = ${personId}::uuid`;
  /** Of these, the digests a written address has as its whole. */
  const wholes = async (digests: Iterable<Buffer>) => {
    const written = new Set<string>();
    for (const some of batches(digests)) {
      const rows = await tx.execute(sql`
        SELECT DISTINCT encode(w.digest, 'hex') AS digest FROM (${wrote}) w
        WHERE w.digest = ANY(${hex(some)})`);
      for (const row of rowsOf<{ digest: string }>(rows)) {
        written.add(row.digest);
      }
    }
    return written;
  };
  /** Of these, the ones a written address begins with. */
  const begun = async (beginnings: Iterable<bigint>) => {
    const written = new Set<string>();
    for (const some of batches(beginnings)) {
      const asked = sql`${`{${some.join(",")}}`}::bigint[]`;
      const rows = await tx.execute(sql`
        SELECT DISTINCT b.beginning::text AS beginning
        FROM (${wrote}) w, unnest(w.beginnings) AS b(beginning)
        WHERE w.beginnings && ${asked} AND b.beginning = ANY(${asked})`);
      for (const row of rowsOf<{ beginning: string }>(rows)) {
        written.add(row.beginning);
      }
    }
    return written;
  };
  const putIn = async (found: readonly WebAddressDigests[]) => {
    const asked = new Map<string, string[]>();
    const add = (kind: string, one: string, address: string) => {
      const key = `${kind}:${digester.ofSession(sessionId, one).toString("hex")}`;
      asked.set(key, [...(asked.get(key) ?? []), address]);
    };
    for (const { address, host, values } of found) {
      add("host", host, address);
      for (const value of values) add("value", value, address);
    }
    const own: string[] = [];
    for (const some of batches(asked.keys())) {
      const rows = await tx
        .select({ kind: webAddresses.kind, digest: webAddresses.digest })
        .from(webAddresses)
        .where(
          and(
            eq(webAddresses.sessionId, sessionId),
            inArray(webAddresses.kind, ["host", "value"]),
            inArray(
              webAddresses.digest,
              some.map((key) => Buffer.from(key.split(":")[1] ?? "", "hex")),
            ),
          ),
        );
      for (const { kind, digest } of rows) {
        const key = `${kind}:${Buffer.from(digest).toString("hex")}`;
        own.push(...(asked.get(key) ?? []));
      }
    }
    return own;
  };
  return async (found) => {
    const own = new Set(source === "tool" ? await putIn(found) : []);
    const left = found.filter(({ address }) => !own.has(address));
    // A host first: most are of one the assistant wrote no address of.
    const hosts = new Map(
      left.map(({ letters }) => {
        const [host = ""] = letters.split("/", 1);
        return [host, digester.beginnings(place, host)] as const;
      }),
    );
    const [written, cut] = [
      await wholes([...hosts.values()].flat()),
      await begun(
        [...hosts].flatMap(([host, beginnings]) => [
          ofHost(digester, place, host),
          ...beginnings.slice(-1).map(beginningOf),
        ]),
      ),
    ];
    const deep: { address: string; host: string; rest: string }[] = [];
    for (const { address, letters } of left) {
      const [host = ""] = letters.split("/", 1);
      const beginnings = hosts.get(host) ?? [];
      const last = beginnings.at(-1);
      if (
        beginnings.some((one) => written.has(one.toString("hex"))) ||
        (letters === host && last && cut.has(`${beginningOf(last)}`))
      ) {
        own.add(address);
      } else if (
        letters !== host &&
        cut.has(`${ofHost(digester, place, host)}`)
      ) {
        deep.push({ address, host, rest: letters.slice(host.length) });
      }
    }
    for (const some of batches(deep, 50)) {
      const read = some.map(({ address, host, rest }) => ({
        address,
        beginnings: digester.beginnings(place, rest, hosts.get(host)?.at(-1)),
      }));
      const wholesOf = await wholes(read.flatMap((one) => one.beginnings));
      const cutOf = await begun(
        read.flatMap((one) => one.beginnings.slice(-1).map(beginningOf)),
      );
      for (const { address, beginnings } of read) {
        const last = beginnings.at(-1);
        if (
          beginnings.some((one) => wholesOf.has(one.toString("hex"))) ||
          (last && cutOf.has(`${beginningOf(last)}`))
        ) {
          own.add(address);
        }
      }
    }
    return own;
  };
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
  const own = await ownWords(tx, digester, source, place)(found);
  await keep(
    tx,
    place,
    found
      .filter(({ address }) => !own.has(address))
      .flatMap(({ address }) => metRows(digester, place, address)),
  );
}

/**
 * The rows of the addresses the assistant wrote without having met them. Of
 * one that goes on from a met address only what is past it is the assistant's:
 * the met one stays met, however short this is cut. The host alone of one that
 * was met says nothing new.
 */
async function writtenRows(
  tx: Database,
  digester: WebAddressDigester,
  place: Place,
  kind: "given" | "said",
  addresses: readonly string[],
): Promise<(Row & { address: string })[]> {
  const read = [...new Set(addresses)].map((address) => ({
    address,
    within: addressesWithin(address),
  }));
  const met = await metAmong(
    tx,
    digester,
    place,
    read.flatMap(({ address, within }) => [...within.keys(), hostMet(address)]),
  );
  return read.flatMap(({ address, within }) => {
    const { letters } = webAddressDigests(address);
    const known = Math.max(
      met.has(hostMet(address)) ? new URL(address).host.length : 0,
      ...[...within]
        .filter(([exact]) => met.has(exact))
        .map(([, one]) => webAddressDigests(one).letters.length),
    );
    if (known >= letters.length) return [];
    const beginnings = digester.beginnings(place, letters);
    return {
      address,
      kind,
      digest: beginnings.at(-1) as Buffer,
      beginnings: [
        ofHost(digester, place, new URL(address).host),
        ...beginnings.slice(known).map(beginningOf),
      ],
    };
  });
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
    [...webAddressesIn(words, { bare: true })].flatMap((address) =>
      metRows(digester, place, address),
    ),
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
  const texts: string[] = [];
  for (const event of stored) {
    if (event.type !== "assistant" && event.type !== "tool_use") continue;
    const data = withStoredNeutralFields(event.payload, event.neutral);
    const call = eventToolCall(data);
    // A long answer's parts are one text: one may end within an address.
    if (call === null) addEventText(texts, data);
    else if (!call.name.startsWith("mcp__")) {
      texts.push(...textsIn(call.input).values);
    }
  }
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
  const own = await writtenRows(tx, digester, place, "given", given.addresses);
  await keep(tx, place, [
    ...own.flatMap(({ address, ...row }) => [
      row,
      {
        kind: "host" as const,
        digest: digester.ofSession(
          place.sessionId,
          webAddressDigests(address).host,
        ),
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
        await keepMetAddresses(
          tx,
          box,
          place,
          source,
          found.map(webAddressDigests),
        );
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
  await keepSaid(tx, box, place, [...writtenAddressesIn(texts)]);
}

/** As `keepSaidAddresses`, of a text read elsewhere. */
export async function keepSaid(
  tx: Database,
  box: WebAddressBox,
  place: Place,
  addresses: readonly string[],
): Promise<void> {
  if (addresses.length === 0) return;
  const digester = await webAddressDigester(tx, box);
  const rows = await writtenRows(tx, digester, place, "said", addresses);
  await keep(
    tx,
    place,
    rows.map(({ address: _, ...row }) => row),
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
    INSERT INTO ${writtenWebAddresses} AS kept (person_id, digest, beginnings)
    SELECT DISTINCT ON (w.person_id, w.digest)
      w.person_id, w.digest, w.beginnings
    FROM ${webAddresses} w
    WHERE ${rows} AND w.kind IN ('given', 'said')
      AND EXISTS (SELECT 1 FROM ${agents} a
        WHERE a.id = ${agentOf} AND a.deleted_at IS NULL)
    ORDER BY 1, 2, cardinality(w.beginnings) DESC
    -- What was met of it by one session was not by another: the most of it.
    ON CONFLICT (person_id, digest) DO UPDATE SET beginnings = excluded.beginnings
      WHERE cardinality(excluded.beginnings) > cardinality(kept.beginnings)`);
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

import { addressCode } from "@werft-ai/contracts";
import {
  type AddressReader,
  namedAddressOf,
  type StatusStopped,
} from "@werft-ai/platform";
import { type SQL, sql } from "drizzle-orm";
import { userKindNow } from "../access-control/index.ts";
import type { Database } from "../queries.ts";
import {
  refusedInTurns,
  type TurnRef,
  toldInTurns,
  turnsAskedByEach,
} from "../sessions/index.ts";
import { rowsOf } from "../statement-rows.ts";
import { sourcesStand } from "./deleted-sources.ts";
import { POST_DELETED, TAKEN_BY_SLACK } from "./input-texts.ts";

/** A turn an address was refused in, or was not reached from. */
type StoppedIn = {
  session_id: string;
  sequence: number;
  /** As the turn stores them. */
  sources: unknown;
};
type Stopped = StoppedIn & { address: string };
type Shown = (stopped: Stopped) => boolean;

/** `stopped`, by its turn, the latest first: none whose sources Slack deleted. */
const inTurns = async <Row>(
  db: Database,
  workspaceId: string,
  stopped: SQL,
): Promise<(StoppedIn & Row)[]> =>
  rowsOf<StoppedIn & Row>(
    await db.execute(sql`
      SELECT s.*, t.session_id, t.sequence, t.sources
      FROM ${stopped} s JOIN turns t ON t.id = s.turn_id
      WHERE ${sourcesStand(sql`t.sources`, sql`${workspaceId}::uuid`)}
      ORDER BY t.sequence DESC`),
  );

/** Whether the reader may be told of it: `AddressReader`. */
async function toldTo(
  db: Database,
  workspaceId: string,
  { userId, manages }: AddressReader,
  all: readonly StoppedIn[],
): Promise<Shown> {
  if (manages) return () => true;
  if ((await userKindNow(db, workspaceId, userId)) !== "member")
    return () => false;
  const turnOf = ({ session_id, sequence }: StoppedIn) => ({
    sessionId: session_id,
    sequence,
  });
  const theirs = await turnsAskedByEach(db, all.map(turnOf), [userId]);
  const keyOf = (turn: TurnRef) => `${turn.sessionId}:${turn.sequence}`;
  const asked = new Set(theirs.get(userId)?.map(keyOf));
  return (stopped) => asked.has(keyOf(turnOf(stopped)));
}

/** By session, each address `shown` lets be told, with the sources of its turn. */
function toldOf(all: readonly Stopped[], shown: Shown) {
  const told = new Map<string, Map<string, unknown>>();
  for (const stopped of all) {
    const { session_id, address, sources } = stopped;
    const ofSession = told.get(session_id) ?? new Map<string, unknown>();
    if (ofSession.has(address) || !shown(stopped)) continue;
    told.set(session_id, ofSession.set(address, sources));
  }
  return told;
}

const refusedOf = (
  db: Database,
  workspaceId: string,
  sessionIds: readonly string[],
) => inTurns<{ address: string }>(db, workspaceId, refusedInTurns(sessionIds));

/** The addresses each of these sessions was refused that `reader` may be told. */
export const addressesToldTo = async (
  db: Database,
  workspaceId: string,
  sessionIds: readonly string[],
  reader: AddressReader | null,
): Promise<ReadonlyMap<string, ReadonlyMap<string, unknown>>> => {
  if (reader === null || sessionIds.length === 0) return new Map();
  const refused = await refusedOf(db, workspaceId, sessionIds);
  return toldOf(refused, await toldTo(db, workspaceId, reader, refused));
};

/**
 * Whether a notice in the session's thread that all who read it see names what
 * the turn was refused. One shown to a person alone, or that says only that
 * something was refused, names it to nobody else.
 */
async function namedInThread(db: Database, sessionId: string): Promise<Shown> {
  const lines = rowsOf<{ turn: number; text: string }>(
    await db.execute(sql`
      SELECT o.sources_turn AS turn, fact ->> 'text' AS text
      FROM slack_outbox o
      CROSS JOIN LATERAL jsonb_array_elements(
        CASE WHEN jsonb_typeof(o.body -> 'facts') = 'array'
          THEN o.body -> 'facts' ELSE '[]'::jsonb END) fact
      WHERE o.session_id = ${sessionId}::uuid AND o.slack_user_id IS NULL
        AND ${TAKEN_BY_SLACK} AND NOT ${POST_DELETED}
        AND fact ->> 'tells' = 'egressDenied'`),
  );
  return ({ sequence, address }) => {
    const port = address.lastIndexOf(":");
    const code = addressCode({
      host: address.slice(0, port),
      port: Number(address.slice(port + 1)),
    });
    return lines.some(
      ({ turn, text }) => turn === sequence && text.includes(code),
    );
  };
}

/** `WerftStatusStore.addressesTold` of one session. */
export const sessionAddressesTold =
  (db: Database) =>
  async (
    { workspaceId, sessionId }: { workspaceId: string; sessionId: string },
    reader: AddressReader | null,
  ): Promise<ReadonlyMap<string, unknown>> => {
    const [refused, unreached, named] = await Promise.all([
      refusedOf(db, workspaceId, [sessionId]),
      inTurns<Pick<StatusStopped, "error"> & { names: string[] }>(
        db,
        workspaceId,
        toldInTurns(sessionId),
      ),
      namedInThread(db, sessionId),
    ]);
    const stopped = [
      ...refused,
      ...unreached.flatMap(({ error, names, ...turn }) =>
        (namedAddressOf(error, names)?.addresses ?? []).map((address) => ({
          ...turn,
          address,
        })),
      ),
    ];
    const theirs =
      reader === null
        ? () => false
        : await toldTo(db, workspaceId, reader, stopped);
    const told = toldOf(stopped, (one) => named(one) || theirs(one));
    return told.get(sessionId) ?? new Map();
  };

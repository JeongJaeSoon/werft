import { messages, type PGlite, protocol } from "@electric-sql/pglite";

// Shorter statements are planned in a millisecond. Claiming from the Slack
// outbox is 170 KB of SQL, and planning it took 75 ms of each call here and
// more on a CI runner.
const LONG = 2 * 1024;

const PARSE = "P".charCodeAt(0);
const DESCRIBE = "D".charCodeAt(0);
const BIND = "B".charCodeAt(0);
const QUERY = "Q".charCodeAt(0);
// Where a message's first field begins: after its type and its length.
const FIELDS = 5;

export interface LongPlans {
  /** For a database put back to how it was: what was named since is gone. */
  forget(): void;
  /**
   * Plans, in a database nobody uses, the long statements that two tests have
   * asked by now. True when there was one: the database is worth remembering
   * anew, and then no later test plans it.
   */
  settle(): Promise<boolean>;
}

/**
 * Has `client` name its long statements and plan each once, for any values, as
 * PostgreSQL may for a server's prepared statements. `PGlite.query` sends each
 * as the unnamed one, which is parsed and planned at every call, and for the
 * longest of them PostgreSQL by itself goes on planning for the values given.
 *
 * A statement called again can answer otherwise than a fresh one in three cases:
 * a time literal after the time zone changed, the literal 'now', and a column
 * narrowed from bigint to int.
 */
export function keepLongPlans(client: PGlite): LongPlans {
  /** The statements every test finds planned, and those named in this one too. */
  const settled = new Map<string, string>();
  let names = new Map<string, string>();
  /** In how many databases each was asked, till it is settled or cannot be. */
  const asked = new Map<string, number>();
  let count = 0;
  /** The name the unnamed statement of the query now running goes by. */
  let named: string | undefined;
  const send = client.execProtocol.bind(client);

  /** As the server was last told; unknown once a rollback may have undone it. */
  let anyValues: boolean | undefined = false;
  const planForAnyValues = async (wanted: boolean) => {
    if (anyValues === wanted) return;
    const mode = wanted ? "force_generic_plan" : "auto";
    try {
      await send(protocol.serialize.query(`SET plan_cache_mode = ${mode}`));
      anyValues = wanted;
    } catch (error) {
      // In a transaction that failed already the next message says so itself.
      if (!(error instanceof messages.DatabaseError)) throw error;
    }
  };

  client.execProtocol = async (message, options) => {
    if (message[0] === PARSE) {
      named = undefined;
      const end = message.indexOf(0, FIELDS + 1);
      // Only one that has no name of its own and leaves its types to the server.
      if (
        message.length < LONG ||
        message[FIELDS] !== 0 ||
        message[end + 1] !== 0 ||
        message[end + 2] !== 0
      ) {
        await planForAnyValues(false);
        return send(message, options);
      }
      const text = new TextDecoder().decode(message.subarray(FIELDS + 1, end));
      const known = names.get(text);
      if (known) {
        named = known;
        return { messages: [], data: new Uint8Array() };
      }
      count += 1;
      const name = `long_${count}`;
      const parsed = await send(
        protocol.serialize.parse({ name, text }),
        options,
      );
      names.set(text, name);
      asked.set(text, (asked.get(text) ?? 0) + 1);
      named = name;
      return parsed;
    }
    if (named && message[0] === DESCRIBE && message[FIELDS] === 0x53) {
      const name = named;
      return send(protocol.serialize.describe({ type: "S", name }), options);
    }
    if (named && message[0] === BIND) {
      await planForAnyValues(true);
      // The portal has no name either: the statement's follows its end.
      const at = FIELDS + 1;
      const bind = Buffer.concat([
        message.subarray(0, at),
        Buffer.from(named),
        message.subarray(at),
      ]);
      bind.writeInt32BE(bind.length - 1, 1);
      return send(bind, options);
    }
    if (message[0] === QUERY) {
      await planForAnyValues(false);
      const start = message.subarray(FIELDS, FIELDS + 32);
      if (/^\s*rollback/i.test(new TextDecoder().decode(start))) {
        anyValues = undefined;
      }
    }
    return send(message, options);
  };

  /** Names and plans `text`, or nothing when it is not one of this schema's. */
  const plan = async (text: string): Promise<string | undefined> => {
    count += 1;
    const name = `long_${count}`;
    try {
      await send(protocol.serialize.parse({ name, text }));
      const described = await send(
        protocol.serialize.describe({ type: "S", name }),
      );
      const values = described.messages.flatMap((of) =>
        of instanceof messages.ParameterDescriptionMessage
          ? of.dataTypeIDs.map(() => null)
          : [],
      );
      await send(protocol.serialize.bind({ statement: name, values }));
      return name;
    } catch (error) {
      if (!(error instanceof messages.DatabaseError)) throw error;
      return undefined;
    } finally {
      await send(protocol.serialize.sync());
    }
  };

  return {
    forget() {
      names = new Map(settled);
      named = undefined;
      anyValues = false;
    },
    async settle() {
      let found = false;
      for (const [text, databases] of asked) {
        if (databases < 2) continue;
        asked.delete(text);
        await planForAnyValues(true);
        const name = await plan(text);
        if (name === undefined) continue;
        settled.set(text, name);
        names.set(text, name);
        found = true;
      }
      await planForAnyValues(false);
      return found;
    },
  };
}

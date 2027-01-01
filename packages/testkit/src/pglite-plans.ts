import { type PGlite, protocol } from "@electric-sql/pglite";

// Shorter statements are planned in a millisecond or two. Claiming from the
// Slack outbox is 160 KB of SQL, and planning it took 150 ms of each call.
const LONG = 16 * 1024;

const PARSE = "P".charCodeAt(0);
const DESCRIBE = "D".charCodeAt(0);
const BIND = "B".charCodeAt(0);
// Where a message's first field begins: after its type and its length.
const FIELDS = 5;

/**
 * Has `client` name its long statements, so PostgreSQL may keep their plans as
 * it does for a server's prepared statements. `PGlite.query` sends each as the
 * unnamed one, which is parsed and planned at every call.
 *
 * A statement called again can answer otherwise than a fresh one in three cases:
 * a time literal after the time zone changed, the literal 'now', and a column
 * narrowed from bigint to int.
 *
 * Returns what forgets the names, for a database put back to before them.
 */
export function keepLongPlans(client: PGlite): () => void {
  const names = new Map<string, string>();
  /** The name the unnamed statement of the query now running goes by. */
  let named: string | undefined;
  const send = client.execProtocol.bind(client);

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
        return send(message, options);
      }
      const text = new TextDecoder().decode(message.subarray(FIELDS + 1, end));
      const known = names.get(text);
      if (known) {
        named = known;
        return { messages: [], data: new Uint8Array() };
      }
      const name = `long_${names.size + 1}`;
      const parsed = await send(
        protocol.serialize.parse({ name, text }),
        options,
      );
      names.set(text, name);
      named = name;
      return parsed;
    }
    if (named && message[0] === DESCRIBE && message[FIELDS] === 0x53) {
      const name = named;
      return send(protocol.serialize.describe({ type: "S", name }), options);
    }
    if (named && message[0] === BIND) {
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
    return send(message, options);
  };

  return () => {
    names.clear();
    named = undefined;
  };
}

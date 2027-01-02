import { createServer, type Socket } from "node:net";
import { migratedPGlite } from "./pglite.ts";

const int32 = (value: number) => {
  const bytes = Buffer.alloc(4);
  bytes.writeInt32BE(value);
  return bytes;
};
const message = (type: string, body: Buffer) =>
  Buffer.concat([Buffer.from(type), int32(body.length + 4), body]);

const SSL_REQUEST = 80877103;
const IDLE = 0x49;
const ROLLBACK = message("Q", Buffer.from("ROLLBACK\0"));
const WELCOME = Buffer.concat([
  message("R", int32(0)),
  ...Object.entries({
    server_version: "17.5",
    client_encoding: "UTF8",
    DateStyle: "ISO, MDY",
    TimeZone: "UTC",
    integer_datetimes: "on",
    standard_conforming_strings: "on",
  }).map(([name, value]) => message("S", Buffer.from(`${name}\0${value}\0`))),
  message("K", Buffer.concat([int32(1), int32(1)])),
  message("Z", Buffer.from([IDLE])),
]);

/**
 * PostgreSQL's wire protocol in front of a migrated PGlite, for a process that
 * only takes a database URL. PGlite is a single session, so connections take
 * turns: one holds it until its transaction ends. Session state (SET, LISTEN,
 * session advisory locks) is therefore shared by every connection.
 */
export async function servePGlite() {
  const client = await migratedPGlite();
  let last: Promise<void> = Promise.resolve();
  const turn = async () => {
    const before = last;
    const { promise, resolve } = Promise.withResolvers<void>();
    last = promise;
    await before;
    return resolve;
  };

  const serve = (socket: Socket) => {
    let started = false;
    let input = Buffer.alloc(0);
    let batch: Buffer[] = [];
    let release: (() => void) | undefined;
    let work = Promise.resolve();
    const run = async (bytes: Buffer) => {
      release ??= await turn();
      const answer = Buffer.from(
        await client.execProtocolRaw(bytes, { syncToFs: false }),
      );
      if (!socket.destroyed) socket.write(answer);
      // A batch ends in ReadyForQuery, whose last byte is the transaction's
      // state.
      if (answer.at(-1) === IDLE) {
        release();
        release = undefined;
      }
    };
    /** The next whole message in `input`; the first has no type byte. */
    const next = () => {
      const start = started ? 1 : 0;
      if (input.length < start + 4) return;
      const length = input.readInt32BE(start) + start;
      if (input.length < length) return;
      const whole = Buffer.from(input.subarray(0, length));
      input = input.subarray(length);
      return whole;
    };
    socket.on("error", () => {});
    socket.on("close", () => {
      work = work.then(() => (release ? run(ROLLBACK) : undefined));
    });
    socket.on("data", (chunk) => {
      input = Buffer.concat([input, chunk as Buffer]);
      for (let one = next(); one; one = next()) {
        if (!started) {
          started = one.readInt32BE(4) !== SSL_REQUEST;
          socket.write(started ? WELCOME : "N");
          continue;
        }
        const type = String.fromCharCode(one[0] as number);
        if (type === "X") {
          socket.end();
          return;
        }
        batch.push(one);
        // Query and Sync are what PostgreSQL answers with ReadyForQuery.
        if (type === "Q" || type === "S") {
          const bytes = Buffer.concat(batch);
          batch = [];
          work = work.then(() => run(bytes)).catch(() => void socket.destroy());
        }
      }
    });
  };

  const server = createServer(serve);
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const { port } = server.address() as { port: number };
  return {
    url: `postgres://postgres@127.0.0.1:${port}/postgres`,
    async close() {
      server.close();
      await client.close();
    },
  };
}

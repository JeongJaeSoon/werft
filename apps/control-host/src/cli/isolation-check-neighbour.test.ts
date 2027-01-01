import { describe, expect, test } from "bun:test";
import {
  isolationCheckNeighbourMain,
  type Kernel,
} from "./isolation-check-neighbour.ts";

const INCOMPLETE = 0x01;
const REACHABLE = 0x02;
const STALE = 0x04;
const DELAY = 0x08;
const PROBE = 0x10;
const FAILED = 0x20;
const NOARP = 0x40;
const PERMANENT = 0x80;

const NODE = "fe80::1:2%eth0";
const NODE_HEX = "fe800000000000000000000000010002";
const OTHER_HEX = "fe800000000000000000000000010003";

/** One netlink message, as the kernel lays it out. */
function message(type: number, body: Buffer): Buffer {
  const header = Buffer.alloc(16);
  header.writeUInt32LE(16 + body.length, 0);
  header.writeUInt16LE(type, 4);
  return Buffer.concat([header, body]);
}
const DONE = message(3, Buffer.alloc(4));
const REFUSED = message(2, Buffer.alloc(20));

/** An RTM_NEWNEIGH: its link, its state, and a link-layer address before the address. */
function entry(hex: string, state: number, link = 2): Buffer {
  const body = Buffer.alloc(12);
  body[0] = 10;
  body.writeInt32LE(link, 4);
  body.writeUInt16LE(state, 8);
  const mac = Buffer.from("0a00020002000000000100".padEnd(24, "0"), "hex");
  return message(
    28,
    Buffer.concat([
      body,
      mac,
      Buffer.from("14000100", "hex"),
      Buffer.from(hex, "hex"),
    ]),
  );
}

function run(datagrams: Buffer[], address = NODE) {
  const out: string[] = [];
  const err: string[] = [];
  const left = [...datagrams];
  const kernel: Kernel = {
    dump: () => () => {
      const datagram = left.shift();
      if (datagram === undefined) throw new Error("nothing more to read");
      return datagram;
    },
    holds: () => false,
    linkIndex: (name) => ({ eth0: 2, eth1: 3 })[name] ?? 0,
    oneHop: () => undefined,
  };
  return main(["--address", address], kernel, out, err);
}
function main(
  argv: string[],
  kernel: Kernel,
  out: string[] = [],
  err: string[] = [],
) {
  const exit = isolationCheckNeighbourMain(argv, {
    err: (line) => err.push(line),
    kernel: () => kernel,
    out: (line) => out.push(line),
  });
  return { err, exit, out };
}

/** One control message, as the kernel lays it out. */
function control(type: number, body: Buffer, level = 0): Buffer {
  const message = Buffer.alloc((16 + body.length + 7) & ~7);
  message.writeUInt32LE(16 + body.length, 0);
  message.writeUInt32LE(level, 8);
  message.writeUInt32LE(type, 12);
  message.set(body, 16);
  return message;
}
/** The error a one-hop packet came back with. */
function returned({
  by = [10, 0, 0, 1],
  family = 2,
  level = 0,
  origin = 2,
  type = 11,
} = {}): Buffer {
  const body = Buffer.alloc(32);
  body[4] = origin;
  body[5] = type;
  body.writeUInt16LE(family, 16);
  body.set(by, 20);
  return control(11, body, level);
}
/** The timestamp option it brought back: filled in, its pointer is 13. */
const option = (bytes: number[] = [], level = 0) =>
  control(
    6,
    Buffer.from(Object.assign([68, 12, 13, 3, 10, 0, 0, 7, 0, 0, 0, 9], bytes)),
    level,
  );
function gateway(
  oneHop: Kernel["oneHop"],
  argv = ["--gateway", "10.0.0.7"],
  own = "10.1.0.2",
) {
  const dump = () => {
    throw new Error("no table to read");
  };
  const holds = (address: string) => address === own;
  return main(argv, { dump, holds, linkIndex: () => 0, oneHop });
}
const OK = { err: [], exit: 0, out: ["ok"] };
const NOT_SAID = { err: [], exit: 0, out: [] };
const said = (datagrams: Buffer[], address?: string) => {
  const { exit, out } = run(datagrams, address);
  return [exit, ...out];
};

describe("the isolation-check-neighbour command", () => {
  test("an entry its owner filled is an owner, however long ago it answered", () => {
    for (const state of [REACHABLE, STALE, DELAY, PROBE]) {
      expect(said([entry(NODE_HEX, state), DONE])).toEqual([0, "ok"]);
    }
  });

  test("an entry with no answer, or written without one, is no owner", () => {
    for (const state of [INCOMPLETE, FAILED, NOARP, PERMANENT]) {
      expect(said([entry(NODE_HEX, state), DONE])).toEqual([0]);
    }
    expect(said([DONE])).toEqual([0]);
  });

  test("another neighbour's answer is not the address's", () => {
    expect(
      said([
        Buffer.concat([entry(NODE_HEX, FAILED), entry(OTHER_HEX, REACHABLE)]),
        entry(NODE_HEX, REACHABLE, 3),
        DONE,
      ]),
    ).toEqual([0]);
  });

  test("an address off the Pod's links has no owner to read, its gateway's answer or not", () => {
    expect(said([entry(NODE_HEX, REACHABLE), DONE], "2001:db8::7")).toEqual([
      0,
    ]);
  });

  test("the entry is found behind others, in a later datagram", () => {
    expect(
      said([
        entry(OTHER_HEX, FAILED),
        Buffer.concat([entry(OTHER_HEX, STALE, 3), entry(NODE_HEX, STALE)]),
        DONE,
      ]),
    ).toEqual([0, "ok"]);
  });

  test("a table not read to its end says nothing, and no address", () => {
    for (const [datagrams, address] of [
      [[entry(NODE_HEX, REACHABLE), REFUSED, DONE], NODE],
      [[entry(NODE_HEX, REACHABLE)], NODE],
      [[entry(NODE_HEX, REACHABLE), DONE], "fe80::1:2%gone"],
    ] as const) {
      expect(run([...datagrams], address)).toEqual({
        err: ["isolation-check-neighbour: the neighbour table was not read"],
        exit: 1,
        out: [],
      });
    }
  });

  test("a gateway that fills in the option holds the address, whatever address it sends from", () => {
    const asked: number[][] = [];
    const oneHop = (options: Buffer) => {
      asked.push([...options]);
      return Buffer.concat([option(), returned()]);
    };
    expect(gateway(oneHop)).toEqual(OK);
    expect(asked).toEqual([[68, 12, 5, 3, 10, 0, 0, 7, 0, 0, 0, 0]]);
  });

  test("a gateway that sends from the address holds it, one that drops the option too", () => {
    const node = returned({ by: [10, 0, 0, 7] });
    expect(gateway(() => node)).toEqual(OK);
    expect(
      gateway((options) => (options.length === 0 ? node : undefined)),
    ).toEqual(OK);
  });

  test("anything else that comes back, or nothing, does not say so", () => {
    const by = [10, 0, 0, 7];
    for (const message of [
      undefined,
      Buffer.alloc(0),
      returned(),
      returned({ by }).subarray(0, 39),
      returned({ by, family: 10 }),
      returned({ by, level: 41 }),
      returned({ by, origin: 1 }),
      returned({ by, type: 3 }),
      // The option without the error, or with another kind of error.
      option(),
      Buffer.concat([option(), returned({ origin: 1 })]),
      Buffer.concat([option(), returned({ type: 3 })]),
      // Brought back as it was sent, or for another address.
      Buffer.concat([option([68, 12, 5]), returned()]),
      Buffer.concat([option([68, 12, 13, 3, 10, 0, 0, 8]), returned()]),
      // No timestamp option that names addresses.
      Buffer.concat([option([7]), returned()]),
      Buffer.concat([option([68, 12, 13, 1]), returned()]),
      Buffer.concat([option([], 41), returned()]),
    ]) {
      expect(gateway(() => message)).toEqual(NOT_SAID);
    }
  });

  test("the Pod's own address is not its gateway's", () => {
    const filled = () => Buffer.concat([option(), returned()]);
    expect(gateway(filled, undefined, "10.0.0.7")).toEqual(NOT_SAID);
  });

  test("a gateway that could not be asked says nothing, and no address", () => {
    expect(
      gateway(() => {
        throw new Error("10.0.0.7");
      }),
    ).toEqual({
      err: ["isolation-check-neighbour: the gateway was not asked"],
      exit: 1,
      out: [],
    });
  });

  test("what is no IPv4 address, or both questions at once, is a usage error", () => {
    for (const argv of [
      ["--gateway", ""],
      ["--gateway", "2001:db8::7"],
      ["--gateway", "10.0.0.7", "--address", NODE],
    ]) {
      expect(gateway(() => returned(), argv)).toMatchObject({
        exit: 2,
        out: [],
      });
    }
  });

  test("what is no IPv6 address is a usage error", () => {
    for (const address of ["", "10.0.0.7", "::ffff:10.0.0.7", "node"]) {
      expect(said([DONE], address)).toEqual([2]);
    }
  });
});

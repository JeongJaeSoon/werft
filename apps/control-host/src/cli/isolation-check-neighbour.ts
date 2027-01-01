import { dlopen, FFIType } from "bun:ffi";
import { isIPv6 } from "node:net";
import { printError, startProcess } from "@werft-ai/observability";
import { LOG_SERVICES } from "../role-start.ts";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";

/**
 * Tells the isolation check whether an address that gave no answer has an
 * owner: silence from an address nobody holds says nothing about a policy. It
 * reads the address's own entry in this Pod's neighbour table, over rtnetlink.
 * An address behind a gateway has no entry, so it is never said to have one.
 */

const NAME = "isolation-check-neighbour";

export const USAGE = `Usage: bun run apps/control-host/src/cli/isolation-check-neighbour.ts --address <IPv6 address>[%<interface>]
  Says whether the address, on a link of this Pod, has an owner that answered for it. Sends
  nothing to the network: try a connection to the address first.
Output: "ok" on stdout when it has; nothing when it has not, or is not on a link
Exit codes: 0 read; 1 not read; 2 usage`;

// <linux/rtnetlink.h>, <linux/neighbour.h>
const AF_INET6 = 10;
const NLMSG_ERROR = 2;
const NLMSG_DONE = 3;
const RTM_NEWNEIGH = 28;
const RTM_GETNEIGH = 30;
/** NLM_F_REQUEST | NLM_F_DUMP */
const DUMP_REQUEST = 0x301;
const NDA_DST = 1;
/**
 * REACHABLE, STALE, DELAY and PROBE: the states of an entry its owner filled.
 * INCOMPLETE and FAILED have had no answer, and a PERMANENT or NOARP entry was
 * written without one.
 */
const NUD_ANSWERED = 0x02 | 0x04 | 0x08 | 0x10;

type Message = { type: number; body: Buffer };

const padded = (length: number) => (length + 3) & ~3;

function messagesOf(datagram: Buffer): Message[] {
  const found: Message[] = [];
  for (let at = 0; at + 16 <= datagram.length; ) {
    const length = datagram.readUInt32LE(at);
    if (length < 16) break;
    found.push({
      body: datagram.subarray(at + 16, at + length),
      type: datagram.readUInt16LE(at + 4),
    });
    at += padded(length);
  }
  return found;
}

/** The address an ndmsg is about. */
function destinationOf(body: Buffer): Buffer | undefined {
  for (let at = 12; at + 4 <= body.length; ) {
    const length = body.readUInt16LE(at);
    if (length < 4) return undefined;
    if (body.readUInt16LE(at + 2) === NDA_DST) {
      return body.subarray(at + 4, at + length);
    }
    at += padded(length);
  }
  return undefined;
}

function bytesOf(address: string): Buffer {
  const [head = [], tail = []] = address
    .split("::")
    .map((side) => side.split(":").filter(Boolean));
  const zeros = Array<string>(8 - head.length - tail.length).fill("0");
  return Buffer.from(
    [...head, ...zeros, ...tail].map((g) => g.padStart(4, "0")).join(""),
    "hex",
  );
}

/** This Pod's kernel, as libc reaches it. */
export type Kernel = {
  /** The index of an interface; 0 for none of that name. */
  linkIndex: (name: string) => number;
  /** Sends one rtnetlink dump request and returns its answer's datagrams in turn. */
  dump: (request: Buffer) => () => Buffer;
};

/** Whether the neighbour table holds an answer from `address` itself. */
export function ownerAnswered(
  kernel: Kernel,
  address: string,
  zone?: string,
): boolean {
  const link = zone === undefined ? undefined : kernel.linkIndex(zone);
  if (link === 0) throw new Error("no such interface");
  const wanted = bytesOf(address);
  // An nlmsghdr and an ndmsg of the family alone.
  const request = Buffer.alloc(28);
  request.writeUInt32LE(request.length, 0);
  request.writeUInt16LE(RTM_GETNEIGH, 4);
  request.writeUInt16LE(DUMP_REQUEST, 6);
  request[16] = AF_INET6;
  const next = kernel.dump(request);
  let answered = false;
  for (;;) {
    for (const { type, body } of messagesOf(next())) {
      if (type === NLMSG_ERROR) throw new Error("rtnetlink refused");
      if (type === NLMSG_DONE) return answered;
      answered ||=
        type === RTM_NEWNEIGH &&
        (link === undefined || body.readInt32LE(4) === link) &&
        (body.readUInt16LE(8) & NUD_ANSWERED) !== 0 &&
        destinationOf(body)?.equals(wanted) === true;
    }
  }
}

function linuxKernel(): Kernel {
  const { i32, i64, ptr, u32, u64 } = FFIType;
  // glibc's soname: the image is Debian, on a little-endian CPU.
  const { symbols } = dlopen("libc.so.6", {
    if_nametoindex: { args: [ptr], returns: u32 },
    recv: { args: [i32, ptr, u64, i32], returns: i64 },
    send: { args: [i32, ptr, u64, i32], returns: i64 },
    socket: { args: [i32, i32, i32], returns: i32 },
  });
  return {
    dump(request) {
      // AF_NETLINK, SOCK_RAW, NETLINK_ROUTE. Closed by the end of the process.
      const socket = symbols.socket(16, 3, 0);
      if (Number(symbols.send(socket, request, request.length, 0)) < 0) {
        throw new Error("rtnetlink took no request");
      }
      return () => {
        const datagram = Buffer.alloc(65_536);
        const length = Number(
          symbols.recv(socket, datagram, datagram.length, 0),
        );
        if (length <= 0) throw new Error("rtnetlink gave no answer");
        return datagram.subarray(0, length);
      };
    },
    linkIndex: (name) => symbols.if_nametoindex(Buffer.from(`${name}\0`)),
  };
}

export function isolationCheckNeighbourMain(
  argv: string[],
  io: {
    err: (line: string) => void;
    kernel: () => Kernel;
    out: (line: string) => void;
  },
): number {
  const usage = (message: string) => {
    io.err(`${NAME}: ${withUsage(USAGE, message)}`);
    return 2;
  };
  let given: string;
  try {
    given =
      readArgs(
        argv,
        { address: { type: "string" } },
        () => new Error(UNREADABLE_ARGS),
        { positionals: false },
      ).values.address ?? "";
  } catch (error) {
    return usage((error as Error).message);
  }
  const [address = "", zone] = given.split("%");
  if (!isIPv6(address) || address.includes(".")) {
    return usage("--address must be an IPv6 address");
  }
  try {
    if (ownerAnswered(io.kernel(), address, zone)) io.out("ok");
    return 0;
  } catch {
    io.err(`${NAME}: the neighbour table was not read`);
    return 1;
  }
}

// Without runIoCommand, which loads the database's modules: the check runs this
// under a time limit, on a Pod that may have little CPU.
if (import.meta.main) {
  startProcess({ service: LOG_SERVICES.cli });
  process.exitCode = isolationCheckNeighbourMain(Bun.argv.slice(2), {
    err: printError,
    kernel: linuxKernel,
    out: console.log,
  });
}

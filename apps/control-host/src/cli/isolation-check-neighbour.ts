import { dlopen, FFIType, ptr as pointerTo } from "bun:ffi";
import { isIPv4, isIPv6 } from "node:net";
import { networkInterfaces } from "node:os";
import { printError, startProcess } from "@werft-ai/observability";
import { LOG_SERVICES } from "../role-start.ts";
import { readArgs, UNREADABLE_ARGS, withUsage } from "./cli-args.ts";

/**
 * Tells the isolation check whether an address that gave no answer has an
 * owner: silence from an address nobody holds says nothing about a policy. It
 * reads the address's own entry in this Pod's neighbour table, over rtnetlink.
 * An address behind a gateway has no entry, so it is never said to have one.
 *
 * It also tells whether this Pod's gateway is its node: the gateway returns a
 * packet that may travel one hop, and says in it whether it holds an address.
 */

const NAME = "isolation-check-neighbour";

export const USAGE = `Usage: bun run apps/control-host/src/cli/isolation-check-neighbour.ts --address <IPv6 address>[%<interface>]
       bun run apps/control-host/src/cli/isolation-check-neighbour.ts --gateway <IPv4 address>
  --address says whether the address, on a link of this Pod, has an owner that answered for it. It
  sends nothing to the network: try a connection to the address first.
  --gateway says whether this Pod's gateway is the host that holds the address, with packets that
  go no further than the gateway.
Output: "ok" on stdout when so; nothing when not, or when nothing tells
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

// <linux/in.h>, <linux/errqueue.h>, <linux/icmp.h>
const AF_INET = 2;
const IPPROTO_IP = 0;
const IP_TTL = 2;
const IP_OPTIONS = 4;
const IP_RECVOPTS = 6;
const IP_RECVERR = 11;
const IPOPT_TS = 68;
const SO_EE_ORIGIN_ICMP = 2;
const ICMP_TIME_EXCEEDED = 11;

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
  /** Whether an interface of this Pod has the address. */
  holds: (address: string) => boolean;
  /** The index of an interface; 0 for none of that name. */
  linkIndex: (name: string) => number;
  /** Sends one rtnetlink dump request and returns its answer's datagrams in turn. */
  dump: (request: Buffer) => () => Buffer;
  /**
   * Sends a packet with these IP options past the gateway that may travel one
   * hop, and returns the control messages of the error that came back;
   * undefined when none did.
   */
  oneHop: (options: Buffer) => Buffer | undefined;
};

/** The IPPROTO_IP control messages of one recvmsg, by type. */
function controlsOf(control: Buffer): Map<number, Buffer> {
  const found = new Map<number, Buffer>();
  for (let at = 0; at + 16 <= control.length; ) {
    const length = Number(control.readBigUInt64LE(at));
    if (length < 16) break;
    if (control.readUInt32LE(at + 8) === IPPROTO_IP) {
      found.set(
        control.readUInt32LE(at + 12),
        control.subarray(at + 16, at + length),
      );
    }
    at += (length + 7) & ~7;
  }
  return found;
}

/**
 * Whether the gateway is the host that holds `address`. The packet carries an
 * IP timestamp option (RFC 791) that names the address: only its holder fills
 * it in, and the error brings the option back. Who sent the error says so too
 * where it is the address, but a host may send from another of its own.
 * Silence says nothing.
 */
export function gatewayHolds(kernel: Kernel, address: string): boolean {
  // This Pod's kernel fills in its own.
  if (kernel.holds(address)) return false;
  const named = Buffer.from(address.split(".").map(Number));
  const stamp = Buffer.from([IPOPT_TS, 12, 5, 3, ...named, 0, 0, 0, 0]);
  // Without the option too, for a gateway that drops a packet with one.
  return [stamp, Buffer.alloc(0)].some((options) => {
    const controls = controlsOf(kernel.oneHop(options) ?? Buffer.alloc(0));
    // A sock_extended_err and the sockaddr_in of who sent the error.
    const error = controls.get(IP_RECVERR);
    if (
      error === undefined ||
      error[4] !== SO_EE_ORIGIN_ICMP ||
      error[5] !== ICMP_TIME_EXCEEDED
    ) {
      return false;
    }
    if (
      error.readUInt16LE(16) === AF_INET &&
      error.subarray(20, 24).equals(named)
    ) {
      return true;
    }
    // Filled in, its pointer is past the one slot it has.
    const option = controls.get(IP_RECVOPTS);
    return (
      option !== undefined &&
      option.subarray(0, 2).equals(stamp.subarray(0, 2)) &&
      option[2] === 13 &&
      (option[3] ?? 0) % 16 === 3 &&
      option.subarray(4, 8).equals(named)
    );
  });
}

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
    connect: { args: [i32, ptr, u32], returns: i32 },
    if_nametoindex: { args: [ptr], returns: u32 },
    recv: { args: [i32, ptr, u64, i32], returns: i64 },
    recvmsg: { args: [i32, ptr, i32], returns: i64 },
    send: { args: [i32, ptr, u64, i32], returns: i64 },
    setsockopt: { args: [i32, i32, i32, ptr, u32], returns: i32 },
    socket: { args: [i32, i32, i32], returns: i32 },
  });
  return {
    oneHop(options) {
      // AF_INET, SOCK_DGRAM.
      const socket = symbols.socket(AF_INET, 2, 0);
      const one = Buffer.from([1, 0, 0, 0]);
      // RFC 5737 TEST-NET-1, a traceroute port: no network answers there.
      const to = Buffer.alloc(16);
      to.writeUInt16LE(AF_INET, 0);
      to.writeUInt16BE(33_434, 2);
      to.set([192, 0, 2, 1], 4);
      if (
        symbols.setsockopt(socket, IPPROTO_IP, IP_TTL, one, 4) !== 0 ||
        symbols.setsockopt(socket, IPPROTO_IP, IP_RECVERR, one, 4) !== 0 ||
        symbols.setsockopt(socket, IPPROTO_IP, IP_RECVOPTS, one, 4) !== 0 ||
        (options.length > 0 &&
          symbols.setsockopt(
            socket,
            IPPROTO_IP,
            IP_OPTIONS,
            options,
            options.length,
          ) !== 0) ||
        symbols.connect(socket, to, to.length) !== 0
      ) {
        throw new Error("no one-hop socket");
      }
      const control = Buffer.alloc(512);
      // A msghdr with the control buffer alone.
      const header = Buffer.alloc(56);
      header.writeBigUInt64LE(BigInt(pointerTo(control)), 32);
      for (let tried = 0; tried < 3; tried++) {
        symbols.send(socket, one, 1, 0);
        for (let waited = 0; waited < 10; waited++) {
          Bun.sleepSync(100);
          header.writeBigUInt64LE(BigInt(control.length), 40);
          // MSG_ERRQUEUE, which never waits.
          if (Number(symbols.recvmsg(socket, header, 0x2000)) >= 0) {
            return control.subarray(0, Number(header.readBigUInt64LE(40)));
          }
        }
      }
      return undefined;
    },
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
    holds: (address) =>
      Object.values(networkInterfaces())
        .flat()
        .some((own) => own?.address === address),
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
  let given: { address?: string; gateway?: string };
  try {
    given = readArgs(
      argv,
      { address: { type: "string" }, gateway: { type: "string" } },
      () => new Error(UNREADABLE_ARGS),
      { positionals: false },
    ).values;
  } catch (error) {
    return usage((error as Error).message);
  }
  if (given.gateway !== undefined) {
    if (given.address !== undefined || !isIPv4(given.gateway)) {
      return usage("--gateway must be an IPv4 address, without --address");
    }
    try {
      if (gatewayHolds(io.kernel(), given.gateway)) io.out("ok");
      return 0;
    } catch {
      io.err(`${NAME}: the gateway was not asked`);
      return 1;
    }
  }
  const [address = "", zone] = (given.address ?? "").split("%");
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

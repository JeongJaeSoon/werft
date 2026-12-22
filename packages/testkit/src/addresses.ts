import { fc } from "./property.ts";

/**
 * The address classes of packages/system/src/ip-address.ts, as a model the
 * tests hold the classifier and the egress proxy's decisions to.
 */
export type AddressClass =
  | "public"
  | "private"
  | "loopback"
  | "link_local"
  | "metadata"
  | "multicast"
  | "reserved"
  | "unspecified";

// The classes as ranges, written from the RFCs and the clouds' documents
// (sources in ip-address.ts); the first range that holds an address names
// its class, and an IPv4 address in none is public.
export const IPV4_RANGES: readonly [
  base: string,
  bits: number,
  kind: AddressClass,
][] = [
  ["169.254.169.254", 32, "metadata"],
  ["169.254.170.2", 32, "metadata"],
  ["169.254.170.23", 32, "metadata"],
  ["100.100.100.200", 32, "metadata"],
  ["192.0.0.192", 32, "metadata"],
  ["169.254.42.42", 32, "metadata"],
  ["168.63.129.16", 32, "metadata"],
  ["0.0.0.0", 8, "unspecified"],
  ["127.0.0.0", 8, "loopback"],
  ["10.0.0.0", 8, "private"],
  ["172.16.0.0", 12, "private"],
  ["192.168.0.0", 16, "private"],
  ["100.64.0.0", 10, "private"],
  ["161.26.0.0", 16, "private"],
  ["166.8.0.0", 14, "private"],
  ["199.36.153.4", 30, "private"],
  ["199.36.153.8", 30, "private"],
  ["169.254.0.0", 16, "link_local"],
  ["192.0.0.0", 24, "reserved"],
  ["192.0.2.0", 24, "reserved"],
  ["198.18.0.0", 15, "reserved"],
  ["198.51.100.0", 24, "reserved"],
  ["203.0.113.0", 24, "reserved"],
  ["224.0.0.0", 4, "multicast"],
  ["240.0.0.0", 4, "reserved"],
];

// `ipv4`: the last 32 bits are an IPv4 address, judged as that address.
// `ula_a9fe`: metadata when two adjacent groups are a9fe:a9fe
// (169.254.169.254), else the ranges below decide. An IPv6 address in no
// range is reserved: only 2000::/3 is global unicast.
export const IPV6_RANGES: readonly [
  base: string,
  bits: number,
  kind: AddressClass | "ipv4" | "ula_a9fe",
][] = [
  ["::", 128, "unspecified"],
  ["::1", 128, "loopback"],
  ["::ffff:0:0", 96, "ipv4"],
  ["64:ff9b::", 96, "ipv4"],
  ["fd00:ec2::254", 128, "metadata"],
  ["fd00:ec2::23", 128, "metadata"],
  ["fd20:ce::254", 128, "metadata"],
  ["fd00:42::42", 128, "metadata"],
  ["fd00:c1::a9fe:a9fe", 128, "metadata"],
  ["fe80::a9fe:a9fe", 128, "metadata"],
  ["fd00:a9fe:a9fe::1", 128, "metadata"],
  ["fd00:100::100:200", 128, "metadata"],
  ["fc00::", 7, "ula_a9fe"],
  ["ff00::", 8, "multicast"],
  ["fe80::", 10, "link_local"],
  ["fc00::", 7, "private"],
  ["2001::", 23, "reserved"],
  ["2001:db8::", 32, "reserved"],
  ["2002::", 16, "reserved"],
  ["3fff::", 20, "reserved"],
  ["2600:2d00:2:1000::", 56, "private"],
  ["2600:2d00:2:2000::", 56, "private"],
  ["2000::", 3, "public"],
];

export const ipv4Number = (text: string): bigint =>
  text.split(".").reduce((n, octet) => (n << 8n) | BigInt(octet), 0n);

// Only for the well-formed literals above: hex groups and one `::`.
export function ipv6Number(text: string): bigint {
  const [head = "", tail] = text.split("::");
  const groupsIn = (part: string) => (part === "" ? [] : part.split(":"));
  const left = groupsIn(head);
  const right = tail === undefined ? [] : groupsIn(tail);
  const zeros = Array<string>(8 - left.length - right.length).fill("0");
  return [...left, ...zeros, ...right].reduce(
    (n, group) => (n << 16n) | BigInt(Number.parseInt(group, 16)),
    0n,
  );
}

const within = (n: bigint, base: bigint, bits: number, width: number) =>
  n >> BigInt(width - bits) === base >> BigInt(width - bits);

export function ipv4Class(n: bigint): AddressClass {
  for (const [base, bits, kind] of IPV4_RANGES) {
    if (within(n, ipv4Number(base), bits, 32)) return kind;
  }
  return "public";
}

const groupsOf = (n: bigint): number[] =>
  Array.from({ length: 8 }, (_, index) =>
    Number((n >> BigInt(112 - 16 * index)) & 0xffffn),
  );

export function ipv6Class(n: bigint): AddressClass {
  for (const [base, bits, kind] of IPV6_RANGES) {
    if (!within(n, ipv6Number(base), bits, 128)) continue;
    if (kind === "ipv4") return ipv4Class(n & 0xffff_ffffn);
    if (kind === "ula_a9fe") {
      const groups = groupsOf(n);
      const pair = groups.some(
        (group, index) => group === 0xa9fe && groups[index + 1] === 0xa9fe,
      );
      if (pair) return "metadata";
      continue;
    }
    return kind;
  }
  return "reserved";
}

/** Carried in IPv6 as `::ffff:a.b.c.d` or NAT64, or not carried at all. */
export const carried = (n: bigint) =>
  within(n, ipv6Number("::ffff:0:0"), 96, 128) ||
  within(n, ipv6Number("64:ff9b::"), 96, 128);

export const ipv4Text = (n: bigint): string =>
  [24n, 16n, 8n, 0n].map((shift) => String((n >> shift) & 0xffn)).join(".");

export type Spelling = {
  pad: boolean;
  upper: boolean;
  compress: number;
  zone: string;
  dotted: boolean;
};

export const spellings: fc.Arbitrary<Spelling> = fc.record({
  pad: fc.boolean(),
  upper: fc.boolean(),
  compress: fc.nat(),
  zone: fc.constantFrom("", "%eth0", "%25en0"),
  dotted: fc.boolean(),
});

/**
 * One way to write `n`: groups padded to four digits or not, upper or lower
 * case, any run of zero groups as `::`, the last 32 bits dotted, a zone id.
 */
export function spell(n: bigint, spelling: Spelling): string {
  const groups = groupsOf(n);
  const hex = (group: number) =>
    spelling.pad ? group.toString(16).padStart(4, "0") : group.toString(16);
  const width = spelling.dotted ? 6 : 8;
  const tokens = groups.slice(0, width).map(hex);
  if (spelling.dotted) tokens.push(ipv4Text(n & 0xffff_ffffn));
  const runs: [number, number][] = [];
  for (let start = 0; start < width; start++) {
    for (let end = start + 1; end <= width && groups[end - 1] === 0; end++) {
      runs.push([start, end]);
    }
  }
  const run = runs[spelling.compress % (runs.length + 1)];
  const text =
    run === undefined
      ? tokens.join(":")
      : `${tokens.slice(0, run[0]).join(":")}::${tokens.slice(run[1]).join(":")}`;
  return (spelling.upper ? text.toUpperCase() : text) + spelling.zone;
}

export const bitsOf = (bits: number) =>
  fc.bigInt({ min: 0n, max: (1n << BigInt(bits)) - 1n });

const inRange = (base: bigint, bits: number, width: number) =>
  bitsOf(width - bits).map((host) => base | host);

/** An address next to one, or one group away from one. */
const near = (addresses: bigint[], width: number) =>
  fc.oneof(
    fc
      .tuple(fc.constantFrom(...addresses), fc.integer({ min: -2, max: 2 }))
      .map(([n, step]) => {
        const moved = n + BigInt(step);
        return moved < 0n || moved >> BigInt(width) !== 0n ? n : moved;
      }),
    fc
      .tuple(
        fc.constantFrom(...addresses),
        fc.integer({ min: 0, max: width / 16 - 1 }),
        bitsOf(16),
      )
      .map(([n, index, group]) => {
        const shift = BigInt(width - 16 - 16 * index);
        return (n & ~(0xffffn << shift)) | (group << shift);
      }),
  );

const metadataOf = (
  ranges: readonly [string, number, string][],
  parse: (text: string) => bigint,
) =>
  ranges
    .filter(([, , kind]) => kind === "metadata")
    .map(([base]) => parse(base));

/**
 * A short way inside or outside an end of a range, where a range written a
 * little too wide or too narrow answers wrongly: 172.15.x below 172.16/12,
 * 239.x at the top of 224/4.
 */
const edges = (ends: bigint[], width: number, span: number) =>
  fc
    .tuple(
      fc.constantFrom(...ends),
      fc.boolean(),
      fc.integer({ min: 0, max: span }),
      bitsOf(span),
    )
    .map(([end, below, bits, offset]) => {
      const step = offset & ((1n << BigInt(bits)) - 1n);
      const n = below ? end - 1n - step : end + step;
      const top = (1n << BigInt(width)) - 1n;
      return n < 0n ? 0n : n > top ? top : n;
    });

const endsOf = (
  ranges: readonly [string, number, string][],
  parse: (text: string) => bigint,
  width: number,
): bigint[] => [
  ...new Set(
    ranges.flatMap(([base, bits]) => [
      parse(base),
      parse(base) + (1n << BigInt(width - bits)),
    ]),
  ),
];

const IPV4_ENDS = endsOf(IPV4_RANGES, ipv4Number, 32);
const IPV6_ENDS = endsOf(IPV6_RANGES, ipv6Number, 128);

export const ipv4Addresses = fc.oneof(
  bitsOf(32),
  ...IPV4_RANGES.map(([base, bits]) => inRange(ipv4Number(base), bits, 32)),
  near(metadataOf(IPV4_RANGES, ipv4Number), 32),
  { arbitrary: edges(IPV4_ENDS, 32, 16), weight: 4 },
);

export const ipv6Addresses = fc.oneof(
  bitsOf(128),
  ...IPV6_RANGES.map(([base, bits]) => inRange(ipv6Number(base), bits, 128)),
  fc
    .tuple(fc.constantFrom("::ffff:0:0", "64:ff9b::"), ipv4Addresses)
    .map(([prefix, v4]) => ipv6Number(prefix) | v4),
  // A ULA with a9fe:a9fe planted at any pair of groups.
  fc
    .tuple(
      inRange(ipv6Number("fc00::"), 7, 128),
      fc.integer({ min: 1, max: 6 }),
    )
    .map(([n, index]) => {
      const shift = BigInt(112 - 16 * (index + 1));
      return (n & ~(0xffff_ffffn << shift)) | (0xa9fe_a9fen << shift);
    }),
  near(metadataOf(IPV6_RANGES, ipv6Number), 128),
  { arbitrary: edges(IPV6_ENDS, 128, 32), weight: 4 },
);

/** An address in any spelling, with the class the ranges give it. */
export const classified: fc.Arbitrary<
  [address: string, n: bigint, v6: boolean]
> = fc.oneof(
  ipv4Addresses.map((n): [string, bigint, boolean] => [ipv4Text(n), n, false]),
  fc
    .tuple(ipv6Addresses, spellings)
    .map(([n, spelling]): [string, bigint, boolean] => [
      spell(n, spelling),
      n,
      true,
    ]),
);

const PLAIN: Spelling = {
  pad: false,
  upper: false,
  compress: 0,
  zone: "",
  dotted: false,
};

/** Each end of each range and the address on the other side of it. */
export const rangeEnds: [address: string, n: bigint, v6: boolean][] = [
  ...IPV4_ENDS.flatMap((end) => [end - 1n, end])
    .filter((n) => n >= 0n && n >> 32n === 0n)
    .map((n): [string, bigint, boolean] => [ipv4Text(n), n, false]),
  ...IPV6_ENDS.flatMap((end) => [end - 1n, end])
    .filter((n) => n >= 0n && n >> 128n === 0n)
    .map((n): [string, bigint, boolean] => [spell(n, PLAIN), n, true]),
];

/** The class the model gives one of the addresses above. */
export const classOf = ([, n, v6]: [string, bigint, boolean]): AddressClass =>
  v6 ? ipv6Class(n) : ipv4Class(n);

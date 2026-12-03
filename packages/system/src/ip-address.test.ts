import { describe, expect, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type AddressClass,
  classifyAddress,
  isMetadataName,
  isPrivateAddress,
} from "./ip-address.ts";

// The classes as ranges, written from the RFCs and the clouds' documents
// (sources in ip-address.ts); the first range that holds an address names
// its class, and an IPv4 address in none is public.
const IPV4_RANGES: readonly [base: string, bits: number, kind: AddressClass][] =
  [
    ["169.254.169.254", 32, "metadata"],
    ["169.254.170.2", 32, "metadata"],
    ["169.254.170.23", 32, "metadata"],
    ["100.100.100.200", 32, "metadata"],
    ["192.0.0.192", 32, "metadata"],
    ["169.254.42.42", 32, "metadata"],
    ["0.0.0.0", 8, "unspecified"],
    ["127.0.0.0", 8, "loopback"],
    ["10.0.0.0", 8, "private"],
    ["172.16.0.0", 12, "private"],
    ["192.168.0.0", 16, "private"],
    ["100.64.0.0", 10, "private"],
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
const IPV6_RANGES: readonly [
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
  ["2000::", 3, "public"],
];

const ipv4Number = (text: string): bigint =>
  text.split(".").reduce((n, octet) => (n << 8n) | BigInt(octet), 0n);

// Only for the well-formed literals above: hex groups and one `::`.
function ipv6Number(text: string): bigint {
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

function ipv4Class(n: bigint): AddressClass {
  for (const [base, bits, kind] of IPV4_RANGES) {
    if (within(n, ipv4Number(base), bits, 32)) return kind;
  }
  return "public";
}

const groupsOf = (n: bigint): number[] =>
  Array.from({ length: 8 }, (_, index) =>
    Number((n >> BigInt(112 - 16 * index)) & 0xffffn),
  );

function ipv6Class(n: bigint): AddressClass {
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
const carried = (n: bigint) =>
  within(n, ipv6Number("::ffff:0:0"), 96, 128) ||
  within(n, ipv6Number("64:ff9b::"), 96, 128);

const ipv4Text = (n: bigint): string =>
  [24n, 16n, 8n, 0n].map((shift) => String((n >> shift) & 0xffn)).join(".");

type Spelling = {
  pad: boolean;
  upper: boolean;
  compress: number;
  zone: string;
  dotted: boolean;
};

const spellings: fc.Arbitrary<Spelling> = fc.record({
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
function spell(n: bigint, spelling: Spelling): string {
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

const bitsOf = (bits: number) =>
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

const ipv4Addresses = fc.oneof(
  bitsOf(32),
  ...IPV4_RANGES.map(([base, bits]) => inRange(ipv4Number(base), bits, 32)),
  near(metadataOf(IPV4_RANGES, ipv4Number), 32),
);

const ipv6Addresses = fc.oneof(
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
);

/** An address in any spelling, with the class the ranges give it. */
const classified: fc.Arbitrary<[address: string, n: bigint, v6: boolean]> =
  fc.oneof(
    ipv4Addresses.map((n): [string, bigint, boolean] => [
      ipv4Text(n),
      n,
      false,
    ]),
    fc
      .tuple(ipv6Addresses, spellings)
      .map(([n, spelling]): [string, bigint, boolean] => [
        spell(n, spelling),
        n,
        true,
      ]),
  );

describe("classifyAddress", () => {
  test("an address gets the class of the first range that holds it, in any spelling", () => {
    // Rows that once took another answer, each with the class it must keep.
    const rows: [string, AddressClass | null][] = [
      ["8.8.8.8", "public"],
      ["10.1.2.3", "private"],
      ["172.16.0.1", "private"],
      ["172.32.0.1", "public"],
      ["192.168.1.1", "private"],
      ["100.64.0.1", "private"],
      ["127.0.0.1", "loopback"],
      ["127.255.255.254", "loopback"],
      ["169.254.169.254", "metadata"],
      ["169.254.169.253", "link_local"],
      ["224.0.0.1", "multicast"],
      ["255.255.255.255", "reserved"],
      ["192.0.2.1", "reserved"],
      ["198.18.0.1", "reserved"],
      ["0.0.0.0", "unspecified"],
      ["::", "unspecified"],
      ["::1", "loopback"],
      ["fe80::1", "link_local"],
      ["fe80::1%eth0", "link_local"],
      ["ff02::1", "multicast"],
      ["fd00::1", "private"],
      ["2001:db8::1", "reserved"],
      ["100::1", "reserved"],
      ["2606:4700:4700::1111", "public"],
      ["2a00:1450:4001::1", "public"],
      ["2001:200::1", "public"],
      ["3fff:1000::1", "public"],
      ["::ffff:169.254.169.254", "metadata"],
      ["::ffff:a9fe:a9fe", "metadata"],
      ["::ffff:a9fe:1", "link_local"],
      ["::ffff:127.0.0.1", "loopback"],
      ["::ffff:10.0.0.1", "private"],
      ["::ffff:8.8.8.8", "public"],
      ["64:ff9b::a9fe:a9fe", "metadata"],
      ["64:ff9b::a9fe:1", "link_local"],
      ["64:ff9b::a00:1", "private"],
      ["64:ff9b::808:808", "public"],
      ["64:ff9b:1::a9fe:a9fe", "reserved"],
      ["64:ff9b:1:a00:0:100::", "reserved"],
      // The egress proxy and the control plane's provider requests once
      // disagreed on these; each takes the answer that refuses more.
      ["fec0::1", "reserved"],
      ["fecf::1", "reserved"],
      ["::ffff:0:10.0.0.1", "reserved"],
      ["::ffff:0:169.254.169.254", "reserved"],
      ["::169.254.169.254", "reserved"],
      ["::8.8.8.8", "reserved"],
      ["2002:a00:1::1", "reserved"],
      ["2002:a9fe:a9fe::1", "reserved"],
      ["2002:0808:0808::1", "reserved"],
      ["4000::1", "reserved"],
      ["2001::1", "reserved"],
      ["2001:2::1", "reserved"],
      ["2001:1ff:ffff::1", "reserved"],
      ["3fff::1", "reserved"],
      ["010.0.0.1", null],
      // Metadata was private or link-local before; their neighbours keep
      // the class they had.
      ["169.254.170.2", "metadata"],
      ["169.254.170.23", "metadata"],
      ["100.100.100.200", "metadata"],
      ["192.0.0.192", "metadata"],
      ["169.254.42.42", "metadata"],
      ["fd00:ec2::254", "metadata"],
      ["fd00:ec2::23", "metadata"],
      ["fd20:ce::254", "metadata"],
      ["fd00:100::100:200", "metadata"],
      ["fd00:42::42", "metadata"],
      ["fe80::a9fe:a9fe", "metadata"],
      ["fe80::a9fe:a9fe%eth0", "metadata"],
      ["FD00:EC2::254", "metadata"],
      ["fd00:0ec2:0:0:0:0:0:254", "metadata"],
      ["fd00:ec2::254%eth0", "metadata"],
      ["fd00:ec2::254%25en0", "metadata"],
      ["::ffff:100.100.100.200", "metadata"],
      ["::ffff:6464:64c8", "metadata"],
      ["64:ff9b::100.100.100.200", "metadata"],
      ["64:ff9b::6464:64c8", "metadata"],
      ["::ffff:169.254.170.2", "metadata"],
      ["64:ff9b::a9fe:aa17", "metadata"],
      ["100.100.100.201", "private"],
      ["169.254.170.3", "link_local"],
      ["fd00:ec3::254", "private"],
      ["fd01:ec2::254", "private"],
      ["fd00:ec2::253", "private"],
      ["fd00:ec2::123", "private"],
      ["fd20:ce::253", "private"],
      ["fd00:42::43", "private"],
      ["fd00:c1::a9fe:a9ff", "private"],
      ["169.254.42.43", "link_local"],
      ["fe80::a9fe:a9ff", "link_local"],
      ["192.0.0.193", "reserved"],
      ["::ffff:100.100.100.201", "private"],
      // A ULA carrying a9fe:a9fe as two adjacent groups, wherever they sit.
      ["fd00:c1::a9fe:a9fe", "metadata"],
      ["fd00:a9fe:a9fe::1", "metadata"],
      ["fd12:3456::a9fe:a9fe", "metadata"],
      ["fc00:a9fe:a9fe::", "metadata"],
      ["FD12:3456:0:0:0:0:A9FE:A9FE", "metadata"],
      ["fd12:3456::a9fe:a9fe%eth0", "metadata"],
      ["fd12:a9fe::1", "private"],
      ["fd12:a9fe:1:a9fe::1", "private"],
      ["fd12:3:a9:fea9:fe00::", "private"],
      ["2606:4700::a9fe:a9fe", "public"],
    ];
    assertProperty(
      fc.property(
        classified.map(([address, n, v6]): [string, AddressClass | null] => [
          address,
          v6 ? ipv6Class(n) : ipv4Class(n),
        ]),
        ([address, expected]) => {
          expect(classifyAddress(address)).toBe(expected);
        },
      ),
      { examples: rows.map((row) => [row]) },
    );
  });

  test("an IPv4 address carried in IPv6 is judged as itself, and a carrier not unwrapped is never public", () => {
    // How the address rides: unwrapped and judged as itself, or not
    // unwrapped and reserved. A dotted quad with a zero-padded octet is
    // not an address at all, since some resolvers read it as octal.
    const carriers = fc.oneof(
      fc
        .tuple(fc.constantFrom("::ffff:0:0", "64:ff9b::"), spellings)
        .map(
          ([prefix, spelling]) =>
            (v4: bigint): [string, "itself" | "reserved" | "none"] => [
              spell(ipv6Number(prefix) | v4, spelling),
              "itself",
            ],
        ),
      fc
        .tuple(fc.constantFrom("::", "::ffff:0:0:0", "64:ff9b:1::"), spellings)
        .map(
          ([prefix, spelling]) =>
            (v4: bigint): [string, "itself" | "reserved" | "none"] => [
              // ::0.0.0.0 and ::0.0.0.1 are :: and ::1 themselves.
              spell(ipv6Number(prefix) | (v4 < 2n ? v4 + 2n : v4), spelling),
              "reserved",
            ],
        ),
      fc
        .tuple(bitsOf(80), spellings)
        .map(
          ([low, spelling]) =>
            (v4: bigint): [string, "itself" | "reserved" | "none"] => [
              spell((0x2002n << 112n) | (v4 << 80n) | low, spelling),
              "reserved",
            ],
        ),
      fc
        .integer({ min: 0, max: 3 })
        .map(
          (index) =>
            (v4: bigint): [string, "itself" | "reserved" | "none"] => [
              ipv4Text(v4)
                .split(".")
                .map((octet, at) => (at === index ? `0${octet}` : octet))
                .join("."),
              "none",
            ],
        ),
    );
    assertProperty(
      fc.property(ipv4Addresses, carriers, (v4, carry) => {
        const [address, how] = carry(v4);
        const itself = classifyAddress(ipv4Text(v4));
        const kind = classifyAddress(address);
        if (how === "itself") expect(kind).toBe(itself);
        if (how === "reserved") expect(kind).toBe("reserved");
        if (how === "none") expect(kind).toBeNull();
      }),
    );
  });

  test("text that is not an address at all is null", () => {
    for (const text of [
      "example.com",
      "not-an-address",
      "1.2.3",
      "1.2.3.4.5",
      "256.1.1.1",
      "1.2.3.256",
      "1::2::3",
      "1:2:3:4:5:6:7",
      "12345::1",
      // A trailing dot is a name, never the address it looks like.
      "100.100.100.200.",
    ]) {
      expect(classifyAddress(text), text).toBeNull();
    }
  });
});

describe("isPrivateAddress", () => {
  test("an address is private only written as itself with the class private or loopback", () => {
    const rows: [string, boolean][] = [
      ["10.0.0.5", true],
      ["172.20.1.2", true],
      ["192.168.1.10", true],
      ["100.100.1.1", true],
      ["127.0.0.1", true],
      ["::1", true],
      ["fd12:3456::1", true],
      ["fc00::1", true],
      ["fd00:ec3::254", true],
      ["8.8.8.8", false],
      ["172.32.0.1", false],
      ["2001:db8::1", false],
      ["fc::1", false],
      ["fec0::1", false],
      ["010.0.0.1", false],
      ["example.com", false],
      // Link-local was private here before.
      ["169.254.1.1", false],
      ["fe80::1", false],
      // IPv4 carried inside IPv6, whatever it carries.
      ["::ffff:10.0.0.1", false],
      ["::ffff:a00:1", false],
      ["::ffff:127.0.0.1", false],
      ["64:ff9b::a00:1", false],
      ["2002:a00:1::1", false],
      ["::10.0.0.1", false],
      // Metadata sits inside private ranges, in each cloud's address.
      ["100.100.100.200", false],
      ["fd00:ec2::254%eth0", false],
      ["169.254.169.254", false],
      ["fd00:ec2::254", false],
      ["169.254.170.2", false],
      ["169.254.170.23", false],
      ["fd00:ec2::23", false],
      ["fd20:ce::254", false],
      ["fd00:100::100:200", false],
      ["fd00:c1::a9fe:a9fe", false],
      ["192.0.0.192", false],
      ["169.254.42.42", false],
      ["fd00:42::42", false],
      ["fe80::a9fe:a9fe", false],
      ["fd00:a9fe:a9fe::1", false],
      ["fd12:3456::a9fe:a9fe", false],
      ["fc00:a9fe:a9fe::", false],
      ["FD12:3456:0:0:0:0:A9FE:A9FE", false],
      ["fd12:3456::a9fe:a9fe%eth0", false],
      ["fd12:a9fe::1", true],
      ["fd12:a9fe:1:a9fe::1", true],
      ["fd12:3:a9:fea9:fe00::", true],
      ["2606:4700::a9fe:a9fe", false],
    ];
    assertProperty(
      fc.property(
        classified.map(([address, n, v6]): [string, boolean] => {
          const kind = v6 ? ipv6Class(n) : ipv4Class(n);
          const own = !(v6 && carried(n));
          return [address, own && (kind === "private" || kind === "loopback")];
        }),
        ([address, expected]) => {
          expect(isPrivateAddress(address)).toBe(expected);
        },
      ),
      { examples: rows.map((row) => [row]) },
    );
  });
});

// Each provider's documented name, and two a resolver may still answer.
const METADATA_NAMES = [
  "metadata",
  "metadata.google.internal",
  "metadata.goog",
  "metadata.tencentyun.com",
  "metadata.exoscale.com",
  "api.metadata.cloud.ibm.com",
  "api.metadata.power-iaas.cloud.ibm.com",
  "instance-data.ec2.internal",
];

describe("isMetadataName", () => {
  test("a metadata name is one in any case and with a trailing dot, and a name around it is not", () => {
    const names = fc.oneof(
      fc.constantFrom(...METADATA_NAMES),
      fc
        .tuple(
          fc.constantFrom(...METADATA_NAMES),
          fc.constantFrom("x.", "my-", ".evil.test", "parent"),
        )
        .map(([name, change]) =>
          change === "parent"
            ? name.split(".").slice(1).join(".")
            : change.startsWith(".")
              ? name + change
              : change + name,
        ),
      fc.domain(),
    );
    const spelled = fc
      .tuple(
        names,
        fc.array(fc.boolean(), { minLength: 64, maxLength: 64 }),
        fc.boolean(),
      )
      .map(([name, upper, dot]): [string, boolean] => [
        [...name]
          .map((char, index) => (upper[index] ? char.toUpperCase() : char))
          .join("") + (dot ? "." : ""),
        METADATA_NAMES.includes(name),
      ]);
    const rows: [string, boolean][] = [
      ["metadata.cloud.ibm.com", false],
      ["METADATA.Google.Internal", true],
      ["metadata.google.internal.", true],
      ["metadata.", true],
      ["metadata.google.internal.evil.test", false],
      ["my-metadata", false],
      ["metadata.example.com", false],
      ["api.example.com", false],
    ];
    assertProperty(
      fc.property(spelled, ([host, expected]) => {
        expect(isMetadataName(host)).toBe(expected);
      }),
      { examples: rows.map((row) => [row]) },
    );
  });
});

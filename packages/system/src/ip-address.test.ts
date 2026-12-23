import { describe, expect, test } from "bun:test";
import {
  bitsOf,
  carried,
  classified,
  classOf,
  ipv4Addresses,
  ipv4Text,
  ipv6Number,
  rangeEnds,
  spell,
  spellings,
} from "@werft-ai/testkit/addresses";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  type AddressClass,
  classifyAddress,
  isCloudInternalAddress,
  isMetadataName,
  isPrivateAddress,
} from "./ip-address.ts";

test("cloud-internal addresses are those ranges, plain or carried in IPv6, and stay public to everyone else", () => {
  for (const [address, internal] of [
    ["161.26.0.0", true],
    ["161.26.255.255", true],
    ["161.25.255.255", false],
    ["161.27.0.0", false],
    ["166.8.0.0", true],
    ["166.11.255.255", true],
    ["166.7.255.255", false],
    ["166.12.0.0", false],
    ["199.36.153.4", true],
    ["199.36.153.11", true],
    ["199.36.153.3", false],
    ["199.36.153.12", false],
    ["199.36.152.8", false],
    ["::ffff:161.26.0.10", true],
    ["64:ff9b::a11a:a", true],
    ["2600:2d00:2:1000::", true],
    ["2600:2d00:2:20ff::1", true],
    ["2600:2d00:2:3000::", false],
    ["2600:2d00:2:10ff:ffff:ffff:ffff:ffff", true],
    ["2600:2d00:2:2000::", true],
    ["2600:2d00:2:20ff:ffff:ffff:ffff:ffff", true],
    ["2600:2d00:2:fff::", false],
    ["2600:2d00:2:1100::", false],
    ["2600:2d00:2:1fff::", false],
    ["2600:2d00:2:2100::", false],
    ["::ffff:8.8.8.8", false],
    ["docs.example.com", false],
  ] as const) {
    expect([address, isCloudInternalAddress(address)]).toEqual([
      address,
      internal,
    ]);
    if (internal) expect(classifyAddress(address)).toBe("public");
  }
});

describe("classifyAddress", () => {
  test("an address gets the class of the first range that holds it, in any spelling", () => {
    // Rows that once took another answer, each with the class it must keep.
    const rows: [string, AddressClass | null][] = [
      ["8.8.8.8", "public"],
      ["10.1.2.3", "private"],
      ["172.16.0.1", "private"],
      ["172.15.255.255", "public"],
      ["172.32.0.1", "public"],
      ["192.168.1.1", "private"],
      ["100.64.0.1", "private"],
      ["127.0.0.1", "loopback"],
      ["127.255.255.254", "loopback"],
      ["169.254.169.254", "metadata"],
      ["169.254.169.253", "link_local"],
      ["224.0.0.1", "multicast"],
      ["239.255.255.255", "multicast"],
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
      ["168.63.129.16", "metadata"],
      ["::ffff:168.63.129.16", "metadata"],
      ["::ffff:a83f:8110", "metadata"],
      ["64:ff9b::a83f:8110", "metadata"],
      ["168.63.129.17", "public"],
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
        classified.map((drawn): [string, AddressClass | null] => [
          drawn[0],
          classOf(drawn),
        ]),
        ([address, expected]) => {
          expect(classifyAddress(address)).toBe(expected);
        },
      ),
      {
        examples: [
          ...rows,
          ...rangeEnds.map((end): [string, AddressClass] => [
            end[0],
            classOf(end),
          ]),
        ].map((row) => [row]),
      },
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
      // 127.0.0.1 as one number, which some resolvers accept.
      "2130706433",
      "0x7f000001",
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
    // Apart from the class table's draws: as often an IPv4 address written
    // as itself or carried in IPv6, where private and its class part ways.
    const drawn = fc.oneof(
      classified,
      fc
        .tuple(
          ipv4Addresses,
          fc.constantFrom("", "::ffff:0:0", "64:ff9b::"),
          spellings,
        )
        .map(([v4, prefix, spelling]): [string, bigint, boolean] => {
          if (prefix === "") return [ipv4Text(v4), v4, false];
          const n = ipv6Number(prefix) | v4;
          return [spell(n, spelling), n, true];
        }),
    );
    const privateOf = (address: [string, bigint, boolean]): boolean => {
      const kind = classOf(address);
      const own = !(address[2] && carried(address[1]));
      return own && (kind === "private" || kind === "loopback");
    };
    assertProperty(
      fc.property(
        drawn.map((address): [string, boolean] => [
          address[0],
          privateOf(address),
        ]),
        ([address, expected]) => {
          expect(isPrivateAddress(address)).toBe(expected);
        },
      ),
      {
        examples: [
          ...rows,
          ...rangeEnds.map((end): [string, boolean] => [
            end[0],
            privateOf(end),
          ]),
        ].map((row) => [row]),
      },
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

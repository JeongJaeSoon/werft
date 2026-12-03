import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  classifyAddress,
  decideEgress,
  type EgressPolicy,
  NOT_ALLOWLISTED,
  parseDestination,
  parseDestinations,
} from "./policy.ts";

describe("classifyAddress", () => {
  test("runs the platform's address classes, copied byte for byte", () => {
    const copy = readFileSync(join(import.meta.dir, "ip-address.ts"), "utf8");
    const platform = readFileSync(
      join(import.meta.dir, "../../../packages/system/src/ip-address.ts"),
      "utf8",
    );
    expect(copy).toBe(platform);
  });
});

describe("parseDestination", () => {
  test("host:port and bracketed IPv6", () => {
    expect(parseDestination("api.example.com:443", "list")).toEqual({
      host: "api.example.com",
      port: 443,
    });
    expect(parseDestination("[::1]:3000", "list")).toEqual({
      host: "::1",
      port: 3000,
    });
    expect(parseDestination(" Gateway.Test.:3000 ", "list")).toEqual({
      host: "gateway.test",
      port: 3000,
    });
  });

  test("an entry without a usable port is rejected", () => {
    expect(() => parseDestination("api.example.com", "list")).toThrow("list");
    expect(() => parseDestination("api.example.com:0", "list")).toThrow("list");
    expect(() => parseDestination("api.example.com:https", "list")).toThrow(
      "list",
    );
    expect(() => parseDestination(":443", "list")).toThrow("list");
  });

  test("a list splits on commas and ignores blanks", () => {
    expect(parseDestinations("a.test:80, b.test:443 ,", "list")).toEqual([
      { host: "a.test", port: 80 },
      { host: "b.test", port: 443 },
    ]);
    expect(parseDestinations("", "list")).toEqual([]);
  });
});

describe("decideEgress", () => {
  const policy: EgressPolicy = {
    allow: [{ host: "api.example.com", port: 443 }],
    allowPrivate: [
      { host: "host.docker.internal", port: 3000 },
      { host: "metadata.test", port: 80 },
    ],
  };
  const resolver = (map: Record<string, string[]>) => async (host: string) => {
    const addresses = map[host];
    if (addresses === undefined) throw new Error(`no such host ${host}`);
    return addresses;
  };

  test("a public destination that resolves publicly is allowed", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 443 },
        resolver({ "api.example.com": ["93.184.216.34"] }),
      ),
    ).toEqual({ addresses: ["93.184.216.34"], allowed: true, scope: "public" });
  });

  test("the same host on another port is not allowlisted", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 8443 },
        resolver({ "api.example.com": ["93.184.216.34"] }),
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "destination is not allowlisted",
    });
  });

  test("a host outside both lists is denied before it is resolved", async () => {
    let resolved = false;
    expect(
      await decideEgress(policy, { host: "evil.test", port: 443 }, async () => {
        resolved = true;
        return ["93.184.216.34"];
      }),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "destination is not allowlisted",
    });
    expect(resolved).toBe(false);
  });

  test("a public entry that resolves into the private plane is denied", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 443 },
        resolver({ "api.example.com": ["10.0.0.5"] }),
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "10.0.0.5 is private, not public",
    });
  });

  test("one bad address among good ones denies the whole destination", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 443 },
        resolver({ "api.example.com": ["93.184.216.34", "127.0.0.1"] }),
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "127.0.0.1 is loopback, not public",
    });
  });

  // 6to4 tunnels through a relay we do not choose; it was judged as the
  // IPv4 address it carried, so a public one passed.
  test("a public entry that resolves to 6to4 is denied", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 443 },
        resolver({ "api.example.com": ["2002:0808:0808::1"] }),
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "2002:0808:0808::1 is reserved",
    });
  });

  test("a private entry that resolves to site-local fec0::/10 is denied", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "host.docker.internal", port: 3000 },
        resolver({ "host.docker.internal": ["fec0::1"] }),
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "fec0::1 is reserved",
    });
  });

  test("a private entry may resolve to a private address", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "host.docker.internal", port: 3000 },
        resolver({ "host.docker.internal": ["192.168.65.254"] }),
      ),
    ).toEqual({
      addresses: ["192.168.65.254"],
      allowed: true,
      scope: "private",
    });
  });

  test("link-local is refused even from the private list", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "metadata.test", port: 80 },
        resolver({ "metadata.test": ["169.254.1.1"] }),
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "169.254.1.1 is link_local",
    });
  });

  test("an allowed destination is on a list and every address it resolves to fits that list; one that does not refuses it", async () => {
    const NAMES = [
      "api.example.com",
      "host.docker.internal",
      "metadata.test",
      "metadata.google.internal",
      "metadata",
    ];
    const METADATA_NAMES = new Set(["metadata.google.internal", "metadata"]);
    // Never dialled from either list; private and loopback only from the
    // private one.
    const NEVER = new Set([
      "link_local",
      "metadata",
      "multicast",
      "reserved",
      "unspecified",
    ]);
    const PORTS = [80, 443, 3000];
    const entry = fc.record({
      host: fc.constantFrom(...NAMES),
      port: fc.constantFrom(...PORTS),
    });
    const entries = fc.array(entry, { maxLength: 3 });
    // Mostly an entry of the lists, in any case, with or without the
    // trailing dot.
    const destinationOf = (policy: EgressPolicy) => {
      const listed = [...policy.allow, ...policy.allowPrivate];
      return fc
        .tuple(
          listed.length === 0
            ? entry
            : fc.oneof(
                { arbitrary: fc.constantFrom(...listed), weight: 3 },
                { arbitrary: entry, weight: 1 },
              ),
          fc.array(fc.boolean(), { minLength: 32, maxLength: 32 }),
          fc.boolean(),
        )
        .map(([listedEntry, upper, dot]) => ({
          host:
            [...listedEntry.host]
              .map((char, index) => (upper[index] ? char.toUpperCase() : char))
              .join("") + (dot ? "." : ""),
          port: listedEntry.port,
        }));
    };
    const addresses = fc.oneof(
      {
        weight: 3,
        arbitrary: fc.constantFrom(
          "93.184.216.34",
          "2606:4700::1111",
          "10.0.0.5",
          "fd12:3456::1",
          "127.0.0.1",
          "::1",
          "169.254.169.254",
          "fd00:ec2::254",
          "::ffff:100.100.100.200",
          "64:ff9b::a9fe:a9fe",
          "fd12:3456::a9fe:a9fe",
          "169.254.1.1",
          "fe80::1%eth0",
          "224.0.0.1",
          "ff02::1",
          "0.0.0.0",
          "::",
          "192.0.2.1",
          "2002:0808:0808::1",
          "fec0::1",
          "010.0.0.1",
          "not-an-address",
        ),
      },
      {
        weight: 1,
        arbitrary: fc
          .integer({ min: 0, max: 2 ** 32 - 1 })
          .map((n) =>
            [24, 16, 8, 0].map((shift) => (n >>> shift) & 255).join("."),
          ),
      },
    );
    // null: the name does not resolve.
    const answers = fc.option(fc.array(addresses, { maxLength: 4 }));
    const cases = fc
      .record({ allow: entries, allowPrivate: entries })
      .chain((policy) =>
        fc.tuple(fc.constant(policy), destinationOf(policy), answers),
      );

    const privatePolicy: EgressPolicy = {
      allow: [],
      allowPrivate: [{ host: "metadata.test", port: 80 }],
    };
    const onPrivate = (answer: string[]) =>
      [privatePolicy, { host: "metadata.test", port: 80 }, answer] as [
        EgressPolicy,
        { host: string; port: number },
        string[] | null,
      ];
    const examples = [
      // Each cloud's documented metadata address.
      ...[
        "169.254.169.254",
        "fd00:ec2::254",
        "169.254.170.2",
        "169.254.170.23",
        "fd00:ec2::23",
        "fd20:ce::254",
        "100.100.100.200",
        "fd00:100::100:200",
        "fd00:c1::a9fe:a9fe",
        "192.0.0.192",
        "169.254.42.42",
        "fd00:42::42",
        "fe80::a9fe:a9fe",
        "fd00:a9fe:a9fe::1",
      ].map((address) => onPrivate([address])),
      // A ULA carrying 169.254.169.254, and ones that only look like it.
      ...[
        "fd12:3456::a9fe:a9fe",
        "fc00:a9fe:a9fe::",
        "FD12:3456:0:0:0:0:A9FE:A9FE",
        "fd12:3456::a9fe:a9fe%eth0",
        "fd12:a9fe::1",
        "fd12:a9fe:1:a9fe::1",
        "fd12:3:a9:fea9:fe00::",
        "2606:4700::a9fe:a9fe",
      ].map((address) => onPrivate([address])),
      // Metadata in other spellings, behind a private address that passes.
      ...[
        "fd00:ec2::254%eth0",
        "::ffff:100.100.100.200",
        "::ffff:6464:64c8",
        "64:ff9b::6464:64c8",
        "64:ff9b::a9fe:a9fe",
      ].map((address) => onPrivate(["10.0.0.5", address])),
      // All of link-local.
      ...[
        "169.254.0.1",
        "169.254.255.254",
        "fe80::1",
        "fe80::1%eth0",
        "febf:ffff::1",
        "::ffff:169.254.1.1",
      ].map((address) => onPrivate([address])),
    ];

    await assertProperty(
      fc.asyncProperty(cases, async ([lists, destination, answer]) => {
        const decision = await decideEgress(
          lists,
          destination,
          async (host) => {
            if (answer === null) throw new Error(`no such host ${host}`);
            return answer;
          },
        );
        const host = destination.host.toLowerCase().replace(/\.$/, "");
        const on = (list: EgressPolicy["allow"]) =>
          list.some(
            (entry) => entry.host === host && entry.port === destination.port,
          );
        const scope = on(lists.allow)
          ? "public"
          : on(lists.allowPrivate)
            ? "private"
            : null;
        const classes = (answer ?? []).map((address) =>
          classifyAddress(address),
        );
        const unfit = classes.findIndex(
          (kind) =>
            kind === null ||
            NEVER.has(kind) ||
            (scope === "public" && kind !== "public"),
        );

        if (decision.allowed) {
          // Every address fits the list it came from, metadata and
          // link-local on neither.
          expect(decision).toEqual({
            addresses: answer ?? [],
            allowed: true,
            scope: scope ?? "public",
          });
          for (const kind of classes) {
            expect(
              kind === "public" ||
                (scope === "private" &&
                  (kind === "private" || kind === "loopback")),
            ).toBe(true);
          }
          return;
        }
        if (scope === null) {
          expect(decision).toEqual({
            allowed: false,
            failure: "denied",
            reason: NOT_ALLOWLISTED,
          });
        } else if (METADATA_NAMES.has(host)) {
          expect(decision).toEqual({
            allowed: false,
            failure: "denied",
            reason: `${host} is a metadata service`,
          });
        } else if (answer === null || answer.length === 0) {
          expect(decision).toMatchObject({
            allowed: false,
            failure: "unresolved",
          });
        } else {
          // Refused for the first address that does not fit, wherever it sits.
          expect(unfit).toBeGreaterThanOrEqual(0);
          expect(decision.failure).toBe("denied");
          expect(decision.reason.startsWith(`${answer[unfit]} is `)).toBe(true);
        }
      }),
      { examples: examples.map((example) => [example]) },
    );
  });

  test("a name under a metadata name is not a metadata name, but its address is judged", async () => {
    const asked: string[] = [];
    const resolve = async (host: string) => {
      asked.push(host);
      return ["169.254.169.254"];
    };
    expect(
      await decideEgress(
        {
          allow: [],
          allowPrivate: [{ host: "x.api.metadata.cloud.ibm.com", port: 80 }],
        },
        { host: "x.api.metadata.cloud.ibm.com", port: 80 },
        resolve,
      ),
    ).toEqual({
      allowed: false,
      failure: "denied",
      reason: "169.254.169.254 is metadata",
    });
    expect(asked).toEqual(["x.api.metadata.cloud.ibm.com"]);
  });

  test("a metadata name is refused before it is resolved, trailing dot or not", async () => {
    const listed: EgressPolicy = {
      allow: [
        { host: "metadata.google.internal", port: 80 },
        { host: "metadata.goog", port: 80 },
        { host: "metadata.tencentyun.com", port: 80 },
        { host: "metadata.exoscale.com", port: 80 },
        { host: "api.metadata.cloud.ibm.com", port: 80 },
        { host: "api.metadata.power-iaas.cloud.ibm.com", port: 80 },
      ],
      allowPrivate: [
        { host: "metadata", port: 80 },
        { host: "instance-data.ec2.internal", port: 80 },
      ],
    };
    const asked: string[] = [];
    const resolve = async (host: string) => {
      asked.push(host);
      return ["10.0.0.5"];
    };
    for (const host of [
      "metadata.google.internal",
      "Metadata.Google.Internal.",
      "metadata",
      "metadata.",
      "metadata.goog",
      "metadata.tencentyun.com",
      "metadata.exoscale.com",
      "api.metadata.cloud.ibm.com",
      "api.metadata.power-iaas.cloud.ibm.com",
      "instance-data.ec2.internal",
    ]) {
      expect(
        await decideEgress(listed, { host, port: 80 }, resolve),
        host,
      ).toMatchObject({ allowed: false, failure: "denied" });
    }
    expect(asked).toEqual([]);
  });

  test("a host that does not resolve is denied, not allowed by default", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 443 },
        resolver({}),
      ),
    ).toEqual({
      allowed: false,
      failure: "unresolved",
      reason: "host does not resolve: no such host api.example.com",
    });
    expect(
      await decideEgress(
        policy,
        { host: "api.example.com", port: 443 },
        async () => [],
      ),
    ).toEqual({
      allowed: false,
      failure: "unresolved",
      reason: "host does not resolve",
    });
  });

  test("the trailing dot spelling of an allowlisted host still matches", async () => {
    expect(
      await decideEgress(
        policy,
        { host: "API.example.com.", port: 443 },
        resolver({ "api.example.com": ["93.184.216.34"] }),
      ),
    ).toMatchObject({ allowed: true });
  });
});

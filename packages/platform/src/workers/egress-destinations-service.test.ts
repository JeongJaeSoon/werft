import { describe, expect, test } from "bun:test";
import { isIP } from "node:net";
import {
  createEgressDestinationRequestSchema,
  EGRESS_PRESETS,
} from "@werft-ai/contracts";
import { isMetadataName } from "@werft-ai/system";
import {
  addedRedirectHostOverlaps,
  type EgressAddressRules,
  egressAddressRefusal,
  egressArrivalOf,
  egressHostOf,
  redirectHostOverlaps,
} from "./egress-destinations-service.ts";

describe("egressAddressRefusal against a credential host's address", () => {
  // db.corp carries a credential and answers 10.0.3.15; 10.0.3.30 is a
  // credential host written as an address.
  const rules: EgressAddressRules = {
    credentialRoute: async (_workspace, host) =>
      host === "db.corp" || host === "10.0.3.30",
    credentialHosts: async () => ["db.corp", "10.0.3.30"],
    redirectHosts: async () => [],
    resolve: async (host) => (host === "db.corp" ? ["10.0.3.15"] : []),
    collectorHost: null,
  };
  const judged = (text: string) => egressAddressRefusal(rules, "ws", text, 443);

  test("[보안] the address in IPv4-mapped and NAT64 form, dotted or hex, in any case, is refused", async () => {
    for (const text of [
      "10.0.3.15",
      "[::ffff:10.0.3.15]",
      "[::ffff:a00:30f]",
      "[::FFFF:A00:30F]",
      "[64:ff9b::a00:30f]",
      "[64:ff9b::10.0.3.15]",
      "[::ffff:a00:31e]",
      "[64:ff9b::a00:31e]",
    ]) {
      expect([text, await judged(text)]).toEqual([
        text,
        { refused: "credential_route_host" },
      ]);
    }
  });

  test("another address, IPv6 or carrying another IPv4, passes", async () => {
    for (const [text, host] of [
      ["[2001:db8::1]", "2001:db8::1"],
      ["[::ffff:a00:310]", "::ffff:a00:310"],
      ["[64:ff9b::a00:310]", "64:ff9b::a00:310"],
      ["[64:ff9b:1::a00:30f]", "64:ff9b:1::a00:30f"],
      ["[::a00:30f]", "::a00:30f"],
      ["10.0.3.16", "10.0.3.16"],
    ] as const) {
      expect([text, await judged(text)]).toEqual([text, { host }]);
    }
  });
});

describe("egressAddressRefusal against a credential host written IPv4-mapped", () => {
  // The operator's list holds the host in the form the proxy keys as its IPv4
  // address, so the console meets it in the form `egressHostOf` keeps.
  const judging = (credentialHost: string) => {
    const rules: EgressAddressRules = {
      credentialRoute: async () => false,
      credentialHosts: async () => [credentialHost],
      redirectHosts: async () => [],
      resolve: async () => [],
      collectorHost: null,
    };
    return (text: string) => egressAddressRefusal(rules, "ws", text, 443);
  };

  test("[보안] the IPv4 address and every other spelling of it are refused like the proxy blocks them", async () => {
    for (const [credentialHost, texts] of [
      [
        "::ffff:10.0.3.30",
        [
          "10.0.3.30",
          "[::ffff:10.0.3.30]",
          "[::ffff:a00:31e]",
          "[64:ff9b::a00:31e]",
        ],
      ],
      [
        "::ffff:127.0.0.1",
        ["127.0.0.1", "[::ffff:127.0.0.1]", "[::ffff:7f00:1]"],
      ],
    ] as const) {
      const judged = judging(credentialHost);
      for (const text of texts) {
        expect([credentialHost, text, await judged(text)]).toEqual([
          credentialHost,
          text,
          { refused: "credential_route_host" },
        ]);
      }
    }
  });

  test("an address that arrives somewhere else passes", async () => {
    const judged = judging("::ffff:10.0.3.30");
    expect(await judged("10.0.3.31")).toEqual({ host: "10.0.3.31" });
    expect(await judged("[::ffff:a00:31f]")).toEqual({
      host: "::ffff:a00:31f",
    });
  });
});

describe("egressArrivalOf", () => {
  test("an IPv4-mapped or NAT64 address arrives at the IPv4 address it carries", () => {
    expect(egressArrivalOf("::ffff:a00:30f")).toBe("10.0.3.15");
    expect(egressArrivalOf("::ffff:0:0")).toBe("0.0.0.0");
    expect(egressArrivalOf("64:ff9b::a00:30f")).toBe("10.0.3.15");
    expect(egressArrivalOf("64:ff9b::5")).toBe("0.0.0.5");
    expect(egressArrivalOf("64:ff9b::")).toBe("0.0.0.0");
  });

  test("any other address arrives at itself", () => {
    for (const address of [
      "10.0.3.15",
      "2001:db8::1",
      "::ffff:5",
      "::a00:30f",
      "64:ff9b:1::a00:30f",
      "64:ff9b::1:0:5",
      "::ffff:0:a00:30f",
    ]) {
      expect(egressArrivalOf(address)).toBe(address);
    }
  });
});

describe("egressHostOf", () => {
  test("a name is kept in lower case ASCII without its trailing dot", () => {
    expect(egressHostOf("API.Example.com.")).toBe("api.example.com");
    expect(egressHostOf("bücher.example")).toBe("xn--bcher-kva.example");
    expect(egressHostOf("my_host.corp")).toBe("my_host.corp");
  });

  test("an IP address is kept as written, IPv6 without brackets", () => {
    expect(egressHostOf("10.0.3.15")).toBe("10.0.3.15");
    expect(egressHostOf("[FD00::15]")).toBe("fd00::15");
    expect(egressHostOf("fd00:0:0::15")).toBe("fd00::15");
  });

  test("anything but one exact host is refused", () => {
    for (const text of [
      "*.example.com",
      "api.*.com",
      "api.example.com:443",
      "https://api.example.com",
      "api.example.com/v1",
      "user@api.example.com",
      "fe80::1%eth0",
      "1.2.3",
      "0x7f.1",
      "[api.example.com]",
      "api..example.com",
      "-api.example.com",
      "api example.com",
      "",
      `${"a".repeat(64)}.example.com`,
    ]) {
      expect([text, egressHostOf(text)]).toEqual([text, null]);
    }
  });
});

describe("redirectHostOverlaps", () => {
  const allowed = [
    { host: "cdn.example.test", port: 443 },
    { host: "fd00::15", port: 8443 },
    { host: "10.0.3.15", port: 443 },
  ];

  test("the same host at the same port, however its case, trailing dot, brackets, zeros or port padding are written", () => {
    for (const entry of [
      "cdn.example.test:443",
      "CDN.Example.TEST:443",
      "cdn.example.test.:443",
      "cdn.example.test:0443",
      "[fd00::15]:8443",
      "[FD00:0:0::15]:8443",
      "10.0.3.15:443",
    ]) {
      expect([entry, redirectHostOverlaps([entry], allowed)]).toEqual([
        entry,
        [entry],
      ]);
    }
  });

  test("an allowed address kept in another case or with its trailing dot is the same host too", () => {
    expect(
      redirectHostOverlaps(
        ["cdn.example.test:443", "[fd00::15]:443"],
        [
          { host: "CDN.example.test.", port: 443 },
          { host: "FD00:0::15", port: 443 },
        ],
      ),
    ).toEqual(["cdn.example.test:443", "[fd00::15]:443"]);
  });

  test("another port, a parent or child name, a neighbouring address or a wildcard is no overlap", () => {
    for (const entry of [
      "cdn.example.test:444",
      "cdn.example.test:8443",
      "example.test:443",
      "a.cdn.example.test:443",
      "cdn.example.test2:443",
      "xcdn.example.test:443",
      "[fd00::16]:8443",
      "[fd00::15]:443",
      "10.0.3.16:443",
      "10.0.3.1:443",
      "*.example.test:443",
    ]) {
      expect([entry, redirectHostOverlaps([entry], allowed)]).toEqual([
        entry,
        [],
      ]);
    }
  });

  test("every overlapping entry is named, as saved and in its order, and none twice from two rows", () => {
    expect(
      redirectHostOverlaps(
        ["10.0.3.15:443", "free.example.test:443", "CDN.example.test:443"],
        [...allowed, { host: "cdn.example.test", port: 443 }],
      ),
    ).toEqual(["10.0.3.15:443", "CDN.example.test:443"]);
    expect(redirectHostOverlaps([], allowed)).toEqual([]);
    expect(redirectHostOverlaps(["cdn.example.test:443"], [])).toEqual([]);
  });
});

describe("addedRedirectHostOverlaps", () => {
  const allowed = [
    { host: "cdn.example.test", port: 443 },
    { host: "fd00::15", port: 8443 },
    { host: "10.0.3.15", port: 443 },
  ];
  const saved = [
    "cdn.example.test:443",
    "[fd00::15]:8443",
    "free.example.test:443",
  ];

  test("taking one overlapping entry off while another stays adds no overlap", () => {
    expect(
      addedRedirectHostOverlaps(
        saved,
        ["[fd00::15]:8443", "free.example.test:443"],
        allowed,
      ),
    ).toEqual([]);
  });

  test("adding an entry that overlaps nothing, with the overlapping ones kept as written another way, adds none", () => {
    expect(
      addedRedirectHostOverlaps(
        saved,
        [
          "CDN.example.test.:443",
          "[FD00:0::15]:8443",
          "free.example.test:443",
          "10.0.3.15:444",
        ],
        allowed,
      ),
    ).toEqual([]);
  });

  test("[보안] an entry that newly overlaps is named, as written, beside the ones that already did", () => {
    expect(
      addedRedirectHostOverlaps(saved, [...saved, "10.0.3.15:443"], allowed),
    ).toEqual(["10.0.3.15:443"]);
    expect(
      addedRedirectHostOverlaps([], ["CDN.example.test:443"], allowed),
    ).toEqual(["CDN.example.test:443"]);
  });
});

describe("the address sets the console brings in", () => {
  test("every address passes the save's own judgment, as written, and each set's request body parses", async () => {
    const rules: EgressAddressRules = {
      credentialRoute: async () => false,
      credentialHosts: async () => [],
      redirectHosts: async () => [],
      resolve: async () => ["93.184.216.34"],
      collectorHost: null,
    };
    for (const preset of EGRESS_PRESETS) {
      expect(preset.entries.length, preset.id).toBeGreaterThan(0);
      for (const entry of preset.entries) {
        expect([
          entry.host,
          await egressAddressRefusal(rules, "ws", entry.host, entry.port),
        ]).toEqual([entry.host, { host: entry.host }]);
        expect(
          createEgressDestinationRequestSchema.safeParse({
            host: entry.host,
            port: entry.port,
            methods: [...entry.methods],
            preset: preset.id,
          }).success,
          entry.host,
        ).toBe(true);
      }
    }
  });

  test("every address in every set is read-only and a public name: no IP address, metadata name or local name", () => {
    for (const preset of EGRESS_PRESETS) {
      for (const entry of preset.entries) {
        const name = entry.host.replace(/^\*\./, "");
        expect([entry.host, [...entry.methods].sort()]).toEqual([
          entry.host,
          ["GET", "HEAD", "OPTIONS"],
        ]);
        // These pass the refusal above as written and are judged only by the
        // save's network lookup, which the set must not lean on.
        expect([
          entry.host,
          isIP(name),
          isMetadataName(name),
          name.includes("."),
          /\.(localhost|local|internal)\.?$/i.test(name),
        ]).toEqual([entry.host, 0, false, true, false]);
      }
    }
  });

  test("a set no release names is refused by the request", () => {
    expect(
      createEgressDestinationRequestSchema.safeParse({
        host: "registry.npmjs.org",
        preset: "left-pad",
      }).success,
    ).toBe(false);
  });
});

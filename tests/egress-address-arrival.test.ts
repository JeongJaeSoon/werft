import { describe, expect, test } from "bun:test";
import {
  ipv4Addresses,
  ipv4Text,
  ipv6Addresses,
  spell,
  spellings,
} from "@werft-ai/testkit/addresses";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { addressKey, nat64Ipv4 } from "../apps/egress-proxy/src/host-key.ts";
import {
  egressArrivalOf,
  egressHostOf,
} from "../packages/platform/src/workers/egress-destinations-service.ts";

// The console holds an address written out to the credential hosts'
// addresses as the proxy holds a connection's: the IPv4 address it arrives
// at when IPv6 carries one, else the address itself.

const consoleArrival = (text: string): string | null => {
  const kept = egressHostOf(text);
  return kept === null ? null : egressArrivalOf(kept);
};
const proxyArrival = (text: string): string | null =>
  nat64Ipv4(text) ?? addressKey(text);

describe("the console and the proxy agree on where an address arrives", () => {
  test("[보안] an IPv4 address written IPv4-mapped or NAT64, dotted or hex, in any case, is that address to both", () => {
    for (const [text, arrival] of [
      ["10.0.3.15", "10.0.3.15"],
      ["[::ffff:10.0.3.15]", "10.0.3.15"],
      ["[::ffff:a00:30f]", "10.0.3.15"],
      ["[::FFFF:A00:30F]", "10.0.3.15"],
      ["[64:ff9b::a00:30f]", "10.0.3.15"],
      ["[2001:db8::1]", "2001:db8::1"],
      ["[64:ff9b:1::a00:30f]", "64:ff9b:1::a00:30f"],
    ] as const) {
      expect([text, consoleArrival(text), proxyArrival(text)]).toEqual([
        text,
        arrival,
        arrival,
      ]);
    }
  });

  test("an IPv6 spelling isIP takes and the URL parser refuses is no address to either", () => {
    for (const text of ["0:0::0:0:0.0.0.1", "[0:0::0:0:0.0.0.1]"]) {
      expect([text, consoleArrival(text), proxyArrival(text)]).toEqual([
        text,
        null,
        null,
      ]);
    }
  });

  test("any IPv4 or IPv6 address, in any spelling without a zone, arrives at the same place for both", () => {
    const addresses = fc.oneof(
      ipv4Addresses.map(ipv4Text),
      fc
        .tuple(ipv6Addresses, spellings)
        .map(([n, spelling]) => spell(n, { ...spelling, zone: "" })),
    );
    assertProperty(
      fc.property(addresses, (text) => {
        expect([text, consoleArrival(text)]).toEqual([
          text,
          proxyArrival(text),
        ]);
      }),
    );
  });
});

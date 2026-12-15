import { describe, expect, test } from "bun:test";
import {
  addedRedirectHostOverlaps,
  egressHostOf,
  redirectHostOverlaps,
} from "./egress-destinations-service.ts";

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

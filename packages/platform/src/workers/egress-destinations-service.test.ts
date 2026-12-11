import { describe, expect, test } from "bun:test";
import { egressHostOf } from "./egress-destinations-service.ts";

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

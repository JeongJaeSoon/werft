import { expect, test } from "bun:test";
import { PUBLIC_PACKAGE_HOSTS as PLATFORM_HOSTS } from "@werft-ai/platform";
import { refusalWords } from "../proxy-words.ts";
import { PUBLIC_PACKAGE_HOSTS } from "./registry-hosts.ts";

test("the proxy names the same registry hosts the server refuses", () => {
  expect([...PUBLIC_PACKAGE_HOSTS].sort()).toEqual([...PLATFORM_HOSTS].sort());
});

test("a direct request to a registry is told where its packages come from", () => {
  const said = (host: string, port = 443) =>
    refusalWords({ host, port }, "destination is not allowlisted", true);
  for (const host of PUBLIC_PACKAGE_HOSTS) {
    for (const port of [443, 80]) {
      expect(said(host, port)).toStartWith(
        `egress denied: destination is not allowlisted (${host}:${port}). Packages from this registry come only through the session's package settings`,
      );
    }
    expect([host, said(host).includes("uv follows them from version 0.13.13")])
      // Only PyPI's own names speak of uv.
      .toEqual([
        host,
        host === "pypi.org" || host === "files.pythonhosted.org",
      ]);
  }
  expect(said("api.example.com")).toBe(
    "egress denied: destination is not allowlisted (api.example.com:443)",
  );
});

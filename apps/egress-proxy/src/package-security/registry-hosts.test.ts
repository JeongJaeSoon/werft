import { expect, test } from "bun:test";
import { PUBLIC_PACKAGE_HOSTS as PLATFORM_HOSTS } from "@werft-ai/platform";
import { refusedDestination } from "../agent-reply.ts";
import { NOT_ALLOWLISTED } from "../policy.ts";
import { PUBLIC_PACKAGE_HOSTS } from "./registry-hosts.ts";

test("the proxy names the same registry hosts the server refuses", () => {
  expect([...PUBLIC_PACKAGE_HOSTS].sort()).toEqual([...PLATFORM_HOSTS].sort());
});

test("a direct request to a registry is told where its packages come from", () => {
  const said = (host: string, port = 443) =>
    refusedDestination({ host, port }, NOT_ALLOWLISTED);
  for (const host of PUBLIC_PACKAGE_HOSTS) {
    for (const port of [443, 80]) {
      expect(said(host, port)).toMatchObject({
        code: "package_host_direct",
        next: "fix_call",
        message: expect.stringContaining(`connect to ${host} directly`),
      });
    }
    // Only PyPI's own names speak of uv.
    expect([host, said(host).message.includes("0.13.13")]).toEqual([
      host,
      host === "pypi.org" || host === "files.pythonhosted.org",
    ]);
  }
  expect(said("api.example.com").code).toBe("address_not_allowed");
});

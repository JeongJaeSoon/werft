import { expect, test } from "bun:test";
import { createPackageUpdates } from "./automatic-updates.ts";
import type { PackageSecurityStore } from "./ports/package-security-store.ts";

const ROUTINE = {
  workspaceId: crypto.randomUUID(),
  updatesRepositoryId: "app",
};
type Found = Awaited<ReturnType<PackageSecurityStore["automaticUpdates"]>>;
const FOUND: Found = {
  name: "acme/app",
  packages: [
    {
      registry: "npm",
      name: "lib",
      version: "2.3.0",
      severity: "high",
      fixed: "2.3.2",
      advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
    },
  ],
};

const updates = (found: Found, underWay = false) =>
  createPackageUpdates({
    updateUnderWay: async () => underWay,
    automaticUpdates: async (...of) => {
      expect(of).toEqual([ROUTINE.workspaceId, "app"]);
      return found;
    },
  })(ROUTINE);

test("tells what to update, and to leave the merge to a person", async () => {
  const told = await updates(FOUND);
  expect(told).toContain("acme/app");
  expect(told).toContain("2.3.2");
  expect(told).toContain("Do not merge it");
});

test("has nothing to do without packages, or with an update under way", async () => {
  expect(await updates(null)).toBeNull();
  expect(await updates(FOUND, true)).toBeNull();
});

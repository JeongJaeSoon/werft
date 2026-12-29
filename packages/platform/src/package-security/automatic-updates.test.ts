import { expect, test } from "bun:test";
import { createPackageUpdates } from "./automatic-updates.ts";
import type { VulnerablePackage } from "./ports/package-records.ts";
import type { PackageSecurityStore } from "./ports/package-security-store.ts";
import { updateRequest, updatesBlock } from "./repository-updates.ts";

const ROUTINE = {
  workspaceId: crypto.randomUUID(),
  updatesRepositoryId: "app",
};
type Found = Awaited<ReturnType<PackageSecurityStore["automaticUpdates"]>>;
const packageOf = (
  name: string,
  severity: VulnerablePackage["severity"] = "high",
): VulnerablePackage => ({
  registry: "npm",
  name,
  version: "2.3.0",
  severity,
  fixed: "2.3.2",
  advisories: [{ id: "GHSA-xxxx-xxxx-xxxx", summary: "Example" }],
});
const FOUND: Found = { name: "acme/app", packages: [packageOf("lib")] };
const ROOM = 32_768;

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
  if (told.block !== null) throw new Error("blocked");
  const words = told.say(ROOM);
  expect(words).toContain("acme/app");
  expect(words).toContain("2.3.2");
  expect(words).toContain("Do not merge it");
  expect(words).not.toContain("did not fit");
});

test("has nothing to do without packages, or with an update under way", async () => {
  expect(await updates(null)).toEqual({ block: "unchanged" });
  expect(await updates(FOUND, true)).toEqual({ block: "unchanged" });
});

test("does not say there is nothing to update when that could not be told", async () => {
  expect(await updates("unread")).toEqual({ block: "source_unreadable" });
});

// Listed after the high ones, so that only sorting puts the critical first.
const MANY = [
  ...Array.from({ length: 1_000 }, (_, at) => packageOf(`high-${at}`)),
  ...Array.from({ length: 40 }, (_, at) =>
    packageOf(`critical-${at}`, "critical"),
  ),
];
const named = (words: string, name = "") =>
  words.split(`npm ${name}`).length - 1;

test.each([ROOM, 9_000])(
  "names the most serious that fit in %d bytes, and how many are left",
  (room) => {
    const words = updatesBlock("acme/app", MANY, room);
    expect(Buffer.byteLength(words)).toBeLessThanOrEqual(room);
    const count = named(words);
    expect(count).toBeGreaterThan(40);
    expect(named(words, "critical-")).toBe(40);
    expect(words).toContain(`${MANY.length - count} more did not fit`);
    expect(words).toContain(`${count} most serious of ${MANY.length}`);
    // One more would not have fit.
    expect(room - Buffer.byteLength(words)).toBeLessThan(150);
  },
);

test("a package with hundreds of advisories takes no more than its line", () => {
  const advisories = Array.from({ length: 900 }, (_, at) => ({
    id: `GHSA-${at}`,
    summary: "s".repeat(60),
  }));
  const words = updatesBlock(
    "acme/app",
    [{ ...packageOf("lib", "critical"), advisories }],
    ROOM,
  );
  expect(Buffer.byteLength(words)).toBeLessThan(2_000);
  expect(words).toContain("895 more");
});

test.each(["ko", "en", "ja"] as const)(
  "the first message a person starts with fits a session's (%s)",
  (locale) => {
    const { message } = updateRequest("acme/app", MANY, locale);
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(ROOM);
    expect(message).toContain("more did not fit");
  },
);

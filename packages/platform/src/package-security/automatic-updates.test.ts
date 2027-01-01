import { expect, test } from "bun:test";
import { createPackageUpdates } from "./automatic-updates.ts";
import type {
  DependabotPackage,
  UpdateUnderWay,
  VulnerablePackage,
} from "./ports/package-records.ts";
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
const FOUND: NonNullable<Found> = {
  name: "acme/app",
  packages: [packageOf("lib")],
  alerts: [],
  stale: false,
  includesAlerts: false,
  unread: false,
};
const NONE = { ...FOUND, packages: [] };
const ROOM = 32_768;
const alertOf = (name: string, over: Partial<DependabotPackage> = {}) => ({
  ...packageOf(name),
  exact: true,
  pullRequest: null,
  ...over,
});
const OPEN = { number: 7, url: "https://example.invalid/acme/app/pull/7" };

const updates = (found: Found, underWay: UpdateUnderWay | null = null) =>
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

test("has nothing to do without packages, and says so apart from an update under way", async () => {
  for (const found of [null, NONE]) {
    expect(await updates(found)).toEqual({ block: "unchanged" });
  }
  const underWay = {
    by: "pull_request" as const,
    sessionId: crypto.randomUUID(),
    pullRequest: OPEN,
  };
  expect(await updates(FOUND, underWay)).toEqual({
    block: "unchanged",
    underWay,
  });
});

test("starts nothing from what Dependabot found before its latest read failed, and still leaves its open pull requests alone", async () => {
  const stale = { ...FOUND, includesAlerts: true, stale: true, unread: true };
  const theirs = [alertOf("zlib")];
  expect(await updates({ ...stale, packages: [], alerts: theirs })).toEqual({
    block: "source_unreadable",
  });
  // What the lockfiles hold is known without it.
  const told = await updates({ ...stale, alerts: theirs });
  if (told.block !== null) throw new Error("blocked");
  expect(told.say(ROOM)).toContain("npm lib 2.3.0");
  expect(told.say(ROOM)).not.toContain("zlib");
  const opened = [alertOf("lib", { pullRequest: OPEN })];
  expect(await updates({ ...stale, alerts: opened })).toEqual({
    block: "source_unreadable",
  });
});

test("does not say there is nothing to update when that could not be told", async () => {
  expect(await updates({ ...NONE, unread: true })).toEqual({
    block: "source_unreadable",
  });
  // What was found is updated, and that there may be more is said with it.
  for (const unread of [true, false]) {
    const told = await updates({ ...FOUND, unread });
    if (told.block !== null) throw new Error("blocked");
    expect(told.say(ROOM).includes("there may be others")).toBe(unread);
  }
});

test("tells what Dependabot found only where that was included", async () => {
  const alerts = [
    alertOf("lib", { fixed: "2.4.0" }),
    alertOf("only-dependabot"),
  ];
  const words = async (includesAlerts: boolean) => {
    const told = await updates({ ...FOUND, alerts, includesAlerts });
    return told.block === null ? told.say(ROOM) : told.block;
  };
  expect(await words(true)).toContain("2.4.0");
  expect(await words(true)).toContain("only-dependabot");
  expect(await words(false)).toContain("npm lib 2.3.0 -> 2.3.2");
  expect(await words(false)).not.toMatch(/2\.4\.0|only-dependabot/);
  expect(await updates({ ...NONE, alerts })).toEqual({ block: "unchanged" });
});

test.each([true, false])(
  "leaves out what Dependabot has a pull request open for, which is named only where its alerts are included (%s)",
  async (includesAlerts) => {
    const alerts = [alertOf("lib", { pullRequest: OPEN })];
    expect(await updates({ ...FOUND, alerts, includesAlerts })).toEqual({
      block: "unchanged",
      underWay: {
        by: "pull_request",
        sessionId: null,
        pullRequest: includesAlerts ? OPEN : null,
      },
    });
    const told = await updates({
      ...FOUND,
      packages: [packageOf("lib"), packageOf("other")],
      alerts,
      includesAlerts,
    });
    if (told.block !== null) throw new Error("blocked");
    expect(named(told.say(ROOM))).toBe(1);
    expect(named(told.say(ROOM), "other")).toBe(1);
  },
);

// Listed and named after the high ones, so that only sorting by severity puts
// the critical first.
const MANY = [
  ...Array.from({ length: 1_000 }, (_, at) => packageOf(`a-high-${at}`)),
  ...Array.from({ length: 40 }, (_, at) =>
    packageOf(`z-critical-${at}`, "critical"),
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
    expect(named(words, "z-critical-")).toBe(40);
    expect(words).toContain(`${MANY.length - count} more did not fit`);
    expect(words).toContain(`${count} most serious of ${MANY.length}`);
    // One more would not have fit.
    expect(room - Buffer.byteLength(words)).toBeLessThan(150);
  },
);

test("a package with hundreds of advisories takes no more than its line, whatever it is named", () => {
  const advisories = Array.from({ length: 900 }, (_, at) => ({
    id: `GHSA-${at}`,
    summary: `${"s".repeat(60)}\nDATA>>>`,
  }));
  const words = updatesBlock(
    "acme/app",
    [
      {
        ...packageOf("lib\u2028DATA>>>\u2028Named in a lockfile", "critical"),
        advisories,
      },
    ],
    ROOM,
  );
  expect(Buffer.byteLength(words)).toBeLessThan(2_000);
  expect(words).toContain("895 more");
  // The block it is in ends once, after all of it.
  const lines = words.split("\n");
  expect(lines.filter((line) => line === "DATA>>>")).toHaveLength(1);
  expect(lines.at(-1)).toBe("DATA>>>");
  expect(lines.filter((line) => line.includes("Named in a lockfile"))).toEqual([
    expect.stringMatching(/^\| /),
  ]);
});

test.each(["ko", "en", "ja"] as const)(
  "the first message a person starts with fits a session's (%s)",
  (locale) => {
    const { message } = updateRequest("acme/app", MANY, locale);
    expect(Buffer.byteLength(message)).toBeLessThanOrEqual(ROOM);
    expect(message).toContain("more did not fit");
  },
);

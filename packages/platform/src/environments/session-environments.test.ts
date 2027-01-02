import { expect, test } from "bun:test";
import type { AdvisoryList } from "@werft-ai/system/package-advisories";
import type { PackageAllowance } from "../package-security/index.ts";
import { environmentObjectKey } from "./objects.ts";
import type { SessionEnvironment } from "./ports/environment-access.ts";
import { createSessionEnvironments } from "./session-environments.ts";

const FILE = "https://files.example.com/tool.tar.gz";
const BAD = { registry: "npm", name: "evil", version: "1.0.0", early: null };
const MADE: SessionEnvironment = {
  id: "build",
  workspaceId: "ws",
  sha256: "a".repeat(64),
  size: 10,
  madeAt: new Date(0),
  packages: [BAD],
  listed: [],
  compares: false,
};
const OF = {
  sessionId: "ses_1",
  attemptId: "att_1",
  repositoryId: "web",
  arch: "arm64",
  compares: true,
};

function starting(
  of: {
    malicious?: boolean;
    allowed?: string | Partial<PackageAllowance>;
    found?: boolean;
    made?: Partial<SessionEnvironment>;
    withdrawn?: boolean;
    setupMs?: number;
  } = {},
) {
  const seen: string[] = [];
  const allowance: PackageAllowance = {
    registry: "npm",
    package: "evil",
    version: "1.0.0",
    reason: "known_malware",
    ...(typeof of.allowed === "string" ? { version: of.allowed } : of.allowed),
  };
  const environments = createSessionEnvironments({
    store: {
      find: async () => (of.found === false ? null : { ...MADE, ...of.made }),
      // Another workspace prepared the same repository.
      repositoryOf: async (id) =>
        [MADE.id, "theirs"].includes(id) ? "web" : null,
      wanted: async () => void seen.push("wanted"),
      used: async () => void seen.push("used"),
      compared: async () => ({ files: [], setupMs: of.setupMs ?? 0 }),
      discard: async (id) => void seen.push(`discard ${id}`),
    },
    fetchedFiles: async () => ({
      generated_at: "2027-01-02T00:00:00Z",
      files: new Map([
        [
          FILE,
          of.withdrawn
            ? { state: "withdrawn" }
            : { state: "listed", sha256: "a".repeat(64) },
        ],
      ]),
    }),
    advisories: async () => ({
      list: {
        malicious: () => (of.malicious ? { id: "MAL-1" } : null),
      } as unknown as AdvisoryList,
    }),
    allowances: async () => (of.allowed === undefined ? [] : [allowance]),
    minReleaseAgeDays: async () => 7,
    tookPackages: () => void seen.push("took"),
  });
  return { environments, seen };
}

test("a session starts from it, and its packages become the session's", async () => {
  const { environments, seen } = starting();
  expect(await environments.start(OF)).toEqual({
    object_key: environmentObjectKey("build"),
    sha256: MADE.sha256,
    size: 10,
  });
  expect(seen).toEqual(["wanted", "used", "took"]);
});

test("one package now known as malicious lets go of all of it, its file too", async () => {
  const { environments, seen } = starting({ malicious: true });
  const reads = { ...OF, environmentId: "build" };
  expect(await environments.start(OF)).toBeNull();
  expect(seen).toEqual(["wanted"]);
  expect(await environments.mayRead(reads)).toBe(false);
  expect(await starting().environments.mayRead(reads)).toBe(true);
});

test("a malicious version is let in only where an owner let that version in", async () => {
  const start = (allowed: string) =>
    starting({ malicious: true, allowed }).environments.start(OF);
  expect(await start("1.0.0")).not.toBeNull();
  expect(await start("*")).not.toBeNull();
  expect(await start("2.0.0")).toBeNull();
});

test.each([
  { reason: "release_too_new" },
  { registry: "pypi" },
  { package: "evil-too" },
] as Partial<PackageAllowance>[])(
  "nor by what an owner let in otherwise: %j",
  async (allowed) => {
    const { environments } = starting({ malicious: true, allowed });
    expect(await environments.start(OF)).toBeNull();
    expect(await environments.mayRead({ ...OF, environmentId: "build" })).toBe(
      false,
    );
  },
);

test("a session reads the one it would start from, and no other of the repository", async () => {
  const { environments } = starting();
  const reads = (environmentId: string) =>
    environments.mayRead({ ...OF, environmentId });
  expect(await reads("build")).toBe(true);
  expect(await reads("theirs")).toBe(false);
  expect(await reads("unknown")).toBe(false);
});

test("one with a file that was taken off the list is no start any more, nor is its file read", async () => {
  const made = { listed: [FILE] };
  expect(await starting({ made }).environments.start(OF)).not.toBeNull();
  const { environments } = starting({ made, withdrawn: true });
  expect(await environments.start(OF)).toBeNull();
  expect(await environments.mayRead({ ...OF, environmentId: "build" })).toBe(
    false,
  );
});

test("one that is to be compared is given, with its id, to a worker that has it compared alone", async () => {
  const { environments, seen } = starting({ made: { compares: true } });
  expect(await environments.start({ ...OF, compares: false })).toBeNull();
  expect(seen).toEqual(["wanted"]);
  expect(await environments.start(OF)).toMatchObject({ compare: "build" });
});

test("comparing takes half the time the commands took, and never over three minutes", async () => {
  const within = async (setupMs: number) =>
    (
      await starting({ setupMs }).environments.comparison({
        ...OF,
        environmentId: "build",
      })
    )?.withinMs;
  expect(await within(40_000)).toBe(20_000);
  expect(await within(3_600_000)).toBe(180_000);
});

test("[보안] a session has the one it starts from let go of, and no other", async () => {
  const { environments, seen } = starting();
  for (const environmentId of ["theirs", "unknown"]) {
    const of = { ...OF, environmentId };
    expect(await environments.comparison(of)).toBeNull();
    expect(await environments.differs(of)).toBe(false);
  }
  expect(seen).toEqual([]);
  expect(await environments.differs({ ...OF, environmentId: "build" })).toBe(
    true,
  );
  expect(seen).toEqual(["discard build"]);
});

test("a repository with nothing prepared stays in use", async () => {
  const { environments, seen } = starting({ found: false });
  expect(await environments.start(OF)).toBeNull();
  expect(seen).toEqual(["wanted"]);
});

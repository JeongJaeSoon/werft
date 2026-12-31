import { describe, expect, test } from "bun:test";
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { deflateRawSync } from "node:zlib";
import { linesOf, type OsvAdvisory, zipEntries } from "./package-advisories.ts";

function advisory(
  id: string,
  affected: NonNullable<OsvAdvisory["affected"]>[number],
  more: Partial<OsvAdvisory> = {},
): OsvAdvisory {
  return {
    id,
    affected: [
      { package: { ecosystem: "npm", name: "fake-pkg" }, ...affected },
    ],
    ...more,
  };
}
const all = { ranges: [{ type: "SEMVER", events: [{ introduced: "0" }] }] };
const fixed = {
  ranges: [
    { type: "SEMVER", events: [{ introduced: "1.0.0" }, { fixed: "1.2.3" }] },
  ],
};
const reviewed = { github_reviewed: true, severity: "HIGH" };

describe("what an advisory gives the list", () => {
  test("a malicious package blocks every version, or the ones it names", () => {
    expect(linesOf(advisory("MAL-1", all), "npm")).toMatchObject([
      { kind: "malicious", name: "fake-pkg", id: "MAL-1", versions: ["*"] },
    ]);
    expect(
      linesOf(advisory("MAL-2", { versions: ["1.0.1", "1.0.2"] }), "npm"),
    ).toMatchObject([{ versions: ["1.0.1", "1.0.2"] }]);
    expect(linesOf(advisory("MAL-3", fixed), "npm")).toMatchObject([
      { versions: [">=1.0.0 <1.2.3"] },
    ]);
  });

  test("a withdrawn advisory gives nothing", () => {
    const withdrawn = { withdrawn: "2026-01-01T00:00:00Z" };
    expect(linesOf(advisory("MAL-1", all, withdrawn), "npm")).toEqual([]);
    expect(
      linesOf(
        advisory("GHSA-1", fixed, {
          ...withdrawn,
          database_specific: reviewed,
        }),
        "npm",
      ),
    ).toEqual([]);
  });

  test("only a reviewed critical or high advisory gives its fix", () => {
    const of = (database_specific?: OsvAdvisory["database_specific"]) =>
      linesOf(
        advisory("GHSA-1", fixed, database_specific && { database_specific }),
        "npm",
      );
    expect(of(reviewed)).toMatchObject([
      { kind: "fix", version: "1.2.3", id: "GHSA-1" },
    ]);
    expect(of({ github_reviewed: true, severity: "CRITICAL" })).toHaveLength(1);
    expect(of({ github_reviewed: true, severity: "MODERATE" })).toEqual([]);
    expect(of({ github_reviewed: false, severity: "HIGH" })).toEqual([]);
    expect(of()).toEqual([]);
  });

  test("a fix says what it is for: its own release line's versions alone", () => {
    const more = {
      summary: "A made-up\nflaw",
      database_specific: { github_reviewed: true, severity: "CRITICAL" },
    };
    const events = [
      { introduced: "0" },
      { fixed: "1.2.3" },
      { introduced: "2.0" },
      { fixed: "2.1" },
    ];
    const about = { severity: "critical", summary: "A made-up flaw" };
    expect(
      linesOf(
        advisory("GHSA-1", { ranges: [{ type: "SEMVER", events }] }, more),
        "npm",
      ),
    ).toMatchObject([
      { flaw: { ...about, affected: [">=0.0.0-0 <1.2.3"] } },
      { flaw: { ...about, affected: [">=2.0 <2.1"] } },
    ]);
    expect(
      linesOf(
        advisory(
          "GHSA-1",
          {
            package: { ecosystem: "PyPI", name: "fake-pkg" },
            versions: ["0.9", "1.10rc1", "1.2.2", "2.0.0", "2.0.5"],
            ranges: [{ type: "ECOSYSTEM", events }],
          },
          more,
        ),
        "PyPI",
      ),
    ).toMatchObject([
      { flaw: { affected: ["0.9", "1.2.2"] } },
      { flaw: { affected: ["2", "2.0.5"] } },
    ]);
  });

  test("another ecosystem's package in the same advisory is not taken", () => {
    expect(linesOf(advisory("MAL-1", all), "PyPI")).toEqual([]);
    expect(
      linesOf(
        advisory("MAL-1", {
          ...all,
          package: { ecosystem: "PyPI", name: "Fake_Pkg" },
        }),
        "PyPI",
      ),
    ).toMatchObject([{ name: "fake-pkg" }]);
  });
});

/** An archive as zip writes it: local files, a directory, its end. */
function zipOf(files: Record<string, string>, zip64: boolean): Buffer {
  const parts: Buffer[] = [];
  const directory: Buffer[] = [];
  let at = 0;
  for (const [name, text] of Object.entries(files)) {
    const body = deflateRawSync(Buffer.from(text));
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(name.length, 26);
    const entry = Buffer.alloc(46);
    entry.writeUInt32LE(0x02014b50, 0);
    entry.writeUInt16LE(8, 10);
    entry.writeUInt32LE(body.length, 20);
    entry.writeUInt16LE(name.length, 28);
    entry.writeUInt32LE(at, 42);
    parts.push(local, Buffer.from(name), body);
    directory.push(entry, Buffer.from(name));
    at += 30 + name.length + body.length;
  }
  const listed = Buffer.concat(directory);
  const count = Object.keys(files).length;
  const end64 = Buffer.alloc(56);
  end64.writeUInt32LE(0x06064b50, 0);
  end64.writeBigUInt64LE(BigInt(count), 32);
  end64.writeBigUInt64LE(BigInt(at), 48);
  const locator = Buffer.alloc(20);
  locator.writeUInt32LE(0x07064b50, 0);
  locator.writeBigUInt64LE(BigInt(at + listed.length), 8);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(zip64 ? 0xffff : count, 10);
  end.writeUInt32LE(zip64 ? 0xffffffff : at, 16);
  return Buffer.concat([
    ...parts,
    listed,
    ...(zip64 ? [end64, locator] : []),
    end,
  ]);
}

test.each([false, true])("reads a zip's wanted files (zip64: %p)", (zip64) => {
  const archive = zipOf({ "MAL-1.json": "one", "x.txt": "no" }, zip64);
  const read = [...zipEntries(archive, (name) => name.endsWith(".json"))];
  expect(read.map(({ name, body }) => [name, body.toString()])).toEqual([
    ["MAL-1.json", "one"],
  ]);
});

test("one job writes the list, to its own branch and to no release or tag", () => {
  const path = join(import.meta.dir, "../workflows/package-advisories.yml");
  const text = readFileSync(path, "utf8");
  const { env, permissions, jobs } = Bun.YAML.parse(text) as {
    env: Record<string, string>;
    permissions: Record<string, string>;
    jobs: Record<string, { if?: string; permissions?: Record<string, string> }>;
  };
  expect(env.BRANCH).toBe("package-security-data");
  expect(permissions).toEqual({ contents: "read" });
  const writers = Object.entries(jobs).filter(
    ([, job]) => job.permissions?.contents === "write",
  );
  expect(writers.map(([name]) => name)).toEqual(["publish"]);
  expect(jobs.publish?.if).toContain("github.ref == 'refs/heads/main'");
  expect(text).not.toMatch(/gh release|\/releases|refs\/tags|git push/);
});

test.each([
  { answer: "200", curlExit: 0, exit: 0, kept: true },
  { answer: "404", curlExit: 0, exit: 0, kept: false },
  { answer: "500", curlExit: 0, exit: 1 },
  { answer: "200", curlExit: 18, exit: 18 },
])(
  "the list published last: HTTP $answer, curl exit $curlExit",
  ({ answer, curlExit, exit, kept }) => {
    const { env, jobs } = Bun.YAML.parse(
      readFileSync(
        join(import.meta.dir, "../workflows/package-advisories.yml"),
        "utf8",
      ),
    ) as {
      env: Record<string, string>;
      jobs: Record<string, { steps: { name?: string; run?: string }[] }>;
    };
    const run = jobs.make?.steps.find(
      ({ name }) => name === "The list published last",
    )?.run;
    const dir = mkdtempSync(join(tmpdir(), "advisories-"));
    try {
      writeFileSync(
        join(dir, "curl"),
        `#!/bin/sh\necho body >previous.gz\nprintf ${answer}\nexit ${curlExit}\n`,
        { mode: 0o755 },
      );
      const ran = Bun.spawnSync(["bash", "-e", "-c", run ?? "exit 99"], {
        cwd: dir,
        env: {
          ...env,
          GITHUB_REPOSITORY: "fake/repo",
          PATH: `${dir}:${process.env.PATH}`,
        },
      });
      expect(ran.exitCode).toBe(exit);
      if (kept !== undefined)
        expect(existsSync(join(dir, "previous.gz"))).toBe(kept);
    } finally {
      rmSync(dir, { recursive: true });
    }
  },
);

test("the images are published with the list, by the job that pushes them", () => {
  const images = Bun.YAML.parse(
    readFileSync(join(import.meta.dir, "../workflows/images.yml"), "utf8"),
  ) as { jobs: Record<string, { steps: { id?: string; run?: string }[] }> };
  const steps = images.jobs["publish-main"]?.steps ?? [];
  const fetched = steps.findIndex(
    ({ run }) => run === ".github/scripts/package-advisories-fetch.sh",
  );
  expect(fetched).toBeGreaterThan(-1);
  expect(fetched).toBeLessThan(steps.findIndex(({ id }) => id === "push"));
});

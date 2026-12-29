import { describe, expect, test } from "bun:test";
import {
  type AdvisoryLine,
  packAdvisoryList,
  packageHashes,
  packageVersionKey,
  packageVersionOrder,
  readAdvisoryList,
  shrunkTooMuch,
  unpackAdvisoryList,
  writeAdvisoryList,
} from "./package-advisories.ts";

const ABOUT = { generated_at: "2026-12-27T00:00:00.000Z", sources: {} };
const bad = (
  ecosystem: AdvisoryLine["ecosystem"],
  name: string,
  versions: string[],
  id = `MAL-${name}`,
): AdvisoryLine => ({ kind: "malicious", ecosystem, name, id, versions });

function listOf(lines: AdvisoryLine[]) {
  const list = readAdvisoryList(writeAdvisoryList(lines, ABOUT));
  if (list === null) throw new Error("the list did not read back");
  return list;
}

describe("the advisory list", () => {
  test("finds each package among neighbours, and no other", () => {
    const names = Array.from({ length: 500 }, (_, n) => `pkg-${n}`);
    const list = listOf(names.map((name) => bad("npm", name, ["*"])));
    for (const name of names) {
      expect(list.malicious("npm", name, "1.0.0")).toEqual({
        id: `MAL-${name}`,
        everyVersion: true,
      });
    }
    for (const name of ["pkg", "pkg-", "pkg-500", "a", "zz"]) {
      expect(list.malicious("npm", name, "1.0.0")).toBeNull();
    }
    expect(list.malicious("PyPI", "pkg-1", "1.0.0")).toBeNull();
  });

  test("tells one malicious version from the package's others", () => {
    const list = listOf([
      bad("npm", "some", ["1.2.3"], "MAL-1"),
      bad("npm", "some", ["2.0.0"], "MAL-2"),
    ]);
    expect(list.malicious("npm", "some", "1.2.3")?.id).toBe("MAL-1");
    expect(list.malicious("npm", "some", "2.0.0")?.id).toBe("MAL-2");
    expect(list.malicious("npm", "some", "1.2.4")).toBeNull();
    expect(list.malicious("npm", "some")).toBeNull();
  });

  test("reads a span of versions, its ends as the advisory names them", () => {
    const list = listOf([
      bad("npm", "open", [">=2.0.0"]),
      bad("npm", "before", [">=2.0.0 <2.1.0"]),
      bad("npm", "through", [">=2.0.0 <=2.1.0"]),
    ]);
    const hit = (name: string, version: string) =>
      list.malicious("npm", name, version) !== null;
    expect(["1.9.9", "2.0.0", "9.0.0"].map((v) => hit("open", v))).toEqual([
      false,
      true,
      true,
    ]);
    expect(["1.9.9", "2.0.5", "2.1.0"].map((v) => hit("before", v))).toEqual([
      false,
      true,
      false,
    ]);
    expect(["2.1.0", "2.1.1"].map((v) => hit("through", v))).toEqual([
      true,
      false,
    ]);
  });

  test("meets a package under any spelling its registry takes", () => {
    const list = listOf([
      bad("PyPI", "some-pkg", [packageVersionKey("PyPI", "1.0")]),
      bad("crates.io", "some-crate", ["1.0.0"]),
      bad("RubyGems", "some", ["1.0.0"]),
      bad("Go", "example.test/m", ["1.0.0"]),
    ]);
    expect(list.malicious("PyPI", "Some_Pkg", "1.0.0")).not.toBeNull();
    expect(list.malicious("crates.io", "Some_crate", "1.0.0")).not.toBeNull();
    expect(
      list.malicious("RubyGems", "some", "1.0.0-x86_64-linux"),
    ).not.toBeNull();
    expect(list.malicious("Go", "example.test/m", "v1.0.0")).not.toBeNull();
    expect(list.malicious("Go", "example.test/M", "v1.0.0")).not.toBeNull();
  });

  test.each([
    ["1.0.0", "1"],
    ["1.0.post1", "1.post1"],
    ["1.0-1", "1.post1"],
    ["1.0.0-alpha.1", "1a1"],
    ["1.0c2", "1rc2"],
    ["1.0.DEV3", "1.dev3"],
    ["0!1.10", "1.10"],
    ["2!1.0", "2!1"],
    ["1.0+ubuntu_1", "1+ubuntu.1"],
    ["not a version", "not a version"],
  ])("spells the PyPI version %s as %s", (version, key) => {
    expect(packageVersionKey("PyPI", version)).toBe(key);
  });

  test("names a fix by its exact version alone", () => {
    const list = listOf([
      {
        kind: "fix",
        ecosystem: "npm",
        name: "some",
        id: "GHSA-1",
        version: "1.2.3",
      },
    ]);
    expect(list.fix("npm", "some", "1.2.3")).toEqual({ id: "GHSA-1" });
    expect(list.fix("npm", "some", "1.2.4")).toBeNull();
    expect(list.malicious("npm", "some", "1.2.3")).toBeNull();
  });

  test("tells a version's vulnerabilities, each with its nearest fix", () => {
    const fix = (
      id: string,
      version: string,
      affected: string[],
      severity: "critical" | "high" = "high",
    ): AdvisoryLine => ({
      kind: "fix",
      ecosystem: "npm",
      name: "some",
      id,
      version,
      flaw: { severity, affected, summary: `About ${id}` },
    });
    const list = listOf([
      fix("GHSA-1", "1.10.0", [">=0.0.0-0 <1.10.0"], "critical"),
      fix("GHSA-1", "2.0.1", [">=1.0.0 <2.0.1"], "critical"),
      fix("GHSA-2", "1.4.0", [">=1.3.0 <1.4.0"]),
      // A line of an older list, and a fix an advisory names below its flaw.
      {
        kind: "fix",
        ecosystem: "npm",
        name: "some",
        id: "GHSA-3",
        version: "9.0.0",
      },
      fix("GHSA-4", "1.0.0", ["1.3.5"]),
    ]);
    expect(list.vulnerabilities("npm", "some", "1.3.5")).toEqual([
      {
        id: "GHSA-1",
        severity: "critical",
        summary: "About GHSA-1",
        fixed: "1.10.0",
      },
      {
        id: "GHSA-2",
        severity: "high",
        summary: "About GHSA-2",
        fixed: "1.4.0",
      },
    ]);
    // Before the fix, and before what it fixes came in.
    expect(
      list.vulnerabilities("npm", "some", "1.2.0").map(({ id }) => id),
    ).toEqual(["GHSA-1"]);
    expect(list.vulnerabilities("npm", "some", "2.0.1")).toEqual([]);
    expect(list.vulnerabilities("npm", "other", "1.3.5")).toEqual([]);
    expect(list.fix("npm", "some", "1.4.0")).toEqual({ id: "GHSA-2" });
  });

  test("judges a version that is no SemVer, and one by a span that is none", () => {
    const fix = (name: string, affected: string): AdvisoryLine => ({
      kind: "fix",
      ecosystem: "npm",
      name,
      id: `GHSA-${name}`,
      version: "9.0.0",
      flaw: { severity: "high", affected: [affected], summary: "s" },
    });
    const list = listOf([
      fix("plain", ">=1.0.0 <2.0.0"),
      fix("odd", ">=1.2.3.4 <3.6.40.1"),
      bad("npm", "worse", [">=1.2.3.4 <=1.2.3.6"]),
    ]);
    const has = (name: string, version: string) =>
      list.vulnerabilities("npm", name, version).length === 1;
    expect(["1.2.3.4", "2.0.0.1", "text"].map((v) => has("plain", v))).toEqual([
      true,
      false,
      false,
    ]);
    expect(["1.2.3", "1.3.0", "3.6.41"].map((v) => has("odd", v))).toEqual([
      false,
      true,
      false,
    ]);
    expect(
      ["1.2.3.3", "1.2.3.5", "1.2.3.7"].map(
        (version) => list.malicious("npm", "worse", version) !== null,
      ),
    ).toEqual([false, true, false]);
  });

  test.each([
    ["npm", "1.2.3.4", "1.2.3.10"],
    ["PyPI", "1.9", "1.10"],
    ["PyPI", "2rc1", "2"],
    ["PyPI", "2", "2.post1"],
    ["PyPI", "9", "1!1"],
    ["Maven", "2.9.10.7", "2.9.10.8"],
    ["RubyGems", "1.0.0.beta2", "1.0.0.beta10"],
    ["npm", "1.0.0-rc.1", "1.0.0"],
  ] as const)("in %s, %s comes before %s", (ecosystem, a, b) => {
    expect(packageVersionOrder(ecosystem, a, b)).toBeLessThan(0);
    expect(packageVersionOrder(ecosystem, b, a)).toBeGreaterThan(0);
  });

  test("does not read a list that is cut, out of order or not one", () => {
    const whole = writeAdvisoryList(
      [bad("npm", "a", ["*"]), bad("npm", "b", ["*"])],
      ABOUT,
    );
    const text = new TextDecoder().decode(whole);
    const [header = "", a = "", b = ""] = text.split("\n");
    const read = (body: string) =>
      readAdvisoryList(new TextEncoder().encode(body));
    expect(read(text)).not.toBeNull();
    expect(read(`${header}\n${a}\n`)).toBeNull();
    expect(read(`${header}\n${b}\n${a}\n`)).toBeNull();
    expect(read(text.slice(0, -1))).toBeNull();
    expect(read("{}\n")).toBeNull();
    expect(unpackAdvisoryList(new Uint8Array([1, 2, 3]))).toBeNull();
    expect(unpackAdvisoryList(packAdvisoryList(whole))?.header).toMatchObject({
      malicious: { npm: 2 },
    });
  });

  test("stops at a size, packed and unpacked, whatever the file says of its own", () => {
    const whole = writeAdvisoryList([bad("npm", "a", ["*"])], ABOUT);
    // The length a gzip file ends with is its last part's alone.
    const packed = new Uint8Array(
      Buffer.concat([
        packAdvisoryList(whole.slice(0, -1)),
        packAdvisoryList(whole.slice(-1)),
      ]),
    );
    const fits = { packed: packed.byteLength, unpacked: whole.byteLength };
    expect(unpackAdvisoryList(packed, fits)).not.toBeNull();
    for (const limit of ["packed", "unpacked"] as const) {
      const under = { ...fits, [limit]: fits[limit] - 1 };
      expect(unpackAdvisoryList(packed, under)).toBeNull();
    }
  });
});

test("says whether it names any version of a package", () => {
  const list = listOf([
    bad("npm", "some", ["1.2.3"]),
    { ecosystem: "npm", name: "ok", id: "GHSA-1", kind: "fix", version: "1.0" },
  ]);
  expect(
    ["some", "som", "some2", "ok"].map((name) => list.names("npm", name)),
  ).toEqual([true, false, false, false]);
});

test("the ways a hash is written read as one", () => {
  const bytes = Buffer.alloc(32, 7);
  const hex = bytes.toString("hex");
  const one = [`sha256:${hex}`];
  for (const text of [
    `sha256-${bytes.toString("base64")}`,
    `sha256:${hex}`,
    `sha256=${hex}`,
    hex.toUpperCase(),
  ]) {
    expect(packageHashes(text)).toEqual(one);
  }
  expect(
    packageHashes(`sha1-${Buffer.alloc(20, 1).toString("base64")}`),
  ).toEqual(packageHashes("01".repeat(20)));
  expect(packageHashes(` sha256:${hex}  sha256:${hex} `)).toHaveLength(2);
  expect(packageHashes(`h1:${bytes.toString("base64")}`)).toEqual([
    `h1:${hex}`,
  ]);
  expect(packageHashes("h2:abc= md5-xyz")).toEqual([]);
});

describe("a list that shrank", () => {
  const counts = (npm: number, PyPI = 0) => ({
    npm,
    PyPI,
    Go: 0,
    RubyGems: 0,
    "crates.io": 0,
    Maven: 2,
  });
  test("is too small past half, in all or in one ecosystem", () => {
    expect(shrunkTooMuch(counts(100), counts(51))).toBe(false);
    expect(shrunkTooMuch(counts(100), counts(40))).toBe(true);
    expect(shrunkTooMuch(counts(100_000, 100), counts(100_000, 40))).toBe(true);
    expect(shrunkTooMuch(counts(100, 9), counts(100, 0))).toBe(false);
  });
});

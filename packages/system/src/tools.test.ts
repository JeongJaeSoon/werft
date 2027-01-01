import { describe, expect, test } from "bun:test";
import { createHash } from "node:crypto";
import {
  changedVersion,
  joinedVersions,
  type ListedVersion,
  packToolVersions,
  readToolVersions,
  TOOL_VERSION,
  TOOL_VERSIONS_FORMAT,
  TOOLS,
  type ToolName,
  type ToolVersionList,
  toolFilePath,
  toolRegistryOf,
  unpackToolVersions,
  versionsNamed,
} from "./tools.ts";

const sha256 = (text: string) =>
  createHash("sha256").update(text).digest("hex");
const line = (version: string, of: Partial<ListedVersion> = {}) => ({
  at: "2026-12-01T00:00:00.000Z",
  tag: `v${version}`,
  files: {
    "linux-x64": { file: `${version}.tar.gz`, sha256: sha256(version) },
  },
  ...of,
});
const listOf = (...versions: string[]): ToolVersionList => ({
  generated_at: "2026-12-20T00:00:00.000Z",
  tools: { just: Object.fromEntries(versions.map((v) => [v, line(v)])) },
});

describe("the list", () => {
  test("reads back as it was written", () => {
    const list = listOf("1.0.0", "1.1.0");
    expect(unpackToolVersions(packToolVersions(list))).toEqual(list);
  });

  test("is nothing when the file is something else, or unpacks to too much", () => {
    const packed = packToolVersions(listOf("1.0.0"));
    expect(unpackToolVersions(new TextEncoder().encode("<html>"))).toBeNull();
    expect(unpackToolVersions(Bun.gzipSync("[]"))).toBeNull();
    expect(
      unpackToolVersions(packed, { packed: 10, unpacked: 1e6 }),
    ).toBeNull();
    expect(
      unpackToolVersions(packed, { packed: 1e6, unpacked: 10 }),
    ).toBeNull();
  });

  test("[보안] is not written when it could not be read again for its size", () => {
    const list = listOf("1.0.0");
    const packed = packToolVersions(list).byteLength;
    const unpacked = Bun.gunzipSync(packToolVersions(list)).byteLength;
    const fits = { packed, unpacked: unpacked + 1 };
    expect(unpackToolVersions(packToolVersions(list, fits), fits)).toEqual(
      list,
    );
    for (const limits of [
      { ...fits, packed: packed - 1 },
      { ...fits, unpacked },
    ]) {
      expect(() => packToolVersions(list, limits)).toThrow("too large");
    }
  });

  const file = (name: string) => ({
    files: { "linux-x64": { file: name, sha256: sha256("x") } },
  });
  test.each<[string, string, unknown]>([
    ["a tag that climbs", "1.1.0", line("1.1.0", { tag: ".." })],
    ["a tag of two names", "1.1.0", line("1.1.0", { tag: "a/b" })],
    ["a tag with a query", "1.1.0", line("1.1.0", { tag: "a?b" })],
    ["a tag with a fragment", "1.1.0", line("1.1.0", { tag: "a#b" })],
    ["a tag with an escape", "1.1.0", line("1.1.0", { tag: "a%2fb" })],
    ["a file that climbs", "1.1.0", line("1.1.0", file("..x"))],
    ["a file in a folder", "1.1.0", line("1.1.0", file("a/b"))],
    ["a file with an escape", "1.1.0", line("1.1.0", file("a%2e"))],
    [
      "a hash that is none",
      "1.1.0",
      line("1.1.0", { files: { "linux-x64": { file: "a", sha256: "1234" } } }),
    ],
    ["no time it was published", "1.1.0", line("1.1.0", { at: "soon" })],
    ["a version that is a command", "1;ls", line("1.1.0")],
    ["a version that is a path", "../1", line("1.1.0")],
  ])("leaves out a line with %s, and keeps the rest", (_, version, bad) => {
    const read = readToolVersions({
      format: TOOL_VERSIONS_FORMAT,
      generated_at: "2026-12-20T00:00:00.000Z",
      tools: { just: { "1.0.0": line("1.0.0"), [version]: bad } },
    });
    expect(read?.tools).toEqual({ just: { "1.0.0": line("1.0.0") } });
  });

  test("leaves out a tool it does not know and one that is never installed from it", () => {
    const versions = { "1.0.0": line("1.0.0") };
    const read = readToolVersions({
      format: TOOL_VERSIONS_FORMAT,
      generated_at: "2026-12-20T00:00:00.000Z",
      tools: { terraform: versions, shellcheck: versions, pnpm: versions },
    });
    expect(read?.tools).toEqual({});
  });
});

describe("[보안] a newer list", () => {
  test.each<[string, Partial<ListedVersion>]>([
    [
      "another hash",
      { files: { "linux-x64": { file: "1.0.0.tar.gz", sha256: sha256("y") } } },
    ],
    [
      "another file",
      { files: { "linux-x64": { file: "b", sha256: sha256("1.0.0") } } },
    ],
    [
      "a file it did not have",
      {
        files: {
          ...line("1.0.0").files,
          "linux-arm64": { file: "b", sha256: sha256("b") },
        },
      },
    ],
    ["another time", { at: "2026-12-02T00:00:00.000Z" }],
    ["another tag", { tag: "v1" }],
  ])("says a version it holds has %s", (_, of) => {
    const next = listOf("1.1.0");
    next.tools.just = { ...next.tools.just, "1.0.0": line("1.0.0", of) };
    expect(changedVersion(listOf("1.0.0"), next)).toBe("just@1.0.0");
  });

  test("may hold versions more, and one less", () => {
    expect(
      changedVersion(listOf("1.0.0"), listOf("1.0.0", "1.1.0")),
    ).toBeNull();
    expect(changedVersion(listOf("1.0.0"), listOf("1.1.0"))).toBeNull();
  });

  test("holds what the one before it did, with the later of their times", () => {
    const held = listOf("1.0.0", "1.1.0");
    const next = {
      generated_at: "2026-12-21T00:00:00.000Z",
      tools: { ...listOf("1.1.0", "1.2.0").tools, node: {} },
    };
    const both = {
      generated_at: next.generated_at,
      tools: { ...listOf("1.0.0", "1.1.0", "1.2.0").tools, node: {} },
    };
    expect(joinedVersions(held, next)).toEqual(both);
    expect(joinedVersions(next, held)).toEqual(both);
    expect(joinedVersions(held, { ...next, tools: {} }).tools).toEqual(
      held.tools,
    );
  });
});

test("a version that names its first numbers is the releases of it, newest first", () => {
  const all = ["22.9.0", "22.10.1", "22.10.0", "2.1.0", "22.11.0-rc.1", "23.0"];
  expect(versionsNamed(all, "22")).toEqual(["22.10.1", "22.10.0", "22.9.0"]);
  expect(versionsNamed(all, "22.10")).toEqual(["22.10.1", "22.10.0"]);
  expect(versionsNamed(all, "22.10.0")).toEqual(["22.10.0"]);
  expect(versionsNamed(all, "22.11.0-rc.1")).toEqual(["22.11.0-rc.1"]);
  expect(versionsNamed(all, "22.11")).toEqual([]);
});

test("every tool has one place its files come from", () => {
  const from = (place: string) =>
    (Object.keys(TOOLS) as ToolName[]).filter(
      (tool) => (toolRegistryOf(tool) ?? TOOLS[tool].from) === place,
    );
  expect(from("tools-node")).toEqual(["node"]);
  expect(from("npm")).toEqual(["pnpm", "yarn"]);
  expect(from("unverifiable")).toEqual(["shellcheck", "protoc"]);
  expect(
    toolFilePath(
      "python",
      { tag: "20251014" },
      { file: "cpython-3.13.9+1.gz" },
    ),
  ).toBe(
    "/astral-sh/python-build-standalone/releases/download/20251014/cpython-3.13.9%2B1.gz",
  );
  expect(toolFilePath("node", { tag: "v22.20.0" }, { file: "a.tar.gz" })).toBe(
    "/v22.20.0/a.tar.gz",
  );
});

test("a version is numbers and the name of a pre-release", () => {
  const taken = ["22", "22.20.0", "1.2.3.4", "4.0.0-rc.1", "3.5.0-preview1"];
  const not = ["v22", "latest", "^22", "22.x", "lts/iron", "1.0.0 ", "", "1/2"];
  expect(taken.filter((v) => !TOOL_VERSION.test(v))).toEqual([]);
  expect(not.filter((v) => TOOL_VERSION.test(v))).toEqual([]);
});

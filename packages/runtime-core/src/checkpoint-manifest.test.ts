import { describe, expect, test } from "bun:test";
import { randomBytes } from "node:crypto";
import {
  type RuntimeFingerprint,
  runtimeFor,
  untrackedFiles,
  type WorkspaceArtifact,
} from "./checkpoint-manifest.ts";

describe("runtimeFor", () => {
  const digest = () => randomBytes(32).toString("hex");
  const worker: RuntimeFingerprint = {
    engine: "claude",
    sdkVersion: "0.3.334",
    cliVersion: "2.1.334",
    profileSha256: digest(),
  };
  const sealedOn = (build: Partial<RuntimeFingerprint>) => ({
    runtime: { ...worker, ...build },
  });
  const earlier = { sdkVersion: "0.3.319", cliVersion: "2.1.319" };

  test("holds a manifest of a named earlier build to that build", () => {
    expect(runtimeFor(sealedOn(earlier), worker, [], [earlier])).toEqual({
      ...worker,
      ...earlier,
    });
  });

  test("holds every other manifest to the worker's own build", () => {
    expect(runtimeFor(sealedOn(earlier), worker, [])).toEqual(worker);
    expect(
      runtimeFor(
        sealedOn({ ...earlier, cliVersion: "2.1.318" }),
        worker,
        [],
        [earlier],
      ),
    ).toEqual(worker);
    expect(
      runtimeFor(
        sealedOn({ ...earlier, engine: "codex" }),
        worker,
        [],
        [earlier],
      ),
    ).toEqual(worker);
  });

  test("an earlier build and an earlier config digest go together", () => {
    const before = digest();
    expect(
      runtimeFor(
        sealedOn({ ...earlier, profileSha256: before }),
        worker,
        [before],
        [earlier],
      ),
    ).toEqual({ ...worker, ...earlier, profileSha256: before });
  });
});

const part = (
  path: string,
  bytes: number,
  offset?: number,
  executable?: true,
): WorkspaceArtifact => ({
  bytes,
  key: `untracked/${path}-${offset ?? 0}`,
  path,
  sha256: "0".repeat(64),
  ...(offset === undefined ? {} : { offset }),
  ...(executable === undefined ? {} : { executable }),
});

describe("untrackedFiles", () => {
  test("joins consecutive parts of one path into one file", () => {
    const result = untrackedFiles([
      part("a.bin", 4),
      part("a.bin", 4, 4),
      part("a.bin", 2, 8),
      part("b.txt", 0),
    ]);

    if (!("files" in result)) throw new Error(result.problem);
    expect(
      result.files.map(({ bytes, parts, path }) => [path, bytes, parts.length]),
    ).toEqual([
      ["a.bin", 10, 3],
      ["b.txt", 0, 1],
    ]);
  });

  test.each([
    ["a part with nothing before it", [part("a.bin", 4, 4)]],
    ["a part after another path", [part("a.bin", 4), part("b.bin", 4, 4)]],
    ["a gap", [part("a.bin", 4), part("a.bin", 4, 5)]],
    ["an overlap", [part("a.bin", 4), part("a.bin", 4, 3)]],
    ["another executable bit", [part("a.bin", 4), part("a.bin", 4, 4, true)]],
    ["an empty later part", [part("a.bin", 4), part("a.bin", 0, 4)]],
  ])("refuses %s", (_name, untracked) => {
    expect(untrackedFiles(untracked)).toEqual({
      problem: expect.stringMatching(/does not follow the part before it$/),
    });
  });
});

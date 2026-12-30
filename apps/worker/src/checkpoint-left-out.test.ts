import { expect, test } from "bun:test";
import { ignoredPathsKey } from "@werft-ai/runtime-core";
import { createMemoryCheckpointObjectStore } from "@werft-ai/testkit/checkpoint-objects";
import { leftOutRecord, readLeftOut } from "./checkpoint-left-out.ts";

const MANIFEST = "sessions/s/checkpoints/0/manifest.json";
const logger = { info() {}, warn() {}, error() {} };

async function readAfter(record: string | undefined, skipped: number) {
  const objects = createMemoryCheckpointObjectStore();
  if (record !== undefined) {
    await objects.overwrite(
      ignoredPathsKey(MANIFEST),
      new TextEncoder().encode(record),
    );
  }
  return readLeftOut(objects, logger, MANIFEST, skipped);
}

test("a capture that left nothing out stores no record", () => {
  expect(leftOutRecord({ ignored: { count: 0, paths: [] } })).toBeUndefined();
});

test("stash entries left out are stored beside the ignored paths, and read back by reason", async () => {
  const bytes = leftOutRecord({
    ignored: { count: 0, paths: [] },
    stashLeftOut: { ignored: 1, overLimit: 2 },
  });
  expect(JSON.parse(new TextDecoder().decode(bytes))).toEqual({
    count: 0,
    paths: [],
    stash: { ignored: 1, overLimit: 2 },
  });
  expect(await readAfter(new TextDecoder().decode(bytes), 0)).toEqual({
    stashLeftOut: { ignored: 1, overLimit: 2, skipped: 0 },
  });
});

test("submodules that were checked out, and those left with commits, are read back by name, in all but the names that may not be shown", async () => {
  const ignored = { count: 0, paths: [] };
  const filled = ["vendor/lib", "vendor/a`b"];
  const read = async (...from: Parameters<typeof leftOutRecord>) =>
    readAfter(new TextDecoder().decode(leftOutRecord(...from)), 0);
  expect(await read({ ignored, submodules: { filled, lost: [] } })).toEqual({
    emptySubmodules: { count: 2, paths: ["vendor/lib"] },
  });
  const submodules = { filled: [], lost: ["vendor/old"] };
  expect(await read({ ignored, submodules })).toEqual({
    lostSubmodules: { count: 1, paths: ["vendor/old"] },
  });
  // With those an earlier restore was told of, each once.
  const before = { count: 3, paths: ["vendor/older", "vendor/old"] };
  expect(await read({ ignored, submodules }, undefined, before)).toEqual({
    lostSubmodules: before,
  });
  expect(await read({ ignored }, undefined, before)).toEqual({
    lostSubmodules: before,
  });
});

test("the commit the session began on is read back, and nothing but a commit", async () => {
  const none = { ignored: { count: 0, paths: [] } };
  const began = "a".repeat(40);
  const bytes = leftOutRecord(none, began);
  expect(await readAfter(new TextDecoder().decode(bytes), 0)).toEqual({
    began,
  });
  expect(await readAfter('{"began":"--all"}', 0)).toEqual({});
});

test("the commits attached repositories were given at are read back, and that none is known too", async () => {
  const none = { ignored: { count: 0, paths: [] } };
  const read = async (given: Record<string, string>) => {
    const bytes = leftOutRecord(none, undefined, undefined, given);
    return readAfter(new TextDecoder().decode(bytes), 0);
  };
  const docs = "a".repeat(40);
  expect(await read({ docs, tools: "--all" })).toEqual({ given: { docs } });
  expect(await read({})).toEqual({ given: {} });
});

test("entries git would not put back are counted with the ones the capture left out", async () => {
  expect(await readAfter(undefined, 3)).toEqual({
    stashLeftOut: { ignored: 0, overLimit: 0, skipped: 3 },
  });
  expect(
    await readAfter('{"count":1,"paths":["dist/"],"stash":{"ignored":1}}', 2),
  ).toEqual({
    unrestored: { count: 1, paths: ["dist/"] },
    stashLeftOut: { ignored: 1, overLimit: 0, skipped: 2 },
  });
});

test("nothing left out and nothing refused tells nothing, and a counts that are not numbers read as none", async () => {
  expect(await readAfter(undefined, 0)).toEqual({});
  expect(
    await readAfter(
      '{"count":0,"paths":[],"stash":{"ignored":"2","overLimit":-1}}',
      0,
    ),
  ).toEqual({});
});

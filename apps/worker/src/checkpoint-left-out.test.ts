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

test("submodules that were checked out are read back by name, in all but the names that may not be shown", async () => {
  const bytes = leftOutRecord({
    ignored: { count: 0, paths: [] },
    submodules: ["vendor/lib", "vendor/a`b"],
  });
  expect(await readAfter(new TextDecoder().decode(bytes), 0)).toEqual({
    emptySubmodules: { count: 2, paths: ["vendor/lib"] },
  });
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

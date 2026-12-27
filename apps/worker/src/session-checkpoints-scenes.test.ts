import { afterAll, describe, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import {
  play,
  type Start,
  type Step,
  scene,
  stopScenes,
} from "./testing/checkpoint-scenes.ts";

afterAll(stopScenes);

test("a session keeps what it holds across any run of saves and workers", async () => {
  await assertProperty(
    fc.asyncProperty(scene, ({ start, steps }) => play(start, steps)),
    { runs: 12 },
  );
}, 600_000);

describe("a session keeps the commit its submodule was moved on to", () => {
  const moved: Step[] = [{ do: "submodule" }, { do: "bump" }];
  const start: Start = {
    light: true,
    large: false,
    byId: true,
    gone: false,
    submodule: true,
  };
  for (const [name, from, steps] of [
    ["uncommitted", start, moved],
    ["uncommitted, in a whole checkpoint", { ...start, light: false }, moved],
    ["uncommitted, onto a fresh clone", { ...start, gone: true }, moved],
    [
      "committed, onto a fresh clone",
      { ...start, gone: true },
      [...moved, { do: "commit", file: null, pushed: false }],
    ],
  ] as Array<[string, Start, Step[]]>) {
    test(name, () => play(from, steps), 60_000);
  }
});

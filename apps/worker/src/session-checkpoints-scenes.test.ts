import { afterAll, test } from "bun:test";
import { assertProperty, fc } from "@werft-ai/testkit/property";
import { play, scene, stopScenes } from "./testing/checkpoint-scenes.ts";

afterAll(stopScenes);

test("a session keeps what it holds across any run of saves and workers", async () => {
  await assertProperty(
    fc.asyncProperty(scene, ({ start, steps }) => play(start, steps)),
    { runs: 12 },
  );
}, 600_000);

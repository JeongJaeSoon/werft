import { expect, test } from "bun:test";
import { checkpointFallbackDedupeKey } from "./checkpoint-fallback-notice.ts";
import {
  checkpointStorageLimitDedupeKey,
  checkpointTranscriptFullDedupeKey,
  checkpointTranscriptNearFullDedupeKey,
} from "./checkpoint-storage-limit-notice.ts";
import {
  checkpointUnrestoredDedupeKey,
  seatStopDedupeKey,
} from "./checkpoint-unrestored-notice.ts";
import { modelCutDedupeKey } from "./model-cut-notice.ts";
import { releaseUnappliedDedupeKey } from "./release-unapplied-notice.ts";
import { runtimeRetiredDedupeKey } from "./runtime-retired-notice.ts";
import {
  drainHeldDedupeKey,
  unsavedDrainDedupeKey,
} from "./unsaved-drain-notice.ts";
import {
  notSavedDedupeKey,
  saveCauseDedupeKey,
  savesFailingDedupeKey,
  turnAfterSaveDedupeKey,
  turnWaitsForSaveDedupeKey,
} from "./unsaved-work-notice.ts";
import { unusedAllowDedupeKey } from "./unused-allow-notice.ts";
import { workerOutdatedDedupeKey } from "./worker-outdated-notice.ts";

const STRETCH = { pointerRevision: 3, unsavedTurn: null };

// Outbox rows already written carry these keys; a new spelling would tell
// every thread a second time.
test("every notice keeps the dedupe key its outbox rows were written with", () => {
  expect([
    modelCutDedupeKey("w-1", "s-1", "l-1"),
    modelCutDedupeKey("w-1", "s-1", "l-1", "41"),
    runtimeRetiredDedupeKey("w-1", "s-1", 7, "l-1"),
    checkpointFallbackDedupeKey("w-1", "s-1", 3, 1, "l-1"),
    checkpointStorageLimitDedupeKey("w-1", "s-1", 3, "l-1"),
    checkpointTranscriptFullDedupeKey("w-1", "s-1", "l-1"),
    checkpointTranscriptNearFullDedupeKey("w-1", "s-1", "l-1"),
    checkpointUnrestoredDedupeKey("w-1", "s-1", 3, "l-1"),
    releaseUnappliedDedupeKey("w-1", "s-1", "r-1", "l-1"),
    seatStopDedupeKey("w-1", "s-1", "a-1", "l-1"),
    unsavedDrainDedupeKey("w-1", "s-1", 2, "l-1"),
    drainHeldDedupeKey("w-1", "s-1", 4, "l-1"),
    notSavedDedupeKey("w-1", "s-1", STRETCH, "l-1"),
    savesFailingDedupeKey("w-1", "s-1", STRETCH, "l-1"),
    saveCauseDedupeKey(
      "w-1",
      "s-1",
      STRETCH,
      { kind: "file_type", path: "a" },
      "l-1",
    ),
    turnWaitsForSaveDedupeKey("w-1", "s-1", 4, "l-1"),
    turnAfterSaveDedupeKey("w-1", "s-1", 4, "l-1"),
    unusedAllowDedupeKey("w-1", "s-1", 4, "l-1"),
    workerOutdatedDedupeKey("w-1", "s-1", new Date(1_000), "l-1"),
  ]).toEqual([
    "model-not-allowed:w-1:s-1:l-1",
    "model-not-allowed:w-1:s-1:l-1:41",
    "runtime-retired:w-1:s-1:7:l-1",
    "checkpoint-fallback:w-1:s-1:3:1:l-1",
    "checkpoint-storage-limit:w-1:s-1:3:l-1",
    "checkpoint-transcript-full:w-1:s-1:l-1",
    "checkpoint-transcript-near-full:w-1:s-1:l-1",
    "checkpoint-unrestored:w-1:s-1:3:l-1",
    "release-unapplied:w-1:s-1:r-1:l-1",
    "seat-stop:w-1:s-1:a-1:l-1",
    "unsaved-drain:w-1:s-1:2:l-1",
    "drain-held:w-1:s-1:4:l-1",
    "checkpoint-not-saved:w-1:s-1:3:none:l-1",
    "checkpoint-failing:w-1:s-1:3:none:l-1",
    "checkpoint-cause:w-1:s-1:3:none:file_type:a:l-1",
    "checkpoint-turn-waits:w-1:s-1:4:l-1",
    "checkpoint-turn-after:w-1:s-1:4:l-1",
    "allow-unused:w-1:s-1:4:l-1",
    "worker-outdated:w-1:s-1:1000:l-1",
  ]);
});

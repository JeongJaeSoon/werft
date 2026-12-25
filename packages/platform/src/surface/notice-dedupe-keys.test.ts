import { expect, test } from "bun:test";
import {
  actionNoticeDedupeKey,
  intentNoticeDedupeKey,
} from "./action-notice.ts";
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
  savesFailingDedupeKey,
} from "./unsaved-work-notice.ts";
import { workerImageReplacedDedupeKey } from "./worker-image-replaced-notice.ts";

const STRETCH = { pointerRevision: 3, unsavedTurn: null };

// Outbox rows already written carry these keys; a new spelling would tell
// every thread a second time.
test("every notice keeps the dedupe key its outbox rows were written with", () => {
  expect([
    actionNoticeDedupeKey("p-1", "opened"),
    actionNoticeDedupeKey("p-1", "pushed"),
    intentNoticeDedupeKey("i-1"),
    modelCutDedupeKey("w-1", "s-1", "l-1"),
    modelCutDedupeKey("w-1", "s-1", "l-1", "41"),
    runtimeRetiredDedupeKey("w-1", "s-1", 7, "l-1"),
    workerImageReplacedDedupeKey("w-1", "s-1", 2, "l-1"),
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
  ]).toEqual([
    "action:p-1:opened",
    "action:p-1:pushed",
    "intent:i-1:ended",
    "model-not-allowed:w-1:s-1:l-1",
    "model-not-allowed:w-1:s-1:l-1:41",
    "runtime-retired:w-1:s-1:7:l-1",
    "worker-image-replaced:w-1:s-1:2:l-1",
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
  ]);
});

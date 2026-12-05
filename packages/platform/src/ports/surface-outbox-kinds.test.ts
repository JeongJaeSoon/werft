import { expect, test } from "bun:test";
import {
  SURFACE_OUTBOX_KIND_TABLE,
  SURFACE_OUTBOX_KIND_VALUES,
  surfaceOutboxKindsSentBy,
} from "./surface-outbox-store.ts";

test("the kind table sends a notice by Notifiable, a decision request by Approvable, and the rest directly", () => {
  expect(surfaceOutboxKindsSentBy("notify")).toEqual([
    "notice",
    "failure_notice",
    "action_notice",
    "model_notice",
    "approval_dm",
  ]);
  expect(surfaceOutboxKindsSentBy("decision")).toEqual(["input_notice"]);
  expect(surfaceOutboxKindsSentBy("direct")).toEqual([
    "instruction",
    "reply",
    "welcome",
    "input_mirror",
    "channel_notice",
    "progress",
    "reaction",
    "conversation_reply",
    "emergency_stop_notice",
  ]);
});

test("a person's words and a reaction carry no AI line; every other kind does", () => {
  expect(
    SURFACE_OUTBOX_KIND_VALUES.filter(
      (kind) => !SURFACE_OUTBOX_KIND_TABLE[kind].aiLabelled,
    ),
  ).toEqual(["instruction", "input_mirror", "reaction"]);
});

import { expect, test } from "bun:test";
import { mayRestore, noteRequestSchema } from "./guard-example-input.ts";

test("takes a title of 20 letters at most", () => {
  expect(noteRequestSchema.safeParse({ title: "a note" }).success).toBe(true);
  expect(noteRequestSchema.safeParse({ title: "a".repeat(21) }).success).toBe(
    false,
  );
});

test.skip("restores the owner's note only", () => {
  expect(mayRestore("ann", "bob")).toBe(false);
});

import { expect, test } from "bun:test";

import {
  PUSH_REFUSAL_VALUES,
  pushReceiptResultSchema,
  RETIRED_PUSH_REFUSAL_VALUES,
} from "./push-request.ts";

const RESULT = {
  push_request_id: "019a0000-0000-7000-8000-000000000201",
  verdict: "refuse",
  repository_id: "sample-app",
  checkpoint_revision: 1,
  git_commit: "a".repeat(40),
  target_branch: "agent/019a0000-0000-7000-8000-000000000202",
};

test("a receipt result with the old or the new names parses", () => {
  for (const names of [
    { decision: "reject", refusal: "already_decided" },
    { action: "reject", refusal: "already_resolved" },
  ]) {
    expect(
      pushReceiptResultSchema.safeParse({ ...RESULT, ...names }).success,
    ).toBe(true);
  }
});

test("a receipt of a push request keeps every refusal it was written with", () => {
  const live = new Set<string>(PUSH_REFUSAL_VALUES);
  for (const refusal of RETIRED_PUSH_REFUSAL_VALUES) {
    expect(live.has(refusal)).toBe(false);
    expect(
      pushReceiptResultSchema.safeParse({ ...RESULT, refusal }).success,
    ).toBe(true);
  }
});

import { describe, expect, test } from "bun:test";
import {
  DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES,
  OBJECT_UPLOAD_BYTES_IN_FLIGHT,
  UNTRACKED_PART_BYTES,
} from "@werft-ai/runtime-core";
import { DEFAULT_MAX_BODY_BYTES_IN_FLIGHT } from "../apps/egress-proxy/src/credential.ts";

// The worker's upload budget and the egress proxy's body budget live in two
// packages; a worker that sends more at once than the proxy holds gets 503
// for every large checkpoint.
describe("a worker's uploads fit the egress proxy's body budget", () => {
  test("one worker's bytes in flight are at most half of what the proxy holds", () => {
    expect(OBJECT_UPLOAD_BYTES_IN_FLIGHT * 2).toBeLessThanOrEqual(
      DEFAULT_MAX_BODY_BYTES_IN_FLIGHT,
    );
  });

  test("the largest object a worker writes fits the budget alone", () => {
    expect(UNTRACKED_PART_BYTES).toBeLessThanOrEqual(
      OBJECT_UPLOAD_BYTES_IN_FLIGHT,
    );
    expect(DEFAULT_MAX_WORKSPACE_BUNDLE_BYTES).toBeLessThanOrEqual(
      OBJECT_UPLOAD_BYTES_IN_FLIGHT,
    );
  });
});

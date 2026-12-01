import type { PushPolicyApproval } from "@werft-ai/platform";

/** The approval `findSession` gives a session that may push; no release row is read. */
export const testPolicyApproval: PushPolicyApproval = {
  releaseId: "sha256:test-release",
  source: "release",
  settingsRevision: null,
};

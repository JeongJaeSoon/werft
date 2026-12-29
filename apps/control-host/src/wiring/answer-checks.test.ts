import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { ANSWER_CHECKED_WORKSPACE_IDS } from "@werft-ai/platform";
import { startAnswerChecks } from "./answer-checks.ts";

const start = (workspaceIds: readonly string[], egressUrl: string | null) =>
  startAnswerChecks({ workspaceIds, egressUrl } as Parameters<
    typeof startAnswerChecks
  >[0]);

test("a new installation starts no answer checks, nor does a control host that reaches no provider", async () => {
  const egressUrl = "http://egress.invalid:3129";
  expect(start(ANSWER_CHECKED_WORKSPACE_IDS, egressUrl)).toBeNull();
  expect(start([randomUUID()], null)).toBeNull();
  const started = start([randomUUID()], egressUrl);
  expect(started).not.toBeNull();
  await started?.stop();
});

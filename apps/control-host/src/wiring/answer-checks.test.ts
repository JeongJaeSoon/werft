import { expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import { wireAnswerChecks } from "./answer-checks.ts";

const EGRESS_URL = "http://egress.invalid:3129";

const loops = (egressUrl: string | null, workspaceIds?: string[]) =>
  wireAnswerChecks({ egressUrl, workspaceIds } as Parameters<
    typeof wireAnswerChecks
  >[0]).loops;

test("a new installation checks no answer, nor does a control host that reaches no provider", async () => {
  expect(loops(EGRESS_URL)).toEqual([]);
  expect(loops(null, [randomUUID()])).toEqual([]);
  const started = loops(EGRESS_URL, [randomUUID()]);
  expect(started.map(({ name }) => name)).toEqual(["answer-checks"]);
  await Promise.all(started.map(({ close }) => close()));
});

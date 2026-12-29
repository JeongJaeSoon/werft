import { expect, test } from "bun:test";
import type { TurnSentFile } from "@werft-ai/contracts";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { withChangedNamesShown, withFileNamesShown } from "./shown-files.ts";

const rules = companyRules({ name: "사번", regex: /staff-\d+/g });
const sent = (path: string): TurnSentFile => ({
  id: "a".repeat(32),
  path,
  bytes: 3,
  state: "ready",
});

test("each turn keeps its own files, with what a rule finds in their names hidden", async () => {
  const turns = [
    { turn_id: "1" },
    {
      turn_id: "2",
      sent_files: [sent("out/a.csv"), sent("out/staff-1.csv")],
      unsent_files: [{ path: "out/staff-2.csv", reason: "secret" as const }],
    },
    { turn_id: "3", sent_files: [sent("out/b.csv")] },
  ];
  const owners: unknown[] = [];
  const shown = await withFileNamesShown(
    async (owner) => {
      owners.push(owner);
      return rules;
    },
    "session-1",
    turns,
  );
  expect(owners).toEqual([{ sessionId: "session-1" }]);
  expect(shown).toEqual([
    { turn_id: "1" },
    {
      turn_id: "2",
      sent_files: [
        sent("out/a.csv"),
        { ...sent("out/[Hidden value: 사번].csv"), held: "secret" },
      ],
      unsent_files: [
        { path: "out/[Hidden value: 사번].csv", reason: "secret" },
      ],
    },
    { turn_id: "3", sent_files: [sent("out/b.csv")] },
  ]);
});

test("a name that a marker makes longer than a checkpoint's may be is cut", async () => {
  const path = `${"a".repeat(500)}staff-1/b`;
  const [shown] = await withChangedNamesShown(async () => rules, "session-1", [
    {
      changes: {
        files_changed: 1,
        additions: 0,
        deletions: 0,
        more_files: 0,
        files: [
          {
            path,
            previous_path: null,
            additions: 0,
            deletions: 0,
            binary: false,
            untracked: false,
          },
        ],
      },
    },
  ]);
  const name = shown?.changes?.files[0]?.path ?? "";
  expect(name).toHaveLength(512);
  expect(name).not.toContain("staff");
});

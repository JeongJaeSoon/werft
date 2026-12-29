import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  appliedRecordId,
  type Deletion,
  deletionRecord,
  deletionRecordKey,
  parseDeletionRecord,
} from "./deletion-records.ts";

const workspace = randomUUID();
const document = randomUUID();
const deletion = {
  workspace_id: workspace,
  kind: "revision_erased" as const,
  at: new Date("2026-12-23T03:24:05.678Z"),
  items: [{ document_id: document, up_to_revision: 4 }],
};

describe("a deletion record", () => {
  test("holds these fields and no others: no path, text, hash of a text or person", () => {
    const record = deletionRecord(deletion);
    expect(record).toEqual({
      v: 1,
      id: record.id,
      workspace_id: workspace,
      kind: "revision_erased",
      at: "2026-12-23T03:24:05.678Z",
      items: [{ document_id: document, up_to_revision: 4 }],
    });
    const key = deletionRecordKey(record);
    for (const extra of ["path", "body", "erased_by", "body_sha256"]) {
      expect(
        parseDeletionRecord(key, JSON.stringify({ ...record, [extra]: "x" })),
      ).toBeNull();
    }
  });

  test.each<[string, Deletion, string[], RegExp]>([
    [
      "a deleted agent's memory",
      {
        workspace_id: workspace,
        kind: "agent_memory_purged",
        at: deletion.at,
        agent_id: document,
      },
      ["agent_id", "at", "id", "kind", "v", "workspace_id"],
      /^deletions\/memory\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    ],
    [
      "one folder of an agent's memory",
      {
        workspace_id: workspace,
        kind: "memory_folder_purged",
        at: deletion.at,
        agent_id: document,
        folder_id: document,
      },
      ["agent_id", "at", "folder_id", "id", "kind", "v", "workspace_id"],
      /^deletions\/memory\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    ],
    [
      "a session's purge",
      { kind: "session_purged", session_id: document },
      ["id", "kind", "session_id", "v"],
      new RegExp(`^deletions/session/${document}\\.json$`),
    ],
    [
      "a message deleted in Slack",
      {
        workspace_id: workspace,
        kind: "slack_message_deleted",
        at: deletion.at,
        team_id: "T0TEAM",
        channel_id: "C0ONE",
        ts: "1700000000.000100",
      },
      ["at", "channel_id", "id", "kind", "team_id", "ts", "v", "workspace_id"],
      /^deletions\/slack\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    ],
    [
      "a conversation's records",
      {
        workspace_id: workspace,
        kind: "conversation_records_deleted",
        at: deletion.at,
        conversation_id: document,
      },
      ["at", "conversation_id", "id", "kind", "v", "workspace_id"],
      /^deletions\/conversation\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    ],
    [
      "a Slack install's removal",
      {
        kind: "slack_install_removed",
        at: deletion.at,
        installation_id: document,
      },
      ["at", "id", "installation_id", "kind", "v"],
      /^deletions\/slack-install\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    ],
    [
      "a pass over a removed Slack install",
      {
        workspace_id: workspace,
        kind: "slack_install_purged",
        at: deletion.at,
        installation_id: document,
      },
      ["at", "id", "installation_id", "kind", "v", "workspace_id"],
      /^deletions\/slack-install\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    ],
  ])(
    "of %s holds ids and times alone, and is read back from its key",
    (_name, input, fields, name) => {
      const record = deletionRecord(input);
      const key = deletionRecordKey(record);
      expect(Object.keys(record).sort()).toEqual(fields);
      expect(key).toMatch(name);
      expect(parseDeletionRecord(key, JSON.stringify(record))).toEqual(record);
      for (const extra of ["title", "text", "name", "body_sha256"]) {
        expect(
          parseDeletionRecord(key, JSON.stringify({ ...record, [extra]: "x" })),
        ).toBeNull();
      }
    },
  );

  test("its key lists in the order things were deleted, and is the same for the same deletion and another for any other", () => {
    const key = (change: Partial<typeof deletion> = {}) =>
      deletionRecordKey(deletionRecord({ ...deletion, ...change }));
    expect(key()).toMatch(
      /^deletions\/memory\/20261223T032405678Z-[0-9a-f]{32}\.json$/,
    );
    expect(key()).toBe(key());
    expect(
      key({ items: [{ document_id: document, up_to_revision: 5 }] }),
    ).not.toBe(key());
    expect(key({ workspace_id: randomUUID() })).not.toBe(key());
    const later = key({ at: new Date("2027-01-02T00:00:00.000Z") });
    expect([later, key()].sort()).toEqual([key(), later]);
    expect(appliedRecordId(key())).toMatch(
      /^memory\/20261223T032405678Z-[0-9a-f]{32}$/,
    );
  });

  test("is read back from its own key only, and another version or kind is not read", () => {
    const record = deletionRecord(deletion);
    const key = deletionRecordKey(record);
    expect(parseDeletionRecord(key, JSON.stringify(record))).toEqual(record);
    expect(
      parseDeletionRecord(
        key.replace("memory", "session"),
        JSON.stringify(record),
      ),
    ).toBeNull();
    for (const other of [{ v: 2 }, { kind: "session_cleaned" }]) {
      expect(
        parseDeletionRecord(key, JSON.stringify({ ...record, ...other })),
      ).toBeNull();
    }
    expect(parseDeletionRecord(key, "not json")).toBeNull();
  });
});

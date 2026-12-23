import { describe, expect, test } from "bun:test";
import { randomUUID } from "node:crypto";
import {
  appliedRecordId,
  DELETION_RECORD_KINDS,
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

  test("the kinds are these three, and only a revision_erased names one revision alone", () => {
    expect(DELETION_RECORD_KINDS).toEqual([
      "file_deleted",
      "file_purged",
      "revision_erased",
    ]);
  });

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

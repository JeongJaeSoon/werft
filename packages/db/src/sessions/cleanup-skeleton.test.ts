import { describe, expect, test } from "bun:test";
import { getTableConfig, PgDialect, type PgTable } from "drizzle-orm/pg-core";
import { pendingRequests, sessions, turns } from "../schema.ts";
import {
  DENIED_REQUEST_SKELETON,
  emptiedColumns,
  SESSION_SKELETON,
  TURN_SKELETON,
} from "./cleanup-skeleton.ts";

const columnsOf = (table: PgTable) =>
  getTableConfig(table)
    .columns.map((column) => column.name)
    .sort();

describe("the rows a purge leaves as a skeleton", () => {
  test("every column of sessions is classed kept or emptied, and the classes name no other", () => {
    expect(Object.keys(SESSION_SKELETON).sort()).toEqual(columnsOf(sessions));
  });

  test("every column of turns is classed kept or emptied, and the classes name no other", () => {
    expect(Object.keys(TURN_SKELETON).sort()).toEqual(columnsOf(turns));
  });

  test("every column of a denied permission request is classed kept or emptied, and the classes name no other", () => {
    expect(Object.keys(DENIED_REQUEST_SKELETON).sort()).toEqual(
      columnsOf(pendingRequests),
    );
  });

  test("what usage and cost read of a session and its turns is kept", () => {
    for (const column of [
      "id",
      "owner_id",
      "workspace_id",
      "agent_release_id",
      "created_by_user_id",
      "model",
      "cost_usd",
      "provider_tokens",
      "preview",
      "created_at",
    ] as const) {
      expect([column, SESSION_SKELETON[column]]).toEqual([column, "keep"]);
    }
    for (const column of [
      "status",
      "started_at",
      "ended_at",
      "attempt_id",
      "outcome_unknown",
      "requester_kind",
      "requester_id",
      "actor_id",
    ] as const) {
      expect([column, TURN_SKELETON[column]]).toEqual([column, "keep"]);
    }
  });

  test("the four spec columns of a session are emptied together, and its repository columns stay", () => {
    for (const column of [
      "runtime_spec",
      "spec_source",
      "spec_source_digest",
      "spec_digest",
    ] as const) {
      expect([column, SESSION_SKELETON[column]]).toEqual([
        column,
        { emptied: "NULL" },
      ]);
    }
    for (const column of [
      "repository_mode",
      "repo_url",
      "branch",
      "repository_id",
    ] as const) {
      expect([column, SESSION_SKELETON[column]]).toEqual([column, "keep"]);
    }
  });

  test("the SET list names the emptied columns alone", () => {
    const set = new PgDialect().sqlToQuery(
      emptiedColumns({
        a: "keep",
        b: { emptied: "NULL" },
        c: { emptied: "''" },
      }),
    );
    expect(set).toEqual({ sql: `"b" = NULL, "c" = ''`, params: [] });
  });
});

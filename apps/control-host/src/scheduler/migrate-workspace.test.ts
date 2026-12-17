import { describe, expect, spyOn, test } from "bun:test";
import { DEFAULT_MIGRATION_HELPER_IMAGE } from "@werft-ai/execution-local-docker";
import { PARAMS_WITHHELD } from "@werft-ai/observability";
import { failedQuery } from "../cli/test-support/failed-query.ts";
import {
  parseMigrateWorkspaceArgs,
  runMigrateWorkspace,
} from "./migrate-workspace.ts";

describe("parseMigrateWorkspaceArgs", () => {
  test("takes session ids with the pinned helper and an hour by default", () => {
    expect(parseMigrateWorkspaceArgs(["s-1", "s-2"], {})).toEqual({
      deadlineMs: 3_600_000,
      helperImage: DEFAULT_MIGRATION_HELPER_IMAGE,
      sessionIds: ["s-1", "s-2"],
    });
  });

  test("the helper comes from the flag, then the environment", () => {
    const pinned = `busybox@sha256:${"a".repeat(64)}`;
    expect(
      parseMigrateWorkspaceArgs(["s-1"], {
        EXECUTION_WORKSPACE_MIGRATION_IMAGE: pinned,
      }).helperImage,
    ).toBe(pinned);
    expect(
      parseMigrateWorkspaceArgs(["--helper-image", "x@sha256:1", "s-1"], {
        EXECUTION_WORKSPACE_MIGRATION_IMAGE: pinned,
      }).helperImage,
    ).toBe("x@sha256:1");
  });

  test("a deadline must be a whole number of seconds", () => {
    expect(
      parseMigrateWorkspaceArgs(["--deadline-sec", "90", "s-1"], {}).deadlineMs,
    ).toBe(90_000);
    expect(() =>
      parseMigrateWorkspaceArgs(["--deadline-sec", "1.5", "s-1"], {}),
    ).toThrow("not a positive integer");
    expect(() =>
      parseMigrateWorkspaceArgs(["--deadline-sec", "0", "s-1"], {}),
    ).toThrow("not a positive integer");
  });

  test("no session, a dangling flag or an unknown one is a usage error", () => {
    expect(() => parseMigrateWorkspaceArgs([], {})).toThrow("usage:");
    expect(() => parseMigrateWorkspaceArgs(["--helper-image"], {})).toThrow(
      "needs a value",
    );
    expect(() => parseMigrateWorkspaceArgs(["--force", "s-1"], {})).toThrow(
      "unknown option --force",
    );
  });
});

describe("runMigrateWorkspace", () => {
  test("prints a failed query it did not count without a parameter's value, exit 2", async () => {
    const planted = `planted-${crypto.randomUUID()}`;
    const failure = await failedQuery(planted);
    const stderr = spyOn(console, "error").mockImplementation(() => {});
    try {
      expect(
        await runMigrateWorkspace(["s-1"], async () => {
          throw failure;
        }),
      ).toBe(2);
      const printed = stderr.mock.calls
        .map((call) => call.map(String).join(" "))
        .join("\n");
      expect(printed).not.toContain(planted);
      expect(printed).toBe(
        `Failed query: select $1::int4\nparams: ${PARAMS_WITHHELD}`,
      );
    } finally {
      stderr.mockRestore();
    }
  });
});

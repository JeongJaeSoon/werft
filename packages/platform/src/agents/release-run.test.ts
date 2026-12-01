import { describe, expect, test } from "bun:test";
import {
  TEST_CONNECTION_ID,
  TEST_RUNTIMES,
  testCatalog,
  testToolCatalogs,
} from "../testing/catalog-fakes.ts";
import { releaseRunOf } from "./release-run.ts";

describe("releaseRunOf", () => {
  test("runs the connection kind's runtime at the image's version, with its whole tool catalog and its subagent tool", () => {
    const found = releaseRunOf(
      testCatalog(),
      TEST_RUNTIMES,
      TEST_CONNECTION_ID,
    );
    if (!found.ok) throw new Error(found.message);
    expect(found.run).toMatchObject({
      connection_id: TEST_CONNECTION_ID,
      runtime: { kind: "claude_agent_sdk", version: "0.3.270" },
      tools: ["Read", "Edit", "Bash", "Agent"],
      project_settings: { claude_md: true },
    });
  });

  test("refuses a connection the installation does not enable", () => {
    expect(releaseRunOf(testCatalog(), TEST_RUNTIMES, "gone")).toMatchObject({
      ok: false,
      reason_code: "connection_unknown",
    });
  });

  test("refuses a connection whose runtime this image does not ship", () => {
    expect(releaseRunOf(testCatalog(), {}, TEST_CONNECTION_ID)).toMatchObject({
      ok: false,
      reason_code: "runtime_unsupported",
      message: expect.stringContaining("this image does not ship"),
    });
  });

  test("refuses when no tool catalog is installed for the runtime", () => {
    const { tool_catalogs: _none, ...bare } = testCatalog();
    expect(releaseRunOf(bare, TEST_RUNTIMES, TEST_CONNECTION_ID)).toMatchObject(
      { ok: false, reason_code: "tools_unknown" },
    );
    const unknown = testCatalog({
      tool_catalogs: { ...testToolCatalogs(), for: () => undefined },
    });
    expect(
      releaseRunOf(unknown, TEST_RUNTIMES, TEST_CONNECTION_ID),
    ).toMatchObject({ ok: false, reason_code: "tools_unknown" });
  });
});

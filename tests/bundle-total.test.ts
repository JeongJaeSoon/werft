import { expect, test } from "bun:test";

test("the release gate runs the core bundle total check before the release is approved", async () => {
  const workflow = await Bun.file(
    new URL("../.github/workflows/images.yml", import.meta.url),
  ).text();
  const gate = workflow.slice(
    workflow.indexOf("\n  release-gate:"),
    workflow.indexOf("\n  sources-release:"),
  );
  expect(gate).toContain("bun .github/scripts/bundle-size.ts");
  expect(workflow).toMatch(
    /release-approve:\n {4}needs: \[[^\]]*release-gate[^\]]*\]/,
  );
});

import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { WORKSPACE_POLICY } from "@werft-ai/runtime-core";

const root = join(import.meta.dir, "..");
const guides = [
  "docs/quickstart.md",
  "apps/docs/content/docs/getting-started/quickstart.mdx",
  "apps/docs/content/docs/getting-started/quickstart.en.mdx",
  "apps/docs/content/docs/getting-started/quickstart.ja.mdx",
  "apps/docs/content/docs/reference/api-guide.mdx",
  "apps/docs/content/docs/reference/api-guide.en.mdx",
  "apps/docs/content/docs/reference/api-guide.ja.mdx",
];
// The guides use a scripted Write only to show the approval flow, so its path
// must be one the policy sends to a person; otherwise the guide never waits.
const asked = WORKSPACE_POLICY.sensitiveEditPaths
  .filter((glob) => !WORKSPACE_POLICY.refused.editPaths.includes(glob))
  .map((glob) => new Bun.Glob(glob));

describe("guide scripts that write wait for a person", () => {
  for (const guide of guides) {
    test(guide, () => {
      const text = readFileSync(join(root, guide), "utf8");
      const paths = [
        ...text.matchAll(
          /"tool":"(?:Write|Edit)","input":\{"file_path":"([^"]+)"/g,
        ),
      ].map((m) => m[1] ?? "");
      expect(paths.length).toBeGreaterThan(0);
      for (const path of paths) {
        expect(asked.some((glob) => glob.match(path))).toBe(true);
      }
    });
  }
});

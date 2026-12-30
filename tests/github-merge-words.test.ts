import { describe, expect, test } from "bun:test";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { GITHUB_MCP_TOOLS } from "@werft-ai/contracts";
import {
  agentGitHubEn,
  agentGitHubJa,
  agentGitHubKo,
} from "../apps/web/src/i18n/agent-github.ts";
import { githubEn, githubJa, githubKo } from "../apps/web/src/i18n/github.ts";

// Merging is told in five places: the tool, the engine's rules, the system
// text, the console and the documentation. They say the same.

const read = (path: string) =>
  readFileSync(join(import.meta.dir, "..", path), "utf8");

const pageOf = (name: string, locale: "ko" | "en" | "ja") =>
  read(
    `apps/docs/content/docs/${name}${locale === "ko" ? "" : `.${locale}`}.mdx`,
  );

const RULES = read("packages/adapters/runtimes/claude/src/settings/auto.json");
const SYSTEM_TEXT = read(
  "packages/adapters/runtimes/claude/src/repository-instructions.ts",
);

describe("merging a pull request", () => {
  test.each([
    ["the tool", GITHUB_MCP_TOOLS.merge_pull_request.description],
    ["the engine's rules", RULES],
    ["the system text", SYSTEM_TEXT],
  ])("%s: whoever opened it, when a person asked for that one", (_, words) => {
    expect(words).toContain("whoever opened it");
    expect(words).toMatch(/asked (in this conversation )?to merge that/);
  });

  test.each([
    ["ko", agentGitHubKo, githubKo, "누가 연 PR이든", "이 세션 동안 허용"],
    ["en", agentGitHubEn, githubEn, "whoever opened it", "Allow for session"],
    [
      "ja",
      agentGitHubJa,
      githubJa,
      "誰が開いた PR でも",
      "このセッション中は許可",
    ],
  ] as const)(
    "the GitHub page names the switch as both screens do, and says what it does (%s)",
    (locale, agent, workspace, whoever, lasting) => {
      const name = agent["agentGitHub.feature.merge"];
      expect(workspace["github.feature.merge"]).toBe(name);
      const page = pageOf("integrations/github", locale);
      // The switch, with the permissions its App needs.
      expect(page).toMatch(
        new RegExp(
          `\\| \\*\\*${name}\\*\\* \\| [^|]+ \\| [^|]*\`contents: write\`[^|]*\`pull_requests: read\``,
        ),
      );
      const work = pageOf("integrations/github-work", locale);
      expect(work).toContain(whoever);
      // Beyond the switch, a branch is kept by the repository's own rules.
      const off = page
        .split("\n\n")
        .filter(
          (paragraph) =>
            paragraph.includes(name) &&
            paragraph.includes("(#default-branch-protection)") &&
            !paragraph.includes("(#approved-tool-calls)") &&
            !paragraph.startsWith("- "),
        );
      expect(off).toHaveLength(1);
      // Approved one at a time, on a card that names the pull request.
      expect(
        work
          .split("\n\n")
          .some(
            (paragraph) =>
              paragraph.includes(lasting) &&
              /병합하거나|merging a pull request|PR をマージする/.test(
                paragraph,
              ),
          ),
      ).toBe(true);
      expect(page + work).not.toContain("not_own_pull_request");
    },
  );

  test.each(["ko", "en", "ja"] as const)(
    "the GitHub page lists every tool of the server (%s)",
    (locale) => {
      const page = pageOf("integrations/github-work", locale);
      for (const tool of Object.keys(GITHUB_MCP_TOOLS)) {
        expect(page).toContain(`\`${tool}\``);
      }
    },
  );
});

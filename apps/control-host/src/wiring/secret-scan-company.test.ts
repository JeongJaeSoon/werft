import { describe, expect, test } from "bun:test";
import type { MaskingRuleSetOwner } from "@werft-ai/platform";
import type { CompanyRules } from "@werft-ai/system";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { fakeSecret } from "@werft-ai/testkit/secret-shapes";
import {
  pushSecretScanner,
  skillSecretScanner,
  textSecretScanner,
} from "./secret-scan.ts";
import {
  companyPushScanner,
  companySkillScanner,
} from "./secret-scan-company.ts";
import { SCAN_OVERLAP_BYTES, SCAN_PIECE_BYTES } from "./secret-scan-files.ts";

const RULES = companyRules(
  { name: "고객 번호", regex: /고객-\d{4}/g },
  { name: "전화번호", regex: /전화-\d{4}/g, blocksPush: false },
);
const file = (path: string, content: string) => ({
  path,
  bytes: new TextEncoder().encode(content),
});

function scans(rules: () => CompanyRules | null) {
  const asked: MaskingRuleSetOwner[] = [];
  const rulesOf = async (owner: MaskingRuleSetOwner) => {
    asked.push(owner);
    return rules();
  };
  const push = companyPushScanner(pushSecretScanner(), rulesOf, "push");
  const text = companyPushScanner(textSecretScanner(), rulesOf, "text");
  const skill = companySkillScanner(skillSecretScanner(), rulesOf);
  return {
    asked,
    push: (...contents: string[]) =>
      push.scan(
        contents.map((content) => file("a.ts", content)),
        "세션",
      ),
    text: (content: string) => text.scan([file("text", content)], "세션"),
    skill: (content: string) =>
      skill.scan([file("SKILL.md", content)], undefined, "워크스페이스"),
  };
}

describe("what goes to GitHub is read by the workspace's rules too", () => {
  test("a push by those that block one, with the lines they matched on", async () => {
    const { push, asked } = scans(() => RULES);
    expect(
      await push("전화-1234\n", "하나\n고객-1234 고객-5678\n셋\n고객-9012"),
    ).toEqual({
      kind: "scanned",
      findings: [2, 4].map((line) => ({
        at: 1,
        rule: "고객 번호",
        line,
        lastLine: line,
        byWorkspace: true,
      })),
    });
    expect(asked).toEqual([{ sessionId: "세션" }]);
  });

  test("a text by all of them", async () => {
    const { text, asked } = scans(() => RULES);
    expect(await text("전화-1234\n고객-1234")).toMatchObject({
      kind: "scanned",
      findings: [
        { rule: "전화번호", line: 1 },
        { rule: "고객 번호", line: 2 },
      ],
    });
    expect(asked).toEqual([{ sessionId: "세션" }]);
  });

  test("a skill by those that block a push", async () => {
    const { skill, asked } = scans(() => RULES);
    expect(await skill("전화-1234\n고객-1234")).toEqual({
      kind: "scanned",
      findings: [{ rule: "고객 번호", path: "SKILL.md", line: 2 }],
    });
    expect(asked).toEqual([{ workspaceId: "워크스페이스" }]);
  });

  test("a long file to its end, a place in two of its pieces once", async () => {
    const { push } = scans(() => RULES);
    const start = "x\n".repeat((SCAN_PIECE_BYTES - SCAN_OVERLAP_BYTES / 2) / 2);
    const line = start.length / 2 + 1;
    expect(await push(`${start}고객-1234\n${start}고객-5678`)).toMatchObject({
      findings: [{ line }, { line: line * 2 }],
    });
  });
});

describe("Werft's own rules hold whatever the workspace has", () => {
  const secret = fakeSecret("github-pat");
  for (const rules of [null, RULES]) {
    test(rules === null ? "none" : "some", async () => {
      const { push, text, skill } = scans(() => rules);
      for (const scan of [push, text, skill]) {
        expect(await scan(secret)).toMatchObject({
          kind: "scanned",
          findings: [{ rule: "github-pat", line: 1 }],
        });
      }
    });
  }
});

describe("a check by the workspace's rules that did not end is a failure", () => {
  const failing = {
    "the rules could not be read": () => {
      throw new Error("no rules");
    },
    "the search failed": () => ({
      names: new Set<string>(),
      find: () => Promise.reject(new Error("no search")),
    }),
    "the search left a text out": () => ({
      names: new Set<string>(),
      find: async () => [],
    }),
  };
  for (const [what, rules] of Object.entries(failing)) {
    test(what, async () => {
      const { push, text, skill } = scans(rules);
      for (const scan of [push, text, skill]) {
        expect(await scan("글")).toMatchObject({
          kind: "failed",
          reason: "tool_failed",
        });
      }
    });
  }
});

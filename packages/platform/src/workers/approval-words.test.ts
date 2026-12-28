import { describe, expect, test } from "bun:test";
import type { RegisterPendingRequest } from "@werft-ai/contracts";
import { companyRules } from "@werft-ai/testkit/company-rules";
import { registeredInputHash } from "./approval-input.ts";
import { askedByRules, decidedByRules } from "./approval-words.ts";

const fence = { sessionId: "session-1" };
const companyOf = (...rules: Parameters<typeof companyRules>) => ({
  rulesOf: async () => companyRules(...rules),
});
const staff = { name: "사번", regex: /staff-\d+/g };
const company = companyOf(staff, {
  name: "고객 번호",
  regex: /customer-\d+/g,
  blocksPush: false,
});
const HIDDEN = "[가린 값: 사번]";

const asking = (request: RegisterPendingRequest["request"]) =>
  ({
    input_hash: "a".repeat(64),
    request,
  }) as RegisterPendingRequest;

describe("a permission", () => {
  test("shows no value of a rule that blocks a push, and keeps the digest of the call", async () => {
    const asked = asking({
      kind: "permission",
      tool: "Bash",
      input: { command: "echo 담당 staff-17" },
      classifier: { verdict: "blocked", reason: "직원 staff-17 의 것" },
    });
    const shown = await askedByRules(company, fence, asked);
    expect(shown.request).toEqual({
      kind: "permission",
      tool: "Bash",
      input: { command: `echo 담당 ${HIDDEN}` },
      classifier: { verdict: "blocked", reason: `직원 ${HIDDEN} 의 것` },
    });
    expect(registeredInputHash(shown)).toBe(asked.input_hash);
  });

  test("of a GitHub tool is asked of nobody where its fields would not all show", async () => {
    const shown = await askedByRules(
      company,
      fence,
      asking({
        kind: "permission",
        tool: "mcp__github__merge_pull_request",
        input: { number: 7, title: "담당 staff-17" },
      }),
    );
    expect(() => registeredInputHash(shown)).toThrow("title");
  });

  test("offers no rule and names no folder with a hidden part", async () => {
    const request = {
      kind: "permission" as const,
      tool: "Bash",
      input: { command: "ls" },
      remember_offer: [{ tool_name: "Bash", rule_content: "ls staff-17" }],
      folder: "team/staff-17",
    };
    expect(
      (await askedByRules(company, fence, asking(request))).request,
    ).toEqual({
      kind: "permission",
      tool: "Bash",
      input: { command: "ls" },
      folder: null,
    });
    const plain = {
      ...request,
      remember_offer: [{ tool_name: "Bash", rule_content: "ls" }],
      folder: "team",
    };
    expect((await askedByRules(company, fence, asking(plain))).request).toEqual(
      plain,
    );
  });

  test("keeps a masked reason within what is read back", async () => {
    const shown = await askedByRules(
      companyOf({ name: "가".repeat(60), regex: /가/g }),
      fence,
      asking({
        kind: "permission",
        tool: "Bash",
        input: {},
        classifier: { verdict: "blocked", reason: "가".repeat(1000) },
      }),
    );
    const { request } = shown;
    if (request.kind !== "permission") throw new Error("not a permission");
    expect(request.classifier?.reason.length).toBeLessThanOrEqual(1000);
  });

  test("that could not be checked is asked of nobody", async () => {
    const failing = {
      rulesOf: async () => ({
        names: new Set<string>(),
        find: () => Promise.reject(new Error("late")),
      }),
    };
    const asked = asking({
      kind: "permission",
      tool: "Bash",
      input: { a: "b" },
    });
    await expect(askedByRules(failing, fence, asked)).rejects.toMatchObject({
      code: "GITHUB_REFUSED",
    });
    await expect(
      decidedByRules(failing, fence, asked.request),
    ).rejects.toMatchObject({ code: "GITHUB_REFUSED" });
  });
});

test("a question hides them in its words and not in what an answer names", async () => {
  const question = (words: string) => ({
    kind: "question" as const,
    questions: [
      {
        question_id: "staff-17",
        prompt: `담당 ${words}?`,
        options: [{ option_id: "staff-17", label: `네 ${words}` }],
        multi_select: false,
        allow_free_text: true,
      },
    ],
  });
  expect(
    (await askedByRules(company, fence, asking(question("staff-17")))).request,
  ).toEqual(question(HIDDEN));
});

test("what is shown once decided is kept only where more is hidden then", async () => {
  const said = (command: string) => ({
    kind: "permission" as const,
    tool: "Bash",
    input: { command },
  });
  expect(
    await decidedByRules(company, fence, said("고객 customer-42")),
  ).toEqual(said("고객 [가린 값: 고객 번호]"));
  expect(await decidedByRules(company, fence, said("ls"))).toBeUndefined();
});

test("a workspace without rules keeps the request as it came", async () => {
  const asked = asking({ kind: "permission", tool: "Bash", input: {} });
  for (const none of [undefined, { rulesOf: async () => null }]) {
    expect(await askedByRules(none, fence, asked)).toBe(asked);
    expect(await decidedByRules(none, fence, asked.request)).toBeUndefined();
  }
});

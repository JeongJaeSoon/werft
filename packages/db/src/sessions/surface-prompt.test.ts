import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import type { PGlite } from "@electric-sql/pglite";
import { migratedPGlite } from "@werft-ai/testkit/pglite";
import { drizzle } from "drizzle-orm/pglite";
import type { Database } from "../queries.ts";
import * as schema from "../schema.ts";
import { surfacePromptOf } from "../surface/surface-prompt.ts";

let client: PGlite;
let db: Database;
const SESSION = "6f1c2a4e-0b8d-4c3a-9e57-2d1f0a6b7c80";
const EXPIRES = new Date("2026-12-05T10:00:00.000Z");

beforeAll(async () => {
  client = await migratedPGlite();
  db = drizzle(client, { schema }) as unknown as Database;
}, 60_000);

afterAll(async () => {
  await client.close();
});

const promptOf = (payload: unknown) =>
  surfacePromptOf(db, {
    sessionId: SESSION,
    requestId: "req-1",
    payload,
    expiresAt: EXPIRES,
  });

describe("a pending request's stored payload as the prompt a surface shows", () => {
  test("a permission carries its tool, input, summary context, the rules it offers and the classifier's verdict", async () => {
    expect(
      await promptOf({
        kind: "permission",
        tool: "Bash",
        input: { command: "ls" },
        remember_offer: [{ tool_name: "Bash", rule_content: "ls" }],
        classifier: { verdict: "blocked", reason: "reads outside the repo" },
      }),
    ).toEqual({
      kind: "permission",
      requestId: "req-1",
      tool: "Bash",
      input: { command: "ls" },
      context: {},
      rememberOffer: [{ toolName: "Bash", ruleContent: "ls" }],
      classifier: { verdict: "blocked", reason: "reads outside the repo" },
      expiresAt: "2026-12-05T10:00:00.000Z",
    });
  });

  test.each([
    [
      "with what the engine's notice says",
      { kind: "in_all" as const, count: 20, reason: "reads outside" },
      {
        classifierLimit: {
          kind: "in_all" as const,
          count: 20,
          reason: "reads outside",
        },
      },
    ],
    ["alone, where that does not parse", { kind: "other", count: 0 }, {}],
  ])("a classifier's verdict %s", async (_, classifier_limit, told) => {
    const classifier = {
      verdict: "blocked" as const,
      reason: "the engine's own words",
    };
    expect(
      await promptOf({
        kind: "permission",
        tool: "Bash",
        input: { command: "ls" },
        classifier,
        classifier_limit,
      }),
    ).toEqual({
      kind: "permission",
      requestId: "req-1",
      tool: "Bash",
      input: { command: "ls" },
      context: {},
      classifier,
      ...told,
      expiresAt: "2026-12-05T10:00:00.000Z",
    });
  });

  test("an offer of no rules and a classifier that does not parse are left off the permission", async () => {
    expect(
      await promptOf({
        kind: "permission",
        tool: "Bash",
        input: { command: "ls" },
        remember_offer: [],
        classifier: { verdict: "maybe", reason: "" },
      }),
    ).toEqual({
      kind: "permission",
      requestId: "req-1",
      tool: "Bash",
      input: { command: "ls" },
      context: {},
      expiresAt: "2026-12-05T10:00:00.000Z",
    });
  });

  test.each([
    ["payments", { folder: "payments" }],
    [null, { folder: null }],
    [undefined, {}],
    ["/workspace/payments", {}],
    [7, {}],
  ])(
    "a permission stored with the folder %p is drawn with %p",
    async (folder, context) => {
      const prompt = await promptOf({
        kind: "permission",
        tool: "Bash",
        input: {},
        folder,
      });
      expect(prompt?.kind === "permission" && prompt.context).toEqual(context);
    },
  );

  test("a question carries its questions", async () => {
    const question = {
      question_id: "q0",
      prompt: "Which environment?",
      options: [{ option_id: "q0o0", label: "staging" }],
      multi_select: false,
      allow_free_text: true,
    };
    expect(await promptOf({ kind: "question", questions: [question] })).toEqual(
      {
        kind: "question",
        requestId: "req-1",
        questions: [question],
        expiresAt: "2026-12-05T10:00:00.000Z",
      },
    );
  });

  test.each([
    ["a question with no questions", { kind: "question", questions: [] }],
    ["a permission naming no tool", { kind: "permission", input: {} }],
    ["a payload of another kind", { kind: "notice", tool: "Bash" }],
  ])("%s gets no prompt", async (_, payload) => {
    expect(await promptOf(payload)).toBeNull();
  });
});

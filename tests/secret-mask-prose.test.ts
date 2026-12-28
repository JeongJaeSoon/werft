import { expect, test } from "bun:test";
import { join } from "node:path";
import { findSecrets, type SecretUse } from "@werft-ai/system";
import { assertProperty, fc } from "@werft-ai/testkit/property";

// What masking costs a reader: the paragraphs of the public docs, which hold no
// secret, that a rule would still change. A rule that changes more of them
// changes as many answers. Lower the number when it falls.
const CHANGED_AT_MOST: Record<SecretUse, number> = {
  shapes: 0,
  answer: 6,
  log: 28,
  file: 6,
  code: 0,
};

test("no rule changes more paragraphs of the docs than it does today", async () => {
  const docs = join(import.meta.dir, "../apps/docs/content/docs");
  const paragraphs: string[] = [];
  for await (const file of new Bun.Glob("**/*.mdx").scan({ cwd: docs })) {
    const text = await Bun.file(join(docs, file)).text();
    paragraphs.push(...text.split(/\n\s*\n/).filter((one) => one.trim()));
  }
  expect(paragraphs.length).toBeGreaterThan(10_000);
  for (const [use, most] of Object.entries(CHANGED_AT_MOST)) {
    const changed = paragraphs.filter(
      (one) => findSecrets(one, use as SecretUse).length > 0,
    );
    expect([use, changed.length <= most, changed.length]).toEqual([
      use,
      true,
      changed.length,
    ]);
  }
});

const SUBJECTS = [
  "The token",
  "Your password",
  "An API key",
  "토큰은",
  "비밀번호를",
  "API 키가",
  "トークンは",
  "パスワードを",
  "max_tokens",
  "token_count",
  "The secret name",
  "`access_token`",
];
const ENDS = [
  "expires in 30 minutes.",
  "is set in the settings: open Connections.",
  "= the one from step 2",
  "만료되면 다시 만듭니다.",
  "바꾸려면 설정을 여세요.",
  "期限が切れます。",
  "を変更してください。",
  "was 4096 before 2026-12-27.",
  "needs the scope sessions:write",
  "goes in $API_TOKEN, not in the file.",
];

test("a sentence about a secret stays as it was written", () => {
  assertProperty(
    fc.property(
      fc.array(
        fc.tuple(fc.constantFrom(...SUBJECTS), fc.constantFrom(...ENDS)),
        {
          minLength: 1,
          maxLength: 6,
        },
      ),
      fc.constantFrom(" ", "\n", "\n- "),
      (sentences, between) => {
        const text = sentences.map((words) => words.join(" ")).join(between);
        expect([text, findSecrets(text, "answer")]).toEqual([text, []]);
      },
    ),
  );
});

import { describe, expect, test } from "bun:test";
import { companyRules } from "@werft-ai/testkit/company-rules";
import {
  fakeSecret,
  slowToSearch,
  unsaid,
} from "@werft-ai/testkit/secret-shapes";
import { type CompanyRules, companyRuleName } from "./company-rules.ts";
import { countSecretShapes, maskSecretShapes } from "./redaction.ts";
import { findSecrets, SecretFilterError } from "./secret-filter.ts";
import { maskAnswer, maskForReader, showsHidden } from "./secret-mask.ts";
import { checkedAside, checkedWith } from "./secret-mask-aside.ts";

const pat = fakeSecret("github-pat");

const rulesOf = (...rules: Parameters<typeof companyRules>) => ({
  company: companyRules(...rules),
});

const staff = { name: "사번", regex: /staff-\d+/g };
const customer = {
  name: "고객 번호",
  regex: /customer-\d+/g,
  blocksPush: false,
};

describe("a company's rules", () => {
  const { company: rules } = rulesOf(staff, customer);

  test("hide what they match under their name, beside what Werft's find", async () => {
    const text = `담당자는 staff-17, 고객은 customer-42, 키는 ${pat}`;
    const shown = await checkedWith({ rules }, () => maskForReader(text));
    expect(unsaid(shown, pat)).toBe(
      "담당자는 [가린 값: 사번], 고객은 [가린 값: 고객 번호], 키는 [가린 키: GitHub]",
    );
    expect(
      await checkedWith({ rules }, () => [
        maskForReader("it is staff-17", "en"),
        maskForReader("staff-17 です", "ja"),
        maskSecretShapes("id staff-17"),
      ]),
    ).toEqual([
      "it is [Hidden value: 사번]",
      "[伏せた値: 사번] です",
      "id [REDACTED]",
    ]);
  });

  test("are asked in no text but those of the run they were given to", async () => {
    expect(await checkedAside(() => maskForReader("staff-17"))).toBe(
      "staff-17",
    );
    await checkedWith({ rules }, () => maskForReader("staff-17"));
    expect(maskForReader("staff-17")).toBe("staff-17");
  });

  test("leave out those that block no push where only the others count", async () => {
    const shown = await checkedWith({ rules, pushBlockingOnly: true }, () =>
      maskForReader("staff-17 customer-42", "en"),
    );
    expect(shown).toBe("[Hidden value: 사번] customer-42");
  });

  test("change nothing when a text is masked twice", async () => {
    // A rule that also matches its own name, and a name that says "password".
    const { company } = rulesOf(
      { name: "staff-0 number", regex: /staff-\d+/g },
      { name: "pass code", regex: /pin-\d+/g },
    );
    const twice = await checkedWith({ rules: company }, () => {
      const once = maskAnswer("staff-17, password: pin-1234", "en");
      return [once, maskAnswer(once, "en")];
    });
    expect(twice[0]).toBe(
      "[Hidden value: staff-0 number], password: [Hidden value: pass code]",
    );
    expect(twice[1]).toBe(twice[0]);
  });

  test("hide what stands before and after a marker of theirs", async () => {
    const shown = await checkedWith({ rules }, () => {
      const once = maskForReader("staff-17", "ko");
      return [once, maskForReader(`staff-1 ${once} staff-2`, "ko")];
    });
    const [marker] = shown;
    expect(shown[1]).toBe(`${marker} ${marker} ${marker}`);
  });

  test("leave a marker of theirs whole, whatever its name looks like", async () => {
    const { company } = rulesOf({ name: pat, regex: /staff-\d+/g });
    const [once, twice] = await checkedWith({ rules: company }, () => {
      const marker = maskForReader("staff-17", "ko");
      return [marker, maskForReader(marker, "ko")];
    });
    expect(once === twice).toBe(true);
  });

  test("leave what the caller itself throws as it is", async () => {
    const own = new Error("own");
    await expect(
      checkedWith({ rules }, () => {
        throw own;
      }),
    ).rejects.toBe(own);
  });

  test("read a marker with a name of no rule as the text it is", async () => {
    expect(
      await checkedWith({ rules }, () =>
        maskForReader("[Hidden value: staff-17]", "en"),
      ),
    ).toBe("[Hidden value: [Hidden value: 사번]]");
  });

  test("give a place to the rule that blocks a push, and a whole place to both", async () => {
    const { company } = rulesOf(
      { name: "personal", regex: /\d{4} main street/g, blocksPush: false },
      { name: "blocking", regex: /door 1234|street 5/g },
    );
    expect(
      await checkedWith({ rules: company }, () =>
        maskForReader("1234 main street 5", "ko"),
      ),
    ).toBe("[가린 값: blocking]");
    expect(
      await checkedWith({ rules: company }, () =>
        maskForReader("at door 1234 main street", "en"),
      ),
    ).toBe("at [Hidden value: blocking]");
  });

  test("search the text as it was, before anything in it is replaced", async () => {
    const { company } = rulesOf({ name: "line", regex: /ref .*$/gm });
    const shown = await checkedWith({ rules: company }, () =>
      maskForReader(`ref ${pat} end`, "en"),
    );
    expect(unsaid(shown, pat)).toBe("[Hidden key: GitHub]");
  });

  test("mask a text whose own check goes to a thread", async () => {
    const text = `${slowToSearch(120_000)} staff-17`;
    expect(() => maskForReader(text)).toThrow();
    const shown = await checkedWith({ rules }, () => maskForReader(text, "en"));
    expect(shown.endsWith("[Hidden value: 사번]")).toBe(true);
  }, 20_000);

  test("count what they find, and name the line of each", async () => {
    const [count, found] = await checkedWith({ rules }, () => [
      countSecretShapes(["staff-1", { a: "none" }]),
      findSecrets("one\nstaff-1\nand staff-2", "code"),
    ]);
    expect(count).toBe(1);
    expect(found).toMatchObject([
      { name: "사번", line: 2 },
      { name: "사번", line: 3 },
    ]);
  });
});

describe("a text a company's rules could not check", () => {
  const failing = (find: CompanyRules["find"]) =>
    checkedWith({ rules: { names: new Set(["r"]), find } }, () =>
      maskForReader("a text"),
    ).then(
      () => "shown",
      (error: unknown) => error,
    );

  test("is thrown, whatever kept them from it", async () => {
    const answers: CompanyRules["find"][] = [
      () => Promise.reject(new Error("the rule staff-[0-9 is broken")),
      async () => [],
      async () => [[{ start: 0, end: 99, name: "r", blocksPush: true }]],
      async () => [[{ start: 2, end: 2, name: "r", blocksPush: true }]],
      async () => [[{ start: -1, end: 2, name: "r", blocksPush: true }]],
    ];
    for (const find of answers) {
      const error = await failing(find);
      expect(error).toBeInstanceOf(SecretFilterError);
      expect((error as Error).message).not.toContain("staff");
    }
  });

  test("keeps the reason a second try can go by", async () => {
    expect(
      await failing(() =>
        Promise.reject(new SecretFilterError("TIME_LIMIT", "late")),
      ),
    ).toMatchObject({ code: "TIME_LIMIT" });
  });
});

test("a rule's name holds nothing that ends a marker or calls anyone", async () => {
  expect(companyRuleName(" 사번\n[내부] <!here> @team ")).toBe(
    "사번 내부 !here team",
  );
  expect(companyRuleName("가".repeat(200))).toHaveLength(80);
  expect(companyRuleName("<>")).toBe("");
  const { company } = rulesOf({ name: "", regex: /staff-\d+/g });
  expect(
    await checkedWith({ rules: company }, () =>
      maskForReader("staff-17", "en"),
    ),
  ).toBe("[Hidden value]");
  for (const language of ["ko", "en", "ja"] as const) {
    const shown = await checkedWith(
      {
        rules: rulesOf({ name: "n".repeat(80), regex: /staff-\d+/g }).company,
      },
      () => maskForReader("staff-17", language),
    );
    expect(showsHidden(shown)).toBe(true);
  }
});
